#!/usr/bin/env node
/**
 * node sim/cli.js validate [rounds]   exact engine vs Monte Carlo, several rule sets
 * node sim/cli.js count [rounds]      what Hi-Lo counting is actually worth
 */
import { freshShoe, roundEV, strategyChart, withRules, dealerOutcomes, OUTCOMES, handTotal, RANKS, valueOf } from '../src/engine.js';
import * as G from '../src/game.js';
import { simulate, decide, rng } from './table.js';

const [cmd = 'validate', arg] = process.argv.slice(2);
const pct = (x, d = 2) => `${(100 * x).toFixed(d)}%`;

const V = RANKS.map(valueOf);
const MOVE = { H: 'hit', S: 'stand', D: 'double', P: 'split', R: 'surrender' };

/**
 * Basic strategy through the playable table in src/game.js (the one the page deals).
 * `cut` 0 reshuffles before every round, which makes it comparable with the exact full-shoe value.
 */
function playTable(R, chart, rounds, seed, cut = 0) {
  const random = rng(seed);
  const g = G.newGame(R, { cut, random });
  let sum = 0;
  let sq = 0;
  for (let i = 0; i < rounds; i++) {
    G.deal(g, 1, { random });
    while (g.round.phase !== 'done') {
      if (g.round.phase === 'insurance') {
        G.act(g, 'noInsurance', { random });
        continue;
      }
      const r = g.round;
      const h = r.hands[r.active];
      const move = MOVE[decide(h.cards.map((c) => V[c]), V[r.dealer[0]], R, chart, h.split)];
      if (!G.legal(g).includes(move)) throw new Error(`table refused ${move}: the chart and the table disagree on the rules`);
      G.act(g, move, { random });
    }
    sum += g.round.net;
    sq += g.round.net ** 2;
  }
  const mean = sum / rounds;
  return { mean, se: Math.sqrt((sq / rounds - mean * mean) / rounds) };
}

function validate(rounds = 20_000_000) {
  console.log(`Exact engine vs ${rounds.toLocaleString()} simulated rounds (reshuffled every round)\n`);
  const sets = [
    ['8 decks, S17, DAS, peek, 3:2', { decks: 8 }],
    ['6 decks, H17, DAS, late surrender', { decks: 6, h17: true, surrender: true }],
    ['6 decks, S17, no hole card (ENHC)', { decks: 6, peek: false }],
    ['1 deck, H17, 6:5, double 10-11', { decks: 1, h17: true, bjPays: 1.2, double: '10-11' }],
  ];
  for (const [name, rules] of sets) {
    const R = withRules(rules);
    const exact = roundEV(freshShoe(R.decks), R);
    const chart = strategyChart(R);
    const sim = simulate(R, chart, { rounds, pen: 0, seed: 7 });
    const z = (sim.evPerRound - exact) / sim.se;
    console.log(
      `${name.padEnd(36)} exact ${pct(exact, 3).padStart(8)}   sim ${pct(sim.evPerRound, 3).padStart(8)} ± ${pct(sim.se, 3)}   z=${z.toFixed(2)}`,
    );
  }

  // The playable table the page deals (src/game.js): same rules and chart, a whole shoe shuffled every round.
  const tableRounds = Math.max(1, Math.round(rounds / 20)); // a full shuffle per round is the slow part
  console.log(`\nPlayable table (src/game.js), ${tableRounds.toLocaleString()} rounds each, whole shoe shuffled every round`);
  for (const [name, rules] of sets) {
    const R = withRules(rules);
    const exact = roundEV(freshShoe(R.decks), R);
    const t = playTable(R, strategyChart(R), tableRounds, 9);
    console.log(
      `${name.padEnd(36)} exact ${pct(exact, 3).padStart(8)}   table ${pct(t.mean, 3).padStart(8)} ± ${pct(t.se, 3)}   z=${((t.mean - exact) / t.se).toFixed(2)}`,
    );
  }

  // Dealer distribution with removal: a depleted single deck, exact vs simulated.
  const shoe = freshShoe(1);
  for (const v of [10, 10, 10, 10, 10, 10, 5, 5, 4, 1]) shoe[v]--; // ten-poor, 42 cards
  const up = 6;
  shoe[up]--;
  const exact = dealerOutcomes(shoe, up, { h17: true });
  const random = rng(11);
  const n = 2_000_000;
  const hits = new Array(7).fill(0);
  const deck = [];
  for (let v = 1; v <= 10; v++) for (let k = 0; k < shoe[v]; k++) deck.push(v);
  for (let i = 0; i < n; i++) {
    let left = deck.length;
    const d = [up];
    for (;;) {
      const { total, soft } = handTotal(d);
      if (total > 17 || (total === 17 && !soft)) break;
      const j = Math.floor(random() * left);
      d.push(deck[j]);
      [deck[j], deck[left - 1]] = [deck[left - 1], deck[j]];
      left--;
    }
    const t = handTotal(d).total;
    hits[t > 21 ? 5 : t - 17]++;
  }
  console.log(`\nDealer 6 up, H17, depleted 1-deck shoe (${deck.length} cards): exact vs ${n.toLocaleString()} sims`);
  OUTCOMES.slice(0, 6).forEach((o, i) => {
    const p = hits[i] / n;
    const se = Math.sqrt((exact[i] * (1 - exact[i])) / n);
    console.log(`  ${o.padEnd(5)} exact ${pct(exact[i])}  sim ${pct(p)}  z=${((p - exact[i]) / se).toFixed(2)}`);
  });
}

function count(rounds = 20_000_000) {
  const ramp = (spread) => (tc) => Math.max(1, Math.min(spread, 2 * (tc - 1)));
  const wong = (spread, minTc) => (tc) => (tc < minTc ? 0 : ramp(spread)(tc));
  const scenarios = [
    ['Online live table, flat bet', { decks: 8 }, 0.5, () => 1],
    ['Online live table, Hi-Lo 1-8 spread', { decks: 8 }, 0.5, ramp(8)],
    ['Online live table, Hi-Lo, sit out below TC +1', { decks: 8 }, 0.5, wong(8, 1)],
    ['Good land game 6D 80% dealt, Hi-Lo 1-12', { decks: 6, surrender: true }, 0.8, ramp(12)],
  ];
  console.log(`Hi-Lo counting, ${rounds.toLocaleString()} rounds each, basic strategy + insurance at TC ≥ +3`);
  console.log('Bet ramp: 2 × (true count − 1) units, capped at the spread. One seat, heads-up.\n');
  for (const [name, rules, pen, betFor] of scenarios) {
    const R = withRules(rules);
    const chart = strategyChart(R);
    const r = simulate(R, chart, { rounds, pen, betFor, insureAt: 3, seed: 3 });
    const evPlayed = (r.evPerRound * rounds) / r.played;
    const n0 = evPlayed > 0 ? (r.sdPerRound / r.evPerRound) ** 2 : Infinity;
    console.log(name);
    console.log(
      `  edge on money wagered ${pct(r.edgePerWagered, 3)}   EV ${evPlayed.toFixed(4)} units per hand played (± ${(r.se * 1.96 * (rounds / r.played)).toFixed(4)})`,
    );
    console.log(
      `  avg bet ${r.avgBet.toFixed(2)} units   SD ${r.sdPerRound.toFixed(2)} units/round   hands played ${pct(r.played / rounds, 0)}   N0 ${Number.isFinite(n0) ? Math.round(n0).toLocaleString() + ' rounds' : 'never (negative EV)'}\n`,
    );
  }
}

if (cmd === 'validate') validate(arg ? Number(arg) : undefined);
else if (cmd === 'count') count(arg ? Number(arg) : undefined);
else console.log('usage: node sim/cli.js validate|count [rounds]');
