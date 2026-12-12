// Puhe (WebRTC, vain ääni): selaimen osuus. Yhteinen puhetestille ja
// myöhemmin pöydille (ks. puhe.html). Jokainen puheessa oleva yhdistetään
// jokaiseen; uusi liittyjä tekee aina tarjouksen (offer). Mikrofoni vaihdetaan
// lähettimeen replaceTrack-kutsulla, joten yhteyksiä ei neuvotella uudelleen.
//
//   const puhe = Puhe.create({ socket, button, announce, lang: 'en',
//                              onPeersChanged(peers), onConnectionState(peer), onMicChanged(on),
//                              onAudioBlocked(blocked) });
//   puhe.join(); puhe.leave(); puhe.toggleMic(); puhe.statusText(); puhe.unlockAudio();
(function (root) {
    'use strict';

    const TEXTS = {
        en: {
            micOn: 'Turn microphone on',
            micOff: 'Turn microphone off',
            opened: 'Microphone on.',
            openedHint: 'Microphone on. Use headphones so that your screen reader cannot be heard by others.',
            closed: 'Microphone off.',
            denied: 'Microphone access was blocked. Allow the microphone in the browser\'s address bar settings.',
            missing: 'No microphone was found.',
            micError: 'The microphone could not be opened.',
            ended: 'The microphone stopped working. Microphone off.',
            soundBlocked: 'The browser blocked the sound of the other people. Press Enable sound.',
            notJoined: 'Voice is not connected yet.',
            region: 'Voice',
            enableSound: 'Enable sound',
            failed: name => `Voice connection to ${name} failed.`,
            nobodyMic: 'No one else has the microphone on.',
            othersMic: names => `Microphone on: ${names}.`,
            yourMic: on => on ? 'Your microphone is on.' : 'Your microphone is off.'
        },
        fi: {
            micOn: 'Avaa mikrofoni',
            micOff: 'Sulje mikrofoni',
            opened: 'Mikrofoni auki.',
            openedHint: 'Mikrofoni auki. Käytä kuulokkeita, jottei ruudunlukijan puhe kuulu muille.',
            closed: 'Mikrofoni kiinni.',
            denied: 'Mikrofonin käyttö estettiin. Salli mikrofoni selaimen osoiterivin asetuksista.',
            missing: 'Mikrofonia ei löytynyt.',
            micError: 'Mikrofonia ei voitu avata.',
            ended: 'Mikrofoni lakkasi toimimasta. Mikrofoni kiinni.',
            soundBlocked: 'Selain esti muiden äänen. Paina Salli ääni.',
            notJoined: 'Puhe ei ole vielä yhdistetty.',
            region: 'Puhe',
            enableSound: 'Salli ääni',
            failed: name => `Puheyhteys henkilöön ${name} ei onnistunut.`,
            nobodyMic: 'Kenenkään muun mikrofoni ei ole auki.',
            othersMic: names => `Mikrofoni auki: ${names}.`,
            yourMic: on => on ? 'Oma mikrofonisi on auki.' : 'Oma mikrofonisi on kiinni.'
        }
    };

    function supported() {
        return !!(root.RTCPeerConnection && root.navigator && navigator.mediaDevices
            && navigator.mediaDevices.getUserMedia && root.isSecureContext);
    }

    // Valitun ehdokasparin tyyppi: 'host' (sama verkko), 'srflx' (suoraan
    // internetin yli STUNin avulla) tai 'relay' (TURN-välityspalvelin).
    async function candidateType(pc) {
        try {
            const stats = await pc.getStats();
            let pair = null;
            stats.forEach(r => {
                if (r.type === 'transport' && r.selectedCandidatePairId) pair = stats.get(r.selectedCandidatePairId);
            });
            if (!pair) {
                stats.forEach(r => {
                    if (!pair && r.type === 'candidate-pair'
                        && (r.selected || (r.nominated && r.state === 'succeeded'))) pair = r;
                });
            }
            if (!pair) return null;
            const types = [stats.get(pair.localCandidateId), stats.get(pair.remoteCandidateId)]
                .map(c => c && c.candidateType);
            if (types.includes('relay')) return 'relay';
            if (types.includes('srflx') || types.includes('prflx')) return 'srflx';
            if (types.every(t => t === 'host')) return 'host';
            return null;
        } catch (err) {
            return null;
        }
    }

    function create({ socket, button = null, announce = () => {}, lang = 'en',
                      onPeersChanged = () => {}, onConnectionState = () => {}, onMicChanged = () => {},
                      onAudioBlocked = () => {} }) {
        const t = TEXTS[lang] || TEXTS.en;
        const peers = new Map();          // socketId -> peer
        const earlyCandidates = new Map(); // ehdokkaat, jotka tulivat ennen tarjousta
        let joined = false;
        let iceServers = [];
        let micStream = null;
        let micOn = false;
        let micBusy = false;
        let hintGiven = false;
        let audioBlocked = false;

        function publicPeer(p) {
            return { id: p.id, name: p.name, micOn: p.micOn, state: p.state, type: p.type };
        }

        function changed() {
            onPeersChanged([...peers.values()].map(publicPeer));
        }

        function updateButton() {
            if (button) {
                button.textContent = micOn ? t.micOff : t.micOn;
                button.setAttribute('aria-pressed', String(micOn));
            }
            onMicChanged(micOn);
        }

        function micTrack() {
            return micStream ? micStream.getAudioTracks()[0] || null : null;
        }

        function createPeer(id, name, peerMicOn, offerer) {
            const pc = new RTCPeerConnection({ iceServers });
            // Vain tarjoaja luo äänikanavan itse. Selain ei käytä addTransceiver-
            // kutsulla luotua kanavaa vastaukseen, vaan luo tarjousta varten oman;
            // vastaaja ottaa sen käyttöön tarjouksen käsittelyn jälkeen (useOfferedAudio).
            const transceiver = offerer ? pc.addTransceiver('audio', { direction: 'sendrecv' }) : null;
            const audio = document.createElement('audio');
            audio.autoplay = true;
            audio.setAttribute('playsinline', '');
            audio.hidden = true;
            document.body.appendChild(audio);

            const peer = {
                id, name: name || '?', micOn: !!peerMicOn, offerer,
                pc, sender: transceiver ? transceiver.sender : null, audio,
                state: 'connecting', type: null, pending: []
            };
            const track = micTrack();
            if (track && peer.sender) peer.sender.replaceTrack(track).catch(() => {});

            pc.ontrack = (e) => {
                audio.srcObject = e.streams && e.streams[0] ? e.streams[0] : new MediaStream([e.track]);
                playPeer(peer);
            };
            pc.onicecandidate = (e) => {
                if (e.candidate) socket.emit('voice-signal', { to: id, candidate: e.candidate.toJSON() });
            };
            pc.onconnectionstatechange = () => onStateChange(peer);
            pc.oniceconnectionstatechange = () => onStateChange(peer);

            peers.set(id, peer);
            const early = earlyCandidates.get(id);
            if (early) {
                peer.pending.push(...early);
                earlyCandidates.delete(id);
            }
            return peer;
        }

        function closePeer(id) {
            const peer = peers.get(id);
            if (!peer) return;
            peers.delete(id);
            try { peer.pc.close(); } catch (err) { /* jo suljettu */ }
            peer.audio.srcObject = null;
            peer.audio.remove();
            if (!anyPaused()) setAudioBlocked(false);
        }

        // ===== Toistonesto =====
        // Safari (erityisesti iPhonessa) voi estää äänen toiston, jos play()
        // ei käynnisty suoraan käyttäjän napautuksesta. Silloin toistoa
        // yritetään uudelleen seuraavasta napautuksesta tai näppäimen painalluksesta
        // ja sivulle kerrotaan (onAudioBlocked), jotta se voi näyttää painikkeen.

        function anyPaused() {
            for (const peer of peers.values()) {
                if (peer.audio.srcObject && peer.audio.paused) return true;
            }
            return false;
        }

        function setAudioBlocked(value) {
            if (audioBlocked === value) return;
            audioBlocked = value;
            onAudioBlocked(value);
            if (value) announce(t.soundBlocked);
        }

        function playPeer(peer) {
            let playing;
            try {
                playing = peer.audio.play();
            } catch (err) {
                setAudioBlocked(true);
                return;
            }
            if (!playing || !playing.then) return;
            playing.then(() => {
                if (!anyPaused()) setAudioBlocked(false);
            }).catch((err) => {
                if (peers.get(peer.id) !== peer) return;
                if (err && err.name === 'AbortError') return;   // uusi srcObject korvasi edellisen
                setAudioBlocked(true);
            });
        }

        // Kutsuttava suoraan käyttäjän toiminnosta (napautus, näppäin), jotta
        // selain sallii toiston.
        function unlockAudio() {
            for (const peer of peers.values()) {
                if (peer.audio.srcObject && peer.audio.paused) playPeer(peer);
            }
        }

        function onUserGesture() {
            if (audioBlocked) unlockAudio();
        }
        document.addEventListener('click', onUserGesture, true);
        document.addEventListener('touchend', onUserGesture, true);
        document.addEventListener('keydown', onUserGesture, true);

        function currentState(pc) {
            if (pc.connectionState) return pc.connectionState;
            const ice = pc.iceConnectionState;
            if (ice === 'completed') return 'connected';
            if (ice === 'checking') return 'connecting';
            return ice;
        }

        async function onStateChange(peer) {
            if (peers.get(peer.id) !== peer) return;
            const state = currentState(peer.pc);
            if (state === 'connected') {
                if (peer.state === 'connected') return;
                peer.state = 'connected';
                peer.type = await candidateType(peer.pc);
                if (peers.get(peer.id) !== peer) return;
                socket.emit('voice-stats', { state: 'connected', type: peer.type });
            } else if (state === 'failed') {
                if (peer.state === 'failed') return;
                peer.state = 'failed';
                peer.type = null;
                socket.emit('voice-stats', { state: 'failed' });
            } else if (state === 'disconnected') {
                // Usein ohimenevä katkos; selain yrittää itse uudelleen.
                if (peer.state !== 'connected') return;
                peer.state = 'interrupted';
            } else {
                return;
            }
            onConnectionState(publicPeer(peer));
            changed();
        }

        // Vastaaja: tarjouksen äänikanava lähettämään ja vastaanottamaan, ja
        // mikrofoni siihen, jos se on jo auki. Kutsutaan ennen createAnswer-kutsua.
        async function useOfferedAudio(peer) {
            const transceiver = peer.pc.getTransceivers().find(tr =>
                tr.mid !== null && tr.receiver && tr.receiver.track && tr.receiver.track.kind === 'audio');
            if (!transceiver) return;
            transceiver.direction = 'sendrecv';
            peer.sender = transceiver.sender;
            const track = micTrack();
            if (track) await peer.sender.replaceTrack(track).catch(() => {});
        }

        async function flushPending(peer) {
            const list = peer.pending.splice(0);
            for (const candidate of list) {
                await peer.pc.addIceCandidate(candidate).catch(() => {});
            }
        }

        function failPeer(peer) {
            if (peers.get(peer.id) !== peer || peer.state === 'failed') return;
            peer.state = 'failed';
            socket.emit('voice-stats', { state: 'failed' });
            onConnectionState(publicPeer(peer));
            changed();
        }

        socket.on('voice-peers', async (data) => {
            if (!joined || !data) return;
            iceServers = Array.isArray(data.iceServers) ? data.iceServers : [];
            const list = Array.isArray(data.peers) ? data.peers : [];
            for (const p of list) {
                closePeer(p.id);
                createPeer(p.id, p.name, p.micOn, true);
            }
            changed();
            for (const p of list) {
                const peer = peers.get(p.id);
                if (!peer) continue;
                try {
                    const offer = await peer.pc.createOffer();
                    await peer.pc.setLocalDescription(offer);
                    socket.emit('voice-signal', { to: peer.id, description: { type: offer.type, sdp: offer.sdp } });
                } catch (err) {
                    failPeer(peer);
                }
            }
        });

        socket.on('voice-signal', async (msg) => {
            if (!joined || !msg || typeof msg.from !== 'string') return;
            let peer = peers.get(msg.from);
            if (msg.description && msg.description.type === 'offer') {
                closePeer(msg.from);
                peer = createPeer(msg.from, msg.name, msg.micOn, false);
                changed();
                try {
                    await peer.pc.setRemoteDescription(msg.description);
                    await useOfferedAudio(peer);
                    await flushPending(peer);
                    const answer = await peer.pc.createAnswer();
                    await peer.pc.setLocalDescription(answer);
                    socket.emit('voice-signal', { to: peer.id, description: { type: answer.type, sdp: answer.sdp } });
                } catch (err) {
                    failPeer(peer);
                }
            } else if (msg.description && msg.description.type === 'answer') {
                if (!peer || !peer.offerer || peer.pc.signalingState !== 'have-local-offer') return;
                try {
                    await peer.pc.setRemoteDescription(msg.description);
                    await flushPending(peer);
                } catch (err) {
                    failPeer(peer);
                }
            } else if (msg.candidate) {
                if (!peer) {
                    const list = earlyCandidates.get(msg.from) || [];
                    if (list.length < 50) list.push(msg.candidate);
                    earlyCandidates.set(msg.from, list);
                } else if (!peer.pc.remoteDescription) {
                    peer.pending.push(msg.candidate);
                } else {
                    peer.pc.addIceCandidate(msg.candidate).catch(() => {});
                }
            }
        });

        // Palvelin ei vielä tunne meitä pöydän jäseneksi: yritetään uudelleen,
        // kun sivu kutsuu join() seuraavan kerran.
        socket.on('voice-unavailable', () => {
            joined = false;
        });

        socket.on('voice-mic', (data) => {
            const peer = data && peers.get(data.id);
            if (!peer) return;
            peer.micOn = !!data.on;
            changed();
        });

        socket.on('voice-left', (data) => {
            if (!data || !peers.has(data.id)) return;
            closePeer(data.id);
            earlyCandidates.delete(data.id);
            changed();
        });

        // Yhteys palvelimeen katkesi: palvelin unohti meidät, joten puheesta
        // poistutaan. Sivu liittyy uudelleen, kun yhteys palaa.
        socket.on('disconnect', () => {
            if (!joined) return;
            joined = false;
            stopMic();
            for (const id of [...peers.keys()]) closePeer(id);
            earlyCandidates.clear();
            changed();
        });

        function stopMic() {
            if (micStream) micStream.getTracks().forEach(track => track.stop());
            micStream = null;
            const wasOn = micOn;
            micOn = false;
            for (const peer of peers.values()) {
                if (peer.sender) peer.sender.replaceTrack(null).catch(() => {});
            }
            updateButton();
            return wasOn;
        }

        async function openMic() {
            micBusy = true;
            let stream;
            try {
                stream = await navigator.mediaDevices.getUserMedia({
                    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
                    video: false
                });
            } catch (err) {
                micBusy = false;
                const name = err && err.name;
                if (name === 'NotAllowedError' || name === 'SecurityError') announce(t.denied);
                else if (name === 'NotFoundError' || name === 'OverconstrainedError') announce(t.missing);
                else announce(t.micError);
                return;
            }
            micBusy = false;
            if (!joined) {
                stream.getTracks().forEach(track => track.stop());
                return;
            }
            micStream = stream;
            const track = micTrack();
            track.onended = () => {
                if (micStream !== stream) return;
                stopMic();
                socket.emit('voice-mic', { on: false });
                announce(t.ended);
            };
            for (const peer of peers.values()) {
                if (peer.sender) peer.sender.replaceTrack(track).catch(() => {});
            }
            micOn = true;
            updateButton();
            socket.emit('voice-mic', { on: true });
            announce(hintGiven ? t.opened : t.openedHint);
            hintGiven = true;
            // Safari sallii toiston, kun sivu käyttää mikrofonia.
            unlockAudio();
        }

        function toggleMic() {
            if (micBusy) return;
            if (!joined) {
                announce(t.notJoined);
                return;
            }
            if (micOn) {
                stopMic();
                socket.emit('voice-mic', { on: false });
                announce(t.closed);
                return;
            }
            openMic();
        }

        function join() {
            if (joined) return;
            joined = true;
            socket.emit('voice-join');
        }

        function leave() {
            if (!joined) return;
            joined = false;
            stopMic();
            socket.emit('voice-leave');
            for (const id of [...peers.keys()]) closePeer(id);
            earlyCandidates.clear();
            changed();
        }

        function statusText() {
            const names = [...peers.values()].filter(p => p.micOn).map(p => p.name);
            const others = names.length ? t.othersMic(names.join(', ')) : t.nobodyMic;
            return `${others} ${t.yourMic(micOn)}`;
        }

        if (button) {
            button.addEventListener('click', toggleMic);
            updateButton();
        }

        return {
            join, leave, toggleMic, statusText, unlockAudio,
            get micOn() { return micOn; },
            get audioBlocked() { return audioBlocked; },
            get joined() { return joined; },
            peers: () => [...peers.values()].map(publicPeer)
        };
    }

    // Pöytien puhepaneeli: mikrofonipainike, Salli ääni -painike ja tila.
    // container on tyhjä elementti sivulla. Peli kutsuu sync(atTable) aina
    // näkymän vaihtuessa ja tilapäivityksen tullessa sekä handleKey(e)
    // näppäinkäsittelijässään (Alt+K, Alt+Shift+K). Palauttaa null, jos selain
    // ei tue puhetta (paneeli pysyy piilossa).
    function createPanel({ socket, container, lang = 'en', announce = () => {} }) {
        if (!container || !supported()) return null;
        const t = TEXTS[lang] || TEXTS.en;
        if (!document.getElementById('voice-panel-style')) {
            const style = document.createElement('style');
            style.id = 'voice-panel-style';
            style.textContent = '.voice-panel{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;margin:.5rem 0 1rem}'
                + '.voice-panel[hidden],.voice-panel [hidden]{display:none}';
            document.head.appendChild(style);
        }
        container.hidden = true;
        container.classList.add('voice-panel');
        container.setAttribute('role', 'region');
        container.setAttribute('aria-label', t.region);
        container.textContent = '';

        const soundButton = document.createElement('button');
        soundButton.type = 'button';
        soundButton.textContent = t.enableSound;
        soundButton.hidden = true;
        const micButton = document.createElement('button');
        micButton.type = 'button';
        micButton.className = 'voice-mic-button';
        const status = document.createElement('span');
        status.className = 'voice-status';
        container.append(soundButton, micButton, ' ', status);

        let puhe = null;
        function updateStatus() {
            if (!puhe) return;
            const names = puhe.peers().filter(p => p.micOn).map(p => p.name);
            status.textContent = names.length ? t.othersMic(names.join(', ')) : '';
        }

        puhe = create({
            socket, button: micButton, announce, lang,
            onPeersChanged: updateStatus,
            onMicChanged: updateStatus,
            onConnectionState(peer) {
                if (peer.state === 'failed') announce(t.failed(peer.name));
            },
            onAudioBlocked(blocked) {
                if (!blocked && document.activeElement === soundButton) micButton.focus();
                soundButton.hidden = !blocked;
            }
        });
        soundButton.addEventListener('click', () => puhe.unlockAudio());

        function sync(atTable) {
            container.hidden = !atTable;
            if (atTable) puhe.join();
            else puhe.leave();
        }

        function handleKey(e) {
            if (container.hidden || !e.altKey || e.ctrlKey || e.metaKey || e.code !== 'KeyK') return false;
            e.preventDefault();
            if (e.shiftKey) announce(puhe.statusText());
            else puhe.toggleMic();
            return true;
        }

        return { puhe, sync, handleKey };
    }

    root.Puhe = { create, createPanel, supported, TEXTS };
})(typeof window !== 'undefined' ? window : this);
