import { norm, cityKey, signName, bridgeKey, normSong, compare, isMatch, isNearMiss, hasEnough } from '../lib/match.js';

const SIGNS = ['Aries', 'Taurus', 'Gemini', 'Cancer', 'Leo', 'Virgo', 'Libra', 'Scorpio', 'Sagittarius', 'Capricorn', 'Aquarius', 'Pisces'];
const COLS = [
  'display_name', 'contact', 'bridge_artist_a', 'bridge_artist_b', 'shared_artist_count', 'shared_genre',
  'shared_listening_age_decade',
  'connected_song', 'connected_song_plays', 'bridge_key', 'song_key',
  'twin_city', 'twin_age', 'twin_sign', 'my_city', 'my_age', 'my_sign',
];
// Changes to these (per profile, per day) are limited: they are what proves a twin.
const PROOF_COLS = ['twin_age', 'twin_sign', 'twin_city', 'my_age', 'my_sign', 'my_city'];
const MAX_PROOF_EDITS = 3;
const WINDOW_MS = 10 * 60_000;
// Per IP, per 10 minutes.
const LIMITS = {
  write: 12, // creates + edits; also caps guessing at someone's proof
  read: 8, // screenshot reads (each spends from the free AI allowance)
  log: 10,
};

// Vision model used to read uploaded twin cards. Runs on Workers AI (free daily allowance).
// When that runs out, Gemini takes over if a GEMINI_API_KEY secret is set (see readWithGemini).
const VISION_MODEL = '@cf/google/gemma-4-26b-a4b-it';
const MAX_IMAGES = 4;
const MAX_IMAGE_B64 = 700_000; // ~500 KB per image after the browser has downscaled it

// ---------- helpers ----------
const json = (status, data) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });

async function sha256(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function text(v, max) {
  if (typeof v !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
function int(v, min, max) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}
// "20s", "20" or 24 -> 20. Wrapped's listening-age decade for the pair; not a real age.
function decade(v) {
  const n = int(typeof v === 'string' ? v.replace(/s$/i, '').trim() : v, 0, 129);
  return n === null ? null : Math.floor(n / 10) * 10;
}
const sign = (v) => signName(v);

function parseProfile(body) {
  if (!body || typeof body !== 'object') return { error: 'Invalid request.' };
  const p = {
    display_name: text(body.display_name, 40),
    contact: text(body.contact, 100),
    bridge_artist_a: text(body.bridge_artist_a, 80),
    bridge_artist_b: text(body.bridge_artist_b, 80),
    shared_artist_count: int(body.shared_artist_count, 0, 100000), // not every card shows it
    shared_genre: text(body.shared_genre, 40), // some cards show this instead
    shared_listening_age_decade: decade(body.shared_listening_age_decade),
    connected_song: text(body.connected_song, 120),
    connected_song_plays: int(body.connected_song_plays, 0, 1000000),
    twin_city: text(body.twin_city, 60),
    twin_age: int(body.twin_age, 13, 120),
    twin_sign: sign(body.twin_sign),
    my_city: text(body.my_city, 60),
    my_age: int(body.my_age, 13, 120),
    my_sign: sign(body.my_sign),
  };
  // Cards vary, so no single card field is required: just enough of them to match on.
  if (!hasEnough(p)) return { error: 'Add a couple more details so we can match you.' };
  if (p.my_age === null || !p.my_sign) return { error: 'Your own age and star sign are required.' };
  if (!p.display_name) return { error: 'A name is required.' };
  if (!p.contact) return { error: 'A way to reach you is required.' };
  p.bridge_key = bridgeKey(p.bridge_artist_a, p.bridge_artist_b); // '' unless both artists are given
  p.song_key = p.connected_song ? normSong(p.connected_song) : '';
  return { profile: p };
}

async function readJson(request, maxBytes = 10_000) {
  const raw = await request.text();
  if (raw.length > maxBytes) throw Object.assign(new Error('too large'), { status: 413 });
  try { return JSON.parse(raw || '{}'); } catch { throw Object.assign(new Error('bad json'), { status: 400 }); }
}

async function authed(request, row) {
  const m = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('Authorization') || '');
  if (!m || !row) return false;
  const a = await sha256(m[1]);
  let diff = a.length ^ row.token_hash.length;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ row.token_hash.charCodeAt(i);
  return diff === 0;
}

// Returns true when this IP has used up its allowance for `bucket` in the current window.
async function limited(request, env, bucket) {
  const ip = request.headers.get('CF-Connecting-IP') || 'local';
  const now = Date.now();
  const windowStart = Math.floor(now / WINDOW_MS);
  const k = await sha256(`${bucket}:${ip}:${windowStart}`); // hashed so raw IPs are never stored
  const row = await env.DB
    .prepare('INSERT INTO rate (k, n, expires) VALUES (?, 1, ?) ON CONFLICT(k) DO UPDATE SET n = n + 1 RETURNING n')
    .bind(k, (windowStart + 1) * WINDOW_MS)
    .first();
  if (Math.random() < 0.02) await env.DB.prepare('DELETE FROM rate WHERE expires < ?').bind(now).run();
  return row.n > LIMITS[bucket];
}
const SLOW_DOWN = { error: 'Slow down a little and try again in a few minutes.' };

// ---------- reading uploaded cards ----------
const CARD_FIELDS = ['bridge_artist_a', 'bridge_artist_b', 'shared_artist_count', 'shared_genre', 'shared_listening_age_decade', 'connected_song', 'connected_song_plays'];
const TWIN_FIELDS = ['twin_city', 'twin_age', 'twin_sign'];
// What a readable card of each type should always give us. Anything missing from here gets logged.
const EXPECTED = {
  connected: ['bridge_artist_a', 'bridge_artist_b', 'connected_song', 'connected_song_plays'],
  twin: ['twin_city', 'twin_age', 'twin_sign'],
};
// Cards legitimately leave things out, so a missing field is not an error for the user. It is
// still logged, because "the card didn't show it" and "the reader missed it" look the same from here.

const READ_PROMPT = `You read a screenshot of a music app's "audio twin" share card and extract its details as JSON.
The wording varies between cards, and cards come in many languages (English, Spanish, Portuguese, French, Italian, German, Turkish and more), so go by meaning, not exact phrases. The example phrases below are in English; find their equivalents in the card's language.

card_type:
- "connected": describes how two listeners are connected. Each such card shows only SOME of: two bridge artists, a shared genre, a song both played, a shared listening-age decade, a count of shared artists. Whatever is absent is null.
- "twin": describes one person (where they are located, age, star sign).
- "other": anything else.

Fields (use null when the card does not show it; never guess or invent):
- bridge_artist_a, bridge_artist_b: the two artists in a sentence like "We both jump from X to Y" or "You two hop from X to Y". X is a, Y is b.
- shared_artist_count: the number N in "N of our top artists are the same" or "overlap with N top artists".
- shared_listening_age_decade: the decade as a number in "Your listening ages are both in the 20s" (answer 20). This is a "listening age" about the pair. It is NOT a person's age: never put it in twin_age, and never put a person's age here.
- shared_genre: the genre in "You share <genre> as a top genre".
- connected_song: the song TITLE only (not the artist) in "We each played <song> by <artist> more than N times" or "You each played <song> by <artist> N times".
- connected_song_plays: that number N.
- twin_city: the place after "Located close to:" or "Your audio twin is close to", written as shown (for example "Sydney, Australia").
- twin_age: the number shown under the "Age" label on a "twin" card only. Always null on a "connected" card.
- twin_sign: the star sign, in English (Aries, Taurus, Gemini, Cancer, Leo, Virgo, Libra, Scorpio, Sagittarius, Capricorn, Aquarius, Pisces). Translate it if the card is in another language.

Ignore filler such as "Parallel lives." or "without missing a beat", logos, web addresses and photos.
Copy names exactly as written on the card.`;

const READ_SCHEMA = {
  type: 'object',
  properties: {
    card_type: { type: 'string', enum: ['connected', 'twin', 'other'] },
    bridge_artist_a: { type: ['string', 'null'] },
    bridge_artist_b: { type: ['string', 'null'] },
    shared_artist_count: { type: ['integer', 'null'] },
    shared_genre: { type: ['string', 'null'] },
    shared_listening_age_decade: { type: ['integer', 'null'] },
    connected_song: { type: ['string', 'null'] },
    connected_song_plays: { type: ['integer', 'null'] },
    twin_city: { type: ['string', 'null'] },
    twin_age: { type: ['integer', 'null'] },
    twin_sign: { type: ['string', 'null'] },
  },
  required: ['card_type'],
};

// Clean whatever the model returned into the same shapes the profile form uses.
function cleanRead(o) {
  const blank = (s) => (/^(null|none|n\/a|unknown)$/i.test(s) ? '' : s);
  const out = {
    bridge_artist_a: blank(text(o.bridge_artist_a, 80)),
    bridge_artist_b: blank(text(o.bridge_artist_b, 80)),
    shared_artist_count: int(o.shared_artist_count, 0, 100000),
    shared_genre: blank(text(o.shared_genre, 40)),
    shared_listening_age_decade: decade(o.shared_listening_age_decade),
    connected_song: blank(text(o.connected_song, 120)),
    connected_song_plays: int(o.connected_song_plays, 0, 1000000),
    twin_city: blank(text(o.twin_city, 60)),
    twin_age: int(o.twin_age, 13, 120),
    twin_sign: sign(o.twin_sign),
  };
  for (const k of Object.keys(out)) if (out[k] === '' || out[k] === null) delete out[k];
  return out;
}

const readMessages = (b64, extra = '') => [
  { role: 'system', content: READ_PROMPT + extra },
  {
    role: 'user',
    content: [
      { type: 'text', text: 'Extract the details from this card.' },
      { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b64}` } },
    ],
  },
];

// Reader 1: Workers AI. Free, but only up to a daily allowance that resets at 00:00 UTC.
let workersAiOutUntil = 0; // once the allowance is gone, stop asking until it resets
async function readWithWorkersAi(env, b64) {
  if (Date.now() < workersAiOutUntil) throw new Error('workers ai allowance used up');
  try {
    const res = await env.AI.run(VISION_MODEL, {
      messages: readMessages(b64),
      response_format: { type: 'json_schema', json_schema: { name: 'card', schema: READ_SCHEMA } },
      chat_template_kwargs: { enable_thinking: false },
      max_tokens: 400,
      temperature: 0,
    });
    const raw = res?.choices?.[0]?.message?.content ?? res?.response ?? '';
    return typeof raw === 'string' ? raw : JSON.stringify(raw);
  } catch (err) {
    if (/4006|daily free allocation/i.test(String(err?.message))) workersAiOutUntil = (Math.floor(Date.now() / 86_400_000) + 1) * 86_400_000;
    throw err;
  }
}

// Reader 2: Gemini, on a paid key (secret GEMINI_API_KEY). Only used when reader 1 fails, and
// never more than GEMINI_DAILY_CAP images a day, so the bill has a ceiling.
const JSON_ONLY = `

Reply with ONLY a JSON object with exactly these keys: ${Object.keys(READ_SCHEMA.properties).join(', ')}. No markdown, no other text.`;
async function readWithGemini(env, b64) {
  if (!env.GEMINI_API_KEY) throw new Error('no gemini key');
  const day = new Date().toISOString().slice(0, 10);
  const cap = Number(env.GEMINI_DAILY_CAP) || 3000;
  const used = await env.DB
    .prepare('INSERT INTO rate (k, n, expires) VALUES (?, 1, ?) ON CONFLICT(k) DO UPDATE SET n = n + 1 RETURNING n')
    .bind(`gemini:${day}`, Date.now() + 2 * 86_400_000)
    .first();
  if (used.n > cap) throw new Error('gemini daily cap reached');
  const ask = () => fetch('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.GEMINI_API_KEY}` },
    body: JSON.stringify({ model: env.GEMINI_MODEL || 'gemini-3.5-flash-lite', messages: readMessages(b64, JSON_ONLY), temperature: 0, max_tokens: 800 }),
    signal: AbortSignal.timeout(20_000),
  });
  let res = await ask();
  // Per-minute quota: a short wait is usually enough to get through.
  for (const wait of [1500, 3000]) {
    if (res.status !== 429) break;
    await new Promise((r) => setTimeout(r, wait));
    res = await ask();
  }
  if (!res.ok) throw new Error(`gemini ${res.status}: ${(await res.text()).replace(/s+/g, ' ').slice(0, 700)}`);
  const data = await res.json();
  return String(data?.choices?.[0]?.message?.content ?? '');
}

async function readOneCard(env, b64) {
  let raw;
  let source = 'ai';
  try {
    raw = await readWithWorkersAi(env, b64);
  } catch (err) {
    source = 'gemini';
    try { raw = await readWithGemini(env, b64); } catch (err2) {
      throw new Error(`workers ai: ${err?.message || err} | gemini: ${err2?.message || err2}`);
    }
  }
  let parsed = {};
  try { parsed = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)); } catch { /* logged below as unparseable */ }
  const type = ['connected', 'twin'].includes(parsed.card_type) ? parsed.card_type : 'other';
  const fields = cleanRead(parsed);
  // Belt and braces: a connected card has no real age, and a twin card has no listening-age decade.
  if (type === 'connected') delete fields.twin_age;
  if (type === 'twin') delete fields.shared_listening_age_decade;
  return { type, fields, raw, source };
}

// Record a read that came back incomplete. Never stores the image: only which fields were
// missing and the text the reader produced, so the wording that tripped it up can be seen.
async function logParse(env, source, missing, detail) {
  console.warn(`parse incomplete [${source}] missing=${missing.join(',')} detail=${detail.slice(0, 300)}`);
  await env.DB
    .prepare('INSERT INTO parse_log (created_at, source, missing, detail) VALUES (?, ?, ?, ?)')
    .bind(Date.now(), source, missing.join(','), detail.slice(0, 1500))
    .run();
}

async function readCards(request, env) {
  if (await limited(request, env, 'read')) return json(429, SLOW_DOWN);
  const body = await readJson(request, MAX_IMAGES * MAX_IMAGE_B64 + 10_000);
  const images = Array.isArray(body.images) ? body.images.slice(0, MAX_IMAGES) : [];
  if (!images.length || images.some((s) => typeof s !== 'string' || s.length > MAX_IMAGE_B64 || !/^[A-Za-z0-9+/=]+$/.test(s))) {
    return json(400, { error: 'Send up to four JPEG screenshots.' });
  }

  let reads;
  try {
    reads = await Promise.all(images.map((b64) => readOneCard(env, b64)));
  } catch (err) {
    // Every server reader failed (allowance used up and no Gemini key, cap reached, outage).
    // The browser falls back to reading on-device.
    console.error('vision read failed:', err?.message || err);
    return json(503, { error: 'The reader is busy.', fallback: true });
  }

  const fields = {};
  for (const r of reads) for (const [k, v] of Object.entries(r.fields)) if (!(k in fields)) fields[k] = v;

  for (const r of reads) {
    // The connected card is modular, so absent sentences are normal: only log it when nothing was read.
    const missing = r.type === 'other' ? ['unrecognized_card']
      : r.type === 'connected' ? (CARD_FIELDS.some((k) => k in r.fields) ? [] : ['no_connected_fields'])
      : EXPECTED.twin.filter((k) => !(k in r.fields));
    if (missing.length) await logParse(env, r.source, missing, r.raw);
  }
  return json(200, { fields, cards: reads.map((r) => r.type), readers: [...new Set(reads.map((r) => r.source))] });
}

// The on-device fallback reader reports its own misses here.
async function clientParseLog(request, env) {
  if (await limited(request, env, 'log')) return json(429, SLOW_DOWN);
  const body = await readJson(request);
  const known = new Set([...CARD_FIELDS, ...TWIN_FIELDS, 'unrecognized_card', 'no_connected_fields']);
  const missing = (Array.isArray(body.missing) ? body.missing : []).filter((k) => known.has(k)).slice(0, 12);
  if (!missing.length) return json(400, { error: 'Nothing to log.' });
  await logParse(env, 'ocr', missing, text(String(body.detail ?? '').replace(/\n/g, ' / '), 1500));
  return json(200, { logged: true });
}

// ---------- matching ----------
async function findMatches(env, me) {
  // Database reads are metered, so candidates are fetched through indexes only, never by scanning.
  // 1. People holding the same bridge artists (index on bridge_key): matches and near misses.
  // 2. A match needs BOTH twin cards to describe the other person, so the only other possible
  //    twins are people whose card names my sign and age AND who are the sign and age my card
  //    names (index on twin_sign, twin_age). Without my own twin card there is nothing to look up.
  const byCardQuery = me.bridge_key
    ? env.DB.prepare('SELECT * FROM profiles WHERE bridge_key = ? AND id != ? LIMIT 40').bind(me.bridge_key, me.id).all()
    : { results: [] };
  const byFactsQuery = me.twin_sign && Number.isInteger(me.twin_age)
    ? env.DB.prepare('SELECT * FROM profiles WHERE twin_sign = ? AND twin_age BETWEEN ? AND ? AND my_sign = ? AND my_age BETWEEN ? AND ? AND id != ? LIMIT 60')
      .bind(me.my_sign, me.my_age - 1, me.my_age + 1, me.twin_sign, me.twin_age - 1, me.twin_age + 1, me.id).all()
    : { results: [] };
  const [byCard, byFacts, shares] = await Promise.all([
    byCardQuery,
    byFactsQuery,
    env.DB.prepare('SELECT from_id, to_id FROM shares WHERE from_id = ? OR to_id = ?').bind(me.id, me.id).all(),
  ]);
  const cands = new Map([...byCard.results, ...byFacts.results].map((p) => [p.id, p]));
  const iShared = new Set(shares.results.filter((s) => s.from_id === me.id).map((s) => s.to_id));
  const theyShared = new Set(shares.results.filter((s) => s.to_id === me.id).map((s) => s.from_id));

  const matches = [];
  let unverified = 0;
  for (const them of cands.values()) {
    const c = compare(me, them);
    if (isMatch(c)) {
      const mutual = iShared.has(them.id) && theyShared.has(them.id);
      matches.push({
        ref: them.id,
        display_name: them.display_name,
        confidence: c.confidence,
        // Did THEIR twin card describe me? False when they left it blank: worth knowing before sharing contact.
        describes_you: c.factHits[1] >= 2,
        you_shared: iShared.has(them.id),
        they_shared: theyShared.has(them.id),
        contact: mutual ? them.contact : null, // only after both people agree
      });
    } else if (isNearMiss(c)) {
      // Close, but something does not line up. Counted, never shown, and never says which detail.
      unverified += 1;
    }
  }
  matches.sort((a, b) => b.confidence - a.confidence);
  return { matches: matches.slice(0, 5), unverified };
}

// ---------- who is still waiting (public, totals only) ----------
// Lines for the ticker on the front page. Everything here is a count over several people:
// nobody's own age, sign or city is ever sent, and a group has to have WAITING_MIN people in it.
const WAITING_MIN = 3;
const WAITING_TTL = 600; // seconds each edge location keeps its copy
const WAITING_REFRESH = 30 * 60_000; // the totals themselves are recomputed at most this often, for everyone

const CLEAN = /^[\p{L}\p{M}\p{N} .'&!+\-]{2,28}$/u;
const titled = (s) => (s === s.toLowerCase() ? s.replace(/(^|[\s-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase()) : s);

// Group free-typed names by their normalized key, label each group with its most common spelling.
function tally(pairs) {
  const groups = new Map();
  for (const [key, raw] of pairs) {
    const label = String(raw ?? '').trim().replace(/\s+/g, ' ');
    if (!key || !CLEAN.test(label)) continue;
    const g = groups.get(key) ?? { n: 0, spellings: new Map() };
    g.n += 1;
    g.spellings.set(label, (g.spellings.get(label) ?? 0) + 1);
    groups.set(key, g);
  }
  return [...groups.values()]
    .filter((g) => g.n >= WAITING_MIN)
    .sort((a, b) => b.n - a.n)
    .map((g) => {
      const spellings = [...g.spellings].sort((a, b) => b[1] - a[1]);
      const cased = spellings.find(([s]) => s !== s.toLowerCase());
      return { n: g.n, label: cased ? cased[0] : titled(spellings[0][0]) };
    });
}

async function waiting(env) {
  const { results } = await env.DB
    .prepare('SELECT bridge_artist_a, bridge_artist_b, bridge_key, my_city, my_age, my_sign FROM profiles ORDER BY created_at DESC LIMIT 20000')
    .all();
  const seen = new Map();
  for (const p of results) if (p.bridge_key) seen.set(p.bridge_key, (seen.get(p.bridge_key) ?? 0) + 1);
  // Still waiting: nobody else has entered the same bridge artists yet.
  const alone = results.filter((p) => !p.bridge_key || seen.get(p.bridge_key) === 1);

  const artists = tally(alone.flatMap((p) => [[norm(p.bridge_artist_a), p.bridge_artist_a], [norm(p.bridge_artist_b), p.bridge_artist_b]]));
  const cities = tally(alone.map((p) => [cityKey(p.my_city), String(p.my_city ?? '').split(',')[0]]));
  const signs = tally(alone.map((p) => [norm(p.my_sign), p.my_sign]));
  const decades = new Map();
  for (const p of alone) {
    if (!Number.isInteger(p.my_age)) continue;
    const d = Math.floor(p.my_age / 10) * 10;
    decades.set(d, (decades.get(d) ?? 0) + 1);
  }

  // Each line is [count, text]; the page puts the count in front.
  const lines = [];
  for (const a of artists.slice(0, 14)) lines.push([a.n, `${a.label} fans are still waiting for their twin`]);
  for (const c of cities.slice(0, 12)) lines.push([c.n, `people from ${c.label} are still waiting for their twin`]);
  for (const s of signs.slice(0, 4)) lines.push([s.n, `${s.label.endsWith('s') ? s.label : s.label + 's'} are still waiting`]);
  for (const [d, n] of [...decades].sort((a, b) => b[1] - a[1]).slice(0, 3)) {
    if (n >= WAITING_MIN) lines.push([n, d < 20 ? 'teenagers are still waiting' : `people in their ${d}s are still waiting`]);
  }
  return { total: results.length, waiting: alone.length, lines };
}

// Counting means reading every profile, and database reads are metered. So the result is stored
// as one row that every visitor shares; reading it costs a single row.
// The snapshots table is created by migration 0005; this covers a deploy that lands before it.
const ensureSnapshots = (env) => env.DB.prepare('CREATE TABLE IF NOT EXISTS snapshots (k TEXT PRIMARY KEY, v TEXT NOT NULL, expires INTEGER NOT NULL)').run();
async function waitingSnapshot(env) {
  const now = Date.now();
  const read = () => env.DB.prepare("SELECT v, expires FROM snapshots WHERE k = 'waiting'").first();
  const row = await read().catch(async (err) => { if (!/no such table/i.test(String(err?.message))) throw err; await ensureSnapshots(env); return null; });
  if (row && row.expires > now) return row.v;
  // Claim the refresh first so a burst of visitors does not all recount at once.
  if (row) await env.DB.prepare("UPDATE snapshots SET expires = ? WHERE k = 'waiting'").bind(now + 120_000).run();
  const v = JSON.stringify(await waiting(env));
  await env.DB.prepare("INSERT INTO snapshots (k, v, expires) VALUES ('waiting', ?1, ?2) ON CONFLICT(k) DO UPDATE SET v = ?1, expires = ?2").bind(v, now + WAITING_REFRESH).run();
  return v;
}

async function waitingCached(request, env, ctx) {
  const key = new Request(new URL('/api/waiting', request.url).toString());
  const hit = await caches.default.match(key);
  if (hit) return hit;
  let body;
  try { body = await waitingSnapshot(env); } catch (err) {
    console.error('waiting snapshot failed:', err?.message || err);
    return json(503, { error: 'Not available right now.' }); // the page simply shows no ticker
  }
  const res = new Response(body, {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': `public, max-age=${WAITING_TTL}`,
      'X-Content-Type-Options': 'nosniff',
    },
  });
  ctx.waitUntil(caches.default.put(key, res.clone()));
  return res;
}

// ---------- routes ----------
async function api(request, env, pathname, ctx) {
  const { method } = request;

  if (pathname === '/api/health') return json(200, { ok: true });
  if (pathname === '/api/waiting' && method === 'GET') return waitingCached(request, env, ctx);
  if (pathname === '/api/read-cards' && method === 'POST') return readCards(request, env);
  if (pathname === '/api/parse-log' && method === 'POST') return clientParseLog(request, env);

  if (pathname === '/api/profiles' && method === 'POST') {
    if (await limited(request, env, 'write')) return json(429, SLOW_DOWN);
    const { profile, error } = parseProfile(await readJson(request));
    if (error) return json(400, { error });
    const id = crypto.randomUUID();
    const token = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
    const now = Date.now();
    await env.DB
      .prepare(`INSERT INTO profiles (id, token_hash, ${COLS.join(', ')}, created_at, updated_at) VALUES (?, ?, ${COLS.map(() => '?').join(', ')}, ?, ?)`)
      .bind(id, await sha256(token), ...COLS.map((c) => profile[c]), now, now)
      .run();
    return json(201, { id, token });
  }

  const m = /^\/api\/profiles\/([0-9a-f-]{36})(\/matches|\/share)?$/.exec(pathname);
  if (!m) return json(404, { error: 'Not found.' });

  const me = await env.DB.prepare('SELECT * FROM profiles WHERE id = ?').bind(m[1]).first();
  // Same response for "missing" and "wrong key" so ids can't be probed.
  if (!(await authed(request, me))) return json(401, { error: 'That profile is gone or the key is wrong.' });

  if (m[2] === '/matches' && method === 'GET') return json(200, await findMatches(env, me));

  if (m[2] === '/share' && method === 'POST') {
    const { ref } = await readJson(request);
    const them = typeof ref === 'string' ? await env.DB.prepare('SELECT * FROM profiles WHERE id = ?').bind(ref).first() : null;
    if (!them || them.id === me.id || !isMatch(compare(me, them))) return json(404, { error: 'No such match.' });
    await env.DB.prepare('INSERT OR IGNORE INTO shares (from_id, to_id) VALUES (?, ?)').bind(me.id, them.id).run();
    return json(200, { shared: true });
  }

  if (!m[2] && method === 'PUT') {
    if (await limited(request, env, 'write')) return json(429, SLOW_DOWN);
    const { profile, error } = parseProfile(await readJson(request));
    if (error) return json(400, { error });
    // The details that prove a twin can only be changed a few times a day, so nobody can keep
    // trying values until something matches. Fixing a typo in an artist or a name is not counted.
    const proofChanged = PROOF_COLS.some((c) => String(profile[c] ?? '').toLowerCase() !== String(me[c] ?? '').toLowerCase());
    const today = new Date().toISOString().slice(0, 10);
    const editsToday = me.edit_day === today ? me.edit_count : 0;
    if (proofChanged && editsToday >= MAX_PROOF_EDITS) {
      console.warn(`edit limit reached, profile flagged: ${me.id}`);
      await env.DB.prepare('UPDATE profiles SET flagged = flagged + 1 WHERE id = ?').bind(me.id).run();
      return json(429, { error: "You've changed these details a few times today. Check them against your screenshot and try again tomorrow." });
    }
    await env.DB
      .prepare(`UPDATE profiles SET ${COLS.map((c) => `${c} = ?`).join(', ')}, updated_at = ?, edit_day = ?, edit_count = ? WHERE id = ?`)
      .bind(...COLS.map((c) => profile[c]), Date.now(), proofChanged ? today : me.edit_day, proofChanged ? editsToday + 1 : me.edit_count, me.id)
      .run();
    return json(200, { id: me.id });
  }

  if (!m[2] && method === 'DELETE') {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM shares WHERE from_id = ? OR to_id = ?').bind(me.id, me.id),
      env.DB.prepare('DELETE FROM profiles WHERE id = ?').bind(me.id),
    ]);
    return json(200, { deleted: true });
  }

  return json(405, { error: 'Method not allowed.' });
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith('/api/')) return env.ASSETS.fetch(request); // static site (see public/_headers)
    try {
      return await api(request, env, pathname, ctx);
    } catch (err) {
      if (!err.status) console.error(err);
      // The free database allowance for the day is used up: say something a person can act on.
      if (/row read limit|free tier daily/i.test(String(err?.message))) {
        return json(503, { error: "We're over capacity right now. Anything you already saved is safe. Please try again in a little while." });
      }
      return json(err.status || 500, { error: err.status ? 'Bad request.' : 'Something broke on our end.' });
    }
  },
};
