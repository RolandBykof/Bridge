'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Game } = require('./game.js');
const robotti = require('./robotti.js');

function seeded(seed) {
    return () => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return seed / 2147483648;
    };
}

function players(n) {
    return Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `Pelaaja ${i + 1}` }));
}

function totalCards(game) {
    return game.discardCount + game.pile.length + game.deck.length +
        game.players.reduce((s, p) => s + p.hand.length + p.top.length + p.bottom.length, 0);
}

// Pelaa koko pelin roboteilla. Palauttaa siirtojen määrän.
function playOut(game, rng) {
    let guard = 0;
    while (game.phase === 'setup') {
        for (const p of game.players) {
            if (p.ready) continue;
            const d = robotti.decideSetup(game.getView(p.id));
            if (d.action === 'swap') game.swapSetup(p.id, d.handCardId, d.topCardId);
            else game.ready(p.id);
        }
        if (++guard > 100) throw new Error('alkuvaihto ei pääty');
    }
    let steps = 0;
    while (game.phase === 'play') {
        const id = game.players[game.current].id;
        const d = robotti.decideTurn(game.getView(id), rng);
        if (d.action === 'play') game.play(id, d.cardIds);
        else if (d.action === 'flip') game.flip(id);
        else if (d.action === 'risk') game.riskDraw(id);
        else game.pickUp(id);
        assert.strictEqual(totalCards(game), 52);
        if (++steps > 20000) throw new Error('peli ei pääty');
    }
    return steps;
}

test('1000 robottipeliä päättyy ilman hylättyjä siirtoja', () => {
    for (let g = 0; g < 1000; g++) {
        const rng = seeded(g + 1);
        const game = new Game(players(2 + (g % 4)), { rng });
        playOut(game, rng);   // hylätty siirto heittäisi GameError-virheen
        assert.strictEqual(game.phase, 'over');
        assert.ok(game.loserId);
        assert.strictEqual(game.finishOrder.length, game.players.length);
    }
});

test('robotti valitsee yläkorteiksi kakkoset, kympit ja suurimmat', () => {
    const view = {
        hand: [{ suit: 'spades', rank: '2' }, { suit: 'hearts', rank: '10' }, { suit: 'clubs', rank: 'A' }],
        myTop: [{ suit: 'spades', rank: '3' }, { suit: 'hearts', rank: '4' }, { suit: 'clubs', rank: '5' }]
    };
    const d = robotti.decideSetup(view);
    assert.strictEqual(d.action, 'swap');
    assert.strictEqual(d.handCardId, 'spades-2');
    assert.strictEqual(d.topCardId, 'spades-3');
});

test('robotti lyö pienimmän sopivan arvon kaikki kortit ja säästää erikoiskortit', () => {
    const view = {
        source: 'hand',
        hand: [
            { suit: 'spades', rank: '2' }, { suit: 'hearts', rank: '6' },
            { suit: 'clubs', rank: '6' }, { suit: 'clubs', rank: '9' }
        ],
        myTop: [],
        pile: { count: 3, topRank: '5', topRun: 1 },
        mustPlayRank: null,
        allowedActions: ['play', 'pick-up'],
        stall: 0
    };
    assert.deepStrictEqual(robotti.decideTurn(view, () => 0), { action: 'play', cardIds: ['hearts-6', 'clubs-6'] });
});

test('robotti kaataa pinon neljännellä samalla', () => {
    const view = {
        source: 'hand',
        hand: [{ suit: 'spades', rank: '4' }, { suit: 'hearts', rank: '9' }],
        myTop: [],
        pile: { count: 5, topRank: '9', topRun: 3 },
        mustPlayRank: null,
        allowedActions: ['play', 'pick-up'],
        stall: 0
    };
    assert.deepStrictEqual(robotti.decideTurn(view, () => 0), { action: 'play', cardIds: ['hearts-9'] });
});

test('robotti säästää kakkosen ja nostaa pienen pinon, isossa pinossa lyö kakkosen', () => {
    const view = {
        source: 'hand',
        hand: [{ suit: 'spades', rank: '2' }, { suit: 'hearts', rank: '4' }],
        myTop: [],
        pile: { count: 2, topRank: 'K', topRun: 1 },
        mustPlayRank: null,
        allowedActions: ['play', 'pick-up'],
        stall: 0
    };
    assert.deepStrictEqual(robotti.decideTurn(view, () => 0), { action: 'pick-up' });
    view.pile.count = 3;
    assert.deepStrictEqual(robotti.decideTurn(view, () => 0), { action: 'play', cardIds: ['spades-2'] });
    // Iso pino ja kymppi: kymppi kaataa, kakkonen säästyy.
    view.hand.push({ suit: 'clubs', rank: '10' });
    view.pile.count = 6;
    assert.deepStrictEqual(robotti.decideTurn(view, () => 0), { action: 'play', cardIds: ['clubs-10'] });
});

test('robotti tekee riskinoston, kun mikään ei käy ja pakkaa on', () => {
    const view = {
        source: 'hand',
        hand: [{ suit: 'spades', rank: '4' }],
        myTop: [],
        pile: { count: 2, topRank: 'K', topRun: 1 },
        mustPlayRank: null,
        allowedActions: ['play', 'pick-up', 'risk'],
        stall: 0
    };
    assert.deepStrictEqual(robotti.decideTurn(view, () => 0), { action: 'risk' });
    view.allowedActions = ['play', 'pick-up'];
    assert.deepStrictEqual(robotti.decideTurn(view, () => 0), { action: 'pick-up' });
});
