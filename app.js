import {
  RANKS, valueOf, DEFAULT_RULES, shoeFromRanks, cardsLeft, handTotal,
  analyze, roundEV, strategyChart, hiLo, OUTCOMES, CHART_UPS,
} from './src/engine.js';

const $ = (id) => document.getElementById(id);
const KEY = 'pontoon.v1';
const NAMES = { stand: 'Stand', hit: 'Hit', double: 'Double', split: 'Split', surrender: 'Surrender', evenMoney: 'Even money' };
const PRESETS = [
  { id: 'live8', name: '8 decks · S17 · DAS (common online)', rules: { decks: 8 } },
  { id: 'd4', name: '4 decks · S17 · DAS', rules: { decks: 4 } },
  { id: 'h6', name: '6 decks · H17 · DAS · surrender', rules: { decks: 6, h17: true, surrender: true } },
  { id: 'eu6', name: '6 decks · S17 · no hole card', rules: { decks: 6, peek: false } },
  { id: 'sd', name: '1 deck · H17 · 6:5 blackjack', rules: { decks: 1, h17: true, bjPays: 1.2 } },
];

const rk = (r) => RANKS.indexOf(r);
const vals = (cards) => cards.map((i) => valueOf(RANKS[i]));
const pct = (x, d = 1) => `${(100 * x).toFixed(d)}%`;
const signed = (x, d) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(d)}`;
const fmtEV = (x) => `${x < 0 ? '−' : '+'}${Math.abs(x).toFixed(3)}`;
const cardHTML = (i) => `<div class="card" data-r="${RANKS[i]}">${RANKS[i]}</div>`;
const SLOT = '<div class="card slot"></div>';

// ---------------------------------------------------------------- state
// Everything is an append-only log for the current shoe, so Undo is just pop().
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
const valid = (d) => !!d && Array.isArray(d.log) && !!d.rules && typeof d.rules.decks === 'number';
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

const fresh = () => ({ dealer: [], hands: [{ cards: [], split: false }], active: 0, others: [] });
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
        round.hands.splice(e.h, 1, { cards: [h.cards[0]], split: true }, { cards: [h.cards[1]], split: true });
      }
    } else if (e.t === 'next') round.active = Math.min(round.active + 1, round.hands.length - 1);
    else if (e.t === 'round') round = fresh();
  }
  return { seen, round };
}
const roundEmpty = (r) => !r.dealer.length && !r.others.length && r.hands.every((h) => !h.cards.length);
const canSplit = (r) => {
  const h = r.hands[r.active];
  return S.rules.split && !h.split && r.hands.length === 1 && h.cards.length === 2 &&
    valueOf(RANKS[h.cards[0]]) === valueOf(RANKS[h.cards[1]]);
};

function addCard(r) {
  const { seen, round } = derive();
  if (seen[r] >= S.rules.decks * 4) return;
  const hand = round.hands[round.active];
  const e = { t: 'c', to: S.target, r };
  if (S.target === 'h') e.h = round.active;
  S.log.push(e);
  // Follow the usual deal order for the first three cards: you, dealer, you.
  if (S.target === 'h' && !round.dealer.length && !hand.cards.length && !hand.split) S.target = 'd';
  else if (S.target === 'd' && !round.dealer.length) S.target = 'h';
  commit();
}
const act = {
  undo() {
    if (!S.log.length) return;
    S.log.pop();
    commit();
  },
  split() {
    const { round } = derive();
    if (!canSplit(round)) return;
    S.log.push({ t: 'split', h: round.active });
    S.target = 'h';
    commit();
  },
  next() {
    const { round } = derive();
    if (round.active >= round.hands.length - 1) return;
    S.log.push({ t: 'next' });
    S.target = 'h';
    commit();
  },
  round() {
    if (roundEmpty(derive().round)) return;
    S.log.push({ t: 'round' });
    S.target = 'h';
    S.sample = false;
    commit();
  },
  shoe() {
    S.log = [];
    S.target = 'h';
    S.sample = false;
    commit();
  },
};

// ---------------------------------------------------------------- solver calls
// The engine runs in a worker; if workers are unavailable it runs here instead.
const local = (kind, a) => (kind === 'analyze' ? analyze(a) : kind === 'edge' ? roundEV(a.shoe, a.rules) : strategyChart(a.rules));
const waiting = new Map();
const latest = {};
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
function compute(kind, args, apply) {
  const id = ++seq;
  latest[kind] = id;
  const done = (result) => {
    if (latest[kind] === id) apply(result);
  };
  if (worker) {
    waiting.set(id, { kind, args, done });
    worker.postMessage({ id, kind, args });
  } else setTimeout(() => done(local(kind, args)), 0);
}

// ---------------------------------------------------------------- render
let lastA = '';
let lastE = '';
let lastC = '';

function verdict(label, action, ev, sub, dim) {
  $('vLabel').textContent = label;
  $('vAct').textContent = action;
  $('vAct').classList.toggle('dim', !!dim);
  $('vEv').textContent = ev;
  $('vSub').textContent = sub;
}

function showAnalysis(a) {
  $('verdict').classList.remove('busy');
  const acts = a.actions;
  if (a.bust) {
    verdict('This hand', 'Bust', '', 'Move to the next hand or start a new round.', true);
  } else if (a.natural) {
    const [ev] = acts.stand;
    verdict('Blackjack', 'Blackjack', `${fmtEV(ev)} per unit bet`,
      acts.evenMoney ? 'Even money pays +1 now; declining is worth more on average.' : `Paid ${S.rules.bjPays === 1.5 ? '3 to 2' : S.rules.bjPays === 1.2 ? '6 to 5' : '1 to 1'}.`);
  } else {
    const [ev, w, p, l] = acts[a.best];
    const sub = a.best === 'surrender' ? 'Give up half the bet.' : `Win ${pct(w)} · push ${pct(p)} · lose ${pct(l)}${a.best === 'split' ? ' per hand' : ''}`;
    verdict('Best play', NAMES[a.best], `${fmtEV(ev)} per unit bet`, sub);
  }

  const ids = Object.keys(acts).sort((x, y) => acts[y][0] - acts[x][0]);
  const span = Math.max(1, ...ids.map((k) => Math.abs(acts[k][0])));
  $('opts').innerHTML = ids.length ? ids.map((k) => {
    const [ev, w, p, l] = acts[k];
    const width = (Math.abs(ev) / span) * 50;
    const bar = ev >= 0
      ? `<i class="pos" style="left:50%;width:${width}%"></i>`
      : `<i class="neg" style="left:${50 - width}%;width:${width}%"></i>`;
    const sub = k === 'surrender' ? 'Give up half the bet'
      : k === 'evenMoney' ? 'Paid 1 to 1 before the dealer checks'
      : `win ${pct(w)} · push ${pct(p)} · lose ${pct(l)}${k === 'split' ? ' per hand' : ''}`;
    const name = a.natural && k === 'stand' ? 'Keep it' : NAMES[k];
    return `<div class="row${k === a.best ? ' best' : ''}"><span class="nm">${name}</span><div class="track div">${bar}</div><span class="val">${fmtEV(ev)}</span><span class="sub">${sub}</span></div>`;
  }).join('') : '<p class="muted">No decision left on this hand.</p>';

  const d = a.dealer;
  const idx = [0, 1, 2, 3, 4, 5, 6].filter((i) => i < 6 || d[i] > 1e-9);
  const top = Math.max(...idx.map((i) => d[i])) || 1;
  $('dealer').innerHTML = idx.map((i) =>
    `<div class="row"><span class="nm">${OUTCOMES[i]}</span><div class="track"><i class="${i === 5 ? 'pos' : 'ink'}" style="left:0;width:${(100 * d[i]) / top}%"></i></div><span class="val">${pct(d[i])}</span></div>`,
  ).join('');
}

function prompt(text) {
  lastA = '';
  $('verdict').classList.remove('busy');
  verdict('Next', text, '', '', true);
  $('opts').innerHTML = '<p class="muted">Add your two cards and the dealer\u2019s upcard.</p>';
  $('dealer').innerHTML = '<p class="muted">Shown once the dealer\u2019s upcard is in.</p>';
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

function render() {
  const R = S.rules;
  const { seen, round } = derive();
  const remaining = seen.map((k) => R.decks * 4 - k);
  const shoe = shoeFromRanks(remaining);
  const n = cardsLeft(shoe);
  const hand = round.hands[round.active];
  const up = round.dealer.length ? valueOf(RANKS[round.dealer[0]]) : 0;
  const peeked = R.peek && (up === 1 || up === 10) && round.dealer.length === 1;

  $('sample').hidden = !S.sample;
  for (const b of document.querySelectorAll('.targets button')) b.setAttribute('aria-checked', String(b.dataset.t === S.target));

  // table
  $('dCards').innerHTML = round.dealer.length
    ? round.dealer.map(cardHTML).join('') + (round.dealer.length === 1 ? '<div class="card back" role="img" aria-label="Hole card"></div>' : '')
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
    const cards = h.cards.map(cardHTML).join('') + (h.cards.length < 2 ? SLOT.repeat(2 - h.cards.length) : '');
    return `<div class="hand${round.hands.length > 1 && i === round.active ? ' on' : ''}"><div class="cards">${cards}</div><div class="tot">${txt}</div></div>`;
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
  $('bSplit').disabled = !canSplit(round);
  $('bNext').disabled = round.active >= round.hands.length - 1;
  $('bRound').disabled = roundEmpty(round);

  // count
  const { rc, tc } = hiLo(shoe, R.decks);
  $('rc').textContent = signed(rc, 0) || '0';
  $('tc').textContent = signed(tc, 1);
  $('left').textContent = String(n);
  $('pen').textContent = `${pct(1 - n / (52 * R.decks), 0)} dealt`;
  const ins = up === 1 && round.dealer.length === 1 && n ? shoe[10] / n : null;
  $('insNote').innerHTML = ins === null
    ? 'Counting only pays when the edge above turns positive; on a fresh shoe the house is ahead.'
    : `Insurance pays only if more than a third of the cards left are tens. Now: <b>${pct(ins)}</b>, so <b>${ins > 1 / 3 ? 'take it' : 'decline'}</b>.`;
  const eKey = remaining.join() + JSON.stringify(R);
  if (eKey !== lastE) {
    lastE = eKey;
    $('edgeFig').classList.add('busy');
    compute('edge', { shoe, rules: R }, (ev) => {
      $('edgeFig').classList.remove('busy');
      $('edge').textContent = Number.isFinite(ev) ? `${signed(100 * ev, 2)}%` : '—';
      $('edgeFig').classList.toggle('up', ev > 0);
    });
  }

  // next card
  const top = Math.max(...remaining) / (n || 1) || 1;
  $('next').innerHTML = RANKS.map((r, i) => {
    const p = n ? remaining[i] / n : 0;
    return `<div class="col"><em>${(100 * p).toFixed(1)}</em><i style="height:${(68 * p) / top}%"></i><span>${r}</span></div>`;
  }).join('');
  $('nextNote').innerHTML = `Ten-value (10 J Q K): <b>${n ? pct(shoe[10] / n) : '—'}</b>. Your next card and the dealer\u2019s hole card both come from this mix${peeked ? `, except the hole card cannot be ${up === 1 ? 'a ten' : 'an ace'}` : ''}.`;

  // decision
  const pv = vals(hand.cards);
  if (!pv.length) prompt('Tap your first card');
  else if (!up) prompt('Now the dealer\u2019s upcard');
  else if (pv.length < 2) prompt(hand.split ? 'Second card for this hand' : 'Your second card');
  else {
    const args = { shoe, player: pv, up, rules: R, split: hand.split };
    const aKey = JSON.stringify(args);
    if (aKey !== lastA) {
      lastA = aKey;
      $('verdict').classList.add('busy');
      compute('analyze', args, showAnalysis);
    }
  }

  // chart
  const cKey = JSON.stringify(R);
  if (cKey !== lastC) {
    lastC = cKey;
    compute('chart', { rules: R }, renderChart);
  }
}

// ---------------------------------------------------------------- rules form
const same = (a, b) => Object.keys(DEFAULT_RULES).every((k) => a[k] === b[k]);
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
  const p = PRESETS.find((x) => same({ ...DEFAULT_RULES, ...x.rules }, R));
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

function bind() {
  $('keys').innerHTML = RANKS.map((r, i) => `<button class="key" data-r="${i}"><span>${r}</span><small></small></button>`).join('');
  $('keys').addEventListener('click', (e) => {
    const b = e.target.closest('.key');
    if (b && !b.disabled) addCard(+b.dataset.r);
  });
  for (const b of document.querySelectorAll('.targets button')) {
    b.addEventListener('click', () => {
      S.target = b.dataset.t;
      commit();
    });
  }
  $('bUndo').addEventListener('click', act.undo);
  $('bSplit').addEventListener('click', act.split);
  $('bNext').addEventListener('click', act.next);
  $('bRound').addEventListener('click', act.round);
  $('bShoe').addEventListener('click', act.shoe);

  $('preset').innerHTML = PRESETS.map((p) => `<option value="${p.id}">${p.name}</option>`).join('') + '<option value="custom" disabled>Custom</option>';
  $('preset').addEventListener('change', () => {
    const p = PRESETS.find((x) => x.id === $('preset').value);
    if (p) setRules({ ...DEFAULT_RULES, ...p.rules });
  });
  for (const id of ['decks', 'h17', 'bj', 'dbl', 'peek', 'das', 'spl', 'sur', 'obo']) {
    $(id).addEventListener('change', () => setRules(readRules()));
  }

  const keymap = { A: 0, 1: 0, 2: 1, 3: 2, 4: 3, 5: 4, 6: 5, 7: 6, 8: 7, 9: 8, 0: 9, T: 9, J: 10, Q: 11, K: 12 };
  addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.target.closest?.('select,input,textarea')) return;
    const k = e.key.length === 1 ? e.key.toUpperCase() : e.key;
    if (k in keymap) addCard(keymap[k]);
    else if (k === 'H' || k === 'D' || k === 'O') {
      S.target = k.toLowerCase();
      commit();
    } else if (k === 'Backspace') act.undo();
    else if (k === 'N') act.round();
    else return;
    e.preventDefault();
  });
}

// ---------------------------------------------------------------- boot
const hot = window.claude?.hot;
function start(data) {
  S = valid(data) ? data : load() || sample();
  S.rules = { ...DEFAULT_RULES, ...S.rules };
  bind();
  commit();
}
hot?.snapshot?.(() => S);
if (hot?.ready) hot.ready(start);
else start(hot?.data ?? {});
