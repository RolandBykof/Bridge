'use strict';
// China handin pelilogiikka. Ei tiedä mitään yhteyksistä eikä ajastimista,
// joten sitä voi testata suoraan (game.test.js). Säännöt: chinahand.html.

const { SUITS, RANKS, cardId } = require('../public/korttipelit/kortit.js');
const S = require('../public/chinahand/js/saannot.js');

const HAND_SIZE = 3;
const TABLE_CARDS = 3;
const MIN_PLAYERS = 2;
const MAX_PLAYERS = 5;
const RECENT_PILE = 4;

// Avoimiin kysymyksiin valitut oletukset (chinahand.html, Avoimet kysymykset).
const CLEARER_CONTINUES = true;   // pinon kaatanut pelaaja jatkaa itse

// Virhe, joka johtuu pelaajan siirrosta. Viesti näytetään pelaajalle sellaisenaan.
class GameError extends Error {}

function createDeck() {
    const deck = [];
    for (const suit of SUITS) {
        for (const rank of RANKS) deck.push({ suit, rank });
    }
    return deck;
}

function shuffle(array, rng) {
    for (let i = array.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [array[i], array[j]] = [array[j], array[i]];
    }
    return array;
}

class Game {
    // players: [{ id, name }] istumajärjestyksessä. Jakajaa seuraava saa kortit ensin.
    constructor(players, { rng = Math.random, dealerIndex = null } = {}) {
        if (players.length < MIN_PLAYERS || players.length > MAX_PLAYERS) {
            throw new GameError(`Peliin tarvitaan ${MIN_PLAYERS}–${MAX_PLAYERS} pelaajaa.`);
        }
        this.rng = rng;
        this.players = players.map(p => ({
            id: p.id, name: p.name, hand: [], top: [], bottom: [],
            ready: false, out: false, place: null
        }));
        const n = this.players.length;
        this.dealer = dealerIndex !== null ? dealerIndex : Math.floor(rng() * n);
        this.deck = shuffle(createDeck(), rng);   // deck[deck.length - 1] on päällimmäinen

        // Ensin alakortit, sitten yläkortit niiden päälle ja lopuksi käsikortit.
        for (const pile of ['bottom', 'top', 'hand']) {
            for (let round = 0; round < TABLE_CARDS; round++) {
                for (let step = 1; step <= n; step++) {
                    this.players[(this.dealer + step) % n][pile].push(this.deck.pop());
                }
            }
        }
        this.players.forEach(p => S.sortRanks(p.hand));

        this.pile = [];
        this.discardCount = 0;
        this.finishOrder = [];
        this.loserId = null;
        this.current = null;
        this.mustPlayRank = null;   // aloittajan on lyötävä pienin korttinsa
        this.moves = 0;             // robottien ajastuksen tarkistukseen
        this.stall = 0;             // siirrot edellisestä kaatumisesta tai pois pääsystä
        this.phase = 'setup';       // 'setup' | 'play' | 'over'
    }

    // Pöydän aloitustapahtumaan lisättävät tiedot (korttipelit/poydat.js).
    startInfo() {
        return { setup: true };
    }

    indexOf(playerId) {
        return this.players.findIndex(p => p.id === playerId);
    }

    player(playerId) {
        return this.players[this.indexOf(playerId)] || null;
    }

    activePlayers() {
        return this.players.filter(p => !p.out);
    }

    nextActive(index) {
        const n = this.players.length;
        for (let step = 1; step <= n; step++) {
            const candidate = (index + step) % n;
            if (!this.players[candidate].out) return candidate;
        }
        return index;
    }

    get topRank() {
        return this.pile.length ? this.pile[this.pile.length - 1].rank : null;
    }

    pileRanks() {
        return this.pile.map(c => c.rank);
    }

    // Mistä pelaaja pelaa: käsikorteista, yläkorteista vai sokkona alakorteista.
    source(player) {
        if (player.hand.length > 0 || this.deck.length > 0) return 'hand';
        if (player.top.length > 0) return 'top';
        if (player.bottom.length > 0) return 'bottom';
        return null;
    }

    cardsOf(player, source) {
        return source === 'top' ? player.top : player.hand;
    }

    requirePlayer(playerId) {
        const player = this.player(playerId);
        if (!player) throw new GameError('Et ole mukana tässä pelissä.');
        return player;
    }

    requireTurn(playerId) {
        if (this.phase === 'setup') throw new GameError('Alkuvaihto on vielä kesken.');
        if (this.phase !== 'play') throw new GameError('Peli on päättynyt.');
        const current = this.players[this.current];
        if (current.id !== playerId) throw new GameError(`Ei sinun vuorosi. Vuorossa ${current.name}.`);
        return current;
    }

    // ===== Alkuvaihto =====

    swapSetup(playerId, handCardId, topCardId) {
        if (this.phase !== 'setup') throw new GameError('Kortteja voi vaihtaa vain ennen pelin alkua.');
        const player = this.requirePlayer(playerId);
        if (player.ready) throw new GameError('Olet jo valmis.');
        const h = player.hand.findIndex(c => cardId(c) === handCardId);
        const t = player.top.findIndex(c => cardId(c) === topCardId);
        if (h === -1) throw new GameError('Valitse ensin kortti kädestä.');
        if (t === -1) throw new GameError('Valitse sitten yläkortti.');
        const handCard = player.hand[h];
        const topCard = player.top[t];
        player.hand[h] = topCard;
        player.top[t] = handCard;
        S.sortRanks(player.hand);
        return [{ type: 'setup-swap', playerId, name: player.name, toTop: handCard, toHand: topCard }];
    }

    ready(playerId) {
        if (this.phase !== 'setup') throw new GameError('Peli on jo alkanut.');
        const player = this.requirePlayer(playerId);
        if (player.ready) throw new GameError('Olet jo valmis.');
        player.ready = true;
        const events = [{
            type: 'ready', playerId, name: player.name,
            waiting: this.players.filter(p => !p.ready).map(p => p.name)
        }];
        if (this.players.every(p => p.ready)) events.push(this.begin());
        return events;
    }

    // Pienimmän käsikortin omistaja aloittaa. Kakkosta ja kymppiä ei lasketa.
    // Tasatilanteessa aloittaa jakajasta myötäpäivään ensimmäinen.
    begin() {
        const n = this.players.length;
        let starter = null;
        let starterRank = null;
        for (let step = 1; step <= n; step++) {
            const index = (this.dealer + step) % n;
            for (const card of this.players[index].hand) {
                if (card.rank === '2' || card.rank === '10') continue;
                if (starterRank === null || S.order(card.rank) < S.order(starterRank)) {
                    starter = index;
                    starterRank = card.rank;
                }
            }
        }
        if (starter === null) starter = (this.dealer + 1) % n;   // kaikilla vain kakkosia ja kymppejä
        this.current = starter;
        this.mustPlayRank = starterRank;
        this.phase = 'play';
        const p = this.players[starter];
        return {
            type: 'begin', starterId: p.id, starterName: p.name, rank: starterRank,
            tops: this.players.map(pl => ({ id: pl.id, name: pl.name, top: pl.top.slice() }))
        };
    }

    // ===== Pelisiirrot =====

    // Kortti (tai samanarvoiset kortit) pinoon. Hoitaa kaatumisen, noston, pois
    // pääsyn ja vuoron siirron. Palauttaa tapahtumat.
    placeOnPile(player, cards, baseEvent) {
        const sourceBefore = baseEvent.source;
        const rank = cards[0].rank;
        const clears = S.clearsPile(rank, this.pileRanks(), cards.length);
        const deckWasEmpty = this.deck.length === 0;
        this.pile.push(...cards);
        this.mustPlayRank = null;
        this.moves++;
        this.stall++;

        const drawn = sourceBefore === 'hand' ? this.refill(player) : [];
        const event = { ...baseEvent, cards: cards.slice(), rank, count: cards.length, drew: drawn.length, drawn };
        const events = [event];

        if (clears) {
            events.push({
                type: 'clear', playerId: player.id, name: player.name,
                reason: rank === '10' ? 'ten' : 'four', rank, count: this.pile.length
            });
            this.discardCount += this.pile.length;
            this.pile = [];
            this.stall = 0;
        }
        if (!deckWasEmpty && this.deck.length === 0) events.push({ type: 'deck-empty' });
        events.push(...this.afterMove(player, sourceBefore, clears || rank === '2'));
        // Jatkaako sama pelaaja (kakkonen tai kaato, eikä hän päässyt pois)?
        const continues = this.phase === 'play' && this.players[this.current] === player;
        for (const e of events) {
            if (e === event || e.type === 'clear') e.continues = continues;
        }
        return events;
    }

    // Lähteen vaihtuminen, pois pääsy, pelin loppu ja seuraava vuoro.
    afterMove(player, sourceBefore, continues) {
        const events = [];
        const sourceAfter = this.source(player);
        if (sourceAfter && sourceAfter !== sourceBefore) {
            events.push({
                type: 'source', playerId: player.id, name: player.name, source: sourceAfter,
                top: sourceAfter === 'top' ? player.top.slice() : [], bottomCount: player.bottom.length
            });
        }
        if (!sourceAfter) {
            player.out = true;
            this.finishOrder.push(player.id);
            player.place = this.finishOrder.length;
            this.stall = 0;
            events.push({ type: 'out', playerId: player.id, name: player.name, place: player.place });
            if (this.activePlayers().length <= 1) {
                events.push(this.finish());
                return events;
            }
        }
        const index = this.indexOf(player.id);
        this.current = continues && CLEARER_CONTINUES && !player.out ? index : this.nextActive(index);
        return events;
    }

    refill(player) {
        const drawn = [];
        while (player.hand.length < HAND_SIZE && this.deck.length > 0) {
            const card = this.deck.pop();
            drawn.push(card);
            player.hand.push(card);
        }
        S.sortRanks(player.hand);
        return drawn;
    }

    play(playerId, cardIds) {
        const player = this.requireTurn(playerId);
        const source = this.source(player);
        if (source === 'bottom') throw new GameError('Sinulla on jäljellä vain alakortteja. Käännä seuraava (L).');
        if (!Array.isArray(cardIds) || cardIds.length === 0) throw new GameError('Valitse ensin lyötävä kortti.');
        if (new Set(cardIds).size !== cardIds.length) throw new GameError('Sama kortti on valittu kahdesti.');

        const from = this.cardsOf(player, source);
        const cards = cardIds.map(id => {
            const card = from.find(c => cardId(c) === id);
            if (!card) {
                throw new GameError(source === 'top'
                    ? 'Pelaat yläkorteilla, eikä valitsemasi kortti ole niissä.'
                    : 'Valitsemasi kortti ei ole kädessäsi.');
            }
            return card;
        });
        const rank = cards[0].rank;
        if (cards.some(c => c.rank !== rank)) throw new GameError('Kerralla voi lyödä vain samanarvoisia kortteja.');
        if (this.mustPlayRank && rank !== this.mustPlayRank) {
            throw new GameError(`Aloita pienimmällä kortillasi: ${S.rankWord(this.mustPlayRank)}.`);
        }
        const error = S.playError(rank, this.topRank);
        if (error) throw new GameError(error);

        if (source === 'top') player.top = player.top.filter(c => !cards.includes(c));
        else player.hand = player.hand.filter(c => !cards.includes(c));
        return this.placeOnPile(player, cards, { type: 'play', playerId, name: player.name, source });
    }

    // Alakortti käännetään sokkona, oikeanpuoleisin (viimeinen) ensin.
    flip(playerId) {
        const player = this.requireTurn(playerId);
        if (this.source(player) !== 'bottom') throw new GameError('Alakortit käännetään vasta, kun käsi- ja yläkortit on pelattu.');
        const card = player.bottom.pop();
        const ok = S.canPlay(card.rank, this.topRank);
        if (ok) {
            return this.placeOnPile(player, [card], { type: 'flip', playerId, name: player.name, source: 'bottom', ok: true, card });
        }
        this.moves++;
        this.stall++;
        const event = { type: 'flip', playerId, name: player.name, source: 'bottom', ok: false, card, rank: card.rank };
        return [event, ...this.pickUpPile(player, [card], 'bottom')];
    }

    // Riskinosto: vain kun mikään käsikortti ei käy ja pakassa on kortteja.
    riskDraw(playerId) {
        const player = this.requireTurn(playerId);
        if (this.source(player) !== 'hand' || this.deck.length === 0) throw new GameError('Pakka on loppu, riskinosto ei ole mahdollinen.');
        if (player.hand.some(c => S.canPlay(c.rank, this.topRank) && (!this.mustPlayRank || c.rank === this.mustPlayRank))) {
            throw new GameError('Riskinosto on sallittu vain, kun mikään käsikortti ei käy.');
        }
        const card = this.deck.pop();
        const deckEmptyNow = this.deck.length === 0;
        if (S.canPlay(card.rank, this.topRank)) {
            const events = this.placeOnPile(player, [card], { type: 'risk', playerId, name: player.name, source: 'hand', ok: true, card });
            if (deckEmptyNow && !events.some(e => e.type === 'deck-empty')) events.splice(1, 0, { type: 'deck-empty' });
            return events;
        }
        this.moves++;
        this.stall++;
        const events = [{ type: 'risk', playerId, name: player.name, source: 'hand', ok: false, card, rank: card.rank }];
        if (deckEmptyNow) events.push({ type: 'deck-empty' });
        events.push(...this.pickUpPile(player, [card], 'hand'));
        return events;
    }

    // Pinon saa nostaa omalla vuorollaan aina, kun pinossa on kortteja.
    pickUp(playerId) {
        const player = this.requireTurn(playerId);
        if (this.pile.length === 0) throw new GameError('Pino on tyhjä.');
        this.moves++;
        this.stall++;
        return this.pickUpPile(player, [], this.source(player));
    }

    pickUpPile(player, extra, sourceBefore) {
        const cards = [...this.pile, ...extra];
        this.pile = [];
        this.mustPlayRank = null;
        player.hand.push(...cards);
        S.sortRanks(player.hand);
        const events = [{
            type: 'pickup', playerId: player.id, name: player.name, count: cards.length,
            cards                 // pinon kortit ovat julkisia: kaikki näkivät ne lyötäessä
        }];
        events.push(...this.afterMove(player, sourceBefore, false));
        return events;
    }

    finish() {
        const loser = this.activePlayers()[0];
        loser.out = true;
        loser.place = this.players.length;
        this.finishOrder.push(loser.id);
        this.loserId = loser.id;
        this.phase = 'over';
        return {
            type: 'over', loserId: loser.id, loserName: loser.name,
            ranking: this.finishOrder.map(id => {
                const p = this.player(id);
                return { id: p.id, name: p.name, place: p.place };
            })
        };
    }

    // Tapahtuma katsojalle viewerId. null = tapahtumaa ei näytetä hänelle.
    static publicEvent(event, viewerId) {
        if (event.type === 'setup-swap') return event.playerId === viewerId ? event : null;
        if ((event.type === 'play' || event.type === 'risk' || event.type === 'flip') && event.playerId !== viewerId) {
            return { ...event, drawn: [] };
        }
        return event;
    }

    allowedActions(viewer) {
        if (!viewer || viewer.out) return [];
        if (this.phase === 'setup') return viewer.ready ? [] : ['swap', 'ready'];
        if (this.phase !== 'play' || this.players[this.current] !== viewer) return [];
        const actions = [];
        const source = this.source(viewer);
        if (source === 'bottom') actions.push('flip');
        else actions.push('play');
        if (this.pile.length > 0) actions.push('pick-up');
        if (source === 'hand' && this.deck.length > 0 &&
            !viewer.hand.some(c => S.canPlay(c.rank, this.topRank) && (!this.mustPlayRank || c.rank === this.mustPlayRank))) {
            actions.push('risk');
        }
        return actions;
    }

    // Pelaajakohtainen näkymä. viewerId = null katsojalle.
    getView(viewerId) {
        const viewer = this.players.find(p => p.id === viewerId) || null;
        const setup = this.phase === 'setup';
        const current = this.current !== null ? this.players[this.current] : null;
        return {
            phase: this.phase,
            hand: viewer ? viewer.hand.slice() : null,
            myTop: viewer ? viewer.top.slice() : null,
            myBottomCount: viewer ? viewer.bottom.length : 0,
            myReady: viewer ? viewer.ready : false,
            source: viewer && !setup ? this.source(viewer) : (viewer ? 'hand' : null),
            readyIds: this.players.filter(p => p.ready).map(p => p.id),
            players: this.players.map(p => ({
                id: p.id, name: p.name,
                handCount: p.hand.length,
                // Muiden yläkortit näkyvät vasta, kun kaikki ovat valmiita.
                top: setup && p !== viewer ? [] : p.top.slice(),
                topCount: p.top.length,
                bottomCount: p.bottom.length,
                source: setup ? null : this.source(p),
                ready: p.ready, out: p.out, place: p.place
            })),
            pile: {
                count: this.pile.length,
                topRank: this.topRank,
                topRun: S.topRun(this.pileRanks()),
                recent: this.pile.slice(-RECENT_PILE)
            },
            deckCount: this.deck.length,
            discardCount: this.discardCount,
            currentId: current ? current.id : null,
            dealerId: this.players[this.dealer].id,
            mustPlayRank: this.mustPlayRank,
            allowedActions: this.allowedActions(viewer),
            stall: this.stall,
            finishOrder: this.finishOrder.slice(),
            loserId: this.loserId
        };
    }
}

module.exports = {
    Game, GameError, createDeck, shuffle,
    HAND_SIZE, TABLE_CARDS, MIN_PLAYERS, MAX_PLAYERS, CLEARER_CONTINUES
};
