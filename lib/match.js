// Matching rules. Pure functions, shared by the worker and the tests.

// Normalize a name so "The Marías", "the marias " and "MARIAS" all compare equal.
export function norm(s) {
  return String(s ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/^the /, '')
    .replace(/ /g, '');
}

// Song titles: also drop "(feat. X)", "[Remastered]", " - 2011 Remaster" style suffixes.
export function normSong(s) {
  const raw = String(s ?? '');
  const stripped = raw
    .replace(/\s*[([][^)\]]*[)\]]/g, '')
    .replace(/\s+-\s+.*\b(remaster(ed)?|version|edit|live|mix|mono|stereo|deluxe)\b.*$/i, '')
    .replace(/\s+(feat\.?|ft\.?|featuring)\s+.*$/i, '');
  return norm(stripped) || norm(raw);
}

// Unordered pair key: (A, B) and (B, A) produce the same key.
export function bridgeKey(a, b) {
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return '';
  return [x, y].sort().join('|');
}

// "Sydney, Australia" and "sydney" are the same place for our purposes.
export const cityKey = (s) => norm(String(s ?? '').split(',')[0]);

const isNum = (n) => Number.isInteger(n);

/**
 * The "My Audio Twin" card describes the OTHER person. Count how many of the facts on
 * `card` (twin_age, twin_sign, twin_city) agree with what `person` privately said about
 * themselves (my_age, my_sign, my_city). Age may be off by one: birthdays happen.
 */
export function proofCount(card, person) {
  let n = 0;
  if (isNum(card.twin_age) && isNum(person.my_age) && Math.abs(card.twin_age - person.my_age) <= 1) n += 1;
  if (norm(card.twin_sign) && norm(card.twin_sign) === norm(person.my_sign)) n += 1;
  if (cityKey(card.twin_city) && cityKey(card.twin_city) === cityKey(person.my_city)) n += 1;
  return n;
}

export const POINTS = { bridge: 50, song: 30, plays: 15, count: 15, fact: 4, factMax: 20 };
export const PROOF_NEEDED = 2; // of 3, in each direction

/**
 * Score how likely `them` is the twin of `me`. Both twins see the SAME
 * "How we're connected" card, so those fields are compared directly.
 */
export function score(me, them) {
  const bridge = !!me.bridge_key && me.bridge_key === them.bridge_key;
  const song = !!me.song_key && me.song_key === them.song_key;
  const plays = isNum(me.connected_song_plays) && me.connected_song_plays === them.connected_song_plays;
  const count = isNum(me.shared_artist_count) && me.shared_artist_count === them.shared_artist_count;

  // Instant match: the whole card lines up. Skip everything else.
  if (bridge && song && count) return { score: 100, instant: true };

  let total = 0;
  if (bridge) total += POINTS.bridge;
  if (song) total += POINTS.song;
  if (plays) total += POINTS.plays;
  if (count) total += POINTS.count;
  const cross = proofCount(me, them) + proofCount(them, me);
  total += Math.min(POINTS.factMax, cross * POINTS.fact);
  return { score: Math.min(100, total), instant: false };
}

/**
 * The gate for showing two people to each other. The connected card can be copied from a
 * public post, so on its own it proves nothing. A real twin also holds a twin card that
 * describes the other person, and that has to agree with facts the other person never published.
 */
export function verify(me, them) {
  // Cards vary: some show a shared-artist count, some a shared genre, some both. These two are
  // optional boxes, so they only count against a match when both people filled them in and they differ.
  const card =
    !!me.bridge_key && me.bridge_key === them.bridge_key &&
    !!me.song_key && me.song_key === them.song_key &&
    isNum(me.connected_song_plays) && me.connected_song_plays === them.connected_song_plays &&
    (!isNum(me.shared_artist_count) || !isNum(them.shared_artist_count) || me.shared_artist_count === them.shared_artist_count) &&
    (!norm(me.shared_genre) || !norm(them.shared_genre) || norm(me.shared_genre) === norm(them.shared_genre));
  return card && proofCount(me, them) >= PROOF_NEEDED && proofCount(them, me) >= PROOF_NEEDED;
}
