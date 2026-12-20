/**
 * Pontoon — exact, composition-dependent blackjack solver.
 *
 * Card values: 1 = Ace, 2..9, 10 = any ten-value card (10, J, Q, K).
 * A "shoe" is an array of 11 counts indexed by value (index 0 unused) that
 * holds the cards NOT yet seen. Every number this module returns is an exact
 * probability over those remaining cards: no sampling and no machine learning.
 *
 * Works unchanged in the browser and in Node (ES module, no dependencies).
 */

export const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

export const valueOf = (rank) =>
  rank === 'A' ? 1 : rank === 'J' || rank === 'Q' || rank === 'K' ? 10 : Number(rank);

/** Hi-Lo tag by card value (index 1..10). */
export const HI_LO = [0, -1, 1, 1, 1, 1, 1, 0, 0, 0, -1];

export const DEFAULT_RULES = Object.freeze({
  decks: 8,
  h17: false, // dealer hits soft 17
  bjPays: 1.5, // 3:2
  double: 'any', // 'any' | '9-11' | '10-11' | 'none'
  das: true, // double after split
  split: true, // pairs may be split once (resplits are not modelled)
  hitSplitAces: false,
  surrender: false, // late surrender
  peek: true, // dealer checks for blackjack under an A or 10 (hole-card game)
  obo: false, // no-hole-card game only: lose just the original bet to a dealer blackjack
});

export const withRules = (rules) => ({ ...DEFAULT_RULES, ...(rules || {}) });

export function freshShoe(decks) {
  const s = new Array(11).fill(0);
  for (let v = 1; v <= 9; v++) s[v] = 4 * decks;
  s[10] = 16 * decks;
  return s;
}

/** Convert 13 per-rank counts (RANKS order) to an 11-slot value shoe. */
export function shoeFromRanks(counts) {
  const s = new Array(11).fill(0);
  RANKS.forEach((r, i) => {
    s[valueOf(r)] += counts[i];
  });
  return s;
}

export function cardsLeft(s) {
  let n = 0;
  for (let v = 1; v <= 10; v++) n += s[v];
  return n;
}

export function handTotal(cards) {
  let hard = 0;
  let ace = false;
  for (const v of cards) {
    hard += v;
    if (v === 1) ace = true;
  }
  const soft = ace && hard <= 11;
  return { total: soft ? hard + 10 : hard, soft, hard, ace };
}

// ---------------------------------------------------------------------------
// Dealer

/** Dealer final-hand slots, in the order of every distribution array. */
export const OUTCOMES = ['17', '18', '19', '20', '21', 'Bust', 'Blackjack'];
const BUST = 5;
const BJ = 6;

// Multiset keys: 5 bits per card value, summed as plain numbers (exact below 2^53).
const POW = Array.from({ length: 11 }, (_, v) => (v ? 32 ** (v - 1) : 0));
const LEAF = [0, 1, 2, 3, 4, 5, 6].map((i) => {
  const a = new Float64Array(7);
  a[i] = 1;
  return a;
});

/**
 * Probability of each dealer final hand, drawing without replacement from `s`.
 * `noBJ` conditions the hole card on the dealer not holding blackjack (what the
 * player knows after the dealer peeks under an A or 10).
 * `s` is mutated during the recursion and restored before returning.
 */
function dealerDist(s, n, up, h17, noBJ) {
  const memo = new Map();
  const skip = noBJ ? (up === 1 ? 10 : up === 10 ? 1 : 0) : 0;
  const rec = (hard, ace, cards, key, left) => {
    const soft = ace && hard <= 11;
    const tot = soft ? hard + 10 : hard;
    if (tot > 21) return LEAF[BUST];
    if (tot >= 17 && !(h17 && soft && tot === 17)) {
      return cards === 2 && tot === 21 ? LEAF[BJ] : LEAF[tot - 17];
    }
    let out = memo.get(key);
    if (out) return out;
    out = new Float64Array(7);
    const ban = cards === 1 ? skip : 0;
    const denom = ban ? left - s[ban] : left;
    if (denom > 0) {
      for (let v = 1; v <= 10; v++) {
        const c = s[v];
        if (c === 0 || v === ban) continue;
        const p = c / denom;
        s[v] = c - 1;
        const r = rec(hard + v, ace || v === 1, cards + 1, key + POW[v], left - 1);
        s[v] = c;
        for (let i = 0; i < 7; i++) out[i] += p * r[i];
      }
    }
    memo.set(key, out);
    return out;
  };
  return rec(up, up === 1, 1, 0, n);
}

/** Public wrapper: dealer final distribution for upcard `up` against shoe `shoe`. */
export function dealerOutcomes(shoe, up, rules, { noBJ } = {}) {
  const R = withRules(rules);
  const s = Int32Array.from(shoe);
  const cond = noBJ ?? (R.peek && (up === 1 || up === 10));
  return Array.from(dealerDist(s, cardsLeft(s), up, R.h17, cond));
}

// ---------------------------------------------------------------------------
// Player

/**
 * One decision context: a fixed dealer upcard and the unseen cards.
 * The player's own cards are NOT in the shoe (they have been seen).
 * With `fixedDealer` the dealer distribution ignores cards the player draws
 * later (fast, ~0.01% error, used for whole-round and chart sweeps); without it
 * the dealer is re-solved for every possible player draw (exact).
 */
class Solver {
  constructor(shoe, up, rules, fixedDealer = false) {
    this.s = Int32Array.from(shoe);
    this.n = cardsLeft(this.s);
    this.up = up;
    this.r = rules;
    this.noBJ = rules.peek && (up === 1 || up === 10);
    this.dMemo = new Map();
    this.fixed = fixedDealer ? dealerDist(this.s, this.n, up, rules.h17, this.noBJ) : null;
  }

  dealer(key) {
    if (this.fixed) return this.fixed;
    let d = this.dMemo.get(key);
    if (!d) {
      d = dealerDist(this.s, this.n, this.up, this.r.h17, this.noBJ);
      this.dMemo.set(key, d);
    }
    return d;
  }

  canDouble(hard, ace) {
    const t = ace && hard <= 11 ? hard + 10 : hard;
    switch (this.r.double) {
      case 'any':
        return true;
      case '9-11':
        return t >= 9 && t <= 11;
      case '10-11':
        return t === 10 || t === 11;
      default:
        return false;
    }
  }

  /** [ev, pWin, pPush, pLoss] of standing; `mult` is 2 for a doubled hand. */
  stand(hard, ace, key, mult, split) {
    const t = ace && hard <= 11 ? hard + 10 : hard;
    const d = this.dealer(key);
    let win = d[BUST];
    let push = 0;
    let lose = 0;
    for (let i = 0; i < 5; i++) {
      const dt = 17 + i;
      if (dt < t) win += d[i];
      else if (dt === t) push += d[i];
      else lose += d[i];
    }
    const bj = d[BJ]; // only non-zero in no-hole-card games
    const bjLoss = this.r.obo ? (split ? 0.5 : 1) : mult;
    return [mult * (win - lose) - bjLoss * bj, win, push, lose + bj];
  }

  /** Best of stand / hit once doubling, splitting and surrender are gone. */
  play(hard, ace, cards, key, memo, split) {
    const m = memo.get(key);
    if (m) return m;
    const st = this.stand(hard, ace, key, 1, split);
    let best = st;
    const t = ace && hard <= 11 ? hard + 10 : hard;
    if (t < 21) {
      const h = this.hit(hard, ace, cards, key, memo, split);
      if (h[0] > st[0]) best = h;
    }
    memo.set(key, best);
    return best;
  }

  hit(hard, ace, cards, key, memo, split) {
    const s = this.s;
    const n = this.n;
    const out = [0, 0, 0, 0];
    if (n === 0) return this.stand(hard, ace, key, 1, split);
    for (let v = 1; v <= 10; v++) {
      const c = s[v];
      if (!c) continue;
      const p = c / n;
      if (hard + v > 21) {
        out[0] -= p;
        out[3] += p;
        continue;
      }
      s[v] = c - 1;
      this.n = n - 1;
      const r = this.play(hard + v, ace || v === 1, cards + 1, key + POW[v], memo, split);
      s[v] = c;
      this.n = n;
      out[0] += p * r[0];
      out[1] += p * r[1];
      out[2] += p * r[2];
      out[3] += p * r[3];
    }
    return out;
  }

  dbl(hard, ace, key, split) {
    const s = this.s;
    const n = this.n;
    const out = [0, 0, 0, 0];
    if (n === 0) return this.stand(hard, ace, key, 2, split);
    for (let v = 1; v <= 10; v++) {
      const c = s[v];
      if (!c) continue;
      const p = c / n;
      if (hard + v > 21) {
        out[0] -= 2 * p;
        out[3] += p;
        continue;
      }
      s[v] = c - 1;
      this.n = n - 1;
      const r = this.stand(hard + v, ace || v === 1, key + POW[v], 2, split);
      s[v] = c;
      this.n = n;
      out[0] += p * r[0];
      out[1] += p * r[1];
      out[2] += p * r[2];
      out[3] += p * r[3];
    }
    return out;
  }

  /**
   * Value of ONE hand after splitting a pair of `v` (the partner card is already
   * out of the shoe). Splitting is worth twice this: by symmetry both hands have
   * the same expectation. No resplits; split aces get one card unless allowed.
   */
  splitHand(v) {
    const s = this.s;
    const n = this.n;
    const memo = new Map();
    const aces = v === 1;
    const out = [0, 0, 0, 0];
    for (let c = 1; c <= 10; c++) {
      const k = s[c];
      if (!k) continue;
      const p = k / n;
      s[c] = k - 1;
      this.n = n - 1;
      const hard = v + c;
      const ace = aces || c === 1;
      let r;
      if (aces && !this.r.hitSplitAces) {
        r = this.stand(hard, ace, POW[c], 1, true);
      } else {
        r = this.play(hard, ace, 2, POW[c], memo, true);
        if (this.r.das && this.canDouble(hard, ace)) {
          const d = this.dbl(hard, ace, POW[c], true);
          if (d[0] > r[0]) r = d;
        }
      }
      s[c] = k;
      this.n = n;
      out[0] += p * r[0];
      out[1] += p * r[1];
      out[2] += p * r[2];
      out[3] += p * r[3];
    }
    return out;
  }

  /** Every legal action for `cards` (values) with its [ev, win, push, loss]. */
  actions(cards, { split = false, allowSurrender = true, allowSplit = true } = {}) {
    const { hard, ace, total } = handTotal(cards);
    const out = {};
    const two = cards.length === 2;
    const splitAces = split && cards[0] === 1 && !this.r.hitSplitAces;
    out.stand = this.stand(hard, ace, 0, 1, split);
    if (splitAces && cards.length >= 2) return out;
    if (total < 21) out.hit = this.hit(hard, ace, cards.length, 0, new Map(), split);
    if (two && this.canDouble(hard, ace) && (!split || this.r.das)) out.double = this.dbl(hard, ace, 0, split);
    if (two && !split && allowSplit && this.r.split && cards[0] === cards[1]) {
      const h = this.splitHand(cards[0]);
      out.split = [2 * h[0], h[1], h[2], h[3]];
    }
    if (two && !split && allowSurrender && this.r.surrender) out.surrender = [-0.5, 0, 0, 1];
    return out;
  }
}

const bestOf = (acts) => {
  let id = null;
  let ev = -Infinity;
  for (const k in acts) {
    if (acts[k][0] > ev) {
      ev = acts[k][0];
      id = k;
    }
  }
  return { id, ev };
};

/**
 * Analyse the live decision.
 * @param shoe   unseen cards (value counts) — every card on the table already removed
 * @param player the active hand, as values
 * @param up     dealer upcard value
 * @param split  the hand came from a split (no blackjack, DAS rules, no resplit)
 */
export function analyze({ shoe, player, up, rules, split = false, fixedDealer = false }) {
  const R = withRules(rules);
  const S = new Solver(shoe, up, R, fixedDealer);
  const { total, soft } = handTotal(player);
  const n = S.n;
  const dealer = Array.from(S.dealer(0));
  const insurance =
    up === 1 && n > 0 ? { p10: S.s[10] / n, ev: (3 * S.s[10]) / n - 1 } : null;
  const natural = !split && player.length === 2 && total === 21;

  if (natural) {
    // Peek games: the dealer has already checked, so a natural is paid in full.
    const q = !R.peek && (up === 1 || up === 10) && n ? S.s[up === 1 ? 10 : 1] / n : 0;
    const actions = { stand: [(1 - q) * R.bjPays, 1 - q, q, 0] };
    if (up === 1 && R.peek) actions.evenMoney = [1, 1, 0, 0];
    return { total, soft, natural, actions, best: 'stand', dealer, insurance, cardsLeft: n };
  }
  if (total > 21) {
    return { total, soft, natural, bust: true, actions: {}, best: null, dealer, insurance, cardsLeft: n };
  }
  const actions = S.actions(player, { split });
  return { total, soft, natural, actions, best: bestOf(actions).id, dealer, insurance, cardsLeft: n };
}

// ---------------------------------------------------------------------------
// Whole-round value of the shoe (the player's edge on the next hand)

function dealValue(s, a, b, u, R, exact) {
  const S = new Solver(s, u, R, !exact);
  const n = S.n;
  const dealerCanBJ = u === 1 || u === 10;
  const q = dealerCanBJ && n ? S.s[u === 1 ? 10 : 1] / n : 0;
  const natural = a + b === 11 && (a === 1 || b === 1);
  if (natural) return (1 - q) * R.bjPays;
  const best = bestOf(S.actions([a, b])).ev;
  // Peek: the hand is only played when the dealer does not have blackjack.
  if (R.peek && dealerCanBJ) return -q + (1 - q) * best;
  return best; // no-hole-card losses to a dealer blackjack are inside `best`
}

/**
 * Expected result of the next round per unit bet, playing every hand
 * optimally for the current composition (insurance ignored).
 * Positive = player edge. A fresh 8-deck shoe is about -0.5%.
 * By default the dealer is solved once per initial deal (fast); `exact`
 * re-solves the dealer after every player draw (about 100x slower).
 */
export function roundEV(shoe, rules, { exact = false } = {}) {
  const R = withRules(rules);
  const s = Int32Array.from(shoe);
  const n = cardsLeft(s);
  if (n < 12) return NaN;
  let ev = 0;
  for (let a = 1; a <= 10; a++) {
    const ca = s[a];
    if (!ca) continue;
    s[a] = ca - 1;
    for (let b = a; b <= 10; b++) {
      const cb = s[b];
      if (!cb) continue;
      const pab = ((a === b ? 1 : 2) * ca * cb) / (n * (n - 1));
      s[b] = cb - 1;
      for (let u = 1; u <= 10; u++) {
        const cu = s[u];
        if (!cu) continue;
        s[u] = cu - 1;
        ev += pab * (cu / (n - 2)) * dealValue(s, a, b, u, R, exact);
        s[u] = cu;
      }
      s[b] = cb;
    }
    s[a] = ca;
  }
  return ev;
}

// ---------------------------------------------------------------------------
// Basic-strategy chart for any rule set (total-dependent, from 2-card hands)

export const CHART_UPS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 1];

function codeFor(acts) {
  const ev = (k) => (acts[k] ? acts[k][0] : -Infinity);
  const { id } = bestOf(acts);
  const hs = ev('hit') > ev('stand') ? 'h' : 's';
  if (id === 'split') return 'P';
  if (id === 'double') return 'D' + hs;
  if (id === 'surrender') return 'R' + (ev('split') > Math.max(ev('hit'), ev('stand')) ? 'p' : hs);
  return id === 'hit' ? 'H' : 'S';
}

/**
 * Basic strategy for the given rules and (by default) a full shoe.
 * Codes: H hit, S stand, Dh double else hit, Ds double else stand, P split,
 * Rh/Rs/Rp surrender else hit/stand/split.
 * Returns { hard: {5..19: [10 codes]}, soft: {13..20: [...]}, pairs: {1..10: [...]} }
 * with columns in CHART_UPS order (2..10, A).
 */
export function strategyChart(rules, shoe) {
  const R = withRules(rules);
  const base = Int32Array.from(shoe || freshShoe(R.decks));
  const hard = {};
  const soft = {};
  const pairs = {};
  CHART_UPS.forEach((u, col) => {
    const s = Int32Array.from(base);
    s[u] -= 1;
    const sums = {}; // hard total -> {action: [weightedEv, weight]}
    for (let a = 1; a <= 10; a++) {
      for (let b = a; b <= 10; b++) {
        const w = a === b ? s[a] * (s[a] - 1) : 2 * s[a] * s[b];
        if (w <= 0) continue;
        s[a] -= 1;
        s[b] -= 1;
        const S = new Solver(s, u, R, true);
        const acts = S.actions([a, b]);
        s[a] += 1;
        s[b] += 1;
        if (a === b) {
          (pairs[a] ||= [])[col] = codeFor(acts);
        } else if (a === 1) {
          if (b !== 10) (soft[11 + b] ||= [])[col] = codeFor(acts);
        } else {
          const t = a + b;
          const acc = (sums[t] ||= {});
          for (const k in acts) {
            const e = (acc[k] ||= [0, 0]);
            e[0] += w * acts[k][0];
            e[1] += w;
          }
        }
      }
    }
    for (const t in sums) {
      const acts = {};
      for (const k in sums[t]) acts[k] = [sums[t][k][0] / sums[t][k][1]];
      (hard[t] ||= [])[col] = codeFor(acts);
    }
  });
  return { hard, soft, pairs };
}

/** Running count, true count and decks left from the unseen shoe. */
export function hiLo(shoe, decks) {
  const full = freshShoe(decks);
  let rc = 0;
  for (let v = 1; v <= 10; v++) rc += HI_LO[v] * (full[v] - shoe[v]);
  const left = cardsLeft(shoe);
  const decksLeft = left / 52;
  return { rc, tc: decksLeft > 0 ? rc / decksLeft : 0, decksLeft };
}
