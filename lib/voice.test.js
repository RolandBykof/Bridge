'use strict';
// Puhe Bridgen pöydissä oikeaa palvelinta (server.js) vastaan, ks. puhe.html.
const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { io: connect } = require('socket.io-client');

const SERVER = path.join(__dirname, '..', 'server.js');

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
        env: { ...process.env, PORT: String(port), TEST_MODE: '1', ROBOT_BIDDER: 'local' },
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
    c.all = (event) => c.events.filter(e => e.event === event).map(e => e.data);
    c.wait = (event, what = event) => until(() => c.events.find(e => e.event === event), what);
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

const pause = ms => new Promise(r => setTimeout(r, ms));

async function joinVoice(c) {
    c.events = c.events.filter(e => e.event !== 'voice-peers');
    c.socket.emit('voice-join');
    return (await c.wait('voice-peers')).data.peers;
}

async function takeSeat(clients, code, name, position) {
    const c = client();
    clients.push(c);
    c.socket.emit('selectPosition', { tableCode: code, position, playerName: name });
    await c.wait('tableInfo', `${name}: paikka`);
    return c;
}

test('pelaajat ja kibitserit puhuvat keskenään, ulkopuolinen ei pääse mukaan', async () => {
    const clients = [];
    try {
        const south = client();
        clients.push(south);
        south.socket.emit('createTable', { playerName: 'Etelä', position: 'south', gameMode: 'bridge', allowKibitzing: true });
        const code = (await south.wait('tableCreated')).data.tableCode;

        const north = await takeSeat(clients, code, 'Pohjoinen', 'north');
        const kibitzer = await takeSeat(clients, code, 'Katsoja', 'kibitzer');
        const outsider = client();
        clients.push(outsider);

        assert.deepStrictEqual(await joinVoice(south), []);
        assert.deepStrictEqual((await joinVoice(north)).map(p => p.name), ['Etelä']);
        assert.deepStrictEqual((await joinVoice(kibitzer)).map(p => p.name).sort(), ['Etelä', 'Pohjoinen']);

        outsider.socket.emit('voice-join');
        await outsider.wait('voice-unavailable');
        outsider.socket.emit('voice-signal', { to: south.socket.id, description: { type: 'offer', sdp: 'x' } });

        // Kibitser voi puhua pelaajalle.
        kibitzer.socket.emit('voice-signal', { to: south.socket.id, description: { type: 'offer', sdp: 'v=0' } });
        await until(() => south.all('voice-signal').length === 1, 'tarjous');
        kibitzer.socket.emit('voice-mic', { on: true });
        await until(() => north.all('voice-mic').length === 1, 'mikrofoni');
        await pause(100);
        const signals = south.all('voice-signal');
        assert.strictEqual(signals.length, 1);
        assert.strictEqual(signals[0].name, 'Katsoja');
        assert.deepStrictEqual(north.all('voice-mic')[0], { id: kibitzer.socket.id, name: 'Katsoja', on: true });

        // Poistuminen pöydästä ja katkeaminen.
        const northId = north.socket.id;
        north.socket.emit('leaveTable');
        await until(() => south.all('voice-left').some(d => d.id === northId)
            && kibitzer.all('voice-left').some(d => d.id === northId), 'leaveTable');
        const kibitzerId = kibitzer.socket.id;
        kibitzer.close();
        await until(() => south.all('voice-left').some(d => d.id === kibitzerId), 'kibitserin katkeaminen');
    } finally {
        clients.forEach(c => c.close());
    }
});
