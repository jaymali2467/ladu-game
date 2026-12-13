// Simple computer players. They follow the same rules as everyone else and
// play like a sensible beginner: win cheaply when they can, don't waste good
// cards when their partner is already winning.
const G = require('./game');

const BOT_NAMES = ['Bot Pinky', 'Bot Raju', 'Bot Chintu', 'Bot Munni', 'Bot Golu', 'Bot Bunty'];

const val = (c) => G.RANK_VALUE[c.r];
const lowest = (cards) => cards.reduce((a, b) => (val(b) < val(a) ? b : a));
const highest = (cards) => cards.reduce((a, b) => (val(b) > val(a) ? b : a));

/** Pick trump from the first 4 cards: the suit with most cards, then most strength. */
function chooseTrump(hand4) {
  let best = null;
  for (const s of G.SUITS) {
    const cards = hand4.filter((c) => c.s === s);
    const score = cards.length * 100 + cards.reduce((t, c) => t + val(c), 0);
    if (!best || score > best.score) best = { s, score };
  }
  return best.s;
}

/**
 * Call Ladu only when it can't fail: with no trump and the caller leading,
 * every card must be a top card of its suit (A; A K; A K Q; ...).
 */
function shouldCallLadu(hand4) {
  return G.SUITS.every((s) => {
    const mine = hand4.filter((c) => c.s === s).map((c) => c.r);
    return mine.every((r) => G.RANKS.indexOf(r) < mine.length);
  });
}

/** Choose a card id to play for this seat. */
function chooseCard(round, seat) {
  const legalIds = G.legalCards(round, seat);
  const hand = round.hands[seat];
  const legal = hand.filter((c) => legalIds.includes(c.id));
  const trump = round.trump;
  const trick = round.trick;
  const nonTrump = (cards) => cards.filter((c) => c.s !== trump);

  // Leading: play a strong non-trump ace/king if we have one, else a low card.
  if (trick.length === 0) {
    const strong = nonTrump(legal).filter((c) => c.r === 'A' || c.r === 'K');
    if (strong.length) return highest(strong).id;
    const plain = nonTrump(legal);
    return lowest(plain.length ? plain : legal).id;
  }

  const currentWinner = G.trickWinner(trick, trump);
  const partnerWinning = G.teamOf(currentWinner) === G.teamOf(seat);
  const winsIfPlayed = (c) => G.trickWinner([...trick, { seat, card: c }], trump) === seat;
  const winners = legal.filter(winsIfPlayed);

  // Partner already winning: throw away the cheapest card, keep trumps.
  if (partnerWinning) {
    const plain = nonTrump(legal);
    return lowest(plain.length ? plain : legal).id;
  }
  // Can win: use the cheapest winning card (prefer not to spend trump).
  if (winners.length) {
    const plainWinners = nonTrump(winners);
    return lowest(plainWinners.length ? plainWinners : winners).id;
  }
  // Can't win: throw the cheapest non-trump card.
  const plain = nonTrump(legal);
  return lowest(plain.length ? plain : legal).id;
}

module.exports = { BOT_NAMES, chooseTrump, chooseCard, shouldCallLadu };
