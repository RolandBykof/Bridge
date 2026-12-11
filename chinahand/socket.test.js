'use strict';
// China handin palvelintestit oikeilla Socket.IO-yhteyksillä.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { Server } = require('socket.io');
const { io: connect } = require('socket.io-client');
const chinahand = require('./socket.js');
const robotti = require('./robotti.js');

async function startServer() {
    const server = http.createServer();
    const io = new Server(server);
    const handle = chinahand.attach(io, { robotDelayMs: 2 });
    await new Promise(resolve => server.listen(0, resolve));
    return {
        url: `http://localhost:${server.address().port}/chinahand`,
        handle,
        async close() {
            openClients.splice(0).forEach(c => c.socket.close());
            handle.close();
            io.close();
            await new Promise(resolve => server.close(resolve));
        }
    };
}

const openClients = [];

function client(url) {
    const socket = connect(url, { transports: ['websocket'], forceNew: true });
    const c = { socket, state: null, events: [], errors: [] };
    openClients.push(c);
    socket.on('state', s => { c.state = s; });
    socket.on('game-event', e => c.events.push(e));
    socket.on('action-error', e => c.errors.push(e.text));
    return c;
}

async function until(check, what, ms = 5000) {
    const start = Date.now();
    while (Date.now() - start < ms) {
        const value = check();
        if (value) return value;
        await new Promise(r => setTimeout(r, 5));
    }
    throw new Error(`Aikakatkaisu: ${what}`);
}

test('alkuvaihto, robottien valmius ja peli robotteja vastaan loppuun', async () => {
    const srv = await startServer();
    try {
        const kalle = client(srv.url);
        kalle.socket.emit('create-table', { name: 'Kalle' });
        await until(() => kalle.state, 'pöydän luonti');
        kalle.socket.emit('add-robot');
        kalle.socket.emit('add-robot');
        await until(() => kalle.state.table.seatedCount === 3, 'robotit');
        kalle.socket.emit('start-game');
        await until(() => kalle.state.game && kalle.state.game.phase === 'setup', 'alkuvaihto');

        // Muiden yläkortit eivät näy alkuvaihdossa, omat näkyvät.
        const me = kalle.state.you.id;
        await until(() => kalle.state.game.readyIds.length === 2, 'robotit valmiina');
        for (const p of kalle.state.game.players) {
            if (p.id === me) assert.strictEqual(p.top.length, 3);
            else assert.strictEqual(p.top.length, 0);
        }

        // Vaihto: muut eivät saa tapahtumaa, itse saa.
        const g = kalle.state.game;
        kalle.socket.emit('swap-setup', { handCardId: `${g.hand[0].suit}-${g.hand[0].rank}`, topCardId: `${g.myTop[0].suit}-${g.myTop[0].rank}` });
        await until(() => kalle.events.some(e => e.type === 'setup-swap'), 'vaihto');

        kalle.socket.emit('ready');
        await until(() => kalle.state.game.phase === 'play', 'peli alkoi');
        assert.ok(kalle.events.some(e => e.type === 'begin'));
        for (const p of kalle.state.game.players) assert.strictEqual(p.top.length, 3);

        // Kalle pelaa robotin päätöksillä, kunnes peli päättyy. Jokaiseen
        // uuteen tilaan vastataan korkeintaan kerran.
        let answered = null;
        await until(() => {
            const state = kalle.state;
            const view = state.game;
            if (view.phase === 'over') return true;
            if (state !== answered && view.currentId === me && view.allowedActions.length) {
                answered = state;
                const d = robotti.decideTurn(view, Math.random);
                kalle.socket.emit(d.action, d.cardIds ? { cardIds: d.cardIds } : {});
            }
            return false;
        }, 'peli päättyy', 60000);
        assert.ok(kalle.events.some(e => e.type === 'over'));
        assert.deepStrictEqual(kalle.errors, []);
    } finally {
        await srv.close();
    }
});

test('muiden nostamia kortteja ei paljasteta', async () => {
    const srv = await startServer();
    try {
        const kalle = client(srv.url);
        kalle.socket.emit('create-table', { name: 'Kalle' });
        await until(() => kalle.state, 'pöydän luonti');
        const liisa = client(srv.url);
        liisa.socket.emit('join-table', { code: kalle.state.table.code, name: 'Liisa' });
        await until(() => liisa.state, 'liittyminen');
        kalle.socket.emit('start-game');
        await until(() => kalle.state.game && liisa.state.game, 'alkuvaihto');
        kalle.socket.emit('ready');
        liisa.socket.emit('ready');
        await until(() => kalle.state.game.phase === 'play' && liisa.state.game.phase === 'play', 'peli alkoi');

        const starter = kalle.state.game.currentId === kalle.state.you.id ? kalle : liisa;
        const other = starter === kalle ? liisa : kalle;
        const view = starter.state.game;
        const card = view.hand.find(c => c.rank === view.mustPlayRank) || view.hand[0];
        starter.socket.emit('play', { cardIds: [`${card.suit}-${card.rank}`] });
        await until(() => other.events.some(e => e.type === 'play'), 'lyönti');
        const mine = starter.events.find(e => e.type === 'play');
        const theirs = other.events.find(e => e.type === 'play');
        assert.strictEqual(mine.drawn.length, mine.drew);
        assert.deepStrictEqual(theirs.drawn, []);
        assert.ok(other.state.game.hand.every(c => !starter.state.game.hand.some(s => s.suit === c.suit && s.rank === c.rank)));
    } finally {
        await srv.close();
    }
});
