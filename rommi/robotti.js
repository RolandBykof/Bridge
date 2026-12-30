'use strict';
// Rommin robotti. Robotti näkee saman kuin ihminen: oman kätensä, pöydän
// yhdistelmät ja poistopakan päällimmäisen kortin (game.getView(robotinId)).
// Yksi toiminto kerrallaan: nosto, jokainen pöytäys ja lisäys, poisto.

const Y = require('../public/korttipelit/yhdistelmat.js');
const { OPTIONS } = require('./game.js');

// Yhdistelmät, joihin robotti saa lisätä: kaikki, tai pöydän asetuksen mukaan vain omat.
function allowedMelds(view) {
    if (!view.settings || view.settings.layOffOthers) return view.melds;
    return view.melds.filter(m => m.ownerId === view.myId);
}

// Mihin pöydän yhdistelmään kortti sopii, tai null.
function layOffTarget(card, melds) {
    const meld = melds.find(m => Y.canLayOff(m.cards, [card], OPTIONS));
    return meld ? meld.id : null;
}

// Hyödyttääkö poistopakan kortti: se pääsee yhdistelmään kädessä tai pöydälle.
function wantsCard(hand, card, melds) {
    if (!card) return false;
    const best = Y.bestArrangement([...hand, card], OPTIONS);
    const id = Y.cardId(card);
    if (best.melds.some(m => m.some(c => Y.cardId(c) === id))) return true;
    return layOffTarget(card, melds) !== null;
}

// Poistettava kortti: parhaan jaon hukista suurin, ei poistopakasta otettua.
function chooseDiscard(hand, forbiddenId) {
    const allowed = hand.filter(c => Y.cardId(c) !== forbiddenId);
    const pool = allowed.length ? allowed : hand;
    const deadwood = Y.bestArrangement(pool, OPTIONS).deadwood;
    const candidates = deadwood.length ? deadwood : pool;
    return candidates.reduce((best, c) => (Y.rummyValue(c) > Y.rummyValue(best) ? c : best), candidates[0]);
}

// Palauttaa siirron: { action: 'draw' | 'take-discard' | 'meld' | 'lay-off' | 'discard', cardIds?, meldId? }.
function decide(view) {
    const hand = view.hand || [];
    if (view.phase === 'draw') {
        const canDraw = view.allowedActions.includes('draw');
        if (!canDraw || wantsCard(hand, view.discardTop, allowedMelds(view))) return { action: 'take-discard' };
        return { action: 'draw' };
    }
    if (view.phase !== 'play') return null;

    const best = Y.bestArrangement(hand, OPTIONS);
    if (best.melds.length) return { action: 'meld', cardIds: best.melds[0].map(Y.cardId) };
    for (const card of hand) {
        const meldId = layOffTarget(card, allowedMelds(view));
        if (meldId !== null) return { action: 'lay-off', cardIds: [Y.cardId(card)], meldId };
    }
    return { action: 'discard', cardIds: [Y.cardId(chooseDiscard(hand, view.drawnFromDiscard))] };
}

function fallback(view) {
    if (view.phase === 'draw') {
        return view.allowedActions.includes('draw') ? { action: 'draw' } : { action: 'take-discard' };
    }
    const card = view.hand.find(c => Y.cardId(c) !== view.drawnFromDiscard) || view.hand[0];
    return { action: 'discard', cardIds: [Y.cardId(card)] };
}

function apply(game, playerId, move) {
    switch (move.action) {
        case 'draw': return game.drawStock(playerId);
        case 'take-discard': return game.takeDiscard(playerId);
        case 'meld': return game.meld(playerId, move.cardIds);
        case 'lay-off': return game.layOff(playerId, move.cardIds, move.meldId);
        case 'discard': return game.discardCard(playerId, move.cardIds[0]);
        default: return [];
    }
}

module.exports = { decide, fallback, apply, wantsCard, chooseDiscard, layOffTarget, allowedMelds };
