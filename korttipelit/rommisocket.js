'use strict';
// Rommin ja ginirommin yhteinen Socket.IO-kerros (ks. suunnitelmat/rommi ja
// ginirommi.html). Sama runko kuin Hertassa: pöydät (poydat.js), tallennus
// (tallennus.js), puhe (puhe.js) ja robotit. Peli annetaan parametrina:
//
//   require('../korttipelit/rommisocket').attachRummyGame(io, {
//       namespace: '/ginirommi', saveName: 'ginirommi', label: 'Gin Rummy',
//       Game, GameError, robotti, minPlayers: 2, maxPlayers: 2, actions: { ... }
//   });
//
// Pelin on tarjottava actorId() (kuka toimii nyt), getView(), moves, phase,
// toProgress(), nextRound() ja staattinen publicEvent(). Robotti antaa
// decide(view), fallback(view) ja apply(game, id, move). Pelit ovat englanniksi.

const { Tables, TableError } = require('./poydat.js');
const { attachTableVoice, leaveTableVoiceOf } = require('./puhe.js');
const { SaveStore } = require('./tallennus.js');

const ROBOT_BASE_DELAY_MS = 1200;   // robotin odotus ennen siirtoa; lisäksi lukuaika
const ROBOTS_ONLY_DELAY_MS = 800;
const MAINTENANCE_INTERVAL_MS = 60 * 1000;
const PURGE_EVERY = 60;
// Sama 45 ms/merkki kuin selaimen ilmoitusjonossa.
const MS_PER_CHAR = 45;

function estimateReadingMs(events) {
    let chars = 0;
    for (const e of events) {
        if (['draw-stock', 'take-discard', 'discard', 'pass-upcard'].includes(e.type)) chars += 30;
        else if (e.type === 'meld' || e.type === 'lay-off') chars += 50;
        else chars += 60;
    }
    return Math.min(4000, chars * MS_PER_CHAR);
}

function attachRummyGame(io, config, options = {}) {
    const { Game, GameError, robotti, minPlayers, maxPlayers, saveName, label } = config;
    // Pöydän asetukset (valinnainen): config.cleanSettings(raw) palauttaa
    // kelvolliset asetukset oletuksineen. Pelin on tarjottava applySettings().
    const cleanSettings = config.cleanSettings || null;
    const nsp = io.of(options.namespace || config.namespace);
    const now = options.now || Date.now;
    const store = new SaveStore({ dir: options.saveDir, game: saveName, now });
    const tables = new Tables({
        rng: options.rng || Math.random,
        now,
        createGame: (players, gameOptions) => new Game(players, gameOptions),
        restoreGame: (players, progress, gameOptions) => new Game(players, { ...gameOptions, progress }),
        isReserved: code => store.exists(code),
        minPlayers,
        maxPlayers,
        lang: 'en'
    });
    const robotDelay = options.robotDelayMs;   // testeissä kiinteä lyhyt viive

    if (options.app) {
        options.app.get(`${config.namespace}/health`, (req, res) => {
            res.json({ status: 'OK', tables: tables.size, uptime: process.uptime() });
        });
    }

    // ===== Lähetys =====

    function memberView(table, member) {
        const creator = table.creator();
        return {
            table: {
                code: table.code,
                creatorName: creator ? creator.name : null,
                minPlayers,
                maxPlayers,
                seatedCount: table.seated().length,
                settings: table.gameSettings || null,
                save: { enabled: table.saveEnabled, expiresAt: table.saveExpiresAt, failed: !!table.saveFailed },
                resuming: table.resuming ? resumingView(table) : null
            },
            you: { id: member.id, name: member.name, isCreator: table.isCreator(member) },
            members: table.members.map(m => ({
                id: m.id, name: m.name, type: m.type, connected: m.connected,
                isCreator: table.isCreator(m), spectator: table.isSpectator(m), saved: table.isSavedPlayer(m)
            })),
            game: table.game ? gameView(table, member) : null
        };
    }

    // Seuraavan jaon voi aloittaa vain pöydän luoja (myös katsojana).
    function gameView(table, member) {
        const view = table.game.getView(table.inGame(member) ? member.id : null);
        view.allowedActions = view.allowedActions.filter(a => a !== 'next-round');
        if (view.phase === 'round-over' && table.isCreator(member)) view.allowedActions.push('next-round');
        return view;
    }

    function resumingView(table) {
        const progress = table.resuming.progress;
        const scores = Array.isArray(progress.scores) ? progress.scores : [];
        return {
            round: progress.round,
            players: table.resuming.playerIds.map((id, i) => {
                const m = table.member(id);
                return { id, name: m.name, robot: m.type === 'robot', connected: m.connected, score: scores[i] };
            })
        };
    }

    // ===== Tallennus =====

    function writeSave(table) {
        const game = table.game;
        if (!table.saveEnabled || !game || game.phase === 'over') return;
        try {
            table.saveExpiresAt = store.save(table.code, {
                ...table.toSnapshot(game.players.map(p => p.id)),
                progress: game.toProgress()
            });
            table.saveFailed = false;
        } catch (err) {
            table.saveFailed = true;
            console.error(`${label}: pöytää ${table.code} ei voitu tallentaa: ${err.message}`);
        }
    }

    function removeSave(table) {
        store.remove(table.code);
        table.saveExpiresAt = null;
    }

    function persist(table, events) {
        if (events.some(e => e.type === 'over')) {
            removeSave(table);
        } else if (events.some(e => e.type === 'start' || e.type === 'round-over' || e.type === 'resumed')) {
            writeSave(table);
        }
    }

    function restoreSaved(code) {
        const snapshot = store.load(code);
        if (!snapshot) return null;
        const table = tables.restore(snapshot);
        if (!table) {
            console.error(`${label}: tallennettua pöytää ${code} ei voitu lukea.`);
            store.remove(code);
            return null;
        }
        // Tallennettu peli jatkuu omilla asetuksillaan.
        if (cleanSettings) table.gameSettings = cleanSettings(snapshot.progress && snapshot.progress.settings);
        return table;
    }

    function humansOnline(table) {
        return table.members.filter(m => m.type === 'human' && m.connected && m.socketId);
    }

    function broadcastState(table) {
        for (const member of humansOnline(table)) {
            nsp.to(member.socketId).emit('state', memberView(table, member));
        }
    }

    function broadcastEvents(table, events) {
        for (const member of humansOnline(table)) {
            for (const event of events) {
                nsp.to(member.socketId).emit('game-event', Game.publicEvent(event, member.id));
            }
        }
    }

    function publish(table, events) {
        persist(table, events);
        if (events.length) broadcastEvents(table, events);
        broadcastState(table);
        maybeTriggerRobot(table, events);
    }

    // ===== Robotit =====

    function robotActorId(table) {
        const game = table.game;
        if (!game) return null;
        const actor = game.actorId();
        return actor && table.member(actor)?.type === 'robot' ? actor : null;
    }

    function clearRobotTimer(table) {
        if (table.robotTimer) clearTimeout(table.robotTimer);
        table.robotTimer = null;
    }

    function maybeTriggerRobot(table, lastEvents = []) {
        const actorId = robotActorId(table);
        if (!actorId) return;
        if (table.connectedHumans().length === 0) return;
        if (table.robotTimer) return;
        const game = table.game;
        let delay;
        if (robotDelay !== undefined) {
            delay = robotDelay;
        } else {
            const humansPlaying = game.players.some(p => table.member(p.id)?.type === 'human');
            delay = humansPlaying ? ROBOT_BASE_DELAY_MS + estimateReadingMs(lastEvents) : ROBOTS_ONLY_DELAY_MS;
        }
        const epoch = table.gameEpoch;
        const moves = game.moves;
        table.robotTimer = setTimeout(() => {
            table.robotTimer = null;
            runRobotTurn(table, epoch, moves, actorId);
        }, delay);
    }

    function runRobotTurn(table, epoch, moves, actorId) {
        if (tables.get(table.code) !== table) return;
        if (table.gameEpoch !== epoch || !table.game) return;
        const game = table.game;
        if (game.moves !== moves || robotActorId(table) !== actorId) {
            maybeTriggerRobot(table);
            return;
        }
        const view = game.getView(actorId);
        let events;
        try {
            events = robotti.apply(game, actorId, robotti.decide(view));
        } catch (err) {
            if (!(err instanceof GameError)) throw err;
            console.error(`${label}: robotin siirto hylättiin pöydässä ${table.code}: ${err.message}`);
            events = robotti.apply(game, actorId, robotti.fallback(game.getView(actorId)));
        }
        table.touch();
        publish(table, events);
    }

    // ===== Ylläpito =====

    let maintenanceRuns = 0;
    const maintenanceTimer = setInterval(() => {
        if (maintenanceRuns++ % PURGE_EVERY === 0) store.purgeExpired();
        for (const table of [...tables]) {
            const { events, remove } = table.maintenance();
            if (remove) {
                if (table.gameRunning()) writeSave(table);
                clearRobotTimer(table);
                const saved = table.saveEnabled && table.saveExpiresAt !== null;
                broadcastEvents(table, [{ type: 'table-closed', saved, code: table.code }]);
                tables.delete(table.code);
                continue;
            }
            if (events.length) publish(table, events);
        }
    }, MAINTENANCE_INTERVAL_MS);
    if (maintenanceTimer.unref) maintenanceTimer.unref();

    // ===== Yhteydet =====

    nsp.on('connection', (socket) => {
        function current() {
            const table = tables.get(socket.data.tableCode);
            const member = table ? table.memberByToken(socket.data.token) : null;
            return member ? { table, member } : null;
        }

        const leaveTableVoice = attachTableVoice(nsp, socket, current);

        function fail(err) {
            if (err instanceof TableError || err instanceof GameError) {
                socket.emit('action-error', { text: err.message });
                return;
            }
            throw err;
        }

        function enter(table, member) {
            socket.data.tableCode = table.code;
            socket.data.token = member.token;
            socket.emit('joined', { code: table.code, token: member.token, name: member.name });
        }

        socket.on('create-table', (data) => {
            if (current()) return;
            const table = tables.create();
            if (cleanSettings) table.gameSettings = cleanSettings(null);
            let member;
            try {
                member = table.addHuman(data && data.name, socket.id);
            } catch (err) {
                tables.delete(table.code);
                if (err instanceof TableError) {
                    socket.emit('join-error', { text: err.message });
                    return;
                }
                throw err;
            }
            enter(table, member);
            publish(table, [{ type: 'table-created', code: table.code, name: member.name, playerId: member.id }]);
        });

        socket.on('join-table', (data) => {
            if (current()) return;
            data = data || {};
            const code = String(data.code || '').trim();
            const table = tables.get(code) || restoreSaved(code);
            if (!table) {
                socket.emit('join-error', { text: code ? `Table ${code} was not found.` : 'Enter a table code.', code, missing: true, rejoin: !!data.rejoinOnly });
                return;
            }
            const existing = table.memberByToken(data.token);
            if (existing) {
                if (existing.connected && existing.socketId && existing.socketId !== socket.id) {
                    leaveTableVoiceOf(nsp, table, existing.socketId);
                    nsp.to(existing.socketId).emit('replaced');
                }
                table.reconnect(existing, socket.id);
                enter(table, existing);
                publish(table, [{ type: 'reconnected', name: existing.name, playerId: existing.id }]);
                return;
            }
            if (data.rejoinOnly) {
                socket.emit('join-error', { text: `Table ${code} was not found.`, code, missing: true, rejoin: true });
                return;
            }
            if (table.resuming && !data.spectator) {
                const claimed = data.claimId ? table.member(data.claimId) : null;
                if (claimed && table.isSavedPlayer(claimed) && claimed.type === 'human' && !claimed.connected) {
                    table.reconnect(claimed, socket.id);
                    enter(table, claimed);
                    publish(table, [{ type: 'reconnected', name: claimed.name, playerId: claimed.id, claimed: true }]);
                    return;
                }
                socket.emit('choose-player', {
                    code: table.code, name: typeof data.name === 'string' ? data.name : '',
                    taken: !!data.claimId, ...resumingView(table)
                });
                return;
            }
            let member;
            try {
                member = table.addHuman(data.name, socket.id);
            } catch (err) {
                if (err instanceof TableError) {
                    socket.emit('join-error', { text: err.message, code });
                    return;
                }
                throw err;
            }
            enter(table, member);
            publish(table, [{ type: 'joined', name: member.name, playerId: member.id, spectator: table.isSpectator(member) }]);
        });

        function creatorAction(handler) {
            return (data) => {
                const ctx = current();
                if (!ctx) return;
                try {
                    publish(ctx.table, handler(ctx.table, ctx.member, data || {}));
                } catch (err) {
                    fail(err);
                }
            };
        }

        socket.on('start-game', creatorAction((table, member) => {
            clearRobotTimer(table);
            const event = table.start(member);
            if (cleanSettings) {
                table.game.applySettings(table.gameSettings);
                event.settings = { ...table.gameSettings };
            }
            return [event];
        }));

        // Pöydän asetukset: vain pöydän luoja ja vain odotushuoneessa.
        if (cleanSettings) {
            socket.on('set-settings', creatorAction((table, member, data) => {
                if (!table.isCreator(member)) throw new TableError('Only the table creator can change the table rules.');
                if (table.resuming) throw new TableError('A saved game keeps its own rules.');
                if (table.gameRunning()) throw new TableError('The table rules can be changed only in the lobby, before the game starts.');
                const incoming = data.settings && typeof data.settings === 'object' ? data.settings : {};
                table.gameSettings = cleanSettings({ ...table.gameSettings, ...incoming });
                table.touch();
                return [{ type: 'settings-changed', settings: { ...table.gameSettings }, byName: member.name, playerId: member.id }];
            }));
        }

        socket.on('abort-game', creatorAction((table, member) => {
            clearRobotTimer(table);
            return [table.abort(member)];
        }));

        socket.on('to-lobby', creatorAction((table, member) => [table.toLobby(member)]));

        socket.on('add-robot', creatorAction((table, member) => {
            const robot = table.addRobot(member);
            return [{
                type: 'robot-added', byName: member.name, name: robot.name, playerId: robot.id,
                seated: table.seated().length, max: maxPlayers
            }];
        }));

        socket.on('remove-robot', creatorAction((table, member, data) => {
            const robot = table.removeRobot(member, data.id);
            return [{
                type: 'robot-removed', byName: member.name, name: robot.name, playerId: robot.id,
                seated: table.seated().length, max: maxPlayers
            }];
        }));

        socket.on('set-save', creatorAction((table, member, data) => {
            table.setSave(member, data.enabled === true);
            if (table.saveEnabled) writeSave(table);
            else removeSave(table);
            return [{
                type: 'save-changed', enabled: table.saveEnabled, code: table.code,
                byName: member.name, playerId: member.id, gameRunning: table.gameRunning()
            }];
        }));

        socket.on('resume-game', () => {
            const ctx = current();
            if (!ctx) return;
            try {
                clearRobotTimer(ctx.table);
                publish(ctx.table, ctx.table.resume(ctx.member));
            } catch (err) {
                fail(err);
            }
        });

        socket.on('leave-table', () => {
            const ctx = current();
            if (!ctx) return;
            try {
                const events = ctx.table.leave(ctx.member);
                leaveTableVoice(ctx.table);
                socket.data.tableCode = null;
                socket.data.token = null;
                socket.emit('left-table');
                if (ctx.table.members.every(m => m.type === 'robot')) {
                    clearRobotTimer(ctx.table);
                    tables.delete(ctx.table.code);
                    return;
                }
                publish(ctx.table, events);
            } catch (err) {
                fail(err);
            }
        });

        // Pelin toiminnot: config.actions[nimi](game, pelaajanId, data) -> tapahtumat.
        for (const [name, handler] of Object.entries(config.actions)) {
            socket.on(name, (data) => {
                const ctx = current();
                if (!ctx || !ctx.table.game) return;
                try {
                    const events = handler(ctx.table.game, ctx.member.id, data || {});
                    ctx.table.touch();
                    publish(ctx.table, events);
                } catch (err) {
                    fail(err);
                }
            });
        }

        socket.on('next-round', () => {
            const ctx = current();
            if (!ctx || !ctx.table.game) return;
            try {
                ctx.table.requireCreator(ctx.member, 'nextRound');
                const events = ctx.table.game.nextRound(ctx.member.id, ctx.member.name);
                ctx.table.touch();
                publish(ctx.table, events);
            } catch (err) {
                fail(err);
            }
        });

        socket.on('disconnect', () => {
            const ctx = current();
            if (ctx) leaveTableVoice(ctx.table);
            if (!ctx || ctx.member.socketId !== socket.id) return;
            const { table, member } = ctx;
            const waiting = (table.gameRunning() && table.inGame(member)) || table.isSavedPlayer(member);
            table.disconnect(member);
            publish(table, [{ type: 'left', name: member.name, playerId: member.id, waiting }]);
        });
    });

    return {
        namespace: nsp,
        tables,
        store,
        close() {
            clearInterval(maintenanceTimer);
            for (const table of tables) clearRobotTimer(table);
        }
    };
}

// Kortin tunnisteen ja korttilistan tarkistus pelin toiminnoille.
function cardIdArg(data, GameError) {
    if (typeof data.cardId !== 'string') throw new GameError('Select a card first.');
    return data.cardId;
}

function cardIdsArg(data, GameError) {
    const ids = data.cardIds;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 13 || !ids.every(c => typeof c === 'string')) {
        throw new GameError('Select cards first.');
    }
    return ids;
}

module.exports = { attachRummyGame, cardIdArg, cardIdsArg };
