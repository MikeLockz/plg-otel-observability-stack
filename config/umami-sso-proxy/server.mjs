import http from 'node:http';
import fs from 'node:fs';

const PORT = Number(process.env.PORT || 3000);
const UPSTREAM_HOST = process.env.UPSTREAM_HOST || 'umami';
const UPSTREAM_PORT = Number(process.env.UPSTREAM_PORT || 3000);
const ADMIN_SECRET_FILE = process.env.ADMIN_SECRET_FILE || '/run/secrets/umami-admin.env';
const EDGE_PROXY_IPS = new Set((process.env.EDGE_PROXY_IPS || '10.10.0.51,192.168.1.51').split(',').map((s) => s.trim()).filter(Boolean));
const APPS_PROXY_IPS = new Set((process.env.APPS_PROXY_IPS || '192.168.1.46').split(',').map((s) => s.trim()).filter(Boolean));
const GATE_LOGOUT_URL = process.env.GATE_LOGOUT_URL || 'https://gate.lockdev.com/logout';
const REQUIRED_GROUP = (process.env.REQUIRED_GROUP || 'admins').toLowerCase();

const TRACKER_PATH_RE = /^\/(script\.js|recorder\.js|api\/send|api\/record|api\/websites\/[0-9a-f-]{36}\/recorder)$/;

function loadAdminCreds() {
  const raw = fs.readFileSync(ADMIN_SECRET_FILE, 'utf8');
  let username = 'admin';
  let password = '';
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim();
    if (k === 'UMAMI_ADMIN_USERNAME') username = v;
    if (k === 'UMAMI_ADMIN_PASSWORD') password = v;
  }
  if (!password) {
    throw new Error('Missing UMAMI_ADMIN_PASSWORD in secret file');
  }
  return { username, password };
}

function normalizeIp(addr) {
  if (!addr) return '';
  return addr.startsWith('::ffff:') ? addr.slice(7) : addr;
}

function isHealthLoopback(ip) {
  return ip === '127.0.0.1' || ip === '::1' || ip.startsWith('172.') || ip.startsWith('10.');
}

function hasAdminIdentity(headers) {
  const user = String(headers['remote-user'] || '').trim();
  const groupsRaw = String(headers['remote-groups'] || '');
  const groups = groupsRaw
    .split(',')
    .map((g) => g.trim().toLowerCase())
    .filter(Boolean);
  return {
    ok: Boolean(user) && groups.includes(REQUIRED_GROUP),
    user,
    groups
  };
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function mintUmamiToken() {
  const { username, password } = loadAdminCreds();
  const payload = JSON.stringify({ username, password });
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: UPSTREAM_HOST,
        port: UPSTREAM_PORT,
        path: '/api/auth/login',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload)
        },
        timeout: 8000
      },
      (upRes) => {
        const chunks = [];
        upRes.on('data', (c) => chunks.push(c));
        upRes.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (upRes.statusCode !== 200) {
            return reject(new Error(`Upstream login returned ${upRes.statusCode}`));
          }
          try {
            const parsed = JSON.parse(text);
            if (!parsed?.token) return reject(new Error('Upstream login response missing token'));
            resolve(parsed.token);
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('Upstream login timed out')));
    req.end(payload);
  });
}

const SSO_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Signing in with Pocket ID · LockDev Analytics</title>
  <style>
    body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0d1117;color:#e6edf3;font-family:system-ui,-apple-system,sans-serif}
    .card{padding:24px 28px;border:1px solid #30363d;border-radius:12px;background:#161b22;text-align:center;max-width:360px}
    .muted{color:#8b949e;font-size:14px;margin-top:8px}
    a{color:#58a6ff}
  </style>
</head>
<body>
  <div class="card">
    <div id="sso-status">Signing in with Pocket ID…</div>
    <div class="muted" id="sso-sub">Verified by LockDev Passkey</div>
  </div>
  <script src="/_lockdev/sso.js"></script>
</body>
</html>`;

const SSO_JS = `(function () {
  "use strict";
  var statusEl = document.getElementById("sso-status");
  var subEl = document.getElementById("sso-sub");
  var TS_KEY = "lockdev_umami_sso_ts";
  var now = Date.now();
  try {
    var last = Number(sessionStorage.getItem(TS_KEY) || "0");
    if (last > 0 && now - last < 4000) {
      statusEl.textContent = "Pocket ID sign-in paused";
      subEl.innerHTML = 'Retry <a href="/login">auto sign-in</a> or open <a href="/login?manual=1">manual login</a>.';
      return;
    }
    sessionStorage.setItem(TS_KEY, String(now));
  } catch (_) {}

  fetch("/_lockdev/sso", { method: "POST", credentials: "same-origin" })
    .then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    })
    .then(function (data) {
      if (!data || !data.token) throw new Error("Missing session token");
      localStorage.setItem("umami.auth", JSON.stringify(data.token));
      window.location.replace("/");
    })
    .catch(function (err) {
      statusEl.textContent = "Pocket ID sign-in failed";
      subEl.innerHTML = (err && err.message ? err.message + " · " : "") + '<a href="/login">Retry</a>';
    });
})();`;

const LOGOUT_HTML = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8" /><title>Signing out · LockDev Analytics</title></head>
<body><script src="/_lockdev/logout.js"></script></body>
</html>`;

const LOGOUT_JS = `(function () {
  try { localStorage.removeItem("umami.auth"); } catch (_) {}
  window.location.replace(${JSON.stringify(GATE_LOGOUT_URL)});
})();`;

function proxyToUmami(req, res) {
  const headers = { ...req.headers };
  delete headers['remote-user'];
  delete headers['remote-groups'];
  delete headers['remote-name'];
  delete headers['remote-email'];

  const upReq = http.request(
    {
      hostname: UPSTREAM_HOST,
      port: UPSTREAM_PORT,
      path: req.url,
      method: req.method,
      headers
    },
    (upRes) => {
      res.writeHead(upRes.statusCode || 502, upRes.headers);
      upRes.pipe(res);
    }
  );
  upReq.on('error', () => {
    if (!res.headersSent) {
      sendJson(res, 502, { error: 'Umami upstream unavailable' });
    } else {
      res.end();
    }
  });
  req.pipe(upReq);
}

const server = http.createServer(async (req, res) => {
  const peerIp = normalizeIp(req.socket.remoteAddress);
  const url = new URL(req.url || '/', 'http://localhost');
  const pathname = url.pathname;

  // Health checks (local container / LXC health probe)
  if (pathname === '/_lockdev/healthz' || pathname === '/api/heartbeat') {
    if (isHealthLoopback(peerIp) || EDGE_PROXY_IPS.has(peerIp)) {
      if (pathname === '/_lockdev/healthz') return sendJson(res, 200, { ok: true });
      return proxyToUmami(req, res);
    }
    return sendJson(res, 403, { error: 'Forbidden' });
  }

  // First-party tracker/recorder ingestion from VM 110 (lockdev-apps)
  if (APPS_PROXY_IPS.has(peerIp)) {
    if (TRACKER_PATH_RE.test(pathname)) {
      return proxyToUmami(req, res);
    }
    return sendJson(res, 403, { error: 'Forbidden' });
  }

  // Admin UI & Pocket ID auto-SSO strictly from VM 115 Edge Traefik (Tinyauth ForwardAuth)
  if (!EDGE_PROXY_IPS.has(peerIp)) {
    return sendJson(res, 403, { error: 'Forbidden: direct access denied' });
  }

  const identity = hasAdminIdentity(req.headers);

  if (pathname === '/_lockdev/sso.js' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    return res.end(SSO_JS);
  }

  if (pathname === '/_lockdev/logout.js' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    return res.end(LOGOUT_JS);
  }

  if (pathname === '/_lockdev/sso' && req.method === 'POST') {
    if (!identity.ok) {
      return sendJson(res, 403, { error: 'Pocket ID admins identity required' });
    }
    try {
      const token = await mintUmamiToken();
      return sendJson(res, 200, { token, user: identity.user });
    } catch (err) {
      console.error('ERROR umami-sso-proxy token mint failed:', err?.message || err);
      return sendJson(res, 502, { error: 'Failed to establish Umami session' });
    }
  }

  if (pathname === '/login' && req.method === 'GET' && url.searchParams.get('manual') !== '1') {
    if (!identity.ok) {
      return sendJson(res, 403, { error: 'Pocket ID admins identity required' });
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'",
      'X-Content-Type-Options': 'nosniff'
    });
    return res.end(SSO_HTML);
  }

  if (pathname === '/logout' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'",
      'X-Content-Type-Options': 'nosniff'
    });
    return res.end(LOGOUT_HTML);
  }

  return proxyToUmami(req, res);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`umami-sso-proxy listening on :${PORT} -> http://${UPSTREAM_HOST}:${UPSTREAM_PORT}`);
});
