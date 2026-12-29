'use strict';
// Ginirommin robotti. Robotti näkee saman kuin ihminen: oman kätensä,
// poistopakan päällimmäisen kortin ja nostopakan koon (game.getView(robotinId)).
// Yksi toiminto kerrallaan, jotta siirrot näkyvät ja kuuluvat yksi kerrallaan.

const Y = require('../public/korttipelit/yhdistelmat.js');
const { KNOCK_LIMIT, OPTIONS } = require('./game.js');

// Koputetaan heti, kun hukkaa on enintään tämän verran. Muuten tavoitellaan
// pienempää tai giniä, kunnes pakka alkaa loppua.
const KNOCK_EAGER = 5;
const LATE_STOCK = 10;

function deadwood(hand) {
    return Y.bestArrangement(hand, OPTIONS).points;
}

// Paras poisto: vähiten hukkaa jäljelle, tasatilanteessa suurin kortti pois.
function bestDiscard(hand, forbiddenId = null) {
    let best = null;
    for (const card of hand) {
        if (Y.cardId(card) === forbiddenId) continue;
        const points = deadwood(hand.filter(c => c !== card));
        if (!best || points < best.points || (points === best.points && Y.ginValue(card) > Y.ginValue(best.card))) {
            best = { card, points };
        }
    }
    return best;
}

// Parantaako kortin ottaminen kättä (pienempi hukka parhaan poiston jälkeen).
function improves(hand, card) {
    if (!card) return false;
    const before = deadwood(hand);
    const after = bestDiscard([...hand, card], Y.cardId(card));
    return !!after && after.points < before;
}

// Palauttaa siirron: { action: 'take-discard' | 'pass' | 'draw' | 'discard' | 'knock', cardId? }.
function decide(view) {
    const hand = view.hand || [];
    if (view.phase === 'offer') {
        return improves(hand, view.discardTop) ? { action: 'take-discard' } : { action: 'pass' };
    }
    if (view.phase === 'draw') {
        if (!view.mustDrawStock && improves(hand, view.discardTop)) return { action: 'take-discard' };
        return { action: 'draw' };
    }
    if (view.phase === 'discard') {
        const best = bestDiscard(hand, view.drawnFromDiscard);
        const cardId = Y.cardId(best.card);
        if (best.points === 0) return { action: 'knock', cardId };
        if (best.points <= KNOCK_LIMIT && (best.points <= KNOCK_EAGER || view.stockCount <= LATE_STOCK)) {
            return { action: 'knock', cardId };
        }
        return { action: 'discard', cardId };
    }
    return null;
}

// Varasiirto, jos päätös hylättiin: nosto pakasta tai ensimmäinen sallittu poisto.
function fallback(view) {
    if (view.phase === 'offer') return { action: 'pass' };
    if (view.phase === 'draw') return { action: 'draw' };
    const card = view.hand.find(c => Y.cardId(c) !== view.drawnFromDiscard);
    return { action: 'discard', cardId: Y.cardId(card) };
}

function apply(game, playerId, move) {
    switch (move.action) {
        case 'take-discard': return game.takeDiscard(playerId);
        case 'pass': return game.passUpcard(playerId);
        case 'draw': return game.drawStock(playerId);
        case 'discard': return game.discardCard(playerId, move.cardId);
        case 'knock': return game.knock(playerId, move.cardId);
        default: return [];
    }
}

module.exports = { decide, fallback, apply, bestDiscard, improves, KNOCK_EAGER };
