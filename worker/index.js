// 月见猫の灵感 · Cloudflare Workers 动态版 (D1 + R2 + KV)
const SESSION_COOKIE = 'tsukimi_sid';
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB

const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="10" fill="#efe4c9"/>
  <g transform="rotate(-7 32 32)">
    <circle cx="32" cy="32" r="27.5" fill="none" stroke="#9f362b" stroke-width="2.5"/>
    <circle cx="32" cy="32" r="23.5" fill="none" stroke="#9f362b" stroke-width="1" stroke-dasharray="4 2"/>
    <path d="M35 12a20 20 0 1 0 16 32 15.5 15.5 0 1 1-16-32z" fill="#9f362b"/>
    <g transform="translate(41 21) rotate(24) scale(0.24)" fill="#9f362b">
      <ellipse cx="0" cy="4" rx="9.5" ry="7.2"/>
      <ellipse cx="-11" cy="-6" rx="3.5" ry="4.6" transform="rotate(-24 -11 -6)"/>
      <ellipse cx="-4.2" cy="-13" rx="3.4" ry="4.6" transform="rotate(-8 -4.2 -13)"/>
      <ellipse cx="4.2" cy="-13" rx="3.4" ry="4.6" transform="rotate(8 4.2 -13)"/>
      <ellipse cx="11" cy="-6" rx="3.5" ry="4.6" transform="rotate(24 11 -6)"/>
    </g>
    <g transform="translate(48 29) rotate(42) scale(0.18)" fill="#9f362b">
      <ellipse cx="0" cy="4" rx="9.5" ry="7.2"/>
      <ellipse cx="-11" cy="-6" rx="3.5" ry="4.6" transform="rotate(-24 -11 -6)"/>
      <ellipse cx="-4.2" cy="-13" rx="3.4" ry="4.6" transform="rotate(-8 -4.2 -13)"/>
      <ellipse cx="4.2" cy="-13" rx="3.4" ry="4.6" transform="rotate(8 4.2 -13)"/>
      <ellipse cx="11" cy="-6" rx="3.5" ry="4.6" transform="rotate(24 11 -6)"/>
    </g>
    <g transform="translate(34 29) rotate(-14) scale(0.21)" fill="#9f362b">
      <ellipse cx="0" cy="4" rx="9.5" ry="7.2"/>
      <ellipse cx="-11" cy="-6" rx="3.5" ry="4.6" transform="rotate(-24 -11 -6)"/>
      <ellipse cx="-4.2" cy="-13" rx="3.4" ry="4.6" transform="rotate(-8 -4.2 -13)"/>
      <ellipse cx="4.2" cy="-13" rx="3.4" ry="4.6" transform="rotate(8 4.2 -13)"/>
      <ellipse cx="11" cy="-6" rx="3.5" ry="4.6" transform="rotate(24 11 -6)"/>
    </g>
  </g>
</svg>`;

const ALLOWED_PAPERS = new Set(['newsprint', 'aged', 'cream', 'manila', 'kraft']);
const ALLOWED_PINS = new Set(['red-tack', 'brass-tack', 'tape', 'clip', 'teal-tack']);

const MIME_TO_EXT = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
};

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

function logEvent(event, extra = {}) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...extra }));
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

async function sha256Bytes(text) {
  const data = new TextEncoder().encode(text);
  return new Uint8Array(await crypto.subtle.digest('SHA-256', data));
}

async function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !b) return false;
  const ha = await sha256Bytes(a);
  const hb = await sha256Bytes(b);
  let diff = 0;
  for (let i = 0; i < ha.length; i++) diff |= ha[i] ^ hb[i];
  return diff === 0;
}

function randomToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function isAuthenticated(request, env) {
  const cookies = parseCookies(request.headers.get('Cookie'));
  const sid = cookies[SESSION_COOKIE];
  if (!sid) return false;
  const val = await env.SESSIONS.get(`sid:${sid}`);
  return Boolean(val);
}

function normalizeTags(raw) {
  if (Array.isArray(raw)) {
    return raw.map((t) => String(t).trim()).filter(Boolean).slice(0, 12);
  }
  if (typeof raw === 'string') {
    return raw.split(/[,，\s]+/).map((t) => t.trim()).filter(Boolean).slice(0, 12);
  }
  return ['随想'];
}

function formatRow(row) {
  let tags = ['随想'];
  try {
    const parsed = JSON.parse(row.tags);
    if (Array.isArray(parsed) && parsed.length > 0) tags = parsed;
  } catch {}
  return {
    id: row.id,
    title: row.title || '',
    date: row.date,
    tags,
    pinned: Boolean(row.pinned),
    paper: ALLOWED_PAPERS.has(row.paper) ? row.paper : 'newsprint',
    pinStyle: ALLOWED_PINS.has(row.pin_style) ? row.pin_style : 'tape',
    stamp: row.stamp || '',
    image: row.image_url || '',
    imageCaption: row.image_caption || '',
    body: row.body || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function sanitizeImageUrl(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  if (s.startsWith('/media/') || s.startsWith('/images/')) return s;
  if (s.startsWith('https://') || s.startsWith('http://')) return s;
  return '';
}

function buildCookieHeader(sid, maxAge) {
  return `${SESSION_COOKIE}=${encodeURIComponent(sid)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

async function handleApi(request, env, url) {
  const { pathname } = url;
  const method = request.method;

  // Auth status
  if (pathname === '/api/auth/me' && method === 'GET') {
    const authed = await isAuthenticated(request, env);
    return jsonResponse({ authenticated: authed });
  }

  // Login
  if (pathname === '/api/auth/login' && method === 'POST') {
    if (!env.ADMIN_PASSWORD) {
      return jsonResponse({ error: '管理员密码尚未配置' }, 500);
    }
    const payload = await request.json().catch(() => ({}));
    const ok = await safeEqual(String(payload.password ?? ''), env.ADMIN_PASSWORD);
    if (!ok) {
      logEvent('auth_failed');
      return jsonResponse({ error: '密码不对，再试一次吧' }, 401);
    }
    const sid = randomToken();
    await env.SESSIONS.put(`sid:${sid}`, JSON.stringify({ createdAt: Date.now() }), {
      expirationTtl: SESSION_TTL_SECONDS,
    });
    logEvent('auth_login');
    return jsonResponse(
      { ok: true },
      200,
      { 'Set-Cookie': buildCookieHeader(sid, SESSION_TTL_SECONDS) }
    );
  }

  // Logout
  if (pathname === '/api/auth/logout' && method === 'POST') {
    const cookies = parseCookies(request.headers.get('Cookie'));
    const sid = cookies[SESSION_COOKIE];
    if (sid) await env.SESSIONS.delete(`sid:${sid}`);
    return jsonResponse({ ok: true }, 200, { 'Set-Cookie': buildCookieHeader('', 0) });
  }

  // Public list of notes
  if (pathname === '/api/notes' && method === 'GET') {
    const { results } = await env.DB.prepare(
      'SELECT * FROM notes ORDER BY pinned DESC, date DESC, created_at DESC'
    ).all();
    return jsonResponse({ notes: (results || []).map(formatRow) });
  }

  // Everything below requires authentication
  const authed = await isAuthenticated(request, env);
  if (!authed) {
    return jsonResponse({ error: '请先登录管理员密码' }, 401);
  }

  // Export backup JSON
  if (pathname === '/api/export' && method === 'GET') {
    const { results } = await env.DB.prepare(
      'SELECT * FROM notes ORDER BY pinned DESC, date DESC, created_at DESC'
    ).all();
    const notes = (results || []).map(formatRow);
    const today = new Date().toISOString().slice(0, 10);
    return new Response(JSON.stringify({ exportedAt: new Date().toISOString(), notes }, null, 2), {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="tsukimicat-backup-${today}.json"`,
        'Cache-Control': 'no-store',
      },
    });
  }

  // Upload image to R2
  if (pathname === '/api/upload' && method === 'POST') {
    const form = await request.formData();
    const file = form.get('file');
    if (!file || typeof file === 'string') {
      return jsonResponse({ error: '请选择要上传的图片' }, 400);
    }
    const ext = MIME_TO_EXT[file.type];
    if (!ext) {
      return jsonResponse({ error: '仅支持 JPG / PNG / WebP / GIF / SVG 图片' }, 400);
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      return jsonResponse({ error: '图片不能超过 10MB' }, 400);
    }
    const datePrefix = new Date().toISOString().slice(0, 10);
    const rand = crypto.randomUUID().slice(0, 8);
    const key = `${datePrefix}-${rand}.${ext}`;
    const bytes = await file.arrayBuffer();
    await env.MEDIA.put(key, bytes, {
      httpMetadata: { contentType: file.type },
    });
    logEvent('media_uploaded', { key, bytes: file.size, type: file.type });
    return jsonResponse({ ok: true, key, url: `/media/${key}` }, 201);
  }

  // Create note
  if (pathname === '/api/notes' && method === 'POST') {
    const p = await request.json().catch(() => ({}));
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(p.date || ''))
      ? String(p.date)
      : new Date().toISOString().slice(0, 10);
    const title = String(p.title || '').trim().slice(0, 120);
    const tags = normalizeTags(p.tags);
    const pinned = p.pinned ? 1 : 0;
    const paper = ALLOWED_PAPERS.has(p.paper) ? p.paper : 'newsprint';
    const pinStyle = ALLOWED_PINS.has(p.pinStyle) ? p.pinStyle : 'tape';
    const stamp = String(p.stamp || '').trim().slice(0, 20);
    const imageUrl = sanitizeImageUrl(p.image);
    const imageCaption = String(p.imageCaption || '').trim().slice(0, 120);
    const body = String(p.body || '').trim();

    if (!body && !imageUrl) {
      return jsonResponse({ error: '至少写一句话或贴一张照片' }, 400);
    }

    const id = `${date}-${crypto.randomUUID().slice(0, 8)}`;
    const now = Date.now();
    await env.DB.prepare(
      `INSERT INTO notes (id, title, date, tags, pinned, paper, pin_style, stamp, image_url, image_caption, body, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(id, title, date, JSON.stringify(tags), pinned, paper, pinStyle, stamp, imageUrl, imageCaption, body, now, now)
      .run();

    logEvent('note_created', { id });
    return jsonResponse({
      ok: true,
      note: formatRow({
        id, title, date, tags: JSON.stringify(tags), pinned, paper, pin_style: pinStyle,
        stamp, image_url: imageUrl, image_caption: imageCaption, body, created_at: now, updated_at: now,
      }),
    }, 201);
  }

  // Update / Delete note by id
  const noteMatch = pathname.match(/^\/api\/notes\/([a-zA-Z0-9._-]+)$/);
  if (noteMatch) {
    const id = noteMatch[1];

    if (method === 'PUT') {
      const existing = await env.DB.prepare('SELECT * FROM notes WHERE id = ?').bind(id).first();
      if (!existing) return jsonResponse({ error: '找不到这张剪报' }, 404);

      const p = await request.json().catch(() => ({}));
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(p.date || '')) ? String(p.date) : existing.date;
      const title = p.title !== undefined ? String(p.title).trim().slice(0, 120) : existing.title;
      const tags = p.tags !== undefined ? normalizeTags(p.tags) : JSON.parse(existing.tags || '["随想"]');
      const pinned = p.pinned !== undefined ? (p.pinned ? 1 : 0) : existing.pinned;
      const paper = ALLOWED_PAPERS.has(p.paper) ? p.paper : existing.paper;
      const pinStyle = ALLOWED_PINS.has(p.pinStyle) ? p.pinStyle : existing.pin_style;
      const stamp = p.stamp !== undefined ? String(p.stamp).trim().slice(0, 20) : existing.stamp;
      const imageUrl = p.image !== undefined ? sanitizeImageUrl(p.image) : existing.image_url;
      const imageCaption = p.imageCaption !== undefined ? String(p.imageCaption).trim().slice(0, 120) : existing.image_caption;
      const body = p.body !== undefined ? String(p.body).trim() : existing.body;
      const now = Date.now();

      await env.DB.prepare(
        `UPDATE notes SET title=?, date=?, tags=?, pinned=?, paper=?, pin_style=?, stamp=?, image_url=?, image_caption=?, body=?, updated_at=? WHERE id=?`
      )
        .bind(title, date, JSON.stringify(tags), pinned, paper, pinStyle, stamp, imageUrl, imageCaption, body, now, id)
        .run();

      logEvent('note_updated', { id });
      return jsonResponse({
        ok: true,
        note: formatRow({
          id, title, date, tags: JSON.stringify(tags), pinned, paper, pin_style: pinStyle,
          stamp, image_url: imageUrl, image_caption: imageCaption, body, created_at: existing.created_at, updated_at: now,
        }),
      });
    }

    if (method === 'DELETE') {
      const existing = await env.DB.prepare('SELECT image_url FROM notes WHERE id = ?').bind(id).first();
      if (!existing) return jsonResponse({ error: '找不到这张剪报' }, 404);
      await env.DB.prepare('DELETE FROM notes WHERE id = ?').bind(id).run();
      logEvent('note_deleted', { id });
      return jsonResponse({ ok: true });
    }
  }

  return jsonResponse({ error: 'Not Found' }, 404);
}

async function handleMedia(env, key) {
  const safeKey = key.replace(/^\/+/, '');
  if (!safeKey || safeKey.includes('..')) {
    return new Response('Bad Request', { status: 400 });
  }
  const obj = await env.MEDIA.get(safeKey);
  if (!obj) return new Response('Not Found', { status: 404 });

  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  if (!headers.get('Content-Type')) {
    if (safeKey.endsWith('.svg')) headers.set('Content-Type', 'image/svg+xml');
    else if (safeKey.endsWith('.png')) headers.set('Content-Type', 'image/png');
    else if (safeKey.endsWith('.webp')) headers.set('Content-Type', 'image/webp');
    else if (safeKey.endsWith('.gif')) headers.set('Content-Type', 'image/gif');
    else headers.set('Content-Type', 'image/jpeg');
  }
  headers.set('ETag', obj.httpEtag);
  headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  return new Response(obj.body, { headers });
}

const APP_CSS = `
:root {
  --board-base: #b8946b;
  --board-dark: #9c7850;
  --board-frame: #5d3f26;
  --board-frame-light: #7c5636;
  --board-vignette: rgba(54, 34, 16, 0.28);
  --ink: #241d17;
  --ink-soft: #4e4237;
  --ink-muted: #786a5c;
  --rule: rgba(45, 34, 24, 0.28);
  --rule-strong: #2c221a;
  --stamp-red: #9f362b;
  --stamp-indigo: #2e4b63;
  --paper-newsprint: #e4d7bc;
  --paper-aged: #dac7a1;
  --paper-cream: #ebe1c9;
  --paper-manila: #d7bf91;
  --paper-kraft: #caa97c;
  --card-shadow: 0 3px 6px rgba(34, 20, 8, 0.22), 0 10px 22px rgba(34, 20, 8, 0.16);
  --card-shadow-hover: 0 10px 22px rgba(34, 20, 8, 0.28), 0 18px 34px rgba(34, 20, 8, 0.2);
  --font-serif: 'Noto Serif SC', 'Songti SC', 'STSong', 'Source Han Serif SC', Georgia, serif;
  --font-mono: 'IBM Plex Mono', 'Courier New', ui-monospace, monospace;
}
html[data-theme='night'] {
  --board-base: #2a2420;
  --board-dark: #1d1815;
  --board-frame: #15100c;
  --board-frame-light: #352a22;
  --board-vignette: rgba(0, 0, 0, 0.52);
  --ink: #231c16;
  --ink-soft: #483d33;
  --ink-muted: #6f6154;
  --paper-newsprint: #d9cbb0;
  --paper-aged: #cfb992;
  --paper-cream: #dfd3b9;
  --paper-manila: #cab284;
  --paper-kraft: #bc9c70;
  --card-shadow: 0 4px 10px rgba(0, 0, 0, 0.45), 0 12px 26px rgba(0, 0, 0, 0.35);
  --card-shadow-hover: 0 12px 26px rgba(0, 0, 0, 0.55), 0 22px 42px rgba(0, 0, 0, 0.45);
}
*, *::before, *::after { box-sizing: border-box; }
html { scroll-behavior: smooth; }
body {
  margin: 0; min-height: 100vh; color: var(--ink); font-family: var(--font-serif);
  background-color: var(--board-base);
  background-image:
    radial-gradient(circle at 50% 0%, rgba(255, 236, 198, 0.2), transparent 62%),
    radial-gradient(rgba(52, 30, 12, 0.11) 1px, transparent 1px),
    radial-gradient(rgba(255, 244, 218, 0.12) 1px, transparent 1px),
    radial-gradient(ellipse at center, transparent 42%, var(--board-vignette) 100%);
  background-size: 100% 100%, 14px 14px, 21px 21px, 100% 100%;
  background-position: 0 0, 0 0, 7px 11px, 0 0;
  transition: background-color 0.35s ease;
  padding: 20px 14px 48px;
}
html[data-theme='night'] body {
  background-image:
    radial-gradient(circle at 50% 8%, rgba(244, 196, 118, 0.14), transparent 55%),
    radial-gradient(rgba(0, 0, 0, 0.28) 1px, transparent 1px),
    radial-gradient(rgba(255, 230, 190, 0.04) 1px, transparent 1px),
    radial-gradient(ellipse at center, transparent 30%, var(--board-vignette) 100%);
  background-size: 100% 100%, 14px 14px, 23px 23px, 100% 100%;
}
.board-frame {
  max-width: 1180px; margin: 0 auto; padding: 18px;
  background: linear-gradient(135deg, var(--board-frame-light), var(--board-frame) 48%, #472f1b 100%);
  border-radius: 8px;
  box-shadow: 0 22px 54px rgba(20, 12, 6, 0.38), inset 0 2px 1px rgba(255, 235, 200, 0.22), inset 0 -3px 6px rgba(0, 0, 0, 0.38);
}
.board-surface {
  position: relative; min-height: calc(100vh - 96px); padding: 28px 26px 40px; border-radius: 3px;
  background-color: var(--board-base);
  background-image:
    repeating-linear-gradient(45deg, rgba(66, 40, 16, 0.03) 0px, rgba(66, 40, 16, 0.03) 2px, transparent 2px, transparent 6px),
    radial-gradient(rgba(52, 30, 12, 0.14) 1.1px, transparent 1.1px),
    radial-gradient(rgba(255, 240, 210, 0.13) 1px, transparent 1px);
  background-size: 100% 100%, 13px 13px, 19px 19px;
  background-position: 0 0, 0 0, 6px 9px;
  box-shadow: inset 0 0 28px rgba(42, 24, 10, 0.36);
}
.paper-texture {
  position: relative;
  background-image:
    url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='180' height='180'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.82' numOctaves='3' stitchTiles='stitch'/%3E%3CfeColorMatrix type='saturate' values='0'/%3E%3C/filter%3E%3Crect width='180' height='180' filter='url(%23n)' opacity='0.14'/%3E%3C/svg%3E"),
    radial-gradient(ellipse 38px 26px at 84% 16%, rgba(122, 82, 34, 0.12), transparent 72%),
    radial-gradient(ellipse 52px 34px at 14% 88%, rgba(110, 74, 30, 0.11), transparent 70%),
    linear-gradient(176deg, rgba(255, 248, 228, 0.24) 0%, transparent 26%, rgba(92, 62, 26, 0.11) 100%),
    repeating-linear-gradient(0deg, rgba(56, 40, 20, 0.025) 0px, rgba(56, 40, 20, 0.025) 1px, transparent 1px, transparent 3px);
  box-shadow: inset 0 0 26px rgba(96, 62, 24, 0.22), inset 0 0 4px rgba(72, 44, 16, 0.28);
}
.masthead {
  position: relative; max-width: 920px; margin: 0 auto 26px; padding: 20px 28px 18px;
  background-color: var(--paper-newsprint); border: 1px solid rgba(74, 52, 28, 0.38);
  box-shadow: inset 0 0 34px rgba(96, 62, 24, 0.22), inset 0 0 3px rgba(62, 38, 14, 0.34), var(--card-shadow);
  transform: rotate(-0.35deg);
}
.masthead::before, .masthead::after {
  content: ''; position: absolute; top: 10px; width: 68px; height: 22px;
  background: rgba(232, 214, 168, 0.72); border: 1px solid rgba(120, 96, 56, 0.22); box-shadow: 0 1px 3px rgba(0,0,0,0.14);
}
.masthead::before { left: -18px; transform: rotate(-32deg); }
.masthead::after { right: -18px; transform: rotate(32deg); }
.masthead-meta {
  display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px;
  padding-bottom: 8px; border-bottom: 2px solid var(--rule-strong);
  font-family: var(--font-mono); font-size: 0.74rem; letter-spacing: 0.06em; color: var(--ink-soft);
}
.masthead-title-row { display: flex; align-items: center; justify-content: center; gap: 14px; padding: 16px 0 10px; }
.masthead-emblem { width: 56px; height: 56px; flex-shrink: 0; transform: rotate(-7deg); opacity: 0.88; mix-blend-mode: multiply; }
.masthead-title { margin: 0; font-size: clamp(1.9rem, 4.4vw, 3.05rem); font-weight: 900; letter-spacing: 0.1em; line-height: 1.15; color: var(--ink); text-shadow: 1px 1px 0 rgba(255,255,255,0.65); }
.masthead-subrow { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; padding-top: 8px; border-top: 3px double var(--rule-strong); font-size: 0.88rem; color: var(--ink-soft); }
.masthead-tagline { margin: 0; font-style: italic; letter-spacing: 0.04em; }
.masthead-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.theme-toggle, .admin-btn {
  appearance: none; border: 1px solid var(--rule-strong); background: transparent; color: var(--ink);
  font-family: var(--font-mono); font-size: 0.75rem; padding: 4px 10px; cursor: pointer; letter-spacing: 0.04em;
  transition: background-color 0.2s ease, color 0.2s ease;
}
.theme-toggle:hover { background: var(--ink); color: var(--paper-cream); }
.admin-btn { border-color: var(--stamp-red); color: var(--stamp-red); }
.admin-btn:hover { background: var(--stamp-red); color: #f9f3e8; }
.control-strip {
  position: relative; max-width: 980px; margin: 0 auto 30px; padding: 14px 18px;
  background-color: var(--paper-cream); border: 1px dashed rgba(62, 46, 30, 0.38);
  box-shadow: 0 3px 10px rgba(32, 20, 8, 0.18); display: flex; flex-direction: column; gap: 12px;
}
.control-top { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.search-wrap { position: relative; flex: 1 1 240px; }
.search-input {
  width: 100%; padding: 8px 12px 8px 34px; border: 1px solid rgba(56, 42, 28, 0.42);
  background: rgba(255, 252, 245, 0.78); color: var(--ink); font-family: var(--font-serif); font-size: 0.92rem; border-radius: 1px; outline: none;
}
.search-input:focus { border-color: var(--stamp-red); box-shadow: 0 0 0 2px rgba(159, 54, 43, 0.14); }
.search-icon { position: absolute; left: 11px; top: 50%; transform: translateY(-50%); width: 15px; height: 15px; color: var(--ink-muted); pointer-events: none; }
.random-btn {
  appearance: none; border: 1px solid var(--stamp-red); background: transparent; color: var(--stamp-red);
  font-family: var(--font-serif); font-weight: 600; font-size: 0.88rem; padding: 7px 14px; cursor: pointer;
}
.random-btn:hover { background: var(--stamp-red); color: #f9f3e8; }
.result-count { font-family: var(--font-mono); font-size: 0.76rem; color: var(--ink-muted); margin-left: auto; }
.tag-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; padding-top: 8px; border-top: 1px solid var(--rule); }
.tag-btn {
  appearance: none; border: 1px solid rgba(58, 44, 30, 0.34); background: rgba(235, 224, 198, 0.55);
  color: var(--ink-soft); font-family: var(--font-serif); font-size: 0.8rem; padding: 3px 10px; cursor: pointer;
}
.tag-btn:hover { border-color: var(--ink); color: var(--ink); }
.tag-btn.active { background: var(--ink); color: var(--paper-cream); border-color: var(--ink); }
.board-grid { column-count: 3; column-gap: 26px; max-width: 1080px; margin: 0 auto; }
@media (max-width: 980px) { .board-grid { column-count: 2; column-gap: 22px; } }
@media (max-width: 640px) {
  body { padding: 10px 8px 32px; }
  .board-frame { padding: 10px; }
  .board-surface { padding: 18px 14px 30px; }
  .masthead { padding: 16px 16px 14px; }
  .board-grid { column-count: 1; }
}
.clipping {
  break-inside: avoid; position: relative; display: inline-block; width: 100%; margin: 0 0 28px; padding: 24px 20px 18px;
  border: 1px solid rgba(74, 52, 28, 0.36); border-radius: 2px;
  box-shadow: inset 0 0 28px rgba(96, 60, 20, 0.2), inset 0 0 2px rgba(62, 38, 14, 0.35), var(--card-shadow);
  cursor: pointer; transform: rotate(var(--tilt, 0deg)); transition: transform 0.22s ease, box-shadow 0.22s ease; vertical-align: top;
}
.clipping:hover { transform: rotate(0deg) translateY(-5px); box-shadow: inset 0 0 24px rgba(96, 60, 20, 0.16), var(--card-shadow-hover); z-index: 4; }
.clipping.is-hidden { display: none; }
.clipping.is-highlight { outline: 2px solid var(--stamp-red); outline-offset: 4px; }
.clipping[data-paper='newsprint'] { background-color: var(--paper-newsprint); }
.clipping[data-paper='aged'] { background-color: var(--paper-aged); }
.clipping[data-paper='cream'] { background-color: var(--paper-cream); }
.clipping[data-paper='manila'] { background-color: var(--paper-manila); }
.clipping[data-paper='kraft'] { background-color: var(--paper-kraft); }
.clipping::before {
  content: ''; position: absolute; right: 10px; bottom: 8px; width: 28px; height: 28px;
  background-repeat: no-repeat; background-position: center; background-size: contain;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 48 48' fill='%239f362b'%3E%3Cellipse cx='24' cy='31' rx='9.5' ry='7.5'/%3E%3Cellipse cx='12.5' cy='21' rx='3.7' ry='4.8' transform='rotate(-22 12.5 21)'/%3E%3Cellipse cx='19.5' cy='13.5' rx='3.6' ry='4.8' transform='rotate(-8 19.5 13.5)'/%3E%3Cellipse cx='28.5' cy='13.5' rx='3.6' ry='4.8' transform='rotate(8 28.5 13.5)'/%3E%3Cellipse cx='35.5' cy='21' rx='3.7' ry='4.8' transform='rotate(22 35.5 21)'/%3E%3C/svg%3E");
  opacity: 0.24; transform: rotate(-16deg); pointer-events: none; transition: opacity 0.2s ease, transform 0.2s ease;
}
.clipping:hover::before { opacity: 0.42; transform: rotate(-10deg) scale(1.06); }
.clipping::after {
  content: ''; position: absolute; right: 0; bottom: 0; width: 18px; height: 18px;
  background: linear-gradient(135deg, rgba(255,245,224,0.28) 46%, rgba(68,44,18,0.26) 50%, rgba(52,34,14,0.12) 100%);
  box-shadow: -2px -2px 4px rgba(48,30,12,0.12); pointer-events: none;
}
.fastener { position: absolute; z-index: 3; pointer-events: none; }
.fastener--red-tack, .fastener--brass-tack, .fastener--teal-tack {
  top: -8px; left: 50%; width: 16px; height: 16px; transform: translateX(-50%); border-radius: 50%;
  box-shadow: inset -2px -3px 4px rgba(0,0,0,0.35), inset 2px 2px 3px rgba(255,255,255,0.45), 0 3px 4px rgba(0,0,0,0.32);
}
.fastener--red-tack { background: #b1372c; }
.fastener--brass-tack { background: #c59b45; }
.fastener--teal-tack { background: #3f6f70; }
.fastener--tape {
  top: -11px; left: 50%; width: 76px; height: 22px; transform: translateX(-50%) rotate(-2.5deg);
  background: linear-gradient(90deg, rgba(204,178,124,0.62), rgba(226,206,160,0.72) 48%, rgba(196,170,114,0.6));
  border-left: 1px dashed rgba(98,72,38,0.34); border-right: 1px dashed rgba(98,72,38,0.34);
  box-shadow: inset 0 0 6px rgba(102,72,30,0.18), 0 2px 4px rgba(24,14,6,0.22);
}
.fastener--clip {
  top: -14px; right: 22px; width: 14px; height: 30px; border: 2.5px solid #595550; border-bottom: none;
  border-radius: 8px 8px 0 0; box-shadow: 1px 2px 2px rgba(0,0,0,0.24);
}
.fastener--clip::before {
  content: ''; position: absolute; top: 6px; left: 2px; right: 2px; bottom: -6px;
  border: 2px solid #756f68; border-bottom: none; border-radius: 5px 5px 0 0;
}
.clipping-header {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding-bottom: 6px; margin-bottom: 10px; border-bottom: 1px solid var(--rule);
  font-family: var(--font-mono); font-size: 0.72rem; color: var(--ink-muted); letter-spacing: 0.04em;
}
.stamp {
  display: inline-block; padding: 1px 6px; border: 1.5px solid var(--stamp-red); color: var(--stamp-red);
  font-family: var(--font-serif); font-size: 0.7rem; font-weight: 700; letter-spacing: 0.08em; transform: rotate(-4deg); opacity: 0.88;
}
.clipping-title { margin: 0 0 8px; font-size: 1.24rem; font-weight: 700; line-height: 1.38; color: var(--ink); }
.photo-print-wrap { margin: 6px 0 12px; display: flex; flex-direction: column; align-items: center; }
.photo-print {
  position: relative; display: inline-block; max-width: 100%; border: 11px solid transparent;
  border-image-source: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='36' height='36' viewBox='0 0 36 36'%3E%3Cpath fill='%23f6f1e4' d='M12 12H24V24H12Z M12 12V3L14 0L16 3L18 0L20 3L22 0L24 3V12Z M12 24V33L14 36L16 33L18 36L20 33L22 36L24 33V24Z M12 12H3L0 14L3 16L0 18L3 20L0 22L3 24H12Z M24 12H33L36 14L33 16L36 18L33 20L36 22L33 24H24Z M12 12H3L1 10L3 7L1 4L4 1L7 3L10 1L12 3Z M24 12V3L26 1L29 3L32 1L35 4L33 7L35 10L33 12Z M12 24V33L10 35L7 33L4 35L1 32L3 29L1 26L3 24Z M24 24H33L35 26L33 29L35 32L32 35L29 33L26 35L24 33Z'/%3E%3C/svg%3E");
  border-image-slice: 12 fill; border-image-width: 11px; border-image-repeat: round;
  filter: drop-shadow(0 3px 5px rgba(34,20,8,0.28)); transform: rotate(-0.8deg); transition: transform 0.22s ease;
}
.clipping:hover .photo-print { transform: rotate(0deg); }
.photo-print-img { display: block; width: 100%; height: auto; max-height: 300px; object-fit: cover; filter: sepia(0.1) contrast(1.03) saturate(0.92); }
.photo-caption { margin: 8px 2px 2px; font-family: var(--font-serif); font-size: 0.78rem; font-style: italic; color: var(--ink-muted); text-align: center; }
.clipping-body { font-size: 0.96rem; line-height: 1.78; color: var(--ink-soft); }
.clipping-body p { margin: 0 0 10px; }
.clipping-body strong { color: var(--ink); background: linear-gradient(transparent 62%, rgba(196,134,62,0.24) 62%); }
.clipping-body blockquote { margin: 10px 0; padding: 6px 12px; border-left: 3px solid var(--stamp-red); background: rgba(80,56,30,0.05); color: var(--ink); font-style: italic; }
.clipping-body ul, .clipping-body ol { margin: 8px 0; padding-left: 20px; }
.clipping-body li { margin-bottom: 4px; }
.clipping-footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-top: 14px; padding-top: 8px; padding-right: 30px; border-top: 1px dotted var(--rule); }
.clipping-tags { display: flex; flex-wrap: wrap; gap: 6px; }
.clipping-tag { font-family: var(--font-mono); font-size: 0.7rem; color: var(--stamp-indigo); }
.expand-hint { font-family: var(--font-mono); font-size: 0.68rem; color: var(--ink-muted); }
.empty-state { display: none; max-width: 460px; margin: 24px auto; padding: 26px 24px; text-align: center; background-color: var(--paper-newsprint); border: 1px dashed var(--rule-strong); box-shadow: var(--card-shadow); color: var(--ink-soft); }
.empty-state.is-visible { display: block; }
.colophon { max-width: 720px; margin: 34px auto 0; padding: 14px 20px; text-align: center; background-color: var(--paper-aged); border: 1px solid rgba(58,44,28,0.28); box-shadow: 0 3px 10px rgba(32,20,8,0.16); transform: rotate(0.4deg); font-size: 0.82rem; color: var(--ink-soft); }
.colophon-stats { font-family: var(--font-mono); font-size: 0.74rem; color: var(--ink-muted); margin-bottom: 4px; }
.reader-backdrop, .modal-backdrop {
  position: fixed; inset: 0; z-index: 50; display: none; align-items: center; justify-content: center; padding: 20px;
  background: rgba(22, 16, 10, 0.68); backdrop-filter: blur(2px);
}
.reader-backdrop.is-open, .modal-backdrop.is-open { display: flex; }
.reader-sheet, .admin-sheet {
  position: relative; width: 100%; max-width: 680px; max-height: 88vh; overflow-y: auto; padding: 28px 28px 24px;
  background-color: var(--paper-cream); border: 1px solid rgba(58,44,28,0.35); box-shadow: 0 24px 60px rgba(0,0,0,0.48);
}
.admin-sheet { max-width: 780px; }
.reader-close {
  appearance: none; position: sticky; float: right; top: 0; border: 1px solid var(--rule-strong);
  background: var(--paper-cream); color: var(--ink); font-family: var(--font-mono); font-size: 0.78rem; padding: 3px 10px; cursor: pointer; z-index: 2;
}
.reader-close:hover { background: var(--ink); color: var(--paper-cream); }
.reader-meta { font-family: var(--font-mono); font-size: 0.76rem; color: var(--ink-muted); padding-bottom: 10px; margin-bottom: 14px; border-bottom: 2px solid var(--rule-strong); }
.reader-title { margin: 0 0 14px; font-size: 1.65rem; font-weight: 800; line-height: 1.32; color: var(--ink); }
.reader-body { font-size: 1.04rem; line-height: 1.9; color: var(--ink-soft); }
.reader-body blockquote { margin: 14px 0; padding: 8px 16px; border-left: 3px solid var(--stamp-red); background: rgba(80,56,30,0.06); color: var(--ink); font-style: italic; }
.reader-body strong { color: var(--ink); background: linear-gradient(transparent 62%, rgba(196,134,62,0.25) 62%); }
.reader-nav { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px; margin-top: 22px; padding-top: 12px; border-top: 3px double var(--rule-strong); }
.reader-nav-btn { appearance: none; border: 1px solid rgba(58,44,28,0.36); background: transparent; color: var(--ink); font-family: var(--font-serif); font-size: 0.85rem; padding: 5px 12px; cursor: pointer; }
.reader-nav-btn:hover { background: var(--ink); color: var(--paper-cream); }
.reader-nav-btn:disabled { opacity: 0.38; cursor: not-allowed; }
.reader-nav-btn--danger { border-color: var(--stamp-red); color: var(--stamp-red); }
.reader-nav-btn--danger:hover { background: var(--stamp-red); color: #f9f3e8; }
/* Admin form */
.admin-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
@media (max-width: 640px) { .admin-grid { grid-template-columns: 1fr; } .reader-sheet, .admin-sheet { padding: 20px 16px; } }
.field { display: flex; flex-direction: column; gap: 5px; margin-bottom: 12px; }
.field label { font-family: var(--font-mono); font-size: 0.72rem; color: var(--ink-soft); }
.field input, .field select, .field textarea {
  width: 100%; padding: 8px 10px; border: 1px solid rgba(68,48,28,0.42);
  background: rgba(255,252,245,0.82); color: var(--ink); font-family: var(--font-serif); font-size: 0.92rem; outline: none;
}
.field textarea { min-height: 140px; resize: vertical; line-height: 1.7; }
.field input:focus, .field select:focus, .field textarea:focus { border-color: var(--stamp-red); }
.btn-primary {
  appearance: none; border: 1px solid var(--stamp-red); background: var(--stamp-red); color: #f9f3e8;
  font-family: var(--font-serif); font-weight: 700; font-size: 0.9rem; padding: 8px 18px; cursor: pointer;
}
.btn-primary:hover { background: #842a21; }
.btn-primary:disabled { opacity: 0.5; cursor: not-allowed; }
.status-msg { margin-top: 10px; font-size: 0.86rem; color: var(--stamp-red); min-height: 1.2em; }
.status-msg.is-ok { color: #2f6b47; }
.admin-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding-bottom: 10px; margin-bottom: 14px; border-bottom: 2px solid var(--rule-strong); }
.admin-note-list { margin-top: 18px; padding-top: 14px; border-top: 2px dashed var(--rule); display: flex; flex-direction: column; gap: 8px; }
.admin-note-item { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 10px; background: rgba(255,250,238,0.62); border: 1px solid rgba(74,52,28,0.24); font-size: 0.88rem; }
.admin-note-meta { font-family: var(--font-mono); font-size: 0.7rem; color: var(--ink-muted); }
.swatch-row { display: flex; flex-wrap: wrap; gap: 6px; }
.swatch-btn { appearance: none; display: inline-flex; align-items: center; gap: 5px; padding: 4px 8px; border: 1px solid rgba(58,44,28,0.34); background: rgba(255,252,245,0.7); font-family: var(--font-mono); font-size: 0.7rem; cursor: pointer; color: var(--ink-soft); }
.swatch-btn.active { border-color: var(--ink); color: var(--ink); font-weight: 700; box-shadow: 0 0 0 1px var(--ink); }
.swatch-dot { width: 12px; height: 12px; border: 1px solid rgba(58,44,28,0.35); }
.loading-note { text-align: center; padding: 36px 20px; font-family: var(--font-mono); font-size: 0.86rem; color: var(--ink-soft); background: var(--paper-newsprint); border: 1px dashed var(--rule-strong); max-width: 420px; margin: 20px auto; }
`;

const INDEX_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  <title>月见猫の灵感 · 旧报公告栏</title>
  <style>${APP_CSS}</style>
  <script>
    try { if (localStorage.getItem('tsukimi-theme') === 'night') document.documentElement.setAttribute('data-theme', 'night'); } catch (_) {}
  </script>
</head>
<body>
  <div class="board-frame">
    <div class="board-surface">
      <header class="masthead paper-texture">
        <div class="masthead-meta">
          <span id="metaVol">VOL. 01 · NO. --</span>
          <span id="metaLatest">最新张贴：----.--.--</span>
          <span>D1 + R2 · 动态档案</span>
        </div>
        <div class="masthead-title-row">
          <svg class="masthead-emblem" viewBox="0 0 64 64" aria-hidden="true">
            <defs>
              <filter id="stamp-rough" x="-10%" y="-10%" width="120%" height="120%">
                <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="7" result="noise"/>
                <feDisplacementMap in="SourceGraphic" in2="noise" scale="1.1" xChannelSelector="R" yChannelSelector="G"/>
              </filter>
            </defs>
            <g filter="url(#stamp-rough)">
              <circle cx="32" cy="32" r="28" fill="none" stroke="#9f362b" stroke-width="2.4"/>
              <circle cx="32" cy="32" r="24" fill="none" stroke="#9f362b" stroke-width="0.95" stroke-dasharray="4 2"/>
              <path d="M35 12a20 20 0 1 0 16 32 15.5 15.5 0 1 1-16-32z" fill="#9f362b"/>
              <g transform="translate(41 21) rotate(24) scale(0.24)" fill="#9f362b">
                <ellipse cx="0" cy="4" rx="9.5" ry="7.2"/>
                <ellipse cx="-11" cy="-6" rx="3.5" ry="4.6" transform="rotate(-24 -11 -6)"/>
                <ellipse cx="-4.2" cy="-13" rx="3.4" ry="4.6" transform="rotate(-8 -4.2 -13)"/>
                <ellipse cx="4.2" cy="-13" rx="3.4" ry="4.6" transform="rotate(8 4.2 -13)"/>
                <ellipse cx="11" cy="-6" rx="3.5" ry="4.6" transform="rotate(24 11 -6)"/>
              </g>
              <g transform="translate(48 29) rotate(42) scale(0.18)" fill="#9f362b">
                <ellipse cx="0" cy="4" rx="9.5" ry="7.2"/>
                <ellipse cx="-11" cy="-6" rx="3.5" ry="4.6" transform="rotate(-24 -11 -6)"/>
                <ellipse cx="-4.2" cy="-13" rx="3.4" ry="4.6" transform="rotate(-8 -4.2 -13)"/>
                <ellipse cx="4.2" cy="-13" rx="3.4" ry="4.6" transform="rotate(8 4.2 -13)"/>
                <ellipse cx="11" cy="-6" rx="3.5" ry="4.6" transform="rotate(24 11 -6)"/>
              </g>
              <g transform="translate(34 29) rotate(-14) scale(0.21)" fill="#9f362b">
                <ellipse cx="0" cy="4" rx="9.5" ry="7.2"/>
                <ellipse cx="-11" cy="-6" rx="3.5" ry="4.6" transform="rotate(-24 -11 -6)"/>
                <ellipse cx="-4.2" cy="-13" rx="3.4" ry="4.6" transform="rotate(-8 -4.2 -13)"/>
                <ellipse cx="4.2" cy="-13" rx="3.4" ry="4.6" transform="rotate(8 4.2 -13)"/>
                <ellipse cx="11" cy="-6" rx="3.5" ry="4.6" transform="rotate(24 11 -6)"/>
              </g>
            </g>
          </svg>
          <h1 class="masthead-title">月见猫の灵感</h1>
        </div>
        <div class="masthead-subrow">
          <p class="masthead-tagline">夜色未深，先把路过的念头钉在公告栏上。</p>
          <div class="masthead-actions">
            <button type="button" class="admin-btn" id="openAdminBtn">✎ 写剪报</button>
            <button type="button" class="theme-toggle" id="themeToggle">深夜台灯</button>
          </div>
        </div>
      </header>

      <section class="control-strip paper-texture" aria-label="检索与筛选">
        <div class="control-top">
          <div class="search-wrap">
            <svg class="search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>
            </svg>
            <input type="search" id="searchInput" class="search-input" placeholder="检索剪报标题、正文或标签…" autocomplete="off" />
          </div>
          <button type="button" id="randomBtn" class="random-btn">随机翻阅一张</button>
          <span class="result-count" id="resultCount">加载中…</span>
        </div>
        <div class="tag-bar" id="tagBar"></div>
      </section>

      <main>
        <div class="loading-note" id="loadingNote">正在从云端软木板取下剪报…</div>
        <div class="board-grid" id="boardGrid"></div>
        <div class="empty-state paper-texture" id="emptyState">
          <p>公告栏上暂时没有符合条件的剪报。</p>
          <p>换个关键词试试，或点「全部」重新查看。</p>
        </div>
      </main>

      <footer class="colophon paper-texture">
        <div class="colophon-stats" id="colophonStats">正在统计…</div>
        <div>托管于 Cloudflare Workers · 文字存 D1 · 冲印照片存 R2 · 会话存 KV</div>
      </footer>
    </div>
  </div>

  <!-- Reader Modal -->
  <div class="reader-backdrop" id="readerBackdrop" role="dialog" aria-modal="true">
    <div class="reader-sheet paper-texture">
      <button type="button" class="reader-close" id="readerClose">收起 ×</button>
      <div class="reader-meta" id="readerMeta"></div>
      <h2 class="reader-title" id="readerTitle"></h2>
      <div id="readerPhoto" style="margin:10px 0 18px;display:none;"></div>
      <div class="reader-body" id="readerBody"></div>
      <div class="reader-nav">
        <button type="button" class="reader-nav-btn" id="readerPrev">← 上一张</button>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="reader-nav-btn" id="readerRandom">再翻一张</button>
          <button type="button" class="reader-nav-btn" id="readerEdit" style="display:none;">编辑</button>
          <button type="button" class="reader-nav-btn reader-nav-btn--danger" id="readerDelete" style="display:none;">删除</button>
        </div>
        <button type="button" class="reader-nav-btn" id="readerNext">下一张 →</button>
      </div>
    </div>
  </div>

  <!-- Admin Modal (Login + Composer + Manage) -->
  <div class="modal-backdrop" id="adminBackdrop" role="dialog" aria-modal="true">
    <div class="admin-sheet paper-texture">
      <button type="button" class="reader-close" id="adminClose">收起 ×</button>

      <!-- Login View -->
      <div id="loginView">
        <div class="reader-meta">ADMIN · 仅限站长</div>
        <h2 class="reader-title" style="font-size:1.35rem;">输入管理员密码</h2>
        <form id="loginForm">
          <div class="field">
            <label for="passwordInput">管理密码（验证后本机 7 天内免登录）</label>
            <input type="password" id="passwordInput" placeholder="输入密码…" autocomplete="current-password" required />
          </div>
          <button type="submit" class="btn-primary" id="loginSubmitBtn">解锁公告栏</button>
          <div class="status-msg" id="loginStatus"></div>
        </form>
      </div>

      <!-- Editor View -->
      <div id="editorView" style="display:none;">
        <div class="admin-toolbar">
          <strong id="editorHeading">贴一张新剪报</strong>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <a href="/api/export" class="reader-nav-btn" style="text-decoration:none;">导出备份</a>
            <button type="button" class="reader-nav-btn" id="newNoteBtn">新建</button>
            <button type="button" class="reader-nav-btn" id="logoutBtn">退出登录</button>
          </div>
        </div>

        <form id="noteForm">
          <input type="hidden" id="editId" value="" />
          <div class="admin-grid">
            <div class="field">
              <label for="fTitle">标题（可选）</label>
              <input id="fTitle" type="text" placeholder="留空也很好看" />
            </div>
            <div class="field">
              <label for="fDate">日期</label>
              <input id="fDate" type="date" required />
            </div>
          </div>

          <div class="field">
            <label for="fTags">标签（逗号或空格分隔）</label>
            <input id="fTags" type="text" value="随想" placeholder="例如：灵感, 夜晚, 照片" />
          </div>

          <div class="admin-grid">
            <div class="field">
              <label>纸张底色</label>
              <div class="swatch-row" id="paperSwatches">
                <button type="button" class="swatch-btn active" data-paper="newsprint"><span class="swatch-dot" style="background:#e4d7bc"></span>旧报</button>
                <button type="button" class="swatch-btn" data-paper="aged"><span class="swatch-dot" style="background:#dac7a1"></span>泛黄</button>
                <button type="button" class="swatch-btn" data-paper="cream"><span class="swatch-dot" style="background:#ebe1c9"></span>米白</button>
                <button type="button" class="swatch-btn" data-paper="manila"><span class="swatch-dot" style="background:#d7bf91"></span>档案黄</button>
                <button type="button" class="swatch-btn" data-paper="kraft"><span class="swatch-dot" style="background:#caa97c"></span>牛皮</button>
              </div>
            </div>
            <div class="field">
              <label for="fPin">固定方式</label>
              <select id="fPin">
                <option value="tape">和纸胶带</option>
                <option value="red-tack">红图钉</option>
                <option value="brass-tack">黄铜图钉</option>
                <option value="teal-tack">青色图钉</option>
                <option value="clip">回形针</option>
              </select>
            </div>
          </div>

          <div class="admin-grid">
            <div class="field">
              <label for="fStamp">右上角印章（可选）</label>
              <input id="fStamp" type="text" placeholder="如：置顶剪报 / 冲印样张" />
            </div>
            <div class="field" style="justify-content:center;padding-top:16px;">
              <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.86rem;">
                <input id="fPinned" type="checkbox" style="width:auto;" /> 置顶在最前面
              </label>
            </div>
          </div>

          <div class="admin-grid">
            <div class="field">
              <label for="fPhotoFile">上传照片到 R2（自动套白色锯齿边）</label>
              <input id="fPhotoFile" type="file" accept="image/*" />
            </div>
            <div class="field">
              <label for="fPhotoUrl">或填写图片链接</label>
              <input id="fPhotoUrl" type="text" placeholder="/media/... 或 https://..." />
            </div>
          </div>

          <div class="field">
            <label for="fPhotoCaption">照片下方短注（可选）</label>
            <input id="fPhotoCaption" type="text" placeholder="如：2026.12 · 晚风与窗灯" />
          </div>

          <div id="fPreviewWrap" class="photo-print-wrap" style="display:none;">
            <div class="photo-print"><img id="fPreviewImg" class="photo-print-img" alt="预览" /></div>
            <div class="photo-caption" id="fPreviewCap"></div>
          </div>

          <div class="field">
            <label for="fBody">正文（支持 **加粗**、> 引用、- 列表）</label>
            <textarea id="fBody" placeholder="写下一段路过脑海的灵感…"></textarea>
          </div>

          <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
            <button type="submit" class="btn-primary" id="saveNoteBtn">贴上公告栏</button>
            <button type="button" class="reader-nav-btn" id="cancelEditBtn">重置表单</button>
          </div>
          <div class="status-msg" id="editorStatus"></div>
        </form>

        <div class="admin-note-list" id="adminNoteList"></div>
      </div>
    </div>
  </div>

  <script>
    const root = document.documentElement;
    const themeToggle = document.getElementById('themeToggle');
    function syncTheme() { themeToggle.textContent = root.getAttribute('data-theme') === 'night' ? '日光软木' : '深夜台灯'; }
    syncTheme();
    themeToggle.addEventListener('click', () => {
      const next = root.getAttribute('data-theme') === 'night' ? 'day' : 'night';
      if (next === 'night') root.setAttribute('data-theme', 'night'); else root.removeAttribute('data-theme');
      try { localStorage.setItem('tsukimi-theme', next); } catch (_) {}
      syncTheme();
    });

    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    function renderMd(md) {
      const lines = esc(md || '').split(/\\r?\\n/);
      let out = '', inUl = false, inOl = false, inQuote = false;
      const closeLists = () => {
        if (inUl) { out += '</ul>'; inUl = false; }
        if (inOl) { out += '</ol>'; inOl = false; }
        if (inQuote) { out += '</blockquote>'; inQuote = false; }
      };
      const inline = (t) => t
        .replace(/\\*\\*(.+?)\\*\\*/g, '<strong>$1</strong>')
        .replace(/\`([^\`]+)\`/g, '<code>$1</code>');
      for (const raw of lines) {
        const line = raw.trim();
        if (!line) { closeLists(); continue; }
        if (line.startsWith('&gt; ')) {
          if (inUl || inOl) closeLists();
          if (!inQuote) { out += '<blockquote>'; inQuote = true; }
          out += '<p>' + inline(line.slice(5)) + '</p>';
        } else if (/^[-*]\\s+/.test(line)) {
          if (inOl || inQuote) closeLists();
          if (!inUl) { out += '<ul>'; inUl = true; }
          out += '<li>' + inline(line.replace(/^[-*]\\s+/, '')) + '</li>';
        } else if (/^\\d+\\.\\s+/.test(line)) {
          if (inUl || inQuote) closeLists();
          if (!inOl) { out += '<ol>'; inOl = true; }
          out += '<li>' + inline(line.replace(/^\\d+\\.\\s+/, '')) + '</li>';
        } else {
          closeLists();
          out += '<p>' + inline(line) + '</p>';
        }
      }
      closeLists();
      return out;
    }

    const tilts = [-1.4, 0.9, -0.6, 1.3, -1.1, 0.6, -0.9, 1.1];
    let allNotes = [];
    let activeTag = '__all__';
    let isAuthed = false;
    let currentNoteId = null;
    let selectedPaper = 'newsprint';

    const boardGrid = document.getElementById('boardGrid');
    const tagBar = document.getElementById('tagBar');
    const loadingNote = document.getElementById('loadingNote');
    const emptyState = document.getElementById('emptyState');
    const searchInput = document.getElementById('searchInput');
    const resultCount = document.getElementById('resultCount');
    const metaVol = document.getElementById('metaVol');
    const metaLatest = document.getElementById('metaLatest');
    const colophonStats = document.getElementById('colophonStats');

    function getFilteredNotes() {
      const q = searchInput.value.trim().toLowerCase();
      return allNotes.filter((n) => {
        const tagOk = activeTag === '__all__' || n.tags.includes(activeTag);
        const searchStr = (n.title + ' ' + n.tags.join(' ') + ' ' + n.body + ' ' + n.imageCaption).toLowerCase();
        return tagOk && (!q || searchStr.includes(q));
      });
    }

    function renderTags() {
      const counts = new Map();
      for (const n of allNotes) for (const t of n.tags) counts.set(t, (counts.get(t) || 0) + 1);
      const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
      tagBar.innerHTML =
        '<button type="button" class="tag-btn ' + (activeTag === '__all__' ? 'active' : '') + '" data-tag="__all__">全部 (' + allNotes.length + ')</button>' +
        sorted.map(([t, c]) => '<button type="button" class="tag-btn ' + (activeTag === t ? 'active' : '') + '" data-tag="' + esc(t) + '">#' + esc(t) + ' (' + c + ')</button>').join('');
      tagBar.querySelectorAll('.tag-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          activeTag = btn.dataset.tag;
          renderTags();
          renderBoard();
        });
      });
    }

    function renderBoard() {
      const list = getFilteredNotes();
      resultCount.textContent = '显示 ' + list.length + ' / ' + allNotes.length + ' 张剪报';
      emptyState.classList.toggle('is-visible', allNotes.length > 0 && list.length === 0);
      boardGrid.innerHTML = list.map((n, idx) => {
        const serial = String(allNotes.length - allNotes.indexOf(n)).padStart(3, '0');
        const dateDot = n.date.replace(/-/g, '.');
        const stamp = n.stamp || (n.pinned ? '置顶剪报' : '');
        const photoHtml = n.image
          ? '<figure class="photo-print-wrap"><div class="photo-print"><img class="photo-print-img" src="' + esc(n.image) + '" alt="' + esc(n.imageCaption || n.title || '冲印照片') + '" loading="lazy"/></div>' +
            (n.imageCaption ? '<figcaption class="photo-caption">' + esc(n.imageCaption) + '</figcaption>' : '') + '</figure>'
          : '';
        return '<article class="clipping paper-texture" data-id="' + esc(n.id) + '" data-paper="' + esc(n.paper) + '" style="--tilt:' + tilts[idx % tilts.length] + 'deg">' +
          '<span class="fastener fastener--' + esc(n.pinStyle) + '" aria-hidden="true"></span>' +
          '<div class="clipping-header"><span>NO. ' + serial + ' · ' + dateDot + '</span>' + (stamp ? '<span class="stamp">' + esc(stamp) + '</span>' : '') + '</div>' +
          (n.title ? '<h2 class="clipping-title">' + esc(n.title) + '</h2>' : '') +
          photoHtml +
          '<div class="clipping-body">' + renderMd(n.body) + '</div>' +
          '<div class="clipping-footer"><div class="clipping-tags">' + n.tags.map((t) => '<span class="clipping-tag">#' + esc(t) + '</span>').join('') + '</div><span class="expand-hint">展开 ↗</span></div>' +
          '</article>';
      }).join('');
      boardGrid.querySelectorAll('.clipping').forEach((card) => {
        card.addEventListener('click', () => openReader(card.dataset.id));
      });
    }

    function updateMeta() {
      metaVol.textContent = 'VOL. 01 · NO. ' + String(allNotes.length).padStart(2, '0');
      metaLatest.textContent = '最新张贴：' + (allNotes[0] ? allNotes[0].date.replace(/-/g, '.') : '----.--.--');
      const totalChars = allNotes.reduce((sum, n) => sum + (n.body || '').replace(/\\s+/g, '').length, 0);
      colophonStats.textContent = '已归档 ' + allNotes.length + ' 张剪报 · 累计约 ' + totalChars + ' 字';
    }

    async function loadNotes() {
      try {
        const res = await fetch('/api/notes');
        const data = await res.json();
        allNotes = data.notes || [];
        loadingNote.style.display = 'none';
        updateMeta();
        renderTags();
        renderBoard();
        if (isAuthed) renderAdminList();
      } catch (err) {
        loadingNote.textContent = '加载失败，请稍后刷新重试。';
      }
    }

    searchInput.addEventListener('input', renderBoard);

    // Reader Modal
    const readerBackdrop = document.getElementById('readerBackdrop');
    const readerMeta = document.getElementById('readerMeta');
    const readerTitle = document.getElementById('readerTitle');
    const readerPhoto = document.getElementById('readerPhoto');
    const readerBody = document.getElementById('readerBody');
    const readerPrev = document.getElementById('readerPrev');
    const readerNext = document.getElementById('readerNext');
    const readerEdit = document.getElementById('readerEdit');
    const readerDelete = document.getElementById('readerDelete');

    function openReader(id) {
      const list = getFilteredNotes();
      const pos = list.findIndex((n) => n.id === id);
      const n = allNotes.find((x) => x.id === id);
      if (!n) return;
      currentNoteId = id;
      const serial = String(allNotes.length - allNotes.indexOf(n)).padStart(3, '0');
      readerMeta.textContent = 'NO. ' + serial + ' · ' + n.date.replace(/-/g, '.') + ' · ' + n.tags.map((t) => '#' + t).join(' ');
      if (n.title) { readerTitle.textContent = n.title; readerTitle.style.display = 'block'; }
      else { readerTitle.style.display = 'none'; }
      if (n.image) {
        readerPhoto.innerHTML = '<div class="photo-print-wrap"><div class="photo-print" style="border-width:13px;border-image-width:13px;transform:none;"><img class="photo-print-img" style="max-height:460px;" src="' + esc(n.image) + '" alt=""/></div>' +
          (n.imageCaption ? '<div class="photo-caption">' + esc(n.imageCaption) + '</div>' : '') + '</div>';
        readerPhoto.style.display = 'block';
      } else {
        readerPhoto.style.display = 'none';
      }
      readerBody.innerHTML = renderMd(n.body);
      readerPrev.disabled = pos <= 0;
      readerNext.disabled = pos < 0 || pos >= list.length - 1;
      readerEdit.style.display = isAuthed ? 'inline-block' : 'none';
      readerDelete.style.display = isAuthed ? 'inline-block' : 'none';
      readerBackdrop.classList.add('is-open');
      document.body.style.overflow = 'hidden';
    }

    function closeReader() {
      readerBackdrop.classList.remove('is-open');
      document.body.style.overflow = '';
    }

    function openRandom() {
      const list = getFilteredNotes();
      const pool = list.length ? list : allNotes;
      if (!pool.length) return;
      const cands = pool.length > 1 ? pool.filter((n) => n.id !== currentNoteId) : pool;
      openReader(cands[Math.floor(Math.random() * cands.length)].id);
    }

    document.getElementById('randomBtn').addEventListener('click', openRandom);
    document.getElementById('readerRandom').addEventListener('click', openRandom);
    document.getElementById('readerClose').addEventListener('click', closeReader);
    readerBackdrop.addEventListener('click', (e) => { if (e.target === readerBackdrop) closeReader(); });
    readerPrev.addEventListener('click', () => {
      const list = getFilteredNotes();
      const i = list.findIndex((n) => n.id === currentNoteId);
      if (i > 0) openReader(list[i - 1].id);
    });
    readerNext.addEventListener('click', () => {
      const list = getFilteredNotes();
      const i = list.findIndex((n) => n.id === currentNoteId);
      if (i >= 0 && i < list.length - 1) openReader(list[i + 1].id);
    });
    readerEdit.addEventListener('click', () => {
      const n = allNotes.find((x) => x.id === currentNoteId);
      if (!n) return;
      closeReader();
      openAdmin();
      fillFormForEdit(n);
    });
    readerDelete.addEventListener('click', async () => {
      if (!currentNoteId || !confirm('确定要从公告栏撕下并删除这张剪报吗？')) return;
      const res = await fetch('/api/notes/' + encodeURIComponent(currentNoteId), { method: 'DELETE' });
      if (res.ok) { closeReader(); await loadNotes(); }
    });

    // Admin Modal
    const adminBackdrop = document.getElementById('adminBackdrop');
    const loginView = document.getElementById('loginView');
    const editorView = document.getElementById('editorView');
    const loginStatus = document.getElementById('loginStatus');
    const editorStatus = document.getElementById('editorStatus');
    const noteForm = document.getElementById('noteForm');
    const editId = document.getElementById('editId');
    const fTitle = document.getElementById('fTitle');
    const fDate = document.getElementById('fDate');
    const fTags = document.getElementById('fTags');
    const fPin = document.getElementById('fPin');
    const fStamp = document.getElementById('fStamp');
    const fPinned = document.getElementById('fPinned');
    const fPhotoFile = document.getElementById('fPhotoFile');
    const fPhotoUrl = document.getElementById('fPhotoUrl');
    const fPhotoCaption = document.getElementById('fPhotoCaption');
    const fBody = document.getElementById('fBody');
    const fPreviewWrap = document.getElementById('fPreviewWrap');
    const fPreviewImg = document.getElementById('fPreviewImg');
    const fPreviewCap = document.getElementById('fPreviewCap');
    const editorHeading = document.getElementById('editorHeading');
    const saveNoteBtn = document.getElementById('saveNoteBtn');
    const adminNoteList = document.getElementById('adminNoteList');

    const todayStr = () => new Date().toISOString().slice(0, 10);
    fDate.value = todayStr();

    function setPaper(paper) {
      selectedPaper = paper || 'newsprint';
      document.querySelectorAll('#paperSwatches .swatch-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.paper === selectedPaper);
      });
    }
    document.querySelectorAll('#paperSwatches .swatch-btn').forEach((b) => {
      b.addEventListener('click', () => setPaper(b.dataset.paper));
    });

    function updatePreview() {
      const file = fPhotoFile.files && fPhotoFile.files[0];
      fPreviewCap.textContent = fPhotoCaption.value.trim();
      if (file) {
        const r = new FileReader();
        r.onload = () => { fPreviewImg.src = String(r.result); fPreviewWrap.style.display = 'flex'; };
        r.readAsDataURL(file);
      } else if (fPhotoUrl.value.trim()) {
        fPreviewImg.src = fPhotoUrl.value.trim();
        fPreviewWrap.style.display = 'flex';
      } else {
        fPreviewWrap.style.display = 'none';
      }
    }
    fPhotoFile.addEventListener('change', updatePreview);
    fPhotoUrl.addEventListener('input', updatePreview);
    fPhotoCaption.addEventListener('input', () => { fPreviewCap.textContent = fPhotoCaption.value.trim(); });

    function resetEditor() {
      editId.value = '';
      noteForm.reset();
      fDate.value = todayStr();
      fTags.value = '随想';
      setPaper('newsprint');
      fPreviewWrap.style.display = 'none';
      editorHeading.textContent = '贴一张新剪报';
      saveNoteBtn.textContent = '贴上公告栏';
      editorStatus.textContent = '';
    }

    function fillFormForEdit(n) {
      editId.value = n.id;
      fTitle.value = n.title || '';
      fDate.value = n.date;
      fTags.value = n.tags.join(', ');
      setPaper(n.paper);
      fPin.value = n.pinStyle;
      fStamp.value = n.stamp || '';
      fPinned.checked = Boolean(n.pinned);
      fPhotoFile.value = '';
      fPhotoUrl.value = n.image || '';
      fPhotoCaption.value = n.imageCaption || '';
      fBody.value = n.body || '';
      editorHeading.textContent = '编辑剪报：' + (n.title || n.date);
      saveNoteBtn.textContent = '保存修改';
      updatePreview();
      adminBackdrop.querySelector('.admin-sheet').scrollTop = 0;
    }

    function renderAdminList() {
      adminNoteList.innerHTML = '<div style="font-family:var(--font-mono);font-size:0.74rem;color:var(--ink-muted);margin-bottom:4px;">管理已有剪报（' + allNotes.length + '）</div>' +
        allNotes.map((n) =>
          '<div class="admin-note-item">' +
          '<div style="min-width:0;overflow:hidden;"><div style="font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + esc(n.title || (n.body || '').slice(0, 24) || '（无标题照片）') + '</div>' +
          '<div class="admin-note-meta">' + esc(n.date) + ' · ' + n.tags.map((t) => '#' + t).join(' ') + '</div></div>' +
          '<div style="display:flex;gap:6px;flex-shrink:0;">' +
          '<button type="button" class="reader-nav-btn" data-edit="' + esc(n.id) + '">编辑</button>' +
          '<button type="button" class="reader-nav-btn reader-nav-btn--danger" data-del="' + esc(n.id) + '">删除</button>' +
          '</div></div>'
        ).join('');
      adminNoteList.querySelectorAll('[data-edit]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const n = allNotes.find((x) => x.id === btn.dataset.edit);
          if (n) fillFormForEdit(n);
        });
      });
      adminNoteList.querySelectorAll('[data-del]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!confirm('确定删除这张剪报吗？')) return;
          const res = await fetch('/api/notes/' + encodeURIComponent(btn.dataset.del), { method: 'DELETE' });
          if (res.ok) await loadNotes();
        });
      });
    }

    async function checkAuth() {
      try {
        const res = await fetch('/api/auth/me');
        const data = await res.json();
        isAuthed = Boolean(data.authenticated);
      } catch (_) { isAuthed = false; }
      loginView.style.display = isAuthed ? 'none' : 'block';
      editorView.style.display = isAuthed ? 'block' : 'none';
      if (isAuthed) renderAdminList();
    }

    function openAdmin() {
      adminBackdrop.classList.add('is-open');
      document.body.style.overflow = 'hidden';
      checkAuth();
    }
    function closeAdmin() {
      adminBackdrop.classList.remove('is-open');
      document.body.style.overflow = '';
    }

    document.getElementById('openAdminBtn').addEventListener('click', openAdmin);
    document.getElementById('adminClose').addEventListener('click', closeAdmin);
    adminBackdrop.addEventListener('click', (e) => { if (e.target === adminBackdrop) closeAdmin(); });
    document.getElementById('newNoteBtn').addEventListener('click', resetEditor);
    document.getElementById('cancelEditBtn').addEventListener('click', resetEditor);

    document.getElementById('loginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      loginStatus.textContent = '';
      loginStatus.classList.remove('is-ok');
      const pw = document.getElementById('passwordInput').value;
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: pw }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { loginStatus.textContent = data.error || '登录失败'; return; }
      document.getElementById('passwordInput').value = '';
      isAuthed = true;
      loginView.style.display = 'none';
      editorView.style.display = 'block';
      renderAdminList();
    });

    document.getElementById('logoutBtn').addEventListener('click', async () => {
      await fetch('/api/auth/logout', { method: 'POST' });
      isAuthed = false;
      loginView.style.display = 'block';
      editorView.style.display = 'none';
    });

    noteForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      saveNoteBtn.disabled = true;
      editorStatus.classList.remove('is-ok');
      editorStatus.textContent = '保存中…';
      try {
        let imageUrl = fPhotoUrl.value.trim();
        const file = fPhotoFile.files && fPhotoFile.files[0];
        if (file) {
          editorStatus.textContent = '正在上传冲印照片到 R2…';
          const fd = new FormData();
          fd.append('file', file);
          const upRes = await fetch('/api/upload', { method: 'POST', body: fd });
          const upData = await upRes.json();
          if (!upRes.ok) throw new Error(upData.error || '图片上传失败');
          imageUrl = upData.url;
        }
        const payload = {
          title: fTitle.value.trim(),
          date: fDate.value,
          tags: fTags.value,
          pinned: fPinned.checked,
          paper: selectedPaper,
          pinStyle: fPin.value,
          stamp: fStamp.value.trim(),
          image: imageUrl,
          imageCaption: fPhotoCaption.value.trim(),
          body: fBody.value.trim(),
        };
        const isEdit = Boolean(editId.value);
        const res = await fetch(isEdit ? '/api/notes/' + encodeURIComponent(editId.value) : '/api/notes', {
          method: isEdit ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '保存失败');
        resetEditor();
        editorStatus.classList.add('is-ok');
        editorStatus.textContent = isEdit ? '已更新剪报！' : '已贴上公告栏，刷新即可看到！';
        await loadNotes();
      } catch (err) {
        editorStatus.textContent = err.message || '操作失败';
      } finally {
        saveNoteBtn.disabled = false;
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { closeReader(); closeAdmin(); }
    });

    checkAuth();
    loadNotes();
  </script>
</body>
</html>`;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    try {
      if (pathname.startsWith('/api/')) {
        return await handleApi(request, env, url);
      }
      if (pathname.startsWith('/media/')) {
        return await handleMedia(env, pathname.slice('/media/'.length));
      }
      if (pathname.startsWith('/images/')) {
        return await handleMedia(env, pathname.slice('/images/'.length));
      }
      if (pathname === '/favicon.svg') {
        return new Response(FAVICON_SVG, {
          headers: {
            'Content-Type': 'image/svg+xml; charset=utf-8',
            'Cache-Control': 'public, max-age=86400',
          },
        });
      }
      return new Response(INDEX_HTML, {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache',
        },
      });
    } catch (err) {
      logEvent('worker_error', { path: pathname, error: err instanceof Error ? err.message : String(err) });
      return jsonResponse({ error: 'Internal Server Error' }, 500);
    }
  },
};
