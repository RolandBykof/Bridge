'use strict';
// Komentokirjain G (public/korttipelit/komento.js, ks. näppäinsuunnitelma.htm).
const test = require('node:test');
const assert = require('node:assert');
const Komento = require('../public/korttipelit/komento.js');

function key(k, extra = {}) {
    return Object.assign({
        key: k, code: '', altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, repeat: false,
        prevented: false,
        preventDefault() { this.prevented = true; }
    }, extra);
}

function setup(options = {}) {
    const said = [];
    const runs = [];
    const komento = Komento.create(Object.assign({ lang: 'fi', announce: m => said.push(m) }, options));
    // Alt-käsittelijä, joka tuntee Alt+A, Alt+1 ja Alt+Shift+M.
    const run = (e) => {
        runs.push({ code: e.code, altKey: e.altKey, shiftKey: e.shiftKey });
        if (e.code === 'KeyA' || e.code === 'Digit1' || (e.code === 'KeyM' && e.shiftKey)) e.preventDefault();
    };
    return { komento, said, runs, run };
}

test('G + kirjain ajaa saman kuin Alt + kirjain', () => {
    const { komento, said, runs, run } = setup();
    const g = key('g');
    assert.strictEqual(komento.handleKey(g, run), true);
    assert.ok(g.prevented);
    assert.deepStrictEqual(said, ['Komento.']);
    assert.strictEqual(komento.isActive(), true);

    const a = key('a');
    assert.strictEqual(komento.handleKey(a, run), true);
    assert.ok(a.prevented);
    assert.deepStrictEqual(runs, [{ code: 'KeyA', altKey: true, shiftKey: false }]);
    assert.strictEqual(komento.isActive(), false);
    assert.deepStrictEqual(said, ['Komento.']);
});

test('G + numero ja iso kirjain', () => {
    const { komento, runs, run } = setup();
    komento.handleKey(key('G'), run);           // Caps Lock päällä
    komento.handleKey(key('1'), run);
    assert.deepStrictEqual(runs, [{ code: 'Digit1', altKey: true, shiftKey: false }]);
});

test('G G on Alt + G ja G U on Alt + Shift + M', () => {
    const { komento, runs, run } = setup();
    komento.handleKey(key('g'), run);
    komento.handleKey(key('g'), run);
    komento.handleKey(key('g'), run);
    komento.handleKey(key('u'), run);
    assert.deepStrictEqual(runs.map(r => [r.code, r.shiftKey]), [['KeyG', false], ['KeyM', true]]);
});

test('Esc ja Backspace peruvat komennon', () => {
    for (const k of ['Escape', 'Backspace']) {
        const { komento, said, runs, run } = setup();
        komento.handleKey(key('g'), run);
        const e = key(k);
        assert.strictEqual(komento.handleKey(e, run), true);
        assert.ok(e.prevented);
        assert.deepStrictEqual(runs, []);
        assert.strictEqual(said[1], 'Komento peruttu.');
        assert.strictEqual(komento.isActive(), false);
    }
});

test('tuntematon näppäin kerrotaan eikä se valu peliin', () => {
    const { komento, said, run } = setup({ lang: 'en' });
    komento.handleKey(key('g'), run);
    const z = key('z');
    assert.strictEqual(komento.handleKey(z, run), true);
    assert.ok(z.prevented);
    assert.deepStrictEqual(said, ['Command.', 'No command for Z.']);
    komento.handleKey(key('g'), run);
    komento.handleKey(key('.'), run);
    assert.strictEqual(said[3], 'No command for ..');
});

test('pelkkä Shift ei peru komentotilaa', () => {
    const { komento, runs, run } = setup();
    komento.handleKey(key('g'), run);
    assert.strictEqual(komento.handleKey(key('Shift'), run), true);
    komento.handleKey(key('A', { shiftKey: true }), run);
    assert.deepStrictEqual(runs.map(r => r.code), ['KeyA']);
});

test('ilman G:tä näppäimet menevät peliin', () => {
    const { komento, said, run } = setup();
    assert.strictEqual(komento.handleKey(key('a'), run), false);
    assert.strictEqual(komento.handleKey(key('Shift'), run), false);
    assert.strictEqual(komento.handleKey(key('g', { shiftKey: true }), run), false);
    assert.strictEqual(komento.handleKey(key('g', { altKey: true, code: 'KeyG' }), run), false);
    assert.strictEqual(komento.handleKey(key('g', { ctrlKey: true }), run), false);
    assert.deepStrictEqual(said, []);
});

test('tekstikentässä G kirjoitetaan normaalisti', () => {
    let typing = true;
    const { komento, said, run } = setup({ isTyping: () => typing });
    const g = key('g');
    assert.strictEqual(komento.handleKey(g, run), false);
    assert.strictEqual(g.prevented, false);
    assert.deepStrictEqual(said, []);

    // Komentotila perutaan, jos kohdistus siirtyy tekstikenttään.
    typing = false;
    komento.handleKey(key('g'), run);
    typing = true;
    assert.strictEqual(komento.handleKey(key('a'), run), false);
    assert.strictEqual(komento.isActive(), false);
});

test('Alt-yhdistelmä komentotilassa peruu sen', () => {
    const { komento, runs, run } = setup();
    komento.handleKey(key('g'), run);
    assert.strictEqual(komento.handleKey(key('a', { altKey: true, code: 'KeyA' }), run), false);
    assert.strictEqual(komento.isActive(), false);
    assert.deepStrictEqual(runs, []);
});

test('pitkään pohjassa pidetty G ei avaa komentotilaa eikä toistu G G:ksi', () => {
    const { komento, runs, run } = setup();
    assert.strictEqual(komento.handleKey(key('g', { repeat: true }), run), false);
    komento.handleKey(key('g'), run);
    assert.strictEqual(komento.handleKey(key('g', { repeat: true }), run), true);
    assert.strictEqual(komento.isActive(), true);
    assert.deepStrictEqual(runs, []);
});
