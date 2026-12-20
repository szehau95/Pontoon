import test from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../src/engine.js';
import { simulate, rng } from '../sim/table.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: got ${a}, want ${b} ± ${tol}`);
const shoeWithout = (decks, ...values) => {
  const s = E.freshShoe(decks);
  for (const v of values) s[v]--;
  return s;
};

test('dealer outcomes sum to 1 and match infinite-deck S17 bust rates', () => {
  // Infinite-deck reference values (S17; A and 10 conditioned on no dealer blackjack).
  const ref = { 2: 0.3536, 3: 0.3739, 4: 0.3945, 5: 0.4164, 6: 0.4231, 7: 0.2623, 8: 0.2447, 9: 0.2284, 10: 0.2298, 1: 0.1665 };
  for (const [up, bust] of Object.entries(ref)) {
    const d = E.dealerOutcomes(shoeWithout(4000, +up), +up, {});
    near(d.reduce((a, b) => a + b, 0), 1, 1e-9, `sum, ${up} up`);
    near(d[5], bust, 0.0002, `bust, ${up} up`);
  }
});

test('dealer outcomes with card removal agree with simulation', () => {
  const shoe = shoeWithout(1, 10, 10, 10, 10, 2, 2, 3, 6); // odd, depleted single deck
  const up = 6;
  const exact = E.dealerOutcomes(shoe, up, { h17: true });
  const deck = [];
  for (let v = 1; v <= 10; v++) for (let k = 0; k < shoe[v]; k++) deck.push(v);
  const random = rng(5);
  const n = 400_000;
  const hits = new Array(6).fill(0);
  for (let i = 0; i < n; i++) {
    let left = deck.length;
    const d = [up];
    for (;;) {
      const { total, soft } = E.handTotal(d);
      if (total > 17 || (total === 17 && !soft)) break;
      const j = Math.floor(random() * left);
      d.push(deck[j]);
      [deck[j], deck[left - 1]] = [deck[left - 1], deck[j]];
      left--;
    }
    const t = E.handTotal(d).total;
    hits[t > 21 ? 5 : t - 17]++;
  }
  hits.forEach((h, i) => {
    const se = Math.sqrt((exact[i] * (1 - exact[i])) / n);
    near(h / n, exact[i], 4.5 * se, E.OUTCOMES[i]);
  });
});

// Published 6-deck, S17, DAS, no-surrender basic strategy. Columns: 2..10, A.
const BS6 = {
  hard: {
    8: 'H H H H H H H H H H',
    9: 'H Dh Dh Dh Dh H H H H H',
    10: 'Dh Dh Dh Dh Dh Dh Dh Dh H H',
    11: 'Dh Dh Dh Dh Dh Dh Dh Dh Dh H',
    12: 'H H S S S H H H H H',
    13: 'S S S S S H H H H H',
    16: 'S S S S S H H H H H',
    17: 'S S S S S S S S S S',
  },
  soft: {
    13: 'H H H Dh Dh H H H H H',
    15: 'H H Dh Dh Dh H H H H H',
    17: 'H Dh Dh Dh Dh H H H H H',
    18: 'S Ds Ds Ds Ds S S H H H',
    19: 'S S S S S S S S S S',
  },
  pairs: {
    2: 'P P P P P P H H H H',
    4: 'H H H P P H H H H H',
    5: 'Dh Dh Dh Dh Dh Dh Dh Dh H H',
    6: 'P P P P P H H H H H',
    8: 'P P P P P P P P P P',
    9: 'P P P P P S P P S S',
    10: 'S S S S S S S S S S',
    1: 'P P P P P P P P P P',
  },
};

test('generated chart reproduces published 6-deck S17 DAS basic strategy', () => {
  const c = E.strategyChart({ decks: 6 });
  for (const part of ['hard', 'soft', 'pairs']) {
    for (const [row, want] of Object.entries(BS6[part])) {
      assert.equal(c[part][row].join(' '), want, `${part} ${row}`);
    }
  }
});

test('H17 + late surrender chart has the known rule-driven changes', () => {
  const c = E.strategyChart({ decks: 6, h17: true, surrender: true });
  const col = (u) => E.CHART_UPS.indexOf(u);
  assert.equal(c.hard[11][col(1)], 'Dh', '11 v A doubles under H17');
  assert.equal(c.hard[15][col(10)], 'Rh', '15 v 10 surrenders');
  assert.equal(c.hard[16][col(9)], 'Rh', '16 v 9 surrenders');
  assert.equal(c.hard[17][col(1)], 'Rs', '17 v A surrenders under H17');
  assert.equal(c.pairs[8][col(1)], 'Rp', '8-8 v A surrenders under H17');
  assert.equal(c.soft[18][col(2)], 'Ds', 'A7 v 2 doubles under H17');
  assert.equal(c.soft[19][col(6)], 'Ds', 'A8 v 6 doubles under H17');
});

test('house edge of standard games lands where it should', () => {
  const edge = (r) => -E.roundEV(E.freshShoe(r.decks), r);
  const base = edge({ decks: 6 });
  near(base, 0.0046, 0.0004, '6D S17 DAS, split once');
  near(edge({ decks: 6, peek: false }) - base, 0.0011, 0.0004, 'no-hole-card penalty');
  near(edge({ decks: 6, bjPays: 1.2 }) - base, 0.0136, 0.0006, '6:5 blackjack penalty');
  near(edge({ decks: 6, h17: true }) - base, 0.0021, 0.0004, 'H17 penalty');
});

test('exact round value agrees with a simulated table', () => {
  const R = E.withRules({ decks: 2, h17: true, surrender: true });
  const exact = E.roundEV(E.freshShoe(2), R);
  const sim = simulate(R, E.strategyChart(R), { rounds: 1_500_000, pen: 0, seed: 9 });
  near(sim.evPerRound, exact, 4 * sim.se + 0.0002, 'EV per round');
});

test('the hand in the clip: 2-8 v 5 in a 4-deck shoe', () => {
  const counts = E.RANKS.map(() => 16);
  for (const r of ['2', '8', '5', '7', '9', '9', '9', '10', 'J', 'Q']) counts[E.RANKS.indexOf(r)]--;
  const shoe = E.shoeFromRanks(counts);
  const a = E.analyze({ shoe, player: [2, 8], up: 5, rules: { decks: 4 } });
  near(a.actions.stand[0], -0.186, 0.002, 'stand');
  near(a.actions.hit[0], 0.243, 0.002, 'hit');
  near(a.actions.double[0], 0.486, 0.002, 'double');
  near(a.actions.hit[2], 0.071, 0.001, 'push after hitting');
  assert.equal(a.best, 'double');
  near(counts[E.RANKS.indexOf('8')] / E.cardsLeft(shoe), 15 / 198, 1e-12, 'P(hole card is an 8)');
});

test('naturals, insurance and split aces', () => {
  const s = shoeWithout(6, 1, 10, 6);
  assert.equal(E.analyze({ shoe: s, player: [1, 10], up: 6 }).actions.stand[0], 1.5);

  const s2 = shoeWithout(6, 1, 10, 10);
  const enhc = E.analyze({ shoe: s2, player: [1, 10], up: 10, rules: { peek: false } });
  near(enhc.actions.stand[0], (1 - s2[1] / E.cardsLeft(s2)) * 1.5, 1e-12, 'no-hole-card natural v 10');

  const tenRich = shoeWithout(1, 2, 3, 4, 5, 6, 7, 8, 9, 2, 3, 4, 5, 1);
  const ins = E.analyze({ shoe: tenRich, player: [9, 9], up: 1, rules: { decks: 1 } }).insurance;
  near(ins.ev, 3 * ins.p10 - 1, 1e-12, 'insurance EV');
  assert.ok(ins.ev > 0, 'insure a ten-rich shoe');

  const aa = E.analyze({ shoe: shoeWithout(6, 1, 1, 6), player: [1, 1], up: 6 });
  assert.equal(aa.best, 'split');
  const afterSplit = E.analyze({ shoe: shoeWithout(6, 1, 1, 6, 5), player: [1, 5], up: 6, split: true });
  assert.deepEqual(Object.keys(afterSplit.actions), ['stand'], 'split aces take one card');
});

test('Hi-Lo running and true count', () => {
  const s = shoeWithout(2, 5, 6, 3, 10, 1, 8);
  const { rc, tc, decksLeft } = E.hiLo(s, 2);
  assert.equal(rc, 1);
  near(decksLeft, 98 / 52, 1e-12, 'decks left');
  near(tc, 1 / (98 / 52), 1e-12, 'true count');
});
