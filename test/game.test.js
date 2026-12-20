import test from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../src/engine.js';
import * as G from '../src/game.js';
import { rng } from '../sim/table.js';

const V = E.RANKS.map(E.valueOf);
const vals = (cards) => cards.map((i) => V[i]);

/** A game whose shoe starts with `order`. Deal order: you, dealer up, you, then the hole card (peek games). */
const stacked = (rules, order) => G.newGame(rules, { random: rng(1), order });
const start = (rules, order, bet = 10) => {
  const g = stacked(rules, order);
  G.deal(g, bet);
  return g;
};

test('doubling deals exactly one card, doubles the stake and ends the hand', () => {
  // 6 + 5 = 11 against a 5 (10 underneath). The double card is a 2: you are stuck on 13.
  const g = start({ decks: 1 }, ['6', '5', '5', '10', '2', 'K']);
  assert.deepEqual(G.legal(g), ['hit', 'stand', 'double']);
  G.act(g, 'double');
  const r = g.round;
  const h = r.hands[0];
  assert.deepEqual(vals(h.cards), [6, 5, 2]);
  assert.equal(h.bet, 20);
  assert.ok(h.doubled && h.done);
  assert.equal(r.phase, 'done', 'the dealer plays straight after the double card');
  assert.deepEqual(vals(r.dealer), [5, 10, 10], 'dealer 15 draws the next card (K) and busts');
  assert.equal(h.result, 'win');
  assert.equal(r.net, 20);
  assert.equal(g.bankroll, 1020);
  assert.deepEqual(G.legal(g), ['deal']);
  assert.throws(() => G.act(g, 'hit'), /not allowed/);
});

test('double restrictions: totals, first two cards only, after splits only with DAS', () => {
  const canDouble = (rules, order) => G.legal(start(rules, order)).includes('double');
  assert.equal(canDouble({ double: '10-11' }, ['5', '7', '4', '9']), false, '9 under 10-11');
  assert.equal(canDouble({ double: '10-11' }, ['6', '7', '4', '9']), true, '10 under 10-11');
  assert.equal(canDouble({ double: '9-11' }, ['5', '7', '4', '9']), true, '9 under 9-11');
  assert.equal(canDouble({ double: '9-11' }, ['A', '7', '7', '9']), false, 'soft 18 under 9-11');
  assert.equal(canDouble({ double: 'any' }, ['A', '7', '7', '9']), true, 'soft 18 under any');
  assert.equal(canDouble({ double: 'none' }, ['6', '7', '5', '9']), false, 'no doubling');

  const g = start({}, ['2', '7', '3', '9', '4']);
  G.act(g, 'hit'); // 2-3-4: nine on three cards
  assert.deepEqual(G.legal(g), ['hit', 'stand']);

  const noDas = start({ das: false }, ['8', '6', '8', '10', '3']);
  G.act(noDas, 'split'); // first hand 8-3
  assert.deepEqual(G.legal(noDas), ['hit', 'stand']);
});

test('pairs split once, the hands are played in turn, and a double after the split takes one card', () => {
  // 8-8 against a 6 (10 underneath). Hand 1: 8-3, double, K = 21. Hand 2: 8-8, no resplit, stand.
  const g = start({ decks: 2, surrender: true }, ['8', '6', '8', '10', '3', 'K', '8', '9']);
  assert.deepEqual(G.legal(g), ['hit', 'stand', 'double', 'split', 'surrender']);
  G.act(g, 'split');
  const r = g.round;
  assert.deepEqual(r.hands.map((h) => vals(h.cards)), [[8, 3], [8]], "hand 2's card comes when it is played");
  assert.deepEqual(G.legal(g), ['hit', 'stand', 'double'], 'no surrender after a split');
  G.act(g, 'double');
  assert.equal(r.active, 1);
  assert.deepEqual(r.hands.map((h) => vals(h.cards)), [[8, 3, 10], [8, 8]]);
  assert.deepEqual(G.legal(g), ['hit', 'stand', 'double'], 'no resplit');
  G.act(g, 'stand');
  assert.equal(r.phase, 'done');
  assert.deepEqual(vals(r.dealer), [6, 10, 9]);
  assert.deepEqual(r.hands.map((h) => [h.bet, h.net]), [[20, 20], [10, 10]]);
  assert.equal(r.net, 30);

  // Any two ten-value cards are a pair.
  assert.ok(G.legal(start({}, ['J', '6', 'K', '9'])).includes('split'));
  assert.ok(!G.legal(start({ split: false }, ['8', '6', '8', '9'])).includes('split'));
});

test('split aces take one card each, and 21 after a split pays 1:1', () => {
  const g = start({}, ['A', '7', 'A', '10', 'K', '9']);
  G.act(g, 'split');
  const r = g.round;
  assert.equal(r.phase, 'done', 'both aces got their one card; the dealer stands on 17');
  assert.deepEqual(r.hands.map((h) => vals(h.cards)), [[1, 10], [1, 9]]);
  assert.deepEqual(r.hands.map((h) => h.result), ['win', 'win']);
  assert.equal(r.net, 20, 'A-K after a split is 21, not blackjack');

  const open = start({ hitSplitAces: true }, ['A', '7', 'A', '10', '5', '9']);
  G.act(open, 'split');
  assert.equal(open.round.active, 0);
  assert.ok(G.legal(open).includes('hit'));
});

test('late surrender costs half the bet, on the first two cards of an unsplit hand only', () => {
  const g = start({ surrender: true }, ['10', '10', '6', '7']);
  G.act(g, 'surrender');
  assert.equal(g.round.phase, 'done');
  assert.equal(g.round.hands[0].result, 'surrender');
  assert.equal(g.round.net, -5);
  assert.deepEqual(vals(g.round.dealer), [10, 7], 'no live hand: the dealer does not draw');

  assert.ok(!G.legal(start({ surrender: false }, ['10', '10', '6', '7'])).includes('surrender'));
  const hit = start({ surrender: true }, ['10', '10', '2', '7', '3']);
  G.act(hit, 'hit');
  assert.ok(!G.legal(hit).includes('surrender'));
});

test('hole-card game: the dealer peeks under an A or 10 and a blackjack ends the round at once', () => {
  const lose = start({}, ['9', '10', '2', 'A']);
  assert.equal(lose.round.phase, 'done', 'you never get to act');
  assert.ok(lose.round.dealerBJ);
  assert.equal(lose.round.net, -10, 'only the original bet is lost');

  const push = start({}, ['A', '10', 'K', 'A']);
  assert.equal(push.round.hands[0].result, 'push');
  assert.equal(push.round.net, 0);

  const on = start({}, ['9', '10', '2', '9']);
  assert.equal(on.round.phase, 'play');
  assert.ok(on.round.hole, 'the hole card stays face down');
  const u = G.unseen(on);
  assert.equal(u.reduce((a, b) => a + b, 0), 52 * 8 - 3, 'unseen = undealt + the face-down card');
  G.act(on, 'stand');
  assert.equal(on.round.hole, false);
});

test('insurance and even money against an ace', () => {
  const insured = start({}, ['10', 'A', '8', 'K']);
  assert.equal(insured.round.phase, 'insurance');
  assert.deepEqual(G.legal(insured), ['insurance', 'noInsurance']);
  G.act(insured, 'insurance');
  assert.equal(insured.round.phase, 'done');
  assert.equal(insured.round.net, 0, 'lose 10, insurance pays 2 × 5');

  const wasted = start({}, ['10', 'A', '8', '7']);
  G.act(wasted, 'insurance');
  assert.equal(wasted.round.phase, 'play');
  G.act(wasted, 'stand'); // 18 against A-7: the dealer stands on soft 18, push
  assert.equal(wasted.round.net, -5);

  const even = start({}, ['A', 'A', 'K', '9']);
  assert.deepEqual(G.legal(even), ['evenMoney', 'noInsurance']);
  G.act(even, 'evenMoney');
  assert.equal(even.round.hands[0].result, 'even money');
  assert.equal(even.round.net, 10);

  const declined = start({}, ['A', 'A', 'K', '9']);
  G.act(declined, 'noInsurance');
  assert.equal(declined.round.net, 15);
});

test('blackjack pays 3:2 or 6:5', () => {
  assert.equal(start({ bjPays: 1.5 }, ['A', '9', 'K', '8']).round.net, 15);
  assert.equal(start({ bjPays: 1.2 }, ['A', '9', 'K', '8']).round.net, 12);
});

test('the dealer stands or hits soft 17 per the rule', () => {
  const finish = (h17) => {
    const g = start({ h17 }, ['10', '6', '8', 'A', '3']); // A underneath the 6: soft 17
    G.act(g, 'stand');
    return g.round;
  };
  assert.equal(finish(false).net, 10);
  const hit = finish(true);
  assert.deepEqual(vals(hit.dealer), [6, 1, 3]);
  assert.equal(hit.net, -10);
});

test('no hole card: a dealer blackjack takes doubles and splits too, unless OBO', () => {
  const doubled = (obo) => {
    const g = start({ peek: false, obo }, ['6', '10', '5', '9', 'A']); // 11 v 10, double to 20, dealer draws A
    assert.equal(g.round.dealer.length, 1, 'no hole card dealt');
    G.act(g, 'double');
    return g.round.net;
  };
  assert.equal(doubled(false), -20);
  assert.equal(doubled(true), -10);

  const split = (obo) => {
    // 8-8 v 10: hand 1 8-2, double, 3. Hand 2 8-9, stand. Dealer: A.
    const g = start({ peek: false, obo }, ['8', '10', '8', '2', '3', '9', 'A']);
    G.act(g, 'split');
    G.act(g, 'double');
    G.act(g, 'stand');
    return g.round.net;
  };
  assert.equal(split(false), -30);
  assert.equal(split(true), -10);

  const bust = start({ peek: false, obo: true }, ['10', '10', '2', 'K', 'A']);
  G.act(bust, 'double'); // 22
  assert.equal(bust.round.net, -20, 'a busted double is lost in full even with OBO');

  assert.equal(start({ peek: false }, ['A', '10', 'K', 'A']).round.net, 0, 'blackjack v blackjack');
  assert.equal(start({ peek: false }, ['A', '10', 'K', '7']).round.net, 15);
});

test('the shoe is reshuffled at the cut card and no card goes missing', () => {
  const random = rng(3);
  const g = G.newGame({ decks: 2 }, { cut: 0.5, random });
  const total = (counts) => counts.reduce((a, b) => a + b, 0);
  let reshuffles = 0;
  for (let i = 0; i < 400; i++) {
    const due = g.pos >= 52 || 104 - g.pos < 15;
    assert.equal(G.needsShuffle(g), due);
    G.deal(g, 1, { random });
    assert.equal(g.round.shuffled, due);
    if (due) reshuffles++;
    while (g.round.phase !== 'done') {
      const L = G.legal(g);
      G.act(g, L.includes('noInsurance') ? 'noInsurance' : L.includes('split') ? 'split' : L.includes('double') ? 'double' : 'stand', { random });
    }
    const counts = new Array(13).fill(0);
    for (const c of g.cards) counts[c]++;
    assert.ok(counts.every((k) => k === 8), 'the shoe still holds 2 full decks');
    assert.equal(total(G.unseen(g)), 104 - g.pos);
  }
  assert.ok(reshuffles > 20);
});

test('the table pays what the solver predicts (first cards fixed, rest of a single deck shuffled)', () => {
  const cases = [
    ['double 11 v 6', { decks: 1 }, ['6', '6', '5'], 'double'],
    ['double 11 v 10, peek', { decks: 1 }, ['6', '10', '5'], 'double'],
    ['double 11 v 10, no hole card', { decks: 1, peek: false }, ['6', '10', '5'], 'double'],
    ['double 11 v 10, no hole card, OBO', { decks: 1, peek: false, obo: true }, ['6', '10', '5'], 'double'],
    ['split A-A v 6, H17', { decks: 1, h17: true }, ['A', '6', 'A'], 'split'],
    ['split A-A v 10, no hole card', { decks: 1, peek: false }, ['A', '10', 'A'], 'split'],
    ['stand 16 v 10, no hole card', { decks: 1, peek: false }, ['10', '10', '6'], 'stand'],
  ];
  const n = 40_000;
  for (const [label, rules, order, action] of cases) {
    const [p1, up, p2] = order.map(E.valueOf);
    const want = E.analyze({ shoe: (() => { const s = E.freshShoe(1); s[p1]--; s[up]--; s[p2]--; return s; })(), player: [p1, p2], up, rules }).actions[action][0];
    const random = rng(17);
    let sum = 0;
    let sq = 0;
    let k = 0;
    for (let i = 0; i < n; i++) {
      const g = G.newGame(rules, { random, order });
      G.deal(g, 1, { random });
      if (g.round.phase !== 'play') continue; // peeked blackjack: the solver's EV is conditional on none
      G.act(g, action, { random });
      sum += g.round.net;
      sq += g.round.net ** 2;
      k++;
    }
    const mean = sum / k;
    const se = Math.sqrt((sq / k - mean * mean) / k);
    assert.ok(Math.abs(mean - want) < 4 * se, `${label}: table ${mean.toFixed(4)} ± ${se.toFixed(4)}, solver ${want.toFixed(4)}`);
  }
});
