// Rommi (Rummy) – selainohjelma. Yhteinen runko: korttipelit/rommipohja.js.
// Palvelin tarkistaa kaikki siirrot. Peli on englanniksi.
(function () {
    'use strict';

    const Y = window.Yhdistelmat;
    const OPTIONS = { aceHigh: true, value: Y.rummyValue };

    function ownerName(g, h, meld) {
        return meld.ownerId === h.myId() ? 'you' : h.nameOf(meld.ownerId);
    }

    // Yhdistelmän numero on sen paikka pöydällä (1, 2, ...).
    function meldLabel(g, h, meld) {
        const number = g.melds.indexOf(meld) + 1;
        return `${number}. ${Y.meldName(meld.cards, OPTIONS)} (${ownerName(g, h, meld)})`;
    }

    // Pöydän asetus: saako lisätä toisten yhdistelmiin (oletus kyllä).
    function layOffOthers(g) {
        return !g.settings || g.settings.layOffOthers !== false;
    }

    function mayLayOffOn(g, meld) {
        return layOffOthers(g) || meld.ownerId === g.myId;
    }

    // Yhdistelmät, joihin valitut kortit sopivat ja joihin saa lisätä.
    function fittingMelds(g, cards) {
        return g.melds.filter(m => mayLayOffOn(g, m) && Y.canLayOff(m.cards, cards, OPTIONS));
    }

    function settingsText(settings) {
        const others = !settings || settings.layOffOthers !== false;
        return others
            ? 'Players may lay off cards on other players\' melds.'
            : 'Players may lay off cards only on their own melds.';
    }

    // ----- Toiminnot -----

    function requireTurn(g, h) {
        if (g.hand === null) return false;
        if (g.currentId !== h.myId()) {
            h.respond(g.phase === 'round-over' || g.phase === 'over'
                ? 'The round is over.'
                : `It is not your turn. ${h.nameOf(g.currentId)} is to play.`);
            return false;
        }
        return true;
    }

    function requirePlay(g, h) {
        if (!requireTurn(g, h)) return false;
        if (g.phase !== 'play') {
            h.respond('Draw a card first: N from the stock or U from the discard pile.');
            return false;
        }
        return true;
    }

    function drawStock(g, h) {
        if (!requireTurn(g, h)) return;
        if (g.phase !== 'draw') {
            h.respond('You have already drawn. Meld with M, lay off with L or discard with R.');
            return;
        }
        // Nostopakka on loppunut eikä sitä voi uusia: nosto päättää jaon kaikilta,
        // joten se varmistetaan (Pagatin säännöt, ks. rommi/game.js).
        if (g.stockEndsRound) {
            const top = g.discardTop ? ` You can still take the ${Y.cardName(g.discardTop)} with U instead.` : '';
            h.confirmDialog(`${stockOutText(g)} Drawing ends the deal in a draw, and everyone scores the cards in their hand. End the deal?${top}`)
                .then(ok => { if (ok) h.send('draw'); });
            return;
        }
        h.send('draw');
    }

    // Monesko nostopakka peräkkäin ilman pöytäystä on menossa (quietRun, 0 jos
    // tämän pakan aikana on pöydätty): "Stock: 24 cards, second stock in a row
    // without melds." Kolmannella kerrotaan, että jako päättyy tasapeliin.
    const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth'];

    function stockText(g, h) {
        if (g.stockEndsRound) return 'Stock: empty. Drawing now ends the deal in a draw.';
        const base = `Stock: ${h.cardsText(g.stockCount)}`;
        if (g.quietRun === 0) return `${base}. Melds have been made during this stock.`;
        const text = `${base}, ${ORDINALS[g.quietRun - 1]} stock in a row without melds.`;
        return g.quietRun >= g.quietLimit
            ? `${text} If it runs out before anyone melds or lays off, the deal ends in a draw.`
            : `${text} After ${g.quietLimit} in a row, the deal ends in a draw.`;
    }

    function stockOutText(g) {
        return g.quietRun >= g.quietLimit
            ? `The stock has run out ${g.quietLimit} times in a row without anyone melding or laying off.`
            : 'The stock has run out, and the discard pile is too small for a new stock.';
    }

    function takeDiscard(g, h) {
        if (!requireTurn(g, h)) return;
        if (g.phase !== 'draw') {
            h.respond('You have already drawn. Meld with M, lay off with L or discard with R.');
            return;
        }
        h.send('take-discard');
    }

    function meld(g, h) {
        if (!requirePlay(g, h)) return;
        const cards = h.selectedCards();
        if (cards.length < 3) {
            h.respond('Select at least 3 cards for a set or a run, then press M.');
            return;
        }
        if (!Y.isMeld(cards, OPTIONS)) {
            h.respond(`${Y.listCards(cards)} is not a set or a run.`);
            return;
        }
        h.clearSelection();
        h.send('meld', { cardIds: cards.map(Y.cardId) });
    }

    function sendLayOff(h, cards, meldId) {
        h.clearSelection();
        h.send('lay-off', { cardIds: cards.map(Y.cardId), meldId });
    }

    function layOff(g, h) {
        if (!requirePlay(g, h)) return;
        const cards = h.selectedCards();
        if (cards.length === 0) {
            h.respond('Select the cards to lay off first, then press L.');
            return;
        }
        const targets = fittingMelds(g, cards);
        if (targets.length === 0) {
            const othersFit = g.melds.some(m => Y.canLayOff(m.cards, cards, OPTIONS));
            h.respond(othersFit
                ? `${Y.listCards(cards)} ${cards.length === 1 ? 'fits' : 'fit'} only other players' melds. At this table you can lay off only on your own melds.`
                : `${Y.listCards(cards)} ${cards.length === 1 ? 'does' : 'do'} not fit any meld on the table.`);
            return;
        }
        if (targets.length === 1) {
            sendLayOff(h, cards, targets[0].id);
            return;
        }
        openLayOffDialog(g, h, cards, targets);
    }

    // Useampi sopiva yhdistelmä: valinta painikkeilla (Tab ja Enter, Esc peruu).
    function openLayOffDialog(g, h, cards, targets) {
        const { $ } = h;
        const dialog = $('layoff-dialog');
        const list = $('layoff-options');
        const previousFocus = document.activeElement;
        $('layoff-text').textContent = `Lay off ${Y.listCards(cards)} to which meld?`;
        list.replaceChildren();
        for (const target of targets) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = meldLabel(g, h, target);
            button.addEventListener('click', () => {
                dialog.close();
                sendLayOff(h, cards, target.id);
            });
            list.appendChild(button);
        }
        dialog.addEventListener('close', () => {
            if (previousFocus && previousFocus.focus && document.contains(previousFocus)) previousFocus.focus();
        }, { once: true });
        dialog.showModal();
        list.querySelector('button').focus();
    }

    function discard(g, h) {
        if (!requirePlay(g, h)) return;
        const cards = h.selectedCards();
        if (cards.length !== 1) {
            h.respond(cards.length ? 'Select only the card to discard, then press R.' : 'Select the card to discard first, for example H and 8.');
            return;
        }
        h.clearSelection();
        h.send('discard', { cardId: Y.cardId(cards[0]) });
    }

    // ----- Lukukomennot -----

    function meldsText(g, h) {
        if (!g.melds.length) return 'No melds on the table.';
        return `Melds: ${g.melds.map(m => meldLabel(g, h, m)).join('; ')}.`;
    }

    function readTable(g, h) {
        const top = g.discardTop ? Y.cardName(g.discardTop) : 'empty';
        h.respond(`Discard pile: ${top}. ${stockText(g, h)} ${g.melds.length ? `${g.melds.length} ${g.melds.length === 1 ? 'meld' : 'melds'} on the table.` : 'No melds on the table.'}`);
    }

    function readSelection(g, h) {
        const cards = h.selectedCards();
        if (cards.length === 0) {
            const best = g.hand ? Y.bestArrangement(g.hand, OPTIONS) : null;
            h.respond(best && best.melds.length
                ? `No cards selected. You could meld ${best.melds.map(m => Y.meldName(m, OPTIONS)).join(' and ')}.`
                : 'No cards selected.');
            return;
        }
        const parts = [`Selected: ${Y.listCards(cards)}.`];
        if (cards.length >= 3 && Y.isMeld(cards, OPTIONS)) parts.push(`This is ${Y.meldName(cards, OPTIONS)}: press M to meld.`);
        const targets = fittingMelds(g, cards);
        if (targets.length) parts.push(`Fits ${targets.map(m => meldLabel(g, h, m)).join(' or ')}: press L to lay off.`);
        if (cards.length === 1) parts.push('Press R to discard.');
        h.respond(parts.join(' '));
    }

    function scoresText(g, h) {
        return g.players.map(p => `${p.id === h.myId() ? 'You' : p.name} ${h.pointsText(p.score)}, ${h.cardsText(p.cardCount)}`).join('. ') + '.';
    }

    function readTurn(g, h) {
        if (g.phase === 'over') return h.respond('The game is over.');
        if (g.phase === 'round-over') {
            return h.respond(g.allowedActions.includes('next-round')
                ? 'The round is over. Press N to start the next deal.'
                : `The round is over. Waiting for the table creator ${h.creatorName()} to start the next deal.`);
        }
        if (g.currentId !== h.myId()) return h.respond(`To play: ${h.nameOf(g.currentId)}.`);
        h.respond(g.phase === 'draw' ? drawText(g) : 'Your turn: meld with M, lay off with L, or discard with R.');
    }

    function drawText(g) {
        const top = g.discardTop ? Y.cardName(g.discardTop) : null;
        if (g.stockEndsRound) {
            return `Your turn. ${stockOutText(g)} ${top ? `Take the ${top} with U, or press N to end the deal.` : 'Press N to end the deal.'}`;
        }
        if (g.stockCount === 0) {
            return `Your turn. The stock is empty: N shuffles the discard pile into a new stock and draws. U takes the ${top}.`;
        }
        return `Your turn. Draw: N from the stock, U for the ${top}.`;
    }

    function turnText(g, h) {
        if (g.phase === 'round-over' && g.allowedActions.includes('next-round')) return 'Press N to start the next deal.';
        if (g.currentId !== h.myId()) return null;
        if (g.phase === 'draw') return drawText(g);
        return null;
    }

    function resultSentence(e, h) {
        const points = e.results.filter(r => r.id !== e.outId)
            .map(r => `${h.who(r.id, r.name)} ${r.points}`).join(', ');
        const totals = e.results.map(r => `${h.who(r.id, r.name)} ${r.total}`).join(', ');
        const start = e.outId ? `${h.who(e.outId, e.outName, true)} went out.` : 'Nobody went out.';
        return `${start} Points this round: ${points}. Totals: ${totals}.`;
    }

    function eventText(e, h) {
        const card = c => Y.cardName(c);
        switch (e.type) {
            case 'start': {
                const rule = e.settings && e.settings.layOffOthers === false ? ' You may lay off cards only on your own melds.' : '';
                return `Game started. Players: ${e.playerNames.join(', ')}. Dealer: ${h.who(e.dealerId, e.dealerName)}. ${e.handSize} cards each.${rule} The upcard is the ${card(e.upcard)}.`;
            }
            case 'settings-changed':
                return `${h.who(e.playerId, e.byName, true)} changed the settings. ${settingsText(e.settings)}`;
            case 'round-start':
                return `Deal ${e.round}. Dealer: ${h.who(e.dealerId, e.dealerName)}. The upcard is the ${card(e.upcard)}.`;
            case 'resumed': {
                const scores = e.scores.map(s => `${h.who(s.id, s.name)} ${s.score}`).join(', ');
                return `The saved game continues from deal ${e.round}. Scores: ${scores}. The upcard is the ${card(e.upcard)}.`;
            }
            case 'draw-stock':
                return e.card ? `You drew the ${card(e.card)}.` : `${h.who(e.playerId, e.name, true)} drew from the stock.`;
            case 'take-discard':
                return `${h.who(e.playerId, e.name, true)} took the ${card(e.card)}.`;
            case 'meld':
                return `${h.who(e.playerId, e.name, true)} melded ${Y.meldName(e.cards, OPTIONS)}.`;
            case 'lay-off': {
                let owner;
                if (e.ownerId === e.playerId) owner = h.isMe(e.playerId) ? 'your own' : 'their own';
                else owner = h.isMe(e.ownerId) ? 'your' : `${e.ownerName}'s`;
                return `${h.who(e.playerId, e.name, true)} laid off ${Y.listCards(e.cards)} to ${owner} meld, now ${Y.meldName(e.meldCards, OPTIONS)}.`;
            }
            case 'discard':
                return `${h.who(e.playerId, e.name, true)} discarded the ${card(e.card)}.`;
            case 'stock-turned': {
                let text = `The stock ran out. The discard pile was shuffled into a new stock. The new upcard is the ${card(e.upcard)}.`;
                if (e.quietStocks > 0) {
                    text += ` ${e.quietStocks === 1 ? 'One stock has' : `${e.quietStocks} stocks in a row have`} run out without melds. After ${e.quietLimit}, the deal ends in a draw.`;
                }
                return text;
            }
            case 'stock-exhausted':
                return e.reason === 'small'
                    ? 'The stock ran out, and the discard pile is too small for a new stock. The deal ends in a draw, and everyone scores the cards in their hand.'
                    : 'Three stocks in a row ran out without anyone melding or laying off, and the discard was not taken. The deal ends in a draw, and everyone scores the cards in their hand.';
            case 'round-over':
                return resultSentence(e, h);
            case 'over': {
                const names = e.winnerIds.map((id, i) => h.who(id, e.winnerNames[i]));
                const iWon = e.winnerIds.includes(h.myId());
                const winner = e.winnerIds.length === 1
                    ? (iWon ? 'You won' : `${names[0]} won`)
                    : `${h.capitalize(h.listWords(names))} share the win`;
                return `Game over. ${winner} with ${h.pointsText(e.winningScore)}.`;
            }
            default:
                return undefined;
        }
    }

    // ----- Piirto -----

    function renderTable(g, h) {
        const { $ } = h;
        $('table-heading').textContent = `Deal ${g.round}`;
        $('stock-info').textContent = stockText(g, h);
        const pile = $('discard-pile');
        pile.replaceChildren();
        if (g.discardTop) pile.appendChild(h.createCardElement(g.discardTop));
        else pile.textContent = 'Empty';

        const list = $('melds');
        list.replaceChildren();
        $('melds-heading').textContent = g.melds.length ? `Melds on the table (${g.melds.length})` : 'Melds on the table';
        if (!g.melds.length) {
            const item = document.createElement('li');
            item.className = 'meld-empty';
            item.textContent = 'No melds yet.';
            list.appendChild(item);
            return;
        }
        const chosen = h.selectedCards();
        for (const meld of g.melds) {
            const item = document.createElement('li');
            item.className = 'meld';
            const fits = chosen.length > 0 && g.currentId === h.myId() && g.phase === 'play' && mayLayOffOn(g, meld)
                && Y.canLayOff(meld.cards, chosen, OPTIONS);
            if (fits) item.classList.add('is-target');
            const label = document.createElement('span');
            label.className = 'meld-label';
            label.textContent = meldLabel(g, h, meld) + (fits ? ' – the selection fits' : '');
            item.append(label, h.cardRow(meld.cards));
            item.addEventListener('click', () => {
                const cards = h.selectedCards();
                const now = h.game();
                if (!cards.length || !now) return;
                if (!requirePlay(now, h)) return;
                if (!mayLayOffOn(now, meld)) {
                    h.respond('At this table you can lay off only on your own melds.');
                    return;
                }
                if (!Y.canLayOff(meld.cards, cards, OPTIONS)) {
                    h.respond(`${Y.listCards(cards)} ${cards.length === 1 ? 'does' : 'do'} not fit ${Y.meldName(meld.cards, OPTIONS)}.`);
                    return;
                }
                sendLayOff(h, cards, meld.id);
            });
            list.appendChild(item);
        }
    }

    function updateActions(g, h) {
        const { $ } = h;
        const isPlayer = g.hand !== null;
        for (const id of ['draw-button', 'take-button', 'meld-button', 'layoff-button', 'discard-button-game', 'clear-button']) $(id).hidden = !isPlayer;
        if (!isPlayer) return;
        const acts = g.allowedActions;
        const chosen = h.selectedCards();
        const set = (id, enabled) => $(id).setAttribute('aria-disabled', enabled ? 'false' : 'true');
        set('draw-button', acts.includes('draw'));
        $('draw-button').textContent = g.stockEndsRound && acts.includes('draw') ? 'End the deal (N)' : 'Draw from stock (N)';
        set('take-button', acts.includes('take-discard'));
        set('meld-button', acts.includes('meld') && chosen.length >= 3 && Y.isMeld(chosen, OPTIONS));
        set('layoff-button', acts.includes('lay-off') && chosen.length > 0 && fittingMelds(g, chosen).length > 0);
        set('discard-button-game', acts.includes('discard') && chosen.length === 1);
    }

    function resultLines(g, h) {
        const lines = [];
        const r = g.result;
        if (r) {
            lines.push(r.outId ? `${h.who(r.outId, r.outName, true)} went out.` : 'Nobody went out: everyone scored the cards in their hand.');
            for (const res of r.results) {
                if (res.id === r.outId) continue;
                const box = document.createElement('div');
                box.className = 'knock-hand';
                const title = document.createElement('h4');
                title.textContent = `${res.id === h.myId() ? `${res.name} (you)` : res.name}: ${h.pointsText(res.points)}`;
                box.appendChild(title);
                if (res.cards.length) box.appendChild(h.cardRow(res.cards));
                lines.push(box);
            }
        }
        lines.push(`Lowest score wins. The game ends when someone reaches ${g.gameEndScore} points.`);
        return lines;
    }

    function selectionHint(g, h) {
        if (g.phase !== 'play' || g.currentId !== h.myId()) return '';
        const cards = h.selectedCards();
        if (cards.length >= 3 && Y.isMeld(cards, OPTIONS)) return ' Press M to meld.';
        if (fittingMelds(g, cards).length) return ' Press L to lay off.';
        return '';
    }

    window.RommiPohja.start({
        key: 'rommi',
        namespace: '/rommi',
        title: 'Rummy',
        aceHigh: true,
        maxSelection: g => (g.hand ? g.hand.length : 0),
        playersNeeded: () => 'Rummy needs 3–6 players.',
        followups: ['meld', 'lay-off', 'stock-turned', 'stock-exhausted', 'round-over', 'over'],
        moveTypes: ['draw-stock', 'take-discard', 'meld', 'lay-off', 'discard'],
        isOwnMove: (e, h) => ['draw-stock', 'take-discard', 'meld', 'lay-off', 'discard'].includes(e.type) && h.isMe(e.playerId, e.name),
        eventText,
        turnText,
        turnBarText(g, h) {
            if (g.phase === 'over') return 'Game over.';
            if (g.phase === 'round-over') return `Deal ${g.round} over.`;
            if (g.currentId === h.myId()) {
                return g.phase === 'draw' ? 'Your turn: draw (N) or take the discard (U)' : 'Your turn: meld (M), lay off (L) or discard (R)';
            }
            return `To play: ${h.nameOf(g.currentId)}${h.isRobot(g.currentId) ? ' – thinking…' : ''}`;
        },
        playerDetails: p => [`score ${p.score}`],
        renderTable,
        updateActions,
        resultLines,
        selectionHint,
        plainKeys: { n: drawStock, u: takeDiscard, m: meld, l: layOff, r: discard },
        altKeys: { KeyC: readSelection, KeyT: (g, h) => h.respond(meldsText(g, h)) },
        readTable,
        readTurn,
        readScores: (g, h) => h.respond(scoresText(g, h)),
        summaryParts: (g, h) => [scoresText(g, h), `Stocks in a row without melds: ${g.quietRun} of ${g.quietLimit}.`, settingsText(g.settings), `Game to ${g.gameEndScore}.`],
        // Odotushuone: asetusten tiivistelmä kaikille, muutospainike pöydän luojalle.
        renderLobby(state, h) {
            const { $ } = h;
            const t = state.table;
            $('settings-summary').textContent = t.resuming
                ? `${settingsText(t.settings)} The saved game keeps its settings.`
                : settingsText(t.settings);
            $('settings-button').hidden = !(state.you.isCreator && !t.resuming);
        },
        init(h) {
            const { $ } = h;
            const run = fn => () => { const g = h.game(); if (g) fn(g, h); };
            $('draw-button').addEventListener('click', run(drawStock));
            $('take-button').addEventListener('click', run(takeDiscard));
            $('meld-button').addEventListener('click', run(meld));
            $('layoff-button').addEventListener('click', run(layOff));
            $('discard-button-game').addEventListener('click', run(discard));
            $('discard-pile').addEventListener('click', run(takeDiscard));
            $('layoff-cancel').addEventListener('click', () => $('layoff-dialog').close());

            // Asetukset: valintaruutu esitäytetään pöydän nykyisellä asetuksella.
            const dialog = $('settings-dialog');
            $('settings-button').addEventListener('click', () => {
                const state = h.ui.state;
                if (!state) return;
                const settings = state.table.settings || {};
                $('setting-layoff-others').checked = settings.layOffOthers !== false;
                dialog.showModal();
                $('setting-layoff-others').focus();
            });
            $('settings-form').addEventListener('submit', (e) => {
                e.preventDefault();
                h.send('set-settings', { settings: { layOffOthers: $('setting-layoff-others').checked } });
                dialog.close();
            });
            $('settings-cancel').addEventListener('click', () => dialog.close());
            dialog.addEventListener('close', () => {
                const button = $('settings-button');
                if (!button.hidden) button.focus();
            });
        }
    });
})();
