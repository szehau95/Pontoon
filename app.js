import {
  RANKS, valueOf, DEFAULT_RULES, freshShoe, shoeFromRanks, cardsLeft, handTotal, dealerOutcomes,
  analyze, roundEV, strategyChart, hiLo, OUTCOMES, CHART_UPS,
} from './src/engine.js';
import * as G from './src/game.js';

const $ = (id) => document.getElementById(id);
const KEY = 'pontoon.v1';
const NAMES = {
  stand: 'Stand', hit: 'Hit', double: 'Double', split: 'Split', surrender: 'Surrender',
  evenMoney: 'Even money', insurance: 'Insurance', noInsurance: 'No insurance', deal: 'Deal',
};
const PRESETS = [
  { id: 'live8', name: '8 decks · S17 · DAS (common online)', rules: { decks: 8 } },
  { id: 'd4', name: '4 decks · S17 · DAS', rules: { decks: 4 } },
  { id: 'h6', name: '6 decks · H17 · DAS · surrender', rules: { decks: 6, h17: true, surrender: true } },
  { id: 'eu6', name: '6 decks · S17 · no hole card', rules: { decks: 6, peek: false } },
  { id: 'sd', name: '1 deck · H17 · 6:5 blackjack', rules: { decks: 1, h17: true, bjPays: 1.2 } },
];
const BETS = [1, 2, 5, 10, 25, 50, 100];
const CUTS = [0.5, 0.66, 0.75, 0.8];
const SPEED = { slow: 1100, normal: 550, fast: 150 }; // auto-play pause between moves
const REVEAL = { slow: 700, normal: 420, fast: 140 }; // pause between dealer cards
const RESULT = {
  win: 'Win', lose: 'Lose', bust: 'Bust', push: 'Push', blackjack: 'Blackjack',
  surrender: 'Surrendered', 'even money': 'Even money',
};
const PLAY_KEYS = { H: 'hit', S: 'stand', D: 'double', P: 'split', R: 'surrender', I: 'insurance', N: 'noInsurance', E: 'evenMoney' };

const V = RANKS.map(valueOf);
const rk = (r) => RANKS.indexOf(r);
const vals = (cards) => cards.map((i) => V[i]);
const pct = (x, d = 1) => `${(100 * x).toFixed(d)}%`;
const signed = (x, d) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(d)}`;
const fmtEV = (x) => `${x < 0 ? '−' : '+'}${Math.abs(x).toFixed(3)}`;
const num = (x) => {
  const a = Math.round(Math.abs(x) * 100) / 100;
  return a.toLocaleString('en', { minimumFractionDigits: Number.isInteger(a) ? 0 : 2, maximumFractionDigits: 2 });
};
const money = (x) => `${x > 0.004 ? '+' : x < -0.004 ? '−' : ''}${num(x)}`;
const cardHTML = (i, cls = '', delay = 0) =>
  `<div class="card${cls}" data-r="${RANKS[i]}"${delay ? ` style="animation-delay:${delay}ms"` : ''}>${RANKS[i]}</div>`;
const backHTML = (cls = '', delay = 0) =>
  `<div class="card back${cls}" role="img" aria-label="Face-down card"${delay ? ` style="animation-delay:${delay}ms"` : ''}></div>`;
const SLOT = '<div class="card slot"></div>';
const sameRules = (a, b) => Object.keys(DEFAULT_RULES).every((k) => a[k] === b[k]);
const payText = (p) => (p === 1.5 ? '3 to 2' : p === 1.2 ? '6 to 5' : '1 to 1');

// Cards are shuffled with the browser's cryptographic generator.
const random = (() => {
  const c = globalThis.crypto;
  if (!c?.getRandomValues) return Math.random;
  const buf = new Uint32Array(256);
  let i = buf.length;
  return () => {
    if (i === buf.length) {
      c.getRandomValues(buf);
      i = 0;
    }
    return buf[i++] / 4294967296;
  };
})();

// ---------------------------------------------------------------- state
// Tracking mode keeps an append-only log for the current shoe, so Undo is just pop().
function sample() {
  const c = (to, r) => (to === 'h' ? { t: 'c', to, h: 0, r: rk(r) } : { t: 'c', to, r: rk(r) });
  return {
    rules: { ...DEFAULT_RULES, decks: 4 },
    target: 'h',
    sample: true,
    log: [
      ...['7', '9', '10', 'J', 'Q'].map((r) => c('o', r)),
      { t: 'round' },
      c('h', '2'), c('d', '5'), c('h', '8'), c('o', '9'), c('o', '9'),
    ],
  };
}
const freshCoach = () => ({ decisions: 0, matched: 0, lost: 0 });
const valid = (d) => !!d && Array.isArray(d.log) && !!d.rules && typeof d.rules.decks === 'number';
const validGame = (g) =>
  !!g && Array.isArray(g.cards) && Number.isInteger(g.pos) && !!g.rules && g.cards.length === 52 * g.rules.decks &&
  !!g.stats && Number.isFinite(g.bankroll) && (g.round === null || Array.isArray(g.round?.hands));
function normalize(d) {
  d.rules = { ...DEFAULT_RULES, ...d.rules };
  d.mode = d.mode === 'track' ? 'track' : 'play';
  if (!CUTS.includes(d.cut)) d.cut = 0.75;
  if (!BETS.includes(d.bet)) d.bet = 10;
  d.hints = d.hints !== false;
  d.cbet = !!d.cbet;
  if (!(d.speed in SPEED)) d.speed = 'normal';
  if (!d.coach || !Number.isFinite(d.coach.decisions)) d.coach = freshCoach();
  if (!validGame(d.game)) d.game = G.newGame(d.rules, { cut: d.cut, random });
  d.game.cut = d.cut;
  if (!d.target) d.target = 'h';
  if (d.fb && typeof d.fb.text !== 'string') d.fb = null;
  return d;
}
const load = () => {
  try {
    const d = JSON.parse(localStorage.getItem(KEY));
    return valid(d) ? d : null;
  } catch {
    return null;
  }
};
let S = null;
const save = () => {
  try {
    localStorage.setItem(KEY, JSON.stringify(S));
  } catch {}
};

// Runtime-only play state.
let auto = false; // auto-play is never restored on load
let autoTimer = 0;
let reveal = null; // { id, n }: the dealer's cards are being turned over one at a time
let revealTimer = 0;
let decisionView = null; // { id, a, chosen }: the last decision of the round, shown when it ends
let tNote = '';

// ---------------------------------------------------------------- tracking mode
const fresh = () => ({ dealer: [], hands: [{ cards: [], split: false, doubled: false }], active: 0, others: [] });
function derive() {
  const seen = new Array(13).fill(0);
  let round = fresh();
  for (const e of S.log) {
    if (e.t === 'c') {
      seen[e.r]++;
      if (e.to === 'd') round.dealer.push(e.r);
      else if (e.to === 'o') round.others.push(e.r);
      else (round.hands[e.h] ?? round.hands[round.active]).cards.push(e.r);
    } else if (e.t === 'split') {
      const h = round.hands[e.h];
      if (h && h.cards.length === 2) {
        round.hands.splice(e.h, 1,
          { cards: [h.cards[0]], split: true, doubled: false },
          { cards: [h.cards[1]], split: true, doubled: false });
      }
    } else if (e.t === 'double') {
      const h = round.hands[e.h];
      if (h) h.doubled = true;
    } else if (e.t === 'next') round.active = Math.min(round.active + 1, round.hands.length - 1);
    else if (e.t === 'round') round = fresh();
  }
  return { seen, round };
}
const roundEmpty = (r) => !r.dealer.length && !r.others.length && r.hands.every((h) => !h.cards.length);
const canDoubleTotal = (t, R) =>
  R.double === 'any' || (R.double === '9-11' && t >= 9 && t <= 11) || (R.double === '10-11' && (t === 10 || t === 11));
const splitAce = (h) => h.split && V[h.cards[0]] === 1 && !S.rules.hitSplitAces;
const isNat = (h) => !h.split && h.cards.length === 2 && handTotal(vals(h.cards)).total === 21;
/** A hand that may not take another card: 21 or more, a double's one card, a split ace's one card. */
const closed = (h) =>
  h.cards.length >= 2 && (handTotal(vals(h.cards)).total >= 21 || (h.doubled && h.cards.length >= 3) || splitAce(h));
const canSplit = (r) => {
  const h = r.hands[r.active];
  return S.rules.split && !h.split && !h.doubled && r.hands.length === 1 && h.cards.length === 2 && V[h.cards[0]] === V[h.cards[1]];
};
const canDoubleHere = (r) => {
  const h = r.hands[r.active];
  if (h.cards.length !== 2 || h.doubled || !r.dealer.length || closed(h)) return false;
  return canDoubleTotal(handTotal(vals(h.cards)).total, S.rules) && (!h.split || S.rules.das);
};

function addCard(r) {
  const { seen, round } = derive();
  if (seen[r] >= S.rules.decks * 4) return;
  const hand = round.hands[round.active];
  tNote = '';
  if (S.target === 'h' && closed(hand)) {
    tNote = hand.doubled
      ? 'That hand is doubled and already has its one card. Send this card to the dealer or another seat.'
      : splitAce(hand) ? 'A split ace gets one card. Send this card to the dealer or another seat.'
      : 'That hand is finished. Send this card to the dealer or another seat.';
    return commit();
  }
  const e = { t: 'c', to: S.target, r };
  if (S.target === 'h') e.h = round.active;
  S.log.push(e);
  // Follow the usual deal order for the first three cards: you, dealer, you.
  if (S.target === 'h' && !round.dealer.length && !hand.cards.length && !hand.split) S.target = 'd';
  else if (S.target === 'd' && !round.dealer.length) S.target = 'h';
  else if (S.target === 'h') {
    // A card that finishes the hand moves things on: to the next split hand, or to the dealer.
    const after = derive().round;
    if (closed(after.hands[after.active]) && after.dealer.length) {
      if (after.active < after.hands.length - 1) S.log.push({ t: 'next', auto: true });
      else S.target = 'd';
    }
  }
  commit();
}
const track = {
  undo() {
    if (!S.log.length) return;
    let e = S.log.pop();
    if (e.t === 'next' && e.auto && S.log.length) e = S.log.pop(); // the card that moved things on
    if (e.t === 'c' && e.to === 'h') S.target = 'h';
    tNote = '';
    commit();
  },
  double() {
    const { round } = derive();
    if (!canDoubleHere(round)) return;
    S.log.push({ t: 'double', h: round.active });
    S.target = 'h';
    tNote = '';
    commit();
  },
  split() {
    const { round } = derive();
    if (!canSplit(round)) return;
    S.log.push({ t: 'split', h: round.active });
    S.target = 'h';
    tNote = '';
    commit();
  },
  next() {
    const { round } = derive();
    if (round.active >= round.hands.length - 1) return;
    S.log.push({ t: 'next' });
    S.target = 'h';
    tNote = '';
    commit();
  },
  round() {
    if (roundEmpty(derive().round)) return;
    S.log.push({ t: 'round' });
    S.target = 'h';
    S.sample = false;
    tNote = '';
    commit();
  },
  shoe() {
    S.log = [];
    S.target = 'h';
    S.sample = false;
    tNote = '';
    commit();
  },
};

// ---------------------------------------------------------------- solver calls
// The engine runs in a worker; if workers are unavailable it runs here instead.
// Each kind has at most one job running and one waiting; superseded results are dropped.
const local = (kind, a) => (kind === 'analyze' ? analyze(a) : kind === 'edge' ? roundEV(a.shoe, a.rules) : strategyChart(a.rules));
const waiting = new Map();
const latest = {};
const busyKind = {};
const queued = {};
let seq = 0;
let worker = null;
try {
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }) => {
    const w = waiting.get(data.id);
    if (!w) return;
    waiting.delete(data.id);
    w.done(data.error ? local(w.kind, w.args) : data.result);
  };
  worker.onerror = () => {
    worker = null;
    for (const [id, w] of waiting) {
      waiting.delete(id);
      w.done(local(w.kind, w.args));
    }
  };
} catch {
  worker = null;
}
function send(kind, args, apply) {
  const id = ++seq;
  latest[kind] = id;
  const done = (result) => {
    busyKind[kind] = false;
    if (latest[kind] === id) apply(result);
    const q = queued[kind];
    if (q) {
      queued[kind] = null;
      send(kind, q.args, q.apply);
    }
  };
  busyKind[kind] = true;
  if (worker) {
    waiting.set(id, { kind, args, done });
    worker.postMessage({ id, kind, args });
  } else setTimeout(() => done(local(kind, args)), 0);
}
function compute(kind, args, apply) {
  if (busyKind[kind]) {
    queued[kind] = { args, apply };
    latest[kind] = -1;
  } else send(kind, args, apply);
}
function cancel(kind) {
  latest[kind] = -1;
  queued[kind] = null;
}

// The analysis of the decision on screen, cached by its inputs.
let lastResult = null; // { key, a }
let wantKey = null;
function want(args) {
  const key = JSON.stringify(args);
  if (lastResult && lastResult.key === key) return lastResult.a;
  if (wantKey !== key) {
    wantKey = key;
    compute('analyze', args, (a) => {
      lastResult = { key, a };
      wantKey = null;
      render();
    });
  }
  return null;
}
function analysisNow(args) {
  const key = JSON.stringify(args);
  if (lastResult && lastResult.key === key) return lastResult.a;
  const a = analyze(args);
  lastResult = { key, a };
  return a;
}
function noDecision() {
  cancel('analyze');
  wantKey = null;
}

// ---------------------------------------------------------------- shared panels
let lastE = '';
let lastC = '';
let vKind = '';

function verdict(label, action, ev, sub, style = '', kind = '') {
  vKind = kind;
  $('verdict').classList.remove('busy');
  $('vLabel').textContent = label;
  $('vAct').textContent = action;
  $('vAct').classList.toggle('dim', style === 'dim');
  $('vAct').classList.toggle('lose', style === 'lose');
  $('vEv').textContent = ev;
  $('vSub').textContent = sub;
}
function busy() {
  if (vKind === 'best') $('verdict').classList.add('busy');
  else verdict('Best play', '…', '', 'Working it out', 'dim', 'best');
}

const rowHTML = ({ id, name, ev, sub }, best, chosen, span) => {
  const width = (Math.abs(ev) / span) * 50;
  const bar = ev >= 0
    ? `<i class="pos" style="left:50%;width:${width}%"></i>`
    : `<i class="neg" style="left:${50 - width}%;width:${width}%"></i>`;
  const you = id === chosen ? '<span class="you">your choice</span>' : '';
  return `<div class="row${id === best ? ' best' : ''}"><span class="nm">${name}${you}</span><div class="track div">${bar}</div><span class="val">${fmtEV(ev)}</span><span class="sub">${sub}</span></div>`;
};
function showRows(rows, best, chosen, cap = '') {
  rows.sort((x, y) => y.ev - x.ev);
  const span = Math.max(1, ...rows.map((r) => Math.abs(r.ev)));
  $('opts').innerHTML = (cap ? `<p class="cap">${cap}</p>` : '') +
    (rows.length ? rows.map((r) => rowHTML(r, best, chosen, span)).join('') : '<p class="muted">No decision left on this hand.</p>');
}
const solverRows = (a) => Object.keys(a.actions).map((k) => {
  const [ev, w, p, l] = a.actions[k];
  const sub = k === 'surrender' ? 'Give up half the bet'
    : k === 'evenMoney' ? 'Paid 1 to 1 before the dealer checks'
    : `win ${pct(w)} · push ${pct(p)} · lose ${pct(l)}${k === 'split' ? ' per hand' : ''}`;
  return { id: k, name: a.natural && k === 'stand' ? 'Keep it' : NAMES[k], ev, sub };
});
function dealerRows(d) {
  const idx = [0, 1, 2, 3, 4, 5, 6].filter((i) => i < 6 || d[i] > 1e-9);
  const top = Math.max(...idx.map((i) => d[i])) || 1;
  $('dealer').innerHTML = idx.map((i) =>
    `<div class="row"><span class="nm">${OUTCOMES[i]}</span><div class="track"><i class="${i === 5 ? 'pos' : 'ink'}" style="left:0;width:${(100 * d[i]) / top}%"></i></div><span class="val">${pct(d[i])}</span></div>`,
  ).join('');
}
const dealerNote = (R, up, peeked, before) =>
  !up ? ''
    : before ? 'Before the dealer checks: the Blackjack row is the chance the hole card is a ten.'
    : peeked ? `The dealer has checked and has no blackjack, so the hole card is not ${up === 1 ? 'a ten' : 'an ace'}.`
    : !R.peek && (up === 1 || up === 10) ? 'No hole card: the Blackjack row is the chance the dealer\u2019s second card makes 21, which also beats doubles and splits unless OBO.'
    : '';

/** Count, edge, next-card odds: shared by both modes. */
function panels(v) {
  const { shoe, remaining, decks } = v;
  const n = cardsLeft(shoe);
  const { rc, tc } = hiLo(shoe, decks);
  $('rc').textContent = signed(rc, 0) || '0';
  $('tc').textContent = signed(tc, 1);
  $('left').textContent = String(n);
  $('pen').textContent = `${pct(1 - n / (52 * decks), 0)} dealt${v.cut ? ` · cut at ${pct(v.cut, 0)}` : ''}`;
  $('insNote').innerHTML = v.ins === null
    ? 'Counting only pays when the edge above turns positive; on a fresh shoe the house is ahead.'
    : `Insurance pays only if more than a third of the cards left are tens. Now: <b>${pct(v.ins)}</b>, so <b>${v.ins > 1 / 3 ? 'take it' : 'decline'}</b>.`;
  $('edgeLab').textContent = v.edgeFresh ? 'Your edge next hand (new shoe)' : 'Your edge next hand';
  const eKey = v.edgeShoe.join() + JSON.stringify(v.edgeRules);
  if (eKey !== lastE) {
    lastE = eKey;
    $('edgeFig').classList.add('busy');
    compute('edge', { shoe: v.edgeShoe, rules: v.edgeRules }, (ev) => {
      $('edgeFig').classList.remove('busy');
      $('edge').textContent = Number.isFinite(ev) ? `${signed(100 * ev, 2)}%` : '—';
      $('edgeFig').classList.toggle('up', ev > 0);
    });
  }
  const top = Math.max(...remaining) / (n || 1) || 1;
  $('next').innerHTML = RANKS.map((r, i) => {
    const p = n ? remaining[i] / n : 0;
    return `<div class="col"><em>${(100 * p).toFixed(1)}</em><i style="height:${(68 * p) / top}%"></i><span>${r}</span></div>`;
  }).join('');
  $('nextNote').innerHTML = `Ten-value (10 J Q K): <b>${n ? pct(shoe[10] / n) : '—'}</b>. ${v.nextText}${v.peeked ? `, except the hole card cannot be ${v.up === 1 ? 'a ten' : 'an ace'}` : ''}.`;
}

function renderChart(c) {
  const head = `<thead><tr><th scope="col"><span class="muted">You</span></th>${CHART_UPS.map((u) => `<th scope="col">${u === 1 ? 'A' : u}</th>`).join('')}</tr></thead>`;
  const cell = (code) => `<td class="c-${code[0]}">${code === 'Dh' ? 'D' : code === 'Rh' ? 'R' : code}</td>`;
  const row = (label, codes) => `<tr><th scope="row">${label}</th>${codes.map(cell).join('')}</tr>`;
  const group = (title) => `<tr class="gap"><th colspan="11" scope="colgroup">${title}</th></tr>`;
  const rows = [group('Hard totals')];
  // Merge consecutive hard totals that play identically.
  let from = 5;
  for (let t = 5; t <= 19; t++) {
    if (t === 19 || c.hard[t + 1].join() !== c.hard[t].join()) {
      rows.push(row(from === t ? String(t) : t === 19 ? `${from}+` : `${from}–${t}`, c.hard[t]));
      from = t + 1;
    }
  }
  rows.push(group('Soft totals'));
  for (let t = 13; t <= 20; t++) rows.push(row(`A,${t - 11}`, c.soft[t]));
  rows.push(group('Pairs'));
  for (const v of [2, 3, 4, 5, 6, 7, 8, 9, 10, 1]) {
    const r = v === 1 ? 'A' : String(v);
    rows.push(row(`${r},${r}`, c.pairs[v]));
  }
  $('chart').innerHTML = `${head}<tbody>${rows.join('')}</tbody>`;
}

// ---------------------------------------------------------------- play mode
const revealing = () => !!reveal && S.game.round?.id === reveal.id;

function nextBet() {
  const g = S.game;
  const freshShoeNext = G.needsShuffle(g) || S.rules.decks !== g.rules.decks;
  const tc = freshShoeNext ? 0 : hiLo(shoeFromRanks(G.unseen(g)), g.rules.decks).tc;
  const units = S.cbet ? Math.max(1, Math.min(8, 2 * (Math.floor(tc + 1e-9) - 1))) : 1;
  return { units, tc, bet: S.bet * units, freshShoeNext };
}

function insuranceChoice(g) {
  const r = g.round;
  const shoe = shoeFromRanks(G.unseen(g));
  const p = shoe[10] / cardsLeft(shoe);
  const nat = G.isNatural(r.hands[0]);
  const ev = nat
    ? { evenMoney: 1, noInsurance: (1 - p) * g.rules.bjPays }
    : { insurance: (3 * p - 1) / 2, noInsurance: 0 };
  const yes = nat ? 'evenMoney' : 'insurance';
  return { p, nat, ev, best: ev[yes] > ev.noInsurance ? yes : 'noInsurance', yes };
}

function playArgs(g) {
  const r = g.round;
  const h = r.hands[r.active];
  return { shoe: shoeFromRanks(G.unseen(g)), player: vals(h.cards), up: V[r.dealer[0]], rules: g.rules, split: h.split };
}

/** Score a choice against the best play before it is made. */
function judge(action, isAuto) {
  const g = S.game;
  const r = g.round;
  let best;
  let cost;
  let why; // one line on the numbers behind the best play
  if (r.phase === 'insurance') {
    const c = insuranceChoice(g);
    best = c.best;
    cost = (c.ev[best] - c.ev[action]) * r.bet;
    why = `Tens are ${pct(c.p)} of the unseen cards; ${c.nat ? 'even money' : 'insurance'} only pays above 33.3%.`;
  } else {
    const a = analysisNow(playArgs(g));
    const h = r.hands[r.active];
    const acts = a.actions;
    if (!acts[action]) return;
    best = a.best;
    cost = (acts[best][0] - acts[action][0]) * h.bet;
    why = best === action
      ? `${fmtEV(acts[action][0])} per unit bet.`
      : `${NAMES[best]} ${fmtEV(acts[best][0])} per unit bet, ${NAMES[action].toLowerCase()} ${fmtEV(acts[action][0])}.`;
    decisionView = { id: r.id, a, chosen: action };
  }
  const ok = action === best || cost < 1e-9;
  const name = (k) => (k === 'noInsurance' ? (r.phase === 'insurance' && G.isNatural(r.hands[0]) ? 'Declining even money' : 'No insurance') : NAMES[k]);
  if (isAuto) {
    S.fb = { ok: true, head: `Auto-play: ${name(action).toLowerCase()}.`, text: why };
    return;
  }
  S.coach.decisions++;
  if (ok) S.coach.matched++;
  else S.coach.lost += cost;
  S.fb = ok
    ? { ok, head: `${name(action)}: the best play.`, text: why }
    : { ok, head: `${name(action)} cost ${num(cost)} on average.`, text: `Best was ${name(best).toLowerCase()}. ${why}` };
}

function playDeal() {
  const g = S.game;
  if (revealing() || (g.round && g.round.phase !== 'done')) return;
  g.cut = S.cut;
  const { bet } = nextBet();
  G.deal(g, bet, { random, rules: S.rules });
  S.fb = null;
  decisionView = null;
  commit();
}

function playAct(action, isAuto = false) {
  const g = S.game;
  if (S.mode !== 'play' || revealing() || !G.legal(g).includes(action)) return;
  if (action === 'deal') return playDeal();
  const r = g.round;
  const before = r.hole ? 1 : r.dealer.length;
  judge(action, isAuto);
  G.act(g, action, { random });
  if (r.phase === 'done' && r.dealer.length > before) reveal = { id: r.id, n: before };
  commit();
  if (reveal) runReveal();
}

function runReveal() {
  clearTimeout(revealTimer);
  revealTimer = setTimeout(() => {
    if (!revealing()) {
      reveal = null;
      return render();
    }
    reveal.n++;
    if (reveal.n >= S.game.round.dealer.length) reveal = null;
    render();
    if (reveal) runReveal();
  }, REVEAL[S.speed]);
}

function autoStep() {
  clearTimeout(autoTimer);
  if (!auto || S.mode !== 'play') return;
  autoTimer = setTimeout(() => {
    if (!auto || S.mode !== 'play' || revealing()) return;
    const g = S.game;
    const r = g.round;
    if (!r || r.phase === 'done') return playDeal();
    if (r.phase === 'insurance') return playAct(insuranceChoice(g).best, true);
    const key = JSON.stringify(playArgs(g));
    if (lastResult && lastResult.key === key) playAct(lastResult.a.best, true);
    // otherwise the analysis is still running; it calls render(), which comes back here
  }, SPEED[S.speed]);
}

function newSession() {
  clearTimeout(revealTimer);
  reveal = null;
  decisionView = null;
  S.game = G.newGame(S.rules, { cut: S.cut, random });
  S.coach = freshCoach();
  S.fb = null;
  playDeal();
}

let shown = { id: -1, dealer: 0, hands: [] }; // face-up cards at the last paint, to animate new ones
let tableSig = '';
function playTable(g) {
  const r = g.round;
  const R = g.rules;
  const rev = revealing();
  const dealer = rev ? r.dealer.slice(0, reveal.n) : r.dealer;
  const sig = JSON.stringify([r.id, dealer, r.hole, r.hands, r.active, r.phase, rev, g.bankroll, S.rules, S.cut]);
  if (sig === tableSig) return;
  tableSig = sig;

  const isNew = shown.id !== r.id;
  const prevH = isNew ? [] : shown.hands.length < r.hands.length ? r.hands.map(() => 1) : shown.hands;
  const at = (ms) => (isNew ? ms : 0); // stagger the opening deal: you, dealer, you, hole card
  let faceUp = 0;
  let dh = dealer.map((c, i) => {
    if (i === 1 && r.hole) return backHTML(isNew ? ' new' : '', at(330));
    faceUp++;
    return cardHTML(c, faceUp > (isNew ? 0 : shown.dealer) ? ' new' : '', at(i === 0 ? 110 : 0));
  }).join('');
  if (dealer.length === 1 && !r.hole && r.phase !== 'done') dh += SLOT;
  $('dCards').innerHTML = dh;

  const dt = G.totalOf(dealer);
  const up = V[r.dealer[0]];
  $('dNote').textContent = dealer.length >= 2 && !r.hole
    ? (dealer.length === 2 && dt.total === 21 ? 'blackjack' : dt.total > 21 ? `bust ${dt.total}` : `${dt.soft ? 'soft ' : ''}${dt.total}`)
    : r.phase === 'insurance' ? 'offers insurance'
    : r.phase === 'play' && R.peek && (up === 1 || up === 10) ? 'checked: no blackjack'
    : r.phase === 'play' && !R.peek ? 'no hole card: the second card comes after you play'
    : '';

  const settled = r.phase === 'done' && !rev;
  $('hands').innerHTML = r.hands.map((h, i) => {
    const t = G.totalOf(h.cards);
    const before = prevH[i] ?? 0;
    const cards = h.cards.map((c, j) =>
      cardHTML(c, (h.doubled && j === 2 ? ' side' : '') + (j >= before ? ' new' : ''), at(j === 0 ? 1 : j === 1 ? 220 : 0)),
    ).join('');
    const txt = t.total > 21 ? `Bust ${t.total}` : G.isNatural(h) ? 'Blackjack' : `${t.soft ? 'Soft ' : ''}${t.total}`;
    const cls = h.net > 0 ? 'w' : h.net < 0 ? 'l' : 'p';
    const res = settled && h.result ? `<span class="res ${cls}">${RESULT[h.result]} ${money(h.net)}</span>` : '';
    const on = r.hands.length > 1 && r.phase === 'play' && i === r.active;
    return `<div class="hand${on ? ' on' : ''}"><div class="cards">${cards}</div><div class="tot">${txt}</div><div class="hb"><span>Bet ${num(h.bet)}${h.doubled ? ' · doubled, one card' : ''}</span>${res}</div></div>`;
  }).join('');
  $('hNote').textContent = r.hands.length > 1 && r.phase === 'play' ? `hand ${r.active + 1} of ${r.hands.length}` : '';
  shown = { id: r.id, dealer: faceUp, hands: r.hands.map((h) => h.cards.length) };

  const bank = r.phase === 'done' && rev ? g.bankroll - r.net : g.bankroll;
  const notes = [];
  if (r.shuffled) notes.push('New shoe shuffled for this hand');
  if (!sameRules(S.rules, R)) notes.push('Rule changes apply from the next deal');
  $('bank').innerHTML = `Bankroll <b>${bank < 0 ? '−' : ''}${num(bank)}</b> · Hand <b>${Number(r.id) || 1}</b>${notes.length ? ` · ${notes.join(' · ')}` : ''}`;
}

function playPad(g, best) {
  const r = g.round;
  const L = revealing() ? [] : G.legal(g);
  let btns;
  if (!r || r.phase === 'done') btns = [['deal', 'Deal', 'Enter']];
  else if (r.phase === 'insurance') {
    btns = G.isNatural(r.hands[0])
      ? [['evenMoney', 'Even money', 'E'], ['noInsurance', 'No thanks', 'N']]
      : [['insurance', 'Insurance', 'I'], ['noInsurance', 'No insurance', 'N']];
  } else {
    btns = [['hit', 'Hit', 'H'], ['stand', 'Stand', 'S'], ['double', 'Double', 'D'], ['split', 'Split', 'P']];
    if (g.rules.surrender) btns.push(['surrender', 'Surrender', 'R']);
  }
  const html = btns.map(([a, name, key]) =>
    `<button data-a="${a}" class="${a === 'deal' ? 'deal' : ''}${a === best ? ' best' : ''}"${L.includes(a) ? '' : ' disabled'}>${name}<small>${key}</small></button>`,
  ).join('');
  const box = $('acts');
  if (box.dataset.html !== html) {
    const had = box.contains(document.activeElement) ? document.activeElement.dataset.a : null;
    box.innerHTML = html;
    box.dataset.html = html;
    if (had) box.querySelector(`[data-a="${had}"]:not(:disabled)`)?.focus();
  }

  $('betV').textContent = String(S.bet);
  $('betDn').disabled = S.bet === BETS[0];
  $('betUp').disabled = S.bet === BETS[BETS.length - 1];
  const nb = nextBet();
  $('betNote').textContent = S.cbet
    ? `next bet ${num(nb.bet)}: ${nb.units}× ${nb.freshShoeNext ? '(new shoe)' : `at true count ${signed(nb.tc, 1)}`}`
    : '';
  $('hints').checked = S.hints;
  $('cbet').checked = S.cbet;
  $('auto').checked = auto;
  $('speed').value = S.speed;

  const fb = $('fb');
  fb.className = `fb ${S.fb ? (S.fb.ok ? 'ok' : 'bad') : ''}`;
  if (S.fb) {
    fb.innerHTML = '<b></b> <span></span>';
    fb.firstChild.textContent = S.fb.head;
    fb.lastChild.textContent = S.fb.text;
  } else fb.textContent = S.hints ? 'Each choice is scored against the exact best play.' : 'Best play hidden: each choice is still scored against it.';

  const st = g.stats;
  const n = (x) => Number(x) || 0; // saved numbers are only ever shown as numbers
  const c = { decisions: n(S.coach.decisions), matched: n(S.coach.matched), lost: n(S.coach.lost) };
  const pend = revealing() ? r : null; // not settled on screen yet
  $('stats').innerHTML = `Hands <b>${n(st.rounds) - (pend ? 1 : 0)}</b> · Net <b>${money(n(st.net) - (pend ? n(pend.net) : 0))}</b> · Best play <b>${c.matched}/${c.decisions}</b>${c.decisions ? ` (${pct(c.matched / c.decisions, 0)})` : ''} · Given up <b>${num(c.lost)}</b>`;
}

function describeDealer(r) {
  const t = G.totalOf(r.dealer);
  if (r.dealerBJ) return 'The dealer has blackjack.';
  if (r.dealer.length < 2) return '';
  return t.total > 21 ? `The dealer busts with ${t.total}.` : `The dealer has ${t.total}.`;
}

function playDecision(g, v) {
  const r = g.round;
  if (!r) {
    noDecision();
    verdict('Ready', 'Deal', '', 'Press Deal to start.', 'dim');
    return null;
  }
  if (revealing()) {
    noDecision();
    const t = G.totalOf(r.dealer.slice(0, reveal.n));
    verdict('Dealer\u2019s turn', `${t.soft && t.total < 21 ? 'Soft ' : ''}${t.total}`, '', g.rules.h17 ? 'Draws to 17, and hits soft 17.' : 'Draws to 17, and stands on soft 17.', 'dim');
    return null;
  }
  if (r.phase === 'done') {
    noDecision();
    const h = r.hands[0];
    const ins = r.insurance?.taken ? ` Insurance ${r.insurance.net > 0 ? 'paid' : 'lost'} ${money(r.insurance.net)}.` : '';
    const style = r.net < 0 ? 'lose' : '';
    if (r.hands.length === 1) verdict('Round over', RESULT[h.result], money(r.net), `${describeDealer(r)}${ins}`.trim(), style);
    else verdict('Round over', money(r.net), r.hands.map((x, i) => `Hand ${i + 1}: ${RESULT[x.result].toLowerCase()} ${money(x.net)}`).join(' · '), `${describeDealer(r)}${ins}`.trim(), style);
    if (decisionView && decisionView.id === r.id) {
      showRows(solverRows(decisionView.a), decisionView.a.best, decisionView.chosen, 'Your last decision this round:');
      dealerRows(decisionView.a.dealer);
      $('dealerNote').textContent = 'At the time of that decision.';
    } else {
      $('opts').innerHTML = '<p class="muted">No decision this round.</p>';
      $('dealer').innerHTML = '<p class="muted">Shown while your hand is in play.</p>';
      $('dealerNote').textContent = '';
    }
    return null;
  }
  if (r.phase === 'insurance') {
    noDecision();
    const c = insuranceChoice(g);
    const rows = c.nat
      ? [
        { id: 'evenMoney', name: 'Even money', ev: 1, sub: 'Paid 1 to 1 now, whatever the dealer has' },
        { id: 'noInsurance', name: 'Decline', ev: c.ev.noInsurance, sub: `Paid ${payText(g.rules.bjPays)}, or a push if the dealer has blackjack (${pct(c.p)})` },
      ]
      : [
        { id: 'insurance', name: 'Insurance', ev: c.ev.insurance, sub: `Half your bet on a ten underneath (${pct(c.p)}); pays 2 to 1` },
        { id: 'noInsurance', name: 'No insurance', ev: 0, sub: g.rules.peek ? 'Then the dealer checks for blackjack' : 'Settled when the dealer draws a second card' },
      ];
    if (S.hints) {
      verdict(c.nat ? 'Blackjack against an ace' : 'Dealer shows an ace', c.best === 'noInsurance' ? (c.nat ? 'Decline' : 'No insurance') : NAMES[c.best],
        c.nat ? `Even money +1.000 · declining ${fmtEV(c.ev.noInsurance)} per unit bet` : `Insurance ${fmtEV(c.ev.insurance)} per unit bet`,
        `Tens are ${pct(c.p)} of the unseen cards; ${c.nat ? 'even money' : 'insurance'} pays only above 33.3%.`);
      showRows(rows, c.best);
    } else {
      verdict(c.nat ? 'Blackjack against an ace' : 'Dealer shows an ace', c.nat ? 'Even money?' : 'Insurance?', '', 'Your call.', 'dim');
      $('opts').innerHTML = '<p class="muted">Hidden while \u201cShow best play\u201d is off.</p>';
    }
    dealerRows(dealerOutcomes(v.shoe, 1, g.rules, { noBJ: false }));
    $('dealerNote').textContent = dealerNote(g.rules, 1, false, g.rules.peek);
    return S.hints ? c.best : null;
  }
  const h = r.hands[r.active];
  const a = want(playArgs(g));
  const tag = r.hands.length > 1 ? ` · hand ${r.active + 1} of ${r.hands.length}` : '';
  if (!S.hints) {
    const L = G.legal(g).map((k) => NAMES[k].toLowerCase());
    verdict(`Your move${tag}`, `${L.slice(0, -1).join(', ')} or ${L[L.length - 1]}?`.replace(/^./, (x) => x.toUpperCase()), '', 'Best play hidden. Your choice is scored when you make it.', 'dim');
    $('opts').innerHTML = '<p class="muted">Hidden while \u201cShow best play\u201d is off.</p>';
  }
  if (!a) {
    if (S.hints) busy();
    return null;
  }
  if (S.hints) {
    const [ev, w, p, l] = a.actions[a.best];
    verdict(`Best play${tag}`, NAMES[a.best], `${fmtEV(ev)} per unit · ${money(ev * h.bet)} on ${num(h.bet)}`,
      a.best === 'surrender' ? 'Give up half the bet.' : `Win ${pct(w)} · push ${pct(p)} · lose ${pct(l)}${a.best === 'split' ? ' per hand' : ''}`, '', 'best');
    showRows(solverRows(a), a.best);
  }
  dealerRows(a.dealer);
  $('dealerNote').textContent = dealerNote(g.rules, v.up, v.peeked, false);
  return S.hints ? a.best : null;
}

function renderPlay() {
  const g = S.game;
  const r = g.round;
  const R = g.rules;
  const remaining = G.unseen(g);
  if (revealing()) for (const c of r.dealer.slice(reveal.n)) remaining[c]++; // still face down on screen
  const shoe = shoeFromRanks(remaining);
  const up = r ? V[r.dealer[0]] : 0;
  const peeked = !!r && r.phase === 'play' && r.hole && (up === 1 || up === 10);
  if (r) playTable(g);
  const nb = nextBet();
  const v = {
    remaining, shoe, decks: R.decks, up, peeked, cut: S.cut,
    ins: r && r.phase === 'insurance' ? shoe[10] / cardsLeft(shoe) : null,
    edgeShoe: nb.freshShoeNext ? freshShoe(S.rules.decks) : shoe,
    edgeRules: S.rules,
    edgeFresh: nb.freshShoeNext,
    nextText: r && r.hole ? 'The next card comes from this mix (the face-down card counts as unseen)' : 'The next card comes from this mix',
  };
  panels(v);
  const best = playDecision(g, v);
  playPad(g, best);
}

// ---------------------------------------------------------------- tracking mode render
function prompt(text) {
  noDecision();
  verdict('Next', text, '', '', 'dim');
  $('opts').innerHTML = '<p class="muted">Add your two cards and the dealer\u2019s upcard.</p>';
  $('dealer').innerHTML = '<p class="muted">Shown once the dealer\u2019s upcard is in.</p>';
  $('dealerNote').textContent = '';
}

function renderTrack() {
  const R = S.rules;
  const { seen, round } = derive();
  const remaining = seen.map((k) => R.decks * 4 - k);
  const shoe = shoeFromRanks(remaining);
  const n = cardsLeft(shoe);
  const hand = round.hands[round.active];
  const up = round.dealer.length ? V[round.dealer[0]] : 0;
  const peeked = R.peek && (up === 1 || up === 10) && round.dealer.length === 1;
  tableSig = '';
  shown = { id: -1, dealer: 0, hands: [] };

  $('sample').hidden = !S.sample;
  for (const b of document.querySelectorAll('.targets button')) b.setAttribute('aria-checked', String(b.dataset.t === S.target));
  $('tNote').textContent = tNote;

  // table
  $('dCards').innerHTML = round.dealer.length
    ? round.dealer.map((c) => cardHTML(c)).join('') + (round.dealer.length === 1 ? backHTML() : '')
    : SLOT;
  const dt = handTotal(vals(round.dealer));
  $('dNote').textContent = round.dealer.length > 1
    ? (dt.total > 21 ? `bust ${dt.total}` : `${dt.soft ? 'soft ' : ''}${dt.total}`)
    : peeked ? 'checked: no blackjack' : '';
  $('hands').innerHTML = round.hands.map((h, i) => {
    const v = vals(h.cards);
    const t = handTotal(v);
    const txt = !v.length ? '' : t.total > 21 ? `Bust ${t.total}`
      : v.length === 2 && t.total === 21 && !h.split ? 'Blackjack' : `${t.soft ? 'Soft ' : ''}${t.total}`;
    const cards = h.cards.map((c, j) => cardHTML(c, h.doubled && j === 2 ? ' side' : '')).join('') +
      (h.cards.length < 2 ? SLOT.repeat(2 - h.cards.length) : h.doubled && h.cards.length === 2 ? SLOT : '');
    const tag = h.doubled ? '<div class="hb"><span>Doubled: one card only</span></div>' : '';
    return `<div class="hand${round.hands.length > 1 && i === round.active ? ' on' : ''}"><div class="cards">${cards}</div><div class="tot">${txt}</div>${tag}</div>`;
  }).join('');
  $('hNote').textContent = round.hands.length > 1 ? `hand ${round.active + 1} of ${round.hands.length}` : '';
  $('others').textContent = round.others.length ? round.others.map((i) => RANKS[i]).join(' ') : 'none';

  // keypad + controls
  for (const b of $('keys').children) {
    const i = +b.dataset.r;
    b.disabled = remaining[i] <= 0;
    b.lastChild.innerHTML = `${remaining[i]}<span class="lft"> left</span>`;
    b.setAttribute('aria-label', `${RANKS[i]}, ${remaining[i]} left`);
  }
  $('bUndo').disabled = !S.log.length;
  $('bDouble').disabled = !canDoubleHere(round);
  $('bSplit').disabled = !canSplit(round);
  $('bNext').disabled = round.active >= round.hands.length - 1;
  $('bRound').disabled = roundEmpty(round);

  panels({
    remaining, shoe, decks: R.decks, up, peeked, cut: 0,
    ins: up === 1 && round.dealer.length === 1 && n ? shoe[10] / n : null,
    edgeShoe: shoe, edgeRules: R, edgeFresh: false,
    nextText: 'Your next card and the dealer\u2019s hole card both come from this mix',
  });

  // decision
  const pv = vals(hand.cards);
  if (!pv.length) return prompt('Tap your first card');
  if (!up) return prompt('Now the dealer\u2019s upcard');
  if (pv.length < 2) return prompt(hand.split ? 'Second card for this hand' : 'Your second card');
  if (closed(hand) && !isNat(hand)) {
    noDecision();
    const t = handTotal(pv);
    const more = round.active < round.hands.length - 1;
    verdict(hand.doubled ? 'Doubled' : splitAce(hand) ? 'Split ace' : 'Hand complete',
      t.total > 21 ? `Bust ${t.total}` : `${t.soft && t.total < 21 ? 'Soft ' : ''}${t.total}`, '',
      `${hand.doubled ? 'A double gets exactly one card. ' : splitAce(hand) ? 'Split aces get one card each. ' : ''}${more ? 'Next: your other hand.' : 'Now the dealer\u2019s cards.'}`, 'dim');
    $('opts').innerHTML = '<p class="muted">No decision left on this hand.</p>';
    dealerRows(dealerOutcomes(shoe, up, R));
    $('dealerNote').textContent = dealerNote(R, up, peeked, false);
    return;
  }
  const a = want({ shoe, player: pv, up, rules: R, split: hand.split });
  if (!a) return busy();
  const acts = a.actions;
  if (a.natural) {
    const [ev] = acts.stand;
    verdict('Blackjack', 'Blackjack', `${fmtEV(ev)} per unit bet`,
      acts.evenMoney ? 'Even money pays +1 now; declining is worth more on average.' : `Paid ${payText(R.bjPays)}.`, '', 'best');
  } else if (hand.doubled) {
    verdict('Doubled', 'One card to come', acts.double ? `Double ${fmtEV(acts.double[0])} per unit bet` : '',
      'The hand takes exactly one more card, then stands.', 'dim', 'best');
  } else {
    const [ev, w, p, l] = acts[a.best];
    verdict('Best play', NAMES[a.best], `${fmtEV(ev)} per unit bet`,
      a.best === 'surrender' ? 'Give up half the bet.' : `Win ${pct(w)} · push ${pct(p)} · lose ${pct(l)}${a.best === 'split' ? ' per hand' : ''}`, '', 'best');
  }
  showRows(solverRows(a), a.best, hand.doubled ? 'double' : null);
  dealerRows(a.dealer);
  $('dealerNote').textContent = dealerNote(R, up, peeked, false);
}

// ---------------------------------------------------------------- render
function render() {
  document.body.dataset.mode = S.mode;
  for (const b of document.querySelectorAll('.modes button')) b.setAttribute('aria-checked', String(b.dataset.m === S.mode));
  if (S.mode === 'play') renderPlay();
  else renderTrack();
  const cKey = JSON.stringify(S.rules);
  if (cKey !== lastC) {
    lastC = cKey;
    compute('chart', { rules: S.rules }, renderChart);
  }
  autoStep();
}

// ---------------------------------------------------------------- rules form
function syncRules() {
  const R = S.rules;
  $('decks').value = String(R.decks);
  $('h17').value = R.h17 ? '1' : '0';
  $('bj').value = String(R.bjPays);
  $('dbl').value = R.double;
  $('peek').value = R.peek ? '1' : '0';
  $('das').checked = R.das;
  $('spl').checked = R.split;
  $('sur').checked = R.surrender;
  $('obo').checked = R.obo;
  $('oboWrap').hidden = R.peek;
  $('cut').value = String(S.cut);
  const p = PRESETS.find((x) => sameRules({ ...DEFAULT_RULES, ...x.rules }, R));
  $('preset').value = p ? p.id : 'custom';
}
function setRules(R) {
  const { seen } = derive();
  S.rules = R;
  if (!seen.every((k) => k <= R.decks * 4)) {
    S.log = [];
    S.sample = false;
  }
  commit();
}
const readRules = () => ({
  ...S.rules,
  decks: Number($('decks').value),
  h17: $('h17').value === '1',
  bjPays: Number($('bj').value),
  double: $('dbl').value,
  peek: $('peek').value === '1',
  das: $('das').checked,
  split: $('spl').checked,
  surrender: $('sur').checked,
  obo: $('obo').checked,
});

function commit() {
  save();
  syncRules();
  render();
}

function setMode(m) {
  if (m === S.mode) return;
  S.mode = m;
  auto = false;
  tNote = '';
  if (m === 'play' && !S.game.round) return playDeal();
  commit();
}

function bind() {
  for (const b of document.querySelectorAll('.modes button')) b.addEventListener('click', () => setMode(b.dataset.m));

  // play mode
  $('acts').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-a]');
    if (b && !b.disabled) playAct(b.dataset.a);
  });
  const stepBet = (d) => {
    const i = Math.max(0, Math.min(BETS.length - 1, BETS.indexOf(S.bet) + d));
    S.bet = BETS[i];
    commit();
  };
  $('betDn').addEventListener('click', () => stepBet(-1));
  $('betUp').addEventListener('click', () => stepBet(1));
  $('hints').addEventListener('change', () => {
    S.hints = $('hints').checked;
    commit();
  });
  $('cbet').addEventListener('change', () => {
    S.cbet = $('cbet').checked;
    commit();
  });
  $('auto').addEventListener('change', () => {
    auto = $('auto').checked;
    render();
  });
  $('speed').addEventListener('change', () => {
    S.speed = $('speed').value;
    commit();
  });
  $('bReset').addEventListener('click', newSession);

  // tracking mode
  $('keys').innerHTML = RANKS.map((r, i) => `<button class="key" data-r="${i}"><span>${r}</span><small></small></button>`).join('');
  $('keys').addEventListener('click', (e) => {
    const b = e.target.closest('.key');
    if (b && !b.disabled) addCard(+b.dataset.r);
  });
  for (const b of document.querySelectorAll('.targets button')) {
    b.addEventListener('click', () => {
      S.target = b.dataset.t;
      tNote = '';
      commit();
    });
  }
  $('bUndo').addEventListener('click', track.undo);
  $('bDouble').addEventListener('click', track.double);
  $('bSplit').addEventListener('click', track.split);
  $('bNext').addEventListener('click', track.next);
  $('bRound').addEventListener('click', track.round);
  $('bShoe').addEventListener('click', track.shoe);

  // rules
  $('preset').innerHTML = PRESETS.map((p) => `<option value="${p.id}">${p.name}</option>`).join('') + '<option value="custom" disabled>Custom</option>';
  $('preset').addEventListener('change', () => {
    const p = PRESETS.find((x) => x.id === $('preset').value);
    if (p) setRules({ ...DEFAULT_RULES, ...p.rules });
  });
  for (const id of ['decks', 'h17', 'bj', 'dbl', 'peek', 'das', 'spl', 'sur', 'obo']) {
    $(id).addEventListener('change', () => setRules(readRules()));
  }
  $('cut').addEventListener('change', () => {
    S.cut = Number($('cut').value);
    S.game.cut = S.cut;
    commit();
  });

  const keymap = { A: 0, 1: 0, 2: 1, 3: 2, 4: 3, 5: 4, 6: 5, 7: 6, 8: 7, 9: 8, 0: 9, T: 9, J: 10, Q: 11, K: 12 };
  addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || e.target.closest?.('select,input,textarea')) return;
    const k = e.key.length === 1 ? e.key.toUpperCase() : e.key;
    if (S.mode === 'play') {
      if (k in PLAY_KEYS) playAct(PLAY_KEYS[k]);
      else if (k === 'Enter' || k === ' ') {
        // A focused control handles its own key; between deals, Space still scrolls the page.
        if (e.target.closest?.('button,a') || !G.legal(S.game).includes('deal')) return;
        playAct('deal');
      } else return;
    } else if (k in keymap) addCard(keymap[k]);
    else if (k === 'H' || k === 'D' || k === 'O') {
      S.target = k.toLowerCase();
      tNote = '';
      commit();
    } else if (k === 'X') track.double();
    else if (k === 'Backspace') track.undo();
    else if (k === 'N') track.round();
    else return;
    e.preventDefault();
  });
}

// ---------------------------------------------------------------- boot
const hot = window.claude?.hot;
function start(data) {
  S = normalize(valid(data) ? data : load() || { ...sample(), mode: 'play' });
  bind();
  const boot = () => (S.mode === 'play' && !S.game.round ? playDeal() : commit());
  try {
    boot();
  } catch (err) {
    // A saved table that no longer makes sense: start a fresh shoe rather than a blank page.
    console.warn('Starting a fresh table:', err);
    S.game = G.newGame(S.rules, { cut: S.cut, random });
    boot();
  }
}
hot?.snapshot?.(() => S);
if (hot?.ready) hot.ready(start);
else start(hot?.data ?? {});
