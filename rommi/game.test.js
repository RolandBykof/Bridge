'use strict';
// Rommin pelilogiikka (rommi/game.js) ja robotti (robotti.js).
const test = require('node:test');
const assert = require('node:assert');
const { Game, GameError, GAME_END_SCORE, MAX_STOCK_TURNS } = require('./game.js');
const robotti = require('./robotti.js');
const Y = require('../public/korttipelit/yhdistelmat.js');

const SUIT = { S: 'spades', H: 'hearts', D: 'diamonds', C: 'clubs' };
const cards = text => text.split(' ').map(code => ({ suit: SUIT[code[0]], rank: code.slice(1) === 'T' ? '10' : code.slice(1) }));
const ids = text => cards(text).map(Y.cardId);

function seeded(seed) {
    return () => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return seed / 2147483648;
    };
}

function players(n) {
    return Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `Player ${i}` }));
}

function newGame(n = 3, seed = 1) {
    return new Game(players(n), { rng: seeded(seed), dealerIndex: 0 });
}

test('pelaajia 3–6: 7 korttia, kuudella 6', () => {
    assert.throws(() => new Game(players(2)), /needs 3–6 players/);
    assert.throws(() => new Game(players(7)), /needs 3–6 players/);
    for (const n of [3, 4, 5]) {
        const g = newGame(n);
        assert.ok(g.players.every(p => p.hand.length === 7), `${n} pelaajaa`);
        assert.strictEqual(g.stock.length, 52 - 7 * n - 1);
    }
    const six = newGame(6);
    assert.ok(six.players.every(p => p.hand.length === 6));
    assert.strictEqual(six.stock.length, 15);
    assert.strictEqual(six.actorId(), 'p1', 'jakajan vasemmalla oleva aloittaa');
});

test('vuoro: nosto, pöytäys, lisäys ja poisto', () => {
    const g = newGame();
    assert.throws(() => g.discardCard('p1', Y.cardId(g.players[1].hand[0])), /Draw a card first/);
    assert.throws(() => g.drawStock('p2'), /not your turn/);
    g.drawStock('p1');
    g.players[1].hand = cards('H5 H6 H7 S9 D9 C9 H8 SK');
    assert.throws(() => g.meld('p1', ids('H5 H6 S9')), /is not a set or a run/);
    g.meld('p1', ids('H5 H6 H7'));
    assert.strictEqual(g.melds.length, 1);
    // Kenen tahansa yhdistelmään saa lisätä, myös omaan.
    g.layOff('p1', ids('H8'), 1);
    assert.deepStrictEqual(g.melds[0].cards.map(c => c.rank), ['5', '6', '7', '8']);
    assert.throws(() => g.layOff('p1', ids('SK'), 1), /does not fit/);
    g.discardCard('p1', 'spades-K');
    assert.strictEqual(g.actorId(), 'p2');
    assert.strictEqual(g.discardTop().rank, 'K');
});

test('ässä on pieni tai suuri, mutta ei K-A-2', () => {
    const g = newGame();
    g.drawStock('p1');
    g.players[1].hand = cards('HQ HK HA SK SA S2 D4');
    g.meld('p1', ids('HQ HK HA'));
    assert.throws(() => g.meld('p1', ids('SK SA S2')), /not a set or a run/);
});

test('poistopakasta otettua korttia ei saa heittää, paitsi jos se on ainoa', () => {
    const g = newGame();
    const top = g.discardTop();
    g.takeDiscard('p1');
    assert.throws(() => g.discardCard('p1', Y.cardId(top)), /took that card from the discard pile/);
    g.players[1].hand = [top];
    g.drawnFromDiscard = Y.cardId(top);
    const events = g.discardCard('p1', Y.cardId(top));
    assert.ok(events.some(e => e.type === 'round-over'), 'viimeinen kortti poistopakkaan päättää jaon');
});

test('käsi tyhjäksi: muut saavat miinuspisteet (ässä 11, kuvat 10)', () => {
    const g = newGame();
    g.drawStock('p1');
    g.players[1].hand = cards('H5 H6 H7');
    g.players[0].hand = cards('SA SK D2');
    g.players[2].hand = cards('C9');
    const events = g.meld('p1', ids('H5 H6 H7'));
    const over = events.find(e => e.type === 'round-over');
    assert.strictEqual(over.outId, 'p1');
    assert.deepStrictEqual(over.results.map(r => r.points), [23, 0, 9]);
    assert.strictEqual(g.phase, 'round-over');
    g.nextRound('p0');
    assert.strictEqual(g.round, 2);
    assert.strictEqual(g.dealer, 1, 'jakaja kiertää');
});

test('nostopakan loppu: poistopakka käännetään, ja liian monen käännön jälkeen jako päättyy', () => {
    const g = newGame();
    g.drawStock('p1');
    g.stock = [];
    g.discard = cards('H2 H3 H4');
    g.phase = 'draw';
    const events = g.drawStock('p1');
    assert.strictEqual(events[0].type, 'stock-turned');
    assert.strictEqual(g.discardTop().rank, '2', 'pohjimmainen nousee uuden poistopakan ensimmäiseksi');
    g.phase = 'draw';
    g.stock = [];
    g.discard = cards('S2');
    assert.throws(() => g.drawStock('p1'), /The stock is empty/);
    g.discard = cards('S2 S3');
    g.stockTurns = MAX_STOCK_TURNS;
    const moves = g.moves;
    const end = g.drawStock('p1');
    assert.ok(end.some(e => e.type === 'stock-exhausted'));
    assert.strictEqual(g.moves, moves + 1, 'jaon päättävä nosto on siirto');
    assert.ok(g.result.results.every(r => r.points >= 0));
    assert.strictEqual(g.result.outId, null);
});

test('tyhjä nostopakka ja yksi kortti poistopakassa: jako päättyy eikä jää kiertämään', () => {
    const g = newGame();
    g.stock = [];
    g.discard = cards('S2');
    // Ainoa vaihtoehto on ottaa poistopakan kortti ja heittää toinen.
    assert.deepStrictEqual(g.getView('p1').allowedActions, ['take-discard']);
    g.takeDiscard('p1');
    const other = g.players[1].hand.find(c => !(c.suit === 'spades' && c.rank === '2'));
    const events = g.discardCard('p1', Y.cardId(other));
    const exhausted = events.find(e => e.type === 'stock-exhausted');
    assert.ok(exhausted);
    assert.strictEqual(exhausted.reason, 'empty');
    assert.strictEqual(g.phase, 'round-over');
    assert.strictEqual(g.result.outId, null);
});

test('peli päättyy 100 pisteeseen, pienin voittaa', () => {
    const g = newGame();
    g.players[0].score = GAME_END_SCORE - 5;
    g.drawStock('p1');
    g.players[1].hand = cards('H5 H6 H7');
    g.players[0].hand = cards('SK');
    const events = g.meld('p1', ids('H5 H6 H7'));
    const over = events.find(e => e.type === 'over');
    assert.ok(over);
    assert.deepStrictEqual(over.winnerIds, ['p1']);
});

test('tallennus ja jatkaminen', () => {
    const g = newGame(4);
    g.drawStock('p1');
    g.players[1].hand = cards('H5 H6 H7');
    g.meld('p1', ids('H5 H6 H7'));
    const progress = g.toProgress();
    assert.strictEqual(progress.round, 2);
    const resumed = new Game(players(4), { rng: seeded(3), progress });
    assert.strictEqual(resumed.round, 2);
    assert.strictEqual(resumed.dealer, 1);
    assert.deepStrictEqual(resumed.players.map(p => p.score), g.players.map(p => p.score));
    assert.throws(() => new Game(players(4), { progress: { round: 1 } }), GameError);
});

test('robotit pelaavat kokonaisen pelin 3–6 pelaajalla', () => {
    for (const n of [3, 4, 5, 6]) {
        const g = newGame(n, 7 + n);
        let steps = 0;
        while (g.phase !== 'over' && steps++ < 100000) {
            if (g.phase === 'round-over') {
                g.nextRound('p0');
                continue;
            }
            const actor = g.actorId();
            robotti.apply(g, actor, robotti.decide(g.getView(actor)));
        }
        assert.strictEqual(g.phase, 'over', `${n} pelaajaa`);
        assert.ok(g.winnerIds.length >= 1);
    }
});
