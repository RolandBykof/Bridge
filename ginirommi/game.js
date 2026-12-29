'use strict';
// Ginirommin (Gin Rummy) pelilogiikka. Ei tiedä yhteyksistä eikä ajastimista,
// joten sitä voi testata suoraan (game.test.js). Tekstit ovat englanniksi.
// Säännöt: Rommi.txt ja suunnitelmat/rommi ja ginirommi.html.
//
// Jako: 10 korttia kummallekin ja pakan päällimmäinen poistopakkaan. Ei-jakaja
// saa ottaa käännetyn kortin tai passata, sitten jakaja; jos kumpikin passaa,
// ei-jakaja nostaa pakasta. Vuorossa nosto ja poisto. Koputtaa saa, kun
// hukkapisteitä on enintään 10 (gin: ei yhtään). Jako päättyy tasan, jos
// pakassa on kaksi korttia eikä kukaan koputtanut. Peli 100 pisteeseen.

const Y = require('../public/korttipelit/yhdistelmat.js');

const PLAYERS = 2;
const HAND_SIZE = 10;
const KNOCK_LIMIT = 10;
const GIN_BONUS = 25;
const UNDERCUT_BONUS = 25;
const GAME_END_SCORE = 100;
const LINE_BONUS = 25;        // jokaisesta voitetusta jaosta pelin lopussa
const GAME_BONUS = 100;
const SHUTOUT_BONUS = 200;    // vastapuoli jäi ilman pisteitä
const DEAD_STOCK = 2;         // näin monta korttia pakassa: jako päättyy tasan
const OPTIONS = { aceHigh: false, value: Y.ginValue };

class GameError extends Error {}

class Game {
    // players: [{ id, name }]. dealerIndex: ensimmäisen jaon jakaja (muuten arvotaan).
    // progress: tallennetun pelin jatkaminen (toProgress()).
    constructor(players, { rng = Math.random, dealerIndex = null, progress = null } = {}) {
        if (players.length !== PLAYERS) throw new GameError(`Gin Rummy needs exactly ${PLAYERS} players.`);
        this.rng = rng;
        this.players = players.map(p => ({ id: p.id, name: p.name, hand: [], score: 0, dealsWon: 0 }));
        this.dealer = dealerIndex !== null ? dealerIndex : Math.floor(rng() * PLAYERS);
        this.nextDealer = null;
        this.round = 0;
        this.history = [];      // [{ round, points: [..], kind, winnerId }]
        this.result = null;     // viimeisimmän jaon tulos
        this.finals = null;     // pelin lopputulos
        this.winnerIds = [];
        this.moves = 0;
        if (progress) this.applyProgress(progress);
        this.startEvents = this.startRound().filter(e => e.type !== 'round-start');
    }

    toProgress() {
        const finished = this.phase === 'round-over' || this.phase === 'over';
        return {
            round: finished ? this.round + 1 : this.round,
            dealer: finished && this.nextDealer !== null ? this.nextDealer : this.dealer,
            scores: this.players.map(p => p.score),
            dealsWon: this.players.map(p => p.dealsWon),
            history: this.history.map(h => ({ ...h, points: h.points.slice() }))
        };
    }

    applyProgress(progress) {
        const { round, dealer, scores, dealsWon, history } = progress || {};
        const valid = Number.isInteger(round) && round >= 1
            && Number.isInteger(dealer) && dealer >= 0 && dealer < PLAYERS
            && Array.isArray(scores) && scores.length === PLAYERS && scores.every(Number.isFinite)
            && Array.isArray(dealsWon) && dealsWon.length === PLAYERS && dealsWon.every(Number.isInteger)
            && Array.isArray(history) && history.every(h => h && Array.isArray(h.points));
        if (!valid) throw new GameError('The saved game could not be read.');
        this.players.forEach((p, i) => { p.score = scores[i]; p.dealsWon = dealsWon[i]; });
        this.history = history.map(h => ({ ...h, points: h.points.slice() }));
        this.round = round - 1;
        this.nextDealer = dealer;
    }

    startInfo() {
        return { round: this.round, upcard: this.discardTop() };
    }

    indexOf(playerId) {
        return this.players.findIndex(p => p.id === playerId);
    }

    player(playerId) {
        return this.players[this.indexOf(playerId)] || null;
    }

    nonDealer() {
        return (this.dealer + 1) % PLAYERS;
    }

    discardTop() {
        return this.discard.length ? this.discard[this.discard.length - 1] : null;
    }

    startRound() {
        this.round++;
        if (this.nextDealer !== null) {
            this.dealer = this.nextDealer;
            this.nextDealer = null;
        }
        const deck = Y.shuffle(Y.createDeck(), this.rng);
        for (const p of this.players) p.hand = [];
        for (let i = 0; i < HAND_SIZE * PLAYERS; i++) {
            this.players[(this.nonDealer() + i) % PLAYERS].hand.push(deck.pop());
        }
        this.players.forEach(p => Y.sortCards(p.hand));
        this.discard = [deck.pop()];
        this.stock = deck;
        this.phase = 'offer';       // 'offer' | 'draw' | 'discard' | 'round-over' | 'over'
        this.offerStage = 0;        // 0: ei-jakaja, 1: jakaja
        this.current = this.nonDealer();
        this.mustDrawStock = false;
        this.drawnFromDiscard = null;
        this.result = null;

        if (this.round === 1 && !this.history.length) return [];
        const dealer = this.players[this.dealer];
        return [{
            type: 'round-start', round: this.round, dealerId: dealer.id, dealerName: dealer.name,
            upcard: this.discardTop()
        }];
    }

    // Vuorossa oleva, jonka pitää toimia (robottien ajastus), tai null.
    actorId() {
        return ['offer', 'draw', 'discard'].includes(this.phase) ? this.players[this.current].id : null;
    }

    requireTurn(playerId, phases) {
        const player = this.player(playerId);
        if (!player) throw new GameError('You are not playing in this game.');
        if (this.phase === 'round-over' || this.phase === 'over') throw new GameError('The deal is over.');
        if (this.players[this.current].id !== playerId) {
            throw new GameError(`It is not your turn. ${this.players[this.current].name} is to play.`);
        }
        if (!phases.includes(this.phase)) {
            if (this.phase === 'offer') throw new GameError('Take the upcard with U or pass with N.');
            if (this.phase === 'draw') throw new GameError('Draw a card first: N from the stock or U from the discard pile.');
            throw new GameError('You have drawn. Now discard a card or knock.');
        }
        return player;
    }

    findInHand(player, id) {
        if (typeof id !== 'string') throw new GameError('Select a card first.');
        const card = player.hand.find(c => Y.cardId(c) === id);
        if (!card) throw new GameError('That card is not in your hand.');
        return card;
    }

    // Ota poistopakan päällimmäinen: alussa tarjottu kortti tai tavallinen nosto.
    takeDiscard(playerId) {
        const player = this.requireTurn(playerId, ['offer', 'draw']);
        if (this.phase === 'draw' && this.mustDrawStock) {
            throw new GameError('Both players passed the upcard. Draw from the stock with N.');
        }
        const card = this.discard.pop();
        if (!card) throw new GameError('The discard pile is empty.');
        const offer = this.phase === 'offer';
        player.hand.push(card);
        Y.sortCards(player.hand);
        this.drawnFromDiscard = Y.cardId(card);
        this.mustDrawStock = false;
        this.phase = 'discard';
        this.moves++;
        return [{ type: 'take-discard', playerId: player.id, name: player.name, card, offer }];
    }

    // Alussa käännetyn kortin ohitus: ensin ei-jakaja, sitten jakaja.
    passUpcard(playerId) {
        const player = this.requireTurn(playerId, ['offer']);
        this.moves++;
        const events = [{ type: 'pass-upcard', playerId: player.id, name: player.name }];
        if (this.offerStage === 0) {
            this.offerStage = 1;
            this.current = this.dealer;
        } else {
            this.phase = 'draw';
            this.current = this.nonDealer();
            this.mustDrawStock = true;
        }
        return events;
    }

    drawStock(playerId) {
        const player = this.requireTurn(playerId, ['draw']);
        const card = this.stock.pop();
        player.hand.push(card);
        Y.sortCards(player.hand);
        this.drawnFromDiscard = null;
        this.mustDrawStock = false;
        this.phase = 'discard';
        this.moves++;
        return [{ type: 'draw-stock', playerId: player.id, name: player.name, card, stockCount: this.stock.length }];
    }

    // Poistopakasta otettua korttia ei saa heittää samalla vuorolla.
    takeForDiscard(player, cardId) {
        const card = this.findInHand(player, cardId);
        if (Y.cardId(card) === this.drawnFromDiscard) {
            throw new GameError('You took that card from the discard pile. Discard another card.');
        }
        return card;
    }

    discardCard(playerId, cardId) {
        const player = this.requireTurn(playerId, ['discard']);
        const card = this.takeForDiscard(player, cardId);
        player.hand = player.hand.filter(c => c !== card);
        this.discard.push(card);
        this.drawnFromDiscard = null;
        this.moves++;
        const events = [{ type: 'discard', playerId: player.id, name: player.name, card }];
        if (this.stock.length <= DEAD_STOCK) {
            events.push(...this.finishDeal({ kind: 'dead' }));
            return events;
        }
        this.current = (this.current + 1) % PLAYERS;
        this.phase = 'draw';
        return events;
    }

    // Koputtaako tällä poistolla: hukkapisteet jäljelle jäävästä kädestä.
    knockPoints(hand, card) {
        return Y.bestArrangement(hand.filter(c => c !== card), OPTIONS).points;
    }

    // Voiko koputtaa jollakin sallitulla poistolla.
    canKnock(player) {
        return player.hand.some(c => Y.cardId(c) !== this.drawnFromDiscard
            && this.knockPoints(player.hand, c) <= KNOCK_LIMIT);
    }

    knock(playerId, cardId) {
        const player = this.requireTurn(playerId, ['discard']);
        const card = this.takeForDiscard(player, cardId);
        const hand = player.hand.filter(c => c !== card);
        const knocker = Y.bestArrangement(hand, OPTIONS);
        if (knocker.points > KNOCK_LIMIT) {
            throw new GameError(`You cannot knock: your deadwood would be ${knocker.points} points. You can knock with ${KNOCK_LIMIT} or less.`);
        }
        player.hand = hand;
        this.knockDiscard = card;           // kuvapuoli alaspäin, ei poistopakkaan
        this.drawnFromDiscard = null;
        this.moves++;

        const defenderIndex = (this.indexOf(playerId) + 1) % PLAYERS;
        const defender = this.players[defenderIndex];
        const own = Y.bestArrangement(defender.hand, OPTIONS);
        const gin = knocker.points === 0;
        let layoffs = [];
        let defenderDeadwood = own.deadwood;
        // Ginin jälkeen vastapuoli ei saa lisätä koputtajan yhdistelmiin.
        // Koputtajan yhdistelmät näytetään sellaisinaan, lisäykset vastapuolen kohdalla.
        if (!gin) {
            const laid = Y.layOffDeadwood(own.deadwood, knocker.melds, OPTIONS);
            layoffs = laid.layoffs.map(l => l.card);
            defenderDeadwood = laid.deadwood;
        }
        const knockerPoints = knocker.points;
        const defenderPoints = Y.pointsOf(defenderDeadwood, Y.ginValue);
        let kind;
        let winner;
        let points;
        if (gin) {
            kind = 'gin';
            winner = player;
            points = defenderPoints + GIN_BONUS;
        } else if (knockerPoints < defenderPoints) {
            kind = 'knock';
            winner = player;
            points = defenderPoints - knockerPoints;
        } else {
            kind = 'undercut';
            winner = defender;
            points = knockerPoints - defenderPoints + UNDERCUT_BONUS;
        }
        const events = [{
            type: 'knock', playerId: player.id, name: player.name, gin,
            deadwoodPoints: knockerPoints
        }];
        events.push(...this.finishDeal({
            kind, winnerId: winner.id, winnerName: winner.name, points,
            knocker: { id: player.id, name: player.name, melds: knocker.melds, deadwood: knocker.deadwood, points: knockerPoints },
            defender: {
                id: defender.id, name: defender.name, melds: own.melds,
                layoffs, deadwood: defenderDeadwood, points: defenderPoints
            }
        }));
        return events;
    }

    finishDeal(result) {
        const points = this.players.map(() => 0);
        if (result.kind !== 'dead') {
            const winner = this.player(result.winnerId);
            winner.score += result.points;
            winner.dealsWon++;
            points[this.indexOf(winner.id)] = result.points;
            this.nextDealer = (this.dealer + 1) % PLAYERS;
        } else {
            // Tasapelin jälkeen sama jakaja jakaa uudelleen.
            this.nextDealer = this.dealer;
        }
        this.result = { round: this.round, ...result };
        this.history.push({ round: this.round, points, kind: result.kind, winnerId: result.winnerId || null });
        const events = [{
            type: 'round-over', round: this.round, result: this.result,
            scores: this.players.map(p => ({ id: p.id, name: p.name, score: p.score, dealsWon: p.dealsWon }))
        }];

        const leader = this.players.find(p => p.score >= GAME_END_SCORE);
        if (leader) {
            const loser = this.players.find(p => p !== leader);
            this.finals = this.players.map(p => {
                const lineBonus = LINE_BONUS * p.dealsWon;
                const gameBonus = p === leader ? (loser.score === 0 ? SHUTOUT_BONUS : GAME_BONUS) : 0;
                return { id: p.id, name: p.name, score: p.score, lineBonus, gameBonus, total: p.score + lineBonus + gameBonus };
            });
            this.winnerIds = [leader.id];
            this.phase = 'over';
            events.push({
                type: 'over', winnerIds: this.winnerIds, winnerNames: [leader.name],
                shutout: loser.score === 0, finals: this.finals
            });
        } else {
            this.phase = 'round-over';
        }
        return events;
    }

    nextRound(playerId, name = null) {
        if (this.phase !== 'round-over') throw new GameError('The deal is not over yet.');
        const player = this.player(playerId);
        if (!player && !name) throw new GameError('You are not playing in this game.');
        this.moves++;
        const events = this.startRound();
        events[0] = { ...events[0], byId: playerId, byName: player ? player.name : name };
        return events;
    }

    // Pakasta nostettu kortti näkyy vain nostajalle.
    static publicEvent(event, viewerId) {
        if (event.type === 'draw-stock' && event.playerId !== viewerId) return { ...event, card: null };
        return event;
    }

    getView(viewerId) {
        const viewerIndex = this.indexOf(viewerId);
        const viewer = this.players[viewerIndex] || null;
        const myTurn = viewer && viewerIndex === this.current && ['offer', 'draw', 'discard'].includes(this.phase);
        const allowedActions = [];
        if (myTurn) {
            if (this.phase === 'offer') allowedActions.push('take-discard', 'pass');
            if (this.phase === 'draw') {
                allowedActions.push('draw');
                if (!this.mustDrawStock && this.discard.length) allowedActions.push('take-discard');
            }
            if (this.phase === 'discard') {
                allowedActions.push('discard');
                if (this.canKnock(viewer)) allowedActions.push('knock');
            }
        }
        if (viewer && this.phase === 'round-over') allowedActions.push('next-round');
        return {
            phase: this.phase,
            round: this.round,
            hand: viewer ? viewer.hand.slice() : null,
            players: this.players.map(p => ({
                id: p.id, name: p.name, cardCount: p.hand.length, score: p.score, dealsWon: p.dealsWon
            })),
            currentId: ['offer', 'draw', 'discard'].includes(this.phase) ? this.players[this.current].id : null,
            dealerId: this.players[this.dealer].id,
            offerStage: this.phase === 'offer' ? this.offerStage : null,
            mustDrawStock: this.mustDrawStock,
            drawnFromDiscard: myTurn ? this.drawnFromDiscard : null,
            discardTop: this.discardTop(),
            discardCount: this.discard.length,
            stockCount: this.stock.length,
            deadStock: DEAD_STOCK,
            knockLimit: KNOCK_LIMIT,
            gameEndScore: GAME_END_SCORE,
            result: this.result,
            finals: this.finals,
            allowedActions,
            history: this.history.map(h => ({ ...h, points: h.points.slice() })),
            winnerIds: this.winnerIds.slice(),
            moves: this.moves
        };
    }
}

module.exports = {
    Game, GameError, PLAYERS, HAND_SIZE, KNOCK_LIMIT, GIN_BONUS, UNDERCUT_BONUS,
    GAME_END_SCORE, LINE_BONUS, GAME_BONUS, SHUTOUT_BONUS, DEAD_STOCK, OPTIONS
};
