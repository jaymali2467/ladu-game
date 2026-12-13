// Checks the rules, then plays full rounds with 4 bot players over real sockets.
// Run: npm test
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const { io } = require('socket.io-client');
const G = require('../game');

// ---------- 1. Rule checks ----------
const c = (id) => ({ r: id.slice(0, -1), s: id.slice(-1), id });
const T = (...ids) => ids.map((id, seat) => ({ seat, card: c(id) }));
assert.strictEqual(G.trickWinner(T('9H', 'AH', '7H', 'KH'), 'S'), 1, 'highest of led suit wins');
assert.strictEqual(G.trickWinner(T('AH', '7S', 'KH', 'QH'), 'S'), 1, 'any trump beats led suit');
assert.strictEqual(G.trickWinner(T('AH', '7S', '8S', 'QH'), 'S'), 2, 'higher trump wins');
assert.strictEqual(G.trickWinner(T('9H', 'AD', 'KC', '10H'), 'S'), 3, 'off-suit non-trump never wins');
assert.strictEqual(G.trickWinner(T('10H', 'JH', '9H', '8H'), 'S'), 1, 'J beats 10');

// Score: example from the rules
const sc = { team: null, points: 0 };
const A = 0, B = 1;
G.applyScore(sc, A); assert.deepStrictEqual(sc, { team: B, points: 8 }, 'A wins first -> B carries 8');
G.applyScore(sc, B); assert.deepStrictEqual(sc, { team: B, points: 4 }, 'B wins -> 4');
G.applyScore(sc, B); assert.deepStrictEqual(sc, { team: null, points: 0 }, 'B wins again -> even');
G.applyScore(sc, B); assert.deepStrictEqual(sc, { team: A, points: 8 }, 'A loses -> A carries 8');
G.applyScore(sc, B); assert.deepStrictEqual(sc, { team: A, points: 16 }, 'A loses again -> 16');
console.log('✔ rule checks passed');

// Must-follow-suit check
const r = G.startRound(0);
G.chooseTrumpOpen(r, 0, 'S');
r.hands[0] = [c('AH'), c('7C')];
r.hands[1] = [c('KH'), c('7S'), c('8D')];
G.playCard(r, 0, 'AH');
assert.throws(() => G.playCard(r, 1, '7S'), /same suit/, 'cannot trump while holding led suit');
assert.deepStrictEqual(G.legalCards(r, 1), ['KH']);
r.hands[1] = [c('7S'), c('8D')];
assert.deepStrictEqual(G.legalCards(r, 1).sort(), ['7S', '8D'], 'no led suit -> any card');
console.log('✔ follow-suit checks passed');

// ---------- 2. Full games over sockets ----------
const PORT = 3999;
const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
  env: { ...process.env, PORT, TRICK_PAUSE_MS: '0', TRUMP_TIME_MS: process.env.TRUMP_TIME_MS || '120000' },
  stdio: ['ignore', 'pipe', 'inherit'],
});
const ROUNDS = 6;

srv.stdout.once('data', async () => {
  const url = `http://localhost:${PORT}`;
  const bots = [0, 1, 2, 3].map((i) => ({ i, s: io(url, { forceNew: true }), st: null }));
  const errors = [];
  bots.forEach((b) => {
    b.s.on('state', (st) => (b.st = st));
    b.s.on('errorMsg', (m) => errors.push(`bot${b.i}: ${m}`));
  });
  const wait = (ms) => new Promise((res) => setTimeout(res, ms));
  const until = async (fn, what, ms = 5000) => {
    const t0 = Date.now();
    while (!fn()) { if (Date.now() - t0 > ms) throw new Error('Timed out waiting for ' + what); await wait(5); }
  };

  bots[0].s.emit('createRoom', { name: 'Asha', token: 't0' });
  await until(() => bots[0].st, 'room');
  const code = bots[0].st.code;
  for (const b of bots.slice(1)) b.s.emit('joinRoom', { code, name: 'Bot' + b.i, token: 't' + b.i });
  await until(() => bots.every((b) => b.st && b.st.seats.every(Boolean)), 'all seated');

  // A 5th player must be refused
  const extra = io(url, { forceNew: true });
  const refused = new Promise((res) => extra.on('errorMsg', res));
  extra.emit('joinRoom', { code, name: 'Extra', token: 'tx' });
  assert.match(await refused, /full/);
  extra.close();

  bots[0].s.emit('startGame');
  let chooserPrev = null;
  const expectScore = { team: null, points: 0 };

  for (let round = 1; round <= ROUNDS; round++) {
    await until(() => bots.every((b) => b.st.roundNo === round && b.st.phase === 'choosingTrump'), 'trump phase');
    const ch = bots[0].st.chooser;
    if (chooserPrev !== null) assert.strictEqual(ch, (chooserPrev + 1) % 4, 'chooser passes to the left');
    chooserPrev = ch;
    // Nobody sees more than 4 cards before trump; only chooser gets blind cards
    bots.forEach((b) => {
      assert.strictEqual(b.st.hand.length, 4);
      assert.strictEqual(b.st.blindCount, b.i === ch ? 4 : 0);
      assert.ok(b.st.handCounts.every((n) => n === 4));
    });
    // Alternate open choice and blind choice
    if (round % 2) bots[ch].s.emit('chooseTrump', bots[ch].st.hand[0].s);
    else bots[ch].s.emit('chooseBlind', 2);
    await until(() => bots.every((b) => b.st.phase === 'playing' && b.st.hand.length === 8), 'reveal 8');

    const seen = new Set();
    while (bots[0].st.phase === 'playing' || bots[0].st.phase === 'choosingTrump') {
      const turn = bots[0].st.turn;
      if (turn === null) { await wait(5); continue; }
      const b = bots[turn];
      await until(() => b.st.turn === turn && b.st.legal.length, 'legal list');
      const st = b.st;
      // Sanity: legal list obeys follow-suit
      if (st.trick.length) {
        const led = st.trick[0].card.s;
        const has = st.hand.some((x) => x.s === led);
        assert.ok(st.legal.every((id) => !has || id.endsWith(led)), 'server legal list follows suit');
      }
      // Occasionally try an illegal card first; server must reject it
      const illegal = st.hand.find((x) => !st.legal.includes(x.id));
      if (illegal && Math.random() < 0.3) {
        const before = errors.length;
        b.s.emit('playCard', illegal.id);
        await until(() => errors.length > before, 'illegal rejection');
      }
      const pick = st.legal[Math.floor(Math.random() * st.legal.length)];
      assert.ok(!seen.has(pick), 'card played twice');
      seen.add(pick);
      const played = bots[0].st.handsPlayed * 4 + bots[0].st.trick.length;
      b.s.emit('playCard', pick);
      await until(() => {
        const s0 = bots[0].st;
        return s0.phase === 'roundOver' || s0.handsPlayed * 4 + s0.trick.length > played;
      }, 'card to land');
    }
    await until(() => bots.every((b) => b.st.phase === 'roundOver'), 'round over');
    const st = bots[0].st;
    const tw = st.result.tricksWon;
    assert.strictEqual(seen.size, (tw[0] + tw[1]) * 4, 'no card played twice');
    // Round must stop exactly when one team reaches its target
    const made5 = tw[st.chooserTeam] === 5 && tw[1 - st.chooserTeam] < 4;
    const made4 = tw[1 - st.chooserTeam] === 4 && tw[st.chooserTeam] < 5;
    assert.ok(made5 || made4, 'round ended right when decided: ' + tw);
    const winner = made5 ? st.chooserTeam : 1 - st.chooserTeam;
    assert.strictEqual(st.result.winnerTeam, winner);
    G.applyScore(expectScore, winner);
    assert.deepStrictEqual({ team: st.score.team, points: st.score.points }, expectScore, 'score matches rules');
    console.log(`  round ${round}: chooser seat ${ch + 1} (${['A', 'B'][st.chooserTeam]}), trump ${st.trump} via ${st.trumpMethod}, hands A ${tw[0]} – B ${tw[1]} → ${['Team A', 'Team B'][winner]} wins; points: ${st.score.points ? ['A', 'B'][st.score.team] + ' ' + st.score.points : '0'}`);
    bots[1].s.emit('nextRound');
  }

  // Reconnect: bot 2 drops and comes back with the same token, keeps seat and cards
  await until(() => bots[0].st.phase === 'choosingTrump', 'next round');
  const handBefore = bots[2].st.hand.map((x) => x.id).join();
  bots[2].s.close();
  await until(() => bots[0].st.seats[2].connected === false, 'offline flag');
  const back = io(url, { forceNew: true });
  let stBack = null; back.on('state', (s) => (stBack = s));
  back.emit('joinRoom', { code, name: '', token: 't2' });
  await until(() => stBack, 'rejoin');
  assert.strictEqual(stBack.mySeat, 2);
  assert.strictEqual(stBack.hand.map((x) => x.id).join(), handBefore);
  console.log('✔ reconnect keeps seat and cards');

  const realErrors = errors.filter((e) => !/same suit/.test(e));
  assert.deepStrictEqual(realErrors, [], 'unexpected errors');
  console.log(`✔ ${ROUNDS} full rounds played; illegal plays rejected ${errors.length} times`);
  back.close(); bots.forEach((b) => b.s.close()); srv.kill();
  process.exit(0);
});

setTimeout(() => { console.error('Test timed out'); srv.kill(); process.exit(1); }, 60000);
