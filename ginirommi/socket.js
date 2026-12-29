'use strict';
// Ginirommin Socket.IO-kerros omassa nimiavaruudessaan (/ginirommi):
//
//   require('./ginirommi/socket').attach(io, { app });
//
// Runko on yhteinen rommin kanssa (korttipelit/rommisocket.js).

const { Game, GameError, PLAYERS } = require('./game.js');
const robotti = require('./robotti.js');
const { attachRummyGame, cardIdArg } = require('../korttipelit/rommisocket.js');

function attach(io, options = {}) {
    return attachRummyGame(io, {
        namespace: '/ginirommi',
        saveName: 'ginirommi',
        label: 'Ginirommi',
        Game, GameError, robotti,
        minPlayers: PLAYERS,
        maxPlayers: PLAYERS,
        actions: {
            'draw': (game, id) => game.drawStock(id),
            'take-discard': (game, id) => game.takeDiscard(id),
            'pass': (game, id) => game.passUpcard(id),
            'discard': (game, id, data) => game.discardCard(id, cardIdArg(data, GameError)),
            'knock': (game, id, data) => game.knock(id, cardIdArg(data, GameError))
        }
    }, options);
}

module.exports = { attach };
