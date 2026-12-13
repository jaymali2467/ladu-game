// One scripted human + 3 server bots play several rounds. Run: node test/bots.js
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const { io } = require('socket.io-client');

const PORT = 3996;
const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
  env: { ...process.env, PORT, TRICK_PAUSE_MS: '0', BOT_DELAY_MS: '5' },
  stdio: ['ignore', 'pipe', 'inherit'],
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

srv.stdout.once('data', async () => {
  const s = io(`http://localhost:${PORT}`, { forceNew: true });
  let st = null; const errors = [];
  s.on('state', (x) => (st = x));
  s.on('errorMsg', (m) => errors.push(m));
  const until = async (fn, what, ms = 8000) => {
    const t0 = Date.now();
    while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timeout: ' + what); await wait(5); }
  };
  s.emit('createRoom', { name: 'Jay', token: 'me' });
  await until(() => st, 'room');
  for (let i = 0; i < 3; i++) s.emit('addBot');
  await until(() => st.seats.every(Boolean), 'bots seated');
  assert.strictEqual(st.seats.filter((p) => p.bot).length, 3);
  s.emit('startGame');

  for (let round = 1; round <= 20; round++) {
    await until(() => st.roundNo === round && st.phase !== 'lobby', 'round start');
    while (st.phase !== 'roundOver') {
      if (st.phase === 'laduWindow' && !st.passed[st.mySeat]) { s.emit('passLadu'); await until(() => st.passed[st.mySeat] || st.phase !== 'laduWindow', 'pass'); }
      if (st.phase === 'choosingTrump' && st.chooser === st.mySeat) s.emit('chooseTrump', st.hand[0].s);
      if (st.phase === 'playing' && st.turn === st.mySeat && st.legal.length) {
        const before = st.handsPlayed * 4 + st.trick.length;
        s.emit('playCard', st.legal[0]);
        await until(() => st.phase === 'roundOver' || st.handsPlayed * 4 + st.trick.length !== before, 'my card');
      }
      await wait(5);
    }
    const tw = st.result.tricksWon;
    if (st.result.mode === 'ladu') { console.log(`  round ${round}: a bot called LADU → ${st.result.success ? 'made it' : 'lost'}`); s.emit('nextRound'); continue; }
    assert.ok(tw[st.chooserTeam] === 5 || tw[1 - st.chooserTeam] === 4, 'stops when decided');
    console.log(`  round ${round}: picker seat ${st.chooser + 1}${st.seats[st.chooser].bot ? ' (bot)' : ' (me)'}, trump ${st.trump}, hands ${tw[0]}–${tw[1]}`);
    s.emit('nextRound');
  }
  assert.deepStrictEqual(errors, []);
  console.log('✔ 3 bots + 1 player completed 20 rounds with no errors');
  s.close(); srv.kill(); process.exit(0);
});
setTimeout(() => { console.error('timed out'); srv.kill(); process.exit(1); }, 90000);
