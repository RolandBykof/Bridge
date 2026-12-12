'use strict';
// Puhe (WebRTC, vain ääni): palvelimen osuus. Ääni kulkee suoraan selainten
// välillä; palvelin vain välittää yhteyden muodostamiseen tarvittavat viestit
// saman pöydän tai huoneen jäsenten välillä. Ks. puhe.html.
//
//   attachVoice(nsp, socket, {
//       peersOf: socket => [{ socketId, name }],   // saman pöydän muut ihmiset
//       selfOf:  socket => ({ name }) | null,      // null, jos socket ei ole pöydässä
//       log:     line => console.log(line)         // valinnainen yhteystilasto
//   });
//   leaveVoice(nsp, socket, peers);                // poistuminen tai katkeaminen

const MAX_SDP_LENGTH = 10000;
const MAX_CANDIDATE_LENGTH = 1000;
const STATS_STATES = ['connected', 'failed'];
const STATS_TYPES = ['host', 'srflx', 'relay'];

// STUN on julkinen ja maksuton. TURN otetaan käyttöön ympäristömuuttujilla
// (TURN_URL voi sisältää useita osoitteita pilkulla erotettuina).
function iceServers(env = process.env) {
    const list = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
    if (env.TURN_URL) {
        list.push({
            urls: env.TURN_URL.split(',').map(s => s.trim()).filter(Boolean),
            username: env.TURN_USERNAME || '',
            credential: env.TURN_CREDENTIAL || ''
        });
    }
    return list;
}

// Hyväksyy vain SDP-kuvauksen tai ICE-ehdokkaan rajatun kokoisena ja vain
// tunnetuilla kentillä. Palauttaa välitettävän viestin tai null.
function cleanSignal(data) {
    if (!data || typeof data !== 'object') return null;
    const d = data.description;
    if (d) {
        if ((d.type !== 'offer' && d.type !== 'answer') || typeof d.sdp !== 'string'
            || d.sdp.length > MAX_SDP_LENGTH) return null;
        return { description: { type: d.type, sdp: d.sdp } };
    }
    const c = data.candidate;
    if (c && typeof c === 'object') {
        if (typeof c.candidate !== 'string' || c.candidate.length > MAX_CANDIDATE_LENGTH) return null;
        return {
            candidate: {
                candidate: c.candidate,
                sdpMid: typeof c.sdpMid === 'string' ? c.sdpMid.slice(0, 64) : null,
                sdpMLineIndex: Number.isInteger(c.sdpMLineIndex) ? c.sdpMLineIndex : null,
                usernameFragment: typeof c.usernameFragment === 'string' ? c.usernameFragment.slice(0, 256) : null
            }
        };
    }
    return null;
}

const DEFAULT_ICE = iceServers();

function attachVoice(nsp, socket, { peersOf, selfOf, log = null, ice = DEFAULT_ICE }) {
    // Muut saman pöydän jäsenet, jotka ovat liittyneet puheeseen.
    function voicePeers() {
        return peersOf(socket).filter(p => {
            if (p.socketId === socket.id) return false;
            const other = nsp.sockets.get(p.socketId);
            return !!other && other.data.voice === true;
        });
    }

    socket.on('voice-join', () => {
        if (!selfOf(socket)) {
            // Ei (vielä) pöydässä: selain yrittää uudelleen seuraavalla tilapäivityksellä.
            socket.emit('voice-unavailable');
            return;
        }
        socket.data.voice = true;
        socket.data.micOn = false;
        socket.emit('voice-peers', {
            iceServers: ice,
            peers: voicePeers().map(p => ({
                id: p.socketId, name: p.name, micOn: !!nsp.sockets.get(p.socketId).data.micOn
            }))
        });
    });

    socket.on('voice-signal', (data) => {
        if (socket.data.voice !== true || !data || typeof data.to !== 'string') return;
        const self = selfOf(socket);
        if (!self) return;
        const message = cleanSignal(data);
        if (!message) return;
        if (!voicePeers().some(p => p.socketId === data.to)) return;
        nsp.to(data.to).emit('voice-signal', {
            from: socket.id, name: self.name, micOn: !!socket.data.micOn, ...message
        });
    });

    socket.on('voice-mic', (data) => {
        if (socket.data.voice !== true) return;
        const self = selfOf(socket);
        if (!self) return;
        socket.data.micOn = !!(data && data.on);
        for (const p of voicePeers()) {
            nsp.to(p.socketId).emit('voice-mic', { id: socket.id, name: self.name, on: socket.data.micOn });
        }
    });

    // Yhteyden tulos lokiin ilman nimiä ja IP-osoitteita.
    socket.on('voice-stats', (data) => {
        if (!log || socket.data.voice !== true || !data) return;
        if (!STATS_STATES.includes(data.state)) return;
        const type = STATS_TYPES.includes(data.type) ? data.type : '-';
        log(`yhteys ${data.state} ${type}`);
    });

    socket.on('voice-leave', () => {
        leaveVoice(nsp, socket, peersOf(socket));
    });
}

function leaveVoice(nsp, socket, peers) {
    if (socket.data.voice !== true) return;
    socket.data.voice = false;
    socket.data.micOn = false;
    for (const p of peers) {
        if (p.socketId === socket.id) continue;
        const other = nsp.sockets.get(p.socketId);
        if (other && other.data.voice === true) nsp.to(p.socketId).emit('voice-left', { id: socket.id });
    }
}

// ===== Korttipelien pöydät (korttipelit/poydat.js) =====

// Pöydän muut yhdistetyt ihmiset (pelaajat ja katsojat), robotit eivät.
function membersPeers(table, socketId) {
    return table.members
        .filter(m => m.type === 'human' && m.connected && m.socketId && m.socketId !== socketId)
        .map(m => ({ socketId: m.socketId, name: m.name }));
}

// Liittää puheen korttipelin yhteyteen. current() on pelin oma funktio, joka
// palauttaa { table, member } tai null. Palauttaa funktion leave(table), jota
// kutsutaan, kun yhteys poistuu pöydästä tai katkeaa; table annetaan, jos
// jäsen on jo poistettu pöydästä.
function attachTableVoice(nsp, socket, current) {
    const peersOf = () => {
        const ctx = current();
        return ctx ? membersPeers(ctx.table, socket.id) : [];
    };
    attachVoice(nsp, socket, {
        peersOf,
        selfOf: () => {
            const ctx = current();
            return ctx && ctx.member.socketId === socket.id && ctx.member.connected ? { name: ctx.member.name } : null;
        }
    });
    return function leave(table) {
        const ctx = current();
        const t = table || (ctx && ctx.table);
        leaveVoice(nsp, socket, t ? membersPeers(t, socket.id) : []);
    };
}

// Sama pelaaja avasi pöydän uudessa yhteydessä: vanha yhteys pois puheesta.
function leaveTableVoiceOf(nsp, table, socketId) {
    const old = socketId ? nsp.sockets.get(socketId) : null;
    if (old) leaveVoice(nsp, old, membersPeers(table, socketId));
}

module.exports = {
    attachVoice, leaveVoice, attachTableVoice, leaveTableVoiceOf, membersPeers,
    cleanSignal, iceServers, MAX_SDP_LENGTH, MAX_CANDIDATE_LENGTH
};
