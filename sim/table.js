/**
 * Monte Carlo blackjack table, written independently of the exact engine so the
 * two can check each other. One seat, real shuffled shoe, cut-card reshuffle.
 */
import { CHART_UPS, HI_LO, handTotal } from '../src/engine.js';

/** sfc32: small, fast, seedable PRNG returning floats in [0, 1). */
export function rng(seed = 1) {
  let a = 0x9e3779b9;
  let b = 0x243f6a88;
  let c = 0xb7e15162;
  let d = seed >>> 0;
  const next = () => {
    a >>>= 0;
    b >>>= 0;
    c >>>= 0;
    d >>>= 0;
    let t = (a + b) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    d = (d + 1) | 0;
    t = (t + d) | 0;
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
  for (let i = 0; i < 16; i++) next();
  return next;
}

/** A shoe dealt by partial Fisher–Yates: every draw is uniform over the unseen cards. */
export function makeShoe(decks, random) {
  const cards = new Uint8Array(52 * decks);
  let i = 0;
  for (let d = 0; d < 4 * decks; d++) for (let r = 1; r <= 13; r++) cards[i++] = Math.min(r, 10);
  const shoe = {
    cards,
    size: cards.length,
    pos: 0,
    draw() {
      const j = shoe.pos + Math.floor(random() * (shoe.size - shoe.pos));
      const c = cards[j];
      cards[j] = cards[shoe.pos];
      cards[shoe.pos++] = c;
      return c;
    },
    shuffle() {
      shoe.pos = 0;
    },
  };
  return shoe;
}

const COL = Object.fromEntries(CHART_UPS.map((u, i) => [u, i]));

const canDoubleTotal = (t, R) =>
  R.double === 'any' || (R.double === '9-11' && t >= 9 && t <= 11) || (R.double === '10-11' && (t === 10 || t === 11));

/** Chart lookup with fall-backs → 'H' | 'S' | 'D' | 'P' | 'R'. */
export function decide(cards, up, R, chart, split) {
  const col = COL[up];
  const { total, soft } = handTotal(cards);
  const two = cards.length === 2;
  let code;
  if (two && cards[0] === cards[1] && chart.pairs[cards[0]]) {
    code = chart.pairs[cards[0]][col];
    if (code === 'P' && (split || !R.split)) code = null;
  }
  if (!code) {
    if (total >= 21) code = 'S';
    else if (soft) code = total <= 12 ? 'H' : chart.soft[total]?.[col] ?? 'S';
    else code = total <= 4 ? 'H' : total >= 20 ? 'S' : chart.hard[total][col];
  }
  const first = code[0];
  const fall = code[1] === 'h' ? 'H' : code[1] === 's' ? 'S' : code[1] === 'p' ? 'P' : null;
  if (first === 'D') return two && canDoubleTotal(total, R) && (!split || R.das) ? 'D' : fall;
  if (first === 'R') {
    if (two && !split && R.surrender) return 'R';
    return fall === 'P' && (split || !R.split) ? 'H' : fall;
  }
  return first;
}

function dealerPlay(dealer, draw, R) {
  for (;;) {
    const { total, soft } = handTotal(dealer);
    if (total > 17 || (total === 17 && !(soft && R.h17))) return total;
    if (total < 17 || (total === 17 && soft && R.h17)) dealer.push(draw());
  }
}

/**
 * Play one round. `bet` may be 0 (sit out: cards are still dealt and counted).
 * `see(card)` is called for every card as it becomes visible.
 * Returns { net, wagered, insured } in units.
 */
export function playRound(shoe, R, chart, bet, insureNow, see) {
  const vis = () => {
    const c = shoe.draw();
    see(c);
    return c;
  };
  const p = [vis()];
  const up = vis();
  p.push(vis());
  let hole = R.peek ? shoe.draw() : 0; // seen at the end of the round
  let net = 0;
  let wagered = bet;
  const playerBJ = p[0] + p[1] === 11 && (p[0] === 1 || p[1] === 1);

  if (R.peek && (up === 1 || up === 10)) {
    const dealerBJ = up + hole === 11;
    if (up === 1 && bet > 0 && insureNow()) {
      wagered += bet / 2;
      net += dealerBJ ? bet : -bet / 2;
    }
    if (dealerBJ) {
      see(hole);
      return { net: net + (playerBJ ? 0 : -bet), wagered };
    }
  }
  if (playerBJ) {
    if (!R.peek && (up === 1 || up === 10)) {
      hole = vis();
      if (up + hole === 11) return { net, wagered };
    } else if (R.peek) see(hole);
    else hole = vis();
    return { net: net + bet * R.bjPays, wagered };
  }

  // Player hands: [cards, stake multiplier, split?, done/surrendered]
  const hands = [{ cards: p, mult: 1, split: false, out: false }];
  for (let h = 0; h < hands.length; h++) {
    const hand = hands[h];
    for (;;) {
      const { total } = handTotal(hand.cards);
      if (total >= 21) break;
      if (hand.split && hand.cards[0] === 1 && !R.hitSplitAces && hand.cards.length >= 2) break;
      const act = decide(hand.cards, up, R, chart, hand.split);
      if (act === 'S') break;
      if (act === 'R') {
        hand.out = true;
        net -= bet / 2;
        break;
      }
      if (act === 'P') {
        const v = hand.cards[0];
        hand.split = true;
        hand.cards = [v, vis()];
        hands.push({ cards: [v, vis()], mult: 1, split: true, out: false });
        wagered += bet;
        continue;
      }
      if (act === 'D') {
        hand.mult = 2;
        wagered += bet;
        hand.cards.push(vis());
        break;
      }
      hand.cards.push(vis());
    }
  }

  const live = hands.filter((h) => !h.out && handTotal(h.cards).total <= 21);
  const dealer = [up];
  if (R.peek) {
    see(hole);
    dealer.push(hole);
  } else dealer.push(vis());
  const dealerBJ = dealer[0] + dealer[1] === 11 && (dealer[0] === 1 || dealer[1] === 1);
  if (!R.peek && dealerBJ) {
    // No-hole-card game: the dealer blackjack takes doubles and splits too, unless OBO.
    for (const h of hands) {
      if (h.out) continue;
      const busted = handTotal(h.cards).total > 21;
      net -= bet * (busted || !R.obo ? h.mult : h.split ? 0.5 : 1);
    }
    return { net, wagered };
  }
  const dt = live.length ? dealerPlay(dealer, vis, R) : 0;
  for (const h of hands) {
    if (h.out) continue;
    const t = handTotal(h.cards).total;
    const stake = bet * h.mult;
    if (t > 21) net -= stake;
    else if (dt > 21 || t > dt) net += stake;
    else if (t < dt) net -= stake;
  }
  return { net, wagered };
}

/**
 * Play `rounds` rounds and summarise.
 * opts: decks, pen (fraction dealt before reshuffle; 0 = reshuffle every round),
 * betFor(tc) → units (0 = sit out), insureAt (true count), seed.
 */
export function simulate(R, chart, { rounds, pen = 0.5, betFor = () => 1, insureAt = Infinity, seed = 1 }) {
  const random = rng(seed);
  const shoe = makeShoe(R.decks, random);
  const cut = Math.floor(pen * shoe.size);
  let rc = 0;
  const see = (c) => {
    rc += HI_LO[c];
  };
  let sum = 0;
  let sumSq = 0;
  let wagered = 0;
  let played = 0;
  let betSum = 0;
  for (let i = 0; i < rounds; i++) {
    if (shoe.pos >= cut || shoe.size - shoe.pos < 30) {
      shoe.shuffle();
      rc = 0;
    }
    const tc = rc / ((shoe.size - shoe.pos) / 52);
    const bet = betFor(Math.floor(tc));
    const r = playRound(shoe, R, chart, bet, () => tc >= insureAt, see);
    if (bet > 0) {
      played++;
      betSum += bet;
    }
    sum += r.net;
    sumSq += r.net * r.net;
    wagered += r.wagered;
  }
  const mean = sum / rounds;
  const sd = Math.sqrt(Math.max(0, sumSq / rounds - mean * mean));
  return {
    rounds,
    played,
    evPerRound: mean,
    se: sd / Math.sqrt(rounds),
    sdPerRound: sd,
    avgBet: played ? betSum / played : 0,
    edgePerWagered: wagered ? sum / wagered : 0,
  };
}
