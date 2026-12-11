'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Game, GameError } = require('./game.js');

const c = (rank, suit = 'spades') => ({ suit, rank });
const id = card => `${card.suit}-${card.rank}`;

function players(n) {
    return Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `P${i}` }));
}

// Peli valmiiksi pelivaiheessa annetuilla korteilla. setup: { p0: { hand, top, bottom }, ... }
function rigged(n, setup, { deck = [], current = 0, pile = [] } = {}) {
    const game = new Game(players(n), { rng: () => 0.5, dealerIndex: n - 1 });
    game.players.forEach((p, i) => {
        const s = setup[`p${i}`] || {};
        p.hand = s.hand || [c('9', 'hearts')];
        p.top = s.top || [];
        p.bottom = s.bottom || [];
        p.ready = true;
    });
    game.deck = deck;
    game.pile = pile;
    game.phase = 'play';
    game.current = current;
    return game;
}

test('jako: 3 alakorttia, 3 yläkorttia ja 3 käsikorttia, loput pakkaan', () => {
    for (let n = 2; n <= 5; n++) {
        const game = new Game(players(n), { rng: Math.random });
        for (const p of game.players) {
            assert.strictEqual(p.hand.length, 3);
            assert.strictEqual(p.top.length, 3);
            assert.strictEqual(p.bottom.length, 3);
        }
        assert.strictEqual(game.deck.length, 52 - 9 * n);
        assert.strictEqual(game.phase, 'setup');
    }
    assert.throws(() => new Game(players(1)), GameError);
    assert.throws(() => new Game(players(6)), GameError);
});

test('alkuvaihto vaihtaa käsi- ja yläkortin, ja peli alkaa kun kaikki ovat valmiita', () => {
    const game = new Game(players(2), { rng: () => 0.3, dealerIndex: 1 });
    const p0 = game.players[0];
    const handCard = p0.hand[0];
    const topCard = p0.top[0];
    game.swapSetup('p0', id(handCard), id(topCard));
    assert.ok(p0.top.includes(handCard));
    assert.ok(p0.hand.includes(topCard));
    assert.throws(() => game.play('p0', [id(p0.hand[0])]), /Alkuvaihto/);

    game.ready('p0');
    assert.throws(() => game.swapSetup('p0', id(p0.hand[0]), id(p0.top[0])), /valmis/);
    assert.strictEqual(game.phase, 'setup');
    const events = game.ready('p1');
    assert.strictEqual(game.phase, 'play');
    assert.strictEqual(events[events.length - 1].type, 'begin');
});

test('muiden yläkortit näkyvät vasta alkuvaihdon jälkeen', () => {
    const game = new Game(players(2), { rng: Math.random });
    let view = game.getView('p0');
    assert.strictEqual(view.players[0].top.length, 3);
    assert.strictEqual(view.players[1].top.length, 0);
    game.ready('p0');
    game.ready('p1');
    view = game.getView('p0');
    assert.strictEqual(view.players[1].top.length, 3);
    assert.strictEqual(view.players[1].handCount, 3);
    assert.ok(!('hand' in view.players[1]));
});

test('pienimmän käsikortin omistaja aloittaa ja hänen on lyötävä se', () => {
    const game = new Game(players(3), { rng: Math.random, dealerIndex: 0 });
    game.players[0].hand = [c('4'), c('9'), c('K')];
    game.players[1].hand = [c('2'), c('10'), c('5')];
    game.players[2].hand = [c('4', 'hearts'), c('A'), c('A', 'hearts')];
    game.players.forEach(p => game.ready(p.id));
    // Kolmosia ei ole; nelonen on p0:lla ja p2:lla. Jakajasta (p0) myötäpäivään ensimmäinen on p2.
    assert.strictEqual(game.players[game.current].id, 'p2');
    assert.strictEqual(game.mustPlayRank, '4');
    assert.throws(() => game.play('p2', [id(c('A'))]), /Aloita pienimmällä kortillasi: nelonen/);
    game.play('p2', [id(c('4', 'hearts'))]);
    assert.strictEqual(game.mustPlayRank, null);
});

test('lyönti nostaa käden kolmeen ja vuoro siirtyy', () => {
    const game = rigged(2, { p0: { hand: [c('5'), c('6'), c('6', 'hearts')] } },
        { deck: [c('J'), c('Q'), c('K')] });
    const events = game.play('p0', [id(c('6')), id(c('6', 'hearts'))]);
    assert.strictEqual(events[0].type, 'play');
    assert.strictEqual(events[0].drew, 2);
    assert.strictEqual(game.players[0].hand.length, 3);
    assert.strictEqual(game.players[game.current].id, 'p1');
    assert.throws(() => game.play('p0', [id(c('5'))]), /Ei sinun vuorosi/);
});

test('pienempi kortti ja kuvakortti ennen seiskaa hylätään', () => {
    const game = rigged(2, { p0: { hand: [c('5'), c('J')] } }, { pile: [c('6', 'hearts')] });
    assert.throws(() => game.play('p0', [id(c('5'))]), /Vitonen ei käy, päällimmäisenä on kutonen/);
    assert.throws(() => game.play('p0', [id(c('J'))]), /Kuvakortti käy vasta seiskan päälle/);
    assert.throws(() => game.play('p0', [id(c('5')), id(c('J'))]), /samanarvoisia/);
});

test('kymppi kaataa pinon ja kaatanut jatkaa', () => {
    const game = rigged(2, { p0: { hand: [c('10'), c('4')] } }, { pile: [c('K'), c('A')] });
    const events = game.play('p0', [id(c('10'))]);
    assert.ok(events.some(e => e.type === 'clear' && e.reason === 'ten'));
    assert.strictEqual(game.pile.length, 0);
    assert.strictEqual(game.discardCount, 3);
    assert.strictEqual(game.players[game.current].id, 'p0');
});

test('neljä samaa usealta pelaajalta kaataa pinon', () => {
    const game = rigged(2, {
        p0: { hand: [c('8'), c('8', 'hearts'), c('3')] },
        p1: { hand: [c('8', 'clubs'), c('8', 'diamonds'), c('4')] }
    });
    game.play('p0', [id(c('8')), id(c('8', 'hearts'))]);
    const events = game.play('p1', [id(c('8', 'clubs')), id(c('8', 'diamonds'))]);
    assert.ok(events.some(e => e.type === 'clear' && e.reason === 'four'));
    assert.strictEqual(game.players[game.current].id, 'p1');
});

test('kakkosen lyönyt jatkaa itse ja saa lyödä mitä tahansa', () => {
    const game = rigged(2, { p0: { hand: [c('2'), c('3'), c('5')] } }, { pile: [c('A')] });
    const events = game.play('p0', [id(c('2'))]);
    assert.strictEqual(events[0].continues, true);
    assert.strictEqual(game.players[game.current].id, 'p0');
    game.play('p0', [id(c('3'))]);
    assert.strictEqual(game.players[game.current].id, 'p1');
});

test('kakkonen viimeisenä korttina: pelaaja pääsee pois ja vuoro siirtyy', () => {
    const game = rigged(3, { p0: { hand: [c('2')] } }, { pile: [c('A')] });
    const events = game.play('p0', [id(c('2'))]);
    assert.ok(events.some(e => e.type === 'out' && e.playerId === 'p0' && e.place === 1));
    assert.strictEqual(events[0].continues, false);
    assert.strictEqual(game.players[game.current].id, 'p1');
});

test('pinon saa nostaa vapaaehtoisesti, mutta ei tyhjää pinoa', () => {
    const game = rigged(2, { p0: { hand: [c('A')] } }, { pile: [c('3'), c('4')] });
    assert.ok(game.getView('p0').allowedActions.includes('pick-up'));
    game.pickUp('p0');
    assert.strictEqual(game.players[0].hand.length, 3);
    assert.strictEqual(game.players[game.current].id, 'p1');
    assert.throws(() => game.pickUp('p1'), /Pino on tyhjä/);
});

test('riskinosto: sallittu vain kun mikään ei käy; onnistuu ja epäonnistuu', () => {
    // Ässä ei käy vitosen päälle (kuvakortti ennen seiskaa), mutta ysi käy.
    let game = rigged(2, { p0: { hand: [c('A'), c('9'), c('4')] } }, { pile: [c('5')], deck: [c('3', 'hearts'), c('9', 'hearts')] });
    assert.throws(() => game.riskDraw('p0'), /vain, kun mikään käsikortti ei käy/);

    game = rigged(2, { p0: { hand: [c('4')] } }, { pile: [c('5')], deck: [c('3', 'hearts'), c('9', 'hearts')] });
    assert.ok(game.getView('p0').allowedActions.includes('risk'));
    let events = game.riskDraw('p0');
    assert.ok(events[0].type === 'risk' && events[0].ok);
    assert.strictEqual(game.pile.length, 2);
    assert.strictEqual(game.players[game.current].id, 'p1');

    game = rigged(2, { p0: { hand: [c('4')] } }, { pile: [c('5')], deck: [c('3', 'hearts')] });
    events = game.riskDraw('p0');
    assert.ok(events[0].type === 'risk' && !events[0].ok);
    assert.ok(events.some(e => e.type === 'deck-empty'));
    assert.ok(events.some(e => e.type === 'pickup' && e.count === 2));
    assert.strictEqual(game.players[0].hand.length, 3);
    assert.strictEqual(game.pile.length, 0);
});

test('lähteet: käsi → yläkortit → alakortit oikealta vasemmalle → käsi pinon noston jälkeen', () => {
    const game = rigged(2, {
        p0: { hand: [c('3')], top: [c('5'), c('6')], bottom: [c('K'), c('4'), c('9')] },
        p1: { hand: [c('3', 'hearts'), c('3', 'clubs'), c('3', 'diamonds')] }
    });
    let events = game.play('p0', [id(c('3'))]);
    assert.ok(events.some(e => e.type === 'source' && e.source === 'top'));
    assert.strictEqual(game.getView('p0').source, 'top');
    game.current = 0;
    assert.throws(() => game.play('p0', [id(c('9'))]), /yläkorteilla/);
    game.play('p0', [id(c('5')), id(c('6'))].slice(0, 1));
    game.current = 0;
    events = game.play('p0', [id(c('6'))]);
    assert.ok(events.some(e => e.type === 'source' && e.source === 'bottom'));
    game.current = 0;
    assert.throws(() => game.play('p0', [id(c('9'))]), /alakortteja/);
    // Oikeanpuoleisin (9) ensin: käy kutosen päälle.
    events = game.flip('p0');
    assert.ok(events[0].type === 'flip' && events[0].ok && events[0].card.rank === '9');
    game.current = 0;
    // Seuraava on 4, ei käy ysin päälle: pino ja kortti käteen, lähde takaisin käteen.
    events = game.flip('p0');
    assert.ok(events[0].type === 'flip' && !events[0].ok && events[0].card.rank === '4');
    assert.ok(events.some(e => e.type === 'pickup'));
    assert.ok(events.some(e => e.type === 'source' && e.source === 'hand'));
    assert.strictEqual(game.players[0].bottom.length, 1);
});

test('peli päättyy, kun yksi on jäljellä, ja häviäjä merkitään', () => {
    const game = rigged(2, { p0: { hand: [c('A')] }, p1: { hand: [c('3')] } });
    const events = game.play('p0', [id(c('A'))]);
    const over = events.find(e => e.type === 'over');
    assert.ok(over);
    assert.strictEqual(over.loserId, 'p1');
    assert.strictEqual(game.phase, 'over');
    assert.deepStrictEqual(game.finishOrder, ['p0', 'p1']);
});

test('publicEvent piilottaa nostetut kortit ja alkuvaihdon muilta', () => {
    const play = { type: 'play', playerId: 'p0', drawn: [c('K')], drew: 1 };
    assert.deepStrictEqual(Game.publicEvent(play, 'p1').drawn, []);
    assert.deepStrictEqual(Game.publicEvent(play, 'p0').drawn, [c('K')]);
    assert.strictEqual(Game.publicEvent({ type: 'setup-swap', playerId: 'p0' }, 'p1'), null);
});
