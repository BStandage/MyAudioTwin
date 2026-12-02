import test from 'node:test';
import assert from 'node:assert/strict';
import { norm, normSong, bridgeKey, cityKey, hasEnough, compare, isMatch, isNearMiss, signName } from '../lib/match.js';

// Build a stored-profile shape. Pass null / '' to leave a field out.
const profile = (o = {}) => {
  const p = {
    a: 'The Marías', b: 'Tame Impala', song: 'Heavy', plays: 42, count: 17, genre: '', decade: null,
    twin_age: null, twin_sign: '', twin_city: '', my_age: null, my_sign: '', my_city: '',
    ...o,
  };
  return {
    bridge_key: p.a && p.b ? bridgeKey(p.a, p.b) : '',
    song_key: p.song ? normSong(p.song) : '',
    connected_song_plays: p.plays,
    shared_artist_count: p.count,
    shared_genre: p.genre,
    shared_listening_age_decade: p.decade,
    twin_age: p.twin_age, twin_sign: p.twin_sign, twin_city: p.twin_city,
    my_age: p.my_age, my_sign: p.my_sign, my_city: p.my_city,
  };
};

// Ana's card describes Bo, and Bo's describes Ana.
const ANA = { twin_age: 24, twin_sign: 'Aries', twin_city: 'Sydney, Australia', my_age: 31, my_sign: 'Leo', my_city: 'Tampa' };
const BO = { a: 'tame impala', b: 'marias', twin_age: 31, twin_sign: 'Leo', twin_city: 'Tampa, FL', my_age: 24, my_sign: 'aries', my_city: 'Sydney' };
const ana = (o) => profile({ ...ANA, ...o });
const bo = (o) => profile({ ...BO, ...o });
const matched = (x, y) => isMatch(compare(x, y));

test('normalizes names, songs and cities', () => {
  assert.equal(norm('  The Marías '), 'marias');
  assert.equal(norm('Florence & The Machine'), norm('florence and the machine'));
  assert.notEqual(norm('宇多田ヒカル'), '');
  assert.equal(normSong('Heavy (feat. Someone)'), normSong('heavy'));
  assert.equal(normSong('Heroes - 2017 Remaster'), normSong('Heroes'));
  assert.equal(cityKey('Sydney, Australia'), cityKey('sydney'));
});

test('bridge pair is unordered', () => {
  assert.equal(bridgeKey('Tame Impala', 'the marias'), bridgeKey('The Marías', 'TAME IMPALA'));
  assert.equal(bridgeKey('', 'x'), '');
});

test('hasEnough: bridge artists, or location plus two more twin details', () => {
  const none = { bridge_artist_a: '', bridge_artist_b: '', twin_city: '', twin_age: null, twin_sign: '' };
  assert.equal(hasEnough(none), false);
  assert.equal(hasEnough({ ...none, bridge_artist_a: 'A', bridge_artist_b: 'B' }), true);
  assert.equal(hasEnough({ ...none, bridge_artist_a: 'A' }), false); // one artist is not a pair
  assert.equal(hasEnough({ ...none, twin_city: 'Sydney, Australia', twin_age: 24 }), true); // country + city + age
  assert.equal(hasEnough({ ...none, twin_city: 'Australia', twin_age: 24, twin_sign: 'Aries' }), true);
  assert.equal(hasEnough({ ...none, twin_city: 'Australia', twin_age: 24 }), false);
  assert.equal(hasEnough({ ...none, twin_age: 24, twin_sign: 'Aries' }), false); // no location
});

test('full cards from real twins: 100% and matched', () => {
  const c = compare(ana(), bo());
  assert.equal(c.confidence, 100);
  assert.equal(c.overlap, 10); // bridge, song, plays, count + 3 facts each way
  assert.equal(isMatch(c), true);
  assert.equal(matched(bo(), ana()), true);
});

test('a missing field never matches and never penalizes', () => {
  const full = compare(ana(), bo());
  const sparse = compare(ana({ plays: null, count: null, twin_city: '' }), bo({ song: '' }));
  assert.equal(sparse.confidence, 100); // nothing lost for blanks
  assert.equal(sparse.overlap < full.overlap, true);
  assert.equal(isMatch(sparse), true);
  // a blank on one side is skipped even when the other side filled it
  assert.equal(compare(ana({ genre: 'Indie Rock', decade: 20 }), bo()).overlap, full.overlap);
});

test('modular connected cards: only modules both people have are compared', () => {
  // Ana's card showed bridge + genre + listening decade; Bo typed bridge + song + plays + decade.
  const a = ana({ song: '', plays: null, count: null, genre: 'Indie Rock', decade: 20 });
  const b = bo({ count: null, decade: 20 });
  const c = compare(a, b);
  assert.equal(c.confidence, 100);
  assert.equal(c.overlap, 2 + 6); // bridge + decade, plus the facts
  assert.equal(isMatch(c), true);
  assert.equal(compare(a, bo({ count: null, decade: 30 })).confidence < 100, true);
});

test('listening age decade is never treated as a real age', () => {
  // Same decade as the twin's real age, but no age fact on either card: nothing to compare as age.
  const a = profile({ decade: 20, my_age: 24, my_sign: 'Aries' });
  const b = profile({ decade: 20, my_age: 31, my_sign: 'Leo' });
  const c = compare(a, b);
  assert.deepEqual(c.facts, [0, 0]);
  assert.equal(c.proof, 2); // plays + count only
});

test('confidence is earned / possible over shared fields', () => {
  // bridge (50) matches, song (30) differs, nothing else shared
  const c = compare(profile({ plays: null, count: null }), profile({ song: 'Other', plays: null, count: null }));
  assert.equal(c.confidence, 62); // 50 / 80
  assert.equal(c.overlap, 2);
});

test('needs 3 overlapping fields', () => {
  const c = compare(profile({ plays: null, count: null }), profile({ plays: null, count: null }));
  assert.equal(c.confidence, 100);
  assert.equal(c.overlap, 2); // bridge + song only
  assert.equal(isMatch(c), false);
});

test('both directions must pass: a blank twin card cannot be verified', () => {
  // Ana typed only her bridge artists. Bo's card describes her perfectly, but nothing she entered
  // describes Bo, so it is not shown as a match.
  const a = profile({ song: '', plays: null, count: null, my_age: 31, my_sign: 'Leo', my_city: 'Tampa' });
  const c = compare(a, bo());
  assert.equal(c.personal, 2);
  assert.equal(isMatch(c), false);
  assert.equal(isNearMiss(c), true); // worth a "double-check your details" nudge
  // once she adds the age and sign from her twin card, it is a match
  assert.equal(matched(profile({ song: '', plays: null, count: null, ...ANA }), bo()), true);
});

test('near miss: close cards get a nudge, strangers and repeat sign-ups do not', () => {
  assert.equal(isNearMiss(compare(ana(), bo())), false); // a match is not a near miss
  assert.equal(isNearMiss(compare(ana(), bo({ my_sign: 'Taurus' }))), true); // one detail off
  // same popular artists and nothing else in common: just a stranger
  const stranger = profile({ song: 'Other', plays: 3, count: 4, twin_age: 40, twin_sign: 'Gemini', twin_city: 'Oslo', my_age: 50, my_sign: 'Virgo', my_city: 'Lima' });
  assert.equal(isNearMiss(compare(ana(), stranger)), false);
  // the same person twice
  assert.equal(isNearMiss(compare(ana(), ana({ my_city: 'Clearwater' }))), false);
});

test('age may be off by one, but a wrong age or star sign rules the pair out', () => {
  assert.equal(matched(ana(), bo({ my_age: 25 })), true);
  assert.equal(matched(ana(), bo({ my_age: 27 })), false);
  assert.equal(matched(ana(), bo({ my_sign: 'Taurus' })), false);
});

test('same popular artists, same age, one lucky star sign is not a twin', () => {
  // Seen live: two 23-year-olds with the same bridge artists. One card had the other's sign right,
  // the other card did not, and neither card named the other's city.
  const x = profile({ song: '', plays: null, count: null, twin_age: 23, twin_sign: 'Virgo', twin_city: 'Asuncion, Paraguay', my_age: 23, my_sign: 'Libra', my_city: 'Athens' });
  const y = profile({ song: '', plays: null, count: null, twin_age: 24, twin_sign: 'Libra', twin_city: 'Hamilton, New Zealand', my_age: 23, my_sign: 'Capricorn', my_city: 'Florence' });
  const c = compare(x, y);
  assert.equal(c.confidence >= 70, true); // the percentage alone would have let them through
  assert.equal(c.personalMisses, 1);
  assert.equal(isMatch(c), false);
});

test('a different city is ignored when the rest of the card is solid', () => {
  // Same artists, song and hidden numbers, ages and signs right both ways, but each typed a town
  // the other's card did not name.
  const c = compare(ana({ my_city: 'St. Petersburg' }), bo({ my_city: 'Parramatta' }));
  assert.deepEqual(c.facts, [2, 2]); // age and sign each way; the cities are not counted at all
  assert.equal(c.confidence, 100);
  assert.equal(isMatch(c), true);
});

test('copying the public share card is not enough', () => {
  // The impostor has everything printed on Ana's post (artists, song, the city her twin is near)
  // but not the hidden numbers, and has no card describing Ana.
  const impostor = profile({ a: 'tame impala', b: 'marias', plays: null, count: null, my_age: 40, my_sign: 'Gemini', my_city: 'Sydney' });
  const c = compare(ana(), impostor);
  assert.equal(c.anchor, true);
  assert.equal(c.proof, 0);
  assert.equal(isMatch(c), false);
  // even one lucky guess at a private detail is not enough
  assert.equal(matched(ana(), profile({ a: 'tame impala', b: 'marias', plays: null, count: null, my_age: 40, my_sign: 'Aries', my_city: 'Sydney' })), false);
});

test('a filled-in twin card that describes someone else is rejected', () => {
  // Has every detail of Ana's own two cards (she posted the originals), but their twin card is not about Ana.
  const impostor = bo({ twin_age: 27, twin_sign: 'Gemini', twin_city: 'Miami' });
  const c = compare(ana(), impostor);
  assert.equal(c.confidence >= 70, true); // the percentage alone would have let them through
  assert.deepEqual(c.factHits, [3, 0]);
  assert.equal(isMatch(c), false);
});

test('different bridge artists rule a pair out even when every fact agrees', () => {
  const c = compare(ana(), bo({ a: 'Someone Else', b: 'Another Band', song: '', plays: null, count: null }));
  assert.equal(c.confidence >= 70, true);
  assert.equal(c.bridgeConflict, true);
  assert.equal(isMatch(c), false);
});

test('wrong hidden numbers drag confidence under the bar', () => {
  const guesser = profile({ a: 'tame impala', b: 'marias', plays: 5, count: 5, my_age: 40, my_sign: 'Gemini', my_city: 'Sydney' });
  assert.equal(matched(ana(), guesser), false);
});

test('twin-card-only profiles match on facts in both directions', () => {
  const blank = { a: '', b: '', song: '', plays: null, count: null };
  const a = profile({ ...blank, ...ANA });
  const b = profile({ ...blank, twin_age: 31, twin_sign: 'Leo', twin_city: 'Tampa, FL', my_age: 24, my_sign: 'aries', my_city: 'Sydney' });
  const c = compare(a, b);
  assert.equal(c.anchor, false);
  assert.equal(c.overlap, 6);
  assert.equal(isMatch(c), true);
  // one wrong detail, or no city in common, and it could be any of thousands of strangers
  assert.equal(matched(a, { ...b, my_sign: 'Taurus' }), false);
  assert.equal(matched(profile({ ...blank, ...ANA, my_city: 'Orlando' }), { ...b, my_city: 'Perth' }), false);
  // Seen live: ages and signs agreed both ways and one card named the right city, but the other
  // card placed its twin on a different continent. That is a coincidence, not a twin.
  assert.equal(matched(profile({ ...blank, ...ANA, my_city: 'Orlando' }), b), false);
  // one person left their own city blank: the single city that can be checked is enough
  assert.equal(matched(profile({ ...blank, ...ANA, my_city: '' }), b), true);
  // without a shared card detail, three coincidental facts one way are not enough
  const stranger = profile({ ...blank, my_age: 24, my_sign: 'Aries', my_city: 'Sydney' });
  assert.equal(matched(a, stranger), false);
});

test('the same person signing up twice does not match themselves', () => {
  // Seen live: same cards entered twice, and the twin happens to be about the same age.
  const once = ana({ my_age: 25 });
  const again = ana({ my_age: 25, my_city: 'Clearwater' });
  const c = compare(once, again);
  assert.equal(c.sameTwinCard, true);
  assert.equal(isMatch(c), false);
  assert.equal(compare(ana(), bo()).sameTwinCard, false);
});

test('star signs are understood in the languages cards come in', () => {
  for (const [typed, en] of [['Peixes', 'Pisces'], ['PISCIS', 'Pisces'], ['Escorpio', 'Scorpio'], ['Capricórnio', 'Capricorn'], ['Sagitário', 'Sagittarius'],
    ['Câncer', 'Cancer'], ['Leão', 'Leo'], ['Terazi', 'Libra'], ['Verseau', 'Aquarius'], ['Boogschutter', 'Sagittarius'], ['Géminis', 'Gemini'], [' aries ', 'Aries'], ['Áries', 'Aries']]) {
    assert.equal(signName(typed), en, typed);
  }
  assert.equal(signName('Ophiuchus'), '');
  assert.equal(signName(null), '');
});
