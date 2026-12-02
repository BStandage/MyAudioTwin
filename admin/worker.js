// admin.myaudiotwin.app: a private page of totals. It only ever sends counts, never anyone's
// name, contact, age, sign or city. Locked with the ADMIN_KEY secret.
import { compare, isMatch } from '../lib/match.js';

const HOUR = 3_600_000;

async function sha256(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function allowed(request, env) {
  const given = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!env.ADMIN_KEY || !given) return false;
  return (await sha256(given)) === (await sha256(env.ADMIN_KEY)); // compare hashes, not raw strings
}

const STATS_TTL = 10 * 60_000;
// The snapshots table is created by migration 0005; this covers a deploy that lands before it.
const ensureSnapshots = (env) => env.DB.prepare('CREATE TABLE IF NOT EXISTS snapshots (k TEXT PRIMARY KEY, v TEXT NOT NULL, expires INTEGER NOT NULL)').run();


// Database reads are metered, so the numbers are worked out from ONE pass over the profiles and
// kept for ten minutes. Opening or refreshing the page in between reads a single stored row.
async function stats(env) {
  const now = Date.now();
  const saved = await env.DB.prepare("SELECT v, expires FROM snapshots WHERE k = 'admin'").first()
    .catch(async (err) => { if (!/no such table/i.test(String(err?.message))) throw err; await ensureSnapshots(env); return null; });
  if (saved && saved.expires > now) return JSON.parse(saved.v);

  const day = new Date(now).toISOString().slice(0, 10);
  const dayStart = Date.parse(day + 'T00:00:00Z');
  const [profiles, shares, gemini, reads] = await env.DB.batch([
    env.DB.prepare('SELECT id, created_at, flagged, bridge_key, song_key, connected_song_plays, shared_artist_count, shared_genre, shared_listening_age_decade, twin_city, twin_age, twin_sign, my_city, my_age, my_sign FROM profiles'),
    env.DB.prepare('SELECT from_id, to_id FROM shares'),
    env.DB.prepare('SELECT n FROM rate WHERE k = ?').bind(`gemini:${day}`),
    env.DB.prepare('SELECT source, COUNT(*) AS n FROM parse_log WHERE created_at > ?1 GROUP BY source').bind(now - HOUR),
  ]);
  const rows = profiles.results;

  const hourly = new Map();
  const tenMin = new Map();
  const groups = new Map();
  let last10 = 0, lastHour = 0, today = 0, twinOnly = 0, flagged = 0;
  for (const p of rows) {
    if (p.created_at > now - 600_000) last10 += 1;
    if (p.created_at > now - HOUR) lastHour += 1;
    if (p.created_at > dayStart) today += 1;
    if (p.flagged > 0) flagged += 1;
    if (p.created_at > now - 24 * HOUR) { const h = Math.floor(p.created_at / HOUR); hourly.set(h, (hourly.get(h) ?? 0) + 1); }
    if (p.created_at > now - 3 * HOUR) { const t = Math.floor(p.created_at / 600_000); tenMin.set(t, (tenMin.get(t) ?? 0) + 1); }
    if (!p.bridge_key) twinOnly += 1;
    else { const g = groups.get(p.bridge_key); if (g) g.push(p); else groups.set(p.bridge_key, [p]); }
  }
  // Verified pairs among people with the same bridge artists (the only pairs worth checking here).
  let sameArtistPairs = 0, matches = 0;
  for (const g of groups.values()) {
    for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) {
      sameArtistPairs += 1;
      if (isMatch(compare(g[i], g[j]))) matches += 1;
    }
  }
  const taps = new Set(shares.results.map((s) => s.from_id + '>' + s.to_id));
  const swapped = shares.results.filter((s) => s.from_id < s.to_id && taps.has(s.to_id + '>' + s.from_id)).length;

  const fill = (have, step, count) => {
    const last = Math.floor(now / step);
    return Array.from({ length: count }, (_, i) => ({ at: (last - count + 1 + i) * step, n: have.get(last - count + 1 + i) ?? 0 }));
  };
  const out = {
    now,
    total: rows.length, last_10_min: last10, last_hour: lastHour, today, twin_card_only: twinOnly, flagged,
    share_taps: shares.results.length, contacts_swapped: swapped,
    gemini_today: gemini.results[0]?.n ?? 0,
    gemini_cap: Number(env.GEMINI_DAILY_CAP) || 0,
    same_artist_pairs: sameArtistPairs,
    matches,
    reads_last_hour: Object.fromEntries(reads.results.map((r) => [r.source, r.n])),
    hourly: fill(hourly, HOUR, 24),
    ten_min: fill(tenMin, 600_000, 18),
  };
  await env.DB.prepare("INSERT INTO snapshots (k, v, expires) VALUES ('admin', ?1, ?2) ON CONFLICT(k) DO UPDATE SET v = ?1, expires = ?2").bind(JSON.stringify(out), now + STATS_TTL).run();
  return out;
}

const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>MyAudioTwin numbers</title>
<style>
  :root { color-scheme: dark; --bg:#0b0c0a; --card:#161713; --line:#2a2c25; --text:#f1f2ea; --muted:#a4a898; --lime:#d4f57a; --coral:#ff7f6a; --peri:#9ba8ff; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--text); font:16px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 980px; margin: 0 auto; padding: 1.5rem 1rem 3rem; }
  header { display:flex; justify-content:space-between; align-items:baseline; gap:1rem; flex-wrap:wrap; margin-bottom:1.25rem; }
  h1 { margin:0; font-size:1.1rem; letter-spacing:.02em; }
  h2 { margin:0 0 .75rem; font-size:.78rem; letter-spacing:.09em; text-transform:uppercase; color:var(--muted); font-weight:700; }
  .muted { color:var(--muted); font-size:.85rem; }
  .hero { font-size: clamp(3.2rem, 14vw, 6rem); font-weight:800; line-height:1; color:var(--lime); font-variant-numeric: tabular-nums; }
  .grid { display:grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap:.75rem; margin:1.25rem 0; }
  .tile, .panel { background:var(--card); border:1px solid var(--line); border-radius:14px; padding:1rem; }
  .tile b { display:block; font-size:1.7rem; font-variant-numeric: tabular-nums; }
  .tile span { color:var(--muted); font-size:.85rem; }
  .panel { margin-top:.75rem; }
  .bars { display:flex; align-items:flex-end; gap:3px; height:140px; }
  .bars div { flex:1; min-width:0; background:var(--peri); border-radius:3px 3px 0 0; min-height:2px; position:relative; }
  .bars.lime div { background:var(--lime); }
  .axis { display:flex; justify-content:space-between; color:var(--muted); font-size:.75rem; margin-top:.4rem; font-variant-numeric: tabular-nums; }
  .warn { color:var(--coral); }
  form { display:flex; gap:.5rem; flex-wrap:wrap; margin-top:1rem; }
  input, button { font:inherit; padding:.7rem .9rem; border-radius:10px; border:1px solid var(--line); background:var(--card); color:var(--text); }
  input { flex:1; min-width:200px; }
  button { background:var(--lime); color:#0b0c0a; font-weight:700; border:0; cursor:pointer; }
  button.plain { background:none; color:var(--muted); border:1px solid var(--line); font-weight:400; padding:.35rem .7rem; }
  [hidden] { display:none !important; }
</style></head><body><main>
  <header><h1>MyAudioTwin numbers</h1><span class="muted"><span id="updated"></span> <button class="plain" id="out" hidden>Lock</button></span></header>
  <section id="gate">
    <p class="muted">Private page. Enter the admin key.</p>
    <form id="login"><input id="key" type="password" autocomplete="current-password" placeholder="Admin key" required><button>Open</button></form>
    <p class="warn" id="bad" hidden>That key didn't work.</p>
  </section>
  <section id="board" hidden>
    <div class="hero" id="total">0</div>
    <div class="muted">sign-ups in total</div>
    <div class="grid" id="tiles"></div>
    <div class="panel"><h2>Sign-ups per 10 minutes, last 3 hours</h2><div class="bars lime" id="ten"></div><div class="axis" id="ten-axis"></div></div>
    <div class="panel"><h2>Sign-ups per hour, last 24 hours (your local time)</h2><div class="bars" id="hours"></div><div class="axis" id="hours-axis"></div></div>
    <div class="panel"><h2>Screenshot reader, last hour</h2><div id="reader" class="muted"></div></div>
    <p class="muted">Counts only. No names, contacts, ages or cities are sent to this page. Numbers are recounted every 10 minutes.</p>
  </section>
</main><script src="/admin.js"></script></body></html>`;

const SCRIPT = `(() => {
  const $ = (s) => document.querySelector(s);
  const fmt = (n) => Number(n || 0).toLocaleString();
  const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  let key = localStorage.getItem('mat.admin') || '';
  let timer;
  function tile(n, label, warn) {
    const d = document.createElement('div'); d.className = 'tile';
    const b = document.createElement('b'); b.textContent = n; if (warn) b.className = 'warn';
    const s = document.createElement('span'); s.textContent = label;
    d.append(b, s); return d;
  }
  function bars(box, axis, rows) {
    const max = Math.max(1, ...rows.map((r) => r.n));
    box.replaceChildren(...rows.map((r) => { const d = document.createElement('div'); d.style.height = (r.n / max * 100) + '%'; d.title = clock(r.at) + ': ' + fmt(r.n); return d; }));
    const a = document.createElement('span'), m = document.createElement('span'), z = document.createElement('span');
    a.textContent = clock(rows[0].at); m.textContent = 'peak ' + fmt(max); z.textContent = 'now';
    axis.replaceChildren(a, m, z);
  }
  async function load() {
    const res = await fetch('/stats', { headers: { Authorization: 'Bearer ' + key } });
    if (res.status === 401) { lock(true); return; }
    if (!res.ok) { let msg = 'Could not load.'; try { msg = (await res.json()).error || msg; } catch {} $('#gate').hidden = true; $('#out').hidden = false; $('#updated').textContent = msg; return; }
    const d = await res.json();
    $('#gate').hidden = true; $('#board').hidden = false; $('#out').hidden = false;
    $('#total').textContent = fmt(d.total);
    $('#tiles').replaceChildren(
      tile(fmt(d.last_10_min), 'last 10 minutes'),
      tile(fmt(d.last_hour), 'last hour'),
      tile(fmt(d.today), 'today (since 00:00 UTC)'),
      tile(fmt(d.matches), 'verified twin pairs'),
      tile(fmt(d.contacts_swapped), 'pairs who swapped contacts'),
      tile(fmt(d.share_taps), '"share my contact" taps'),
      tile(fmt(d.twin_card_only), 'signed up with twin card only'),
      tile(fmt(d.flagged), 'flagged for repeated edits', d.flagged > 0),
      tile(fmt(d.same_artist_pairs), 'same-artist pairs (mostly repeats)'),
      tile(fmt(d.gemini_today) + ' / ' + fmt(d.gemini_cap), 'paid reader images today', d.gemini_cap && d.gemini_today > d.gemini_cap * 0.8),
    );
    bars($('#ten'), $('#ten-axis'), d.ten_min);
    bars($('#hours'), $('#hours-axis'), d.hourly);
    const r = d.reads_last_hour;
    $('#reader').textContent = 'Incomplete reads logged: free reader ' + fmt(r.ai) + ', paid reader ' + fmt(r.gemini) + ', on-device backup ' + fmt(r.ocr) + '. A high backup number means the server readers are failing.';
    $('#updated').textContent = 'Counted at ' + clock(d.now);
  }
  function lock(bad) {
    clearInterval(timer); key = ''; localStorage.removeItem('mat.admin');
    $('#gate').hidden = false; $('#board').hidden = true; $('#out').hidden = true; $('#bad').hidden = !bad; $('#updated').textContent = '';
  }
  function start() { load(); clearInterval(timer); timer = setInterval(load, 300000); }
  $('#login').addEventListener('submit', (e) => { e.preventDefault(); key = $('#key').value.trim(); localStorage.setItem('mat.admin', key); $('#key').value = ''; start(); });
  $('#out').addEventListener('click', () => lock(false));
  if (key) start();
})();`;

const SECURITY = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
  'Cache-Control': 'no-store',
};
const reply = (body, type, status = 200) => new Response(body, { status, headers: { 'Content-Type': type, ...SECURITY } });

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === '/') return reply(PAGE, 'text/html; charset=utf-8');
    if (pathname === '/admin.js') return reply(SCRIPT, 'text/javascript; charset=utf-8');
    if (pathname === '/stats') {
      if (!(await allowed(request, env))) return reply('{"error":"Not allowed."}', 'application/json', 401);
      try { return reply(JSON.stringify(await stats(env)), 'application/json'); }
      catch (err) { console.error(err); return reply(JSON.stringify({ error: /row read limit/i.test(String(err?.message)) ? 'The free database allowance for today is used up. It resets at 00:00 UTC.' : 'Could not load.' }), 'application/json', 500); }
    }
    return reply('Not found', 'text/plain', 404);
  },
};
