/**
 * A playable table: a real shuffled shoe dealt one decision at a time, under
 * every rule in the rules object (see DEFAULT_RULES in engine.js).
 *
 * - Doubling doubles the stake, deals exactly ONE card and ends the hand.
 * - Pairs split once; split aces take one card each unless hitSplitAces.
 * - Late surrender on the first two cards of an unsplit hand.
 * - Hole-card games peek under an A or 10; no-hole-card games deal the
 *   dealer's second card after the players and a dealer blackjack then takes
 *   doubles and splits too (or only the original bet with OBO).
 * - Insurance / even money are offered when the dealer shows an ace.
 * - The shoe is reshuffled at the cut card (fraction `cut` of the shoe dealt).
 *
 * State is plain JSON (no functions), so it can be saved and restored.
 * Cards are rank indices into RANKS (0 = A ... 12 = K).
 */
import { RANKS, valueOf, handTotal, withRules } from './engine.js';

const V = RANKS.map(valueOf);
export const totalOf = (cards) => handTotal(cards.map((i) => V[i]));
export const isNatural = (h) => !h.split && h.cards.length === 2 && totalOf(h.cards).total === 21;

function fullShoe(decks) {
  const a = new Array(52 * decks);
  for (let i = 0; i < a.length; i++) a[i] = i % 13;
  return a;
}
/** Fisher–Yates: every order of the cards is equally likely. */
function mix(a, random) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const t = a[i];
    a[i] = a[j];
    a[j] = t;
  }
  return a;
}
const newHand = (cards, bet, split) => ({
  cards, bet, split, doubled: false, surrendered: false, done: false, result: '', net: 0,
});

export function newGame(rules, { cut = 0.75, bankroll = 1000, random = Math.random, order } = {}) {
  const g = {
    rules: withRules(rules), cut, bankroll, cards: [], pos: 0, shuffles: 0, round: null,
    stats: { rounds: 0, net: 0, wagered: 0 },
  };
  shuffle(g, random, order);
  return g;
}

/** New shoe. `order` (rank names or indices) is put on top: a hook for tests. */
export function shuffle(g, random = Math.random, order) {
  const cards = fullShoe(g.rules.decks);
  const top = (order || []).map((r) => (typeof r === 'number' ? r : RANKS.indexOf(String(r))));
  for (const c of top) {
    const i = cards.indexOf(c);
    if (i < 0) throw new Error(`no ${RANKS[c]} left for the stacked shoe`);
    cards.splice(i, 1);
  }
  g.cards = [...top, ...mix(cards, random)];
  g.pos = 0;
  g.shuffles++;
}

export const needsShuffle = (g) => g.pos >= Math.floor(g.cut * g.cards.length) || g.cards.length - g.pos < 15;

function draw(g, random) {
  if (g.pos >= g.cards.length) {
    // Shoe ran dry mid-round: reshuffle everything not on the table.
    const rest = fullShoe(g.rules.decks);
    const r = g.round;
    for (const c of r ? [...r.dealer, ...r.hands.flatMap((h) => h.cards)] : []) rest.splice(rest.indexOf(c), 1);
    g.cards = mix(rest, random);
    g.pos = 0;
    g.shuffles++;
  }
  return g.cards[g.pos++];
}

/** Cards the player has not seen (13 rank counts): the undealt shoe plus a face-down hole card. */
export function unseen(g) {
  const c = new Array(13).fill(0);
  for (let i = g.pos; i < g.cards.length; i++) c[g.cards[i]]++;
  if (g.round && g.round.hole) c[g.round.dealer[1]]++;
  return c;
}

/** Start a round. New rules (if given) take effect here; a deck change reshuffles. */
export function deal(g, bet, { random = Math.random, rules } = {}) {
  if (g.round && g.round.phase !== 'done') throw new Error('finish the round first');
  if (!(bet > 0)) throw new Error('bet must be positive');
  let shuffled = false;
  if (rules) {
    const R = withRules(rules);
    shuffled = R.decks !== g.rules.decks;
    g.rules = R;
    if (shuffled) shuffle(g, random);
  }
  if (needsShuffle(g)) {
    shuffle(g, random);
    shuffled = true;
  }
  const h = newHand([], bet, false);
  const r = (g.round = {
    id: g.stats.rounds + 1, bet, dealer: [], hole: false, hands: [h], active: 0, phase: 'play',
    insurance: null, dealerBJ: false, net: 0, shuffled,
  });
  h.cards.push(draw(g, random));
  r.dealer.push(draw(g, random));
  h.cards.push(draw(g, random));
  if (g.rules.peek) {
    r.dealer.push(draw(g, random));
    r.hole = true; // face down
  }
  if (V[r.dealer[0]] === 1) r.phase = 'insurance';
  else afterInsurance(g, random);
  return g;
}

function canDoubleTotal(t, R) {
  if (R.double === 'any') return true;
  if (R.double === '9-11') return t >= 9 && t <= 11;
  if (R.double === '10-11') return t === 10 || t === 11;
  return false;
}

/** Legal moves right now. */
export function legal(g) {
  const r = g.round;
  if (!r || r.phase === 'done') return ['deal'];
  if (r.phase === 'insurance') return isNatural(r.hands[0]) ? ['evenMoney', 'noInsurance'] : ['insurance', 'noInsurance'];
  const R = g.rules;
  const h = r.hands[r.active];
  const two = h.cards.length === 2;
  const first = two && !h.split && r.hands.length === 1;
  const out = ['hit', 'stand'];
  if (two && canDoubleTotal(totalOf(h.cards).total, R) && (!h.split || R.das)) out.push('double');
  if (first && R.split && V[h.cards[0]] === V[h.cards[1]]) out.push('split');
  if (first && R.surrender) out.push('surrender');
  return out;
}

export function act(g, action, { random = Math.random } = {}) {
  if (!legal(g).includes(action)) throw new Error(`${action} is not allowed now`);
  if (action === 'deal') throw new Error('use deal() to start a round');
  const r = g.round;
  if (r.phase === 'insurance') {
    if (action === 'evenMoney') {
      const h = r.hands[0];
      h.done = true;
      h.result = 'even money';
      h.net = h.bet;
      return finish(g);
    }
    const taken = action === 'insurance';
    r.insurance = { taken, stake: r.bet / 2, net: taken ? null : 0 };
    afterInsurance(g, random);
    return g;
  }
  const h = r.hands[r.active];
  if (action === 'hit') {
    h.cards.push(draw(g, random));
    if (totalOf(h.cards).total >= 21) h.done = true;
  } else if (action === 'stand') {
    h.done = true;
  } else if (action === 'double') {
    h.bet *= 2;
    h.doubled = true;
    h.cards.push(draw(g, random)); // one card, and only one
    h.done = true;
  } else if (action === 'surrender') {
    h.surrendered = true;
    h.done = true;
  } else if (action === 'split') {
    const [a, b] = h.cards;
    r.hands = [newHand([a], h.bet, true), newHand([b], h.bet, true)];
    r.active = 0;
    dealSplitCard(g, 0, random);
  }
  advance(g, random);
  return g;
}

function dealSplitCard(g, i, random) {
  const h = g.round.hands[i];
  h.cards.push(draw(g, random));
  const aces = V[h.cards[0]] === 1;
  if ((aces && !g.rules.hitSplitAces) || totalOf(h.cards).total === 21) h.done = true;
}

function advance(g, random) {
  const r = g.round;
  while (r.hands[r.active].done) {
    if (r.active === r.hands.length - 1) return dealerTurn(g, random);
    r.active++;
    if (r.hands[r.active].cards.length === 1) dealSplitCard(g, r.active, random);
  }
  return g;
}

function settleInsurance(r, dealerBJ) {
  if (r.insurance && r.insurance.taken && r.insurance.net === null) {
    r.insurance.net = dealerBJ ? 2 * r.insurance.stake : -r.insurance.stake;
  }
}

function afterInsurance(g, random) {
  const r = g.round;
  const R = g.rules;
  const up = V[r.dealer[0]];
  const h = r.hands[0];
  const natural = isNatural(h);
  if (R.peek && (up === 1 || up === 10)) {
    const dealerBJ = up + V[r.dealer[1]] === 11;
    settleInsurance(r, dealerBJ);
    if (dealerBJ) {
      r.dealerBJ = true;
      h.done = true;
      h.result = natural ? 'push' : 'lose';
      h.net = natural ? 0 : -h.bet;
      return finish(g);
    }
  }
  if (natural) {
    h.done = true;
    if (!R.peek && (up === 1 || up === 10)) {
      r.dealer.push(draw(g, random)); // no hole card yet: the dealer takes it now
      const dealerBJ = up + V[r.dealer[1]] === 11;
      settleInsurance(r, dealerBJ);
      if (dealerBJ) {
        r.dealerBJ = true;
        h.result = 'push';
        h.net = 0;
        return finish(g);
      }
    }
    h.result = 'blackjack';
    h.net = h.bet * R.bjPays;
    return finish(g);
  }
  r.phase = 'play';
  return g;
}

const dealerHits = (cards, R) => {
  const { total, soft } = totalOf(cards);
  return total < 17 || (total === 17 && soft && R.h17);
};

function dealerTurn(g, random) {
  const r = g.round;
  const R = g.rules;
  if (R.peek) r.hole = false; // turn the hole card over
  else r.dealer.push(draw(g, random)); // no-hole-card game: second card now
  const dealerBJ = r.dealer.length === 2 && totalOf(r.dealer).total === 21;
  settleInsurance(r, dealerBJ);
  if (dealerBJ) {
    // Only reachable without a hole card: the blackjack takes doubles and splits too, unless OBO.
    r.dealerBJ = true;
    for (const h of r.hands) {
      if (h.surrendered) Object.assign(h, { result: 'surrender', net: -h.bet / 2 });
      else if (totalOf(h.cards).total > 21) Object.assign(h, { result: 'bust', net: -h.bet });
      else Object.assign(h, { result: 'lose', net: R.obo ? -(h.split ? r.bet / 2 : r.bet) : -h.bet });
    }
    return finish(g);
  }
  const live = r.hands.some((h) => !h.surrendered && totalOf(h.cards).total <= 21);
  if (live) while (dealerHits(r.dealer, R)) r.dealer.push(draw(g, random));
  const d = totalOf(r.dealer).total;
  for (const h of r.hands) {
    const t = totalOf(h.cards).total;
    if (h.surrendered) Object.assign(h, { result: 'surrender', net: -h.bet / 2 });
    else if (t > 21) Object.assign(h, { result: 'bust', net: -h.bet });
    else if (d > 21 || t > d) Object.assign(h, { result: 'win', net: h.bet });
    else if (t < d) Object.assign(h, { result: 'lose', net: -h.bet });
    else Object.assign(h, { result: 'push', net: 0 });
  }
  return finish(g);
}

function finish(g) {
  const r = g.round;
  r.phase = 'done';
  r.hole = false;
  for (const h of r.hands) h.done = true;
  const ins = r.insurance && r.insurance.taken ? r.insurance.net ?? 0 : 0;
  r.net = r.hands.reduce((s, h) => s + h.net, 0) + ins;
  g.bankroll += r.net;
  g.stats.rounds++;
  g.stats.net += r.net;
  g.stats.wagered += r.hands.reduce((s, h) => s + h.bet, 0) + (r.insurance && r.insurance.taken ? r.insurance.stake : 0);
  return g;
}
