// China hand – selainohjelma. Palvelin tarkistaa kaikki siirrot. Tämä tiedosto
// piirtää pelitilanteen, hoitaa näppäin-, hiiri- ja kosketuskomennot sekä
// ruudunlukijailmoitukset. Runko on Musta Maijasta (public/maija/js/maija.js).
// Mailla ei ole pelissä merkitystä: kortit luetaan ja valitaan pelkällä arvolla.
(function () {
    'use strict';

    const { SUIT_SYMBOLS, cardId, plural, capitalize } = window.Kortit;
    const S = window.ChinahandSaannot;

    // Arvonäppäimet: kymppi on 0, 1 tai T.
    const RANK_KEYS = {
        a: 'A', k: 'K', q: 'Q', j: 'J', t: '10', '1': '10', '0': '10',
        '2': '2', '3': '3', '4': '4', '5': '5', '6': '6', '7': '7', '8': '8', '9': '9'
    };
    // Näppäin, jolla arvo valitaan (ilmoituksiin).
    const KEY_OF_RANK = { '10': '0' };
    const MAX_LOG_ITEMS = 100;
    const SOURCE_PLAYS = { hand: 'pelaa käsikorteilla', top: 'pelaa yläkorteilla', bottom: 'pelaa alakorteilla' };
    const SOURCE_NOW = { hand: 'käsikorteilla', top: 'yläkorteilla', bottom: 'alakorteilla' };

    const $ = id => document.getElementById(id);

    // localStorage voi puuttua tai heittää virheen (yksityinen ikkuna, estetyt tiedot).
    const storage = {
        get(key, fallback) {
            try {
                const value = localStorage.getItem(key);
                return value === null ? fallback : value;
            } catch (e) {
                return fallback;
            }
        },
        set(key, value) {
            try {
                localStorage.setItem(key, value);
            } catch (e) { /* ei tallenneta */ }
        },
        remove(key) {
            try {
                localStorage.removeItem(key);
            } catch (e) { /* ei tallennettu */ }
        }
    };

    // Pöytä, johon selain palaa uudelleenlatauksen jälkeen: { code, token, name }.
    const session = {
        get() {
            try {
                return JSON.parse(storage.get('chinahand-session', 'null'));
            } catch (e) {
                return null;
            }
        },
        set(value) {
            storage.set('chinahand-session', JSON.stringify(value));
        },
        clear() {
            storage.remove('chinahand-session');
        }
    };

    const ROBOT_SPEED_NAMES = { slow: 'hidas', normal: 'normaali', fast: 'nopea' };

    const ui = {
        state: null,
        myName: storage.get('chinahand-name', ''),
        selectedRank: null,      // valittu arvo pelivaiheessa
        swapHandId: null,        // alkuvaihdossa valittu käsikortti
        afterSwap: null,         // alkuvaihdon ilmoitus, johon lisätään uudet kortit tilan saavuttua
        lastAnnouncement: '',
        previousTurnKey: null,
        lastMoves: {},           // pelaajan viimeisin siirto näkyväksi laatikkoon
        lastEventGroup: [],      // viimeisimmän siirron tekstit yhdessä (vuoropalkin alla)
        failedReveal: null,      // { playerId } kun käännetty tai riskinostettu kortti ei käynyt
        markedCard: null,        // { id, label } omaan käteen tullut käännetty tai riskinostettu kortti
        reveal: null,            // epäonnistunut kortti näkyvissä pinon päällä (REVEAL_MS)
        revealTimer: null,
        lastPileCount: 0,
        soundOn: storage.get('chinahand-sound', 'on') === 'on',
        speechOn: storage.get('chinahand-speech', 'off') === 'on',
        largeCards: storage.get('chinahand-large', 'off') === 'on'
    };

    // ===== Ilmoitukset (Accessible Bridgen announcementQueue) =====

    // Arvioitu lukuaika merkkiä kohden. Sama arvo on palvelimella robottien viiveessä.
    const MS_PER_CHAR = 45;

    const announcer = {
        queue: [],
        processing: false,
        timer: null,
        showTimer: null,

        add(message) {
            if (!message) return;
            ui.lastAnnouncement = message;
            this.queue.push(message);
            if (!this.processing) this.next();
        },

        // Vastaus käyttäjän omaan toimintoon luetaan heti, ei jonon hännillä.
        addUrgent(messages) {
            const list = (Array.isArray(messages) ? messages : [messages]).filter(Boolean);
            if (list.length === 0) return;
            ui.lastAnnouncement = list.join(' ');
            clearTimeout(this.timer);
            clearTimeout(this.showTimer);
            this.queue.unshift(...list);
            this.next();
        },

        next() {
            if (this.queue.length === 0) {
                this.processing = false;
                return;
            }
            this.processing = true;
            const message = this.queue.shift();
            const region = $('announcer');
            region.textContent = '';
            this.showTimer = setTimeout(() => {
                region.textContent = message;
                speak(message);
                const duration = Math.max(400, Math.min(5000, message.length * MS_PER_CHAR));
                this.timer = setTimeout(() => this.next(), duration);
            }, 50);
        }
    };

    function announce(message) {
        announcer.add(message);
    }

    function respond(message) {
        announcer.addUrgent(message);
    }

    function repeatLastAnnouncement() {
        respond(ui.lastAnnouncement || 'Ei aiempia ilmoituksia.');
    }

    function speak(message) {
        if (!ui.speechOn || !('speechSynthesis' in window)) return;
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(message);
        utterance.lang = 'fi-FI';
        window.speechSynthesis.speak(utterance);
    }

    function addLog(message) {
        const log = $('log');
        const item = document.createElement('li');
        item.textContent = message;
        log.appendChild(item);
        while (log.children.length > MAX_LOG_ITEMS) log.removeChild(log.firstChild);
        log.scrollTop = log.scrollHeight;
    }

    // ===== Äänet =====

    let audioContext = null;

    function unlockAudio() {
        if (!audioContext && (window.AudioContext || window.webkitAudioContext)) {
            audioContext = new (window.AudioContext || window.webkitAudioContext)();
        }
        if (audioContext && audioContext.state === 'suspended') audioContext.resume();
    }

    function playSound(name) {
        if (!ui.soundOn) return;
        const audio = $(`sound-${name}`);
        if (!audio) return;
        audio.currentTime = 0;
        audio.play().catch(() => { /* selain esti toiston */ });
    }

    function playTurnCue() {
        if (!ui.soundOn || !audioContext) return;
        const oscillator = audioContext.createOscillator();
        const gain = audioContext.createGain();
        oscillator.frequency.value = 660;
        gain.gain.setValueAtTime(0.15, audioContext.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, audioContext.currentTime + 0.25);
        oscillator.connect(gain).connect(audioContext.destination);
        oscillator.start();
        oscillator.stop(audioContext.currentTime + 0.25);
    }

    // ===== Apufunktiot =====

    function game() {
        return ui.state ? ui.state.game : null;
    }

    function myId() {
        return ui.state ? ui.state.you.id : null;
    }

    function isMe(id, name) {
        if (id && myId()) return id === myId();
        return name === ui.myName;
    }

    function playerById(id) {
        const g = game();
        return g ? g.players.find(p => p.id === id) : null;
    }

    function nameOf(id) {
        const player = playerById(id);
        return player ? player.name : '';
    }

    function memberById(id) {
        return ui.state ? ui.state.members.find(m => m.id === id) || null : null;
    }

    function isRobot(id) {
        const member = memberById(id);
        return !!member && member.type === 'robot';
    }

    function isPlayer() {
        const g = game();
        return !!g && g.hand !== null;
    }

    function korttia(count) {
        return plural(count, 'kortti', 'korttia');
    }

    function partitive(rank) {
        return S.rankWord(rank, 2).split(' ')[1];
    }

    function keyOf(rank) {
        return KEY_OF_RANK[rank] || rank;
    }

    // Kortit, joista pelaaja nyt pelaa: alkuvaihdossa ja käsivaiheessa käsi, yläkorttivaiheessa yläkortit.
    function playableCards() {
        const g = game();
        if (!g || g.hand === null) return [];
        if (g.phase === 'play' && g.source === 'top') return g.myTop;
        if (g.phase === 'play' && g.source === 'bottom') return [];
        return g.hand;
    }

    function cardsOfRank(rank) {
        return playableCards().filter(c => c.rank === rank);
    }

    function isMyTurn() {
        const g = game();
        return !!g && g.phase === 'play' && g.currentId === myId();
    }

    // "Päällimmäisenä 2 kuningasta." / "Pino on tyhjä."
    function pileText(g) {
        if (g.pile.count === 0) return 'Pino on tyhjä.';
        return `Päällimmäisenä ${S.rankWord(g.pile.topRank, g.pile.topRun)}.`;
    }

    // "kuningas, ässä, kakkonen tai kymppi"
    function orList(words) {
        if (words.length <= 1) return words.join('');
        return `${words.slice(0, -1).join(', ')} tai ${words[words.length - 1]}`;
    }

    function allowedText(g) {
        const ranks = S.allowedRanks(g.pile.topRank);
        if (ranks.length === S.SORT_ORDER.length) return 'Seuraavaksi käy mikä tahansa kortti.';
        return `Seuraavaksi käy ${orList(ranks.map(r => S.rankWord(r)))}.`;
    }

    function spellCode(code) {
        return String(code).split('').join(' ');
    }

    // ===== Tapahtumien tekstit =====

    function playedWords(e, grammaticalCase) {
        return S.rankWord(e.rank, e.count, grammaticalCase);
    }

    function drawText(e) {
        if (!e.drawn || e.drawn.length === 0) return '';
        return ` Nostit ${S.formatRanks(e.drawn, { case: 'acc', and: true })}.`;
    }

    function playText(e) {
        const me = isMe(e.playerId, e.name);
        const fromTop = e.source === 'top';
        if (me) {
            let text;
            if (fromTop) text = e.count === 1 ? `Löit yläkortin ${S.rankWord(e.rank)}.` : `Löit yläkortit ${playedWords(e)}.`;
            else text = `Löit ${playedWords(e, 'acc')}.`;
            text += drawText(e);
            if (e.rank === '2' && e.continues) text += ' Jatka, mikä tahansa käy.';
            return text;
        }
        let text;
        if (fromTop) text = e.count === 1 ? `${e.name} löi yläkortin ${S.rankWord(e.rank)}.` : `${e.name} löi yläkortit ${playedWords(e)}.`;
        else text = `${e.name} löi ${playedWords(e, 'acc')}.`;
        if (e.rank === '2' && e.continues) text = text.replace(/\.$/, ' ja jatkaa.');
        return text;
    }

    function clearText(e) {
        const what = e.reason === 'ten' ? 'Kymppi' : `Neljä ${partitive(e.rank)}`;
        if (!e.continues) return `${what} kaatoi pinon.`;
        return isMe(e.playerId, e.name)
            ? `${what} kaatoi pinon. Jatka.`
            : `${what} kaatoi pinon. ${e.name} jatkaa.`;
    }

    function riskText(e) {
        const word = S.rankWord(e.card.rank);
        if (isMe(e.playerId, e.name)) {
            return e.ok
                ? `Riskinosto: ${word}. Se kävi, ja löit sen.${drawText(e)}${e.card.rank === '2' && e.continues ? ' Jatka, mikä tahansa käy.' : ''}`
                : `Riskinosto: ${word}. Se ei käynyt.`;
        }
        return e.ok
            ? `${e.name} teki riskinoston: ${word} kävi.`
            : `${e.name} teki riskinoston: ${word} ei käynyt.`;
    }

    function flipText(e) {
        const word = S.rankWord(e.card.rank);
        if (isMe(e.playerId, e.name)) {
            return e.ok
                ? `Käänsit alakortin: ${word}. Se kävi.${e.card.rank === '2' && e.continues ? ' Jatka, mikä tahansa käy.' : ''}`
                : `Käänsit alakortin: ${word}. Se ei käynyt.`;
        }
        return e.ok
            ? `${e.name} käänsi alakortin: ${word}.`
            : `${e.name} käänsi alakortin: ${word}. Se ei käynyt.`;
    }

    function sourceText(e) {
        if (isMe(e.playerId, e.name)) {
            if (e.source === 'top') return `Kätesi on tyhjä. Pelaat nyt yläkorteilla: ${S.formatRanks(e.top)}.`;
            if (e.source === 'bottom') return 'Yläkortit on pelattu. Pelaat nyt alakortit sokkona. Paina L kääntääksesi oikeanpuoleisen.';
            return 'Pelaat taas käsikorteilla.';
        }
        return `${e.name} pelaa nyt ${SOURCE_NOW[e.source]}.`;
    }

    function eventText(e) {
        switch (e.type) {
            case 'table-created':
                return `Loit pöydän. Pöytäkoodi on ${spellCode(e.code)}. Anna koodi muille tai lisää robotteja.`;
            case 'joined':
                if (isMe(e.playerId, e.name)) {
                    return e.spectator
                        ? 'Liityit katsojaksi. Pöytä on täynnä tai peli on käynnissä. Pääset mukaan, kun paikka vapautuu.'
                        : 'Liityit pöytään.';
                }
                return e.spectator ? `${e.name} liittyi katsojaksi.` : `${e.name} liittyi.`;
            case 'reconnected':
                return isMe(e.playerId, e.name) ? 'Yhteys palautui.' : `${e.name} palasi.`;
            case 'left':
                return e.waiting
                    ? `Pelaajan ${e.name} yhteys katkesi. Peli odottaa hänen paluutaan.`
                    : `${e.name} poistui.`;
            case 'robot-added':
                return `${isMe(null, e.byName) ? 'Lisäsit' : `${e.byName} lisäsi`} pöytään robotin ${e.name}. Pelaajia ${e.seated}/${e.max}.`;
            case 'robot-removed':
                return `${isMe(null, e.byName) ? 'Poistit' : `${e.byName} poisti`} robotin ${e.name}. Pelaajia ${e.seated}/${e.max}.`;
            case 'speed-changed':
                return `Robottien nopeus: ${ROBOT_SPEED_NAMES[e.speed]}.`;
            case 'creator-changed':
                return isMe(e.playerId, e.name)
                    ? 'Olet nyt pöydän luoja. Voit lisätä robotteja ja aloittaa pelin.'
                    : `Pöydän luoja on nyt ${e.name}.`;
            case 'to-lobby':
                return 'Palattiin odotushuoneeseen.';
            case 'table-closed':
                return 'Pöytä suljettiin, koska sitä ei käytetty.';
            case 'start': {
                const dealer = isMe(e.dealerId, e.dealerName) ? 'sinä' : e.dealerName;
                return `Peli alkoi. Pelaajat: ${e.playerNames.join(', ')}. Jakaja: ${dealer}.`;
            }
            case 'aborted':
                return `${e.name} keskeytti pelin.`;
            case 'setup-swap':
                return `${capitalize(S.rankWord(e.toTop.rank))} yläkortiksi, ${S.rankWord(e.toHand.rank)} käteen.`;
            case 'ready':
                if (isMe(e.playerId, e.name)) {
                    return e.waiting.length ? `Olet valmis. Odotetaan: ${e.waiting.join(', ')}.` : 'Olet valmis.';
                }
                return `${e.name} on valmis.`;
            case 'begin': {
                let text = 'Kaikki ovat valmiita. ';
                if (isMe(e.starterId, e.starterName)) {
                    text += e.rank ? `Sinulla on pienin käsikortti, ${S.rankWord(e.rank)}. Aloita.` : 'Sinä aloitat.';
                } else {
                    text += e.rank
                        ? `Pienin käsikortti on pelaajalla ${e.starterName}, ${S.rankWord(e.rank)}. Hän aloittaa.`
                        : `${e.starterName} aloittaa.`;
                }
                return `${text} Muiden yläkortit kuulet komennolla Alt+X.`;
            }
            case 'play':
                return playText(e);
            case 'risk':
                return riskText(e);
            case 'flip':
                return flipText(e);
            case 'clear':
                return clearText(e);
            case 'pickup':
                return isMe(e.playerId, e.name)
                    ? `Nostit pinon, ${korttia(e.count)}.`
                    : `${e.name} nosti pinon, ${korttia(e.count)}.`;
            case 'deck-empty':
                return 'Pakka loppui.';
            case 'source':
                return sourceText(e);
            case 'out':
                return isMe(e.playerId, e.name)
                    ? `Pääsit pois pelistä sijalle ${e.place}!`
                    : `${e.name} pääsi pois pelistä sijalle ${e.place}.`;
            case 'over': {
                const ranking = e.ranking.map(r => `${r.place}. ${r.name}`).join(', ');
                const who = isMe(e.loserId, e.loserName) ? 'Hävisit pelin.' : `Häviäjä: ${e.loserName}.`;
                return `Peli päättyi. ${who} Sijoitukset: ${ranking}.`;
            }
            default:
                return '';
        }
    }

    // Lyhyt merkintä pelaajan laatikkoon: "Löi 2 × 7".
    function shortMove(e) {
        switch (e.type) {
            case 'play': return `Löi ${e.count > 1 ? `${e.count} × ` : ''}${S.shortRank(e.rank)}`;
            case 'risk': return `Riskinosto: ${S.shortRank(e.card.rank)}`;
            case 'flip': return `Käänsi ${S.shortRank(e.card.rank)}`;
            case 'pickup': return `Nosti pinon (${e.count})`;
            default: return null;
        }
    }

    const OWN_MOVES = ['play', 'risk', 'flip', 'pickup'];
    const OWN_MOVE_FOLLOWUPS = ['clear', 'deck-empty', 'source', 'out', 'over', 'pickup'];
    const MOVE_FOLLOWUPS = OWN_MOVE_FOLLOWUPS;

    function isOwnMove(e) {
        return OWN_MOVES.includes(e.type) && isMe(e.playerId, e.name);
    }

    // Oma siirto ja sen seuraukset luetaan yhtenä ryhmänä heti jonon kärjestä
    // (Maijan flushOwnMove). Palvelin lähettää tapahtumat ja heti perään uuden tilan.
    function flushOwnMove(turnText) {
        clearTimeout(ui.ownMoveTimer);
        const batch = ui.ownMove;
        ui.ownMove = null;
        if (batch) announcer.addUrgent([...batch, turnText]);
        else if (turnText) announce(turnText);
    }

    // Kauanko epäonnistunut käännetty tai riskinostettu kortti näkyy pinon päällä.
    const REVEAL_MS = 1500;

    function startReveal(e) {
        clearTimeout(ui.revealTimer);
        ui.reveal = {
            card: e.card,
            mine: isMe(e.playerId, e.name),
            name: e.name,
            label: e.type === 'flip' ? 'Käännetty' : 'Riskinosto',
            prevGame: ui.state.game     // tila ennen siirtoa; palvelin lähettää uuden tilan tapahtumien jälkeen
        };
        ui.revealTimer = setTimeout(() => endReveal(true), REVEAL_MS);
    }

    function endReveal(redraw) {
        clearTimeout(ui.revealTimer);
        ui.reveal = null;
        if (redraw && ui.state) render();
    }

    function handleEvent(e) {
        const text = eventText(e);
        if (text) {
            addLog(text);
            if (e.type === 'setup-swap') {
                ui.afterSwap = text;
            } else if (isOwnMove(e) && !ui.ownMove) {
                ui.ownMove = [text];
                clearTimeout(ui.ownMoveTimer);
                ui.ownMoveTimer = setTimeout(() => flushOwnMove(null), 300);
            } else if (ui.ownMove && OWN_MOVE_FOLLOWUPS.includes(e.type)) {
                ui.ownMove.push(text);
            } else if (e.type === 'ready' && isRobot(e.playerId)) {
                // Robotit ovat valmiita heti: ei ilmoiteta erikseen, vain lokiin.
            } else {
                announce(text);
            }
            if (!['ready', 'setup-swap'].includes(e.type) && ui.state && ui.state.game) {
                // Siirron seuraukset (kaato, pinon nosto, lähteen vaihto, pois pääsy)
                // lisätään samalle riville, jotta esimerkiksi käännetty kortti ei
                // katoa näkyvistä heti perään tulevan pinon noston alle.
                const followUp = MOVE_FOLLOWUPS.includes(e.type) &&
                    !(e.type === 'pickup' && !(ui.failedReveal && ui.failedReveal.playerId === e.playerId));
                if (followUp && ui.lastEventGroup.length) ui.lastEventGroup.push(text);
                else ui.lastEventGroup = [text];
                const line = $('last-event');
                line.textContent = ui.lastEventGroup.join(' ');
                line.classList.toggle('is-clear', e.type === 'clear' || line.classList.contains('is-clear') && followUp);
            }
        }
        let move = shortMove(e);
        if (e.type === 'pickup' && ui.failedReveal && ui.failedReveal.playerId === e.playerId && ui.lastMoves[e.playerId]) {
            move = `${ui.lastMoves[e.playerId]}, ei käynyt – nosti pinon (${e.count})`;
        }
        if (move) ui.lastMoves[e.playerId] = move;

        // Käännetty tai riskinostettu kortti, joka ei käynyt, merkitään omassa kädessä.
        if (isOwnMove(e) && !(e.type === 'pickup' && ui.failedReveal)) ui.markedCard = null;
        // Uusi siirto keskeyttää edellisen kortin näyttämisen.
        if (ui.reveal && !MOVE_FOLLOWUPS.includes(e.type)) endReveal(false);
        if ((e.type === 'flip' || e.type === 'risk') && !e.ok) {
            ui.failedReveal = { playerId: e.playerId };
            if (ui.state && ui.state.game) startReveal(e);
            if (isMe(e.playerId, e.name)) {
                ui.markedCard = { id: cardId(e.card), label: e.type === 'flip' ? 'Käännetty' : 'Riskinosto' };
            }
        } else if (e.type === 'pickup' || !MOVE_FOLLOWUPS.includes(e.type)) {
            ui.failedReveal = null;   // pinon nosto käytti tiedon, tai alkoi uusi siirto
        }

        if (e.type === 'start') {
            ui.selectedRank = null;
            ui.swapHandId = null;
            ui.previousTurnKey = null;
            ui.lastMoves = {};
            ui.lastEventGroup = [];
            ui.failedReveal = null;
            ui.markedCard = null;
            ui.lastPileCount = 0;
            $('last-event').textContent = '';
            playSound('deal');
        } else if (e.type === 'clear') {
            playSound('kaada');
        } else if (e.type === 'pickup') {
            playSound('nosta');
        } else if (e.type === 'table-closed') {
            session.clear();
            ui.state = null;
            render();
        }
    }

    function setupIntro(g) {
        return `Alkuvaihto. Kädessä ${S.formatRanks(g.hand)}. Yläkortit ${S.formatRanks(g.myTop)}. ` +
            'Paina ensin käsikortin arvo ja sitten yläkortin arvo vaihtaaksesi ne. L, kun olet valmis.';
    }

    function myTurnText(g) {
        if (g.mustPlayRank) return `Sinun vuorosi. Aloita pienimmällä kortillasi: ${S.rankWord(g.mustPlayRank)}.`;
        return `Sinun vuorosi. ${pileText(g)}`;
    }

    // Kun vuoro vaihtuu, kerrotaan kuka on vuorossa. Oma vuoro saa lisäksi äänen.
    function turnChangeText() {
        const g = game();
        if (!g || g.phase === 'over') {
            ui.previousTurnKey = g ? 'over' : null;
            return null;
        }
        if (g.phase === 'setup') {
            const key = `setup:${g.myReady}`;
            if (key === ui.previousTurnKey) return null;
            ui.previousTurnKey = key;
            if (g.hand !== null && !g.myReady) {
                playTurnCue();
                return setupIntro(g);
            }
            return null;
        }
        const key = `play:${g.currentId}`;
        if (key === ui.previousTurnKey) return null;
        ui.previousTurnKey = key;
        ui.selectedRank = null;
        if (g.currentId === myId()) {
            playTurnCue();
            return myTurnText(g);
        }
        return `Vuorossa ${nameOf(g.currentId)}.`;
    }

    // ===== Piirto =====

    function createCardElement(card, { selected = false, swapPick = false, onClick = null, hidden = false, extraText = '', isNew = false, mark = '' } = {}) {
        const element = document.createElement('div');
        element.className = `card-display suit-${card.suit}`;
        element.dataset.card = cardId(card);
        if (selected) element.classList.add('is-selected');
        else if (mark) {
            element.classList.add('is-marked');
            element.dataset.mark = mark;
            extraText = extraText ? `${extraText}, ${mark.toLowerCase()}` : mark.toLowerCase();
        }
        if (swapPick) element.classList.add('is-swap-pick');
        if (isNew) element.classList.add('is-new');

        const rank = document.createElement('span');
        rank.className = 'card-rank';
        rank.setAttribute('aria-hidden', 'true');
        rank.textContent = S.shortRank(card.rank);
        const suit = document.createElement('span');
        suit.className = 'card-suit';
        suit.setAttribute('aria-hidden', 'true');
        suit.textContent = SUIT_SYMBOLS[card.suit];
        element.append(rank, suit);

        if (hidden) {
            element.setAttribute('aria-hidden', 'true');
        } else {
            // Div ei saa fokusta, joten nimi kerrotaan piilotekstinä selaustilaa varten. Maata ei kerrota.
            const label = document.createElement('span');
            label.className = 'sr-only';
            let text = S.rankWord(card.rank);
            if (selected) text += ', valittu';
            if (swapPick) text += ', vaihdetaan';
            if (extraText) text += `, ${extraText}`;
            label.textContent = text;
            element.appendChild(label);
        }
        if (onClick) {
            element.classList.add('selectable');
            element.addEventListener('click', onClick);
        }
        return element;
    }

    function cardBack() {
        const back = document.createElement('span');
        back.className = 'card-back';
        back.setAttribute('aria-hidden', 'true');
        return back;
    }

    const VIEW_HEADINGS = { start: 'start-heading', lobby: 'lobby-heading', game: 'game-heading' };
    let currentView = null;

    function showView(name) {
        if (ui.voice) ui.voice.sync(name === 'lobby' || name === 'game');
        $('start-view').hidden = name !== 'start';
        $('lobby-view').hidden = name !== 'lobby';
        $('game-view').hidden = name !== 'game';
        $('log-section').hidden = name === 'start';
        if (name === currentView) return;
        const previous = currentView;
        currentView = name;
        const active = document.activeElement;
        const focusLost = !active || active === document.body || active.closest('[hidden]');
        if (previous && focusLost) {
            const heading = $(VIEW_HEADINGS[name]);
            heading.setAttribute('tabindex', '-1');
            heading.focus();
        }
    }

    function render() {
        const state = ui.state;
        if (!state) {
            showView('start');
            document.title = 'China hand';
            return;
        }
        if (state.game) {
            showView('game');
            renderGame();
        } else {
            showView('lobby');
            renderLobby();
            document.title = `China hand – pöytä ${state.table.code}`;
        }
    }

    function memberLabel(member, state) {
        const tags = [];
        if (member.id === state.you.id) tags.push('sinä');
        if (member.isCreator) tags.push('pöydän luoja');
        if (member.type === 'robot') tags.push('robotti');
        if (member.spectator) tags.push('katsoja');
        if (!member.connected) tags.push('yhteys katkennut');
        return tags.length ? `${member.name} – ${tags.join(', ')}` : member.name;
    }

    function renderLobby() {
        const state = ui.state;
        const t = state.table;
        $('lobby-heading').textContent = `Pöytä ${t.code} – ${t.seatedCount}/${t.maxPlayers} pelaajaa`;
        $('lobby-code').textContent = t.code;

        const active = document.activeElement;
        const focusedRobot = ui.focusRobotAfterRender
            || (active && active.dataset && active.dataset.robotId) || null;
        ui.focusRobotAfterRender = null;

        const list = $('lobby-members');
        list.replaceChildren();
        for (const member of state.members) {
            const item = document.createElement('li');
            const text = document.createElement('span');
            text.textContent = memberLabel(member, state);
            item.appendChild(text);
            if (member.type === 'robot' && state.you.isCreator) {
                const remove = document.createElement('button');
                remove.type = 'button';
                remove.className = 'secondary small';
                remove.textContent = 'Poista';
                remove.setAttribute('aria-label', `Poista ${member.name}`);
                remove.dataset.robotId = member.id;
                remove.addEventListener('click', () => removeRobot(member.id));
                item.append(' ', remove);
            }
            list.appendChild(item);
        }

        if (focusedRobot === 'add-robot-button') {
            $('add-robot-button').focus();
        } else if (focusedRobot) {
            const button = list.querySelector(`[data-robot-id="${focusedRobot}"]`);
            if (button) button.focus();
            else $('add-robot-button').focus();
        }

        const isCreator = state.you.isCreator;
        $('creator-tools').hidden = !isCreator;
        const full = t.seatedCount >= t.maxPlayers;
        $('add-robot-button').setAttribute('aria-disabled', full ? 'true' : 'false');
        $('add-robot-button').textContent = full ? `Lisää robotti (pöytä täynnä, ${t.maxPlayers}/${t.maxPlayers})` : 'Lisää robotti';
        $('start-button').setAttribute('aria-disabled', t.seatedCount < t.minPlayers ? 'true' : 'false');
        $('robot-speed').value = t.robotSpeed;

        const me = state.members.find(m => m.id === state.you.id);
        if (isCreator) {
            $('lobby-info').textContent = t.seatedCount < t.minPlayers
                ? `Olet pöydän luoja. Peliin tarvitaan ${t.minPlayers}–${t.maxPlayers} pelaajaa: anna pöytäkoodi muille tai lisää robotti.`
                : 'Olet pöydän luoja. Voit lisätä robotteja tai aloittaa pelin.';
        } else {
            let text = `Odotetaan, että pöydän luoja ${t.creatorName || ''} aloittaa pelin.`;
            if (me && me.spectator) text += ' Pöytä on täynnä, joten olet katsoja.';
            $('lobby-info').textContent = text;
        }
    }

    function removeRobot(robotId) {
        const robots = ui.state.members.filter(m => m.type === 'robot');
        const index = robots.findIndex(r => r.id === robotId);
        const next = robots[index + 1] || robots[index - 1];
        ui.focusRobotAfterRender = next ? next.id : 'add-robot-button';
        socket.emit('remove-robot', { id: robotId });
    }

    function renderGame() {
        const g = game();
        const state = ui.state;

        // Valinta poistetaan, jos arvoa ei enää ole pelattavissa korteissa.
        if (ui.selectedRank && cardsOfRank(ui.selectedRank).length === 0) ui.selectedRank = null;
        if (ui.swapHandId && (g.phase !== 'setup' || !g.hand || !g.hand.some(c => cardId(c) === ui.swapHandId))) ui.swapHandId = null;

        const myTurn = isMyTurn() || (g.phase === 'setup' && isPlayer() && !g.myReady);
        const bar = $('turn-bar');
        bar.classList.toggle('is-yours', myTurn);
        const waiting = g.players.filter(p => !p.ready).map(p => p.name);
        if (g.phase === 'over') {
            bar.textContent = 'Peli päättyi.';
        } else if (g.phase === 'setup') {
            if (isPlayer() && !g.myReady) {
                bar.textContent = '▶ Alkuvaihto – vaihda halutessasi käsi- ja yläkortteja ja paina Valmis';
            } else {
                bar.textContent = `Alkuvaihto – odotetaan: ${waiting.join(', ')}`;
            }
        } else if (g.currentId === myId()) {
            bar.textContent = g.mustPlayRank
                ? `▶ Sinun vuorosi – aloita pienimmällä kortillasi (${S.shortRank(g.mustPlayRank)})`
                : `▶ Sinun vuorosi – ${pileVisual(g)}`;
        } else {
            const current = playerById(g.currentId);
            const source = current && current.source && current.source !== 'hand' ? ` (${SOURCE_NOW[current.source]})` : '';
            bar.textContent = `Vuorossa ${nameOf(g.currentId)}${source}${isRobot(g.currentId) ? ' – miettii…' : ''}`;
        }
        document.title = myTurn ? '▶ Sinun vuorosi – China hand' : 'China hand';

        // Epäonnistunut käännetty tai riskinostettu kortti näytetään hetken pinon
        // päällä ennen kuin pino siirtyy käteen: pino, omat pöytäkortit ja käsi
        // piirretään siihen asti edellisestä tilasta.
        const shown = ui.reveal ? ui.reveal.prevGame : g;
        renderPlayers(g, state);
        renderPile(shown);
        renderDeck(g);
        renderMyTable(shown);
        renderHand(shown);
        updateButtons();

        $('abort-button').hidden = !(state.you.isCreator && g.phase !== 'over');
        renderResult(g, state);
    }

    function pileVisual(g) {
        if (g.pile.count === 0) return 'pino on tyhjä';
        const run = g.pile.topRun > 1 ? `${g.pile.topRun} × ` : '';
        return `päällimmäisenä ${run}${S.shortRank(g.pile.topRank)}`;
    }

    function renderPlayers(g, state) {
        const list = $('players');
        list.replaceChildren();
        for (const player of g.players) {
            const member = state.members.find(m => m.id === player.id);
            const item = document.createElement('li');
            item.className = 'player';
            const acting = g.phase === 'play' && player.id === g.currentId;
            if (acting) {
                item.classList.add('is-current');
                const badge = document.createElement('span');
                badge.className = 'turn-badge';
                badge.textContent = '▶ VUOROSSA';
                item.appendChild(badge);
            }
            if (player.out) item.classList.add('is-out');

            const name = document.createElement('span');
            name.className = 'player-name';
            name.textContent = player.id === myId() ? `${player.name} (sinä)` : player.name;

            const meta = document.createElement('span');
            meta.className = 'player-meta';
            const details = [];
            if (member && member.type === 'robot') details.push('robotti');
            if (player.id === g.dealerId) details.push('jakaja');
            if (player.out) {
                details.push(player.id === g.loserId ? 'hävisi' : `pois, sija ${player.place}`);
            } else {
                details.push(`käsi ${player.handCount}`);
                details.push(`alakortit ${player.bottomCount}`);
                if (g.phase === 'setup') details.push(player.ready ? 'valmis' : 'vaihtaa kortteja');
            }
            if (member && !member.connected) details.push('yhteys katkennut');
            meta.textContent = details.join(' · ');
            item.append(name, meta);

            if (!player.out && player.top.length > 0) {
                const tops = document.createElement('div');
                tops.className = 'player-top';
                const label = document.createElement('span');
                label.className = 'sr-only';
                label.textContent = `Yläkortit: ${S.formatRanks(player.top)}.`;
                tops.appendChild(label);
                for (const card of player.top) tops.appendChild(createCardElement(card, { hidden: true }));
                item.appendChild(tops);
            } else if (!player.out && player.topCount > 0) {
                const hiddenTops = document.createElement('span');
                hiddenTops.className = 'player-meta';
                hiddenTops.textContent = `yläkortit ${player.topCount} (näkyvät, kun kaikki ovat valmiita)`;
                item.appendChild(hiddenTops);
            }
            const move = ui.lastMoves[player.id];
            if (move && g.phase === 'play') {
                const last = document.createElement('span');
                last.className = 'player-move';
                last.textContent = move;
                item.appendChild(last);
            }
            list.appendChild(item);
        }
    }

    function renderPile(g) {
        const pile = $('pile');
        pile.replaceChildren();
        if (ui.reveal) {
            g.pile.recent.forEach(card => pile.appendChild(createCardElement(card, { hidden: true })));
            const r = ui.reveal;
            const element = createCardElement(r.card, { extraText: `${r.label.toLowerCase()}, ei käy`, isNew: true });
            element.classList.add('is-top', 'is-reveal');
            element.dataset.mark = `${r.label} – ei käy`;
            pile.appendChild(element);
            $('pile-info').textContent = `${r.label}: ${S.shortRank(r.card.rank)} ei käy – ${r.mine ? 'nostat pinon' : `${r.name} nostaa pinon`}`;
            $('pile-hint').textContent = '';
            return;
        }
        const grew = g.pile.count > ui.lastPileCount;
        ui.lastPileCount = g.pile.count;
        if (g.pile.count === 0) {
            const empty = document.createElement('div');
            empty.className = 'pile-empty';
            empty.textContent = 'Pino on tyhjä';
            pile.appendChild(empty);
            $('pile-info').textContent = '';
            $('pile-hint').textContent = g.phase === 'play' ? 'Mikä tahansa kortti käy.' : '';
            return;
        }
        g.pile.recent.forEach((card, i) => {
            const isTop = i === g.pile.recent.length - 1;
            const element = createCardElement(card, {
                hidden: !isTop,
                extraText: isTop ? 'päällimmäinen' : '',
                isNew: isTop && grew
            });
            if (isTop) element.classList.add('is-top');
            pile.appendChild(element);
        });
        $('pile-info').textContent = `Pinossa ${korttia(g.pile.count)}`;
        const ranks = S.allowedRanks(g.pile.topRank);
        $('pile-hint').textContent = `Seuraavaksi käy: ${ranks.map(S.shortRank).join(', ')}`;
    }

    function renderDeck(g) {
        const deck = $('deck');
        deck.replaceChildren();
        if (g.deckCount > 0) deck.appendChild(cardBack());
        $('deck-count').textContent = g.deckCount > 0 ? `Pakassa ${g.deckCount}` : 'Pakka loppui';
        $('discard-count').textContent = `Kaadettu: ${g.discardCount}`;
    }

    function renderMyTable(g) {
        const area = $('table-cards-area');
        const container = $('my-table');
        container.replaceChildren();
        area.hidden = !isPlayer();
        if (!isPlayer()) return;
        const setupPick = g.phase === 'setup' && !g.myReady;
        const topPlayable = g.phase === 'play' && g.source === 'top';
        area.classList.toggle('is-current', isMyTurn() && (g.source === 'top' || g.source === 'bottom'));
        $('table-cards-heading').textContent = `Omat pöytäkortit – yläkortit ${g.myTop.length}, alakortit ${g.myBottomCount}`;

        const slots = Math.max(3, g.myTop.length, g.myBottomCount);
        for (let i = 0; i < slots; i++) {
            const slot = document.createElement('div');
            slot.className = 'table-slot';
            const hasBottom = i < g.myBottomCount;
            const top = g.myTop[i];
            if (!hasBottom && !top) slot.classList.add('is-empty');
            if (hasBottom) {
                slot.appendChild(cardBack());
                if (g.phase === 'play' && g.source === 'bottom' && i === g.myBottomCount - 1) {
                    slot.classList.add('is-next');
                    const label = document.createElement('span');
                    label.className = 'sr-only';
                    label.textContent = 'Seuraavaksi käännettävä alakortti';
                    slot.appendChild(label);
                }
            }
            if (top) {
                let onClick = null;
                if (setupPick) onClick = () => onSetupClick(top, 'top');
                else if (topPlayable) onClick = () => onPlayClick(top.rank);
                slot.appendChild(createCardElement(top, {
                    selected: topPlayable && ui.selectedRank === top.rank,
                    onClick,
                    extraText: 'yläkortti'
                }));
            }
            container.appendChild(slot);
        }
    }

    function renderHand(g) {
        const area = $('hand-area');
        const hand = $('hand');
        hand.replaceChildren();
        area.classList.toggle('is-current', isMyTurn() && g.source === 'hand');

        if (!isPlayer()) {
            $('hand-heading').textContent = 'Katsot peliä';
            const note = document.createElement('p');
            note.className = 'hand-empty';
            note.textContent = 'Pääset mukaan seuraavaan peliin.';
            hand.appendChild(note);
            return;
        }
        const cards = g.hand;
        $('hand-heading').textContent = `Oma käsi – ${korttia(cards.length)}`;
        if (cards.length === 0) {
            const note = document.createElement('p');
            note.className = 'hand-empty';
            if (g.source === 'top') note.textContent = 'Pelaat yläkorteilla – napsauta yläkorttia.';
            else if (g.source === 'bottom') note.textContent = 'Pelaat alakorteilla – paina Käännä alakortti.';
            else note.textContent = 'Kätesi on tyhjä.';
            hand.appendChild(note);
            return;
        }
        const setupPick = g.phase === 'setup' && !g.myReady;
        const sorted = S.sortRanks(cards.slice());
        let group = null;
        let groupRank = null;
        for (const card of sorted) {
            if (card.rank !== groupRank) {
                group = document.createElement('div');
                group.className = 'rank-group';
                hand.appendChild(group);
                groupRank = card.rank;
            }
            const onClick = setupPick
                ? () => onSetupClick(card, 'hand')
                : (g.phase === 'play' && g.source === 'hand' ? () => onPlayClick(card.rank) : null);
            group.appendChild(createCardElement(card, {
                selected: g.phase === 'play' && g.source === 'hand' && ui.selectedRank === card.rank,
                swapPick: setupPick && ui.swapHandId === cardId(card),
                mark: ui.markedCard && ui.markedCard.id === cardId(card) ? ui.markedCard.label : '',
                onClick
            }));
        }
    }

    function renderResult(g, state) {
        const section = $('result');
        section.hidden = g.phase !== 'over';
        if (g.phase !== 'over') return;
        const loser = playerById(g.loserId);
        $('result-loser').textContent = g.loserId === myId()
            ? 'Hävisit pelin.'
            : `Häviäjä: ${loser ? loser.name : ''}`;
        const list = $('result-ranking');
        list.replaceChildren();
        for (const id of g.finishOrder) {
            const item = document.createElement('li');
            const name = nameOf(id);
            item.textContent = id === myId() ? `${name} (sinä)` : name;
            list.appendChild(item);
        }
        $('result-creator-tools').hidden = !state.you.isCreator;
        $('result-wait').textContent = state.you.isCreator
            ? 'Uusi peli alkaa samoilla pelaajilla, ja jakovuoro siirtyy seuraavalle. Odotushuoneessa voit lisätä tai poistaa robotteja.'
            : `Odotetaan, että pöydän luoja ${state.table.creatorName || ''} aloittaa uuden pelin.`;
    }

    function setButton(id, enabled, text) {
        const button = $(id);
        button.setAttribute('aria-disabled', enabled ? 'false' : 'true');
        if (text) button.textContent = text;
    }

    function updateButtons() {
        const g = game();
        const player = isPlayer();
        for (const id of ['play-one-button', 'play-all-button', 'flip-button', 'ready-button', 'pickup-button', 'risk-button', 'clear-button']) {
            $(id).hidden = !player;
        }
        if (!player) return;
        const actions = g.allowedActions;
        const selectedCount = ui.selectedRank ? cardsOfRank(ui.selectedRank).length : 0;
        setButton('play-one-button', actions.includes('play') && selectedCount > 0, 'Lyö 1 (L)');
        setButton('play-all-button', actions.includes('play') && selectedCount > 1,
            selectedCount > 1 ? `Lyö kaikki (${selectedCount})` : 'Lyö kaikki');
        setButton('flip-button', actions.includes('flip'));
        setButton('ready-button', actions.includes('ready'));
        setButton('pickup-button', actions.includes('pick-up'));
        setButton('risk-button', actions.includes('risk'));
        setButton('clear-button', !!ui.selectedRank || !!ui.swapHandId);
    }

    function refresh() {
        if (game()) renderGame();
    }

    // ===== Toiminnot =====

    function notYourTurnText(g) {
        if (g.phase === 'over') return 'Peli on päättynyt.';
        if (g.phase === 'setup') return g.myReady ? 'Olet jo valmis. Odotetaan muita.' : 'Alkuvaihto on kesken.';
        return `Ei sinun vuorosi. Vuorossa ${nameOf(g.currentId)}.`;
    }

    // Tarkistaa selaimessa, käykö arvo, jotta selitys tulee heti. Palvelin tarkistaa silti.
    function localPlayError(g, rank) {
        if (g.mustPlayRank && rank !== g.mustPlayRank) {
            return `Aloita pienimmällä kortillasi: ${S.rankWord(g.mustPlayRank)}.`;
        }
        return S.playError(rank, g.pile.topRank);
    }

    function playCards(cards) {
        const g = game();
        const error = localPlayError(g, cards[0].rank);
        if (error) {
            respond(error);
            return;
        }
        ui.selectedRank = null;
        socket.emit('play', { cardIds: cards.map(cardId) });
    }

    // Pelivaiheen tarkistukset ennen arvon valintaa. Palauttaa virheen tai null.
    function playBlockedText(g) {
        if (g.phase !== 'play') return notYourTurnText(g);
        if (g.currentId !== myId()) return notYourTurnText(g);
        if (g.source === 'bottom') return 'Sinulla on jäljellä vain alakortteja. Paina L kääntääksesi seuraavan.';
        return null;
    }

    function noRankText(g, rank) {
        if (g.source === 'top') return `Yläkorteissasi ei ole yhtään ${partitive(rank)}.`;
        return `Sinulla ei ole yhtään ${partitive(rank)}.`;
    }

    // Arvonäppäin pelivaiheessa: yksi kortti lyödään heti, useampi valitaan ja
    // saman arvon toinen painallus lyö kaikki.
    function onRankKey(rank) {
        const g = game();
        if (g.phase === 'setup') {
            onSetupRank(rank);
            return;
        }
        const blocked = playBlockedText(g);
        if (blocked) {
            respond(blocked);
            return;
        }
        const cards = cardsOfRank(rank);
        if (cards.length === 0) {
            respond(noRankText(g, rank));
            return;
        }
        if (cards.length === 1) {
            playCards(cards);
            return;
        }
        if (ui.selectedRank === rank) {
            playCards(cards);
            return;
        }
        ui.selectedRank = rank;
        refresh();
        respond(`${S.rankWord(rank, cards.length)}. Paina ${keyOf(rank)} uudelleen lyödäksesi kaikki tai L lyödäksesi yhden.`);
    }

    // Hiiri ja kosketus kuten arvonäppäin: ainoa sen arvon kortti lyödään heti,
    // useampi valitaan ja saman arvon toinen napsautus lyö kaikki.
    function onPlayClick(rank) {
        const g = game();
        const blocked = playBlockedText(g);
        if (blocked) {
            respond(blocked);
            return;
        }
        const cards = cardsOfRank(rank);
        if (cards.length === 0) return;
        if (cards.length === 1 || ui.selectedRank === rank) {
            playCards(cards);
            return;
        }
        ui.selectedRank = rank;
        refresh();
        respond(`Valittu ${S.rankWord(rank, cards.length)}. Napsauta uudelleen lyödäksesi kaikki tai paina Lyö 1.`);
    }

    function onSetupRank(rank) {
        const g = game();
        if (g.myReady) {
            respond('Olet jo valmis. Odotetaan muita.');
            return;
        }
        if (!ui.swapHandId) {
            const card = g.hand.find(c => c.rank === rank);
            if (!card) {
                respond(g.myTop.some(c => c.rank === rank)
                    ? `${capitalize(S.rankWord(rank))} on yläkortti. Valitse ensin käsikortti.`
                    : `Kädessäsi ei ole yhtään ${partitive(rank)}.`);
                return;
            }
            onSetupClick(card, 'hand');
            return;
        }
        const top = g.myTop.find(c => c.rank === rank);
        if (!top) {
            respond(`Yläkorteissasi ei ole yhtään ${partitive(rank)}. Yläkortit: ${S.formatRanks(g.myTop)}.`);
            return;
        }
        onSetupClick(top, 'top');
    }

    function onSetupClick(card, where) {
        const g = game();
        if (g.phase !== 'setup' || g.myReady) return;
        if (where === 'hand') {
            ui.swapHandId = cardId(card);
            refresh();
            respond(`Kädestä ${S.rankWord(card.rank)}. Valitse yläkortti, jonka kanssa se vaihdetaan.`);
            return;
        }
        if (!ui.swapHandId) {
            respond('Valitse ensin käsikortti, sitten yläkortti.');
            return;
        }
        socket.emit('swap-setup', { handCardId: ui.swapHandId, topCardId: cardId(card) });
        ui.swapHandId = null;
    }

    function clearSelection() {
        const had = ui.selectedRank || ui.swapHandId;
        ui.selectedRank = null;
        ui.swapHandId = null;
        refresh();
        respond(had ? 'Valinta poistettu.' : 'Ei valintaa.');
    }

    function sendReady() {
        const g = game();
        if (!g || g.phase !== 'setup') {
            respond(g ? 'Peli on jo alkanut.' : 'Peli ei ole käynnissä.');
            return;
        }
        if (g.myReady) {
            respond('Olet jo valmis. Odotetaan muita.');
            return;
        }
        ui.swapHandId = null;
        socket.emit('ready', {});
    }

    // L: alkuvaihdossa valmis, alakorttivaiheessa käännä, muuten lyö yksi valitun arvon kortti.
    function onActionKey() {
        const g = game();
        if (!g || !isPlayer()) return;
        if (g.phase === 'setup') {
            sendReady();
            return;
        }
        if (g.phase !== 'play' || g.currentId !== myId()) {
            respond(notYourTurnText(g));
            return;
        }
        if (g.source === 'bottom') {
            socket.emit('flip', {});
            return;
        }
        if (!ui.selectedRank) {
            respond('Valitse ensin kortti painamalla sen arvoa, esimerkiksi 5 tai K.');
            return;
        }
        playCards(cardsOfRank(ui.selectedRank).slice(0, 1));
    }

    function onPlayAll() {
        const g = game();
        if (!g || !isPlayer()) return;
        const blocked = playBlockedText(g);
        if (blocked) {
            respond(blocked);
            return;
        }
        if (!ui.selectedRank) {
            respond('Valitse ensin kortti.');
            return;
        }
        const cards = cardsOfRank(ui.selectedRank);
        if (cards.length < 2) {
            respond(`Valittua arvoa on vain yksi kortti. Lyö se painikkeella Lyö 1 tai näppäimellä L.`);
            return;
        }
        playCards(cards);
    }

    function onFlip() {
        const g = game();
        if (!g || !isPlayer()) return;
        if (g.phase !== 'play' || g.currentId !== myId()) {
            respond(notYourTurnText(g));
            return;
        }
        if (g.source !== 'bottom') {
            respond('Alakortit käännetään vasta, kun käsi- ja yläkortit on pelattu.');
            return;
        }
        socket.emit('flip', {});
    }

    function onPickUp() {
        const g = game();
        if (!g || !isPlayer()) return;
        if (g.allowedActions.includes('pick-up')) {
            ui.selectedRank = null;
            socket.emit('pick-up', {});
            return;
        }
        if (g.phase !== 'play' || g.currentId !== myId()) respond(notYourTurnText(g));
        else respond('Pino on tyhjä.');
    }

    function onRisk() {
        const g = game();
        if (!g || !isPlayer()) return;
        if (g.allowedActions.includes('risk')) {
            ui.selectedRank = null;
            socket.emit('risk', {});
            return;
        }
        if (g.phase !== 'play' || g.currentId !== myId()) respond(notYourTurnText(g));
        else if (g.deckCount === 0) respond('Pakka on loppu, riskinosto ei ole mahdollinen.');
        else if (g.source !== 'hand') respond('Riskinosto on mahdollinen vain käsikorteilla.');
        else respond('Riskinosto on sallittu vain, kun mikään käsikortti ei käy.');
    }

    // ===== Lukukomennot =====

    function requireGame() {
        const g = game();
        if (!g) {
            respond('Peli ei ole käynnissä.');
            return null;
        }
        return g;
    }

    function requirePlayer() {
        const g = requireGame();
        if (!g) return null;
        if (g.hand === null) {
            respond('Katsot peliä, sinulla ei ole kortteja.');
            return null;
        }
        return g;
    }

    function listText(cards) {
        return `${korttia(cards.length)}: ${S.formatRanks(cards)}.`;
    }

    // Alt+C: pelattavat kortit alhaalta ylöspäin.
    function readPlayable() {
        const g = requirePlayer();
        if (!g) return;
        if (g.phase === 'play' && g.source === 'top') {
            respond(`Pelaat yläkorteilla. ${listText(g.myTop)}`);
            return;
        }
        if (g.phase === 'play' && g.source === 'bottom') {
            respond(`Alakortteja ${g.myBottomCount}. Ne pelataan sokkona.`);
            return;
        }
        if (g.phase === 'over' && g.hand.length === 0 && g.myTop.length === 0) {
            respond('Sinulla ei ole kortteja.');
            return;
        }
        readHand();
    }

    // Alt+G: käsikortit.
    function readHand() {
        const g = requirePlayer();
        if (!g) return;
        respond(g.hand.length ? `Kädessä ${listText(g.hand)}` : 'Kätesi on tyhjä.');
    }

    // Alt+T: omat pöytäkortit.
    function readMyTable() {
        const g = requirePlayer();
        if (!g) return;
        const top = g.myTop.length ? `Yläkortit ${S.formatRanks(g.myTop)}.` : 'Ei yläkortteja.';
        respond(`${top} Alakortteja ${g.myBottomCount}.`);
    }

    // P: pino ja pakka.
    function readPile() {
        const g = requireGame();
        if (!g) return;
        const parts = [];
        if (g.pile.count === 0) {
            parts.push('Pino on tyhjä, mikä tahansa kortti käy.');
        } else {
            parts.push(`Pinossa ${korttia(g.pile.count)}. ${pileText(g)}`);
            parts.push(allowedText(g));
        }
        if (g.mustPlayRank) parts.push(`Aloittajan on lyötävä ${S.rankWord(g.mustPlayRank, 1, 'acc')}.`);
        parts.push(g.deckCount > 0 ? `Pakassa ${korttia(g.deckCount)}.` : 'Pakka on loppu.');
        respond(parts.join(' '));
    }

    function playerSummary(p, g) {
        if (p.out) return `${p.name}: ${p.id === g.loserId ? 'hävisi' : `pois, sija ${p.place}`}`;
        const parts = [`${p.handCount} käsikorttia`];
        if (p.top.length) parts.push(`yläkortit ${S.formatRanks(p.top)}`);
        else if (p.topCount) parts.push(`${p.topCount} yläkorttia`);
        else parts.push('ei yläkortteja');
        parts.push(`${p.bottomCount} alakorttia`);
        return `${p.name}: ${parts.join(', ')}`;
    }

    // Alt+X: pelaajat vuorojärjestyksessä itsestä alkaen.
    function readPlayers() {
        const g = requireGame();
        if (!g) return;
        const players = g.players;
        let start = players.findIndex(p => p.id === myId());
        if (start === -1) start = 0;
        const parts = [];
        for (let i = 0; i < players.length; i++) {
            const p = players[(start + i) % players.length];
            if (p.id === myId()) {
                parts.push(p.out
                    ? (p.id === g.loserId ? 'Sinä hävisit' : `Sinä: pois, sija ${p.place}`)
                    : `Sinulla ${p.handCount} käsikorttia`);
            } else {
                parts.push(playerSummary(p, g));
            }
        }
        respond(`${parts.join('. ')}.`);
    }

    // Alt+V: kenen vuoro.
    function readTurn() {
        const g = requireGame();
        if (!g) return;
        if (g.phase === 'over') {
            respond('Peli on päättynyt.');
            return;
        }
        if (g.phase === 'setup') {
            const waiting = g.players.filter(p => !p.ready).map(p => (p.id === myId() ? 'sinä' : p.name));
            respond(`Alkuvaihto. Odotetaan: ${waiting.join(', ')}.`);
            return;
        }
        if (g.currentId === myId()) {
            respond(myTurnText(g));
            return;
        }
        const current = playerById(g.currentId);
        respond(`Vuorossa ${current.name}, ${SOURCE_PLAYS[current.source] || 'pelaa'}. ${pileText(g)}`);
    }

    // Alt+Y: yhteenveto.
    function readSummary() {
        const g = requireGame();
        if (!g) return;
        const parts = [`Pöytä ${spellCode(ui.state.table.code)}.`];
        parts.push(`Jakaja: ${g.dealerId === myId() ? 'sinä' : nameOf(g.dealerId)}.`);
        parts.push(g.deckCount > 0 ? `Pakassa ${korttia(g.deckCount)}.` : 'Pakka on loppu.');
        parts.push(`Kaadettu ${korttia(g.discardCount)}.`);
        const active = g.players.filter(p => !p.out).map(p => (p.id === myId() ? 'sinä' : p.name));
        if (active.length) parts.push(`Pelissä: ${active.join(', ')}.`);
        const out = g.players.filter(p => p.out && p.id !== g.loserId)
            .sort((a, b) => a.place - b.place)
            .map(p => `${p.id === myId() ? 'sinä' : p.name} sija ${p.place}`);
        if (out.length) parts.push(`Pois: ${out.join(', ')}.`);
        respond(parts.join(' '));
    }

    // ===== Näppäimistö =====

    function isTyping() {
        const el = document.activeElement;
        if (!el) return false;
        if (el.isContentEditable || el.tagName === 'TEXTAREA') return true;
        return el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit'].includes(el.type);
    }

    function handleAltKey(e) {
        const actions = {
            KeyC: readPlayable,
            KeyG: readHand,
            KeyT: readMyTable,
            KeyB: readMyTable,      // varakomento, jos Alt+T avaa selaimen valikon
            KeyX: readPlayers,
            KeyV: readTurn,
            KeyY: readSummary,
            KeyI: repeatLastAnnouncement
        };
        const action = actions[e.code];
        if (action) {
            e.preventDefault();
            action();
        }
    }

    function handlePlainKey(e) {
        const g = game();
        if (!g) return;
        const key = e.key.toLowerCase();

        // P: pöydän tapahtumat (kuten Bridgessä, Hertassa ja Kasinossa). Toimii myös katsojalle.
        if (key === 'p') {
            e.preventDefault();
            readPile();
            return;
        }
        if (g.hand === null) return;
        if (key === 'escape') {
            e.preventDefault();
            clearSelection();
            return;
        }
        if (key === 'l') {
            e.preventDefault();
            onActionKey();
            return;
        }
        if (key === 'n') {
            e.preventDefault();
            onPickUp();
            return;
        }
        if (key === 'r') {
            e.preventDefault();
            onRisk();
            return;
        }
        if (RANK_KEYS[key]) {
            e.preventDefault();
            onRankKey(RANK_KEYS[key]);
        }
    }

    // Komentokirjain G (ks. näppäinsuunnitelma.htm): G ja näppäin tekee saman kuin
    // Alt + näppäin, esim. G A = Alt + A. Komentotilan omat ilmoitukset eivät korvaa
    // viimeisintä ilmoitusta, jotta G I toistaa edelleen pelin ilmoituksen.
    function respondKeepLast(message) {
        const last = ui.lastAnnouncement;
        respond(message);
        ui.lastAnnouncement = last;
    }

    const komento = window.Komento
        ? Komento.create({ lang: 'fi', announce: respondKeepLast, isTyping })
        : null;

    function runAltCommand(e) {
        if (ui.voice && ui.voice.handleKey(e)) return;
        handleAltKey(e);
    }

    document.addEventListener('keydown', (e) => {
        if ($('confirm-dialog').open) return;
        if (isTyping()) return;
        if (e.ctrlKey || e.metaKey) return;   // myös AltGr (Ctrl+Alt) ohitetaan
        if (komento && komento.handleKey(e, runAltCommand)) return;   // G + näppäin = Alt + näppäin
        if (ui.voice && ui.voice.handleKey(e)) return;   // Alt+M ja Alt+Shift+M: puhe
        if (e.altKey) {
            if (!e.shiftKey) handleAltKey(e);
            return;
        }
        if (e.shiftKey) return;
        // Painikkeen päällä Enter ja välilyönti kuuluvat painikkeelle.
        if (e.key === 'Enter' || e.key === ' ') return;
        handlePlainKey(e);
    });

    // ===== Vahvistusikkuna =====

    function confirmDialog(text) {
        const dialog = $('confirm-dialog');
        const previousFocus = document.activeElement;
        $('confirm-text').textContent = text;
        return new Promise(resolve => {
            function finish(result) {
                dialog.removeEventListener('close', onClose);
                $('confirm-yes').onclick = null;
                $('confirm-no').onclick = null;
                if (dialog.open) dialog.close();
                if (previousFocus && previousFocus.focus) previousFocus.focus();
                resolve(result);
            }
            function onClose() {
                finish(false);
            }
            $('confirm-yes').onclick = () => finish(true);
            $('confirm-no').onclick = () => finish(false);
            dialog.addEventListener('close', onClose);
            dialog.showModal();
            $('confirm-yes').focus();
        });
    }

    // ===== Yhteys palvelimeen =====

    const socket = io('/chinahand');
    // Puhe (ks. puhe.html): mikrofoni ja muiden ääni pöydässä.
    ui.voice = window.Puhe ? Puhe.createPanel({ socket, container: $('voice-panel'), lang: 'fi', announce: respond }) : null;

    function showStartError(text) {
        $('start-error').textContent = text;
        respond(text);
    }

    socket.on('connect', () => {
        const saved = session.get();
        if (saved && saved.code && saved.token) {
            socket.emit('join-table', { code: saved.code, token: saved.token, name: saved.name, rejoinOnly: true });
        }
    });

    socket.on('disconnect', () => {
        announce('Yhteys palvelimeen katkesi. Yritetään uudelleen.');
    });

    socket.on('joined', (data) => {
        ui.myName = data.name;
        storage.set('chinahand-name', data.name);
        session.set({ code: data.code, token: data.token, name: data.name });
        $('start-error').textContent = '';
        try {
            history.replaceState(null, '', `?poyta=${data.code}`);
        } catch (e) { /* ei haittaa */ }
    });

    socket.on('join-error', (data) => {
        const saved = session.get();
        if (data.rejoin && saved && saved.code === data.code) {
            session.clear();
            if (!ui.state) {
                render();
                return;
            }
        }
        if (saved && data.missing && saved.code === data.code) session.clear();
        ui.state = null;
        render();
        showStartError(data.text);
    });

    socket.on('left-table', () => {
        session.clear();
        ui.state = null;
        ui.previousTurnKey = null;
        ui.selectedRank = null;
        ui.swapHandId = null;
        render();
        try {
            history.replaceState(null, '', location.pathname);
        } catch (e) { /* ei haittaa */ }
        respond('Poistuit pöydästä.');
    });

    socket.on('replaced', () => {
        announce('Peli avattiin toisessa ikkunassa. Tämä ikkuna ei ole enää yhteydessä peliin.');
        socket.disconnect();
    });

    window.addEventListener('beforeunload', (e) => {
        if (ui.state && socket.connected) {
            e.preventDefault();
            e.returnValue = '';
        }
    });

    socket.on('state', (state) => {
        ui.state = state;
        render();
        const g = game();
        if (ui.afterSwap && g && g.hand) {
            respond(`${ui.afterSwap} Kädessä ${S.formatRanks(g.hand)}. Yläkortit ${S.formatRanks(g.myTop)}.`);
            ui.afterSwap = null;
        }
        flushOwnMove(turnChangeText());
    });

    socket.on('game-event', (e) => {
        if (e) handleEvent(e);
    });

    socket.on('action-error', (data) => {
        respond(data.text);
    });

    // ===== Painikkeet ja asetukset =====

    $('create-form').addEventListener('submit', (e) => {
        e.preventDefault();
        unlockAudio();
        const name = $('create-name').value.trim();
        if (!name) {
            showStartError('Kirjoita nimesi.');
            $('create-name').focus();
            return;
        }
        socket.emit('create-table', { name });
    });

    $('join-form').addEventListener('submit', (e) => {
        e.preventDefault();
        unlockAudio();
        const code = $('join-code').value.trim();
        const name = $('join-name').value.trim();
        if (!/^\d{4}$/.test(code)) {
            showStartError('Pöytäkoodissa on neljä numeroa.');
            $('join-code').focus();
            return;
        }
        if (!name) {
            showStartError('Kirjoita nimesi.');
            $('join-name').focus();
            return;
        }
        socket.emit('join-table', { code, name });
    });

    $('copy-link-button').addEventListener('click', async () => {
        const link = `${location.origin}${location.pathname}?poyta=${ui.state.table.code}`;
        try {
            await navigator.clipboard.writeText(link);
            respond(`Linkki kopioitu: ${link}`);
        } catch (e) {
            respond(`Kopiointi ei onnistunut. Linkki on ${link}`);
        }
    });

    $('add-robot-button').addEventListener('click', () => socket.emit('add-robot'));
    $('robot-speed').addEventListener('change', (e) => socket.emit('set-robot-speed', { speed: e.target.value }));
    $('start-button').addEventListener('click', () => socket.emit('start-game'));
    $('new-game-button').addEventListener('click', () => socket.emit('start-game'));
    $('to-lobby-button').addEventListener('click', () => socket.emit('to-lobby'));
    $('leave-button').addEventListener('click', async () => {
        if (await confirmDialog('Poistutaanko pöydästä?')) socket.emit('leave-table');
    });
    $('play-one-button').addEventListener('click', onActionKeyFromButton);
    $('play-all-button').addEventListener('click', onPlayAll);
    $('flip-button').addEventListener('click', onFlip);
    $('ready-button').addEventListener('click', sendReady);
    $('pickup-button').addEventListener('click', onPickUp);
    $('risk-button').addEventListener('click', onRisk);
    $('clear-button').addEventListener('click', clearSelection);
    $('abort-button').addEventListener('click', async () => {
        if (await confirmDialog('Keskeytetäänkö peli kaikilta pelaajilta?')) socket.emit('abort-game');
    });

    // Lyö 1 -painike: sama kuin L pelivaiheessa, mutta ei käännä alakorttia eikä kuittaa valmiiksi.
    function onActionKeyFromButton() {
        const g = game();
        if (!g || !isPlayer()) return;
        const blocked = playBlockedText(g);
        if (blocked) {
            respond(blocked);
            return;
        }
        if (!ui.selectedRank) {
            respond('Valitse ensin kortti napsauttamalla sitä.');
            return;
        }
        playCards(cardsOfRank(ui.selectedRank).slice(0, 1));
    }

    $('sound-toggle').checked = ui.soundOn;
    $('sound-toggle').addEventListener('change', (e) => {
        ui.soundOn = e.target.checked;
        storage.set('chinahand-sound', ui.soundOn ? 'on' : 'off');
        if (ui.soundOn) unlockAudio();
    });
    $('speech-toggle').checked = ui.speechOn;
    $('speech-toggle').addEventListener('change', (e) => {
        ui.speechOn = e.target.checked;
        storage.set('chinahand-speech', ui.speechOn ? 'on' : 'off');
        if (!ui.speechOn && 'speechSynthesis' in window) window.speechSynthesis.cancel();
    });
    $('large-toggle').checked = ui.largeCards;
    document.body.classList.toggle('large-cards', ui.largeCards);
    $('large-toggle').addEventListener('change', (e) => {
        ui.largeCards = e.target.checked;
        storage.set('chinahand-large', ui.largeCards ? 'on' : 'off');
        document.body.classList.toggle('large-cards', ui.largeCards);
    });

    document.addEventListener('pointerdown', unlockAudio, { once: true });
    document.addEventListener('keydown', unlockAudio, { once: true });

    $('create-name').value = ui.myName;
    $('join-name').value = ui.myName;
    const linkCode = new URLSearchParams(location.search).get('poyta');
    if (linkCode) $('join-code').value = linkCode;
    render();
})();
