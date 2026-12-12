'use strict';
// Puhe korttipelien pöydissä (ks. puhe.html). Testataan Musta Maijan kautta;
// kaikki viisi korttipeliä käyttävät samaa attachTableVoice-funktiota.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { Server } = require('socket.io');
const { io: connect } = require('socket.io-client');
const maija = require('../maija/socket.js');

async function startServer() {
    const server = http.createServer();
    const io = new Server(server);
    const handle = maija.attach(io, { robotDelayMs: 5 });
    await new Promise(resolve => server.listen(0, resolve));
    return {
        url: `http://localhost:${server.address().port}/maija`,
        async close() {
            handle.close();
            io.close();
            await new Promise(resolve => server.close(resolve));
        }
    };
}

function client(url) {
    const socket = connect(url, { transports: ['websocket'], forceNew: true });
    const c = { socket, state: null, joined: null, peers: null, unavailable: 0, signals: [], left: [], replaced: false };
    socket.on('state', s => { c.state = s; });
    socket.on('joined', d => { c.joined = d; });
    socket.on('replaced', () => { c.replaced = true; });
    socket.on('voice-peers', d => { c.peers = d; });
    socket.on('voice-unavailable', () => { c.unavailable++; });
    socket.on('voice-signal', d => c.signals.push(d));
    socket.on('voice-left', d => c.left.push(d.id));
    return c;
}

async function until(check, what, ms = 3000) {
    const start = Date.now();
    while (Date.now() - start < ms) {
        const value = check();
        if (value) return value;
        await new Promise(r => setTimeout(r, 5));
    }
    throw new Error(`Aikakatkaisu: ${what}`);
}

const pause = ms => new Promise(r => setTimeout(r, ms));

async function joinVoice(c) {
    c.peers = null;
    c.socket.emit('voice-join');
    await until(() => c.peers, 'voice-peers');
    return c.peers.peers;
}

test('pöydän ihmiset puhuvat keskenään, robotit ja ulkopuoliset eivät ole mukana', async () => {
    const srv = await startServer();
    const clients = [];
    try {
        const kalle = client(srv.url);
        clients.push(kalle);
        kalle.socket.emit('create-table', { name: 'Kalle' });
        await until(() => kalle.state, 'pöytä');
        const code = kalle.state.table.code;
        kalle.socket.emit('add-robot');
        await until(() => kalle.state.members.length === 2, 'robotti');

        const liisa = client(srv.url);
        clients.push(liisa);
        liisa.socket.emit('join-table', { code, name: 'Liisa' });
        await until(() => liisa.state, 'liittyminen');

        const ulkopuolinen = client(srv.url);
        clients.push(ulkopuolinen);
        await until(() => ulkopuolinen.socket.connected, 'yhteys');

        assert.deepStrictEqual(await joinVoice(kalle), []);
        assert.deepStrictEqual(await joinVoice(liisa), [{ id: kalle.socket.id, name: 'Kalle', micOn: false }]);

        // Pöydän ulkopuolinen ei pääse puheeseen eikä voi lähettää viestejä.
        ulkopuolinen.socket.emit('voice-join');
        await until(() => ulkopuolinen.unavailable === 1, 'voice-unavailable');
        ulkopuolinen.socket.emit('voice-signal', { to: kalle.socket.id, description: { type: 'offer', sdp: 'x' } });

        liisa.socket.emit('voice-signal', { to: kalle.socket.id, description: { type: 'offer', sdp: 'v=0' } });
        await until(() => kalle.signals.length === 1, 'tarjous');
        await pause(50);
        assert.strictEqual(kalle.signals.length, 1);
        assert.strictEqual(kalle.signals[0].from, liisa.socket.id);
        assert.strictEqual(kalle.signals[0].name, 'Liisa');
    } finally {
        clients.forEach(c => c.socket.disconnect());
        await srv.close();
    }
});

test('voice-left: poistuminen pöydästä, katkeaminen ja avaus toisessa ikkunassa', async () => {
    const srv = await startServer();
    const clients = [];
    try {
        const kalle = client(srv.url);
        clients.push(kalle);
        kalle.socket.emit('create-table', { name: 'Kalle' });
        await until(() => kalle.state, 'pöytä');
        const code = kalle.state.table.code;

        const join = async (name, extra = {}) => {
            const c = client(srv.url);
            clients.push(c);
            c.socket.emit('join-table', { code, name, ...extra });
            await until(() => c.state, `liittyminen ${name}`);
            return c;
        };
        const liisa = await join('Liisa');
        const pekka = await join('Pekka');
        await joinVoice(kalle);
        await joinVoice(liisa);
        await joinVoice(pekka);

        // Poistuminen pöydästä (odotushuoneessa).
        const liisaId = liisa.socket.id;
        liisa.socket.emit('leave-table');
        await until(() => kalle.left.includes(liisaId) && pekka.left.includes(liisaId), 'leave-table');

        // Sama pelaaja avaa pöydän uudessa ikkunassa: vanha yhteys pois puheesta.
        const pekkaOld = pekka.socket.id;
        const pekka2 = await join('Pekka', { token: pekka.joined.token });
        await until(() => pekka.replaced && kalle.left.includes(pekkaOld), 'replaced');
        // Uusi yhteys voi liittyä puheeseen.
        assert.deepStrictEqual((await joinVoice(pekka2)).map(p => p.name), ['Kalle']);

        // Katkeaminen.
        const pekka2Id = pekka2.socket.id;
        pekka2.socket.disconnect();
        await until(() => kalle.left.includes(pekka2Id), 'katkeaminen');
    } finally {
        clients.forEach(c => c.socket.disconnect());
        await srv.close();
    }
});
