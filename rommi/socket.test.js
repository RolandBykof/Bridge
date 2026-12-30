'use strict';
// Rommin palvelin oikeilla Socket.IO-yhteyksillä: pöytä, robotit ja koko peli.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { Server } = require('socket.io');
const { io: connect } = require('socket.io-client');
const rommi = require('./socket.js');
const Y = require('../public/korttipelit/yhdistelmat.js');
const { OPTIONS } = require('./game.js');

async function startServer() {
    const server = http.createServer();
    const io = new Server(server);
    const saveDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rommi-tallennus-'));
    const handle = rommi.attach(io, { robotDelayMs: 1, saveDir });
    await new Promise(resolve => server.listen(0, resolve));
    return {
        url: `http://localhost:${server.address().port}/rommi`,
        async close() {
            handle.close();
            io.close();
            await new Promise(resolve => server.close(resolve));
        }
    };
}

function client(url) {
    const socket = connect(url, { transports: ['websocket'], forceNew: true });
    const c = { socket, state: null, events: [], errors: [] };
    socket.on('state', s => { c.state = s; });
    socket.on('game-event', e => c.events.push(e));
    socket.on('action-error', e => c.errors.push(e.text));
    return c;
}

async function until(check, what, ms = 30000) {
    const start = Date.now();
    while (Date.now() - start < ms) {
        const value = check();
        if (value) return value;
        await new Promise(r => setTimeout(r, 3));
    }
    throw new Error(`Aikakatkaisu: ${what}`);
}

test('3–6 pelaajaa, virheet englanniksi, ja peli pelataan loppuun robotteja vastaan', { timeout: 180000 }, async () => {
    const srv = await startServer();
    let anna = null;
    try {
        anna = client(srv.url);
        anna.socket.emit('create-table', { name: 'Anna' });
        await until(() => anna.state, 'pöytä');
        anna.socket.emit('add-robot');
        anna.socket.emit('start-game');
        await until(() => anna.errors.length === 1, 'liian vähän pelaajia');
        assert.match(anna.errors[0], /needs 3 players/);
        for (let i = 0; i < 5; i++) anna.socket.emit('add-robot');
        await until(() => anna.errors.length === 2, 'täynnä');
        assert.match(anna.errors[1], /full, 6\/6/);

        anna.socket.emit('start-game');
        await until(() => anna.state.game, 'peli alkaa');
        assert.strictEqual(anna.state.game.hand.length, 6, 'kuudella pelaajalla 6 korttia');

        // Ihminen: nostaa pakasta, pöytää minkä voi ja heittää suurimman hukan.
        let last = null;
        for (let i = 0; i < 200000; i++) {
            const g = anna.state.game;
            if (g.phase === 'over') break;
            const acts = g.allowedActions;
            const key = `${g.round}:${g.moves}`;
            if (key === last || acts.length === 0) {
                await new Promise(r => setTimeout(r, 2));
                continue;
            }
            last = key;
            if (acts.includes('next-round')) {
                anna.socket.emit('next-round');
            } else if (acts.includes('draw') || acts.includes('take-discard')) {
                anna.socket.emit(acts.includes('draw') ? 'draw' : 'take-discard');
            } else {
                const best = Y.bestArrangement(g.hand, OPTIONS);
                if (best.melds.length) {
                    anna.socket.emit('meld', { cardIds: best.melds[0].map(Y.cardId) });
                } else {
                    const card = g.hand.find(c => Y.cardId(c) !== g.drawnFromDiscard) || g.hand[0];
                    anna.socket.emit('discard', { cardId: Y.cardId(card) });
                }
            }
            await until(() => anna.state.game.moves !== g.moves || anna.state.game.round !== g.round
                || anna.state.game.phase === 'over', 'siirto', 15000).catch(err => {
                const now = anna.state.game;
                throw new Error(`Aikakatkaisu: siirto: ${JSON.stringify({ phase: now.phase, acts: now.allowedActions, current: now.currentId, me: anna.state.you.id, stock: now.stockCount, discard: now.discardCount, hand: now.hand.length, errors: anna.errors.slice(-3) })}`);
            });
        }
        assert.strictEqual(anna.state.game.phase, 'over');
        assert.ok(anna.events.some(e => e.type === 'over'));
        assert.deepStrictEqual(anna.errors.slice(2), [], 'ei virheitä pelin aikana');
    } finally {
        // Yhteys suljetaan aina, muuten palvelimen sulkeminen jää odottamaan sitä.
        if (anna) anna.socket.close();
        await srv.close();
    }
});

test('asetukset: oletus, muutos odotushuoneessa ja esto kesken pelin', { timeout: 60000 }, async () => {
    const srv = await startServer();
    let anna = null;
    try {
        anna = client(srv.url);
        anna.socket.emit('create-table', { name: 'Anna' });
        await until(() => anna.state, 'pöytä');
        assert.deepStrictEqual(anna.state.table.settings, { layOffOthers: true }, 'oletus: saa lisätä toisten yhdistelmiin');

        anna.socket.emit('set-settings', { settings: { layOffOthers: false } });
        await until(() => anna.state.table.settings.layOffOthers === false, 'asetuksen muutos');
        assert.ok(anna.events.some(e => e.type === 'settings-changed' && e.settings.layOffOthers === false));

        anna.socket.emit('add-robot');
        anna.socket.emit('add-robot');
        await until(() => anna.state.table.seatedCount === 3, 'robotit');
        anna.socket.emit('start-game');
        await until(() => anna.state.game, 'peli alkaa');
        assert.strictEqual(anna.state.game.settings.layOffOthers, false);
        const start = anna.events.find(e => e.type === 'start');
        assert.deepStrictEqual(start.settings, { layOffOthers: false });

        const before = anna.errors.length;
        anna.socket.emit('set-settings', { settings: { layOffOthers: true } });
        await until(() => anna.errors.length > before, 'esto kesken pelin');
        assert.match(anna.errors[anna.errors.length - 1], /only in the lobby/);
        assert.strictEqual(anna.state.table.settings.layOffOthers, false);
    } finally {
        if (anna) anna.socket.close();
        await srv.close();
    }
});