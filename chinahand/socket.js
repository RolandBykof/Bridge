'use strict';
// China handin Socket.IO-kerros. Liitetään olemassa olevaan Socket.IO-palvelimeen
// omaan nimiavaruuteensa (/chinahand):
//
//   require('./chinahand/socket').attach(io, { app });

const { Game, GameError, MIN_PLAYERS, MAX_PLAYERS } = require('./game.js');
const { Tables, TableError } = require('../korttipelit/poydat.js');
const { attachTableVoice, leaveTableVoiceOf } = require('../korttipelit/puhe.js');
const robotti = require('./robotti.js');

const ROBOT_BASE_DELAY_MS = { slow: 4500, normal: 2500, fast: 1200 };
const ROBOTS_ONLY_DELAY_MS = 1000;
const ROBOT_SETUP_DELAY_MS = 300;
const MAINTENANCE_INTERVAL_MS = 60 * 1000;

// Arvio siitä, kauanko ruudunlukijalta kestää lukea tapahtuman ilmoitus
// (sama 45 ms/merkki kuin selaimen ilmoitusjonossa).
const MS_PER_CHAR = 45;

function estimateReadingMs(events) {
    let chars = 0;
    for (const e of events) {
        if (e.type === 'play' || e.type === 'risk' || e.type === 'flip') chars += 40;
        else if (e.type === 'clear' || e.type === 'pickup' || e.type === 'source') chars += 35;
        else if (e.type === 'setup-swap' || e.type === 'ready') chars += 0;
        else chars += 60;
    }
    return Math.min(5000, chars * MS_PER_CHAR);
}

function attach(io, options = {}) {
    const nsp = io.of(options.namespace || '/chinahand');
    const tables = new Tables({
        rng: options.rng || Math.random,
        now: options.now || Date.now,
        createGame: (players, gameOptions) => new Game(players, gameOptions),
        minPlayers: MIN_PLAYERS,
        maxPlayers: MAX_PLAYERS
    });
    const robotDelay = options.robotDelayMs;   // testeissä kiinteä lyhyt viive

    if (options.app) {
        options.app.get('/chinahand/health', (req, res) => {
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
                robotSpeed: table.robotSpeed,
                minPlayers: MIN_PLAYERS,
                maxPlayers: MAX_PLAYERS,
                seatedCount: table.seated().length
            },
            you: { id: member.id, name: member.name, isCreator: table.isCreator(member) },
            members: table.members.map(m => ({
                id: m.id, name: m.name, type: m.type, connected: m.connected,
                isCreator: table.isCreator(m), spectator: table.isSpectator(m)
            })),
            game: table.game ? table.game.getView(table.inGame(member) ? member.id : null) : null
        };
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
                const visible = Game.publicEvent(event, member.id);
                if (visible) nsp.to(member.socketId).emit('game-event', visible);
            }
        }
    }

    function publish(table, events) {
        if (events.length) broadcastEvents(table, events);
        broadcastState(table);
        maybeTriggerRobot(table, events);
    }

    // ===== Robotit =====

    // Alkuvaihdossa ensimmäinen robotti, joka ei ole valmis; muuten vuorossa oleva.
    function currentActorId(table) {
        const game = table.game;
        if (!game || game.phase === 'over') return null;
        if (game.phase === 'setup') {
            const robot = game.players.find(p => !p.ready && table.member(p.id)?.type === 'robot');
            return robot ? robot.id : null;
        }
        return game.players[game.current].id;
    }

    function clearRobotTimer(table) {
        if (table.robotTimer) clearTimeout(table.robotTimer);
        table.robotTimer = null;
    }

    function maybeTriggerRobot(table, lastEvents = []) {
        const game = table.game;
        const actorId = currentActorId(table);
        if (!actorId) return;
        const actor = table.member(actorId);
        if (!actor || actor.type !== 'robot') return;
        // Robotit odottavat, kun pöydässä ei ole yhtään yhdistettyä ihmistä.
        if (table.connectedHumans().length === 0) return;
        if (table.robotTimer) return;

        let delay;
        if (robotDelay !== undefined) {
            delay = robotDelay;
        } else if (game.phase === 'setup') {
            delay = ROBOT_SETUP_DELAY_MS;
        } else {
            const humansStillPlaying = game.players.some(p => !p.out && table.member(p.id)?.type === 'human');
            delay = humansStillPlaying
                ? ROBOT_BASE_DELAY_MS[table.robotSpeed] + estimateReadingMs(lastEvents)
                : ROBOTS_ONLY_DELAY_MS;
        }
        const epoch = table.gameEpoch;
        const moves = game.moves;
        const phase = game.phase;
        table.robotTimer = setTimeout(() => {
            table.robotTimer = null;
            runRobotTurn(table, epoch, phase, moves, actorId);
        }, delay);
    }

    function applyDecision(game, actorId, decision) {
        switch (decision.action) {
            case 'swap': return game.swapSetup(actorId, decision.handCardId, decision.topCardId);
            case 'ready': return game.ready(actorId);
            case 'play': return game.play(actorId, decision.cardIds);
            case 'flip': return game.flip(actorId);
            case 'risk': return game.riskDraw(actorId);
            default: return game.pickUp(actorId);
        }
    }

    function runRobotTurn(table, epoch, phase, moves, actorId) {
        if (tables.get(table.code) !== table) return;          // pöytä poistettiin
        if (table.gameEpoch !== epoch || !table.game) return;  // peli keskeytettiin tai aloitettiin uusi
        const game = table.game;
        if (game.phase !== phase || game.moves !== moves || currentActorId(table) !== actorId) return;

        let events;
        if (phase === 'setup') {
            // Robotti tekee kaikki vaihtonsa kerralla ja ilmoittaa olevansa valmis.
            events = [];
            for (let guard = 0; guard < 10; guard++) {
                const decision = robotti.decideSetup(game.getView(actorId));
                events.push(...applyDecision(game, actorId, decision));
                if (decision.action === 'ready') break;
            }
        } else {
            const view = game.getView(actorId);
            try {
                events = applyDecision(game, actorId, robotti.decideTurn(view, table.rng));
            } catch (err) {
                if (!(err instanceof GameError)) throw err;
                console.error(`China hand: robotin siirto hylättiin pöydässä ${table.code}: ${err.message}`);
                events = applyDecision(game, actorId, robotti.randomTurn(view, table.rng));
            }
        }
        table.touch();
        publish(table, events);
    }

    // ===== Ylläpito =====

    const maintenanceTimer = setInterval(() => {
        for (const table of [...tables]) {
            const { events, remove } = table.maintenance();
            if (remove) {
                clearRobotTimer(table);
                broadcastEvents(table, [{ type: 'table-closed' }]);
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

        // Puhe (ks. puhe.html): leaveTableVoice(table) kun yhteys poistuu pöydästä.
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
            const code = data && String(data.code || '').trim();
            const table = tables.get(code);
            if (!table) {
                socket.emit('join-error', { text: code ? `Pöytää ${code} ei löydy.` : 'Kirjoita pöytäkoodi.', code, missing: true, rejoin: !!(data && data.rejoinOnly) });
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
                socket.emit('join-error', { text: `Pöytää ${code} ei löydy.`, code, missing: true, rejoin: true });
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
            publish(table, [{
                type: 'joined', name: member.name, playerId: member.id,
                spectator: table.isSpectator(member)
            }]);
        });

        // Pöydän luojan toiminnot
        function creatorAction(handler) {
            return (data) => {
                const ctx = current();
                if (!ctx) return;
                try {
                    const events = handler(ctx.table, ctx.member, data || {});
                    publish(ctx.table, events);
                } catch (err) {
                    fail(err);
                }
            };
        }

        socket.on('start-game', creatorAction((table, member) => {
            clearRobotTimer(table);
            return [table.start(member)];
        }));

        socket.on('abort-game', creatorAction((table, member) => {
            clearRobotTimer(table);
            return [table.abort(member)];
        }));

        socket.on('to-lobby', creatorAction((table, member) => [table.toLobby(member)]));

        socket.on('add-robot', creatorAction((table, member) => {
            const robot = table.addRobot(member);
            return [{
                type: 'robot-added', byName: member.name, name: robot.name, playerId: robot.id,
                seated: table.seated().length, max: MAX_PLAYERS
            }];
        }));

        socket.on('remove-robot', creatorAction((table, member, data) => {
            const robot = table.removeRobot(member, data.id);
            return [{
                type: 'robot-removed', byName: member.name, name: robot.name, playerId: robot.id,
                seated: table.seated().length, max: MAX_PLAYERS
            }];
        }));

        socket.on('set-robot-speed', creatorAction((table, member, data) => {
            table.setRobotSpeed(member, data.speed);
            return [{ type: 'speed-changed', speed: table.robotSpeed, byName: member.name }];
        }));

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

        // Pelitoiminnot: swap-setup, ready, play, flip, risk, pick-up.
        function playerAction(handler) {
            return (data) => {
                const ctx = current();
                if (!ctx || !ctx.table.game) return;
                try {
                    const events = handler(ctx.table.game, ctx.member.id, data || {});
                    ctx.table.touch();
                    publish(ctx.table, events);
                } catch (err) {
                    fail(err);
                }
            };
        }

        function validIds(ids) {
            return Array.isArray(ids) && ids.length > 0 && ids.length <= 52 && ids.every(id => typeof id === 'string');
        }

        socket.on('swap-setup', playerAction((game, id, data) => {
            if (typeof data.handCardId !== 'string' || typeof data.topCardId !== 'string') {
                throw new GameError('Valitse käsikortti ja yläkortti.');
            }
            return game.swapSetup(id, data.handCardId, data.topCardId);
        }));
        socket.on('ready', playerAction((game, id) => game.ready(id)));
        socket.on('play', playerAction((game, id, data) => {
            if (!validIds(data.cardIds)) throw new GameError('Virheellinen korttivalinta.');
            return game.play(id, data.cardIds);
        }));
        socket.on('flip', playerAction((game, id) => game.flip(id)));
        socket.on('risk', playerAction((game, id) => game.riskDraw(id)));
        socket.on('pick-up', playerAction((game, id) => game.pickUp(id)));

        socket.on('disconnect', () => {
            const ctx = current();
            if (ctx) leaveTableVoice(ctx.table);
            if (!ctx || ctx.member.socketId !== socket.id) return;
            const { table, member } = ctx;
            const waiting = table.gameRunning() && table.inGame(member);
            table.disconnect(member);
            publish(table, [{ type: 'left', name: member.name, playerId: member.id, waiting }]);
        });
    });

    return {
        namespace: nsp,
        tables,
        close() {
            clearInterval(maintenanceTimer);
            for (const table of tables) clearRobotTimer(table);
        }
    };
}

module.exports = { attach, estimateReadingMs };
