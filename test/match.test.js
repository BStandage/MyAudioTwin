import test from 'node:test';
import assert from 'node:assert/strict';
import { norm, normSong, bridgeKey, cityKey, score, verify } from '../lib/match.js';

const card = (o = {}) => {
  const p = { a: 'The Marías', b: 'Tame Impala', song: 'Heavy', plays: 42, count: 17, facts: {}, ...o };
  return {
    bridge_key: bridgeKey(p.a, p.b),
    song_key: normSong(p.song),
    connected_song_plays: p.plays,
    shared_artist_count: p.count,
    ...p.facts,
  };
};

// Ana's card describes Bo, and Bo's describes Ana.
const ana = (o) => card({ facts: { twin_age: 24, twin_sign: 'Aries', twin_city: 'Sydney, Australia', my_age: 31, my_sign: 'Leo', my_city: 'Tampa' }, ...o });
const bo = (o) => card({ a: 'tame impala', b: 'marias', facts: { twin_age: 31, twin_sign: 'Leo', twin_city: 'Tampa, FL', my_age: 24, my_sign: 'aries', my_city: 'Sydney' }, ...o });

test('normalizes names', () => {
  assert.equal(norm('  The Marías '), 'marias');
  assert.equal(norm('Florence & The Machine'), norm('florence and the machine'));
  assert.notEqual(norm('宇多田ヒカル'), '');
  assert.equal(cityKey('Sydney, Australia'), cityKey('sydney'));
});

test('normalizes song suffixes', () => {
  assert.equal(normSong('Heavy (feat. Someone)'), normSong('heavy'));
  assert.equal(normSong('Heroes - 2017 Remaster'), normSong('Heroes'));
  assert.notEqual(normSong('(What a) Wonderful World'), '');
});

test('bridge pair is unordered', () => {
  assert.equal(bridgeKey('Tame Impala', 'the marias'), bridgeKey('The Marías', 'TAME IMPALA'));
  assert.equal(bridgeKey('', 'x'), '');
});

test('instant 100 when bridge + song + count line up', () => {
  const r = score(card(), card({ a: 'tame impala', b: 'marias', plays: null }));
  assert.deepEqual(r, { score: 100, instant: true });
});

test('point values', () => {
  assert.equal(score(card(), card({ song: 'x', plays: 1, count: 1 })).score, 50);
  assert.equal(score(card(), card({ a: 'x', plays: 1, count: 1 })).score, 30);
  assert.equal(score(card(), card({ a: 'x', song: 'y' })).score, 30); // plays + count
  assert.equal(score(card(), card({ count: 3 })).score, 95); // bridge + song + plays
  assert.equal(score(card({ plays: null, count: null }), card({ plays: null, count: null })).score, 80);
});

test('real twins verify', () => {
  assert.equal(verify(ana(), bo()), true);
  assert.equal(verify(bo(), ana()), true);
});

test('age may be off by one, and one wrong fact is tolerated', () => {
  const older = bo();
  older.my_age = 25;
  older.my_city = 'Melbourne';
  assert.equal(verify(ana(), older), true);
});

test('copying the public card is not enough', () => {
  // Impostor has every connected-card detail and even claims the facts Ana's card lists,
  // but has no card that describes Ana.
  const impostor = bo();
  Object.assign(impostor, { twin_age: 27, twin_sign: 'Gemini', twin_city: 'Miami' });
  assert.equal(score(ana(), impostor).score, 100);
  assert.equal(verify(ana(), impostor), false);
});

test('cards with a shared genre and no artist count verify', () => {
  const a = ana({ count: null }); a.shared_genre = 'Indie Rock';
  const b = bo({ count: null }); b.shared_genre = 'indie rock';
  assert.equal(verify(a, b), true);
  b.shared_genre = 'Shoegaze';
  assert.equal(verify(a, b), false);
  assert.equal(verify(ana({ count: null }), bo()), true); // one left the optional count empty
});

test('wrong hidden numbers fail even with good facts', () => {
  assert.equal(verify(ana(), bo({ plays: 41 })), false);
  assert.equal(verify(ana(), bo({ count: 16 })), false);
  assert.equal(verify(ana({ plays: null }), bo({ plays: null })), false); // plays is always required
});
