'use strict';
// Puhetestin palvelin oikeilla Socket.IO-yhteyksillä: huone, enimmäismäärä ja
// puheviestien välitys (WebRTC:tä itseään ei testata Nodessa).
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { Server } = require('socket.io');
const { io: connect } = require('socket.io-client');
const puhetesti = require('./socket.js');

async function startServer() {
    const server = http.createServer();
    const io = new Server(server);
    const logLines = [];
    const handle = puhetesti.attach(io, { log: line => logLines.push(line) });
    await new Promise(resolve => server.listen(0, resolve));
    return {
        url: `http://localhost:${server.address().port}/puhetesti`,
        handle,
        logLines,
        async close() {
            io.close();
            await new Promise(resolve => server.close(resolve));
        }
    };
}

function client(url) {
    const socket = connect(url, { transports: ['websocket'], forceNew: true });
    const c = { socket, joined: null, error: null, members: null, peers: null, signals: [], mics: [], left: [] };
    socket.on('test-joined', d => { c.joined = d; });
    socket.on('test-error', e => { c.error = e; });
    socket.on('test-members', d => { c.members = d.members; });
    socket.on('voice-peers', d => { c.peers = d; });
    socket.on('voice-signal', d => c.signals.push(d));
    socket.on('voice-mic', d => c.mics.push(d));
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

async function join(url, name) {
    const c = client(url);
    c.socket.emit('test-join', { name });
    await until(() => c.joined || c.error, `liittyminen ${name}`);
    return c;
}

async function joinVoice(c) {
    c.peers = null;
    c.socket.emit('voice-join');
    await until(() => c.peers, 'voice-peers');
    return c.peers;
}

test('liittyminen, jäsenlista ja enintään 8 henkeä', async () => {
    const srv = await startServer();
    const clients = [];
    try {
        for (let i = 1; i <= 8; i++) clients.push(await join(srv.url, `Pelaaja ${i}`));
        assert.ok(clients.every(c => c.joined));
        await until(() => clients[0].members && clients[0].members.length === 8, 'jäsenlista');

        const ninth = await join(srv.url, 'Yhdeksäs');
        clients.push(ninth);
        assert.strictEqual(ninth.joined, null);
        assert.strictEqual(ninth.error.code, 'full');

        // Poistuminen vapauttaa paikan.
        clients[0].socket.disconnect();
        await until(() => clients[1].members.length === 7, 'paikka vapautui');
        const again = await join(srv.url, 'Yhdeksäs');
        clients.push(again);
        assert.ok(again.joined);
    } finally {
        clients.forEach(c => c.socket.disconnect());
        await srv.close();
    }
});

test('tyhjä tai varattu nimi hylätään', async () => {
    const srv = await startServer();
    const clients = [];
    try {
        clients.push(await join(srv.url, '   '));
        assert.strictEqual(clients[0].error.code, 'name');
        clients.push(await join(srv.url, 'Liisa'));
        clients.push(await join(srv.url, 'liisa'));
        assert.strictEqual(clients[2].error.code, 'name-taken');
    } finally {
        clients.forEach(c => c.socket.disconnect());
        await srv.close();
    }
});

test('puheviestit kulkevat vain puheeseen liittyneiden huoneen jäsenten välillä', async () => {
    const srv = await startServer();
    const clients = [];
    try {
        const liisa = await join(srv.url, 'Liisa');
        const pekka = await join(srv.url, 'Pekka');
        const ulkopuolinen = client(srv.url);
        clients.push(liisa, pekka, ulkopuolinen);
        await until(() => ulkopuolinen.socket.connected, 'yhteys');

        // Ensimmäinen puheeseen liittyjä ei saa vertaisia; toinen saa ensimmäisen.
        assert.deepStrictEqual((await joinVoice(liisa)).peers, []);
        const peers = await joinVoice(pekka);
        assert.ok(peers.iceServers.length >= 1);
        assert.deepStrictEqual(peers.peers, [{ id: liisa.socket.id, name: 'Liisa', micOn: false }]);

        // Tarjous välitetään lähettäjän tiedoilla, ylimääräiset kentät pois.
        pekka.socket.emit('voice-signal', { to: liisa.socket.id, description: { type: 'offer', sdp: 'v=0' }, x: 1 });
        await until(() => liisa.signals.length === 1, 'tarjous');
        assert.deepStrictEqual(liisa.signals[0], {
            from: pekka.socket.id, name: 'Pekka', micOn: false, description: { type: 'offer', sdp: 'v=0' }
        });

        // Ulkopuolinen (ei huoneessa) ei voi liittyä puheeseen eikä lähettää viestejä.
        ulkopuolinen.socket.emit('voice-join');
        ulkopuolinen.socket.emit('voice-signal', { to: liisa.socket.id, description: { type: 'offer', sdp: 'v=0' } });
        // Huoneen jäsen, joka ei ole puheessa, ei saa viestejä.
        const kalle = await join(srv.url, 'Kalle');
        clients.push(kalle);
        pekka.socket.emit('voice-signal', { to: kalle.socket.id, description: { type: 'offer', sdp: 'v=0' } });
        await pause(100);
        assert.strictEqual(ulkopuolinen.peers, null);
        assert.strictEqual(liisa.signals.length, 1);
        assert.strictEqual(kalle.signals.length, 0);

        // Mikrofonin tila menee muille puheessa oleville.
        liisa.socket.emit('voice-mic', { on: true });
        await until(() => pekka.mics.length === 1, 'mikrofoni');
        assert.deepStrictEqual(pekka.mics[0], { id: liisa.socket.id, name: 'Liisa', on: true });
        assert.strictEqual(kalle.mics.length, 0);

        // Myöhemmin liittyvä näkee mikrofonin tilan.
        assert.deepStrictEqual((await joinVoice(kalle)).peers.find(p => p.name === 'Liisa').micOn, true);
    } finally {
        clients.forEach(c => c.socket.disconnect());
        await srv.close();
    }
});

test('voice-left lähtee puheesta poistuttaessa ja yhteyden katketessa', async () => {
    const srv = await startServer();
    const clients = [];
    try {
        const liisa = await join(srv.url, 'Liisa');
        const pekka = await join(srv.url, 'Pekka');
        const kalle = await join(srv.url, 'Kalle');
        clients.push(liisa, pekka, kalle);
        await joinVoice(liisa);
        await joinVoice(pekka);
        await joinVoice(kalle);

        const pekkaId = pekka.socket.id;
        pekka.socket.emit('voice-leave');
        await until(() => liisa.left.includes(pekkaId) && kalle.left.includes(pekkaId), 'voice-leave');

        const kalleId = kalle.socket.id;
        kalle.socket.disconnect();
        await until(() => liisa.left.includes(kalleId), 'katkeaminen');
        // Puheesta jo poistunut ei saa enää ilmoituksia.
        await pause(50);
        assert.ok(!pekka.left.includes(kalleId));
    } finally {
        clients.forEach(c => c.socket.disconnect());
        await srv.close();
    }
});

test('yhteystilasto kirjataan lokiin ilman nimiä', async () => {
    const srv = await startServer();
    const clients = [];
    try {
        const liisa = await join(srv.url, 'Liisa');
        clients.push(liisa);
        liisa.socket.emit('voice-stats', { state: 'connected', type: 'srflx' });   // ei vielä puheessa
        await joinVoice(liisa);
        liisa.socket.emit('voice-stats', { state: 'connected', type: 'srflx' });
        liisa.socket.emit('voice-stats', { state: 'failed', type: '<script>' });
        liisa.socket.emit('voice-stats', { state: 'whatever' });
        await until(() => srv.logLines.length === 2, 'loki');
        await pause(50);
        assert.deepStrictEqual(srv.logLines, ['yhteys connected srflx', 'yhteys failed -']);
    } finally {
        clients.forEach(c => c.socket.disconnect());
        await srv.close();
    }
});
