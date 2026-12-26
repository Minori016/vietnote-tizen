(function () {
  'use strict';

  /*
   * VietNote Dub userscript for YouTube Leanback (https://www.youtube.com/tv).
   * Strict ES5 syntax for Tizen 3.0-5.5 Chromium compatibility (tested target: M69).
   *
   * Remote controls:
   *   Red    (403) / Alt+S : Toggle Vietnamese subtitles
   *   Green  (404) / Alt+D : Toggle Vietnamese dubbing (with audio ducking)
   *   Yellow (405) / Alt+V : Cycle voice (baotrang, quangminh, maichi, tiendat)
   *   Blue (406): edit PC IP. Alt+R: reload captions
   */

  if (window.__vietnoteTizenLoaded) return;
  window.__vietnoteTizenLoaded = true;

  var CONFIG = {
    proxyBase: 'http://127.0.0.1:38480',
    pollMs: 1400,
    syncMs: 150,
    duckVolume: 0.15,
    maxSpeedup: 1.25,
    lateSkipSec: 1.25,
    voices: ['baotrang', 'quangminh', 'maichi', 'tiendat']
  };

  var state = {
    subEnabled: true,
    dubEnabled: true,
    voiceIdx: 0,
    videoId: '',
    cues: [],
    cueMap: {},
    currentIndex: -1,
    activeCueIndex: -1,
    lastPlayedIndex: -1,
    origVolume: null,
    statusText: 'VietNote Dub san sang',
    statusUntil: 0,
    statusError: false,
    pollInflight: false,
    audioCtx: null,
    audioBuffers: {},
    audioLoading: {},
    currentSource: null,
    currentSourceCue: -1,
    lastVideoEl: null,
    videoListenersBound: false
  };

  var subEl = null;
  var hudEl = null;

  function currentVoice() {
    return CONFIG.voices[state.voiceIdx] || 'baotrang';
  }

  function showStatus(text, isError, holdMs) {
    state.statusText = text;
    state.statusError = !!isError;
    state.statusUntil = Date.now() + (holdMs || 4000);
    renderHud();
  }

  function ensureUi() {
    if (!document.body) return false;
    if (!subEl) {
      subEl = document.createElement('div');
      subEl.id = 'vn-tizen-sub';
      subEl.style.cssText = [
        'position:fixed',
        'left:8%',
        'right:8%',
        'bottom:7%',
        'z-index:2147483646',
        'text-align:center',
        'pointer-events:none',
        'font-family:Roboto,Arial,sans-serif',
        'font-size:3vw',
        'line-height:1.3',
        'font-weight:600',
        'color:#ffffff',
        'text-shadow:0 2px 6px rgba(0,0,0,0.95)',
        'display:none'
      ].join(';');
      document.body.appendChild(subEl);
    }
    if (!hudEl) {
      hudEl = document.createElement('div');
      hudEl.id = 'vn-tizen-hud';
      hudEl.style.cssText = [
        'position:fixed',
        'top:2.8%',
        'right:3%',
        'z-index:2147483647',
        'pointer-events:none',
        'padding:0.55em 0.9em',
        'border-radius:10px',
        'background:rgba(12,16,24,0.78)',
        'border:1px solid rgba(255,255,255,0.22)',
        'font-family:Roboto,Arial,sans-serif',
        'font-size:1.2vw',
        'color:#f1f5f9',
        'max-width:44%',
        'text-align:right',
        'transition:opacity 0.25s ease'
      ].join(';');
      document.body.appendChild(hudEl);
    }
    return true;
  }

  function renderSubtitle(text) {
    if (!ensureUi()) return;
    if (!state.subEnabled || !text) {
      subEl.style.display = 'none';
      subEl.textContent = '';
      return;
    }
    subEl.style.display = 'block';
    subEl.innerHTML = '';
    var span = document.createElement('span');
    span.style.cssText = 'display:inline-block;padding:0.18em 0.55em;border-radius:8px;background:rgba(0,0,0,0.72);';
    span.textContent = text;
    subEl.appendChild(span);
  }

  function renderHud() {
    if (!ensureUi()) return;
    var now = Date.now();
    var showFull = state.statusError || now < state.statusUntil;
    var flags = 'VN Sub:' + (state.subEnabled ? 'ON' : 'OFF') +
      ' | Dub:' + (state.dubEnabled ? 'ON' : 'OFF') +
      ' | ' + currentVoice();
    hudEl.style.opacity = showFull ? '1' : '0.32';
    hudEl.style.color = state.statusError ? '#fca5a5' : '#f1f5f9';
    if (showFull && state.statusText) {
      hudEl.innerHTML = '<div><b>' + escapeHtml(flags) + '</b></div>' +
        '<div style="font-size:0.88em;opacity:0.9;margin-top:2px;">' + escapeHtml(state.statusText) + '</div>' +
        '<div style="font-size:0.75em;opacity:0.7;margin-top:2px;">Do:Sub | Xanh la:Dub | Vang:Giong | Xanh duong:Tai lai</div>';
    } else {
      hudEl.textContent = flags;
    }
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function xhrJson(method, path, body, cb) {
    var xhr = new XMLHttpRequest();
    xhr.open(method, CONFIG.proxyBase + path, true);
    xhr.timeout = 20000;
    if (body !== null && body !== undefined) {
      xhr.setRequestHeader('Content-Type', 'application/json');
    }
    xhr.onreadystatechange = function () {
      if (xhr.readyState !== 4) return;
      var parsed = null;
      try { parsed = JSON.parse(xhr.responseText); } catch (e) {}
      if (xhr.status >= 200 && xhr.status < 300 && parsed !== null) {
        cb(null, parsed);
      } else {
        var msg = (parsed && parsed.error) ? parsed.error : ('HTTP ' + xhr.status);
        cb(new Error(msg), null);
      }
    };
    xhr.ontimeout = function () { cb(new Error('Timeout'), null); };
    xhr.onerror = function () { cb(new Error('Loi ket noi proxy 127.0.0.1:38480'), null); };
    xhr.send(body ? JSON.stringify(body) : null);
  }

  function getVideoEl() {
    return document.querySelector('video');
  }

  function extractVideoId() {
    var href = String(window.location.href || '');
    var m = href.match(/[?&]v=([A-Za-z0-9_-]{6,20})/);
    if (m) return m[1];
    m = href.match(/#[^?]*[?&]v=([A-Za-z0-9_-]{6,20})/);
    if (m) return m[1];
    // Leanback sometimes puts watch URL in canonical link or player movie API.
    var canon = document.querySelector('link[rel="canonical"]');
    if (canon && canon.href) {
      m = canon.href.match(/[?&]v=([A-Za-z0-9_-]{6,20})/);
      if (m) return m[1];
    }
    var movie = document.getElementById('movie_player');
    if (movie && typeof movie.getVideoData === 'function') {
      try {
        var vd = movie.getVideoData();
        if (vd && vd.video_id) return String(vd.video_id);
      } catch (e) {}
    }
    return '';
  }

  function ensureAudioCtx() {
    if (!state.audioCtx) {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      try {
        state.audioCtx = new Ctx();
      } catch (e) {
        return null;
      }
    }
    if (state.audioCtx && state.audioCtx.state === 'suspended' && typeof state.audioCtx.resume === 'function') {
      try { state.audioCtx.resume(); } catch (e) {}
    }
    return state.audioCtx;
  }

  function restoreVolume(video) {
    if (video && state.origVolume !== null) {
      try { video.volume = state.origVolume; } catch (e) {}
      state.origVolume = null;
    }
  }

  function duckVolume(video) {
    if (!video || !state.dubEnabled) return;
    if (state.origVolume === null) {
      try { state.origVolume = video.volume; } catch (e) { state.origVolume = 1; }
    }
    var target = Math.min(state.origVolume, CONFIG.duckVolume);
    try {
      if (Math.abs(video.volume - target) > 0.01) video.volume = target;
    } catch (e) {}
  }

  function stopDubAudio(video) {
    if (state.currentSource) {
      try { state.currentSource.onended = null; } catch (e) {}
      try { state.currentSource.stop(0); } catch (e) {}
      state.currentSource = null;
      state.currentSourceCue = -1;
    }
    restoreVolume(video || getVideoEl());
  }

  function cacheKey(videoId, index, voice) {
    return videoId + '|' + index + '|' + voice;
  }

  function pruneAudioBuffers() {
    var keys = Object.keys(state.audioBuffers);
    if (keys.length <= 24) return;
    for (var i = 0; i < keys.length - 20; i++) {
      delete state.audioBuffers[keys[i]];
    }
  }

  function fetchAudioBuffer(videoId, index, voice) {
    var key = cacheKey(videoId, index, voice);
    if (state.audioBuffers[key] || state.audioLoading[key]) return;
    var ctx = ensureAudioCtx();
    if (!ctx) return;

    state.audioLoading[key] = true;
    var xhr = new XMLHttpRequest();
    xhr.open('GET', CONFIG.proxyBase + '/api/audio?video_id=' + encodeURIComponent(videoId) +
      '&index=' + index + '&voice=' + encodeURIComponent(voice), true);
    xhr.responseType = 'arraybuffer';
    xhr.timeout = 25000;
    xhr.onreadystatechange = function () {
      if (xhr.readyState !== 4) return;
      if (xhr.status >= 200 && xhr.status < 300 && xhr.response) {
        ctx.decodeAudioData(xhr.response, function (decoded) {
          delete state.audioLoading[key];
          state.audioBuffers[key] = decoded;
          pruneAudioBuffers();
        }, function () {
          delete state.audioLoading[key];
        });
      } else {
        delete state.audioLoading[key];
      }
    };
    xhr.ontimeout = function () { delete state.audioLoading[key]; };
    xhr.onerror = function () { delete state.audioLoading[key]; };
    xhr.send(null);
  }

  function resetVideo(newId) {
    stopDubAudio(getVideoEl());
    state.videoId = newId;
    state.cues = [];
    state.cueMap = {};
    state.currentIndex = -1;
    state.activeCueIndex = -1;
    state.lastPlayedIndex = -1;
    state.audioBuffers = {};
    state.audioLoading = {};
    renderSubtitle('');
    if (newId) {
      showStatus('Dang tai phu de ' + newId + '...', false, 5000);
      pollWindow();
    } else {
      showStatus('Cho video YouTube...', false, 2500);
    }
  }

  function bindVideoListeners(video) {
    if (!video || state.lastVideoEl === video) return;
    state.lastVideoEl = video;
    video.addEventListener('seeked', function () {
      stopDubAudio(video);
      state.lastPlayedIndex = -1;
      pollWindow();
    });
    video.addEventListener('pause', function () {
      stopDubAudio(video);
    });
    video.addEventListener('emptied', function () {
      stopDubAudio(video);
      state.lastPlayedIndex = -1;
    });
  }

  function pollWindow() { if (editing) return;
    if (state.pollInflight) return;
    var vid = extractVideoId();
    if (vid !== state.videoId) {
      resetVideo(vid);
      return;
    }
    if (!vid) return;
    var video = getVideoEl();
    if (!video) return;
    bindVideoListeners(video);

    var t = Number(video.currentTime || 0).toFixed(2);
    var voice = currentVoice();
    var dubFlag = state.dubEnabled ? '1' : '0';
    state.pollInflight = true;

    xhrJson('GET', '/api/window?video_id=' + encodeURIComponent(vid) + '&time=' + t +
      '&voice=' + encodeURIComponent(voice) + '&dub=' + dubFlag, null, function (err, data) {
      state.pollInflight = false;
      if (err) {
        showStatus(err.message, true, 6000);
        return;
      }
      if (data.videoId !== state.videoId) return;

      var cues = data.cues || [];
      for (var i = 0; i < cues.length; i++) {
        var c = cues[i];
        state.cueMap[c.index] = c;
        if (state.dubEnabled && c.hasAudio) {
          fetchAudioBuffer(vid, c.index, voice);
        }
      }
      state.cues = cues;
      state.currentIndex = data.currentIndex;

      if (data.translateError) {
        showStatus('Loi dich: ' + data.translateError, true, 6000);
      } else if (data.ttsError && state.dubEnabled) {
        showStatus('Loi TTS: ' + data.ttsError, true, 6000);
      } else if (state.statusError) {
        showStatus('Da ket noi lai VietNote', false, 2500);
      } else if (state.statusText && state.statusText.indexOf('Dang tai') === 0 && cues.length > 0) {
        showStatus((data.title || vid).slice(0, 46), false, 3000);
      }
    });
  }

  function findActiveCue(timeSec) {
    var keys = Object.keys(state.cueMap);
    for (var i = 0; i < keys.length; i++) {
      var c = state.cueMap[keys[i]];
      if (c && timeSec >= c.start && timeSec <= c.end + 0.35) {
        return c;
      }
    }
    return null;
  }

  function playCueBuffer(video, cue, buf) {
    var ctx = ensureAudioCtx();
    if (!ctx || !buf) return;
    stopDubAudio(video);

    var src = ctx.createBufferSource();
    src.buffer = buf;

    var baseRate = Number(video.playbackRate || 1);
    var nextCue = state.cueMap[cue.index + 1];
    var slotSec = nextCue ? Math.max(0.8, nextCue.start - cue.start) : Math.max(1.0, cue.end - cue.start + 0.4);
    var rate = baseRate;
    if (buf.duration / rate > slotSec * 1.05) {
      rate = Math.min(CONFIG.maxSpeedup * baseRate, buf.duration / slotSec);
    }
    try { src.playbackRate.value = rate; } catch (e) {}

    src.connect(ctx.destination);
    src.onended = function () {
      if (state.currentSource === src) {
        state.currentSource = null;
        state.currentSourceCue = -1;
        restoreVolume(video);
      }
    };
    state.currentSource = src;
    state.currentSourceCue = cue.index;
    duckVolume(video);
    try {
      src.start(0);
    } catch (e) {
      stopDubAudio(video);
    }
  }

  function syncLoop() { if (editing) return;
    renderHud();
    var vid = extractVideoId();
    if (vid !== state.videoId) {
      resetVideo(vid);
      return;
    }
    if (!vid) {
      renderSubtitle('');
      return;
    }
    var video = getVideoEl();
    if (!video) return;
    bindVideoListeners(video);

    var t = Number(video.currentTime || 0);
    var cue = findActiveCue(t);
    if (!cue) {
      if (!state.currentSource) renderSubtitle('');
      return;
    }

    var text = cue.translation || '';
    renderSubtitle(text);

    if (state.dubEnabled && !video.paused && cue.translation) {
      var key = cacheKey(vid, cue.index, currentVoice());
      var buf = state.audioBuffers[key];
      if (buf && cue.index > state.lastPlayedIndex && (t - cue.start) <= CONFIG.lateSkipSec) {
        state.lastPlayedIndex = cue.index;
        playCueBuffer(video, cue, buf);
      }
    }
  }

  var editing = false;
  var digits = '';
  function setupRelay() {
    editing = true;
    digits = '';
    drawAddress();
  }
  function drawAddress() {
    var padded = (digits + '____________').slice(0,12);
    showStatus('IP PC: ' + padded.match(/.../g).join('.') + ' | 0-9: nhap 12 so, trai: xoa, OK: luu', false, 120000);
  }
  function useAddress(ip) {
    var req = new XMLHttpRequest();
    req.open('GET', CONFIG.proxyBase + '/__set_relay?host=' + encodeURIComponent(ip), true);
    req.timeout = 6000;
    req.onerror = req.ontimeout = function () { showStatus('Loi proxy. Bam xanh duong de thu lai', true, 15000); };
    req.onload = function () {
      if (req.status !== 200) { setupRelay(); return; }
      try { localStorage.setItem('vnRelayIP', ip); } catch (ignore) {}
      editing = false;
      showStatus('Da luu IP PC', false, 3000);
      pollWindow();
    };
    req.send();
  }
  function addressKey(e) {
    var c = e.keyCode;
    if (!editing) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (c === 406) { setupRelay(); return; }
    if (c >= 48 && c <= 57 && digits.length < 12) digits += String(c - 48);
    if (c === 37 || c === 8) digits = digits.slice(0,-1);
    if (c === 13 && digits.length === 12) {
      var nums = digits.match(/.../g).map(Number);
      if (Math.max.apply(null, nums) <= 255) { useAddress(nums.join('.')); return; }
      digits = '';
    }
    drawAddress();
  }

  function onKeyDown(e) {
    var code = e.keyCode; if (code === 406) { setupRelay(); e.preventDefault(); return; }
    var handled = false;
    if (code === 403 || (e.altKey && code === 83)) { // Red / Alt+S
      state.subEnabled = !state.subEnabled;
      if (!state.subEnabled) renderSubtitle('');
      showStatus('Phu de Viet: ' + (state.subEnabled ? 'BAT' : 'TAT'), false, 2800);
      handled = true;
    } else if (code === 404 || (e.altKey && code === 68)) { // Green / Alt+D
      state.dubEnabled = !state.dubEnabled;
      if (!state.dubEnabled) stopDubAudio(getVideoEl());
      else { ensureAudioCtx(); state.lastPlayedIndex = -1; }
      showStatus('Long tieng: ' + (state.dubEnabled ? 'BAT' : 'TAT'), false, 2800);
      pollWindow();
      handled = true;
    } else if (code === 405 || (e.altKey && code === 86)) { // Yellow / Alt+V
      state.voiceIdx = (state.voiceIdx + 1) % CONFIG.voices.length;
      stopDubAudio(getVideoEl());
      state.audioBuffers = {};
      state.lastPlayedIndex = -1;
      showStatus('Doi giong: ' + currentVoice(), false, 2800);
      pollWindow();
      handled = true;
    } else if (code === 406 || (e.altKey && code === 82)) { // Blue / Alt+R
      var vid = extractVideoId();
      resetVideo(vid);
      showStatus('Dang tai lai...', false, 3000);
      handled = true;
    }
    if (handled && typeof e.preventDefault === 'function') {
      e.preventDefault();
    }
  }

  function boot() {
    if (!ensureUi()) {
      setTimeout(boot, 250);
      return;
    }
    window.addEventListener('keydown', addressKey, true);
    window.addEventListener('keydown', onKeyDown, true);
    var saved = '';
    try { saved = localStorage.getItem('vnRelayIP'); } catch (ignore) {}
    if (saved) { editing = true; useAddress(saved); } else setupRelay();
    window.addEventListener('hashchange', pollWindow, false);
    window.addEventListener('popstate', pollWindow, false);
    
    setInterval(pollWindow, CONFIG.pollMs);
    setInterval(syncLoop, CONFIG.syncMs);
    pollWindow();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();


