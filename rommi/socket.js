'use strict';
// Rommin Socket.IO-kerros omassa nimiavaruudessaan (/rommi):
//
//   require('./rommi/socket').attach(io, { app });
//
// Runko on yhteinen ginirommin kanssa (korttipelit/rommisocket.js).

const { Game, GameError, MIN_PLAYERS, MAX_PLAYERS, cleanSettings } = require('./game.js');
const robotti = require('./robotti.js');
const { attachRummyGame, cardIdArg, cardIdsArg } = require('../korttipelit/rommisocket.js');

function attach(io, options = {}) {
    return attachRummyGame(io, {
        namespace: '/rommi',
        saveName: 'rommi',
        label: 'Rommi',
        Game, GameError, robotti,
        minPlayers: MIN_PLAYERS,
        maxPlayers: MAX_PLAYERS,
        cleanSettings,
        actions: {
            'draw': (game, id) => game.drawStock(id),
            'take-discard': (game, id) => game.takeDiscard(id),
            'meld': (game, id, data) => game.meld(id, cardIdsArg(data, GameError)),
            'lay-off': (game, id, data) => {
                if (!Number.isInteger(data.meldId)) throw new GameError('Choose a meld on the table.');
                return game.layOff(id, cardIdsArg(data, GameError), data.meldId);
            },
            'discard': (game, id, data) => game.discardCard(id, cardIdArg(data, GameError))
        }
    }, options);
}

module.exports = { attach };
