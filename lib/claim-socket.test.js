'use strict';
// Claim oikeaa palvelinta (server.js) vastaan pelinviennin harjoituksessa:
// ihminen on pelinviejä ja robotit puolustavat. Testitila (TEST_MODE=1)
// lyhentää odotukset. Ks. suunnitelmat/claim.html.
const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { io: connect } = require('socket.io-client');

const SERVER = path.join(__dirname, '..', 'server.js');
const SUITS = ['spades', 'hearts', 'diamonds', 'clubs'];

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

let serverProcess;
let url;

test.before(async () => {
  const port = await freePort();
  url = `http://localhost:${port}`;
  serverProcess = spawn(process.execPath, [SERVER], {
    env: { ...process.env, PORT: String(port), TEST_MODE: '1' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Palvelin ei käynnistynyt')), 15000);
    serverProcess.stdout.on('data', (chunk) => {
      if (String(chunk).includes('running on port')) {
        clearTimeout(timer);
        resolve();
      }
    });
    serverProcess.once('exit', (code) => reject(new Error(`Palvelin pysähtyi: ${code}`)));
  });
});

test.after(() => {
  if (serverProcess) serverProcess.kill();
});

function client() {
  const socket = connect(url, { transports: ['websocket'], forceNew: true });
  const c = { socket, events: [] };
  socket.onAny((event, data) => c.events.push({ event, data }));
  c.find = (event, from = 0) => c.events.slice(from).find(e => e.event === event);
  c.wait = (event, what = event, ms = 15000, from = 0) => until(() => c.find(event, from), what, ms);
  c.close = () => socket.close();
  return c;
}

async function until(check, what, ms = 15000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    const value = check();
    if (value) return value;
    await new Promise(r => setTimeout(r, 20));
  }
  throw new Error(`Aikakatkaisu: ${what}`);
}

// Harjoituspöytä etelästä: etelä pelinviejä, pohjoinen lepääjä, robotit puolustavat.
async function startPractice() {
  const c = client();
  c.socket.emit('createTable', { playerName: 'Pelinvieja', position: 'south', gameMode: 'declarerPractice', practiceType: 'major-game' });
  c.code = (await c.wait('tableCreated', 'pöydän luonti')).data.tableCode;
  c.socket.emit('startGame', { tableCode: c.code });
  await c.wait('biddingComplete', 'sopimus');
  return c;
}

// Pelin tila selaimen viesteistä: kädet, vuoro ja kesken oleva tikki.
function tableView(c) {
  const hands = {};
  let currentPlayer = null;
  let trick = [];
  let completed = 0;
  for (const { event, data } of c.events) {
    if (event === 'yourCards') hands[data.position] = JSON.parse(JSON.stringify(data.cards));
    if (event === 'dummyRevealed') hands[data.dummyPosition] = JSON.parse(JSON.stringify(data.dummyCards));
    if (event === 'biddingComplete') currentPlayer = data.currentPlayer;
    if (event === 'cardPlayed') {
      trick = data.currentTrick;
      const hand = hands[data.position];
      if (hand) hand[data.suit] = hand[data.suit].filter(card => card !== data.card);
      currentPlayer = null;
    }
    if (event === 'nextPlayer') currentPlayer = data.currentPlayer;
    if (event === 'trickComplete') {
      trick = [];
      completed++;
      currentPlayer = data.nextPlayer;
    }
  }
  return { hands, currentPlayer, trick, completed };
}

function legalCard(hand, trick) {
  const led = trick.length > 0 ? trick[0].suit : null;
  const suit = led && hand[led] && hand[led].length > 0 ? led : SUITS.find(s => hand[s] && hand[s].length > 0);
  return { suit, card: hand[suit][0] };
}

// Pelaa pelinviejän ja lepääjän kortit, kunnes vähintään `tricks` tikkiä on
// pelattu ja pelinviejäpuoli on lähdössä. Kun robottipuolustaja on lähdössä,
// se pelaa testitilassa heti, joten tikkien väli on silloin liian lyhyt.
async function playTricks(c, tricks) {
  const played = new Set();
  await until(() => {
    const view = tableView(c);
    const declarerLeads = view.currentPlayer === 'south' || view.currentPlayer === 'north';
    if (view.completed >= tricks && view.trick.length === 0 && declarerLeads) return true;
    if (c.find('gameOver')) throw new Error('jako päättyi ennen vaatimusta');
    const mover = view.currentPlayer;
    if ((mover === 'south' || mover === 'north') && view.hands[mover]) {
      const key = `${view.completed}:${view.trick.length}`;
      if (!played.has(key)) {
        played.add(key);
        const { suit, card } = legalCard(view.hands[mover], view.trick);
        c.socket.emit('playCard', { tableCode: c.code, position: mover, suit, card });
      }
    }
    return false;
  }, `${tricks} tikkiä`, 30000);
}

test('vaatimus kesken tikin ja muulta kuin pelinviejältä hylätään', async () => {
  const c = await startPractice();
  const other = client();
  try {
    await c.wait('cardPlayed', 'avauslähtö', 20000);
    const from = c.events.length;
    c.socket.emit('makeClaim', { tableCode: c.code, tricks: 5 });
    const error = await c.wait('error', 'virhe kesken tikin', 5000, from);
    assert.strictEqual(error.data.message, 'You can claim when the trick is complete.');

    other.socket.emit('makeClaim', { tableCode: c.code, tricks: 5 });
    const notDeclarer = await other.wait('error', 'virhe muulle');
    assert.strictEqual(notDeclarer.data.message, 'Only the declarer can claim.');
  } finally {
    c.close();
    other.close();
  }
});

test('luovutus (0 tikkiä) päättää jaon heti', async () => {
  const c = await startPractice();
  try {
    await playTricks(c, 1);
    const remaining = 13 - tableView(c).completed;
    const from = c.events.length;
    c.socket.emit('makeClaim', { tableCode: c.code, tricks: 0 });
    const made = (await c.wait('claimMade', 'vaatimus', 5000, from)).data.claim;
    assert.strictEqual(made.concession, true);
    assert.strictEqual(made.remaining, remaining);
    assert.strictEqual(made.declarer, 'south');

    const over = (await c.wait('gameOver', 'jaon loppu', 15000, from)).data;
    assert.strictEqual(over.tricks.ns + over.tricks.ew, 13);
    assert.strictEqual(over.claim.tricks, 0);
    assert.strictEqual(over.claim.remaining, remaining);
    assert.strictEqual(over.practice.actualTricks, over.tricks.ns);
    assert.strictEqual(c.find('claimResponse', from), undefined, 'luovutusta ei tarvitse hyväksyä');
  } finally {
    c.close();
  }
});

test('robotit tarkistavat vaatimuksen; hylkäyksen jälkeen peli jatkuu', async () => {
  const c = await startPractice();
  try {
    await playTricks(c, 1);
    const remaining = 13 - tableView(c).completed;
    const from = c.events.length;
    // Kaikki jäljellä olevat on harjoitusjaossa lähes aina liikaa.
    c.socket.emit('makeClaim', { tableCode: c.code, tricks: remaining });
    await c.wait('claimMade', 'vaatimus', 5000, from);
    const outcome = await until(() => c.find('claimRejected', from) || c.find('gameOver', from), 'vastaus', 15000);
    const responses = c.events.slice(from).filter(e => e.event === 'claimResponse');
    assert.ok(responses.length >= 1);
    assert.ok(responses.every(e => e.data.robot === true));

    if (outcome.event === 'gameOver') {
      // Harvinainen jako, jossa kaikki tikit saa parhaalla pelillä.
      assert.strictEqual(outcome.data.claim.tricks, remaining);
      return;
    }
    assert.strictEqual(outcome.data.by === 'east' || outcome.data.by === 'west', true);
    assert.ok(Number.isInteger(outcome.data.defenceTricks) && outcome.data.defenceTricks > 0,
      'harjoituksessa kerrotaan puolustuksen tikit');

    // Uusi vaatimus vasta seuraavan tikin jälkeen.
    const again = c.events.length;
    c.socket.emit('makeClaim', { tableCode: c.code, tricks: remaining });
    const error = await c.wait('error', 'esto', 5000, again);
    assert.match(error.data.message, /after the next trick/);

    // Peli jatkuu: seuraava tikki voidaan pelata loppuun.
    await playTricks(c, 14 - remaining);
  } finally {
    c.close();
  }
});

test('pelinviejä voi perua vaatimuksen ennen vastauksia', async () => {
  const c = await startPractice();
  try {
    await playTricks(c, 1);
    const remaining = 13 - tableView(c).completed;
    const from = c.events.length;
    c.socket.emit('makeClaim', { tableCode: c.code, tricks: remaining });
    const made = (await c.wait('claimMade', 'vaatimus', 5000, from)).data.claim;
    c.socket.emit('withdrawClaim', { tableCode: c.code, claimId: made.id });
    const outcome = await until(() => c.find('claimWithdrawn', from) || c.find('claimRejected', from) ||
      c.find('gameOver', from), 'peruminen', 10000);
    if (outcome.event !== 'claimWithdrawn') return;   // robotit ehtivät ensin
    assert.strictEqual(outcome.data.reason, 'withdrawn');
    await playTricks(c, 14 - remaining);
  } finally {
    c.close();
  }
});
