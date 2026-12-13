// Ladu game server: rooms, seats, and the game loop. All rules live in game.js.
const express = require('express');
const http = require('http');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { Server } = require('socket.io');
const G = require('./game');
const Bot = require('./bot');

const PORT = Number(process.env.PORT) || 3000;
const TRUMP_TIME_MS = Number(process.env.TRUMP_TIME_MS) || 2 * 60 * 1000; // 2 minutes
const LADU_WINDOW_MS = Number(process.env.LADU_WINDOW_MS) || 15 * 1000;    // time to call Ladu
const TRICK_PAUSE_MS = Number(process.env.TRICK_PAUSE_MS ?? 1600);         // show finished hand
const BOT_DELAY_MS = Number(process.env.BOT_DELAY_MS ?? 900);              // bots 'think' this long
const ROOM_IDLE_MS = 3 * 60 * 60 * 1000;                                   // forget empty rooms after 3h

const app = express();
app.use(express.static(path.join(__dirname, 'public')));
const server = http.createServer(app);
const io = new Server(server);

/** code -> room */
const rooms = new Map();

function makeCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I/O to avoid confusion
  let code;
  do {
    code = Array.from({ length: 4 }, () => letters[crypto.randomInt(letters.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function newRoom() {
  const room = {
    code: makeCode(),
    seats: [null, null, null, null], // {token, name, socketId, connected}
    hostToken: null,
    score: { team: null, points: 0n },
    roundNo: 0,
    chooser: null,
    round: null,
    trumpTimer: null,
    log: [],
    lastActive: Date.now(),
  };
  rooms.set(room.code, room);
  return room;
}

const cleanName = (n) => String(n || '').trim().slice(0, 16) || 'Player';
const seatOf = (room, token) => room.seats.findIndex((p) => p && p.token === token);
const seatName = (room, seat) => room.seats[seat]?.name ?? `Seat ${seat + 1}`;
const TEAM = ['Team A', 'Team B'];

function addLog(room, msg) {
  room.log.push(msg);
  if (room.log.length > 30) room.log.shift();
}

/** Personal view of the room: each player only ever receives their own cards. */
function viewFor(room, seat) {
  const r = room.round;
  const v = {
    code: room.code,
    mySeat: seat,
    isHost: seat >= 0 && room.seats[seat]?.token === room.hostToken,
    seats: room.seats.map((p, i) => p && { name: p.name, connected: p.connected, team: G.teamOf(i), bot: !!p.bot }),
    score: sc(room.score),
    roundNo: room.roundNo,
    phase: r ? r.phase : 'lobby',
    log: room.log.slice(-8),
    serverNow: Date.now(),
  };
  if (!r) return v;
  Object.assign(v, {
    chooser: r.chooser,
    chooserTeam: r.chooserTeam,
    trump: r.trump,
    trumpMethod: r.trumpMethod,
    trumpCard: r.trumpCard,
    trumpDeadline: r.phase === 'choosingTrump' ? r.trumpDeadline : null,
    laduDeadline: r.phase === 'laduWindow' ? r.laduDeadline : null,
    passed: r.passed,
    mode: r.mode,
    ladu: r.ladu && {
      caller: r.ladu.caller,
      bet: r.ladu.bet.toString(),
      partnerCards: seat === r.ladu.caller ? r.ladu.partnerCards : null, // caller only
    },
    players: r.players,
    maxBet: G.MAX_LADU_BET.toString(),
    turn: r.turn,
    leader: r.leader,
    trick: r.trick,
    tricksWon: r.tricksWon,
    handsPlayed: r.handsPlayed,
    lastTrick: r.lastTrick,
    result: r.result && {
      ...r.result,
      bet: r.result.bet?.toString(),
      scoreChange: r.result.scoreChange && { before: sc(r.result.scoreChange.before), after: sc(r.result.scoreChange.after) },
    },
    handCounts: r.hands.map((h, i) => (r.revealed ? h.length : Math.min(4, h.length))),
    hand: seat >= 0 ? G.visibleHand(r, seat) : [],
    legal: seat >= 0 ? G.legalCards(r, seat) : [],
    blindCount: seat === r.chooser && r.phase === 'choosingTrump' ? 4 : 0,
  });
  return v;
}

/** BigInt can't go over the wire as-is: send points as a string. */
const sc = (s) => ({ team: s.team, points: s.points.toString() });

function broadcast(room) {
  room.lastActive = Date.now();
  room.seats.forEach((p, i) => {
    if (p && p.connected && p.socketId) io.to(p.socketId).emit('state', viewFor(room, i));
  });
  scheduleBot(room);
}

/** If it's a bot's move, make it after a short, human-like pause. */
function scheduleBot(room) {
  clearTimeout(room.botTimer);
  const r = room.round;
  if (!r) return;
  if (r.phase === 'laduWindow') {
    const bots = [0, 1, 2, 3].filter((i) => room.seats[i]?.bot && !r.passed[i]);
    if (!bots.length) return;
    room.botTimer = setTimeout(() => {
      if (r !== room.round || r.phase !== 'laduWindow') return;
      for (const i of bots) {
        if (Bot.shouldCallLadu(r.hands[i].slice(0, 4))) return doCallLadu(room, i, '1');
      }
      let allPassed = false;
      for (const i of bots) allPassed = G.passLadu(r, i);
      if (allPassed) closeLaduWindow(room);
      broadcast(room);
    }, BOT_DELAY_MS * (0.7 + Math.random() * 0.6));
    return;
  }
  let seat = null;
  if (r.phase === 'choosingTrump') seat = r.chooser;
  else if (r.phase === 'playing' && r.turn !== null) seat = r.turn;
  if (seat === null || !room.seats[seat]?.bot) return;
  const delay = BOT_DELAY_MS * (0.7 + Math.random() * 0.6);
  room.botTimer = setTimeout(() => {
    try {
      if (r !== room.round) return;
      if (r.phase === 'choosingTrump' && r.chooser === seat) {
        const suit = Bot.chooseTrump(r.hands[seat].slice(0, 4));
        G.chooseTrumpOpen(r, seat, suit);
        clearTimeout(room.trumpTimer);
        addLog(room, `${seatName(room, seat)} chose ${suitName(suit)} as trump.`);
        broadcast(room);
      } else if (r.phase === 'playing' && r.turn === seat) {
        doPlay(room, seat, Bot.chooseCard(r, seat));
      }
    } catch (e) { console.error('bot error', e); }
  }, delay);
}

/** Play a card for a seat (human or bot); pauses to show a finished hand. */
function doPlay(room, seat, cardId) {
  const r = room.round;
  const res = G.playCard(r, seat, String(cardId));
  broadcast(room);
  if (res.trickComplete) {
    setTimeout(() => {
      if (room.round !== r) return;
      G.collectTrick(r, res.winner);
      if (r.phase === 'roundOver') finishRound(room);
      broadcast(room);
    }, TRICK_PAUSE_MS);
  }
}

function startNextRound(room) {
  room.roundNo++;
  room.chooser = room.chooser === null ? crypto.randomInt(4) : G.nextSeat(room.chooser);
  room.round = G.startRound(room.chooser);
  room.round.laduDeadline = Date.now() + LADU_WINDOW_MS;
  const t = G.teamOf(room.chooser);
  addLog(room, `Round ${room.roundNo}: ${seatName(room, room.chooser)} picks trump. ${TEAM[t]} needs 5, ${TEAM[1 - t]} needs 4.`);
  clearTimeout(room.trumpTimer);
  clearTimeout(room.windowTimer);
  const r = room.round;
  room.windowTimer = setTimeout(() => {
    if (room.round === r && r.phase === 'laduWindow') { closeLaduWindow(room); broadcast(room); }
  }, LADU_WINDOW_MS);
}

/** Nobody called Ladu: the trump picker now gets their 2 minutes. */
function closeLaduWindow(room) {
  const r = room.round;
  clearTimeout(room.windowTimer);
  G.closeLaduWindow(r);
  r.trumpDeadline = Date.now() + TRUMP_TIME_MS;
  clearTimeout(room.trumpTimer);
  room.trumpTimer = setTimeout(() => {
    const r = room.round;
    if (r && r.phase === 'choosingTrump') {
      G.chooseTrumpBlind(r, r.chooser, crypto.randomInt(4), 'timeout');
      addLog(room, `Time up! A blind card was picked: trump is ${suitName(r.trump)}.`);
      broadcast(room);
    }
  }, TRUMP_TIME_MS);
}

function doCallLadu(room, seat, bet) {
  const r = room.round;
  G.callLadu(r, seat, bet);
  clearTimeout(room.windowTimer);
  clearTimeout(room.trumpTimer);
  addLog(room, `🟡 ${seatName(room, seat)} called LADU for ${fmtNum(r.ladu.bet)} Ladu! ${seatName(room, G.partnerOf(seat))} sits out.`);
  broadcast(room);
}

const fmtNum = (n) => n.toLocaleString('en-IN');

const suitName = (s) => ({ S: 'Spades ♠', H: 'Hearts ♥', D: 'Diamonds ♦', C: 'Clubs ♣' })[s];

io.on('connection', (socket) => {
  let room = null;
  let token = null;

  const fail = (msg) => socket.emit('errorMsg', msg);
  const mySeat = () => (room ? seatOf(room, token) : -1);

  function attach(r, tok, name) {
    room = r;
    token = tok;
    socket.join(r.code);
    let seat = seatOf(r, tok);
    if (seat === -1) {
      seat = r.seats.findIndex((p) => p === null);
      if (seat === -1) { room = null; return fail('Room is full (4 players already).'); }
      r.seats[seat] = { token: tok, name: cleanName(name), socketId: socket.id, connected: true };
      addLog(r, `${cleanName(name)} joined.`);
    } else {
      Object.assign(r.seats[seat], { socketId: socket.id, connected: true });
      if (name) r.seats[seat].name = cleanName(name);
    }
    if (!r.hostToken) r.hostToken = tok;
    socket.emit('joined', { code: r.code });
    broadcast(r);
  }

  socket.on('createRoom', ({ name, token: tok } = {}) => {
    if (!tok) return fail('Missing player id. Refresh the page.');
    const r = newRoom();
    r.hostToken = tok;
    attach(r, tok, name);
  });

  socket.on('joinRoom', ({ code, name, token: tok } = {}) => {
    const r = rooms.get(String(code || '').toUpperCase().trim());
    if (!r) return fail('No room with that code.');
    if (!tok) return fail('Missing player id. Refresh the page.');
    attach(r, tok, name);
  });

  socket.on('addBot', () => {
    if (!room || room.round) return;
    if (mySeat() === -1) return;
    const seat = room.seats.findIndex((p) => p === null);
    if (seat === -1) return fail('Room is full.');
    const used = new Set(room.seats.filter(Boolean).map((p) => p.name));
    const name = Bot.BOT_NAMES.find((n) => !used.has(n)) || `Bot ${seat + 1}`;
    room.seats[seat] = { token: 'bot-' + crypto.randomUUID(), name, bot: true, connected: true, socketId: null };
    addLog(room, `${name} joined.`);
    broadcast(room);
  });

  socket.on('removeBot', (seat) => {
    if (!room || room.round || mySeat() === -1) return;
    if (room.seats[seat]?.bot) { room.seats[seat] = null; broadcast(room); }
  });

  socket.on('takeSeat', (seat) => {
    if (!room || room.round) return;
    const from = mySeat();
    if (from === -1 || !(seat >= 0 && seat < 4) || room.seats[seat]) return;
    room.seats[seat] = room.seats[from];
    room.seats[from] = null;
    broadcast(room);
  });

  socket.on('startGame', () => {
    if (!room) return;
    if (room.round) return fail('Game already started.');
    if (room.seats.some((p) => !p)) return fail('Need 4 players to start.');
    startNextRound(room);
    broadcast(room);
  });

  socket.on('callLadu', (bet) => {
    if (!room?.round) return;
    try { doCallLadu(room, mySeat(), bet); } catch (e) { fail(e.message); }
  });

  socket.on('passLadu', () => {
    if (!room?.round || mySeat() === -1) return;
    if (G.passLadu(room.round, mySeat())) closeLaduWindow(room);
    broadcast(room);
  });

  socket.on('chooseTrump', (suit) => {
    if (!room?.round) return;
    try {
      G.chooseTrumpOpen(room.round, mySeat(), suit);
      clearTimeout(room.trumpTimer);
      addLog(room, `${seatName(room, mySeat())} chose ${suitName(suit)} as trump.`);
      broadcast(room);
    } catch (e) { fail(e.message); }
  });

  socket.on('chooseBlind', (index) => {
    if (!room?.round) return;
    try {
      G.chooseTrumpBlind(room.round, mySeat(), Number(index));
      clearTimeout(room.trumpTimer);
      addLog(room, `${seatName(room, mySeat())} picked a blind card: trump is ${suitName(room.round.trump)}.`);
      broadcast(room);
    } catch (e) { fail(e.message); }
  });

  socket.on('playCard', (cardId) => {
    if (!room?.round) return;
    try { doPlay(room, mySeat(), cardId); } catch (e) { fail(e.message); }
  });

  socket.on('nextRound', () => {
    if (!room?.round || room.round.phase !== 'roundOver') return;
    startNextRound(room);
    broadcast(room);
  });

  socket.on('resetMatch', () => {
    if (!room || token !== room.hostToken) return fail('Only the host can reset.');
    clearTimeout(room.trumpTimer);
    clearTimeout(room.botTimer);
    clearTimeout(room.windowTimer);
    Object.assign(room, { score: { team: null, points: 0n }, roundNo: 0, chooser: null, round: null });
    addLog(room, 'Host reset the match.');
    broadcast(room);
  });

  socket.on('disconnect', () => {
    if (!room) return;
    const s = mySeat();
    if (s >= 0 && room.seats[s].socketId === socket.id) {
      room.seats[s].connected = false;
      // In the lobby, free the seat; during a game, keep it so they can rejoin.
      if (!room.round) {
        room.seats[s] = null;
        if (room.hostToken === token) room.hostToken = room.seats.find((p) => p && !p.bot)?.token ?? null;
      }
      broadcast(room);
    }
  });
});

function finishRound(room) {
  const r = room.round;
  const { winnerTeam, tricksWon } = r.result;
  if (r.mode === 'ladu') {
    const { caller, bet } = r.ladu;
    r.result.scoreChange = G.applyLaduScore(room.score, G.teamOf(caller), bet, r.result.success);
    addLog(room, r.result.success
      ? `${seatName(room, caller)} made the LADU! ${TEAM[G.teamOf(caller)]} sheds ${fmtNum(bet)} Ladu.`
      : `${seatName(room, caller)} lost the LADU. ${TEAM[G.teamOf(caller)]} gets ${fmtNum(2n * bet)} Ladu.`);
    return;
  }
  r.result.scoreChange = G.applyScore(room.score, winnerTeam);
  addLog(room, `${TEAM[winnerTeam]} won the round (${tricksWon[0]}–${tricksWon[1]} hands).`);
}

setInterval(() => {
  const now = Date.now();
  for (const [code, r] of rooms) {
    const anyone = r.seats.some((p) => p && p.connected && !p.bot);
    if (!anyone && now - r.lastActive > ROOM_IDLE_MS) {
      clearTimeout(r.trumpTimer);
      rooms.delete(code);
    }
  }
}, 10 * 60 * 1000).unref();

server.listen(PORT, () => {
  const ips = Object.values(os.networkInterfaces()).flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
  console.log(`\n  Ladu is running!\n`);
  console.log(`  On this computer:   http://localhost:${PORT}`);
  ips.forEach((ip) => console.log(`  On the same Wi-Fi:  http://${ip}:${PORT}`));
  console.log(`\n  Share the Wi-Fi link with your friends. Press Ctrl+C to stop.\n`);
});

module.exports = { server, rooms };
