'use strict';
// Rommin (Rummy) pelilogiikka. Ei tiedä yhteyksistä eikä ajastimista, joten sitä
// voi testata suoraan (game.test.js). Tekstit ovat englanniksi.
// Säännöt: Rommi.txt ja suunnitelmat/rommi ja ginirommi.html.
//
// 3–6 pelaajaa, yksi pakka. 3–5 pelaajaa saa 7 korttia, 6 pelaajaa 6 korttia.
// Vuorossa nosto (pakasta tai poistopakasta), pöytäyksiä ja lisäyksiä mihin
// tahansa pöydän yhdistelmään, lopuksi poisto. Jako päättyy, kun joku saa
// käden tyhjäksi; muut saavat miinuspisteitä käteen jääneistä korteista.
// Peli päättyy jaon jälkeen, kun jollakin on vähintään 100 pistettä.

const Y = require('../public/korttipelit/yhdistelmat.js');

const MIN_PLAYERS = 3;
const MAX_PLAYERS = 6;
const GAME_END_SCORE = 100;
// Nostopakan loppuminen: poistopakka sekoitetaan uudeksi nostopakaksi. Jos
// nostopakka loppuu kolme kertaa peräkkäin niin, ettei kukaan ole sen aikana
// pöytännyt eikä lisännyt kortteja pöydälle, jako päättyy tasapeliin: kaikki
// saavat käsissään olevien korttien pisteet. Pöytäys ja lisäys aloittavat
// laskennan alusta. Vuorossa oleva saa vielä ottaa poistopakan päällimmäisen
// kortin; jos hän nostaa pakasta, jako päättyy. Jako ei voi jatkua loputtomiin,
// koska pöydälle menneet kortit eivät palaa pakkaan. (Vrt. Pagatin sääntö,
// pagat.com/rummy/rummy.html, jossa raja on kolmas nostopakka pöytäyksistä riippumatta.)
const QUIET_STOCKS = 3;
const OPTIONS = { aceHigh: true, value: Y.rummyValue };

class GameError extends Error {}

function handSize(players) {
    return players >= 6 ? 6 : 7;
}

// Pöydän asetukset (pöydän luoja valitsee odotushuoneessa). layOffOthers:
// saako kortteja lisätä toisten pelaajien yhdistelmiin (oletus kyllä).
const DEFAULT_SETTINGS = { layOffOthers: true };

function cleanSettings(settings) {
    const s = settings && typeof settings === 'object' ? settings : {};
    return { layOffOthers: typeof s.layOffOthers === 'boolean' ? s.layOffOthers : DEFAULT_SETTINGS.layOffOthers };
}

class Game {
    constructor(players, { rng = Math.random, dealerIndex = null, progress = null, settings = null } = {}) {
        if (players.length < MIN_PLAYERS || players.length > MAX_PLAYERS) {
            throw new GameError(`Rummy needs ${MIN_PLAYERS}–${MAX_PLAYERS} players.`);
        }
        this.rng = rng;
        this.players = players.map(p => ({ id: p.id, name: p.name, hand: [], score: 0, roundPoints: 0 }));
        this.dealer = dealerIndex !== null ? dealerIndex : Math.floor(rng() * players.length);
        this.nextDealer = null;
        this.round = 0;
        this.history = [];          // [{ round, points: [..], outId }]
        this.result = null;
        this.winnerIds = [];
        this.moves = 0;
        this.settings = cleanSettings(settings);
        if (progress) this.applyProgress(progress);
        this.startEvents = this.startRound().filter(e => e.type !== 'round-start');
    }

    get count() {
        return this.players.length;
    }

    toProgress() {
        const finished = this.phase === 'round-over' || this.phase === 'over';
        return {
            round: finished ? this.round + 1 : this.round,
            dealer: finished ? (this.dealer + 1) % this.count : this.dealer,
            scores: this.players.map(p => p.score),
            history: this.history.map(h => ({ ...h, points: h.points.slice() })),
            settings: { ...this.settings }
        };
    }

    // Asetukset pelin alkaessa (pöytä antaa ne aloituksen jälkeen).
    applySettings(settings) {
        this.settings = cleanSettings(settings);
    }

    applyProgress(progress) {
        const { round, dealer, scores, history } = progress || {};
        const valid = Number.isInteger(round) && round >= 1
            && Number.isInteger(dealer) && dealer >= 0 && dealer < this.count
            && Array.isArray(scores) && scores.length === this.count && scores.every(Number.isFinite)
            && Array.isArray(history) && history.every(h => h && Array.isArray(h.points));
        if (!valid) throw new GameError('The saved game could not be read.');
        this.players.forEach((p, i) => { p.score = scores[i]; });
        this.history = history.map(h => ({ ...h, points: h.points.slice() }));
        this.round = round - 1;
        this.nextDealer = dealer;
        // Vanhassa tallennuksessa ei ole asetuksia: oletukset.
        this.settings = cleanSettings(progress.settings);
    }

    startInfo() {
        return { round: this.round, handSize: handSize(this.count), upcard: this.discardTop() };
    }

    indexOf(playerId) {
        return this.players.findIndex(p => p.id === playerId);
    }

    player(playerId) {
        return this.players[this.indexOf(playerId)] || null;
    }

    discardTop() {
        return this.discard.length ? this.discard[this.discard.length - 1] : null;
    }

    startRound() {
        this.round++;
        if (this.nextDealer !== null) {
            this.dealer = this.nextDealer;
            this.nextDealer = null;
        } else if (this.round > 1) {
            this.dealer = (this.dealer + 1) % this.count;
        }
        const deck = Y.shuffle(Y.createDeck(), this.rng);
        const size = handSize(this.count);
        for (const p of this.players) {
            p.hand = [];
            p.roundPoints = 0;
        }
        for (let i = 0; i < size * this.count; i++) {
            this.players[(this.dealer + 1 + i) % this.count].hand.push(deck.pop());
        }
        this.players.forEach(p => Y.sortCards(p.hand, OPTIONS));
        this.discard = [deck.pop()];
        this.stock = deck;
        this.melds = [];            // [{ id, ownerId, cards }]
        this.meldCounter = 0;
        this.stockTurns = 0;            // sekoitukset tässä jaossa
        this.quietStocks = 0;           // peräkkäin loppuneet nostopakat ilman pöytäystä
        this.meldedThisStock = false;   // onko nykyisen nostopakan aikana pöydätty
        this.current = (this.dealer + 1) % this.count;
        this.phase = 'draw';        // 'draw' | 'play' | 'round-over' | 'over'
        this.drawnFromDiscard = null;
        this.result = null;

        if (this.round === 1 && !this.history.length) return [];
        const dealer = this.players[this.dealer];
        return [{
            type: 'round-start', round: this.round, dealerId: dealer.id, dealerName: dealer.name,
            handSize: size, upcard: this.discardTop()
        }];
    }

    actorId() {
        return this.phase === 'draw' || this.phase === 'play' ? this.players[this.current].id : null;
    }

    requireTurn(playerId, phase) {
        const player = this.player(playerId);
        if (!player) throw new GameError('You are not playing in this game.');
        if (this.phase === 'round-over' || this.phase === 'over') throw new GameError('The round is over.');
        if (this.players[this.current].id !== playerId) {
            throw new GameError(`It is not your turn. ${this.players[this.current].name} is to play.`);
        }
        if (this.phase !== phase) {
            throw new GameError(this.phase === 'draw'
                ? 'Draw a card first: N from the stock or U from the discard pile.'
                : 'You have already drawn. Meld, lay off or discard.');
        }
        return player;
    }

    findCards(player, ids) {
        if (!Array.isArray(ids) || ids.length === 0) throw new GameError('Select cards first.');
        if (new Set(ids).size !== ids.length) throw new GameError('The same card was selected twice.');
        return ids.map(id => {
            const card = typeof id === 'string' && player.hand.find(c => Y.cardId(c) === id);
            if (!card) throw new GameError('That card is not in your hand.');
            return card;
        });
    }

    // Peräkkäiset nostopakat ilman pöytäystä, nykyinen mukaan lukien, jos sen
    // aikana ei ole pöydätty. Kun nykyinen loppuu, luku on tämä.
    quietRun() {
        return this.meldedThisStock ? 0 : this.quietStocks + 1;
    }

    // Voiko tyhjän nostopakan vielä uusia poistopakasta. Uuteen pakkaan tarvitaan
    // vähintään kaksi korttia: yksi jää uuden poistopakan ensimmäiseksi.
    canReshuffle() {
        return this.quietRun() < QUIET_STOCKS && this.discard.length >= 2;
    }

    // Nosto pakasta päättää jaon: nostopakka on loppunut, eikä sitä voi uusia.
    stockEndsRound() {
        return this.stock.length === 0 && !this.canReshuffle();
    }

    // Pöytäys tai lisäys: kolmen hiljaisen nostopakan laskenta alkaa alusta.
    noteMeld() {
        this.quietStocks = 0;
        this.meldedThisStock = true;
    }

    // Poistopakka sekoitetaan uudeksi nostopakaksi, ja sen päällimmäinen kortti
    // aloittaa uuden poistopakan.
    reshuffle() {
        this.stockTurns++;
        this.quietStocks = this.quietRun();
        this.meldedThisStock = false;
        this.stock = Y.shuffle(this.discard.slice(), this.rng);
        this.discard = [this.stock.pop()];
        return {
            type: 'stock-turned', turns: this.stockTurns, quietStocks: this.quietStocks, quietLimit: QUIET_STOCKS,
            upcard: this.discardTop(), stockCount: this.stock.length
        };
    }

    drawStock(playerId) {
        const player = this.requireTurn(playerId, 'draw');
        const events = [];
        if (this.stock.length === 0) {
            if (!this.canReshuffle()) {
                // Pelaaja ei ottanut poistopakan korttia: jako päättyy.
                this.moves++;
                return this.finishRound(null, this.quietRun() >= QUIET_STOCKS ? 'quiet' : 'small');
            }
            events.push(this.reshuffle());
        }
        const card = this.stock.pop();
        player.hand.push(card);
        Y.sortCards(player.hand, OPTIONS);
        this.drawnFromDiscard = null;
        this.phase = 'play';
        this.moves++;
        events.push({ type: 'draw-stock', playerId: player.id, name: player.name, card, stockCount: this.stock.length });
        return events;
    }

    takeDiscard(playerId) {
        const player = this.requireTurn(playerId, 'draw');
        const card = this.discard.pop();
        if (!card) throw new GameError('The discard pile is empty.');
        player.hand.push(card);
        Y.sortCards(player.hand, OPTIONS);
        this.drawnFromDiscard = Y.cardId(card);
        this.phase = 'play';
        this.moves++;
        return [{ type: 'take-discard', playerId: player.id, name: player.name, card }];
    }

    meld(playerId, cardIds) {
        const player = this.requireTurn(playerId, 'play');
        const cards = this.findCards(player, cardIds);
        if (!Y.isMeld(cards, OPTIONS)) {
            throw new GameError(`${Y.listCards(cards)} is not a set or a run.`);
        }
        const meld = { id: ++this.meldCounter, ownerId: player.id, cards: Y.orderMeld(cards, OPTIONS) };
        this.melds.push(meld);
        player.hand = player.hand.filter(c => !cards.includes(c));
        this.noteMeld();
        this.moves++;
        const events = [{ type: 'meld', playerId: player.id, name: player.name, meldId: meld.id, cards: meld.cards }];
        if (player.hand.length === 0) events.push(...this.finishRound(player));
        return events;
    }

    layOff(playerId, cardIds, meldId) {
        const player = this.requireTurn(playerId, 'play');
        const cards = this.findCards(player, cardIds);
        const meld = this.melds.find(m => m.id === meldId);
        if (!meld) throw new GameError('That meld is not on the table.');
        if (!this.settings.layOffOthers && meld.ownerId !== player.id) {
            throw new GameError('At this table you can lay off only on your own melds.');
        }
        if (!Y.canLayOff(meld.cards, cards, OPTIONS)) {
            throw new GameError(`${Y.listCards(cards)} ${cards.length === 1 ? 'does' : 'do'} not fit ${Y.meldName(meld.cards, OPTIONS)}.`);
        }
        meld.cards = Y.orderMeld([...meld.cards, ...cards], OPTIONS);
        player.hand = player.hand.filter(c => !cards.includes(c));
        this.noteMeld();
        this.moves++;
        const owner = this.player(meld.ownerId);
        const events = [{
            type: 'lay-off', playerId: player.id, name: player.name, meldId, cards,
            meldCards: meld.cards, ownerId: meld.ownerId, ownerName: owner ? owner.name : ''
        }];
        if (player.hand.length === 0) events.push(...this.finishRound(player));
        return events;
    }

    discardCard(playerId, cardId) {
        const player = this.requireTurn(playerId, 'play');
        const [card] = this.findCards(player, [cardId]);
        // Poistopakasta otettua korttia ei saa heittää samalla vuorolla, paitsi
        // jos se on kädessä ainoa kortti (muuten vuoroa ei voisi lopettaa).
        if (cardId === this.drawnFromDiscard && player.hand.length > 1) {
            throw new GameError('You took that card from the discard pile. Discard another card.');
        }
        player.hand = player.hand.filter(c => c !== card);
        this.discard.push(card);
        this.drawnFromDiscard = null;
        this.moves++;
        const events = [{ type: 'discard', playerId: player.id, name: player.name, card }];
        if (player.hand.length === 0) {
            events.push(...this.finishRound(player));
            return events;
        }
        this.current = (this.current + 1) % this.count;
        this.phase = 'draw';
        return events;
    }

    // out: pelaaja, joka sai käden tyhjäksi, tai null, jos jako päättyi
    // tasapeliin (kaikki saavat pisteet käsistään). reason: 'quiet' (kolme
    // nostopakkaa peräkkäin ilman pöytäystä) tai 'small' (poistopakassa liian
    // vähän kortteja uuteen nostopakkaan).
    finishRound(out, reason = 'quiet') {
        this.drawnFromDiscard = null;
        const results = this.players.map(p => {
            const points = p === out ? 0 : Y.pointsOf(p.hand, Y.rummyValue);
            p.roundPoints = points;
            p.score += points;
            return { id: p.id, name: p.name, points, total: p.score, cards: p.hand.slice() };
        });
        this.history.push({ round: this.round, points: results.map(r => r.points), outId: out ? out.id : null });
        this.result = { round: this.round, outId: out ? out.id : null, outName: out ? out.name : null, results };
        const events = [];
        if (!out) events.push({ type: 'stock-exhausted', turns: this.stockTurns, reason });
        events.push({ type: 'round-over', round: this.round, outId: this.result.outId, outName: this.result.outName, results });

        if (this.players.some(p => p.score >= GAME_END_SCORE)) {
            const best = Math.min(...this.players.map(p => p.score));
            const winners = this.players.filter(p => p.score === best);
            this.winnerIds = winners.map(p => p.id);
            this.phase = 'over';
            events.push({
                type: 'over', winnerIds: this.winnerIds, winnerNames: winners.map(p => p.name),
                winningScore: best, ranking: this.ranking()
            });
        } else {
            this.phase = 'round-over';
        }
        return events;
    }

    ranking() {
        const sorted = this.players.slice().sort((a, b) => a.score - b.score);
        return sorted.map(p => ({
            id: p.id, name: p.name, score: p.score,
            place: 1 + sorted.filter(o => o.score < p.score).length
        }));
    }

    nextRound(playerId, name = null) {
        if (this.phase !== 'round-over') throw new GameError('The round is not over yet.');
        const player = this.player(playerId);
        if (!player && !name) throw new GameError('You are not playing in this game.');
        this.moves++;
        const events = this.startRound();
        events[0] = { ...events[0], byId: playerId, byName: player ? player.name : name };
        return events;
    }

    static publicEvent(event, viewerId) {
        if (event.type === 'draw-stock' && event.playerId !== viewerId) return { ...event, card: null };
        return event;
    }

    getView(viewerId) {
        const viewerIndex = this.indexOf(viewerId);
        const viewer = this.players[viewerIndex] || null;
        const active = this.phase === 'draw' || this.phase === 'play';
        const myTurn = viewer && active && viewerIndex === this.current;
        const allowedActions = [];
        if (myTurn && this.phase === 'draw') {
            // Nosto on aina sallittu: tyhjästä pakasta se sekoittaa poistopakan
            // uudeksi nostopakaksi tai päättää jaon (stockEndsRound).
            allowedActions.push('draw');
            if (this.discard.length) allowedActions.push('take-discard');
        }
        if (myTurn && this.phase === 'play') allowedActions.push('meld', 'lay-off', 'discard');
        if (viewer && this.phase === 'round-over') allowedActions.push('next-round');
        return {
            phase: this.phase,
            round: this.round,
            myId: viewer ? viewer.id : null,
            settings: { ...this.settings },
            handSize: handSize(this.count),
            hand: viewer ? viewer.hand.slice() : null,
            players: this.players.map(p => ({
                id: p.id, name: p.name, cardCount: p.hand.length, score: p.score, roundPoints: p.roundPoints
            })),
            melds: this.melds.map(m => ({ id: m.id, ownerId: m.ownerId, cards: m.cards.slice() })),
            currentId: active ? this.players[this.current].id : null,
            dealerId: this.players[this.dealer].id,
            drawnFromDiscard: myTurn ? this.drawnFromDiscard : null,
            discardTop: this.discardTop(),
            discardCount: this.discard.length,
            stockCount: this.stock.length,
            stockTurns: this.stockTurns,
            quietRun: this.quietRun(),
            quietLimit: QUIET_STOCKS,
            stockEndsRound: this.stockEndsRound(),
            gameEndScore: GAME_END_SCORE,
            result: this.result,
            allowedActions,
            history: this.history.map(h => ({ ...h, points: h.points.slice() })),
            winnerIds: this.winnerIds.slice(),
            moves: this.moves
        };
    }
}

module.exports = {
    Game, GameError, MIN_PLAYERS, MAX_PLAYERS, GAME_END_SCORE, QUIET_STOCKS, OPTIONS, handSize,
    DEFAULT_SETTINGS, cleanSettings
};
