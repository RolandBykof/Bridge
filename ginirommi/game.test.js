'use strict';
// Ginirommin pelilogiikka (ginirommi/game.js) ja robotti (robotti.js).
const test = require('node:test');
const assert = require('node:assert');
const { Game, GameError, GAME_END_SCORE } = require('./game.js');
const robotti = require('./robotti.js');
const Y = require('../public/korttipelit/yhdistelmat.js');

const SUIT = { S: 'spades', H: 'hearts', D: 'diamonds', C: 'clubs' };
const cards = text => text.split(' ').map(code => ({ suit: SUIT[code[0]], rank: code.slice(1) === 'T' ? '10' : code.slice(1) }));
const id = Y.cardId;

function seeded(seed) {
    return () => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return seed / 2147483648;
    };
}

function newGame(seed = 1) {
    return new Game([{ id: 'a', name: 'Anna' }, { id: 'b', name: 'Bert' }], { rng: seeded(seed), dealerIndex: 0 });
}

test('jako: 10 korttia kummallekin, käännetty kortti ja ei-jakaja aloittaa', () => {
    const g = newGame();
    assert.strictEqual(g.players[0].hand.length, 10);
    assert.strictEqual(g.players[1].hand.length, 10);
    assert.strictEqual(g.discard.length, 1);
    assert.strictEqual(g.stock.length, 31);
    assert.strictEqual(g.phase, 'offer');
    assert.strictEqual(g.actorId(), 'b', 'ei-jakaja aloittaa');
    assert.deepStrictEqual(g.getView('b').allowedActions, ['take-discard', 'pass']);
    assert.throws(() => g.drawStock('b'), /Take the upcard with U or pass with N/);
});

test('kumpikin passaa: ei-jakajan on nostettava pakasta', () => {
    const g = newGame();
    g.passUpcard('b');
    assert.strictEqual(g.actorId(), 'a');
    g.passUpcard('a');
    assert.strictEqual(g.actorId(), 'b');
    assert.deepStrictEqual(g.getView('b').allowedActions, ['draw']);
    assert.throws(() => g.takeDiscard('b'), /Draw from the stock/);
    const events = g.drawStock('b');
    assert.strictEqual(g.players[1].hand.length, 11);
    // Pakasta nostettu kortti näkyy vain nostajalle.
    assert.strictEqual(Game.publicEvent(events[0], 'a').card, null);
    assert.ok(Game.publicEvent(events[0], 'b').card);
});

test('poistopakasta otettua korttia ei saa heittää samalla vuorolla', () => {
    const g = newGame();
    const upcard = g.discardTop();
    g.takeDiscard('b');
    assert.throws(() => g.discardCard('b', id(upcard)), /took that card from the discard pile/);
    const other = g.players[1].hand.find(c => id(c) !== id(upcard));
    g.discardCard('b', id(other));
    assert.strictEqual(g.actorId(), 'a');
    assert.strictEqual(g.phase, 'draw');
});

// Asettaa kädet ja vuoron koputustilanteeseen: b on nostanut ja heittää.
function knockSetup(bHand, aHand) {
    const g = newGame();
    g.passUpcard('b');
    g.passUpcard('a');
    g.drawStock('b');
    g.players[1].hand = cards(bHand);
    g.players[0].hand = cards(aHand);
    return g;
}

test('koputus: liikaa hukkaa hylätään, voitto on hukkien erotus ja lisäykset lasketaan', () => {
    // b: A-2-3♥, 9-9-9, 4-5-6♠ ja hukat K♣ (heitetään) ja 3♦ + 2♣ = 5.
    const g = knockSetup('HA H2 H3 S9 D9 C9 S4 S5 S6 D3 C2', 'S7 S8 HK HQ CK DK DQ DJ C5 C6');
    // Pata ysin poiston jälkeen hukkaa jäisi 9+9+3+2 = 23.
    assert.throws(() => g.knock('b', 'spades-9'), /cannot knock: your deadwood would be 23 points/);
    const events = g.knock('b', 'clubs-2');
    const over = events.find(e => e.type === 'round-over').result;
    // a: sarja K♥K♣K♦ ja hukat 7♠8♠ (lisätään b:n suoraan 4-5-6♠), Q♥, Q♦, J♦, 5♣, 6♣.
    assert.strictEqual(over.kind, 'knock');
    assert.strictEqual(over.knocker.points, 3);
    assert.deepStrictEqual(over.defender.layoffs.map(id).sort(), ['spades-7', 'spades-8']);
    assert.strictEqual(over.defender.points, 10 + 10 + 10 + 5 + 6);
    assert.strictEqual(over.points, 41 - 3);
    assert.strictEqual(g.players[1].score, 38);
    assert.strictEqual(g.phase, 'round-over');
});

test('gin: 25 lisäpistettä eikä lisäyksiä', () => {
    const g = knockSetup('HA H2 H3 S9 D9 C9 S4 S5 S6 S7 CK', 'S8 HK HQ C5 C6 C7 DK DQ DJ D2');
    const result = g.knock('b', 'clubs-K').find(e => e.type === 'round-over').result;
    assert.strictEqual(result.kind, 'gin');
    assert.deepStrictEqual(result.defender.layoffs, [], 'ginin jälkeen ei lisäyksiä');
    // a: suorat 5-6-7♣ ja J-Q-K♦, hukat 8♠ K♥ Q♥ 2♦ = 30
    assert.strictEqual(result.points, 30 + 25);
});

test('alitus: vastapuoli saa erotuksen ja 25', () => {
    const g = knockSetup('HA H2 H3 S9 D9 C9 S4 S5 S6 D8 CK', 'HK SK DK C5 C6 C7 DA D2 D3 SA');
    const result = g.knock('b', 'clubs-K').find(e => e.type === 'round-over').result;
    assert.strictEqual(result.kind, 'undercut');
    assert.strictEqual(result.knocker.points, 8);
    assert.strictEqual(result.defender.points, 1);
    assert.strictEqual(result.winnerId, 'a');
    assert.strictEqual(result.points, 7 + 25);
});

test('kaksi korttia pakassa: tasapeli ja sama jakaja jakaa uudelleen', () => {
    const g = newGame();
    g.passUpcard('b');
    g.passUpcard('a');
    while (g.phase !== 'round-over') {
        const actor = g.actorId();
        if (g.phase === 'draw') g.drawStock(actor);
        else g.discardCard(actor, id(g.player(actor).hand[0]));
    }
    assert.strictEqual(g.stock.length, 2);
    assert.strictEqual(g.result.kind, 'dead');
    assert.ok(g.players.every(p => p.score === 0));
    g.nextRound('a');
    assert.strictEqual(g.dealer, 0, 'sama jakaja');
    assert.strictEqual(g.round, 2);
});

test('peli päättyy 100 pisteeseen: jakovoitot ja nollapeli', () => {
    const g = knockSetup('HA H2 H3 S9 D9 C9 S4 S5 S6 S7 CK', 'S8 HK HQ C5 C6 C7 DK DQ DJ D2');
    g.players[1].score = GAME_END_SCORE - 10;
    g.players[1].dealsWon = 3;
    const events = g.knock('b', 'clubs-K');
    const over = events.find(e => e.type === 'over');
    assert.ok(over);
    assert.strictEqual(g.phase, 'over');
    const b = over.finals.find(f => f.id === 'b');
    assert.strictEqual(b.lineBonus, 4 * 25);
    assert.strictEqual(b.gameBonus, 200, 'vastapuoli ilman pisteitä');
    assert.strictEqual(over.shutout, true);
});

test('tallennus: eteneminen jaon jälkeen ja jatkaminen', () => {
    const g = knockSetup('HA H2 H3 S9 D9 C9 S4 S5 S6 S7 CK', 'S8 HK HQ C5 C6 C7 DK DQ DJ D2');
    g.knock('b', 'clubs-K');
    const progress = g.toProgress();
    assert.strictEqual(progress.round, 2);
    assert.strictEqual(progress.dealer, 1, 'jakaja vaihtuu');
    const resumed = new Game(g.players.map(p => ({ id: p.id, name: p.name })), { rng: seeded(5), progress });
    assert.strictEqual(resumed.round, 2);
    assert.strictEqual(resumed.dealer, 1);
    assert.strictEqual(resumed.players[1].score, g.players[1].score);
    assert.throws(() => new Game(g.players, { progress: { round: 0 } }), GameError);
});

test('robotit pelaavat kokonaisen pelin', () => {
    for (const seed of [3, 11, 29]) {
        const g = newGame(seed);
        let steps = 0;
        while (g.phase !== 'over' && steps++ < 20000) {
            if (g.phase === 'round-over') {
                g.nextRound('a');
                continue;
            }
            const actor = g.actorId();
            const view = g.getView(actor);
            robotti.apply(g, actor, robotti.decide(view));
        }
        assert.strictEqual(g.phase, 'over', `siemen ${seed}`);
        assert.ok(g.players.some(p => p.score >= GAME_END_SCORE));
    }
});
