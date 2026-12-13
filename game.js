// Pure game rules for Ladu. No networking here, so it is easy to test and change.
const crypto = require('crypto');

const SUITS = ['S', 'H', 'D', 'C'];                        // Spades, Hearts, Diamonds, Clubs
const RANKS = ['A', 'K', 'Q', 'J', '10', '9', '8', '7'];   // high -> low
const RANK_VALUE = Object.fromEntries(RANKS.map((r, i) => [r, RANKS.length - i]));

const HANDS_PER_ROUND = 8;
const TARGET_FOR_CHOOSER_TEAM = 5;   // team that picks trump must make 5
const TARGET_FOR_OTHER_TEAM = 4;     // the other team must make 4

// Points (kaya). BigInt so very large Ladu bets stay exact.
const POINTS_PER_LADU = 32n;
const POINTS_ON_LOSS = 8n;           // losing team gets +8
const POINTS_OFF_ON_WIN = 4n;        // a team carrying points sheds 4 when it wins
// Bet limit: half of the largest whole number JavaScript can count exactly.
const MAX_LADU_BET = BigInt(Number.MAX_SAFE_INTEGER) / 2n; // 4,503,599,627,370,495
const LADU_HANDS = 4;

const teamOf = (seat) => seat % 2;   // seats 0 & 2 = Team A (0), seats 1 & 3 = Team B (1)
const nextSeat = (seat) => (seat + 1) % 4; // play goes to the left (clockwise)
const partnerOf = (seat) => (seat + 2) % 4;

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
 * first 4 until trump is chosen. The round opens with a short window where
 * anyone may call Ladu on their first 4 cards; then the trump picker chooses.
 */
function startRound(chooser) {
  const deck = shuffle(newDeck());
  const hands = [[], [], [], []];
  for (let pass = 0; pass < 2; pass++)
    for (let seat = 0; seat < 4; seat++)
      hands[seat].push(...deck.splice(0, 4));
  return {
    mode: 'normal',        // 'normal' | 'ladu'
    phase: 'laduWindow',   // 'laduWindow' -> 'choosingTrump' -> 'playing' -> 'roundOver'
    chooser,
    chooserTeam: teamOf(chooser),
    hands,
    revealed: false,       // true once all 8 cards are visible
    passed: [false, false, false, false],
    ladu: null,            // {caller, bet} when someone calls Ladu
    players: [0, 1, 2, 3], // seats taking part, in play order
    trump: null,
    trumpMethod: null,     // 'open' | 'blind' | 'timeout'
    trumpCard: null,
    leader: chooser,       // trump chooser leads the first hand
    turn: null,
    trick: [],             // [{seat, card}]
    tricksWon: [0, 0],
    handsPlayed: 0,
    lastTrick: null,
    result: null,
  };
}

function visibleHand(round, seat) {
  const h = round.revealed ? round.hands[seat] : round.hands[seat].slice(0, 4);
  return sortHand(h, round.trump);
}

/** Next player in this round's play order (skips the Ladu caller's partner). */
function nextInRound(round, seat) {
  const i = round.players.indexOf(seat);
  return round.players[(i + 1) % round.players.length];
}

// ---------- Ladu call ----------

function parseBet(raw) {
  const s = String(raw ?? '').trim();
  if (!/^\d{1,20}$/.test(s)) throw new Error('Bet must be a whole number');
  const n = BigInt(s);
  if (n < 1n) throw new Error('Bet at least 1 Ladu');
  if (n > MAX_LADU_BET) throw new Error(`Max bet is ${MAX_LADU_BET.toLocaleString('en-IN')} Ladus`);
  return n;
}

/**
 * A player bets they will win all 4 hands with their first 4 cards.
 * No trump. Their partner sits out. Caller leads.
 */
function callLadu(round, seat, rawBet) {
  if (round.phase !== 'laduWindow') throw new Error('Too late to call Ladu');
  const bet = parseBet(rawBet);
  round.mode = 'ladu';
  const partner = partnerOf(seat);
  // The partner sits out; only the caller gets to see the partner's 4 cards,
  // so they know which cards the opponents can't be holding.
  round.ladu = { caller: seat, bet, partnerCards: sortHand(round.hands[partner].slice(0, 4), null) };
  round.players = [seat, nextSeat(seat), nextSeat(partner)];
  round.hands = round.hands.map((h, i) => (i === partner ? [] : h.slice(0, 4)));
  round.trump = null;
  round.leader = seat;
  round.turn = seat;
  round.phase = 'playing';
}

function passLadu(round, seat) {
  if (round.phase !== 'laduWindow') return false;
  round.passed[seat] = true;
  return round.passed.every(Boolean);
}

function closeLaduWindow(round) {
  if (round.phase === 'laduWindow') round.phase = 'choosingTrump';
}

// ---------- Trump ----------

function setTrump(round, suit, method, trumpCard = null) {
  if (round.phase !== 'choosingTrump') throw new Error('Not choosing trump now');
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

// ---------- Playing hands ----------

function legalCards(round, seat) {
  const hand = round.hands[seat];
  if (round.phase !== 'playing' || round.turn !== seat) return [];
  if (round.trick.length === 0) return hand.map((c) => c.id);
  const led = round.trick[0].card.s;
  const follow = hand.filter((c) => c.s === led);
  // Must follow suit if you can; otherwise any card is allowed.
  return (follow.length ? follow : hand).map((c) => c.id);
}

/** trump may be null (Ladu): then only the led suit can win. */
function trickWinner(trick, trump) {
  const led = trick[0].card.s;
  let best = trick[0];
  for (const t of trick.slice(1)) {
    const a = best.card, b = t.card;
    const bBeats =
      (trump && b.s === trump && a.s !== trump) ||
      (b.s === a.s && RANK_VALUE[b.r] > RANK_VALUE[a.r]);
    if (bBeats && (b.s === led || b.s === trump)) best = t;
  }
  return best.seat;
}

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

  if (round.trick.length < round.players.length) {
    round.turn = nextInRound(round, seat);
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

  if (round.mode === 'ladu') {
    const { caller } = round.ladu;
    const lost = winner !== caller;
    if (lost || round.handsPlayed >= LADU_HANDS) {
      const callerTeam = teamOf(caller);
      round.result = {
        mode: 'ladu', success: !lost, caller, bet: round.ladu.bet,
        winnerTeam: lost ? 1 - callerTeam : callerTeam,
        tricksWon: round.tricksWon.slice(), handsPlayed: round.handsPlayed,
      };
      round.phase = 'roundOver';
      round.turn = null;
    } else {
      round.turn = winner;
    }
    return;
  }

  // Normal round ends as soon as either team reaches its target.
  const chooserMade = round.tricksWon[round.chooserTeam] >= TARGET_FOR_CHOOSER_TEAM;
  const otherMade = round.tricksWon[1 - round.chooserTeam] >= TARGET_FOR_OTHER_TEAM;
  if (chooserMade || otherMade || round.handsPlayed >= HANDS_PER_ROUND) {
    const winnerTeam = chooserMade ? round.chooserTeam : 1 - round.chooserTeam;
    round.result = { mode: 'normal', winnerTeam, tricksWon: round.tricksWon.slice(), handsPlayed: round.handsPlayed };
    round.phase = 'roundOver';
    round.turn = null;
  } else {
    round.turn = winner;
  }
}

// ---------- Score ----------
// Only one team carries points at a time: score = {team: 0|1|null, points: BigInt}.

/** Add (or with a negative amount, remove) points for a team; overflow flips to the other team. */
function addPoints(score, team, amount) {
  let signed = score.team === 1 ? -score.points : score.points;  // + means Team A carries
  signed += team === 0 ? amount : -amount;
  score.team = signed > 0n ? 0 : signed < 0n ? 1 : null;
  score.points = signed < 0n ? -signed : signed;
}

const snap = (s) => ({ team: s.team, points: s.points });

/** Normal round: +8 to the loser, or -4 off the winner if the winner carries points. */
function applyScore(score, winnerTeam) {
  const loser = 1 - winnerTeam;
  const before = snap(score);
  if (score.points === 0n || score.team === loser) addPoints(score, loser, POINTS_ON_LOSS);
  else addPoints(score, winnerTeam, -POINTS_OFF_ON_WIN);
  return { before, after: snap(score) };
}

/** Ladu call: win -> caller's team sheds bet Ladus (extra goes to the others); lose -> caller's team gets 2 x bet. */
function applyLaduScore(score, callerTeam, bet, success) {
  const before = snap(score);
  const amount = bet * POINTS_PER_LADU;
  addPoints(score, callerTeam, success ? -amount : 2n * amount);
  return { before, after: snap(score) };
}

module.exports = {
  SUITS, RANKS, RANK_VALUE, HANDS_PER_ROUND, TARGET_FOR_CHOOSER_TEAM, TARGET_FOR_OTHER_TEAM,
  POINTS_PER_LADU, MAX_LADU_BET, LADU_HANDS,
  teamOf, nextSeat, partnerOf, newDeck, startRound, visibleHand, chooseTrumpOpen,
  chooseTrumpBlind, legalCards, playCard, collectTrick, trickWinner, applyScore,
  applyLaduScore, addPoints, sortHand, callLadu, passLadu, closeLaduWindow, parseBet,
};
