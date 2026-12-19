# Pontoon

An exact, shoe-aware blackjack / pontoon solver: tap in the cards as they are dealt and it shows the
expected value of every option, where the dealer will finish, the real odds of the next card, the
Hi-Lo count and your edge on the next hand. Plus a Monte Carlo table simulator that checks the maths
and measures what card counting is actually worth.

No machine learning is involved, and none is needed. Blackjack is small enough to solve exactly by
enumerating every way the remaining cards can come out.

## What the viral "AI blackjack" overlay really shows

A widely shared clip shows a live-dealer table with an overlay that seems to predict the dealer's
hole card and the next card. Running the same hand through this solver (player 2-8 against a dealer
5 in a 4-deck shoe, 198 cards left) separates the real maths from the theatre:

| Overlay panel | Overlay says | Exact value | Verdict |
|---|---|---|---|
| Stand EV | −0.19 | −0.186 | Real maths |
| Hit EV | +0.24 | +0.243 | Real maths |
| Win / push / lose after hitting | 58.3 / 7.1 / 34.6% | 58.6 / 7.1 / 34.3% | Real maths |
| Hi-Lo running / true count | −2 / −0.5 | −2 / −0.53 (after the J) | Real maths |
| Best play | Hit ("double N/A") | **Double, +0.486** | Wrong at any table that allows doubling on 10 |
| Dealer hole card is an 8 | 41.8% | **7.6%** (15 eights in 198 cards) | Impossible |
| Next card is a J | 47.0% | **7.6%** (15 jacks in 198 cards) | Impossible |
| Top 5 hole-card guesses sum to | 100% | Every rank still has 13–16 cards left | Impossible |

The panels doing the "prediction" are labelled *scripted replay* and *simulated weights* on screen.
From a properly shuffled shoe, the only information about an unseen card is the composition of
what's left. A bigger model can't change that.

## How a tool like this is built

| Layer | What it does | Here |
|---|---|---|
| 1. Card capture | Turn the table into card ranks | Manual tap / keyboard entry |
| 2. Shoe state | Track every card seen; remaining composition; Hi-Lo count | `app.js` (append-only log, undo) |
| 3. Solver | Exact EV of stand / hit / double / split / surrender; dealer outcome odds; next-round edge | `src/engine.js` |
| 4. Display | The overlay: verdict, EV bars, dealer odds, count | `index.html` |

Layer 1 is deliberately manual. Wiring software into a real-money table breaks every operator's terms
(accounts closed, winnings confiscated). Using a device at a land-based table is a crime in many
places, e.g. Nevada.

## Quick start

```bash
npm test                     # 9 tests, ~1 s
npm run validate             # exact engine vs 20M simulated rounds per rule set (~35 s)
npm run count                # what Hi-Lo counting is worth under different conditions (~35 s)
npm start                    # serve the app at http://localhost:8000 (needs a web server: ES modules + worker)
```

No dependencies. Node 18+ for the tests and simulator; any modern browser for the app.

## The solver (`src/engine.js`)

- **Dealer:** exact distribution of 17 / 18 / 19 / 20 / 21 / bust / blackjack, drawing without
  replacement from the unseen cards (memoised over the multiset of cards drawn). After a peek under
  an A or 10, the hole card is conditioned on "no blackjack".
- **Player:** recursive best play (stand vs hit at every node). The dealer is re-solved after
  each card the player could draw, so decisions are fully composition-dependent. Doubles and
  surrender are on the first two cards. A split is valued as two hands with no resplit, and split
  aces get one card.
- **Next-hand edge (`roundEV`):** sums every initial deal with best play. It is fast mode by default
  (about 60 ms; dealer solved once per deal, within 0.003% of exact for 8 decks and 0.025% for 1 deck);
  `{ exact: true }` re-solves fully.
- **Strategy chart:** generates total-dependent basic strategy for any rule set from the same code.
- Rules: decks, S17/H17, blackjack 3:2 / 6:5 / 1:1, double any / 9–11 / 10–11 / none, DAS, splits,
  late surrender, hole card (peek) or European no-hole-card with optional OBO.

## Validation

`npm run validate`: exact next-hand value vs 20,000,000 simulated rounds each (reshuffled every round,
playing the generated chart). Its first 8-deck run landed 2.1 standard errors out (−0.541%), so I ran
three more seeds; the 80M-round average is below:

| Rules | Exact | Simulated |
|---|---|---|
| 8 decks, S17, DAS, peek, 3:2 | −0.487% | −0.493% ± 0.013% (80M rounds) |
| 6 decks, H17, DAS, late surrender | −0.585% | −0.557% ± 0.025% |
| 6 decks, S17, no hole card | −0.570% | −0.603% ± 0.025% |
| 1 deck, H17, 6:5, double 10–11 | −1.747% | −1.759% ± 0.024% |

The generated chart matches published 6-deck basic strategy cell for cell, and it reproduces the
H17 / surrender changes (11 v A double, 8-8 v A surrender, A7 v 2 double, and so on). Dealer odds
with card removal agree with simulation (all |z| < 2.1).

## What counting is actually worth

`npm run count`: 20,000,000 rounds per line, one seat, basic strategy, Hi-Lo bet ramp of
2 × (true count − 1) units, insurance at true count +3 or more:

| Game | Edge on money bet | EV per hand played | Rounds to be 1 SD ahead (N0) |
|---|---|---|---|
| Online live table (8 decks, reshuffled at half), flat bet | −0.41% | −0.0046 units | never |
| Same, Hi-Lo 1–8 spread | **−0.25%** | −0.0032 units | never |
| Same, sitting out below true count +1 (if the table lets you) | +0.71% | +0.0135 units (plays 19% of hands) | ~167,000 rounds watched |
| Good land game (6 decks, 80% dealt, surrender), 1–12 spread | +0.63% | +0.0114 units | ~55,000 |

At the half-shoe reshuffle typical of online live tables, a normal bet spread still loses. Sitting
out the bad counts turns it slightly positive. At live-dealer pace (roughly 50–60 rounds an hour),
being one standard deviation ahead still takes about 3,000 hours. A bet pattern like that is also
exactly what operators flag.

## Limits and next steps

- **Pontoon variants.** Traditional British pontoon has no dealer upcard, the banker wins ties, a
  five-card trick, and pontoon paid 2:1. Australian casino pontoon follows Spanish-21-style rules.
  Neither is modelled yet; the engine's rule set is ordinary blackjack.
- No resplits (split once only). This costs about 0.03–0.05% versus "resplit to 4" games.
- Insurance is shown as its own decision (take it when tens are more than 1/3 of the cards left)
  and is not included in the next-hand edge.
- **Poker** needs different machinery: game-theory-optimal strategies via counterfactual regret
  minimisation, as in PioSolver or GTO Wizard. That suits a study tool. Real-time assistance during
  play cheats the other players and is banned by every major site.
