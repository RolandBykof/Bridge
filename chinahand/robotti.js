'use strict';
// China handin robottipelaaja. Robotti näkee saman kuin ihminen: oman
// pelaajanäkymänsä (game.getView(robotinId)), ei muiden käsiä eikä alakortteja.
//
// Päätös on olio: { action: 'swap', handCardId, topCardId } | { action: 'ready' } |
// { action: 'play', cardIds } | { action: 'flip' } | { action: 'risk' } | { action: 'pick-up' }

const { cardId } = require('../public/korttipelit/kortit.js');
const S = require('../public/chinahand/js/saannot.js');

// Kun näin monta siirtoa on tehty ilman pinon kaatumista tai pois pääsyä,
// robotit alkavat pelata satunnaisesti, jotta peli ei jää kierteeseen.
const CHAOS_AFTER_STALL = 80;
// Kun ainoa käyvä kortti on kakkonen, näin pieni pino nostetaan mieluummin.
const SAVE_TWO_MAX_PILE = 2;

function pickRandom(items, rng) {
    return items[Math.floor(rng() * items.length)];
}

// Kortin arvo yläkortiksi: kakkonen ja kymppi parhaat, sitten suurimmat.
function tableValue(card) {
    if (card.rank === '2') return 100;
    if (card.rank === '10') return 90;
    return S.order(card.rank);
}

function decideSetup(view) {
    const worstTop = view.myTop.reduce((a, b) => (tableValue(a) <= tableValue(b) ? a : b));
    const bestHand = view.hand.reduce((a, b) => (tableValue(a) >= tableValue(b) ? a : b));
    if (tableValue(bestHand) > tableValue(worstTop)) {
        return { action: 'swap', handCardId: cardId(bestHand), topCardId: cardId(worstTop) };
    }
    return { action: 'ready' };
}

// Pelattavat kortit arvoittain: [{ rank, cards }], vain pinoon käyvät.
function legalGroups(view) {
    const cards = view.source === 'top' ? view.myTop : view.hand;
    const groups = new Map();
    for (const card of cards) {
        if (!groups.has(card.rank)) groups.set(card.rank, []);
        groups.get(card.rank).push(card);
    }
    return [...groups.entries()]
        .map(([rank, list]) => ({ rank, cards: list }))
        .filter(g => S.canPlay(g.rank, view.pile.topRank))
        .filter(g => !view.mustPlayRank || g.rank === view.mustPlayRank);
}

function noPlay(view) {
    if (view.allowedActions.includes('risk')) return { action: 'risk' };
    return { action: 'pick-up' };
}

function randomTurn(view, rng = Math.random) {
    if (view.source === 'bottom') return { action: 'flip' };
    const groups = legalGroups(view);
    if (groups.length === 0) return noPlay(view);
    const group = pickRandom(groups, rng);
    const count = 1 + Math.floor(rng() * group.cards.length);
    return { action: 'play', cardIds: group.cards.slice(0, count).map(cardId) };
}

function decideTurn(view, rng = Math.random) {
    if (view.source === 'bottom') return { action: 'flip' };
    if (view.stall >= CHAOS_AFTER_STALL) return randomTurn(view, rng);
    const groups = legalGroups(view);
    if (groups.length === 0) return noPlay(view);

    const { topRank, topRun } = view.pile;
    // Neljäs samanarvoinen kaataa pinon: aina kannattaa.
    const four = groups.find(g => g.rank === topRank && g.rank !== '10' && topRun + g.cards.length >= S.CLEAR_COUNT);
    if (four) return { action: 'play', cardIds: four.cards.map(cardId) };

    // Pienin tavallinen arvo, kaikki sen kortit kerralla.
    const normal = groups.filter(g => g.rank !== '2' && g.rank !== '10')
        .sort((a, b) => S.order(a.rank) - S.order(b.rank));
    if (normal.length) return { action: 'play', cardIds: normal[0].cards.map(cardId) };

    // Vain erikoiskortteja: iso pino kaadetaan kympillä. Kakkonen säästetään, jos
    // pinossa on enintään SAVE_TWO_MAX_PILE korttia: pino nostetaan vapaaehtoisesti.
    const ten = groups.find(g => g.rank === '10');
    const two = groups.find(g => g.rank === '2');
    const useTen = ten && (view.pile.count >= 5 || !two);
    if (!useTen && view.pile.count > 0 && view.pile.count <= SAVE_TWO_MAX_PILE) return { action: 'pick-up' };
    const special = useTen ? ten : two;
    return { action: 'play', cardIds: [cardId(special.cards[0])] };
}

module.exports = { decideSetup, decideTurn, randomTurn, legalGroups, CHAOS_AFTER_STALL, SAVE_TWO_MAX_PILE };
