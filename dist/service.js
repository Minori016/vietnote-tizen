'use strict';

/*
 * TizenBrew Node.js service proxy for VietNote Dub.
 * Written in strict ES5 CommonJS for compatibility with Tizen 3.0 (Node 4.4.3)
 * through Tizen 9.0+.
 *
 * Purpose: youtube.com/tv is HTTPS, so direct XHR to http://<PC_IP>:38478 is
 * blocked as mixed content on Chromium M69 (Tizen 5.5). Forwarding through
 * http://127.0.0.1:38480 uses Chromium's loopback exemption cleanly.
 */

var http = require('http');

var LOCAL_HOST = '127.0.0.1';
var LOCAL_PORT = 38480;
var relayHost = '';
var relayPort = 38478;

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  res.setHeader('Cache-Control', 'no-store');
}

function sendJson(res, status, obj) {
  setCors(res);
  var body = JSON.stringify(obj);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', Buffer.byteLength(body));
  res.end(body);
}

function parseQuery(rawUrl) {
  var out = {};
  var qIdx = rawUrl.indexOf('?');
  if (qIdx < 0) return out;
  var qs = rawUrl.slice(qIdx + 1).split('&');
  for (var i = 0; i < qs.length; i++) {
    var eq = qs[i].indexOf('=');
    if (eq < 0) continue;
    var k = decodeURIComponent(qs[i].slice(0, eq));
    var v = decodeURIComponent(qs[i].slice(eq + 1));
    out[k] = v;
  }
  return out;
}

if (global.__vietnoteTizenProxy && typeof global.__vietnoteTizenProxy.close === 'function') {
  try { global.__vietnoteTizenProxy.close(); } catch (e) {}
}

var server = http.createServer(function (req, res) {
  var reqUrl = req.url || '/';
  if (req.headers.origin && req.headers.origin !== 'https://www.youtube.com') { res.writeHead(403); res.end(); return; }
  if (req.method === 'OPTIONS') {
    setCors(res);
    res.statusCode = 204;
    res.end();
    return;
  }

  if (reqUrl.indexOf('/__ping') === 0) {
    sendJson(res, 200, { service: 'ok', relayHost: relayHost, relayPort: relayPort });
    return;
  }

  if (reqUrl.indexOf('/__set_relay') === 0) {
    var q;
    try { q = parseQuery(reqUrl); } catch (err) { sendJson(res, 400, {}); return; }
    var localTest = !req.headers.origin && q.host === '127.0.0.1' && q.port === '38479';
    if (!localTest && (!/^(192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(q.host) ||
        !/^\d{1,3}(\.\d{1,3}){3}$/.test(q.host) || Math.max.apply(null, q.host.split('.').map(Number)) > 255 || q.port)) {
      sendJson(res, 400, {}); return;
    }
    if (q.host && /^[A-Za-z0-9._-]+$/.test(q.host)) {
      relayHost = q.host;
    }
    if (q.port) {
      var p = parseInt(q.port, 10);
      if (p > 0 && p < 65536) relayPort = p;
    }
    sendJson(res, 200, { ok: true, relayHost: relayHost, relayPort: relayPort });
    return;
  }

  if (!relayHost) { sendJson(res, 503, {}); return; }
  var upstreamHeaders = {};
  if (req.headers['content-type']) upstreamHeaders['content-type'] = req.headers['content-type'];
  if (req.headers['content-length']) upstreamHeaders['content-length'] = req.headers['content-length'];

  var proxyReq = http.request({
    hostname: relayHost,
    port: relayPort,
    path: reqUrl,
    method: req.method,
    headers: upstreamHeaders,
    timeout: 45000
  }, function (proxyRes) {
    setCors(res);
    res.statusCode = proxyRes.statusCode || 502;
    if (proxyRes.headers['content-type']) {
      res.setHeader('Content-Type', proxyRes.headers['content-type']);
    }
    if (proxyRes.headers['content-length']) {
      res.setHeader('Content-Length', proxyRes.headers['content-length']);
    }
    if (proxyRes.headers['x-audio-duration']) {
      res.setHeader('X-Audio-Duration', proxyRes.headers['x-audio-duration']);
    }
    proxyRes.pipe(res);
  });

  proxyReq.on('timeout', function () {
    proxyReq.destroy();
    if (!res.headersSent) sendJson(res, 504, { error: 'Relay timeout: ' + relayHost + ':' + relayPort });
  });

  proxyReq.on('error', function (err) {
    if (!res.headersSent) {
      sendJson(res, 502, { error: 'Khong ket noi duoc PC relay ' + relayHost + ':' + relayPort + ' (' + err.message + ')' });
    }
  });

  req.pipe(proxyReq);
});

server.on('error', function (err) {
  console.error('[vietnote-tizen service] listen error:', err.message);
});

server.listen(LOCAL_PORT, LOCAL_HOST, function () {
  console.log('[vietnote-tizen service] proxy http://' + LOCAL_HOST + ':' + LOCAL_PORT + ' -> http://' + relayHost + ':' + relayPort);
});

global.__vietnoteTizenProxy = server;

