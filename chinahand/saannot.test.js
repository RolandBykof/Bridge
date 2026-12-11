'use strict';
const test = require('node:test');
const assert = require('node:assert');
const S = require('../public/chinahand/js/saannot.js');

test('sama tai suurempi käy, pienempi ei', () => {
    assert.ok(S.canPlay('7', '7'));
    assert.ok(S.canPlay('9', '7'));
    assert.ok(!S.canPlay('5', '7'));
    assert.strictEqual(S.playError('5', '7'), 'Vitonen ei käy, päällimmäisenä on seiska.');
});

test('kakkonen käy kaiken päälle ja kaiken voi lyödä kakkosen päälle', () => {
    assert.ok(S.canPlay('2', 'A'));
    assert.ok(S.canPlay('3', '2'));
    assert.ok(S.canPlay('K', '2'));
});

test('kymppi käy kaiken päälle ja kaataa pinon, myös tyhjän', () => {
    assert.ok(S.canPlay('10', 'A'));
    assert.ok(S.clearsPile('10', ['K'], 1));
    assert.ok(S.clearsPile('10', [], 1));
});

test('neljä samaa kaatuu, kakkonen välissä katkaisee', () => {
    assert.ok(S.clearsPile('7', ['5', '7', '7', '7'], 1));
    assert.ok(S.clearsPile('7', ['7', '7'], 2));
    assert.ok(S.clearsPile('9', [], 4));
    assert.ok(!S.clearsPile('7', ['7', '2', '7', '7'], 1));
    assert.ok(!S.clearsPile('7', ['7', '7'], 1));
});

test('kuvakortti käy tyhjään pinoon, seiskan ja kakkosen päälle, mutta ei kutosen', () => {
    assert.ok(S.canPlay('J', null));
    assert.ok(S.canPlay('A', null));
    assert.ok(S.canPlay('Q', '7'));
    assert.ok(S.canPlay('K', '2'));
    assert.ok(!S.canPlay('J', '6'));
    assert.strictEqual(S.playError('J', '6'), 'Kuvakortti käy vasta seiskan päälle.');
    assert.strictEqual(S.playError('J', 'K'), 'Jätkä ei käy, päällimmäisenä on kuningas.');
});

test('allowedRanks ja sortRanks: kakkoset viimeisenä', () => {
    assert.deepStrictEqual(S.allowedRanks('K'), ['10', 'K', 'A', '2']);
    assert.deepStrictEqual(S.sortRanks(['2', 'A', '3', '10']), ['3', '10', 'A', '2']);
});

test('formatRanks ryhmittelee ja taivuttaa', () => {
    const cards = ['6', '3', '3', 'A'].map((rank, i) => ({ suit: ['spades', 'hearts', 'clubs', 'diamonds'][i], rank }));
    assert.strictEqual(S.formatRanks(cards), '2 kolmosta, kutonen, ässä');
    assert.strictEqual(S.formatRanks(['10', '10', 'Q', 'Q', 'Q', 'A', 'A', 'A', 'A']), '2 kymppiä, 3 rouvaa, 4 ässää');
    assert.strictEqual(S.formatRanks(['6', 'K'], { case: 'acc', and: true }), 'kutosen ja kuninkaan');
    assert.strictEqual(S.formatRanks([]), '');
});
