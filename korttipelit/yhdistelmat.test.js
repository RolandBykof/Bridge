'use strict';
// Rommin ja ginirommin yhteiset yhdistelmät (public/korttipelit/yhdistelmat.js).
const test = require('node:test');
const assert = require('node:assert');
const Y = require('../public/korttipelit/yhdistelmat.js');

// 'H7' -> { suit: 'hearts', rank: '7' }, 'ST' -> 10 of spades
const SUIT = { S: 'spades', H: 'hearts', D: 'diamonds', C: 'clubs' };
function c(code) {
    const rank = code.slice(1) === 'T' ? '10' : code.slice(1);
    return { suit: SUIT[code[0]], rank };
}
const cards = text => text.split(' ').map(c);

test('sarja: 3–4 samanarvoista eri maista', () => {
    assert.ok(Y.isSet(cards('H7 S7 D7')));
    assert.ok(Y.isSet(cards('H7 S7 D7 C7')));
    assert.ok(!Y.isSet(cards('H7 S7')));
    assert.ok(!Y.isSet(cards('H7 S7 D8')));
});

test('suora: ässä pienenä tai rommissa suurena, ei K-A-2', () => {
    assert.ok(Y.isRun(cards('H5 H6 H7')));
    assert.ok(Y.isRun(cards('H7 H5 H6')), 'järjestyksellä ei väliä');
    assert.ok(!Y.isRun(cards('H5 H6 S7')), 'eri maat');
    assert.ok(!Y.isRun(cards('H5 H7 H8')), 'aukko');
    assert.ok(Y.isRun(cards('HA H2 H3')));
    assert.ok(!Y.isRun(cards('HQ HK HA')), 'ginissä ässä on aina pieni');
    assert.ok(Y.isRun(cards('HQ HK HA'), { aceHigh: true }));
    assert.ok(!Y.isRun(cards('HK HA H2'), { aceHigh: true }), 'K-A-2 ei käy');
});

test('lisäys yhdistelmään', () => {
    assert.ok(Y.canLayOff(cards('H5 H6 H7'), cards('H8')));
    assert.ok(Y.canLayOff(cards('H5 H6 H7'), cards('H8 H9')));
    assert.ok(Y.canLayOff(cards('H7 S7 D7'), cards('C7')));
    assert.ok(!Y.canLayOff(cards('H5 H6 H7'), cards('H9')));
    assert.ok(Y.canLayOff(cards('HJ HQ HK'), cards('HA'), { aceHigh: true }));
    assert.ok(!Y.canLayOff(cards('HJ HQ HK'), cards('HA')));
});

test('paras jako valitsee päällekkäisistä yhdistelmistä pienimmät hukat', () => {
    // 7♥ voisi kuulua suoraan 6-7-8♥ tai sarjaan 7-7-7-7. Paras on suora ja
    // sarja 7♠7♦7♣, jolloin hukaksi jää vain kuningas.
    const best = Y.bestArrangement(cards('H6 H7 H8 S7 D7 C7 SK'));
    assert.strictEqual(best.points, 10);
    assert.strictEqual(best.melds.length, 2);
    // Ilman 6♥:tä paras on neljän seiskan sarja (hukat 8♥ ja K♠ = 18), ei
    // suora 7-8-9♥, jota ei ole, eikä kolmen seiskan sarja ja 7♥ hukkana.
    const other = Y.bestArrangement(cards('H7 H8 S7 D7 C7 SK'));
    assert.strictEqual(other.points, 18);
    assert.strictEqual(other.melds[0].length, 4);
});

test('paras jako: gin ilman hukkia ja hukkapisteet', () => {
    const gin = Y.bestArrangement(cards('HA H2 H3 S9 D9 C9 CT CJ CQ CK'));
    assert.strictEqual(gin.points, 0);
    assert.strictEqual(gin.deadwood.length, 0);
    const knock = Y.bestArrangement(cards('HA H2 H3 S9 D9 C9 SK D2 C3 H5'));
    assert.strictEqual(knock.points, 10 + 2 + 3 + 5);
    assert.strictEqual(Y.bestArrangement([]).points, 0);
});

test('rommin pisteet: ässä 11, kuvat 10', () => {
    assert.strictEqual(Y.pointsOf(cards('HA SK D9'), Y.rummyValue), 30);
    assert.strictEqual(Y.pointsOf(cards('HA SK D9'), Y.ginValue), 20);
    const best = Y.bestArrangement(cards('HQ HK HA S2'), { aceHigh: true, value: Y.rummyValue });
    assert.strictEqual(best.points, 2);
});

test('lisäykset koputtajan yhdistelmiin, myös ketjuna', () => {
    const melds = [cards('H2 H3 H4'), cards('S9 D9 C9')];
    const result = Y.layOffDeadwood(cards('H6 H5 H9 SK'), melds);
    assert.deepStrictEqual(result.deadwood.map(Y.cardId), ['spades-K']);
    assert.strictEqual(result.layoffs.length, 3);
    assert.strictEqual(result.melds[0].length, 5);
});

test('nimet englanniksi', () => {
    assert.strictEqual(Y.cardName(c('SQ')), 'queen of spades');
    assert.strictEqual(Y.meldName(cards('SK HK DK')), 'three kings');
    assert.strictEqual(Y.meldName(cards('H9 H7 H8')), '7, 8, 9 of hearts');
    assert.strictEqual(Y.meldName(cards('ST SJ SQ')), '10, jack, queen of spades');
    assert.strictEqual(Y.meldName(cards('HK HA HQ'), { aceHigh: true }), 'queen, king, ace of hearts');
    assert.strictEqual(Y.listCards(cards('SQ H2 HA')), 'queen of spades, 2 of hearts and ace of hearts');
});

test('lajittelu: ässä ensin ginissä, viimeisenä rommissa', () => {
    assert.deepStrictEqual(Y.sortCards(cards('HK HA H2')).map(x => x.rank), ['A', '2', 'K']);
    assert.deepStrictEqual(Y.sortCards(cards('HK HA H2'), { aceHigh: true }).map(x => x.rank), ['2', 'K', 'A']);
});
