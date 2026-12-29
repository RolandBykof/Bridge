'use strict';
// Ginirommin palvelin oikeilla Socket.IO-yhteyksillä: pöytä, robotti ja koko peli.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { Server } = require('socket.io');
const { io: connect } = require('socket.io-client');
const ginirommi = require('./socket.js');
const robotti = require('./robotti.js');
const Y = require('../public/korttipelit/yhdistelmat.js');

async function startServer() {
    const server = http.createServer();
    const io = new Server(server);
    const saveDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ginirommi-tallennus-'));
    const handle = ginirommi.attach(io, { robotDelayMs: 1, saveDir });
    await new Promise(resolve => server.listen(0, resolve));
    return {
        url: `http://localhost:${server.address().port}/ginirommi`,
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

async function until(check, what, ms = 20000) {
    const start = Date.now();
    while (Date.now() - start < ms) {
        const value = check();
        if (value) return value;
        await new Promise(r => setTimeout(r, 3));
    }
    throw new Error(`Aikakatkaisu: ${what}`);
}

test('pöydässä tasan 2 pelaajaa, virheet englanniksi, ja peli pelataan loppuun', { timeout: 180000 }, async () => {
    const srv = await startServer();
    let anna = null;
    try {
        anna = client(srv.url);
        anna.socket.emit('create-table', { name: 'Anna' });
        await until(() => anna.state, 'pöytä');
        anna.socket.emit('start-game');
        await until(() => anna.errors.length === 1, 'liian vähän pelaajia');
        assert.match(anna.errors[0], /needs 2 players/);
        anna.socket.emit('add-robot');
        anna.socket.emit('add-robot');
        await until(() => anna.errors.length === 2, 'täynnä');
        assert.match(anna.errors[1], /full, 2\/2/);

        anna.socket.emit('start-game');
        await until(() => anna.state.game, 'peli alkaa');
        assert.strictEqual(anna.state.game.hand.length, 10);

        // Ihminen pelaa robotin tavoin, mutta ohittaa aina käännetyn kortin.
        let last = -1;
        for (let i = 0; i < 100000; i++) {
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
            } else if (acts.includes('pass')) {
                anna.socket.emit('pass');
            } else if (acts.includes('draw')) {
                anna.socket.emit('draw');
            } else {
                const best = robotti.bestDiscard(g.hand, g.drawnFromDiscard);
                anna.socket.emit(acts.includes('knock') && best.points <= 10 ? 'knock' : 'discard', { cardId: Y.cardId(best.card) });
            }
            await until(() => anna.state.game.moves !== g.moves || anna.state.game.round !== g.round
                || anna.state.game.phase === 'over', 'siirto');
        }
        assert.strictEqual(anna.state.game.phase, 'over');
        const over = anna.events.find(e => e.type === 'over');
        assert.ok(over && over.finals.length === 2);
        assert.deepStrictEqual(anna.errors.slice(2), [], 'ei virheitä pelin aikana');
        // Pakasta nostetun kortin näkee vain nostaja.
        const robotDraw = anna.events.find(e => e.type === 'draw-stock' && e.name !== 'Anna');
        if (robotDraw) assert.strictEqual(robotDraw.card, null);
    } finally {
        // Yhteys suljetaan aina, muuten palvelimen sulkeminen jää odottamaan sitä.
        if (anna) anna.socket.close();
        await srv.close();
    }
});
