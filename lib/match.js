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

// Cards come in the listener's own language, so "Peixes", "Piscis" and "Poissons" are all Pisces.
// Spellings are in norm() form: lowercase, no accents.
const SIGN_NAMES = {
  Aries: 'aries ariete belier widder ram koc carneiro baran',
  Taurus: 'taurus tauro touro toro taureau stier boga byk',
  Gemini: 'gemini geminis gemeos gemelli gemeaux zwillinge tweelingen ikizler bliznieta',
  Cancer: 'cancer cancro krebs kreeft yengec caranguejo rak',
  Leo: 'leo leao leone lion lowe leeuw aslan lew',
  Virgo: 'virgo virgem vergine vierge jungfrau maagd basak panna',
  Libra: 'libra balanca bilancia balance waage weegschaal terazi waga',
  Scorpio: 'scorpio escorpio escorpiao escorpion scorpione scorpion skorpion schorpioen akrep',
  Sagittarius: 'sagittarius sagitario sagittario sagittaire schutze boogschutter yay strzelec',
  Capricorn: 'capricorn capricornio capricorno capricorne steinbock steenbok oglak koziorozec',
  Aquarius: 'aquarius acuario aquario acquario verseau wassermann waterman kova wodnik',
  Pisces: 'pisces piscis peixes pesci poissons fische vissen balik balık ryby',
};
const SIGN_LOOKUP = new Map(Object.entries(SIGN_NAMES).flatMap(([en, all]) => all.split(' ').map((w) => [w, en])));
/** English star sign for a sign written in any of the common card languages, or '' if unknown. */
export const signName = (s) => SIGN_LOOKUP.get(norm(s)) ?? '';

/**
 * Cards don't all show the same things, so every card field is optional. A profile has enough
 * to be matched when it has EITHER the twin's location plus two more twin-card details,
 * OR both bridge artists from the connected card.
 */
export function hasEnough(p) {
  if (norm(p.bridge_artist_a) && norm(p.bridge_artist_b)) return true;
  const where = String(p.twin_city ?? '');
  if (!norm(where)) return false;
  const parts = where.split(',').filter((s) => norm(s));
  const others = (parts.length > 1 ? 1 : 0) + (isNum(p.twin_age) ? 1 : 0) + (norm(p.twin_sign) ? 1 : 0);
  return others >= 2;
}

// Points per field. Bridge artists are the strongest key. The connected-card values are the
// original scoring; each twin-card fact (my card's description of you vs. what you said about
// yourself) is worth 25.
export const POINTS = { bridge: 50, song: 30, plays: 15, count: 15, genre: 10, decade: 10, fact: 25 };

/**
 * Compare two profiles using only fields BOTH sides filled in. The connected card is modular
 * (each one shows a random subset of sentences), so a field missing on either side is skipped
 * entirely: it cannot match and it cannot count against.
 *
 * Returns:
 *   confidence  points earned / points possible, as a whole percent (rounded down)
 *   overlap     how many fields both sides had
 *   anchor      a connected-card identifier (bridge artists or song) matched
 *   proof       matched fields that are NOT printed on the public share card
 *               (plays, shared-artist count, age, star sign)
 *   facts       twin-card facts compared, per direction: [mine about them, theirs about me]
 *   factHits    how many of those agreed, per direction
 */
export function compare(me, them) {
  let earned = 0;
  let possible = 0;
  let overlap = 0;
  let proof = 0;
  let anchor = false;
  const facts = [0, 0];
  const factHits = [0, 0];
  let personal = 0; // age and star sign agreements, both directions (max 4)
  let cities = 0;   // city agreements, both directions (max 2)
  let cityMisses = 0; // a card names one city and the other person typed a different one

  const field = (both, same, points, { isProof = false, isAnchor = false } = {}) => {
    if (!both) return;
    overlap += 1;
    possible += points;
    if (!same) return;
    earned += points;
    if (isProof) proof += 1;
    if (isAnchor) anchor = true;
  };

  // "How we're connected": identical on both twins' cards, so compared directly.
  field(!!me.bridge_key && !!them.bridge_key, me.bridge_key === them.bridge_key, POINTS.bridge, { isAnchor: true });
  field(!!me.song_key && !!them.song_key, me.song_key === them.song_key, POINTS.song, { isAnchor: true });
  field(isNum(me.connected_song_plays) && isNum(them.connected_song_plays), me.connected_song_plays === them.connected_song_plays, POINTS.plays, { isProof: true });
  field(isNum(me.shared_artist_count) && isNum(them.shared_artist_count), me.shared_artist_count === them.shared_artist_count, POINTS.count, { isProof: true });
  field(!!norm(me.shared_genre) && !!norm(them.shared_genre), norm(me.shared_genre) === norm(them.shared_genre), POINTS.genre);
  // Wrapped's "listening age" decade. A statement about the pair, never a person's real age.
  field(isNum(me.shared_listening_age_decade) && isNum(them.shared_listening_age_decade), me.shared_listening_age_decade === them.shared_listening_age_decade, POINTS.decade);

  // "My Audio Twin": each card describes the OTHER person. Age may be off by one (birthdays).
  [[me, them], [them, me]].forEach(([card, person], dir) => {
    const before = overlap;
    const earnedBefore = earned;
    field(isNum(card.twin_age) && isNum(person.my_age), Math.abs(card.twin_age - person.my_age) <= 1, POINTS.fact, { isProof: true });
    field(!!norm(card.twin_sign) && !!norm(person.my_sign), norm(card.twin_sign) === norm(person.my_sign), POINTS.fact, { isProof: true });
    // City only ever helps. The card says "located close to" a metro area and people type their own
    // town, so real twins routinely disagree here: a different city is ignored, not held against them.
    // It is printed on the share card, so it earns points but is not proof.
    const sameCity = !!cityKey(card.twin_city) && cityKey(card.twin_city) === cityKey(person.my_city);
    field(sameCity, true, POINTS.fact);
    if (sameCity) cities += 1;
    else if (cityKey(card.twin_city) && cityKey(person.my_city)) cityMisses += 1;
    personal += (earned - earnedBefore) / POINTS.fact - (sameCity ? 1 : 0);
    facts[dir] = overlap - before;
    factHits[dir] = (earned - earnedBefore) / POINTS.fact;
  });

  return {
    confidence: possible ? Math.floor((earned / possible) * 100) : 0, overlap, anchor, proof, facts, factHits, personal, cities, cityMisses,
    // Both hold the same twin card (same age and star sign on it). Twins' cards describe each other,
    // so identical cards mean one person signed up twice, not two twins. The place is left out:
    // people retype it differently the second time.
    sameTwinCard: isNum(me.twin_age) && me.twin_age === them.twin_age
      && !!norm(me.twin_sign) && norm(me.twin_sign) === norm(them.twin_sign),
    // Both gave bridge artists and they are different pairs.
    bridgeConflict: !!me.bridge_key && !!them.bridge_key && me.bridge_key !== them.bridge_key };
}

export const MIN_CONFIDENCE = 70;
export const MIN_OVERLAP = 3;
export const MIN_PROOF = 2;

/**
 * Whether two people are shown to each other.
 * - at least 70% of the points on the fields they both filled in, across at least 3 such fields
 * - at least 2 matching details that are not on the public share card, so copying someone's
 *   post is never enough
 * - bridge artists are the strongest key: if both people gave them and they differ, it is not a match
 * - two profiles holding the identical twin card are one person who signed up twice, never a match
 * - a twin card that was filled in must not plainly describe someone else: where 2+ facts were
 *   compared in a direction, at least half have to agree (a blank card is skipped, not failed)
 * - if no connected-card identifier matched (twin-card-only profiles), the facts have to carry it,
 *   and among thousands of people age and sign alone collide by chance: each card must get the
 *   other person's age AND star sign right, at least one card must name the other's city, and
 *   neither card may name a different city from the one the other person gave
 */
export function isMatch(c) {
  if (c.confidence < MIN_CONFIDENCE || c.overlap < MIN_OVERLAP) return false;
  if (c.proof < MIN_PROOF) return false;
  if (c.bridgeConflict || c.sameTwinCard) return false;
  for (const dir of [0, 1]) if (c.facts[dir] >= 2 && c.factHits[dir] * 2 < c.facts[dir]) return false;
  if (!c.anchor) return c.personal === 4 && c.cities >= 1 && c.cityMisses === 0;
  return true;
}
