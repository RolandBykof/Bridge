// Rommin ja ginirommin yhteinen selainrunko (ks. suunnitelmat/rommi ja ginirommi.html).
// Sama kuin Hertassa: ilmoitusjono, odotushuone, tallennus, yhteydet, äänet,
// puhe ja komentokirjain G. Pelin omat osat annetaan asetuksina:
//
//   RommiPohja.start({ key, namespace, title, aceHigh, maxSelection(g), eventText(e, h),
//       turnText(g, h), turnBarText(g, h), renderTable(g, h), resultLines(g, h),
//       updateActions(g, h), plainKeys: { n: fn }, altKeys: { KeyC: fn },
//       readTable(g, h), readTurn(g, h), readScores(g, h), readSummary(g, h),
//       playersNeeded(t), isOwnMove(e, h), followups: [...], moveTypes: [...] });
//
// h (apufunktiot) annetaan pelin funktioille. Peli on englanniksi.
(function (root) {
    'use strict';

    const { SUITS, cardId, cardName, listCards, listWords, rankWord, sortCards } = root.Yhdistelmat;
    const SUIT_SYMBOLS = { spades: '♠', hearts: '♥', diamonds: '♦', clubs: '♣' };
    const SUIT_KEYS = { s: 'spades', h: 'hearts', d: 'diamonds', c: 'clubs' };
    const RANK_KEYS = {
        a: 'A', k: 'K', q: 'Q', j: 'J', t: '10', '1': '10',
        '2': '2', '3': '3', '4': '4', '5': '5', '6': '6', '7': '7', '8': '8', '9': '9'
    };
    const ALT_HAND_CODES = { KeyA: 'spades', KeyS: 'hearts', KeyD: 'diamonds', KeyF: 'clubs' };
    const MAX_LOG_ITEMS = 150;
    const MS_PER_CHAR = 45;

    function capitalize(text) {
        return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
    }

    function start(config) {
        const $ = id => document.getElementById(id);
        const KEY = config.key;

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
                try { localStorage.setItem(key, value); } catch (e) { /* ei tallenneta */ }
            },
            remove(key) {
                try { localStorage.removeItem(key); } catch (e) { /* ei tallennettu */ }
            }
        };

        const session = {
            get() {
                try { return JSON.parse(storage.get(`${KEY}-session`, 'null')); } catch (e) { return null; }
            },
            set(value) { storage.set(`${KEY}-session`, JSON.stringify(value)); },
            clear() { storage.remove(`${KEY}-session`); }
        };

        const ui = {
            state: null,
            claim: null,
            myName: storage.get(`${KEY}-name`, storage.get('hertta-name', '')),
            selected: [],
            pendingSuit: null,
            lastAnnouncement: '',
            lastMove: '',
            previousTurnKey: null,
            soundOn: storage.get(`${KEY}-sound`, 'on') === 'on',
            speechOn: storage.get(`${KEY}-speech`, 'off') === 'on'
        };

        // ===== Ilmoitukset =====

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

        function announce(message) { announcer.add(message); }
        function respond(message) { announcer.addUrgent(message); }
        function repeatLastAnnouncement() { respond(ui.lastAnnouncement || 'No earlier announcements.'); }

        function speak(message) {
            if (!ui.speechOn || !('speechSynthesis' in window)) return;
            window.speechSynthesis.cancel();
            const utterance = new SpeechSynthesisUtterance(message);
            utterance.lang = 'en-GB';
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

        function game() { return ui.state ? ui.state.game : null; }
        function myId() { return ui.state ? ui.state.you.id : null; }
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
        function who(id, name, startOfSentence = false) {
            if (isMe(id, name)) return startOfSentence ? 'You' : 'you';
            return name || nameOf(id);
        }
        function isRobot(id) {
            const member = ui.state ? ui.state.members.find(m => m.id === id) : null;
            return !!member && member.type === 'robot';
        }
        function myHand() {
            const g = game();
            return g && g.hand ? g.hand : [];
        }
        function selectedCards() {
            return ui.selected.map(id => myHand().find(card => cardId(card) === id)).filter(Boolean);
        }
        function cardsText(count) { return count === 1 ? '1 card' : `${count} cards`; }
        function pointsText(points) { return Math.abs(points) === 1 ? `${points} point` : `${points} points`; }
        function spellCode(code) { return String(code).split('').join(' '); }
        function dateText(ms) {
            return new Date(ms).toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
        }
        function creatorName() { return (ui.state && ui.state.table.creatorName) || ''; }
        function isCreator() { return !!ui.state && ui.state.you.isCreator; }

        // ===== Tapahtumat =====

        function tableEventText(e) {
            switch (e.type) {
                case 'table-created':
                    return `You created a table. The table code is ${spellCode(e.code)}. Give the code to others or add robots.`;
                case 'joined':
                    if (isMe(e.playerId, e.name)) {
                        return e.spectator
                            ? 'You joined as a spectator. The table is full or a game is running. You can play when a seat is free.'
                            : 'You joined the table.';
                    }
                    return e.spectator ? `${e.name} joined as a spectator.` : `${e.name} joined.`;
                case 'reconnected':
                    if (isMe(e.playerId, e.name)) return e.claimed ? `You rejoined the saved game as ${e.name}.` : 'Connection restored.';
                    return `${e.name} is back.`;
                case 'left':
                    return e.waiting ? `${e.name} lost connection. The game waits for them to return.` : `${e.name} left.`;
                case 'robot-added':
                    return `${isMe(null, e.byName) ? 'You' : e.byName} added ${e.name} to the table. Players ${e.seated}/${e.max}.`;
                case 'robot-removed':
                    return `${isMe(null, e.byName) ? 'You' : e.byName} removed ${e.name}. Players ${e.seated}/${e.max}.`;
                case 'creator-changed':
                    return isMe(e.playerId, e.name)
                        ? 'You are now the table creator. You can add robots and start the game.'
                        : `The table creator is now ${e.name}.`;
                case 'to-lobby':
                    return 'Returned to the lobby.';
                case 'table-closed':
                    return e.saved
                        ? `The table was closed because it was not used. The game is saved: join with table code ${spellCode(e.code)} to continue.`
                        : 'The table was closed because it was not used.';
                case 'save-changed': {
                    if (!isMe(e.playerId, e.byName)) return '';
                    if (!e.enabled) return 'You turned off saving. The saved game was deleted.';
                    const when = e.gameRunning
                        ? 'The table is saved after every deal and kept for 5 days.'
                        : 'The table will be saved when the game starts.';
                    return `You turned on saving. ${when} Continue later with table code ${spellCode(e.code)}.`;
                }
                case 'aborted':
                    return e.discarded
                        ? `${e.name} moved the table to the lobby. The saved game is kept until you start a new game or saving is turned off.`
                        : `${e.name} aborted the game.`;
                default:
                    return '';
            }
        }

        function eventText(e) {
            const own = config.eventText(e, h);
            return own !== undefined ? own : tableEventText(e);
        }

        const followups = new Set(config.followups || []);

        function flushOwnMove(turnText) {
            clearTimeout(ui.ownMoveTimer);
            const batch = ui.ownMove;
            ui.ownMove = null;
            if (batch) announcer.addUrgent([...batch, turnText]);
            else if (turnText) announce(turnText);
        }

        function handleEvent(e) {
            const text = eventText(e);
            if (text) {
                addLog(text);
                if ((config.moveTypes || []).includes(e.type)) ui.lastMove = text;
                if (config.isOwnMove(e, h)) {
                    ui.ownMove = [text];
                    clearTimeout(ui.ownMoveTimer);
                    ui.ownMoveTimer = setTimeout(() => flushOwnMove(null), 300);
                } else if (ui.ownMove && followups.has(e.type)) {
                    ui.ownMove.push(text);
                } else {
                    announce(text);
                }
            }
            if (e.type === 'start' || e.type === 'round-start' || e.type === 'resumed') {
                ui.selected = [];
                ui.previousTurnKey = null;
                ui.lastMove = '';
                playSound('deal');
            } else if (['discard', 'meld', 'lay-off', 'knock'].includes(e.type)) {
                playSound('play');
            } else if (e.type === 'draw-stock' || e.type === 'take-discard') {
                playSound('receive');
            } else if (e.type === 'table-closed') {
                if (e.saved) $('join-code').value = e.code;
                else session.clear();
                ui.state = null;
                render();
            }
        }

        // Oma vuoro alkaa tai vaihe vaihtuu: peli kertoo, mitä voi tehdä.
        function turnChangeText() {
            const g = game();
            if (!g || g.phase === 'over') {
                ui.previousTurnKey = g ? 'over' : null;
                return null;
            }
            const key = `${g.round}:${g.phase}:${g.currentId}:${g.allowedActions.join(',')}`;
            if (key === ui.previousTurnKey) return null;
            ui.previousTurnKey = key;
            const text = config.turnText(g, h);
            if (text && g.currentId === myId()) playTurnCue();
            return text;
        }

        // ===== Piirto =====

        function createCardElement(card, { selectable = false, note = '', small = false } = {}) {
            const id = cardId(card);
            const element = document.createElement('div');
            element.className = `card-display suit-${card.suit}${small ? ' is-small' : ''}`;
            element.dataset.card = id;
            const selected = selectable && ui.selected.includes(id);
            if (selected) element.classList.add('is-selected');
            const suit = document.createElement('span');
            suit.className = 'card-suit';
            suit.setAttribute('aria-hidden', 'true');
            suit.textContent = `${SUIT_SYMBOLS[card.suit]}︎`;
            const rank = document.createElement('span');
            rank.className = 'card-rank';
            rank.setAttribute('aria-hidden', 'true');
            rank.textContent = card.rank;
            const label = document.createElement('span');
            label.className = 'sr-only';
            label.textContent = cardName(card) + (selected ? ', selected' : '') + (note ? `, ${note}` : '');
            element.append(suit, rank, label);
            if (selectable) element.addEventListener('click', () => toggleCard(card.suit, card.rank));
            return element;
        }

        // Kortit rivinä (pöydän yhdistelmät, koputuksen tulos).
        function cardRow(cards, { small = true } = {}) {
            const row = document.createElement('div');
            row.className = 'card-row';
            for (const card of cards) row.appendChild(createCardElement(card, { small }));
            return row;
        }

        const VIEW_HEADINGS = { start: 'start-heading', claim: 'claim-heading', lobby: 'lobby-heading', game: 'game-heading' };
        let currentView = null;

        function showView(name) {
            if (ui.voice) ui.voice.sync(name === 'lobby' || name === 'game');
            $('start-view').hidden = name !== 'start';
            $('claim-view').hidden = name !== 'claim';
            $('lobby-view').hidden = name !== 'lobby';
            $('game-view').hidden = name !== 'game';
            $('log-section').hidden = name === 'start' || name === 'claim';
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
                if (ui.claim) {
                    showView('claim');
                    renderClaim();
                    document.title = `${config.title} – saved table ${ui.claim.code}`;
                    return;
                }
                showView('start');
                document.title = config.title;
                return;
            }
            if (state.game) {
                showView('game');
                renderGame();
            } else {
                showView('lobby');
                renderLobby();
                document.title = `${config.title} – table ${state.table.code}`;
            }
            renderSave(state, 'lobby');
            renderSave(state, 'game');
        }

        function memberLabel(member, state) {
            const tags = [];
            const resuming = state.table.resuming;
            const saved = resuming && resuming.players.find(p => p.id === member.id);
            if (member.id === state.you.id) tags.push('you');
            if (member.isCreator) tags.push('table creator');
            if (member.type === 'robot') tags.push('robot');
            if (saved && Number.isFinite(saved.score)) tags.push(pointsText(saved.score));
            if (member.spectator) tags.push('spectator');
            if (!member.connected) tags.push(saved ? 'not back yet' : 'connection lost');
            return tags.length ? `${member.name} – ${tags.join(', ')}` : member.name;
        }

        function saveInfoText(state) {
            const save = state.table.save;
            const code = state.table.code;
            if (!save.enabled) return 'The table is not saved. If everyone leaves, the scores are lost.';
            if (save.failed) return 'Saving failed on the server. The scores may be lost if everyone leaves.';
            if (!save.expiresAt) return `The table will be saved when the game starts. Continue later with table code ${code}.`;
            return `Saved until ${dateText(save.expiresAt)}. Continue later with table code ${code}. A deal that is not finished is dealt again.`;
        }

        function renderSave(state, where) {
            $(`save-control-${where}`).hidden = !state.you.isCreator;
            $(`save-toggle-${where}`).checked = state.table.save.enabled;
            $(`save-info-${where}`).textContent = saveInfoText(state);
        }

        function renderClaim() {
            const claim = ui.claim;
            $('claim-heading').textContent = `Saved game – table ${claim.code}, deal ${claim.round}`;
            const container = $('claim-options');
            const previous = container.querySelector('input:checked');
            const previousValue = previous ? previous.value : null;
            container.replaceChildren();
            const free = claim.players.filter(p => !p.robot && !p.connected);
            const typed = (claim.name || ui.myName || '').toLowerCase();
            const match = free.find(p => p.name.toLowerCase() === typed);
            const selectable = value => value === 'spectator' || free.some(p => p.id === value);
            const preselect = previousValue && selectable(previousValue)
                ? previousValue
                : (match ? match.id : free.length ? free[0].id : 'spectator');
            function option(value, text, disabled) {
                const label = document.createElement('label');
                const input = document.createElement('input');
                input.type = 'radio';
                input.name = 'claim';
                input.value = value;
                input.disabled = disabled;
                input.checked = !disabled && value === preselect;
                label.append(input, ` ${text}`);
                container.appendChild(label);
            }
            for (const p of claim.players.filter(p => !p.robot)) {
                const score = Number.isFinite(p.score) ? ` – ${pointsText(p.score)}` : '';
                option(p.id, `${p.name}${score}${p.connected ? ' (already at the table)' : ''}`, p.connected);
            }
            option('spectator', 'I am not one of these players – watch as a spectator', false);
            const robots = claim.players.filter(p => p.robot)
                .map(p => (Number.isFinite(p.score) ? `${p.name} (${pointsText(p.score)})` : p.name));
            $('claim-robots').textContent = robots.length
                ? `${listWords(robots)} ${robots.length === 1 ? 'continues' : 'continue'} automatically.`
                : '';
        }

        function renderLobby() {
            const state = ui.state;
            const t = state.table;
            $('lobby-heading').textContent = `Table ${t.code} – ${t.seatedCount}/${t.maxPlayers} players`;
            $('lobby-code').textContent = t.code;
            const active = document.activeElement;
            const focusedRobot = ui.focusRobotAfterRender || (active && active.dataset && active.dataset.robotId) || null;
            ui.focusRobotAfterRender = null;
            const list = $('lobby-members');
            list.replaceChildren();
            for (const member of state.members) {
                const item = document.createElement('li');
                const text = document.createElement('span');
                text.textContent = memberLabel(member, state);
                item.appendChild(text);
                if (member.type === 'robot' && state.you.isCreator && !t.resuming) {
                    const remove = document.createElement('button');
                    remove.type = 'button';
                    remove.className = 'secondary small';
                    remove.textContent = 'Remove';
                    remove.setAttribute('aria-label', `Remove ${member.name}`);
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
            const me = state.members.find(m => m.id === state.you.id);
            // Pelin oma osa odotushuoneessa (esim. rommin asetukset).
            if (config.renderLobby) config.renderLobby(state, h);
            if (t.resuming) {
                renderResumingLobby(state, me);
                return;
            }
            $('resume-tools').hidden = true;
            $('creator-tools').hidden = !state.you.isCreator;
            const full = t.seatedCount >= t.maxPlayers;
            $('add-robot-button').setAttribute('aria-disabled', full ? 'true' : 'false');
            $('add-robot-button').textContent = full ? `Add robot (table full, ${t.maxPlayers}/${t.maxPlayers})` : 'Add robot';
            $('start-button').setAttribute('aria-disabled', t.seatedCount < t.minPlayers ? 'true' : 'false');
            if (state.you.isCreator) {
                const missing = t.minPlayers - t.seatedCount;
                $('lobby-info').textContent = missing > 0
                    ? `You are the table creator. ${config.playersNeeded(t)} Give the table code to others or add ${missing === 1 ? 'a robot' : `${missing} robots`}.`
                    : 'You are the table creator. You can start the game.';
            } else {
                let text = `Waiting for the table creator ${t.creatorName || ''} to start the game.`;
                if (me && me.spectator) text += ' The table is full, so you are a spectator.';
                $('lobby-info').textContent = text;
            }
        }

        function renderResumingLobby(state, me) {
            const t = state.table;
            const r = t.resuming;
            $('lobby-heading').textContent = `Table ${t.code} – saved game, deal ${r.round}`;
            $('creator-tools').hidden = true;
            $('resume-tools').hidden = !state.you.isCreator;
            const missing = r.players.filter(p => !p.robot && !p.connected).map(p => p.name);
            $('resume-button').setAttribute('aria-disabled', missing.length ? 'true' : 'false');
            let text;
            if (state.you.isCreator) {
                text = missing.length
                    ? `Saved game. Still waiting for ${listWords(missing)}. When everyone is back, you can continue the game.`
                    : 'Everyone is back. Press Continue saved game to deal the next deal.';
            } else {
                text = missing.length
                    ? `Saved game. Still waiting for ${listWords(missing)}.`
                    : `Everyone is back. Waiting for the table creator ${t.creatorName || ''} to continue the game.`;
            }
            if (!(me && me.saved)) text += ' You are watching this game.';
            $('lobby-info').textContent = text;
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
            const isPlayer = g.hand !== null;
            ui.selected = ui.selected.filter(id => myHand().some(c => cardId(c) === id)).slice(0, config.maxSelection(g));
            const myTurn = g.currentId === myId();
            const bar = $('turn-bar');
            bar.classList.toggle('is-yours', myTurn);
            bar.textContent = config.turnBarText(g, h);
            document.title = myTurn ? `Your turn – ${config.title}` : config.title;
            renderPlayers(g, state);
            config.renderTable(g, h);
            renderHand(g, isPlayer, myTurn);
            config.updateActions(g, h);
            $('abort-button').hidden = !(state.you.isCreator && g.phase !== 'over');
            renderResult(g, state);
        }

        function renderPlayers(g, state) {
            const list = $('players');
            list.replaceChildren();
            for (const player of g.players) {
                const member = state.members.find(m => m.id === player.id);
                const item = document.createElement('li');
                item.className = 'player';
                if (player.id === g.currentId) {
                    item.classList.add('is-current');
                    const badge = document.createElement('span');
                    badge.className = 'turn-badge';
                    badge.textContent = 'TO PLAY';
                    item.appendChild(badge);
                }
                const name = document.createElement('span');
                name.className = 'player-name';
                name.textContent = player.id === myId() ? `${player.name} (you)` : player.name;
                const meta = document.createElement('span');
                meta.className = 'player-meta';
                const details = [];
                if (member && member.type === 'robot') details.push('robot');
                if (player.id === g.dealerId) details.push('dealer');
                details.push(cardsText(player.cardCount));
                details.push(...config.playerDetails(player, g, h));
                if (member && !member.connected) details.push('connection lost');
                meta.textContent = details.join(' · ');
                item.append(name, meta);
                list.appendChild(item);
            }
        }

        function renderHand(g, isPlayer, myTurn) {
            const area = $('hand-area');
            const hand = $('hand');
            area.classList.toggle('is-current', myTurn);
            hand.replaceChildren();
            if (!isPlayer) {
                $('hand-heading').textContent = 'You are watching';
                const note = document.createElement('p');
                note.className = 'hand-empty';
                note.textContent = 'You can join the next game.';
                hand.appendChild(note);
                return;
            }
            const cards = sortCards(myHand().slice(), { aceHigh: config.aceHigh });
            const chosen = selectedCards();
            let heading = `Your hand – ${cardsText(cards.length)}`;
            if (chosen.length === 1) heading += `, selected ${cardName(chosen[0])}`;
            else if (chosen.length > 1) heading += `, ${chosen.length} selected`;
            $('hand-heading').textContent = heading;
            if (cards.length === 0) {
                const note = document.createElement('p');
                note.className = 'hand-empty';
                note.textContent = 'Your hand is empty.';
                hand.appendChild(note);
                return;
            }
            for (const suit of SUITS) {
                const ofSuit = cards.filter(c => c.suit === suit);
                if (ofSuit.length === 0) continue;
                const row = document.createElement('div');
                row.className = 'suit-row';
                for (const card of ofSuit) {
                    const note = cardId(card) === g.drawnFromDiscard ? 'taken from the discard pile' : '';
                    const element = createCardElement(card, { selectable: true, note });
                    if (note) element.classList.add('is-received');
                    row.appendChild(element);
                }
                hand.appendChild(row);
            }
        }

        function renderResult(g, state) {
            const section = $('result');
            const show = g.phase === 'round-over' || g.phase === 'over';
            section.hidden = !show;
            if (!show) return;
            const over = g.phase === 'over';
            $('result-heading').textContent = over ? 'Game over' : `Deal ${g.round} over`;
            const details = $('result-details');
            details.replaceChildren();
            for (const line of config.resultLines(g, h)) {
                if (line instanceof Node) {
                    details.appendChild(line);
                } else {
                    const p = document.createElement('p');
                    p.textContent = line;
                    details.appendChild(p);
                }
            }
            renderScoreTable(g);
            const canNext = g.allowedActions.includes('next-round');
            $('next-round-button').hidden = !canNext;
            $('new-game-button').hidden = !(over && state.you.isCreator);
            $('to-lobby-button').hidden = !(over && state.you.isCreator);
            if (!over) {
                $('result-wait').textContent = canNext
                    ? 'You are the table creator. Start the next deal (N) when everyone has seen the result.'
                    : `Waiting for the table creator ${state.table.creatorName || ''} to start the next deal.`;
            } else {
                $('result-wait').textContent = state.you.isCreator
                    ? 'A new game starts with the same players. In the lobby you can add or remove robots.'
                    : `Waiting for the table creator ${state.table.creatorName || ''} to start a new game.`;
            }
        }

        function renderScoreTable(g) {
            const table = $('score-table');
            const head = table.querySelector('thead');
            const body = table.querySelector('tbody');
            const headRow = document.createElement('tr');
            for (const text of ['Player', ...g.history.map(x => `Deal ${x.round}`), 'Total']) {
                const th = document.createElement('th');
                th.scope = 'col';
                th.textContent = text;
                headRow.appendChild(th);
            }
            head.replaceChildren(headRow);
            body.replaceChildren();
            g.players.forEach((player, i) => {
                const row = document.createElement('tr');
                if (g.winnerIds.includes(player.id)) row.classList.add('is-winner');
                const th = document.createElement('th');
                th.scope = 'row';
                th.textContent = player.id === myId() ? `${player.name} (you)` : player.name;
                row.appendChild(th);
                for (const x of g.history) {
                    const td = document.createElement('td');
                    td.textContent = x.points[i];
                    row.appendChild(td);
                }
                const total = document.createElement('td');
                total.className = 'total';
                total.textContent = player.score;
                row.appendChild(total);
                body.appendChild(row);
            });
        }

        function refresh() {
            const g = game();
            if (!g) return;
            renderGame();
        }

        // ===== Valinta =====

        // Saman kortin valinta uudelleen poistaa sen. Ginissä valittuna on yksi
        // kortti (uusi valinta korvaa edellisen), rommissa useita.
        function toggleCard(suit, rank) {
            const g = game();
            if (!g || g.hand === null) return;
            const card = myHand().find(c => c.suit === suit && c.rank === rank);
            const name = cardName({ suit, rank });
            if (!card) {
                respond(`You do not have the ${name}.`);
                return;
            }
            const id = cardId(card);
            if (ui.selected.includes(id)) {
                ui.selected = ui.selected.filter(s => s !== id);
                refresh();
                respond(`Deselected ${name}.${selectionSuffix()}`);
                return;
            }
            const max = config.maxSelection(g);
            if (max === 1) ui.selected = [id];
            else ui.selected.push(id);
            refresh();
            respond(`Selected ${name}.${selectionSuffix()}${config.selectionHint ? config.selectionHint(g, h) : ''}`);
        }

        function selectionSuffix() {
            const g = game();
            if (!g || config.maxSelection(g) === 1 || ui.selected.length < 2) return '';
            return ` ${ui.selected.length} selected.`;
        }

        function clearSelection() {
            const chosen = selectedCards();
            ui.selected = [];
            ui.pendingSuit = null;
            refresh();
            respond(chosen.length ? `Selection cleared: ${listCards(chosen)}.` : 'No cards selected.');
        }

        // ===== Lukukomennot =====

        function requireGame() {
            const g = game();
            if (!g) respond('No game is running.');
            return g;
        }

        function requireHand() {
            const g = game();
            if (!g || g.hand === null) {
                respond('You do not have a hand.');
                return null;
            }
            return g;
        }

        function readSuit(suit) {
            const g = requireHand();
            if (!g) return;
            const cards = sortCards(myHand().filter(c => c.suit === suit), { aceHigh: config.aceHigh }).reverse();
            if (cards.length === 0) {
                respond(`No ${suit}.`);
                return;
            }
            const ranks = cards.map(c => rankWord(c.rank) + (ui.selected.includes(cardId(c)) ? ' (selected)' : '')).join(', ');
            respond(`${cards.length} ${cards.length === 1 ? suit.slice(0, -1) : suit}: ${ranks}.`);
        }

        function readHand() {
            if (!requireHand()) return;
            const cards = sortCards(myHand().slice(), { aceHigh: config.aceHigh });
            if (cards.length === 0) {
                respond('Your hand is empty.');
                return;
            }
            const parts = SUITS.map(suit => {
                const ofSuit = cards.filter(c => c.suit === suit).reverse();
                if (ofSuit.length === 0) return null;
                return `${capitalize(suit)}: ${ofSuit.map(c => rankWord(c.rank)).join(', ')}`;
            }).filter(Boolean);
            respond(`${cardsText(cards.length)}. ${parts.join('. ')}.`);
        }

        function readLastMove() {
            if (!requireGame()) return;
            respond(ui.lastMove || 'No moves yet this deal.');
        }

        function readSummary() {
            const g = requireGame();
            if (!g) return;
            const parts = [`Table ${spellCode(ui.state.table.code)}. Deal ${g.round}.`];
            parts.push(`Dealer: ${g.dealerId === myId() ? 'you' : nameOf(g.dealerId)}.`);
            parts.push(`Stock: ${cardsText(g.stockCount)}.`);
            parts.push(...config.summaryParts(g, h));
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
                KeyG: readHand,
                KeyO: readLastMove,
                KeyV: () => { const g = requireGame(); if (g) config.readTurn(g, h); },
                KeyX: () => { const g = requireGame(); if (g) config.readScores(g, h); },
                KeyY: readSummary,
                KeyI: repeatLastAnnouncement
            };
            for (const [code, fn] of Object.entries(config.altKeys || {})) {
                actions[code] = () => { const g = requireGame(); if (g) fn(g, h); };
            }
            if (ALT_HAND_CODES[e.code]) {
                e.preventDefault();
                readSuit(ALT_HAND_CODES[e.code]);
                return;
            }
            const action = actions[e.code];
            if (action) {
                e.preventDefault();
                action();
            }
        }

        function handlePlainKey(e) {
            const g = game();
            const key = e.key.toLowerCase();
            if (g && key === 'p') {
                e.preventDefault();
                ui.pendingSuit = null;
                config.readTable(g, h);
                return;
            }
            if (!g) return;
            if (key === 'n' && g.allowedActions.includes('next-round')) {
                e.preventDefault();
                socket.emit('next-round');
                return;
            }
            if (g.hand === null) return;
            if (key === 'escape' || key === 'backspace') {
                e.preventDefault();
                clearSelection();
                return;
            }
            const handler = config.plainKeys[key];
            if (handler && !(ui.pendingSuit && RANK_KEYS[key])) {
                e.preventDefault();
                ui.pendingSuit = null;
                handler(g, h);
                return;
            }
            if (SUIT_KEYS[key]) {
                e.preventDefault();
                ui.pendingSuit = SUIT_KEYS[key];
                respond(`${capitalize(ui.pendingSuit)}, enter rank.`);
                return;
            }
            if (ui.pendingSuit && RANK_KEYS[key]) {
                e.preventDefault();
                const suit = ui.pendingSuit;
                ui.pendingSuit = null;
                toggleCard(suit, RANK_KEYS[key]);
            }
        }

        function respondKeepLast(message) {
            const last = ui.lastAnnouncement;
            respond(message);
            ui.lastAnnouncement = last;
        }

        const komento = root.Komento ? root.Komento.create({ lang: 'en', announce: respondKeepLast, isTyping }) : null;

        function runAltCommand(e) {
            if (ui.voice && ui.voice.handleKey(e)) return;
            handleAltKey(e);
        }

        function dialogOpen() {
            return Array.from(document.querySelectorAll('dialog')).some(d => d.open);
        }

        document.addEventListener('keydown', (e) => {
            if (dialogOpen()) return;
            if (isTyping()) return;
            if (e.ctrlKey || e.metaKey) return;
            if (komento && komento.handleKey(e, runAltCommand)) return;
            if (ui.voice && ui.voice.handleKey(e)) return;
            if (e.altKey) {
                if (!e.shiftKey) handleAltKey(e);
                return;
            }
            if (e.shiftKey) return;
            handlePlainKey(e);
        });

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
                function onClose() { finish(false); }
                $('confirm-yes').onclick = () => finish(true);
                $('confirm-no').onclick = () => finish(false);
                dialog.addEventListener('close', onClose);
                dialog.showModal();
                $('confirm-yes').focus();
            });
        }

        // ===== Yhteys palvelimeen =====

        const socket = root.io(config.namespace);
        ui.voice = root.Puhe ? root.Puhe.createPanel({ socket, container: $('voice-panel'), lang: 'en', announce: respond }) : null;

        // Pelin toiminto palvelimelle. Valinta tyhjennetään, kun kortti lähtee kädestä.
        function send(event, data = {}) {
            socket.emit(event, data);
        }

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
        socket.on('disconnect', () => announce('Lost connection to the server. Trying to reconnect.'));
        socket.on('joined', (data) => {
            ui.claim = null;
            ui.myName = data.name;
            storage.set(`${KEY}-name`, data.name);
            session.set({ code: data.code, token: data.token, name: data.name });
            $('start-error').textContent = '';
            try { history.replaceState(null, '', `?table=${data.code}`); } catch (e) { /* ei haittaa */ }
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
            ui.claim = null;
            render();
            showStartError(data.text);
        });
        socket.on('choose-player', (data) => {
            ui.state = null;
            ui.claim = data;
            $('claim-error').textContent = data.taken ? 'That player is already at the table. Choose again.' : '';
            render();
            const intro = data.taken ? 'That player is already at the table. ' : '';
            respond(`${intro}Saved game found at table ${spellCode(data.code)}, deal ${data.round}. Choose who you are, then press Continue.`);
        });
        socket.on('left-table', () => {
            session.clear();
            ui.state = null;
            ui.previousTurnKey = null;
            ui.selected = [];
            render();
            try { history.replaceState(null, '', location.pathname); } catch (e) { /* ei haittaa */ }
            respond('You left the table.');
        });
        socket.on('replaced', () => {
            announce('The game was opened in another window. This window is no longer connected to the game.');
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
            flushOwnMove(turnChangeText());
        });
        socket.on('game-event', handleEvent);
        socket.on('action-error', (data) => respond(data.text));

        // ===== Painikkeet =====

        $('create-form').addEventListener('submit', (e) => {
            e.preventDefault();
            unlockAudio();
            const name = $('create-name').value.trim();
            if (!name) {
                showStartError('Enter your name.');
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
                showStartError('The table code has four digits.');
                $('join-code').focus();
                return;
            }
            if (!name) {
                showStartError('Enter your name.');
                $('join-name').focus();
                return;
            }
            socket.emit('join-table', { code, name });
        });
        $('claim-form').addEventListener('submit', (e) => {
            e.preventDefault();
            const claim = ui.claim;
            if (!claim) return;
            const chosen = $('claim-options').querySelector('input:checked');
            if (!chosen) {
                $('claim-error').textContent = 'Choose who you are.';
                respond('Choose who you are.');
                return;
            }
            const name = claim.name || ui.myName;
            if (chosen.value === 'spectator') {
                if (!name) {
                    ui.claim = null;
                    render();
                    showStartError('Enter your name and join again to watch.');
                    return;
                }
                socket.emit('join-table', { code: claim.code, name, spectator: true });
            } else {
                socket.emit('join-table', { code: claim.code, name, claimId: chosen.value });
            }
        });
        $('claim-cancel').addEventListener('click', () => {
            ui.claim = null;
            render();
        });
        $('resume-button').addEventListener('click', () => socket.emit('resume-game'));
        $('discard-button').addEventListener('click', async () => {
            if (await confirmDialog('Go to the lobby? The save is kept until you start a new game or turn saving off.')) {
                socket.emit('abort-game');
            }
        });
        for (const where of ['lobby', 'game']) {
            $(`save-toggle-${where}`).addEventListener('change', (e) => socket.emit('set-save', { enabled: e.target.checked }));
        }
        $('copy-link-button').addEventListener('click', async () => {
            const link = `${location.origin}${location.pathname}?table=${ui.state.table.code}`;
            try {
                await navigator.clipboard.writeText(link);
                respond(`Link copied: ${link}`);
            } catch (e) {
                respond(`Copying failed. The link is ${link}`);
            }
        });
        $('add-robot-button').addEventListener('click', () => socket.emit('add-robot'));
        $('start-button').addEventListener('click', () => socket.emit('start-game'));
        $('next-round-button').addEventListener('click', () => socket.emit('next-round'));
        $('new-game-button').addEventListener('click', () => socket.emit('start-game'));
        $('to-lobby-button').addEventListener('click', () => socket.emit('to-lobby'));
        $('leave-button').addEventListener('click', async () => {
            if (await confirmDialog('Leave the table?')) socket.emit('leave-table');
        });
        $('clear-button').addEventListener('click', clearSelection);
        $('abort-button').addEventListener('click', async () => {
            if (await confirmDialog('Abort the game for all players?')) socket.emit('abort-game');
        });
        $('sound-toggle').checked = ui.soundOn;
        $('sound-toggle').addEventListener('change', (e) => {
            ui.soundOn = e.target.checked;
            storage.set(`${KEY}-sound`, ui.soundOn ? 'on' : 'off');
            if (ui.soundOn) unlockAudio();
        });
        $('speech-toggle').checked = ui.speechOn;
        $('speech-toggle').addEventListener('change', (e) => {
            ui.speechOn = e.target.checked;
            storage.set(`${KEY}-speech`, ui.speechOn ? 'on' : 'off');
            if (!ui.speechOn && 'speechSynthesis' in window) window.speechSynthesis.cancel();
        });
        document.addEventListener('pointerdown', unlockAudio, { once: true });
        document.addEventListener('keydown', unlockAudio, { once: true });

        // Pelin funktioille annettavat apufunktiot.
        const h = {
            $, ui, socket, send, respond, announce, render: refresh, confirmDialog,
            game, myId, isMe, who, nameOf, playerById, isRobot, isCreator, creatorName,
            myHand, selectedCards, clearSelection: () => { ui.selected = []; ui.pendingSuit = null; },
            cardsText, pointsText, spellCode, capitalize,
            cardName, listCards, listWords, rankWord,
            createCardElement, cardRow
        };

        $('create-name').value = ui.myName;
        $('join-name').value = ui.myName;
        const linkCode = new URLSearchParams(location.search).get('table');
        if (linkCode) $('join-code').value = linkCode;
        if (config.init) config.init(h);
        render();
        return h;
    }

    root.RommiPohja = { start, capitalize };
})(typeof window !== 'undefined' ? window : this);
