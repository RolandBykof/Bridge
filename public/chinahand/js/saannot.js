// China handin säännöt ja arvojen suomenkieliset nimet. Yhteinen palvelimelle
// (require), robotille ja selaimelle (window.ChinahandSaannot), jotta kaikki
// tarkistavat lyönnit samalla tavalla. Mailla ei ole pelissä merkitystä.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.ChinahandSaannot = factory();
    }
})(this, function () {
    'use strict';

    // Arvojärjestys pienimmästä suurimpaan. Kakkonen on erikoiskortti eikä kuulu tähän.
    const RANK_ORDER = ['3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
    // Luettelojärjestys: kakkoset viimeisenä.
    const SORT_ORDER = [...RANK_ORDER, '2'];
    // Kuvakortit käyvät tyhjään pinoon ja muuten vasta seiskan päälle.
    // Ässä lasketaan kuvakortiksi (suunnitelman avoin kysymys 1).
    const FACE_RANKS = ['J', 'Q', 'K', 'A'];
    const CLEAR_COUNT = 4;

    const NOMINATIVE = {
        '2': 'kakkonen', '3': 'kolmonen', '4': 'nelonen', '5': 'vitonen', '6': 'kutonen',
        '7': 'seiska', '8': 'kasi', '9': 'ysi', '10': 'kymppi',
        J: 'jätkä', Q: 'rouva', K: 'kuningas', A: 'ässä'
    };
    const ACCUSATIVE = {
        '2': 'kakkosen', '3': 'kolmosen', '4': 'nelosen', '5': 'vitosen', '6': 'kutosen',
        '7': 'seiskan', '8': 'kasin', '9': 'ysin', '10': 'kympin',
        J: 'jätkän', Q: 'rouvan', K: 'kuninkaan', A: 'ässän'
    };
    const PARTITIVE = {
        '2': 'kakkosta', '3': 'kolmosta', '4': 'nelosta', '5': 'vitosta', '6': 'kutosta',
        '7': 'seiskaa', '8': 'kasia', '9': 'ysiä', '10': 'kymppiä',
        J: 'jätkää', Q: 'rouvaa', K: 'kuningasta', A: 'ässää'
    };
    // Näkyvä lyhyt merkintä korttikuviin ja painikkeisiin.
    const SHORT = { '10': '10', J: 'J', Q: 'Q', K: 'K', A: 'A' };

    function order(rank) {
        return RANK_ORDER.indexOf(rank);
    }

    function isFace(rank) {
        return FACE_RANKS.includes(rank);
    }

    // Käykö kortti pinoon, jonka päällimmäinen arvo on topRank (null = tyhjä pino)?
    function canPlay(rank, topRank) {
        if (rank === '2' || rank === '10') return true;
        if (topRank === null || topRank === undefined || topRank === '2') return true;
        if (isFace(rank) && order(topRank) < order('7')) return false;
        return order(rank) >= order(topRank);
    }

    // Selitys, miksi kortti ei käy, tai null jos se käy.
    function playError(rank, topRank) {
        if (canPlay(rank, topRank)) return null;
        if (isFace(rank) && order(rank) >= order(topRank)) return 'Kuvakortti käy vasta seiskan päälle.';
        return `${capitalize(NOMINATIVE[rank])} ei käy, päällimmäisenä on ${NOMINATIVE[topRank]}.`;
    }

    // Montako samanarvoista korttia on pinon päällä peräkkäin.
    function topRun(pileRanks) {
        if (pileRanks.length === 0) return 0;
        const top = pileRanks[pileRanks.length - 1];
        let run = 0;
        for (let i = pileRanks.length - 1; i >= 0 && pileRanks[i] === top; i--) run++;
        return run;
    }

    // Kaatuuko pino, kun siihen lyödään count korttia arvoa rank?
    function clearsPile(rank, pileRanks, count) {
        if (rank === '10') return true;
        const top = pileRanks.length ? pileRanks[pileRanks.length - 1] : null;
        const run = top === rank ? topRun(pileRanks) : 0;
        return run + count >= CLEAR_COUNT;
    }

    // Kaikki arvot, jotka käyvät pinoon (Alt+P ja näkyvä vihje).
    function allowedRanks(topRank) {
        return SORT_ORDER.filter(rank => canPlay(rank, topRank));
    }

    // Lajittelee kortit (tai arvot) luettelojärjestykseen: 3 … A, kakkoset viimeisenä.
    function sortRanks(items) {
        const rankOf = item => (typeof item === 'string' ? item : item.rank);
        return items.sort((a, b) => {
            const diff = SORT_ORDER.indexOf(rankOf(a)) - SORT_ORDER.indexOf(rankOf(b));
            if (diff !== 0 || typeof a === 'string') return diff;
            return String(a.suit).localeCompare(String(b.suit));
        });
    }

    function capitalize(text) {
        return text.charAt(0).toUpperCase() + text.slice(1);
    }

    // rankWord('3') → "kolmonen", rankWord('3', 2) → "2 kolmosta",
    // rankWord('K', 1, 'acc') → "kuninkaan".
    function rankWord(rank, count = 1, grammaticalCase = 'nom') {
        if (count !== 1) return `${count} ${PARTITIVE[rank]}`;
        return grammaticalCase === 'acc' ? ACCUSATIVE[rank] : NOMINATIVE[rank];
    }

    // Ryhmitelty luettelo: "2 kolmosta, kutonen, ässä". Kortit tai arvot käyvät.
    // options.and: viimeinen erotin " ja ". options.case: 'nom' tai 'acc'.
    function formatRanks(items, options = {}) {
        const ranks = sortRanks(items.map(item => (typeof item === 'string' ? item : item.rank)));
        const groups = [];
        for (const rank of ranks) {
            const last = groups[groups.length - 1];
            if (last && last.rank === rank) last.count++;
            else groups.push({ rank, count: 1 });
        }
        const words = groups.map(g => rankWord(g.rank, g.count, options.case || 'nom'));
        if (options.and && words.length > 1) {
            return `${words.slice(0, -1).join(', ')} ja ${words[words.length - 1]}`;
        }
        return words.join(', ');
    }

    function shortRank(rank) {
        return SHORT[rank] || rank;
    }

    return {
        RANK_ORDER, SORT_ORDER, FACE_RANKS, CLEAR_COUNT,
        order, isFace, canPlay, playError, topRun, clearsPile, allowedRanks,
        sortRanks, rankWord, formatRanks, shortRank, capitalize
    };
});
