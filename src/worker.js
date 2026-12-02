import { bridgeKey, normSong, score, verify } from '../lib/match.js';

const SIGNS = ['Aries', 'Taurus', 'Gemini', 'Cancer', 'Leo', 'Virgo', 'Libra', 'Scorpio', 'Sagittarius', 'Capricorn', 'Aquarius', 'Pisces'];
const COLS = [
  'display_name', 'contact', 'bridge_artist_a', 'bridge_artist_b', 'shared_artist_count', 'shared_genre',
  'connected_song', 'connected_song_plays', 'bridge_key', 'song_key',
  'twin_city', 'twin_age', 'twin_sign', 'my_city', 'my_age', 'my_sign',
];
const WINDOW_MS = 10 * 60_000;
// Per IP, per 10 minutes.
const LIMITS = {
  write: 12, // creates + edits; also caps guessing at someone's proof
  read: 8, // screenshot reads (each spends from the free AI allowance)
  log: 10,
};

// Vision model used to read uploaded twin cards. Runs on Workers AI (free daily allowance).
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
const sign = (v) => SIGNS.find((s) => s.toLowerCase() === String(v ?? '').trim().toLowerCase()) || '';

function parseProfile(body) {
  if (!body || typeof body !== 'object') return { error: 'Invalid request.' };
  const p = {
    display_name: text(body.display_name, 40),
    contact: text(body.contact, 100),
    bridge_artist_a: text(body.bridge_artist_a, 80),
    bridge_artist_b: text(body.bridge_artist_b, 80),
    shared_artist_count: int(body.shared_artist_count, 0, 100000), // not every card shows it
    shared_genre: text(body.shared_genre, 40), // some cards show this instead
    connected_song: text(body.connected_song, 120),
    connected_song_plays: int(body.connected_song_plays, 0, 1000000),
    twin_city: text(body.twin_city, 60),
    twin_age: int(body.twin_age, 13, 120),
    twin_sign: sign(body.twin_sign),
    my_city: text(body.my_city, 60),
    my_age: int(body.my_age, 13, 120),
    my_sign: sign(body.my_sign),
  };
  if (!p.bridge_artist_a || !p.bridge_artist_b) return { error: 'Both bridge artists are required.' };
  if (!p.connected_song) return { error: 'The connected song is required.' };
  if (p.connected_song_plays === null) return { error: 'The number of plays from your connected card is required.' };
  if (p.twin_age === null || !p.twin_sign) return { error: "Your twin's age and star sign are required." };
  if (p.my_age === null || !p.my_sign) return { error: 'Your own age and star sign are required.' };
  if (!p.display_name) return { error: 'A name is required.' };
  if (!p.contact) return { error: 'A way to reach you is required.' };
  p.bridge_key = bridgeKey(p.bridge_artist_a, p.bridge_artist_b);
  p.song_key = normSong(p.connected_song);
  if (!p.bridge_key || !p.song_key) return { error: 'Those names need at least one letter or number.' };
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
const CARD_FIELDS = ['bridge_artist_a', 'bridge_artist_b', 'shared_artist_count', 'shared_genre', 'connected_song', 'connected_song_plays'];
const TWIN_FIELDS = ['twin_city', 'twin_age', 'twin_sign'];
// What a readable card of each type should always give us. Anything missing from here gets logged.
const EXPECTED = {
  connected: ['bridge_artist_a', 'bridge_artist_b', 'connected_song', 'connected_song_plays'],
  twin: ['twin_city', 'twin_age', 'twin_sign'],
};

const READ_PROMPT = `You read a screenshot of a music app's "audio twin" share card and extract its details as JSON.
The wording varies between cards, so go by meaning, not exact phrases.

card_type:
- "connected": describes how two listeners are connected (two bridge artists, shared artists or a shared genre, a song both played).
- "twin": describes one person (where they are located, age, star sign).
- "other": anything else.

Fields (use null when the card does not show it; never guess or invent):
- bridge_artist_a, bridge_artist_b: the two artists in a sentence like "We both jump from X to Y" or "You two hop from X to Y". X is a, Y is b.
- shared_artist_count: the number N in "N of our top artists are the same".
- shared_genre: the genre in "You share <genre> as a top genre".
- connected_song: the song TITLE only (not the artist) in "We each played <song> by <artist> more than N times" or "You each played <song> by <artist> N times".
- connected_song_plays: that number N.
- twin_city: the place after "Located close to:" or "Your audio twin is close to", written as shown (for example "Sydney, Australia").
- twin_age: the number shown under Age.
- twin_sign: the star sign.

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
    connected_song: blank(text(o.connected_song, 120)),
    connected_song_plays: int(o.connected_song_plays, 0, 1000000),
    twin_city: blank(text(o.twin_city, 60)),
    twin_age: int(o.twin_age, 13, 120),
    twin_sign: sign(o.twin_sign),
  };
  for (const k of Object.keys(out)) if (out[k] === '' || out[k] === null) delete out[k];
  return out;
}

async function readOneCard(env, b64) {
  const res = await env.AI.run(VISION_MODEL, {
    messages: [
      { role: 'system', content: READ_PROMPT },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Extract the details from this card.' },
          { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b64}` } },
        ],
      },
    ],
    response_format: { type: 'json_schema', json_schema: { name: 'card', schema: READ_SCHEMA } },
    chat_template_kwargs: { enable_thinking: false },
    max_tokens: 400,
    temperature: 0,
  });
  let raw = res?.choices?.[0]?.message?.content ?? res?.response ?? '';
  if (typeof raw !== 'string') raw = JSON.stringify(raw);
  let parsed = {};
  try { parsed = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)); } catch { /* logged below as unparseable */ }
  const type = ['connected', 'twin'].includes(parsed.card_type) ? parsed.card_type : 'other';
  return { type, fields: cleanRead(parsed), raw };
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
    // Out of free allowance, model unavailable, etc. The browser falls back to reading on-device.
    console.error('vision read failed:', err?.message || err);
    return json(503, { error: 'The reader is busy.', fallback: true });
  }

  const fields = {};
  for (const r of reads) for (const [k, v] of Object.entries(r.fields)) if (!(k in fields)) fields[k] = v;

  for (const r of reads) {
    const missing = r.type === 'other' ? ['unrecognized_card'] : EXPECTED[r.type].filter((k) => !(k in r.fields));
    if (missing.length) await logParse(env, 'ai', missing, r.raw);
  }
  return json(200, { fields, cards: reads.map((r) => r.type) });
}

// The on-device fallback reader reports its own misses here.
async function clientParseLog(request, env) {
  if (await limited(request, env, 'log')) return json(429, SLOW_DOWN);
  const body = await readJson(request);
  const known = new Set([...CARD_FIELDS, ...TWIN_FIELDS, 'unrecognized_card']);
  const missing = (Array.isArray(body.missing) ? body.missing : []).filter((k) => known.has(k)).slice(0, 12);
  if (!missing.length) return json(400, { error: 'Nothing to log.' });
  await logParse(env, 'ocr', missing, text(String(body.detail ?? '').replace(/\n/g, ' / '), 1500));
  return json(200, { logged: true });
}

// ---------- matching ----------
async function findMatches(env, me) {
  const [cands, shares] = await Promise.all([
    env.DB
      .prepare('SELECT * FROM profiles WHERE id != ? AND (bridge_key = ? OR song_key = ?) ORDER BY updated_at DESC LIMIT 200')
      .bind(me.id, me.bridge_key, me.song_key)
      .all(),
    env.DB.prepare('SELECT from_id, to_id FROM shares WHERE from_id = ? OR to_id = ?').bind(me.id, me.id).all(),
  ]);
  const iShared = new Set(shares.results.filter((s) => s.from_id === me.id).map((s) => s.to_id));
  const theyShared = new Set(shares.results.filter((s) => s.to_id === me.id).map((s) => s.from_id));

  const matches = [];
  let unverified = 0;
  for (const them of cands.results) {
    if (verify(me, them)) {
      const mutual = iShared.has(them.id) && theyShared.has(them.id);
      matches.push({
        ref: them.id,
        display_name: them.display_name,
        you_shared: iShared.has(them.id),
        they_shared: theyShared.has(them.id),
        contact: mutual ? them.contact : null, // only after both people agree
      });
    } else if (score(me, them).score >= 80) {
      // Has the public part of the card but not the proof. Counted, never shown.
      unverified += 1;
    }
  }
  return { matches: matches.slice(0, 5), unverified };
}

// ---------- routes ----------
async function api(request, env, pathname) {
  const { method } = request;

  if (pathname === '/api/health') return json(200, { ok: true });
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
    if (!them || them.id === me.id || !verify(me, them)) return json(404, { error: 'No such match.' });
    await env.DB.prepare('INSERT OR IGNORE INTO shares (from_id, to_id) VALUES (?, ?)').bind(me.id, them.id).run();
    return json(200, { shared: true });
  }

  if (!m[2] && method === 'PUT') {
    if (await limited(request, env, 'write')) return json(429, SLOW_DOWN);
    const { profile, error } = parseProfile(await readJson(request));
    if (error) return json(400, { error });
    await env.DB
      .prepare(`UPDATE profiles SET ${COLS.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
      .bind(...COLS.map((c) => profile[c]), Date.now(), me.id)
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
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith('/api/')) return env.ASSETS.fetch(request); // static site (see public/_headers)
    try {
      return await api(request, env, pathname);
    } catch (err) {
      if (!err.status) console.error(err);
      return json(err.status || 500, { error: err.status ? 'Bad request.' : 'Something broke on our end.' });
    }
  },
};
