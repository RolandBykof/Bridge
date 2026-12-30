'use strict';
// Rommin pelilogiikka (rommi/game.js) ja robotti (robotti.js).
const test = require('node:test');
const assert = require('node:assert');
const { Game, GameError, GAME_END_SCORE } = require('./game.js');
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

test('nostopakan loppu: poistopakka sekoitetaan uudeksi nostopakaksi', () => {
    const g = newGame();
    g.drawStock('p1');
    g.stock = [];
    g.discard = cards('H2 H3 H4 H5 H6 H7 H8 H9 HT HJ');
    g.phase = 'draw';
    const view = g.getView('p1');
    assert.ok(view.allowedActions.includes('draw'));
    assert.strictEqual(view.stockEndsRound, false);
    assert.strictEqual(view.quietRun, 1, 'ensimmäinen nostopakka ilman pöytäystä');
    const events = g.drawStock('p1');
    assert.strictEqual(events[0].type, 'stock-turned');
    assert.strictEqual(events[0].quietStocks, 1);
    assert.strictEqual(g.discard.length, 1, 'uuden pakan päällimmäinen aloittaa poistopakan');
    assert.strictEqual(g.stock.length + g.discard.length + 1, 10, 'kaikki kortit ovat tallessa');
    // Sekoitus: järjestys ei ole sama kuin käännetyssä pakassa.
    const turned = cards('H2 H3 H4 H5 H6 H7 H8 H9 HT HJ').reverse().map(Y.cardId);
    const after = [...g.stock.map(Y.cardId), Y.cardId(g.discardTop())];
    assert.notDeepStrictEqual(after, turned.filter(id => after.includes(id)));
});

// Tyhjentää nostopakan ja antaa poistopakkaan kortteja: seuraava nosto uusii pakan.
function emptyStock(g, player) {
    g.stock = [];
    g.discard = cards('H2 H3 H4 H5 H6');
    g.phase = 'draw';
    g.current = g.indexOf(player);
}

test('kolme nostopakkaa peräkkäin ilman pöytäystä: tasapeli, poistopakan saa vielä ottaa', () => {
    const g = newGame();
    emptyStock(g, 'p1');
    g.drawStock('p1');          // 1. pakka loppui hiljaisena
    assert.strictEqual(g.quietStocks, 1);
    emptyStock(g, 'p1');
    g.drawStock('p1');          // 2. pakka loppui hiljaisena
    assert.strictEqual(g.quietStocks, 2);
    emptyStock(g, 'p1');
    g.discard = cards('S2 S3 S4');
    const view = g.getView('p1');
    assert.strictEqual(view.quietRun, 3);
    assert.strictEqual(view.stockEndsRound, true);
    assert.deepStrictEqual(view.allowedActions, ['draw', 'take-discard']);

    // Poistopakan kortin ottaminen jatkaa jakoa.
    g.takeDiscard('p1');
    assert.strictEqual(g.phase, 'play');
    g.discardCard('p1', Y.cardId(g.players[1].hand.find(c => !(c.suit === 'spades' && c.rank === '4'))));

    // Seuraava ei halua poistopakan korttia: nosto päättää jaon tasapeliin.
    const moves = g.moves;
    const end = g.drawStock('p2');
    const exhausted = end.find(e => e.type === 'stock-exhausted');
    assert.strictEqual(exhausted.reason, 'quiet');
    assert.strictEqual(g.moves, moves + 1, 'jaon päättävä nosto on siirto');
    assert.strictEqual(g.phase, 'round-over');
    assert.strictEqual(g.result.outId, null);
    // Kaikki saavat käsissään olevien korttien pisteet.
    for (const r of g.result.results) assert.strictEqual(r.points, Y.pointsOf(r.cards, Y.rummyValue));
});

test('kolmannen hiljaisen pakan jälkeen poistopakasta otetulla kortilla pöytääminen jatkaa jakoa', () => {
    const g = newGame();
    emptyStock(g, 'p1');
    g.drawStock('p1');
    emptyStock(g, 'p1');
    g.drawStock('p1');
    // Kolmas hiljainen pakka on loppunut: nosto päättäisi jaon.
    emptyStock(g, 'p1');
    g.discard = cards('S2 S3 S4 S5 C9');
    g.players[1].hand = cards('C7 C8 DK SQ');
    assert.strictEqual(g.getView('p1').stockEndsRound, true);

    // Pelaaja ottaa poistopakan päällimmäisen (9♣) eikä laskuri vielä nollaudu.
    g.takeDiscard('p1');
    assert.strictEqual(g.quietStocks, 2);
    assert.strictEqual(g.getView('p1').quietRun, 3);

    // Pöytäys otetulla kortilla nollaa laskurin.
    g.meld('p1', ids('C7 C8 C9'));
    assert.strictEqual(g.quietStocks, 0);
    assert.strictEqual(g.getView('p1').quietRun, 0);
    g.discardCard('p1', 'spades-Q');

    // Seuraava nosto pakasta sekoittaa poistopakan uudeksi nostopakaksi eikä päätä jakoa.
    const view = g.getView('p2');
    assert.strictEqual(view.stockEndsRound, false);
    const events = g.drawStock('p2');
    assert.strictEqual(events[0].type, 'stock-turned');
    assert.strictEqual(events[0].quietStocks, 0);
    assert.ok(!events.some(e => e.type === 'stock-exhausted'));
    assert.strictEqual(g.phase, 'play');
    assert.strictEqual(g.getView('p2').quietRun, 1, 'uusi pakka on ensimmäinen hiljainen');
});

test('pöytäys tai lisäys aloittaa kolmen nostopakan laskennan alusta', () => {
    const g = newGame();
    emptyStock(g, 'p1');
    g.drawStock('p1');
    emptyStock(g, 'p1');
    g.drawStock('p1');
    assert.strictEqual(g.quietStocks, 2);
    // Pöytäys kolmannen pakan aikana: laskuri nollautuu heti.
    g.players[1].hand = cards('C5 C6 C7 C9');
    g.meld('p1', ids('C5 C6 C7'));
    assert.strictEqual(g.quietStocks, 0);
    assert.strictEqual(g.getView('p1').quietRun, 0);
    // Kolmas pakka loppuu: pöytäyksen vuoksi pakka uusitaan eikä jako pääty.
    emptyStock(g, 'p1');
    const events = g.drawStock('p1');
    assert.strictEqual(events[0].type, 'stock-turned');
    assert.strictEqual(events[0].quietStocks, 0);
    assert.strictEqual(g.phase, 'play');
    // Lisäys nollaa laskurin samoin.
    g.quietStocks = 2;
    g.meldedThisStock = false;
    g.players[1].hand = cards('C8 DK');
    g.layOff('p1', ids('C8'), 1);
    assert.strictEqual(g.quietStocks, 0);
    assert.strictEqual(g.meldedThisStock, true);
});
test('poistopakassa liian vähän kortteja uuteen nostopakkaan: nosto päättää jaon', () => {
    const g = newGame();
    g.stock = [];
    g.discard = cards('S2');
    assert.strictEqual(g.getView('p1').stockEndsRound, true);
    const end = g.drawStock('p1');
    assert.strictEqual(end.find(e => e.type === 'stock-exhausted').reason, 'small');
    assert.strictEqual(g.phase, 'round-over');
});
test('asetus: lisäykset vain omiin yhdistelmiin, kun toisten yhdistelmiin ei saa lisätä', () => {
    const g = newGame();
    assert.deepStrictEqual(g.settings, { layOffOthers: true }, 'oletus: saa lisätä toisten yhdistelmiin');
    g.applySettings({ layOffOthers: false });
    assert.strictEqual(g.getView('p1').settings.layOffOthers, false);
    // p1 pöytää 5-6-7♥.
    g.drawStock('p1');
    g.players[1].hand = cards('H5 H6 H7 S9 D2');
    g.meld('p1', ids('H5 H6 H7'));
    g.discardCard('p1', 'diamonds-2');
    // p2 ei saa lisätä p1:n yhdistelmään.
    g.drawStock('p2');
    g.players[2].hand = cards('H8 C3 C4');
    assert.throws(() => g.layOff('p2', ids('H8'), 1), /only on your own melds/);
    // p1 saa lisätä omaansa.
    g.discardCard('p2', 'clubs-3');
    g.drawStock('p0');
    g.discardCard('p0', Y.cardId(g.players[0].hand[0]));
    g.drawStock('p1');
    g.players[1].hand = cards('H8 S9');
    g.layOff('p1', ids('H8'), 1);
    assert.strictEqual(g.melds[0].cards.length, 4);
});

test('asetus kulkee tallennuksen mukana, ja vanha tallennus saa oletuksen', () => {
    const g = newGame(4);
    g.applySettings({ layOffOthers: false });
    const progress = g.toProgress();
    assert.deepStrictEqual(progress.settings, { layOffOthers: false });
    const resumed = new Game(players(4), { rng: seeded(3), progress });
    assert.strictEqual(resumed.settings.layOffOthers, false);
    const { settings, ...old } = progress;
    assert.strictEqual(new Game(players(4), { progress: old }).settings.layOffOthers, true);
    assert.deepStrictEqual(new Game(players(3), { settings: { layOffOthers: 'no' } }).settings, { layOffOthers: true }, 'virheellinen arvo: oletus');
});

test('robotit noudattavat asetusta ja pelaavat pelin loppuun', () => {
    for (const n of [3, 5]) {
        const g = newGame(n, 21 + n);
        g.applySettings({ layOffOthers: false });
        let steps = 0;
        while (g.phase !== 'over' && steps++ < 100000) {
            if (g.phase === 'round-over') {
                g.nextRound('p0');
                g.applySettings({ layOffOthers: false });
                continue;
            }
            const actor = g.actorId();
            const move = robotti.decide(g.getView(actor));
            if (move.action === 'lay-off') {
                const meld = g.melds.find(m => m.id === move.meldId);
                assert.strictEqual(meld.ownerId, actor, 'robotti lisää vain omaansa');
            }
            robotti.apply(g, actor, move);
        }
        assert.strictEqual(g.phase, 'over', `${n} pelaajaa`);
    }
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
