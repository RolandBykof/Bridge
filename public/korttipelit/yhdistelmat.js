// Rommin ja ginirommin yhteiset yhdistelmät (ks. suunnitelmat/rommi ja ginirommi.html):
// sarjat (3–4 samanarvoista eri maista) ja suorat (vähintään 3 peräkkäistä
// samaa maata), hukkakorttien pisteet ja käden paras jako. Lisäksi korttien ja
// yhdistelmien englanninkieliset nimet. Sekä palvelimella (require) että
// selaimessa (window.Yhdistelmat).
//
// options: { aceHigh } – rommissa ässä on pieni tai suuri (A-2-3 ja Q-K-A,
// ei K-A-2), ginissä aina pieni (aceHigh: false).
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.Yhdistelmat = factory();
    }
})(this, function () {
    'use strict';

    const SUITS = ['spades', 'hearts', 'diamonds', 'clubs'];
    // Pienestä suureen, ässä pienenä (1).
    const RANKS_LOW = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
    const RANK_WORDS = { J: 'jack', Q: 'queen', K: 'king', A: 'ace' };
    const RANK_PLURALS = {
        A: 'aces', '2': 'twos', '3': 'threes', '4': 'fours', '5': 'fives', '6': 'sixes', '7': 'sevens',
        '8': 'eights', '9': 'nines', '10': 'tens', J: 'jacks', Q: 'queens', K: 'kings'
    };
    const COUNT_WORDS = { 3: 'three', 4: 'four' };
    const SUIT_SINGULAR = { spades: 'spade', hearts: 'heart', diamonds: 'diamond', clubs: 'club' };

    function cardId(card) {
        return `${card.suit}-${card.rank}`;
    }

    function parseCardId(id) {
        if (typeof id !== 'string') return null;
        const [suit, rank] = id.split('-');
        if (!SUITS.includes(suit) || !RANKS_LOW.includes(rank)) return null;
        return { suit, rank };
    }

    function createDeck() {
        const deck = [];
        for (const suit of SUITS) for (const rank of RANKS_LOW) deck.push({ suit, rank });
        return deck;
    }

    function shuffle(array, rng = Math.random) {
        for (let i = array.length - 1; i > 0; i--) {
            const j = Math.floor(rng() * (i + 1));
            [array[i], array[j]] = [array[j], array[i]];
        }
        return array;
    }

    // Arvo pienenä: A=1 ... K=13.
    function lowValue(rank) {
        return RANKS_LOW.indexOf(rank) + 1;
    }

    // Lajittelu maittain (pata, hertta, ruutu, risti) ja maan sisällä pienestä
    // suureen. aceHigh: ässä maan viimeisenä.
    function sortCards(cards, { aceHigh = false } = {}) {
        const value = c => (aceHigh && c.rank === 'A' ? 14 : lowValue(c.rank));
        return cards.sort((a, b) => SUITS.indexOf(a.suit) - SUITS.indexOf(b.suit) || value(a) - value(b));
    }

    // ----- Pisteet -----

    // Ginirommin hukkapisteet: ässä 1, kuvat 10, muut silmäluvun mukaan.
    function ginValue(card) {
        const v = lowValue(card.rank);
        return v > 10 ? 10 : v;
    }

    // Rommin miinuspisteet: ässä 11, kuvat 10, muut silmäluvun mukaan.
    function rummyValue(card) {
        if (card.rank === 'A') return 11;
        const v = lowValue(card.rank);
        return v > 10 ? 10 : v;
    }

    function pointsOf(cards, value) {
        return cards.reduce((sum, c) => sum + value(c), 0);
    }

    // ----- Yhdistelmät -----

    function isSet(cards) {
        if (cards.length < 3 || cards.length > 4) return false;
        const rank = cards[0].rank;
        if (!cards.every(c => c.rank === rank)) return false;
        return new Set(cards.map(c => c.suit)).size === cards.length;
    }

    // Suoran arvot järjestyksessä tai null. Ässä ensin pienenä; rommissa myös
    // suurena (Q-K-A), mutta ei molempina (K-A-2 ei käy).
    function runValues(cards, { aceHigh = false } = {}) {
        if (cards.length < 3) return null;
        const suit = cards[0].suit;
        if (!cards.every(c => c.suit === suit)) return null;
        const tries = [cards.map(c => lowValue(c.rank))];
        if (aceHigh && cards.some(c => c.rank === 'A')) {
            tries.push(cards.map(c => (c.rank === 'A' ? 14 : lowValue(c.rank))));
        }
        for (const values of tries) {
            const sorted = values.slice().sort((a, b) => a - b);
            if (sorted.every((v, i) => i === 0 || v === sorted[i - 1] + 1)) return sorted;
        }
        return null;
    }

    function isRun(cards, options) {
        return runValues(cards, options) !== null;
    }

    function isMeld(cards, options) {
        return isSet(cards) || isRun(cards, options);
    }

    // Yhdistelmän kortit esitysjärjestykseen: sarja maajärjestyksessä, suora
    // pienestä suureen (Q-K-A, jos ässä on suurena).
    function orderMeld(cards, options) {
        if (isSet(cards)) return cards.slice().sort((a, b) => SUITS.indexOf(a.suit) - SUITS.indexOf(b.suit));
        const values = runValues(cards, options);
        if (!values) return cards.slice();
        const aceHigh = values[values.length - 1] === 14;
        const v = c => (aceHigh && c.rank === 'A' ? 14 : lowValue(c.rank));
        return cards.slice().sort((a, b) => v(a) - v(b));
    }

    // Sopivatko kortit (yksi tai useampi) olemassa olevaan yhdistelmään.
    function canLayOff(meld, cards, options) {
        return cards.length > 0 && isMeld([...meld, ...cards], options);
    }

    // Kaikki käden mahdolliset yhdistelmät korttien indekseinä (bittimaskit).
    function candidateMelds(hand, options) {
        const masks = [];
        const byRank = {};
        hand.forEach((c, i) => { (byRank[c.rank] = byRank[c.rank] || []).push(i); });
        for (const indexes of Object.values(byRank)) {
            if (indexes.length < 3) continue;
            // Kaikki 3 ja 4 kortin osajoukot (maat ovat eri, koska pakka on yksi).
            const n = indexes.length;
            for (let m = 1; m < (1 << n); m++) {
                const picked = indexes.filter((_, k) => m & (1 << k));
                if (picked.length >= 3) masks.push(picked.reduce((acc, i) => acc | (1 << i), 0));
            }
        }
        for (const suit of SUITS) {
            const highs = options && options.aceHigh ? [false, true] : [false];
            for (const high of highs) {
                const value = c => (high && c.rank === 'A' ? 14 : lowValue(c.rank));
                const inSuit = hand.map((c, i) => ({ c, i })).filter(x => x.c.suit === suit)
                    .sort((a, b) => value(a.c) - value(b.c));
                for (let start = 0; start < inSuit.length; start++) {
                    let mask = 1 << inSuit[start].i;
                    let length = 1;
                    for (let k = start + 1; k < inSuit.length; k++) {
                        if (value(inSuit[k].c) !== value(inSuit[k - 1].c) + 1) break;
                        mask |= 1 << inSuit[k].i;
                        length++;
                        if (length >= 3 && !(high && value(inSuit[start].c) === 1)) masks.push(mask);
                    }
                }
            }
        }
        return [...new Set(masks)];
    }

    /**
     * Käden paras jako: yhdistelmät, joiden ulkopuolelle jää vähiten
     * pisteitä (value: ginValue tai rummyValue). Kädessä on enintään 11
     * korttia, joten kaikki vaihtoehdot käydään läpi muistiin tallentaen.
     * Palauttaa { melds: [[kortit]], deadwood: [kortit], points }.
     */
    function bestArrangement(hand, { aceHigh = false, value = ginValue } = {}) {
        const n = hand.length;
        const candidates = candidateMelds(hand, { aceHigh });
        const memo = new Map();

        function solve(mask) {
            if (mask === 0) return { points: 0, cards: 0, melds: [] };
            if (memo.has(mask)) return memo.get(mask);
            let i = 0;
            while (!(mask & (1 << i))) i++;
            const rest = solve(mask & ~(1 << i));
            let best = { points: rest.points + value(hand[i]), cards: rest.cards + 1, melds: rest.melds };
            for (const cand of candidates) {
                if (!(cand & (1 << i)) || (cand & mask) !== cand) continue;
                const sub = solve(mask & ~cand);
                if (sub.points < best.points || (sub.points === best.points && sub.cards < best.cards)) {
                    best = { points: sub.points, cards: sub.cards, melds: [cand, ...sub.melds] };
                }
            }
            memo.set(mask, best);
            return best;
        }

        const all = n === 0 ? 0 : (1 << n) - 1;
        const result = solve(all);
        const used = result.melds.reduce((acc, m) => acc | m, 0);
        const melds = result.melds.map(m => orderMeld(hand.filter((_, i) => m & (1 << i)), { aceHigh }));
        const deadwood = hand.filter((_, i) => !(used & (1 << i)));
        return { melds, deadwood, points: result.points };
    }

    /**
     * Ginirommin lisäykset: vastapuolen hukkakortit koputtajan yhdistelmiin.
     * Suurin kortti ensin, ja yhdistelmää jatketaan lisäyksen jälkeen (esim.
     * 5 ja sitten 6 suoraan 2-3-4). Palauttaa { melds, layoffs: [{ card, meldIndex }], deadwood }.
     */
    function layOffDeadwood(deadwood, melds, { aceHigh = false, value = ginValue } = {}) {
        const extended = melds.map(m => m.slice());
        let remaining = deadwood.slice().sort((a, b) => value(b) - value(a));
        const layoffs = [];
        let changed = true;
        while (changed) {
            changed = false;
            for (const card of remaining) {
                const meldIndex = extended.findIndex(m => canLayOff(m, [card], { aceHigh }));
                if (meldIndex === -1) continue;
                extended[meldIndex] = orderMeld([...extended[meldIndex], card], { aceHigh });
                layoffs.push({ card, meldIndex });
                remaining = remaining.filter(c => c !== card);
                changed = true;
                break;
            }
        }
        return { melds: extended, layoffs, deadwood: remaining };
    }

    // ----- Nimet (englanniksi) -----

    function rankWord(rank) {
        return RANK_WORDS[rank] || rank;
    }

    // "queen of spades", "7 of hearts"
    function cardName(card) {
        return `${rankWord(card.rank)} of ${card.suit}`;
    }

    function listWords(words) {
        if (words.length <= 1) return words.join('');
        return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
    }

    // "queen of spades, 2 of hearts and ace of hearts"
    function listCards(cards) {
        return listWords(cards.map(cardName));
    }

    // "three kings", "7, 8, 9 of hearts", "10, jack, queen of spades"
    function meldName(cards, options) {
        const ordered = orderMeld(cards, options);
        if (isSet(ordered)) return `${COUNT_WORDS[ordered.length]} ${RANK_PLURALS[ordered[0].rank]}`;
        if (isRun(ordered, options)) return `${ordered.map(c => rankWord(c.rank)).join(', ')} of ${ordered[0].suit}`;
        return listCards(ordered);
    }

    return {
        SUITS, RANKS_LOW, SUIT_SINGULAR,
        cardId, parseCardId, createDeck, shuffle, lowValue, sortCards,
        ginValue, rummyValue, pointsOf,
        isSet, isRun, runValues, isMeld, orderMeld, canLayOff,
        candidateMelds, bestArrangement, layOffDeadwood,
        rankWord, cardName, listWords, listCards, meldName
    };
});
