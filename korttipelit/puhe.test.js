'use strict';
// Puheen viestien tarkistus ja ICE-palvelinlista (ks. puhe.html).
const test = require('node:test');
const assert = require('node:assert');
const { cleanSignal, iceServers, MAX_SDP_LENGTH, MAX_CANDIDATE_LENGTH } = require('./puhe.js');

test('SDP-kuvaus välitetään vain tunnetuilla kentillä', () => {
    assert.deepStrictEqual(
        cleanSignal({ to: 'x', description: { type: 'offer', sdp: 'v=0', extra: 1 }, junk: true }),
        { description: { type: 'offer', sdp: 'v=0' } });
    assert.deepStrictEqual(cleanSignal({ description: { type: 'answer', sdp: 'v=0' } }),
        { description: { type: 'answer', sdp: 'v=0' } });
});

test('virheellinen tai liian suuri viesti hylätään', () => {
    assert.strictEqual(cleanSignal(null), null);
    assert.strictEqual(cleanSignal({}), null);
    assert.strictEqual(cleanSignal({ description: { type: 'rollback', sdp: '' } }), null);
    assert.strictEqual(cleanSignal({ description: { type: 'offer', sdp: 5 } }), null);
    assert.strictEqual(cleanSignal({ description: { type: 'offer', sdp: 'a'.repeat(MAX_SDP_LENGTH + 1) } }), null);
    assert.strictEqual(cleanSignal({ candidate: { candidate: 'a'.repeat(MAX_CANDIDATE_LENGTH + 1) } }), null);
    assert.strictEqual(cleanSignal({ candidate: 'candidate:1' }), null);
});

test('ICE-ehdokkaasta välitetään vain tunnetut kentät', () => {
    assert.deepStrictEqual(
        cleanSignal({ candidate: { candidate: 'candidate:1 1 udp 1 1.2.3.4 5 typ host', sdpMid: '0', sdpMLineIndex: 0, x: 1 } }),
        { candidate: { candidate: 'candidate:1 1 udp 1 1.2.3.4 5 typ host', sdpMid: '0', sdpMLineIndex: 0, usernameFragment: null } });
});

test('STUN aina, TURN vain ympäristömuuttujilla', () => {
    const plain = iceServers({});
    assert.strictEqual(plain.length, 1);
    assert.ok(plain[0].urls.every(u => u.startsWith('stun:')));

    const withTurn = iceServers({ TURN_URL: 'turn:a.example:3478, turns:a.example:5349', TURN_USERNAME: 'u', TURN_CREDENTIAL: 'p' });
    assert.strictEqual(withTurn.length, 2);
    assert.deepStrictEqual(withTurn[1], { urls: ['turn:a.example:3478', 'turns:a.example:5349'], username: 'u', credential: 'p' });
});
