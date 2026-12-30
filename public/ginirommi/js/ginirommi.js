// Ginirommi (Gin Rummy) – selainohjelma. Yhteinen runko: korttipelit/rommipohja.js.
// Palvelin tarkistaa kaikki siirrot. Peli on englanniksi.
(function () {
    'use strict';

    const Y = window.Yhdistelmat;
    const OPTIONS = { aceHigh: false, value: Y.ginValue };

    function arrangement(hand) {
        return Y.bestArrangement(hand, OPTIONS);
    }

    function meldsText(melds) {
        return melds.length ? melds.map(m => Y.meldName(m, OPTIONS)).join('; ') : 'none';
    }

    function deadwoodText(cards, points) {
        return cards.length ? `${Y.listCards(cards)} (${points} ${points === 1 ? 'point' : 'points'})` : 'none';
    }

    // Paras koputus: poisto, joka jättää vähiten hukkaa (ei poistopakasta otettua).
    function bestKnock(g) {
        let best = null;
        for (const card of g.hand) {
            if (Y.cardId(card) === g.drawnFromDiscard) continue;
            const points = arrangement(g.hand.filter(c => c !== card)).points;
            if (!best || points < best.points) best = { card, points };
        }
        return best;
    }

    function resultSentences(result, h) {
        if (!result) return [];
        if (result.kind === 'dead') return ['The stock is down to 2 cards and nobody knocked. The deal is a draw, and the same dealer deals again.'];
        const k = result.knocker;
        const d = result.defender;
        const lines = [];
        const knockerWho = h.who(k.id, k.name, true);
        lines.push(`${knockerWho} ${result.kind === 'gin' ? 'went gin' : `knocked with ${k.points}`}. Melds: ${meldsText(k.melds)}. Deadwood: ${deadwoodText(k.deadwood, k.points)}.`);
        let defender = `${h.who(d.id, d.name, true)}: melds ${meldsText(d.melds)}.`;
        if (d.layoffs.length) defender += ` Laid off ${Y.listCards(d.layoffs)}.`;
        defender += ` Deadwood: ${deadwoodText(d.deadwood, d.points)}.`;
        lines.push(defender);
        const winner = h.who(result.winnerId, result.winnerName, true);
        if (result.kind === 'gin') lines.push(`Gin: ${winner} ${h.isMe(result.winnerId) ? 'score' : 'scores'} ${result.points} points, including the 25 point gin bonus.`);
        else if (result.kind === 'undercut') lines.push(`Undercut: ${winner} ${h.isMe(result.winnerId) ? 'score' : 'scores'} ${result.points} points, including the 25 point undercut bonus.`);
        else lines.push(`${winner} ${h.isMe(result.winnerId) ? 'score' : 'scores'} ${h.pointsText(result.points)}.`);
        return lines;
    }

    function finalsSentence(finals, h) {
        return finals.map(f => `${h.who(f.id, f.name, true)}: ${f.score} + ${f.lineBonus} for deals won${f.gameBonus ? ` + ${f.gameBonus} game bonus` : ''} = ${f.total}.`).join(' ');
    }

    function scoresText(g, h) {
        return g.players.map(p => `${p.id === h.myId() ? 'You' : p.name} ${h.pointsText(p.score)}, ${p.dealsWon} ${p.dealsWon === 1 ? 'deal' : 'deals'} won`).join('. ') + '.';
    }

    function opponent(g, h) {
        return g.players.find(p => p.id !== h.myId()) || g.players[1];
    }

    // ----- Toiminnot -----

    function requireTurn(g, h) {
        if (g.hand === null) return false;
        if (g.currentId !== h.myId()) {
            h.respond(g.phase === 'round-over' || g.phase === 'over'
                ? 'The deal is over.'
                : `It is not your turn. ${h.nameOf(g.currentId)} is to play.`);
            return false;
        }
        return true;
    }

    function drawOrPass(g, h) {
        if (!requireTurn(g, h)) return;
        if (g.phase === 'offer') h.send('pass');
        else if (g.phase === 'draw') h.send('draw');
        else h.respond('You have drawn. Select a card and press R to discard, or E to knock.');
    }

    function takeDiscard(g, h) {
        if (!requireTurn(g, h)) return;
        if (g.phase === 'discard') {
            h.respond('You have drawn. Select a card and press R to discard, or E to knock.');
            return;
        }
        if (g.mustDrawStock) {
            h.respond('Both players passed the upcard. Draw from the stock with N.');
            return;
        }
        h.send('take-discard');
    }

    function selectedOne(g, h, verb) {
        const chosen = h.selectedCards();
        if (chosen.length !== 1) {
            h.respond(`Select the card to ${verb} first, for example H and 8.`);
            return null;
        }
        return chosen[0];
    }

    function discard(g, h) {
        if (!requireTurn(g, h)) return;
        if (g.phase !== 'discard') {
            h.respond(g.phase === 'offer' ? 'Take the upcard with U or pass with N.' : 'Draw a card first: N from the stock or U from the discard pile.');
            return;
        }
        const card = selectedOne(g, h, 'discard');
        if (!card) return;
        h.clearSelection();
        h.send('discard', { cardId: Y.cardId(card) });
    }

    function knock(g, h) {
        if (!requireTurn(g, h)) return;
        if (g.phase !== 'discard') {
            h.respond('You can knock after drawing a card.');
            return;
        }
        const card = selectedOne(g, h, 'discard face down when knocking');
        if (!card) return;
        h.clearSelection();
        h.send('knock', { cardId: Y.cardId(card) });
    }

    // ----- Lukukomennot -----

    function readTable(g, h) {
        const top = g.discardTop ? Y.cardName(g.discardTop) : 'empty';
        const opp = opponent(g, h);
        h.respond(`Discard pile: ${top}. Stock: ${h.cardsText(g.stockCount)}. ${opp.name}: ${h.cardsText(opp.cardCount)}.`);
    }

    function readArrangement(g, h) {
        if (g.hand === null) {
            h.respond('You do not have a hand.');
            return;
        }
        const best = arrangement(g.hand);
        let text = `Melds: ${meldsText(best.melds)}. Deadwood: ${deadwoodText(best.deadwood, best.points)}.`;
        if (g.phase === 'discard' && g.currentId === h.myId()) {
            const k = bestKnock(g);
            if (k && k.points === 0) text += ` You can go gin by discarding the ${Y.cardName(k.card)}.`;
            else if (k && k.points <= g.knockLimit) text += ` You can knock by discarding the ${Y.cardName(k.card)}, leaving ${k.points}.`;
            else if (k) text += ` Best discard: ${Y.cardName(k.card)}, leaving ${k.points}. You need ${g.knockLimit} or less to knock.`;
        }
        h.respond(text);
    }

    function readResult(g, h) {
        if (!g.result) {
            h.respond('No knock yet this deal.');
            return;
        }
        h.respond(resultSentences(g.result, h).join(' '));
    }

    function readTurn(g, h) {
        if (g.phase === 'over') return h.respond('The game is over.');
        if (g.phase === 'round-over') {
            return h.respond(g.allowedActions.includes('next-round')
                ? 'The deal is over. Press N to start the next deal.'
                : `The deal is over. Waiting for the table creator ${h.creatorName()} to start the next deal.`);
        }
        if (g.currentId !== h.myId()) return h.respond(`To play: ${h.nameOf(g.currentId)}.`);
        h.respond(turnText(g, h, true) || 'Your turn.');
    }

    // ----- Teksti vuoron alkaessa -----

    function turnText(g, h, always = false) {
        if (g.phase === 'round-over' && g.allowedActions.includes('next-round')) return 'Press N to start the next deal.';
        if (g.currentId !== h.myId()) return null;
        const top = g.discardTop ? Y.cardName(g.discardTop) : null;
        if (g.phase === 'offer') return `Your turn. Take the upcard, the ${top}, with U, or pass with N.`;
        if (g.phase === 'draw') {
            if (g.mustDrawStock) return 'Your turn. Draw from the stock with N.';
            return `Your turn. Draw: N from the stock, U for the ${top}.`;
        }
        if (g.phase === 'discard') {
            const canKnock = g.allowedActions.includes('knock');
            if (always) return `Select a card and press R to discard${canKnock ? ', or E to knock' : ''}.`;
            return canKnock ? 'You can knock.' : null;
        }
        return null;
    }

    function eventText(e, h) {
        const card = c => Y.cardName(c);
        switch (e.type) {
            case 'start':
                return `Game started. Players: ${e.playerNames.join(' and ')}. Dealer: ${h.who(e.dealerId, e.dealerName)}. The upcard is the ${card(e.upcard)}.`;
            case 'round-start':
                return `Deal ${e.round}. Dealer: ${h.who(e.dealerId, e.dealerName)}. The upcard is the ${card(e.upcard)}.`;
            case 'resumed': {
                const scores = e.scores.map(s => `${h.who(s.id, s.name)} ${s.score}`).join(', ');
                return `The saved game continues from deal ${e.round}. Scores: ${scores}. The upcard is the ${card(e.upcard)}.`;
            }
            case 'pass-upcard':
                return `${h.who(e.playerId, e.name, true)} passed the upcard.`;
            case 'take-discard':
                return `${h.who(e.playerId, e.name, true)} took the ${card(e.card)}${e.offer ? ', the upcard' : ''}.`;
            case 'draw-stock':
                return e.card
                    ? `You drew the ${card(e.card)}.`
                    : `${h.who(e.playerId, e.name, true)} drew from the stock.`;
            case 'discard':
                return `${h.who(e.playerId, e.name, true)} discarded the ${card(e.card)}.`;
            case 'knock':
                return e.gin
                    ? `${h.who(e.playerId, e.name, true)} went gin!`
                    : `${h.who(e.playerId, e.name, true)} knocked with ${e.deadwoodPoints}.`;
            case 'round-over':
                return resultSentences(e.result, h).join(' ');
            case 'over': {
                const iWon = e.winnerIds.includes(h.myId());
                const winner = iWon ? 'You win' : `${e.winnerNames[0]} wins`;
                return `Game over. ${winner}${e.shutout ? ' with a shutout' : ''}. ${finalsSentence(e.finals, h)}`;
            }
            default:
                return undefined;
        }
    }

    // ----- Piirto -----

    function renderTable(g, h) {
        const { $ } = h;
        $('table-heading').textContent = `Deal ${g.round}`;
        $('stock-info').textContent = `Stock: ${h.cardsText(g.stockCount)}. The deal is a draw when ${g.deadStock} are left.`;
        const pile = $('discard-pile');
        pile.replaceChildren();
        if (g.discardTop) pile.appendChild(h.createCardElement(g.discardTop));
        else pile.textContent = 'Empty';
        $('discard-label').textContent = g.phase === 'offer' ? 'Upcard (offered)' : 'Discard pile';
        // Jaon jälkeen hukat näkyvät vain tuloksessa (lisäykset pienentävät niitä).
        const dealOver = g.phase === 'round-over' || g.phase === 'over';
        const best = g.hand && !dealOver ? arrangement(g.hand) : null;
        $('deadwood-info').textContent = best
            ? `Your deadwood: ${best.points}${g.hand.length === 11 ? ' (11 cards, before discarding)' : ''}. Melds: ${meldsText(best.melds)}.`
            : '';
    }

    function updateActions(g, h) {
        const { $ } = h;
        const isPlayer = g.hand !== null;
        for (const id of ['draw-button', 'take-button', 'discard-button-game', 'knock-button', 'clear-button']) $(id).hidden = !isPlayer;
        if (!isPlayer) return;
        const acts = g.allowedActions;
        const set = (id, enabled, text) => {
            $(id).setAttribute('aria-disabled', enabled ? 'false' : 'true');
            if (text) $(id).textContent = text;
        };
        set('draw-button', acts.includes('draw') || acts.includes('pass'), acts.includes('pass') ? 'Pass (N)' : 'Draw from stock (N)');
        set('take-button', acts.includes('take-discard'), g.phase === 'offer' ? 'Take upcard (U)' : 'Take discard (U)');
        const one = h.selectedCards().length === 1;
        set('discard-button-game', acts.includes('discard') && one);
        set('knock-button', acts.includes('knock') && one);
    }

    function resultLines(g, h) {
        const lines = resultSentences(g.result, h);
        if (g.result && g.result.knocker) {
            for (const side of [g.result.knocker, g.result.defender]) {
                const box = document.createElement('div');
                box.className = 'knock-hand';
                const title = document.createElement('h4');
                title.textContent = side.id === h.myId() ? `${side.name} (you)` : side.name;
                box.appendChild(title);
                for (const meld of side.melds) box.appendChild(h.cardRow(meld));
                if (side.layoffs && side.layoffs.length) {
                    const p = document.createElement('p');
                    p.textContent = `Laid off: ${Y.listCards(side.layoffs)}`;
                    box.appendChild(p);
                }
                if (side.deadwood.length) {
                    const p = document.createElement('p');
                    p.textContent = `Deadwood (${side.points}):`;
                    box.append(p, h.cardRow(side.deadwood));
                }
                lines.push(box);
            }
        }
        if (g.phase === 'over' && g.finals) lines.push(finalsSentence(g.finals, h));
        else lines.push(`The game ends when someone reaches ${g.gameEndScore} points.`);
        return lines;
    }

    window.RommiPohja.start({
        key: 'ginirommi',
        namespace: '/ginirommi',
        title: 'Gin Rummy',
        aceHigh: false,
        maxSelection: () => 1,
        playersNeeded: () => 'Gin Rummy needs exactly 2 players.',
        followups: ['knock', 'round-over', 'over'],
        moveTypes: ['take-discard', 'pass-upcard', 'draw-stock', 'discard', 'knock'],
        isOwnMove: (e, h) => ['take-discard', 'pass-upcard', 'draw-stock', 'discard', 'knock'].includes(e.type) && h.isMe(e.playerId, e.name),
        eventText,
        turnText: (g, h) => turnText(g, h),
        turnBarText(g, h) {
            if (g.phase === 'over') return 'Game over.';
            if (g.phase === 'round-over') return `Deal ${g.round} over.`;
            if (g.currentId === h.myId()) {
                if (g.phase === 'offer') return 'Your turn: take the upcard (U) or pass (N)';
                if (g.phase === 'draw') return g.mustDrawStock ? 'Your turn: draw from the stock (N)' : 'Your turn: draw (N) or take the discard (U)';
                return 'Your turn: discard (R) or knock (E)';
            }
            return `To play: ${h.nameOf(g.currentId)}${h.isRobot(g.currentId) ? ' – thinking…' : ''}`;
        },
        playerDetails: (p, g, h) => [`score ${p.score}`, `${p.dealsWon} ${p.dealsWon === 1 ? 'deal' : 'deals'} won`],
        renderTable,
        updateActions,
        resultLines,
        selectionHint: (g) => (g.phase === 'discard' ? ' Press R to discard or E to knock.' : ''),
        plainKeys: { n: drawOrPass, u: takeDiscard, r: discard, e: knock },
        altKeys: { KeyC: readArrangement, KeyT: readResult },
        readTable,
        readTurn,
        readScores: (g, h) => h.respond(scoresText(g, h)),
        summaryParts: (g, h) => [scoresText(g, h), `Knock with ${g.knockLimit} or less. Game to ${g.gameEndScore}.`],
        init(h) {
            const { $ } = h;
            const run = fn => () => { const g = h.game(); if (g) fn(g, h); };
            $('draw-button').addEventListener('click', run(drawOrPass));
            $('take-button').addEventListener('click', run(takeDiscard));
            $('discard-button-game').addEventListener('click', run(discard));
            $('knock-button').addEventListener('click', run(knock));
            $('discard-pile').addEventListener('click', run(takeDiscard));
        }
    });
})();
