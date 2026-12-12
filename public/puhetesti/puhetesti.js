// Puhetesti: yhteinen puhehuone yhteyksien testaamiseen (ks. puhe.html, vaihe 0).
(function () {
    'use strict';

    const $ = id => document.getElementById(id);
    const NAME_KEY = 'puhetesti-name';

    // ===== Ilmoitukset ruudunlukijalle (jono, ettei ilmoitus ylikirjoita edellistä) =====

    const queue = [];
    let speaking = false;

    function announce(text) {
        if (!text) return;
        queue.push(text);
        if (!speaking) nextAnnouncement();
    }

    function nextAnnouncement() {
        const text = queue.shift();
        if (!text) {
            speaking = false;
            return;
        }
        speaking = true;
        const el = $('announcer');
        el.textContent = '';
        setTimeout(() => {
            el.textContent = text;
            setTimeout(nextAnnouncement, Math.max(1000, text.length * 45));
        }, 50);
    }

    // ===== Tila =====

    const socket = io('/puhetesti');
    let me = null;              // { id, name }
    let wantJoined = false;     // liitytään uudelleen, kun yhteys palaa
    let members = [];           // [{ id, name }]
    let max = 8;
    let peerList = [];

    const STATE_TEXTS = {
        connecting: 'connecting',
        interrupted: 'connection interrupted',
        failed: 'connection failed'
    };
    const TYPE_TEXTS = {
        host: 'connected, same network',
        srflx: 'connected directly',
        relay: 'connected via relay'
    };

    function connectionText(peer) {
        if (!peer) return 'waiting for connection';
        if (peer.state === 'connected') return TYPE_TEXTS[peer.type] || 'connected';
        return STATE_TEXTS[peer.state] || peer.state;
    }

    const puhe = Puhe.create({
        socket,
        button: $('mic-button'),
        announce,
        lang: 'en',
        onPeersChanged(list) {
            peerList = list;
            render();
        },
        onMicChanged: () => render(),
        // Safari esti muiden äänen: näytetään painike, jonka painallus sallii toiston.
        onAudioBlocked(blocked) {
            const soundButton = $('sound-button');
            if (!blocked && document.activeElement === soundButton) $('mic-button').focus();
            soundButton.hidden = !blocked;
        },
        onConnectionState(peer) {
            if (peer.state === 'connected') announce(`${peer.name}: ${connectionText(peer)}.`);
            else if (peer.state === 'failed') announce(`Voice connection to ${peer.name} failed.`);
            else if (peer.state === 'interrupted') announce(`Voice connection to ${peer.name} was interrupted.`);
        }
    });

    // ===== Näkymät =====

    function render() {
        if (!me) return;
        $('test-info').textContent = `You are ${me.name}. ${members.length}/${max} people in the test.`;
        const list = $('people');
        list.textContent = '';
        for (const m of members) {
            const li = document.createElement('li');
            if (m.id === me.id) {
                li.textContent = `${m.name} (you) – microphone ${puhe.micOn ? 'on' : 'off'}`;
            } else {
                const peer = peerList.find(p => p.id === m.id);
                const mic = peer && peer.micOn ? 'microphone on' : 'microphone off';
                li.textContent = `${m.name} – ${connectionText(peer)} – ${mic}`;
            }
            list.appendChild(li);
        }
    }

    function showJoinView(error) {
        me = null;
        members = [];
        $('test-view').hidden = true;
        $('join-view').hidden = false;
        $('join-error').textContent = error || '';
        $('join-button').disabled = !Puhe.supported();
    }

    function showTestView() {
        $('join-view').hidden = true;
        $('test-view').hidden = false;
        $('test-heading').focus();
        render();
    }

    // ===== Palvelimen viestit =====

    socket.on('connect', () => {
        // Yhteys palasi katkoksen jälkeen: liitytään samalla nimellä uudelleen.
        if (wantJoined && !me) socket.emit('test-join', { name: localStorage.getItem(NAME_KEY) || '' });
    });

    socket.on('disconnect', () => {
        if (!me) return;
        me = null;
        announce('Connection to the server was lost. Reconnecting…');
    });

    socket.on('test-joined', (data) => {
        const first = !$('join-view').hidden;
        me = { id: data.id, name: data.name };
        max = data.max || max;
        puhe.join();
        if (first) {
            showTestView();
            announce('You joined the voice test. Your microphone is off.');
        } else {
            announce('Reconnected to the voice test. Your microphone is off.');
            render();
        }
    });

    socket.on('test-error', (data) => {
        wantJoined = false;
        showJoinView(data && data.text);
        $('name').focus();
    });

    socket.on('test-members', (data) => {
        const next = Array.isArray(data.members) ? data.members : [];
        if (me) {
            const before = new Set(members.map(m => m.id));
            const after = new Set(next.map(m => m.id));
            for (const m of next) if (!before.has(m.id) && m.id !== me.id && members.length) announce(`${m.name} joined the test.`);
            for (const m of members) if (!after.has(m.id)) announce(`${m.name} left the test.`);
        }
        members = next;
        max = data.max || max;
        render();
    });

    // ===== Käyttäjän toiminnot =====

    $('name').value = localStorage.getItem(NAME_KEY) || '';

    if (!Puhe.supported()) {
        $('unsupported').hidden = false;
        $('join-button').disabled = true;
    }

    $('join-form').addEventListener('submit', (e) => {
        e.preventDefault();
        const name = $('name').value.trim();
        if (!name) {
            showJoinView('Enter your name.');
            $('name').focus();
            return;
        }
        localStorage.setItem(NAME_KEY, name);
        $('join-error').textContent = '';
        $('join-button').disabled = true;
        wantJoined = true;
        socket.emit('test-join', { name });
    });

    $('sound-button').addEventListener('click', () => puhe.unlockAudio());

    $('leave-button').addEventListener('click', () => {
        wantJoined = false;
        puhe.leave();
        socket.emit('test-leave');
        window.location.href = '/';
    });

    document.addEventListener('keydown', (e) => {
        if ($('test-view').hidden) return;
        if (!e.altKey || e.ctrlKey || e.metaKey || e.code !== 'KeyK') return;
        e.preventDefault();
        if (e.shiftKey) {
            announce(puhe.statusText());
        } else {
            puhe.toggleMic();
        }
    });
})();
