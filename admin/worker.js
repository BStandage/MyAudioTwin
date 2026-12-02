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

async function stats(env) {
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const dayStart = Date.parse(day + 'T00:00:00Z');
  const [totals, hourly, tenMin, reads, pairs] = await env.DB.batch([
    env.DB.prepare(`SELECT
        (SELECT COUNT(*) FROM profiles) AS total,
        (SELECT COUNT(*) FROM profiles WHERE created_at > ?1) AS last_10_min,
        (SELECT COUNT(*) FROM profiles WHERE created_at > ?2) AS last_hour,
        (SELECT COUNT(*) FROM profiles WHERE created_at > ?3) AS today,
        (SELECT COUNT(*) FROM profiles WHERE bridge_key = '') AS twin_card_only,
        (SELECT COUNT(*) FROM shares) AS share_taps,
        (SELECT COUNT(*) FROM profiles WHERE flagged > 0) AS flagged,
        (SELECT COUNT(*) FROM shares a JOIN shares b ON a.from_id = b.to_id AND a.to_id = b.from_id AND a.from_id < a.to_id) AS contacts_swapped,
        (SELECT n FROM rate WHERE k = ?4) AS gemini_today`).bind(now - 600_000, now - HOUR, dayStart, `gemini:${day}`),
    env.DB.prepare('SELECT CAST(created_at / 3600000 AS INTEGER) AS h, COUNT(*) AS n FROM profiles WHERE created_at > ?1 GROUP BY h ORDER BY h').bind(now - 24 * HOUR),
    env.DB.prepare('SELECT CAST(created_at / 600000 AS INTEGER) AS t, COUNT(*) AS n FROM profiles WHERE created_at > ?1 GROUP BY t ORDER BY t').bind(now - 3 * HOUR),
    env.DB.prepare('SELECT source, COUNT(*) AS n FROM parse_log WHERE created_at > ?1 GROUP BY source').bind(now - HOUR),
    // People holding the same bridge artists, minus one person signed up twice. Checked properly below.
    env.DB.prepare(`SELECT a.bridge_key AS a_bridge_key, a.song_key AS a_song_key, a.connected_song_plays AS a_connected_song_plays, a.shared_artist_count AS a_shared_artist_count,
        a.shared_genre AS a_shared_genre, a.shared_listening_age_decade AS a_shared_listening_age_decade, a.twin_city AS a_twin_city, a.twin_age AS a_twin_age, a.twin_sign AS a_twin_sign,
        a.my_city AS a_my_city, a.my_age AS a_my_age, a.my_sign AS a_my_sign,
        b.bridge_key AS b_bridge_key, b.song_key AS b_song_key, b.connected_song_plays AS b_connected_song_plays, b.shared_artist_count AS b_shared_artist_count,
        b.shared_genre AS b_shared_genre, b.shared_listening_age_decade AS b_shared_listening_age_decade, b.twin_city AS b_twin_city, b.twin_age AS b_twin_age, b.twin_sign AS b_twin_sign,
        b.my_city AS b_my_city, b.my_age AS b_my_age, b.my_sign AS b_my_sign
      FROM profiles a JOIN profiles b ON a.bridge_key = b.bridge_key AND a.id < b.id
      WHERE a.bridge_key != '' LIMIT 2000`),
  ]);

  const side = (row, p) => Object.fromEntries(Object.entries(row).filter(([k]) => k.startsWith(p)).map(([k, v]) => [k.slice(2), v]));
  let matches = 0;
  for (const row of pairs.results) if (isMatch(compare(side(row, 'a_'), side(row, 'b_')))) matches += 1;

  const fill = (rows, key, step, count) => {
    const have = new Map(rows.map((r) => [r[key], r.n]));
    const last = Math.floor(now / step);
    return Array.from({ length: count }, (_, i) => ({ at: (last - count + 1 + i) * step, n: have.get(last - count + 1 + i) ?? 0 }));
  };
  const t = totals.results[0];
  return {
    now,
    ...t,
    gemini_today: t.gemini_today ?? 0,
    gemini_cap: Number(env.GEMINI_DAILY_CAP) || 0,
    same_artist_pairs: pairs.results.length,
    matches,
    reads_last_hour: Object.fromEntries(reads.results.map((r) => [r.source, r.n])),
    hourly: fill(hourly.results, 'h', HOUR, 24),
    ten_min: fill(tenMin.results, 't', 600_000, 18),
  };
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
    <p class="muted">Counts only. No names, contacts, ages or cities are sent to this page. Refreshes every minute.</p>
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
    if (!res.ok) { $('#updated').textContent = 'Could not load. Retrying.'; return; }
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
    $('#updated').textContent = 'Updated ' + clock(d.now);
  }
  function lock(bad) {
    clearInterval(timer); key = ''; localStorage.removeItem('mat.admin');
    $('#gate').hidden = false; $('#board').hidden = true; $('#out').hidden = true; $('#bad').hidden = !bad; $('#updated').textContent = '';
  }
  function start() { load(); clearInterval(timer); timer = setInterval(load, 60000); }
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
      catch (err) { console.error(err); return reply('{"error":"Could not load."}', 'application/json', 500); }
    }
    return reply('Not found', 'text/plain', 404);
  },
};
