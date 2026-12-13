// Pure game rules for Ladu. No networking here, so it is easy to test and change.
const crypto = require('crypto');

const SUITS = ['S', 'H', 'D', 'C'];            // Spades, Hearts, Diamonds, Clubs
const RANKS = ['A', 'K', 'Q', 'J', '10', '9', '8', '7']; // high -> low
const RANK_VALUE = Object.fromEntries(RANKS.map((r, i) => [r, RANKS.length - i]));

const HANDS_PER_ROUND = 8;
const TARGET_FOR_CHOOSER_TEAM = 5;   // team that picks trump must make 5
const TARGET_FOR_OTHER_TEAM = 4;     // the other team must make 4
const POINTS_ON_LOSS = 8;            // losing team gets +8
const POINTS_OFF_ON_WIN = 4;         // a team carrying points sheds 4 when it wins

const teamOf = (seat) => seat % 2;   // seats 0 & 2 = Team A (0), seats 1 & 3 = Team B (1)
const nextSeat = (seat) => (seat + 1) % 4; // play goes to the left (clockwise)

function card(rank, suit) { return { r: rank, s: suit, id: rank + suit }; }

function newDeck() {
  const deck = [];
  for (const s of SUITS) for (const r of RANKS) deck.push(card(r, s));
  return deck;
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function sortHand(hand, trump) {
  const suitOrder = trump ? [trump, ...SUITS.filter((s) => s !== trump)] : SUITS;
  return hand.slice().sort((a, b) =>
    suitOrder.indexOf(a.s) - suitOrder.indexOf(b.s) || RANK_VALUE[b.r] - RANK_VALUE[a.r]);
}

/**
 * Start a round. All 8 cards are dealt up front, but each player only sees the
 * first 4 until trump is chosen. The trump chooser's hidden 4 are the "next 4
 * cards" they can pick blind from.
 */
function startRound(chooser) {
  const deck = shuffle(newDeck());
  const hands = [[], [], [], []];
  // First 4 each, then next 4 each (like a real deal in two passes)
  for (let pass = 0; pass < 2; pass++)
    for (let seat = 0; seat < 4; seat++)
      hands[seat].push(...deck.splice(0, 4));
  return {
    phase: 'choosingTrump',
    chooser,
    chooserTeam: teamOf(chooser),
    hands,
    revealed: false,       // true once all 8 cards are visible
    trump: null,
    trumpMethod: null,     // 'open' | 'blind' | 'timeout'
    trumpCard: null,       // the card picked blind (shown to all)
    leader: chooser,       // trump chooser leads the first hand
    turn: null,
    trick: [],             // [{seat, card}]
    tricksWon: [0, 0],
    handsPlayed: 0,
    lastTrick: null,       // {cards, winner}
    result: null,
  };
}

function visibleHand(round, seat) {
  const h = round.revealed ? round.hands[seat] : round.hands[seat].slice(0, 4);
  return sortHand(h, round.trump);
}

function setTrump(round, suit, method, trumpCard = null) {
  if (round.phase !== 'choosingTrump') throw new Error('Trump already chosen');
  if (!SUITS.includes(suit)) throw new Error('Bad suit');
  round.trump = suit;
  round.trumpMethod = method;
  round.trumpCard = trumpCard;
  round.revealed = true;
  round.phase = 'playing';
  round.turn = round.leader;
}

function chooseTrumpOpen(round, seat, suit) {
  if (seat !== round.chooser) throw new Error('Not your turn to pick trump');
  setTrump(round, suit, 'open');
}

/** Pick one of the chooser's 4 face-down cards; its suit becomes trump. */
function chooseTrumpBlind(round, seat, index, method = 'blind') {
  if (seat !== round.chooser) throw new Error('Not your turn to pick trump');
  if (!(index >= 0 && index < 4)) throw new Error('Pick one of the 4 cards');
  const c = round.hands[seat][4 + index];
  setTrump(round, c.s, method, c);
}

function legalCards(round, seat) {
  const hand = round.hands[seat];
  if (round.phase !== 'playing' || round.turn !== seat) return [];
  if (round.trick.length === 0) return hand.map((c) => c.id);
  const led = round.trick[0].card.s;
  const follow = hand.filter((c) => c.s === led);
  // Must follow suit if you can; otherwise any card (trump or not) is allowed.
  return (follow.length ? follow : hand).map((c) => c.id);
}

function trickWinner(trick, trump) {
  const led = trick[0].card.s;
  let best = trick[0];
  for (const t of trick.slice(1)) {
    const a = best.card, b = t.card;
    const bBeats =
      (b.s === trump && a.s !== trump) ||
      (b.s === a.s && RANK_VALUE[b.r] > RANK_VALUE[a.r]);
    if (bBeats && (b.s === led || b.s === trump)) best = t;
  }
  return best.seat;
}

/**
 * Play a card. Returns {trickComplete, winner} so the server can pause and show
 * the finished hand before clearing it.
 */
function playCard(round, seat, cardId) {
  if (round.phase !== 'playing') throw new Error('Not playing right now');
  if (round.turn !== seat) throw new Error('Not your turn');
  if (!legalCards(round, seat).includes(cardId)) {
    throw new Error('You must play the same suit if you have it');
  }
  const hand = round.hands[seat];
  const idx = hand.findIndex((c) => c.id === cardId);
  const [c] = hand.splice(idx, 1);
  round.trick.push({ seat, card: c });

  if (round.trick.length < 4) {
    round.turn = nextSeat(seat);
    return { trickComplete: false };
  }
  const winner = trickWinner(round.trick, round.trump);
  round.tricksWon[teamOf(winner)]++;
  round.handsPlayed++;
  round.turn = null; // paused while everyone sees the finished hand
  return { trickComplete: true, winner };
}

/** Called after the short pause: clear the table, start next hand or end round. */
function collectTrick(round, winner) {
  round.lastTrick = { cards: round.trick, winner };
  round.trick = [];
  round.leader = winner;
  // The round ends as soon as either team reaches its target; the rest
  // of the hands can't change the result.
  const chooserMade = round.tricksWon[round.chooserTeam] >= TARGET_FOR_CHOOSER_TEAM;
  const otherMade = round.tricksWon[1 - round.chooserTeam] >= TARGET_FOR_OTHER_TEAM;
  if (chooserMade || otherMade || round.handsPlayed >= HANDS_PER_ROUND) {
    const winnerTeam = chooserMade ? round.chooserTeam : 1 - round.chooserTeam;
    round.result = { winnerTeam, tricksWon: round.tricksWon.slice(), handsPlayed: round.handsPlayed };
    round.phase = 'roundOver';
    round.turn = null;
  } else {
    round.turn = winner;
  }
}

/**
 * Running score: only one team carries points at a time.
 *  - Nobody carrying points: the loser gets +8.
 *  - The team carrying points loses again: +8 more.
 *  - The team carrying points wins: -4 (back to nobody at 0).
 */
function applyScore(score, winnerTeam) {
  const loser = 1 - winnerTeam;
  const before = { team: score.team, points: score.points };
  if (score.points === 0) {
    score.team = loser;
    score.points = POINTS_ON_LOSS;
  } else if (score.team === loser) {
    score.points += POINTS_ON_LOSS;
  } else {
    score.points -= POINTS_OFF_ON_WIN;
    if (score.points <= 0) { score.points = 0; score.team = null; }
  }
  return { before, after: { team: score.team, points: score.points } };
}

module.exports = {
  SUITS, RANKS, RANK_VALUE, HANDS_PER_ROUND, TARGET_FOR_CHOOSER_TEAM,
  teamOf, nextSeat, newDeck, startRound, visibleHand, chooseTrumpOpen,
  chooseTrumpBlind, legalCards, playCard, collectTrick, trickWinner, applyScore,
  sortHand,
};
