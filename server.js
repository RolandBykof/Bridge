/**
 * BridgeCircle - Human Players Only Server
 * Multiplayer bridge game server that requires real human players
 */

require('dotenv').config();
const express = require('express');
const http = require('http');
const socketIO = require('socket.io');
const path = require('path');
const crypto = require('crypto');
const cors = require('cors');
const robot = require('./lib/robot');
const solver = require('./lib/bridge_solver_wasm');
const DdReview = require('./public/js/dd-review');
const { dealCards, countHcp } = require('./lib/deal');
const Pbn = require('./lib/pbn');
const Practice = require('./lib/practice/table');
const practiceBank = require('./lib/practice/bank').createBank();
const Puhe = require('./korttipelit/puhe');
const Claim = require('./lib/claim');

// Initialize Express app and server
const app = express();
const server = http.createServer(app);
const io = socketIO(server);

// Musta Maija: oma Socket.IO-nimiavaruus /maija ja sivu /maija/ (kansiot maija/ ja public/maija/).
require('./maija/socket').attach(io, { app });
// Ristiseiska: nimiavaruus /ristiseiska ja sivu /ristiseiska/ (kansiot ristiseiska/ ja public/ristiseiska/).
require('./ristiseiska/socket').attach(io, { app });
// Hertta (englanniksi): nimiavaruus /hertta ja sivu /hertta/ (kansiot hertta/ ja public/hertta/).
require('./hertta/socket').attach(io, { app });
// Kasino: nimiavaruus /kasino ja sivu /kasino/ (kansiot kasino/ ja public/kasino/).
require('./kasino/socket').attach(io, { app });
// China hand: nimiavaruus /chinahand ja sivu /chinahand/ (kansiot chinahand/ ja public/chinahand/).
require('./chinahand/socket').attach(io, { app });
// Rommi (Rummy) ja ginirommi (Gin Rummy), englanniksi: nimiavaruudet /rommi ja
// /ginirommi (ks. suunnitelmat/rommi ja ginirommi.html).
require('./rommi/socket').attach(io, { app });
require('./ginirommi/socket').attach(io, { app });

// Server state
const tables = new Map(); // Active tables by code
const players = new Map(); // Players by Socket ID

// Constants
const CARD_SUITS = ["spades", "hearts", "diamonds", "clubs"];
const CARD_VALUES = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];
const MAX_IDLE_TIME = 3600000; // 1 hour in milliseconds
const RECONNECT_TIMEOUT = 300000; // 5 minuuttia
// Odotushuoneessa paikka pidetään lyhyemmän ajan, jotta sivun päivitys ei vie
// paikkaa, mutta pois lähteneen paikka vapautuu muille pian.
const WAITING_RECONNECT_TIMEOUT = 60000; // 1 minuutti

// Kibitsointi (ks. kibitsointi.html): kibitserit ovat pöydän omassa listassa
// table.kibitzers eivätkä neljällä pelipaikalla. 'kibitzer' on paikanvalinnan
// viides vaihtoehto ilmansuuntien rinnalla.
const SEATS = ['north', 'east', 'south', 'west'];
const KIBITZER = 'kibitzer';
const MAX_KIBITZERS = 10;

// Minibridge
const MINI_GAME_LEVEL = { N: 3, S: 4, H: 4, D: 5, C: 5 };
const MINI_TRUMP = { S: 'spades', H: 'hearts', D: 'diamonds', C: 'clubs', N: null };

// Testitila (testityokalu/, ks. testityökalusuunnitelma.html). Päällä vain, kun
// palvelin käynnistetään muuttujalla TEST_MODE=1; tuotannossa sitä ei aseteta.
// Testitila lyhentää odotukset, avaa testisivun ja lähettää jaon tiedot
// testiyhteyksille jaon päätyttyä. TEST_DELAYS=normal pitää odotukset ennallaan.
const TEST_MODE = process.env.TEST_MODE === '1';
const FAST_DELAYS = TEST_MODE && process.env.TEST_DELAYS !== 'normal';

// Kaikki pelin tarkoitukselliset odotukset yhdessä paikassa. Testitilassa vain
// ajastimien pituudet muuttuvat, pelin logiikka pysyy samana.
const DELAYS = FAST_DELAYS ? {
  robotThinkMin: 0,
  robotThinkJitter: 20,
  trickPause: 30,
  allPassedRedeal: 30,
  miniRedeal: 30,
  autoNextDeal: 50,
  claimAnswer: 30
} : {
  robotThinkMin: 1200,
  robotThinkJitter: 800,
  trickPause: 3000,
  allPassedRedeal: 3000,
  miniRedeal: 3000,
  autoNextDeal: 10000,
  // Robottipuolustajan vastaus vaatimukseen: hetki, jotta vaatimus ehditään
  // kuulla ennen vastausta.
  claimAnswer: 1000
};

// TILAPÄINEN: Lammio Readerin DAISY Online -demopalvelin (kansio demo-server/).
// Ei linkkiä pääsivulla; toimii vain suoralla osoitteella
// /daisy-demo/daisyonline/service/. Poista tämä rivi, kun demoa ei enää tarvita.
app.use('/daisy-demo', require('./demo-server/server'));

// Static files
app.use(express.static(path.join(__dirname, 'public')));
if (TEST_MODE) {
  app.use('/testityokalu', express.static(path.join(__dirname, 'testityokalu')));
}
app.use(express.json());
app.use(cors());

// Health check endpoint
app.get('/health', (req, res) => {
  res.status(200).json({
    status: 'OK',
    uptime: process.uptime(),
    timestamp: Date.now()
  });
});

// Background cleanup process
setInterval(cleanupProcess, 300000); // Cleanup every 5 minutes

// Socket.IO connection handling
io.on('connection', (socket) => {
  console.log('New client connected:', socket.id);
  let playerId = socket.id;
  
  // Create player record
  players.set(playerId, {
    socket,
    table: null,
    name: null,
    position: null,
    connected: Date.now()
  });

  // Puhe (ks. puhe.html): pöydän pelaajat ja kibitserit.
  Puhe.attachVoice(io.of('/'), socket, { peersOf: s => voicePeersOf(s.id), selfOf: voiceSelfOf });

  // Message handling
  socket.on('getActiveTables', () => {
    sendActiveTables(socket);
  });
  
  socket.on('createTable', ({ playerName, position, tableName, gameMode, practiceType, allowKibitzing }) => {
    console.log(`Creating table for ${playerName} at position ${position}`);

    // An unknown or missing game mode is plain bridge, so older clients
    // keep working unchanged.
    const MODES = ['bridge', 'minibridge', Practice.MODE];
    const mode = MODES.includes(gameMode) ? gameMode : 'bridge';

    if (!SEATS.includes(position) && position !== KIBITZER) {
      sendError(socket, 'Invalid position');
      return;
    }
    const creatorIsKibitzer = position === KIBITZER;
    // Pelinviennin harjoituksessa luoja on aina pelinviejä (beginDeal).
    if (creatorIsKibitzer && mode === Practice.MODE) {
      sendError(socket, 'The table creator cannot be a kibitzer in declarer practice');
      return;
    }

    const practice = mode === Practice.MODE ? Practice.createPracticeState(practiceType) : null;
    if (practice && practiceBank.count(practice.specId) === 0) {
      sendError(socket, 'No practice deals are available for this practice type');
      return;
    }

    const tableCode = createTableCode();

    const table = {
        code: tableCode,
        name: tableName || null,
        players: {
            north: null,
            east: null,
            south: null,
            west: null
        },
        state: 'waiting',
        gameState: null,
        biddingState: null,
        created: Date.now(),
        lastActivity: Date.now(),
        creator: socket.id,
        creatorPosition: position,
        dealNumber: 0,
        currentDealer: 'south',
        gameMode: mode,
        // Declarer practice (lib/practice/table.js): practice type, the deals
        // already played at this table, the current deal and the results.
        practice,
        miniState: null,
        miniScore: { ns: 0, ew: 0 },
        // Cumulative standard duplicate-bridge score across deals at this table
        // (separate from miniScore, which is minibridge's own simplified
        // scoring) -- see scoreContractDeal() / getVulnerability() and endGame().
        bridgeScore: { ns: 0, ew: 0 },
        autoNextDeal: false,
        pendingNextDealTimeout: null,
        // Bumped by beginDeal() every time a deal starts. Lets a deferred
        // callback (trick resolution, a redeal timer, an in-flight GIB/solver
        // call) recognize that the deal it was working on has since been
        // abandoned (via requestNextDeal()) and silently no-op instead of
        // mutating the new deal's state.
        dealEpoch: 0,
        // Luojan rasti "Allow kibitzers". Aina päällä, jos luoja on itse kibitser.
        allowKibitzing: creatorIsKibitzer || !!allowKibitzing,
        // Kibitserit tunnisteen mukaan: token -> { name, id, token, disconnected, disconnectTime }
        kibitzers: new Map(),
        // Kibitser-luojan tunniste. Luojan oikeudet tarkistetaan sillä, koska
        // kibitserillä ei ole ilmansuuntaa (isCreator).
        creatorToken: null,
        // Luojan tuoma jakosetti (ks. jaot.html): { deals, next, fileName }.
        // Kädet ovat vain palvelimella; selaimille lähtee vain yhteenveto.
        dealSet: null,
        // Loppuun pelattujen jakojen tilannekuvat tallennusta varten
        // (endGame), uusin viimeisenä. "Save deal" tallentaa viimeisimmän.
        dealRecords: []
    };

    let token;
    if (creatorIsKibitzer) {
        token = createSeatToken();
        table.kibitzers.set(token, { name: playerName, id: socket.id, token });
        table.creatorToken = token;
    } else {
        // Add player to table
        table.players[position] = {
            name: playerName,
            id: socket.id,
            type: 'human',
            token: createSeatToken()
        };
        token = table.players[position].token;
    }

    // Store table
    tables.set(tableCode, table);
    console.log(`Table ${tableCode} created. Total tables:`, tables.size);

    // Update player object
    const player = players.get(socket.id);
    if (player) {
        player.table = tableCode;
        player.name = playerName;
        player.position = creatorIsKibitzer ? null : position;
        player.kibitzer = creatorIsKibitzer;
    }

    // Socket joins room
    socket.join(tableCode);

    // Send table created confirmation
    socket.emit('tableCreated', {
        tableCode,
        table: filterTable(table),
        playerPosition: position,
        seatToken: token,
        amCreator: true
    });

    socket.emit('tableInfo', {
        table: filterTable(table),
        playerPosition: position,
        seatToken: token,
        amCreator: true
    });
    
    console.log(`Table ${tableCode} created successfully`);
  });

  socket.on('joinTable', (data) => {
    joinTable(socket, playerId, data);
  });
  
  socket.on('selectPosition', (data) => {
    selectPosition(socket, playerId, data);
  });
  
  socket.on('getTableInfo', (data) => {
    getTableInfo(socket, playerId, data);
  });
  
  socket.on('leaveTable', () => {
    removeFromTable(socket, playerId);
  });
  
  socket.on('startGame', (data) => {
    startGame(socket, playerId, data);
  });
  
  socket.on('sendChatMessage', (data) => {
    sendChatMessage(socket, playerId, data);
  });
  
  socket.on('makeBid', (data) => {
    makeBid(socket, playerId, data);
  });

  socket.on('chooseMiniContract', (data) => {
    chooseMiniContract(socket, playerId, data);
  });

  socket.on('playCard', (data) => {
    playCard(socket, playerId, data);
  });
  
  // Claim eli tikkien vaatiminen (ks. suunnitelmat/claim.html)
  socket.on('makeClaim', (data) => {
    makeClaim(socket, playerId, data);
  });

  socket.on('respondClaim', (data) => {
    respondClaim(socket, playerId, data);
  });

  socket.on('withdrawClaim', (data) => {
    withdrawClaim(socket, playerId, data);
  });

  socket.on('startNewGame', (data) => {
    startNewGame(socket, playerId, data);
  });

  socket.on('setAutoNextDeal', (data) => {
    setAutoNextDeal(socket, playerId, data);
  });

  socket.on('requestNextDeal', (data) => {
    requestNextDeal(socket, playerId, data);
  });

  socket.on('replayDeal', (data) => {
    replayDeal(socket, playerId, data);
  });

  socket.on('startDoubleDummyReview', (data) => {
    startDoubleDummyReview(socket, playerId, data);
  });

  socket.on('ddReviewGoTo', (data) => {
    ddReviewGoTo(socket, playerId, data);
  });

  socket.on('closeDoubleDummyReview', (data) => {
    closeDoubleDummyReview(socket, playerId, data);
  });

  socket.on('setAllowKibitzing', (data) => {
    setAllowKibitzing(socket, playerId, data);
  });

  socket.on('loadDealSet', (data) => {
    loadDealSet(socket, playerId, data);
  });

  socket.on('clearDealSet', (data) => {
    clearDealSet(socket, playerId, data);
  });

  socket.on('exportLastDeal', (data) => {
    exportLastDeal(socket, playerId, data);
  });

  // Disconnect handling
  socket.on('disconnect', () => {
    console.log('Client disconnected:', playerId);
    handleDisconnect(playerId);
  });
  
  socket.on('error', (error) => {
    console.error('Socket error:', error);
    handleDisconnect(playerId);
  });
});

/**
 * Handle player disconnection
 */
function handleDisconnect(playerId) {
  const player = players.get(playerId);
  if (!player) return;
  leaveTableVoice(player.socket);

  console.log(`Player ${playerId} disconnected from table ${player.table || 'none'}`);
  
  // Jos pelaaja on pöydässä
  if (player.table) {
    const table = tables.get(player.table);
    if (table && player.kibitzer) {
      // Kibitser pidetään hetken listassa, jotta sivun päivitys palauttaa sen.
      const kibitzer = kibitzerOf(table, playerId);
      if (kibitzer) {
        kibitzer.disconnected = true;
        kibitzer.disconnectTime = Date.now();
        scheduleKibitzerRemoval(table, kibitzer, playerId);
      }
    } else if (table) {
      // Pelaajaa ei poisteta heti, vaan paikka pidetään hetken varattuna, jotta
      // sivun päivitys (sama tunniste) palauttaa sen sekä pelissä että odotushuoneessa.
      // Paikan on voinut jo ottaa uusi yhteys: silloin vanhan yhteyden katkeaminen
      // ei koske paikkaa.
      const seat = player.position ? table.players[player.position] : null;
      const ownsSeat = !!seat && seat.id === playerId;
      if (ownsSeat) {
        const position = player.position;
        seat.disconnected = true;
        seat.disconnectTime = Date.now();

        sendToTablePlayers(table, {
          type: 'playerDisconnected',
          position: position,
          playerName: player.name,
          message: `${player.name} (${positionName(position)}) lost connection. Waiting for reconnect...`
        });

        console.log(`Player ${player.name} marked as disconnected, waiting for reconnect`);
        // Vaatija lähti: vaatimus perutaan, ja peli jatkuu, kun hän palaa.
        // Puolustajan vaatimus odottaa hänen paluutaan.
        const claim = table.gameState && table.gameState.claim;
        if (claim && !claim.byRobot && claim.claimant === position) cancelClaim(table, 'disconnected');
        scheduleSeatRemoval(table, position, player, playerId);
      }
    }
  }
  
  // Älä poista players Map:stä vielä jos peli on käynnissä
  // Näin pelaaja voi liittyä takaisin
  if (!player.table || !tables.get(player.table) || tables.get(player.table).state !== 'playing') {
    players.delete(playerId);
  }
}

// Poistaa katkenneen pelaajan paikalta, jos hän ei palaa ajoissa. Odotusaika
// riippuu pöydän tilasta tarkistushetkellä: jos peli alkoi odotushuoneen aikana,
// odotetaan pelin koko aika.
function scheduleSeatRemoval(table, position, player, playerId) {
  const stillDisconnected = () => {
    const seat = tables.get(table.code) === table ? table.players[position] : null;
    return !!seat && seat.disconnected && seat.id === playerId ? seat : null;
  };
  const limit = () => (table.state === 'playing' ? RECONNECT_TIMEOUT : WAITING_RECONNECT_TIMEOUT);

  const check = () => {
    const seat = stillDisconnected();
    if (!seat) return;
    const remaining = seat.disconnectTime + limit() - Date.now();
    if (remaining > 0) {
      setTimeout(check, remaining);
      return;
    }
    const playing = table.state === 'playing';
    console.log(`Player ${player.name} reconnect timeout - removing from table ${table.code}`);
    removePlayerFromTable(player, table);

    // Double dummy -katselua ohjaa vain pöydän luoja; jos hän
    // poistuu lopullisesti, katselu suljetaan kaikilta.
    if (table.ddReview && position === table.creatorPosition) {
      endDoubleDummyReview(table);
    }

    if (playing) {
      sendToTablePlayers(table, {
        type: 'playerRemovedTimeout',
        position: position,
        message: `${player.name} could not reconnect and was removed from the game.`
      });
    }
  };
  setTimeout(check, limit());
}

// Poistaa katkenneen kibitserin, jos se ei palaa ajoissa. Kibitser-luoja
// saa saman ajan kuin pelipaikat, muut kibitserit odotushuoneen ajan.
function scheduleKibitzerRemoval(table, kibitzer, playerId) {
  const isCreatorKibitzer = () => kibitzer.token === table.creatorToken;
  const limit = () => (isCreatorKibitzer() && table.state === 'playing' ? RECONNECT_TIMEOUT : WAITING_RECONNECT_TIMEOUT);

  const check = () => {
    if (tables.get(table.code) !== table) return;
    if (table.kibitzers.get(kibitzer.token) !== kibitzer) return;
    if (!kibitzer.disconnected || kibitzer.id !== playerId) return;
    const remaining = kibitzer.disconnectTime + limit() - Date.now();
    if (remaining > 0) {
      setTimeout(check, remaining);
      return;
    }
    console.log(`Kibitzer ${kibitzer.name} reconnect timeout - removing from table ${table.code}`);
    const wasCreator = isCreatorKibitzer();
    removeKibitzer(table, kibitzer);
    if (wasCreator && table.ddReview && tables.get(table.code) === table) {
      endDoubleDummyReview(table);
    }
  };
  setTimeout(check, limit());
}

// Kibitser, jonka yhteys (socket.id) on playerId, tai null.
function kibitzerOf(table, playerId) {
  if (!table.kibitzers) return null;
  for (const kibitzer of table.kibitzers.values()) {
    if (kibitzer.id === playerId) return kibitzer;
  }
  return null;
}

function kibitzerNames(table) {
  return table.kibitzers ? Array.from(table.kibitzers.values(), k => k.name) : [];
}

// Onko pöydässä vielä ihmisiä (pelipaikalla tai kibitserinä)? Pelkkien
// robottien pöytää ei jätetä pelaamaan keskenään.
function tableHasHumans(table) {
  return SEATS.some(pos => table.players[pos] && table.players[pos].type === 'human') ||
    (!!table.kibitzers && table.kibitzers.size > 0);
}

// ===== Puhe (ks. puhe.html) =====

// Saman pöydän muut yhdistetyt ihmiset: pelaajat ja kibitserit (robotit eivät).
function voicePeersOf(socketId) {
  const player = players.get(socketId);
  const table = player && player.table ? tables.get(player.table) : null;
  if (!table) return [];
  const result = [];
  for (const pos of SEATS) {
    const seat = table.players[pos];
    if (!seat || seat.type !== 'human' || !seat.id || seat.id === socketId || seat.disconnected) continue;
    const other = players.get(seat.id);
    if (other && other.table === table.code && other.position === pos) {
      result.push({ socketId: seat.id, name: seat.name });
    }
  }
  for (const kibitzer of table.kibitzers ? table.kibitzers.values() : []) {
    if (kibitzer.disconnected || !kibitzer.id || kibitzer.id === socketId) continue;
    const other = players.get(kibitzer.id);
    if (other && other.kibitzer && other.table === table.code) {
      result.push({ socketId: kibitzer.id, name: kibitzer.name });
    }
  }
  return result;
}

// Oma nimi, jos yhteys istuu pöydässä tai on sen kibitser; muuten null.
function voiceSelfOf(socket) {
  const player = players.get(socket.id);
  const table = player && player.table ? tables.get(player.table) : null;
  if (!table) return null;
  if (player.kibitzer) {
    const kibitzer = kibitzerOf(table, socket.id);
    return kibitzer ? { name: kibitzer.name } : null;
  }
  const seat = player.position ? table.players[player.position] : null;
  return seat && seat.id === socket.id ? { name: seat.name } : null;
}

// Kutsutaan ennen kuin yhteys irrotetaan pöydästä (player.table muuttuu).
function leaveTableVoice(socket) {
  if (socket) Puhe.leaveVoice(io.of('/'), socket, voicePeersOf(socket.id));
}

function deleteTable(table) {
  if (table.pendingNextDealTimeout) {
    clearTimeout(table.pendingNextDealTimeout);
    table.pendingNextDealTimeout = null;
  }
  tables.delete(table.code);
}

/**
 * Onko yhteys pöydän luoja? Istuva luoja tunnistetaan ilmansuunnasta kuten
 * ennenkin, kibitser-luoja tunnisteesta. Muut kibitserit eivät ole koskaan
 * luojia, vaikka pöydällä ei olisi luojan paikkaa.
 */
function isCreator(table, playerId) {
  const player = players.get(playerId);
  if (!player || player.table !== table.code) return false;
  if (player.kibitzer) {
    const kibitzer = kibitzerOf(table, playerId);
    return table.creatorPosition === KIBITZER && !!kibitzer && kibitzer.token === table.creatorToken;
  }
  if (!table.creatorPosition) return true;
  return player.position === table.creatorPosition;
}

// Lisää yhteyden pöydän kibitseriksi (uutena tai palaavana).
function attachKibitzer(table, socket, playerId, kibitzer) {
  // Vanha yhteys irrotetaan, kuten takeOverSeat tekee pelipaikoille.
  if (kibitzer.id && kibitzer.id !== playerId) {
    const old = players.get(kibitzer.id);
    if (old && old.table === table.code && old.kibitzer) {
      leaveTableVoice(old.socket);
      old.table = null;
      old.kibitzer = false;
      if (old.socket) old.socket.leave(table.code);
    }
  }
  kibitzer.id = playerId;
  kibitzer.disconnected = false;
  delete kibitzer.disconnectTime;
  table.kibitzers.set(kibitzer.token, kibitzer);

  let player = players.get(playerId);
  if (!player) {
    player = { socket, connected: Date.now() };
    players.set(playerId, player);
  }
  player.table = table.code;
  player.position = null;
  player.kibitzer = true;
  player.name = kibitzer.name;
  socket.join(table.code);
}

/**
 * Lähettää kibitserille pöydän tilan: odotushuoneessa tableInfo, pelin
 * aikana pelinäkymä (gameReconnect), kaikki neljä kättä ja mahdollinen
 * double dummy -katselu.
 */
function sendKibitzerState(table, socket, kibitzer) {
  const amCreator = kibitzer.token === table.creatorToken;
  if (table.state !== 'playing' || !table.gameState) {
    socket.emit('tableInfo', {
      table: filterTable(table),
      playerPosition: KIBITZER,
      seatToken: kibitzer.token,
      amCreator
    });
    return;
  }

  socket.emit('gameReconnect', {
    ...gameReconnectPayload(table, KIBITZER, kibitzer.token),
    amCreator
  });
  socket.emit('kibitzerHands', { hands: table.gameState.hands });
  if (table.ddReview) {
    socket.emit('ddReviewStarted', ddReviewPayload(table, { rejoined: true }));
  }
}

// Kaikkien neljän käden lähetys kibitsereille. Vain kibitsereiden omiin
// yhteyksiin, ei koskaan sendToTablePlayers-funktiolla.
function sendHandsToKibitzers(table) {
  if (!table.gameState || !table.kibitzers) return;
  for (const kibitzer of table.kibitzers.values()) {
    if (kibitzer.disconnected || !kibitzer.id) continue;
    const player = players.get(kibitzer.id);
    if (player && player.socket && player.kibitzer && player.table === table.code) {
      player.socket.emit('kibitzerHands', { hands: table.gameState.hands });
    }
  }
}

/**
 * Poistaa kibitserin pöydästä. disabled = luoja otti kibitsoinnin pois,
 * jolloin kibitserille kerrotaan syy eikä muille ilmoiteta jokaisesta erikseen.
 */
function removeKibitzer(table, kibitzer, { disabled = false } = {}) {
  table.kibitzers.delete(kibitzer.token);

  const player = kibitzer.id ? players.get(kibitzer.id) : null;
  if (player && player.table === table.code && player.kibitzer) {
    if (disabled && player.socket) {
      player.socket.emit('kibitzingDisabled', {
        message: 'The table creator turned off kibitzing. You were removed from the table.'
      });
    }
    leaveTableVoice(player.socket);
    if (player.socket) player.socket.leave(table.code);
    player.table = null;
    player.position = null;
    player.kibitzer = false;
  }

  if (!tableHasHumans(table)) {
    deleteTable(table);
    console.log(`Table ${table.code} removed (no humans left)`);
    return;
  }

  if (!disabled) {
    sendToTablePlayers(table, {
      type: 'kibitzerLeft',
      name: kibitzer.name,
      kibitzers: kibitzerNames(table)
    });
  }
}

/**
 * Luoja kytkee kibitsoinnin päälle tai pois. Pois kytkettäessä kaikki
 * kibitserit poistetaan heti, myös kesken jaon. Kibitser-luojalla
 * kibitsointi on aina päällä.
 */
function setAllowKibitzing(socket, playerId, data) {
  const { tableCode, enabled } = data || {};
  const table = tables.get(tableCode);
  if (!table) {
    sendError(socket, 'Table not found');
    return;
  }
  if (!isCreator(table, playerId)) {
    sendError(socket, 'Only the table creator can change kibitzing');
    return;
  }
  if (table.creatorPosition === KIBITZER && !enabled) {
    sendError(socket, 'Kibitzing is always allowed when the table creator is a kibitzer');
    return;
  }

  table.allowKibitzing = !!enabled;
  table.lastActivity = Date.now();

  if (!table.allowKibitzing) {
    for (const kibitzer of Array.from(table.kibitzers.values())) {
      removeKibitzer(table, kibitzer, { disabled: true });
    }
  }

  sendToTablePlayers(table, {
    type: 'allowKibitzingChanged',
    enabled: table.allowKibitzing,
    kibitzers: kibitzerNames(table)
  });
}

// Salainen paikkatunniste. Pöytään palaava selain tunnistetaan sillä eikä pelkällä
// nimellä, joten kukaan ei voi viedä toisen paikkaa tietämällä hänen nimensä.
function createSeatToken() {
  return crypto.randomUUID();
}

// Paikan saa takaisin sama yhteys, saman tunnisteen esittävä selain tai, jos
// paikan pelaajan yhteys on katkennut, sama nimi (esim. laitteen vaihto).
function canReclaimSeat(seat, playerId, playerName, seatToken) {
  if (!seat || seat.type !== 'human') return false;
  if (seat.id === playerId) return true;
  if (seatToken && seat.token && seatToken === seat.token) return true;
  return !!seat.disconnected && !!playerName && seat.name === playerName;
}

function findReclaimableSeat(table, playerId, playerName, seatToken) {
  const positions = Object.keys(table.players);
  const seatOf = pos => table.players[pos];
  return positions.find(pos => seatOf(pos) && seatOf(pos).id === playerId)
    || (seatToken && positions.find(pos => seatOf(pos) && seatOf(pos).type === 'human' && seatOf(pos).token === seatToken))
    || positions.find(pos => canReclaimSeat(seatOf(pos), playerId, playerName, null))
    || null;
}

// Siirtää paikan uudelle yhteydelle. Vanha yhteys irrotetaan pöydästä, jottei
// sen myöhempi katkeaminen merkitse paikkaa katkenneeksi eikä se voi enää pelata.
// Palauttaa true, jos paikan pelaaja oli merkitty katkenneeksi.
function takeOverSeat(table, position, socket, playerId) {
  const seat = table.players[position];
  if (seat.id !== playerId) {
    const old = players.get(seat.id);
    if (old && old.table === table.code && old.position === position) {
      leaveTableVoice(old.socket);
      old.table = null;
      old.position = null;
      if (old.socket) old.socket.leave(table.code);
    }
  }
  const wasDisconnected = !!seat.disconnected;
  seat.id = playerId;
  seat.disconnected = false;
  delete seat.disconnectTime;
  let player = players.get(playerId);
  if (!player) {
    player = { socket, connected: Date.now() };
    players.set(playerId, player);
  }
  player.table = table.code;
  player.position = position;
  player.name = seat.name;
  return wasDisconnected;
}

function joinTable(socket, playerId, data) {
  const { playerName, tableCode } = data;
  
  if (!playerName || !tableCode) {
    sendError(socket, 'Name or table code missing');
    return;
  }
  
  const table = tables.get(tableCode);
  if (!table) {
    sendError(socket, 'Table not found');
    return;
  }
  
  if (table.state !== 'waiting') {
    sendError(socket, 'Game is already in progress');
    return;
  }
  
  const player = players.get(playerId);
  
  // Check if player is already in a table
  if (player.table) {
    sendError(socket, 'You are already in a table');
    return;
  }
  
  // Get available positions
  const availablePositions = Object.entries(table.players)
    .filter(([pos, player]) => player === null)
    .map(([pos]) => pos);
    
  if (availablePositions.length === 0) {
    sendError(socket, 'Table is full');
    return;
  }
  
  // Update player info
  player.name = playerName;
  
  // Send available positions
  socket.emit('selectPosition', {
    tableCode,
    positions: availablePositions,
    currentPlayers: filterTablePlayers(table.players)
  });
}

/**
 * Select a position in table
 */
function selectPosition(socket, playerId, data) {
    const { tableCode, position, playerName, seatToken } = data;

    console.log(`selectPosition: ${playerName} wants ${position} in table ${tableCode}`);

    if (!tableCode || !position || !playerName) {
        sendError(socket, 'Incomplete information');
        return;
    }

    const table = tables.get(tableCode);
    if (!table) {
        sendError(socket, 'Table not found');
        return;
    }

    if (position === KIBITZER) {
        selectKibitzer(socket, playerId, table, playerName);
        return;
    }

    if (!SEATS.includes(position)) {
        sendError(socket, 'Invalid position');
        return;
    }

    // Kibitser ei siirry suoraan pelipaikalle, vaan poistuu ensin pöydästä.
    const asKibitzer = players.get(playerId);
    if (asKibitzer && asKibitzer.kibitzer && asKibitzer.table === tableCode) {
        sendError(socket, 'Leave the table first to take a seat');
        return;
    }

    // Check if same player is trying to rejoin
    const existingPlayer = table.players[position];
    if (existingPlayer) {
        if (canReclaimSeat(existingPlayer, playerId, playerName, seatToken)) {
            console.log(`Player ${playerName} already in position ${position}, updating connection`);
            takeOverSeat(table, position, socket, playerId);

            socket.join(tableCode);

            socket.emit('tableInfo', {
                table: filterTable(table),
                playerPosition: position,
                seatToken: existingPlayer.token
            });

            return;
        } else {
            sendError(socket, 'Position is already taken');
            return;
        }
    }
    
    const player = players.get(playerId);
    
    // Add player to table
    table.players[position] = {
        name: playerName,
        id: playerId,
        type: 'human',
        token: createSeatToken()
    };

    // Update player info
    if (player) {
        player.table = tableCode;
        player.position = position;
        player.name = playerName;
    }

    // Join socket to room
    socket.join(tableCode);

    // Send table info to new player
    socket.emit('tableInfo', {
        table: filterTable(table),
        playerPosition: position,
        seatToken: table.players[position].token
    });

    // Notify all players about new player
    sendToTablePlayers(table, {
        type: 'playerJoined',
        position,
        playerName,
        table: filterTable(table)
    });

    console.log(`Player ${playerName} joined table ${tableCode} at position ${position}`);
}

/**
 * Liittyminen kibitseriksi. Toisin kuin pelipaikalle, kibitseriksi voi
 * liittyä myös kesken pelin.
 */
function selectKibitzer(socket, playerId, table, playerName) {
    const player = players.get(playerId);

    const existing = kibitzerOf(table, playerId);
    if (existing) {
        sendKibitzerState(table, socket, existing);
        return;
    }
    if (player && player.table === table.code && player.position) {
        sendError(socket, 'You are already seated at this table');
        return;
    }
    if (!table.allowKibitzing) {
        sendError(socket, 'Kibitzing is not allowed at this table');
        return;
    }
    if (table.kibitzers.size >= MAX_KIBITZERS) {
        sendError(socket, 'Too many kibitzers at this table');
        return;
    }

    const kibitzer = { name: playerName, token: createSeatToken() };
    attachKibitzer(table, socket, playerId, kibitzer);
    table.lastActivity = Date.now();
    sendKibitzerState(table, socket, kibitzer);

    sendToTablePlayers(table, {
        type: 'kibitzerJoined',
        name: playerName,
        kibitzers: kibitzerNames(table)
    });

    console.log(`${playerName} joined table ${table.code} as a kibitzer`);
}

function getTableInfo(socket, playerId, data) {
    const { tableCode, playerName, seatToken } = data;
    
    console.log(`getTableInfo: tableCode=${tableCode}, playerId=${playerId}, playerName=${playerName}`);
    
    if (!tableCode) {
        console.log(`Table code missing`);
        sendError(socket, 'Table code missing');
        return;
    }
    
    const table = tables.get(tableCode);
    if (!table) {
        console.log(`Table ${tableCode} not found. Available tables:`, Array.from(tables.keys()));
        sendError(socket, 'Table not found');
        return;
    }
    
    console.log(`Table ${tableCode} found, state: ${table.state}`);
    
    // Päivitä pelaajan nimi jos annettu
    const currentPlayer = players.get(playerId);
    if (currentPlayer && playerName) {
        currentPlayer.name = playerName;
        console.log(`Updated player ${playerId} name to ${playerName}`);
    }
    
    // Palaava kibitser: sama yhteys tai tunniste. Pelkällä nimellä vain
    // katkenneen kibitserin paikalle ja vasta, jos nimellä ei löydy pelipaikkaa.
    const kibitzerById = kibitzerOf(table, playerId) ||
        (seatToken && table.kibitzers.get(seatToken)) || null;
    if (kibitzerById) {
        attachKibitzer(table, socket, playerId, kibitzerById);
        sendKibitzerState(table, socket, kibitzerById);
        return;
    }

    // Paikka, johon tämä yhteys palaa: sama yhteys, salainen tunniste tai sama
    // nimi paikalle, jonka pelaajan yhteys on katkennut. Yhteydessä olevan
    // pelaajan paikkaa ei voi ottaa pelkällä nimellä.
    const existingPosition = findReclaimableSeat(table, playerId, playerName, seatToken);
    if (!existingPosition && playerName) {
        const kibitzerByName = Array.from(table.kibitzers.values())
            .find(k => k.disconnected && k.name === playerName);
        if (kibitzerByName) {
            attachKibitzer(table, socket, playerId, kibitzerByName);
            sendKibitzerState(table, socket, kibitzerByName);
            return;
        }
    }
    if (existingPosition && table.players[existingPosition].id !== playerId) {
        const seatName = table.players[existingPosition].name;
        console.log(`Player ${seatName} returns to position ${existingPosition}`);
        if (takeOverSeat(table, existingPosition, socket, playerId)) {
            // Ilmoita muille pelaajille uudelleenliittymisestä
            sendToTablePlayers(table, {
                type: 'playerReconnected',
                position: existingPosition,
                playerName: seatName,
                message: `${seatName} (${positionName(existingPosition)}) reconnected!`
            });
        }
    }
    const ownSeatToken = existingPosition ? table.players[existingPosition].token : undefined;

    // Liitä socket huoneeseen
    socket.join(tableCode);
    
    // Jos peli on käynnissä ja pelaaja on pöydässä, lähetä pelin tila
    if (table.state === 'playing' && existingPosition) {
        console.log(`Reconnecting ${playerId} to game ${tableCode} as ${existingPosition}`);
        
        socket.emit('gameReconnect', {
            ...gameReconnectPayload(table, existingPosition, ownSeatToken),
            amCreator: isCreator(table, playerId)
        });

        // Lähetä pelaajan kortit
        if (table.gameState && table.gameState.hands && table.gameState.hands[existingPosition]) {
            socket.emit('yourCards', {
                position: existingPosition,
                cards: table.gameState.hands[existingPosition]
            });
        }

        // Jos dummy on näkyvissä, lähetä sekin. Minibridgessä se näkyy jo
        // contract-vaiheessa, muuten vasta avauslähdön jälkeen (kuten playCardissa).
        const gs = table.gameState;
        const dummyVisible = gs && gs.dummy && gs.hands[gs.dummy] &&
            (table.gameMode === 'minibridge'
                ? (gs.gamePhase === 'play' || gs.gamePhase === 'contract')
                : (gs.gamePhase === 'play' && gs.playedCards.length > 0));
        if (dummyVisible) {
            socket.emit('dummyRevealed', {
                dummyPosition: table.gameState.dummy,
                dummyCards: table.gameState.hands[table.gameState.dummy]
            });
        }

        // Robotin pelinviejän puolesta pelaava lepääjä tarvitsee taas sen käden.
        if (existingPosition === getEffectiveController(table) &&
            (gs.gamePhase === 'play' || gs.gamePhase === 'contract')) {
            revealRobotDeclarerHandIfNeeded(table);
        }

        // Ihmislepääjä näkee ihmispelinviejän käden avauslähdön jälkeen.
        if (existingPosition === gs.dummy) {
            revealDeclarerHandToDummyIfNeeded(table);
        }

        // Avoin vaatimus: palaava puolustaja tarvitsee taas pelinviejän käden.
        // Vaatimus itse on pelitilassa (gameState.claim).
        if (gs.claim && existingPosition in gs.claim.responses) {
            revealClaimHand(table, existingPosition);
        }

        // Jos double dummy -katselu on auki, palaava pelaaja jatkaa samasta tikistä
        if (table.ddReview) {
            socket.emit('ddReviewStarted', ddReviewPayload(table, { rejoined: true }));
        }

        console.log(`Sent game reconnect for ${tableCode} to ${playerId}`);
        return;
    }
    
    socket.emit('tableInfo', {
        table: filterTable(table),
        playerPosition: existingPosition,
        seatToken: ownSeatToken,
        amCreator: existingPosition ? isCreator(table, playerId) : false
    });

    console.log(`Sent tableInfo for ${tableCode} to ${playerId}`);
}

// Pelinäkymän tila palaavalle pelaajalle tai kibitserille. Ei sisällä käsiä.
function gameReconnectPayload(table, position, seatToken) {
    return {
        table: filterTable(table),
        playerPosition: position,
        seatToken,
        gameState: filterGameState(table.gameState, position),
        biddingState: table.biddingState,
        dealNumber: table.dealNumber || 1,
        dealer: table.currentDealer || 'south',
        gameMode: table.gameMode || 'bridge',
        miniState: table.miniState || null,
        miniScore: table.miniScore || { ns: 0, ew: 0 },
        bridgeScore: table.bridgeScore || { ns: 0, ew: 0 },
        autoNextDeal: !!table.autoNextDeal,
        // Contract and statistics only -- never the deal itself.
        practice: Practice.practicePublic(table.practice)
    };
}


/**
 * Remove player from table
 */
function removeFromTable(socket, playerId) {
  const player = players.get(playerId);
  if (!player || !player.table) {
    sendError(socket, 'You are not in any table');
    return;
  }
  leaveTableVoice(socket);

  const table = tables.get(player.table);
  if (!table) {
    player.table = null;
    player.position = null;
    player.kibitzer = false;
    return;
  }

  if (player.kibitzer) {
    const kibitzer = kibitzerOf(table, playerId);
    if (kibitzer) {
      const wasCreator = kibitzer.token === table.creatorToken;
      removeKibitzer(table, kibitzer);
      if (wasCreator && table.ddReview && tables.get(table.code) === table) {
        endDoubleDummyReview(table);
      }
    } else {
      player.table = null;
      player.kibitzer = false;
    }
    return;
  }

  removePlayerFromTable(player, table);
}

/**
 * Remove player from table (helper function)
 */
function removePlayerFromTable(player, table) {
  const position = player.position;
  leaveTableVoice(player.socket);

  // Vaatija tai puolustaja lähti pöydästä: vastausta ei enää tule.
  const claim = table.gameState && table.gameState.claim;
  if (claim && (claim.claimant === position || position in claim.responses)) cancelClaim(table, 'left');

  // Remove player from table
  table.players[position] = null;
  
  // Notify other players
  sendToTablePlayers(table, {
    type: 'playerLeft',
    position,
    table: filterTable(table)
  });
  
  // Clean player info
  player.table = null;
  player.position = null;
  
  // Pöytä poistetaan, kun siinä ei ole enää ihmisiä pelipaikoilla eikä
  // kibitsereinä. Pelkät robotit eivät jää pelaamaan keskenään.
  if (!tableHasHumans(table)) {
    deleteTable(table);
    console.log(`Table ${table.code} removed (empty)`);
  }
}

/**
 * Start game - requires all 4 human players
 */
function startGame(socket, playerId, data) {
  const { tableCode } = data;
  
  if (!tableCode) {
    sendError(socket, 'Table code missing');
    return;
  }
  
  const table = tables.get(tableCode);
  if (!table) {
    sendError(socket, 'Table not found');
    return;
  }
  
  const player = players.get(playerId);

  if (!player || player.table !== tableCode) {
    sendError(socket, 'You do not have permission to start the game');
    return;
  }

  if (!isCreator(table, playerId)) {
    sendError(socket, 'Only the player who created the table can start the game');
    return;
  }

  // Fill any empty seats with a robot, then start
  const positions = ['north', 'east', 'south', 'west'];
  const autoFilledWithRobot = [];
  for (const position of positions) {
    if (!table.players[position]) {
      table.players[position] = { name: 'Robot', id: null, type: 'robot' };
      autoFilledWithRobot.push(position);
    }
  }
  for (const position of positions) {
    if (!['human', 'robot'].includes(table.players[position].type)) {
      sendError(socket, 'All 4 positions must be filled before starting');
      return;
    }
  }

  table.state = 'playing';
  table.lastActivity = Date.now();

  try {
    table.dealNumber = 1;
    table.currentDealer = 'south';

    beginDeal(table, 'gameStarted', { autoFilledWithRobot });

    console.log(`Game started in table ${tableCode}`);

  } catch (error) {
    console.error('Error starting game:', error);
    sendError(socket, 'Error starting game');
    table.state = 'waiting';
  }
}

/**
 * Deal cards, resolve minibridge roles (if applicable) and notify players.
 * Shared by startGame() and startNextDeal() so both game modes stay in sync.
 */
function beginDeal(table, eventType, extraPayload = {}, fixedHands = null, { replay = false, dealMeta = null } = {}) {
  // A new deal (next, replayed or abandoned-and-restarted) always ends any
  // double dummy review of the previous one.
  if (table.ddReview) {
    table.ddReview = null;
    sendToTablePlayers(table, { type: 'ddReviewClosed', reason: 'newDeal' });
  }
  table.ddLineCache = null;

  // Replay comes as its own flag: fixed hands alone do not make a replay,
  // since a practice deal from the bank and a deal from a deal set also
  // come as fixed hands, and their first playing counts in the results.
  const isReplay = !!replay;
  const isPractice = table.gameMode === Practice.MODE;
  if (isPractice) {
    const declarer = table.creatorPosition || 'south';
    if (!fixedHands) fixedHands = Practice.pickPracticeDeal(table.practice, practiceBank, declarer);
    // Declarer deals, so the deal information stays consistent.
    table.currentDealer = table.practice.current.declarer;
  } else if (!fixedHands && table.dealSet) {
    // The next deal of the creator's deal set: its hands, dealer,
    // vulnerability and board number. Only the hands and these three are
    // ever taken from the file -- the deal always starts from a fresh
    // auction (createBiddingState below), whatever the file recorded.
    const set = table.dealSet;
    if (set.next < set.deals.length) {
      const deal = set.deals[set.next++];
      fixedHands = deal.hands;
      table.currentDealer = deal.dealer;
      dealMeta = {
        board: deal.board,
        vulnerable: deal.vulnerable,
        dealSet: { index: set.next, total: set.deals.length }
      };
    } else {
      table.dealSet = null;
      sendToTablePlayers(table, { type: 'dealSetFinished' });
    }
  }

  table.dealEpoch = (table.dealEpoch || 0) + 1;
  table.gameState = createGameState(table, fixedHands, dealMeta);
  if (isReplay) table.gameState.isReplay = true;
  table.biddingState = createBiddingState(table);

  if (table.gameMode === 'minibridge') {
    const roles = determineMiniRoles(table);

    if (roles.redeal) {
      table.miniState = { phase: 'redeal', points: roles.points };

      sendToTablePlayers(table, {
        type: 'miniRedeal',
        points: roles.points,
        message: '20-20. Redealing.'
      });
      sendTestDealRecord(table, 'miniRedeal');

      const epochAtSchedule = table.dealEpoch;
      setTimeout(() => {
        if (table && tables.has(table.code) && table.dealEpoch === epochAtSchedule) {
          try {
            table.currentDealer = getNextDealer(table.currentDealer || 'south');
            beginDeal(table, eventType);
          } catch (error) {
            console.error(`Error redealing minibridge table ${table.code}:`, error);
            sendToTablePlayers(table, {
              type: 'dealError',
              message: 'Error starting new deal. You can start a new game manually.',
              error: error.message
            });
            table.state = 'waiting';
            table.gameState = null;
            table.biddingState = null;
          }
        }
      }, DELAYS.miniRedeal);
      return;
    }

    table.miniState = {
      phase: 'contract',
      points: roles.points,
      declarer: roles.declarer,
      dummy: roles.dummy
    };
    table.gameState.gamePhase = 'contract';
    table.gameState.declarer = roles.declarer;
    table.gameState.dummy = roles.dummy;
  }

  const payload = {
    type: eventType,
    dealNumber: table.dealNumber,
    dealer: table.currentDealer,
    board: table.gameState.board,
    dealSet: table.gameState.dealSet || null,
    gameState: filterGameState(table.gameState, null),
    biddingState: table.biddingState
  };

  if (eventType === 'gameStarted') {
    payload.players = filterTablePlayers(table.players);
    payload.creatorPosition = table.creatorPosition || null;
  }

  payload.autoNextDeal = !!table.autoNextDeal;

  if (table.gameMode === 'minibridge') {
    payload.gameMode = table.gameMode;
    payload.miniState = table.miniState;
  }

  if (isPractice) {
    payload.gameMode = table.gameMode;
    payload.practice = Practice.practicePublic(table.practice);
  }

  Object.assign(payload, extraPayload);

  sendToTablePlayers(table, payload);
  sendAudioToTable(table, 'deal');

  // Send each player their own cards privately. A seat can be empty if its
  // player left during the pause before an automatic new deal.
  for (const [position, playerData] of Object.entries(table.players)) {
    if (playerData && playerData.type === 'human' && playerData.id) {
      const player = players.get(playerData.id);
      if (player && player.socket) {
        player.socket.emit('yourCards', {
          position,
          cards: table.gameState.hands[position]
        });
      }
    }
  }
  sendHandsToKibitzers(table);

  // Minibridge: reveal dummy right after points, before the contract is chosen
  if (table.gameMode === 'minibridge' && table.miniState && table.miniState.phase === 'contract') {
    const dummyPosition = table.miniState.dummy;
    sendToTablePlayers(table, {
      type: 'dummyRevealed',
      dummyPosition: dummyPosition,
      dummyCards: table.gameState.hands[dummyPosition]
    });
    revealRobotDeclarerHandIfNeeded(table);
  }

  // Practice: no bidding, the contract is set and play starts at once.
  // moveToPlayPhase() triggers the robot on lead itself.
  if (isPractice) {
    applyPracticeContract(table);
    return;
  }

  maybeTriggerRobot(table);
}

/**
 * Sets the current practice deal's contract, like applyMiniContract() does
 * for minibridge, and moves to the play phase. Used for the first playing
 * and for a replay of the deal alike.
 */
function applyPracticeContract(table) {
  Object.assign(table.biddingState, Practice.practiceContract(table.practice.current), {
    biddingComplete: true
  });
  table.lastActivity = Date.now();
  moveToPlayPhase(table);
}

/**
 * Seating order starting from the dealer, going clockwise
 */
function orderFromDealer(dealer) {
  const seats = ['north', 'east', 'south', 'west'];
  const i = seats.indexOf(dealer);
  return [...seats.slice(i), ...seats.slice(0, i)];
}

/**
 * Determine points, playing side, declarer and dummy for a minibridge deal
 */
function determineMiniRoles(table) {
  const h = table.gameState.hands;
  const points = {
    north: countHcp(h.north), east: countHcp(h.east),
    south: countHcp(h.south), west: countHcp(h.west)
  };
  const ns = points.north + points.south;
  const ew = points.east + points.west;
  if (ns === ew) return { points, redeal: true };

  let [a, b] = ns > ew ? ['north', 'south'] : ['east', 'west'];
  if (points[b] > points[a]) [a, b] = [b, a];
  else if (points[a] === points[b]) {
    const order = orderFromDealer(table.currentDealer);
    if (order.indexOf(b) < order.indexOf(a)) [a, b] = [b, a];
  }
  return { points, declarer: a, dummy: b, redeal: false };
}

/**
 * Declarer chooses the minibridge contract (partscore or game)
 */
function chooseMiniContract(socket, playerId, data) {
  const { tableCode, type, strain } = data || {};
  const table = tables.get(tableCode);
  if (!table || table.gameMode !== 'minibridge') {
    sendError(socket, 'Not a minibridge table');
    return;
  }

  const ms = table.miniState;
  if (!ms || ms.phase !== 'contract') {
    sendError(socket, 'Contract cannot be chosen now');
    return;
  }

  const effectiveDeclarer = getEffectiveController(table) || ms.declarer;
  if (!table.players[effectiveDeclarer] || table.players[effectiveDeclarer].id !== playerId) {
    sendError(socket, 'Only the declarer chooses the contract');
    return;
  }

  if (!['S', 'H', 'D', 'C', 'N'].includes(strain) || !['partscore', 'game'].includes(type)) {
    sendError(socket, 'Invalid contract');
    return;
  }

  applyMiniContract(table, type, strain);
}

/**
 * Apply a chosen minibridge contract (partscore or game) and move to the
 * play phase. Shared by the declarer's own choice and the robot's choice.
 */
function applyMiniContract(table, type, strain) {
  const ms = table.miniState;
  const level = type === 'game' ? MINI_GAME_LEVEL[strain] : 1;
  Object.assign(table.biddingState, {
    contract: `${level}${strain}`,
    declarer: ms.declarer,
    dummy: ms.dummy,
    trumpSuit: MINI_TRUMP[strain],
    biddingComplete: true
  });

  ms.phase = 'play';
  table.lastActivity = Date.now();
  moveToPlayPhase(table);
}

/**
 * Send chat message
 */
function sendChatMessage(socket, playerId, data) {
  const { tableCode, message } = data;
  
  if (!tableCode || !message) {
    return;
  }
  
  const table = tables.get(tableCode);
  if (!table) {
    return;
  }
  
  const player = players.get(playerId);
  if (!player || player.table !== tableCode || !(player.position || player.kibitzer)) {
    return;
  }

  sendToTablePlayers(table, {
    type: 'chatMessage',
    sender: player.name,
    position: player.kibitzer ? KIBITZER : player.position,
    message,
    timestamp: Date.now()
  });
}

/**
 * Make a bid
 */
function makeBid(socket, playerId, data) {
  const { tableCode, position, bid } = data;
  
  if (!tableCode || !position || !bid) {
    sendError(socket, 'Incomplete bid information');
    return;
  }
  
  const table = tables.get(tableCode);
  if (!table) {
    sendError(socket, 'Table not found');
    return;
  }

  if (table.gameMode === 'minibridge') {
    sendError(socket, 'Bidding is not used in minibridge');
    return;
  }

  if (table.gameMode === Practice.MODE) {
    sendError(socket, 'Bidding is not used in declarer practice');
    return;
  }

  if (table.state !== 'playing') {
    sendError(socket, 'Game is not in progress');
    return;
  }

  if (!table.biddingState || table.biddingState.biddingComplete) {
    sendError(socket, 'Bidding phase is already complete');
    return;
  }
  
  // Check if it's player's turn
  if (table.biddingState.currentBidder !== position) {
    sendError(socket, 'It is not your turn to bid');
    return;
  }
  
  // Check if this player controls this position
  const player = players.get(playerId);
  if (!player || player.position !== position) {
    sendError(socket, 'You cannot bid from this position');
    return;
  }
  
  // Check if bid is valid
  if (!isBidValid(bid, table.biddingState.highestBid, table.biddingState.bidHistory, position)) {
    sendError(socket, 'Invalid bid');
    return;
  }
  
  // Process bid
  processBid(table, position, bid);
}

/**
 * Process a bid
 */
function processBid(table, position, bid) {
  table.lastActivity = Date.now();
  
  // Add bid to history
  const bidInfo = {
    player: position,
    bid: bid,
    round: table.biddingState.currentRound
  };
  
  table.biddingState.bidHistory.push(bidInfo);
  
  // Update consecutive passes
  if (bid === 'P') {
    table.biddingState.consecutivePasses++;
  } else {
    table.biddingState.consecutivePasses = 0;
    
    // Update highest bid if not pass, double or redouble
    if (!['P', 'X', 'XX'].includes(bid)) {
      table.biddingState.highestBid = bid;
    }
  }
  
  // Check if bidding phase is complete
  if (isBiddingPhaseComplete(table.biddingState)) {
    finalizeBiddingPhase(table);
  } else {
    // Move to next bidder
    moveToNextBidder(table.biddingState);
    
    // Notify all players of bid and new turn
    sendToTablePlayers(table, {
      type: 'bidMade',
      position,
      bid,
      nextBidder: table.biddingState.currentBidder,
      biddingState: table.biddingState
    });

    maybeTriggerRobot(table);
  }
}

/**
 * Check if bidding phase is complete
 */
function isBiddingPhaseComplete(biddingState) {
  const bids = biddingState.bidHistory;
  
  // If four passes at beginning
  if (bids.length >= 4 && 
      bids[0].bid === 'P' && 
      bids[1].bid === 'P' && 
      bids[2].bid === 'P' && 
      bids[3].bid === 'P') {
    return true;
  }
  
  // If three passes after someone has bid
  if (biddingState.consecutivePasses === 3 && bids.length >= 4) {
    const hasNonPass = bids.some(b => b.bid !== 'P');
    return hasNonPass;
  }
  
  return false;
}

/**
 * Move to next bidder
 */
function moveToNextBidder(biddingState) {
  const positions = ['north', 'east', 'south', 'west'];
  const currentIndex = positions.indexOf(biddingState.currentBidder);
  biddingState.currentBidder = positions[(currentIndex + 1) % 4];
}

/**
 * Finalize bidding phase
 */
function finalizeBiddingPhase(table) {
  table.biddingState.biddingComplete = true;
  
  // If all passed, deal new hand
  if (table.biddingState.bidHistory.length === 4 && 
      table.biddingState.bidHistory.every(bid => bid.bid === 'P')) {
    
    // The fourth pass gets no bidMade of its own, so it travels here: the
    // client shows it in the history and closes the bidding controls.
    const lastBid = table.biddingState.bidHistory[3];
    sendToTablePlayers(table, {
      type: 'allPassed',
      message: "All players passed. Starting new deal.",
      position: lastBid.player,
      bid: lastBid.bid,
      biddingState: table.biddingState
    });
    sendTestDealRecord(table, 'allPassed');

    // Start new deal automatically
    const epochAtSchedule = table.dealEpoch;
    setTimeout(() => {
      if (table.dealEpoch !== epochAtSchedule) return; // this deal was abandoned in the meantime
      startNextDeal(table);
    }, DELAYS.allPassedRedeal);
    return;
  }
  
  // Determine final contract. isBidValid() rejects a double or redouble
  // without a contract bid, so an auction that ends here always has one.
  if (!determineContract(table)) {
    console.error(`Table ${table.code}: bidding ended without a contract bid`, table.biddingState.bidHistory);
    sendToTablePlayers(table, {
      type: 'dealError',
      message: 'The auction ended without a contract. Starting a new deal.'
    });
    startNextDeal(table);
    return;
  }

  // Determine declarer and dummy
  determineDeclarerAndDummy(table);
  
  // Set trump suit
  if (table.biddingState.contract.charAt(1) === 'N') {
    table.biddingState.trumpSuit = null; // No trump
  } else {
    switch(table.biddingState.contract.charAt(1)) {
      case 'C': table.biddingState.trumpSuit = 'clubs'; break;
      case 'D': table.biddingState.trumpSuit = 'diamonds'; break;
      case 'H': table.biddingState.trumpSuit = 'hearts'; break;
      case 'S': table.biddingState.trumpSuit = 'spades'; break;
    }
  }
  
  // Move to play phase
  moveToPlayPhase(table);
}

/**
 * Determine the final contract
 */
function determineContract(table) {
  let highestBid = null;
  let doubled = false;
  let redoubled = false;
  
  for (const bidInfo of table.biddingState.bidHistory) {
    if (!['P', 'X', 'XX'].includes(bidInfo.bid)) {
      highestBid = bidInfo.bid;
      doubled = false;
      redoubled = false;
    } else if (bidInfo.bid === 'X' && highestBid) {
      doubled = true;
      redoubled = false;
    } else if (bidInfo.bid === 'XX' && doubled) {
      redoubled = true;
      doubled = false;
    }
  }
  
  if (!highestBid) {
    return null;
  }
  
  let contract = highestBid;
  if (redoubled) {
    contract += 'XX';
  } else if (doubled) {
    contract += 'X';
  }
  
  table.biddingState.contract = contract;
  return contract;
}

/**
 * Determine declarer and dummy
 */
function determineDeclarerAndDummy(table) {
  const history = table.biddingState.bidHistory;
  const isContractBid = (b) => !['P', 'X', 'XX'].includes(b.bid);

  // The declaring side made the final contract bid; declarer is the player
  // of that side who first named the contract's strain. A strain named
  // earlier by the opponents doesn't count.
  const finalBid = [...history].reverse().find(isContractBid);
  const strain = finalBid.bid.charAt(1);
  const first = history.find(b => isContractBid(b) && b.bid.charAt(1) === strain && sameSide(b.player, finalBid.player));

  table.biddingState.declarer = first.player;
  table.biddingState.dummy = getNextPlayer(getNextPlayer(first.player));
}

/**
 * Move to play phase
 */
function moveToPlayPhase(table) {
  // Transfer bidding info to game state
  table.gameState.contract = table.biddingState.contract;
  table.gameState.trumpSuit = table.biddingState.trumpSuit;
  table.gameState.declarer = table.biddingState.declarer;
  table.gameState.dummy = table.biddingState.dummy;
  table.gameState.gamePhase = 'play';

  // Set first player (left of declarer)
  const positions = ['north', 'east', 'south', 'west'];
  const declarerIndex = positions.indexOf(table.biddingState.declarer);
  table.gameState.currentPlayer = positions[(declarerIndex + 1) % 4];
  table.gameState.leadingPlayer = table.gameState.currentPlayer;
  // Kept separate from leadingPlayer (which is overwritten by each trick's
  // winner): the solver needs the deal's original opening leader throughout.
  table.gameState.openingLeader = table.gameState.currentPlayer;

  sendToTablePlayers(table, {
    type: 'biddingComplete',
    contract: table.gameState.contract,
    declarer: table.gameState.declarer,
    dummy: table.gameState.dummy,
    trumpSuit: table.gameState.trumpSuit,
    currentPlayer: table.gameState.currentPlayer,
    gameState: filterGameState(table.gameState, null)
  });

  revealRobotDeclarerHandIfNeeded(table);
  maybeTriggerRobot(table);
}

/**
 * Play a card
 */
function playCard(socket, playerId, data) {
  const { tableCode, position, suit, card } = data;
  
  if (!tableCode || !position || !suit || !card) {
    sendError(socket, 'Incomplete information for playing a card');
    return;
  }
  
  const table = tables.get(tableCode);
  if (!table) {
    sendError(socket, 'Table not found');
    return;
  }
  
  if (table.state !== 'playing') {
    sendError(socket, 'Game is not in progress');
    return;
  }
  
  if (!table.biddingState.biddingComplete) {
    sendError(socket, 'Bidding phase is still in progress');
    return;
  }
  
  if (table.gameState.trickLocked) {
    sendError(socket, 'Please wait, previous trick is being processed');
    return;
  }

  if (table.gameState.claim) {
    sendError(socket, 'A claim is in progress.');
    return;
  }

  // Check if it's player's turn
  if (table.gameState.currentPlayer !== position) {
    sendError(socket, 'It is not your turn to play');
    return;
  }
  
  // The seat that decides this card: the player's own seat, declarer for the
  // dummy, or -- if the declarer is a robot and dummy is human -- that human
  // for both declarer-side hands. Defenders always play their own cards.
  // Same rule as the robot turns use (currentController).
  const controller = table.players[currentController(table)];
  if (!controller || controller.id !== playerId) {
    sendError(socket, 'You cannot play from this position');
    return;
  }
  
  // Check if card is in player's hand
  const hand = table.gameState.hands[position];
  if (!hand[suit] || !hand[suit].includes(card)) {
    sendError(socket, 'You do not have this card');
    return;
  }
  
// Check following suit (only if trick is in progress, not complete)
if (table.gameState.currentTrick.length > 0 && table.gameState.currentTrick.length < 4) {
    const leadingSuit = table.gameState.currentTrick[0].suit;
    if (suit !== leadingSuit && hand[leadingSuit] && hand[leadingSuit].length > 0) {
      sendError(socket, 'You must follow suit');
      return;
    }
}
  
  // Process card play
  processCardPlay(table, position, suit, card);
}

/**
 * Process card play
 */
function processCardPlay(table, position, suit, card) {
  table.lastActivity = Date.now();
  
  // Add card to trick and played cards
  const playedCard = { player: position, suit, card };
  table.gameState.currentTrick.push(playedCard);
  table.gameState.playedCards.push(playedCard);
  
  // Remove card from player's hand
  table.gameState.hands[position][suit] = 
    table.gameState.hands[position][suit].filter(c => c !== card);
  
  // Notify all players
  sendToTablePlayers(table, {
    type: 'cardPlayed',
    position,
    suit,
    card,
    currentTrick: table.gameState.currentTrick
  });
  sendAudioToTable(table, 'hit');

  // Check if trick is complete (4 cards)
  if (table.gameState.currentTrick.length === 4) {
    table.gameState.trickLocked = true;
    const epochAtSchedule = table.dealEpoch;
    setTimeout(() => {
      if (table.dealEpoch !== epochAtSchedule) return; // this deal was abandoned in the meantime
      processTrick(table);
    }, DELAYS.trickPause);
  } else {
    // Move to next player
    table.gameState.currentPlayer = getNextPlayer(table.gameState.currentPlayer);

    sendToTablePlayers(table, {
      type: 'nextPlayer',
      currentPlayer: table.gameState.currentPlayer
    });

    maybeTriggerRobot(table);
  }

  // If this was first card played, reveal dummy cards
  // (minibridge already reveals dummy right after points are announced)
  if (table.gameState.playedCards.length === 1 && table.gameMode !== 'minibridge') {
    const dummyPosition = table.gameState.dummy;
    if (dummyPosition && table.gameState.hands[dummyPosition]) {
      sendToTablePlayers(table, {
        type: 'dummyRevealed',
        dummyPosition: dummyPosition,
        dummyCards: table.gameState.hands[dummyPosition]
      });
    }
  }
  if (table.gameState.playedCards.length === 1) {
    revealDeclarerHandToDummyIfNeeded(table);
  }
}

/**
 * Privately sends a human declarer's hand to a human dummy once the opening
 * lead is on the table. Dummy has no say in the play any more, so seeing
 * partner's hand only keeps the deal interesting for them; it gives the
 * partnership nothing the declarer doesn't already know. Never broadcast --
 * the defenders must not see it. (A robot declarer's hand already reaches
 * the dummy through revealRobotDeclarerHandIfNeeded().)
 */
function revealDeclarerHandToDummyIfNeeded(table) {
  const gs = table.gameState;
  if (!gs || gs.gamePhase !== 'play' || !gs.declarer || !gs.dummy) return;
  if (!gs.playedCards || gs.playedCards.length === 0) return;
  if (getEffectiveController(table)) return;

  const dummyPlayerData = table.players[gs.dummy];
  if (!dummyPlayerData || dummyPlayerData.type !== 'human' || !dummyPlayerData.id) return;
  const player = players.get(dummyPlayerData.id);
  if (!player || !player.socket) return;

  player.socket.emit('declarerHandRevealed', {
    declarerPosition: gs.declarer,
    declarerCards: gs.hands[gs.declarer],
    forDummy: true
  });
}

/**
 * Get next player
 */
function getNextPlayer(currentPlayer) {
  const positions = ['north', 'east', 'south', 'west'];
  const currentIndex = positions.indexOf(currentPlayer);
  return positions[(currentIndex + 1) % 4];
}

/**
 * Process completed trick
 */
function processTrick(table) {
  // Determine trick winner
  const winner = determineTrickWinner(table);
  
  // Update tricks
  if (winner === 'north' || winner === 'south') {
    table.gameState.tricks.ns += 1;
  } else {
    table.gameState.tricks.ew += 1;
  }
  
  table.gameState.totalTricks += 1;
  
  // Clear current trick
  const completedTrick = [...table.gameState.currentTrick];
  table.gameState.currentTrick = [];
  table.gameState.trickLocked = false;  

  // Set winner as next leader
  table.gameState.leadingPlayer = winner;
  table.gameState.currentPlayer = winner;
  
  // Check if game is over (13 tricks played)
  if (table.gameState.totalTricks >= 13) {
    endGame(table);
    return;
  }
  
  sendToTablePlayers(table, {
    type: 'trickComplete',
    winner,
    trick: completedTrick,
    tricks: table.gameState.tricks,
    nextPlayer: winner
  });

  // Viimeisessä tikissä jokaisella on yksi kortti, joten vaihtoehtoja ei ole:
  // tikki pelataan automaattisesti voittajasta alkaen.
  if (table.gameState.totalTricks === 12) {
    autoPlayLastTrick(table);
    return;
  }

  maybeTriggerRobot(table);
}

/**
 * Plays the last trick automatically: every hand has exactly one card left.
 * processCardPlay() announces each card and resolves the trick as usual.
 */
function autoPlayLastTrick(table) {
  for (let i = 0; i < 4; i++) {
    const position = table.gameState.currentPlayer;
    const hand = table.gameState.hands[position];
    const suit = Object.keys(hand).find(s => hand[s] && hand[s].length > 0);
    if (!suit) return; // ei pitäisi tapahtua; jätetään peli normaaliin kulkuun
    processCardPlay(table, position, suit, hand[suit][0]);
  }
}

/**
 * Determine trick winner
 */
function determineTrickWinner(table) {
  const values = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
  const leadingSuit = table.gameState.currentTrick[0].suit;
  const trumpSuit = table.gameState.trumpSuit;
  
  let highestCard = table.gameState.currentTrick[0];
  let winnerPlayer = table.gameState.currentTrick[0].player;
  
  for (let i = 1; i < table.gameState.currentTrick.length; i++) {
    const currentCard = table.gameState.currentTrick[i];
    
    // Check if this card is trump when highest is not
    if (trumpSuit && currentCard.suit === trumpSuit && highestCard.suit !== trumpSuit) {
      highestCard = currentCard;
      winnerPlayer = currentCard.player;
    }
    // Check if both cards are trump
    else if (trumpSuit && currentCard.suit === trumpSuit && highestCard.suit === trumpSuit) {
      if (values.indexOf(currentCard.card) > values.indexOf(highestCard.card)) {
        highestCard = currentCard;
        winnerPlayer = currentCard.player;
      }
    }
    // Check if current card is leading suit and highest also
    else if (currentCard.suit === leadingSuit && highestCard.suit === leadingSuit) {
      if (values.indexOf(currentCard.card) > values.indexOf(highestCard.card)) {
        highestCard = currentCard;
        winnerPlayer = currentCard.player;
      }
    }
    // If current card is leading suit but highest is not (and not trump)
    else if (currentCard.suit === leadingSuit && highestCard.suit !== leadingSuit && 
            (!trumpSuit || highestCard.suit !== trumpSuit)) {
      highestCard = currentCard;
      winnerPlayer = currentCard.player;
    }
  }
  
  return winnerPlayer;
}

/**
 * If the declarer is a robot and dummy is a human, that human takes over
 * declarer's decisions for the whole deal (contract choice and card play) --
 * the common practice when playing bridge with robots, since otherwise the
 * human would just be watching the robot play both hands. Returns the
 * human's position, or null if no such override applies.
 */
function getEffectiveController(table) {
  const gs = table.gameState;
  if (!gs || !gs.declarer || !gs.dummy) return null;
  const declarerPlayer = table.players[gs.declarer];
  const dummyPlayer = table.players[gs.dummy];
  if (declarerPlayer && declarerPlayer.type === 'robot' && dummyPlayer && dummyPlayer.type === 'human') {
    return gs.dummy;
  }
  return null;
}

/**
 * Privately sends the robot declarer's hand to the human who is taking over
 * for it (see getEffectiveController()). Never broadcast -- the defenders
 * must not see it.
 */
function revealRobotDeclarerHandIfNeeded(table) {
  const override = getEffectiveController(table);
  if (!override) return;

  const overridePlayerData = table.players[override];
  if (!overridePlayerData || !overridePlayerData.id) return;
  const player = players.get(overridePlayerData.id);
  if (!player || !player.socket) return;

  player.socket.emit('declarerHandRevealed', {
    declarerPosition: table.gameState.declarer,
    declarerCards: table.gameState.hands[table.gameState.declarer]
  });
}

/**
 * Position actually in control of the current decision: the current player,
 * unless that player is the dummy, in which case the declarer controls the
 * dummy's hand (same rule for bridge and minibridge) -- or, if the declarer
 * is a robot and dummy is human, the human at the dummy seat controls both.
 */
function currentController(table) {
  if (!table.gameState) return null;
  const gs = table.gameState;
  const cp = gs.currentPlayer;
  if (gs.gamePhase !== 'play') return cp;

  const override = getEffectiveController(table);
  if (override && (cp === gs.declarer || cp === gs.dummy)) {
    return override;
  }
  if (cp === gs.dummy) {
    return gs.declarer;
  }
  return cp;
}

/**
 * If the position now on turn is controlled by a robot, schedule its move
 * after a short "thinking" delay. Safe to call after every turn transition;
 * it is a no-op whenever the position on turn is a human (or reconnecting).
 */
function maybeTriggerRobot(table) {
  if (!table.gameState || table.state !== 'playing') return;

  const phase = table.gameState.gamePhase;
  let controller = null;
  if (phase === 'bidding') {
    controller = table.biddingState && table.biddingState.currentBidder;
  } else if (phase === 'contract') {
    controller = getEffectiveController(table) || (table.miniState && table.miniState.declarer);
  } else if (phase === 'play') {
    // Avoimen vaatimuksen aikana kukaan ei pelaa (ks. suunnitelmat/claim.html).
    if (table.gameState.claim) return;
    controller = currentController(table);
  } else {
    return;
  }

  if (!controller || !table.players[controller] || table.players[controller].type !== 'robot') {
    return;
  }

  const epochAtSchedule = table.dealEpoch;
  setTimeout(() => {
    if (!tables.has(table.code)) return; // table could vanish while we waited
    if (table.dealEpoch !== epochAtSchedule) return; // deal was abandoned/replayed in the meantime
    runRobotTurn(table, phase, epochAtSchedule).catch(err => {
      console.error(`Robot turn failed at table ${table.code}:`, err);
    });
  }, DELAYS.robotThinkMin + Math.random() * DELAYS.robotThinkJitter);
}

/**
 * Perform the robot's move. Re-checks the table's actual state instead of
 * trusting the values captured when the timer was scheduled, since the
 * situation (redeal, disconnect, table teardown, a manually requested next
 * deal) may have changed meanwhile -- including while an async GIB or solver
 * call was in flight, which is why `epoch` is re-checked after each await
 * too, not just once at the top.
 */
async function runRobotTurn(table, expectedPhase, epoch) {
  if (!tables.has(table.code) || table.state !== 'playing' || !table.gameState) return;
  if (table.dealEpoch !== epoch) return;
  if (table.gameState.gamePhase !== expectedPhase) return;

  if (expectedPhase === 'bidding') {
    const position = table.biddingState.currentBidder;
    if (!table.players[position] || table.players[position].type !== 'robot') return;
    const bid = await robot.decideRobotBid(table, position);
    if (table.dealEpoch !== epoch) return; // this deal ended while GIB was thinking
    processBid(table, position, bid);
    return;
  }

  if (expectedPhase === 'contract') {
    const position = table.miniState.declarer;
    if (!table.players[position] || table.players[position].type !== 'robot') return;
    const { type, strain } = robot.decideMiniContract(table, position);
    applyMiniContract(table, type, strain);
    return;
  }

  if (expectedPhase === 'play') {
    const handToPlay = table.gameState.currentPlayer;
    const controller = currentController(table);
    if (!table.players[controller] || table.players[controller].type !== 'robot') return;
    if (table.gameState.trickLocked) return; // a trick is already being resolved
    if (table.gameState.claim) return; // a claim is waiting for answers

    const move = await robot.decideRobotCard(table, handToPlay);
    if (table.dealEpoch !== epoch) return; // this deal ended while the solver was thinking
    if (!move) return;
    // Pelaaja on voinut vaatia, kun ratkaisija vielä laski.
    if (table.gameState.claim || table.gameState.gamePhase !== 'play') return;

    // Robottipelinviejä vaatii tikin alussa loput tai luovuttaa ne, kun
    // tulos ei voi enää muuttua, tai double dummy -tuloksensa, kun jäljellä on
    // enintään 5 tikkiä (lib/claim.js robotClaimTricks).
    const gs = table.gameState;
    if (handToPlay === gs.declarer || handToPlay === gs.dummy) {
      const claimTricks = Claim.robotClaimTricks(gs, move.tricks);
      if (claimTricks !== null) {
        startClaim(table, gs.declarer, claimTricks, true);
        return;
      }
    }
    processCardPlay(table, handToPlay, move.suit, move.card);
  }
}

/**
 * End game and start countdown for next deal
 */
async function endGame(table) {
    table.gameState.gamePhase = 'end';
    // Snapshot for "Save deal" before any await: a new deal may start while
    // the solver below is still working.
    const dealRecord = recordFinishedDeal(table);

    // Calculate result based on contract
    let resultMessage = '';
    let dealScore = null;
    let doubleDummyTricks = null;
    let actualTricks = null;
    let dealVulnerability = null;
    let practiceResult = null;
    const isPractice = table.gameMode === Practice.MODE && table.practice && table.practice.current;

    if (table.gameState.contract) {
        const level = parseInt(table.gameState.contract.charAt(0));
        const requiredTricks = level + 6;

        const declarerSide = table.gameState.declarer === 'north' || table.gameState.declarer === 'south' ? 'ns' : 'ew';
        const madeTricks = table.gameState.tricks[declarerSide];
        actualTricks = madeTricks;

        // Double dummy comparison (vaihe 11): how many tricks perfect play on
        // both sides would have made with this contract's trump. Shown to
        // everyone at the table, robots or not -- purely informational.
        // A practice deal has it in the bank already.
        if (isPractice) {
            doubleDummyTricks = table.practice.current.ddTricks;
        } else {
            try {
                doubleDummyTricks = await solver.solveContract(table.gameState.originalHands, table.gameState.trumpSuit, table.gameState.declarer);
            } catch (error) {
                console.error(`Double dummy comparison failed for table ${table.code}:`, error.message);
            }
        }

        if (isPractice) {
            // No scoring in practice: the result is made or not, and the
            // table's statistics.
            practiceResult = Practice.recordPracticeResult(table.practice, madeTricks, !!table.gameState.isReplay);
        } else if (table.gameMode === 'minibridge') {
            dealScore = scoreMiniDeal(table.gameState.contract, madeTricks);
            // A replayed deal shows its own result but never touches the
            // cumulative score -- the original playing of the deal already
            // counted, and replaying it again is for practice/review.
            if (!table.gameState.isReplay) {
                // Undertrick points accrue to the defending side, like in duplicate bridge
                const defenderSide = declarerSide === 'ns' ? 'ew' : 'ns';
                if (dealScore >= 0) {
                    table.miniScore[declarerSide] += dealScore;
                } else {
                    table.miniScore[defenderSide] += -dealScore;
                }
            }
        } else {
            // The deal's own vulnerability: a deal set deal has the file's.
            dealVulnerability = table.gameState.vulnerable || getVulnerability(table.dealNumber || 1);
            const declarerVulnerable = dealVulnerability === 'Both' ||
                dealVulnerability === declarerSide.toUpperCase();
            dealScore = scoreContractDeal(table.gameState.contract, madeTricks, declarerVulnerable);
            if (!table.gameState.isReplay) {
                const defenderSide = declarerSide === 'ns' ? 'ew' : 'ns';
                if (!table.bridgeScore) table.bridgeScore = { ns: 0, ew: 0 };
                if (dealScore >= 0) {
                    table.bridgeScore[declarerSide] += dealScore;
                } else {
                    table.bridgeScore[defenderSide] += -dealScore;
                }
            }
        }

        // Hyväksytty vaatimus: "made exactly by claim" (ks. suunnitelmat/claim.html).
        const byClaim = table.gameState.claimed ? ' by claim' : '';
        if (madeTricks >= requiredTricks) {
            const overtricks = madeTricks - requiredTricks;
            if (overtricks > 0) {
                resultMessage = `Contract ${formatContract(table.gameState.contract)} made with ${overtricks} overtrick${overtricks > 1 ? 's' : ''}${byClaim}! ${positionName(table.gameState.declarer)}-${positionName(table.gameState.dummy)} got ${madeTricks} tricks.`;
            } else {
                resultMessage = `Contract ${formatContract(table.gameState.contract)} made exactly${byClaim}! ${positionName(table.gameState.declarer)}-${positionName(table.gameState.dummy)} got ${madeTricks} tricks.`;
            }
        } else {
            const down = requiredTricks - madeTricks;
            resultMessage = `Contract ${formatContract(table.gameState.contract)} went down ${down} trick${down > 1 ? 's' : ''}${byClaim}. ${positionName(table.gameState.declarer)}-${positionName(table.gameState.dummy)} got ${madeTricks} tricks.`;
        }
    } else {
        if (table.gameState.tricks.ns > table.gameState.tricks.ew) {
            resultMessage = `Game over! North-South won ${table.gameState.tricks.ns} tricks vs. ${table.gameState.tricks.ew}.`;
        } else if (table.gameState.tricks.ew > table.gameState.tricks.ns) {
            resultMessage = `Game over! East-West won ${table.gameState.tricks.ew} tricks vs. ${table.gameState.tricks.ns}.`;
        } else {
            resultMessage = `Game over! Tie, both teams got ${table.gameState.tricks.ns} tricks.`;
        }
    }
    
    table.lastActivity = Date.now();

    const gameOverPayload = {
        type: 'gameOver',
        message: resultMessage,
        tricks: table.gameState.tricks,
        contract: table.gameState.contract,
        dealNumber: table.dealNumber || 1,
        dealer: table.currentDealer || 'south',
        isReplay: !!table.gameState.isReplay
    };

    if (practiceResult) {
        gameOverPayload.practice = practiceResult;
    } else if (table.gameMode === 'minibridge') {
        gameOverPayload.dealScore = dealScore;
        gameOverPayload.totalScore = table.miniScore;
    } else if (table.gameState.contract) {
        gameOverPayload.dealScore = dealScore;
        gameOverPayload.totalScore = table.bridgeScore;
        gameOverPayload.vulnerable = dealVulnerability;
    }

    if (doubleDummyTricks !== null) {
        gameOverPayload.doubleDummyTricks = doubleDummyTricks;
        gameOverPayload.actualTricks = actualTricks;
    }

    gameOverPayload.autoNextDeal = !!table.autoNextDeal;
    if (dealRecord) gameOverPayload.savedDealBoard = dealRecord.board;
    if (table.gameState.claimed) gameOverPayload.claim = table.gameState.claimed;

    sendToTablePlayers(table, gameOverPayload);
    sendTestDealRecord(table, 'end');

    console.log(`Game ${table.code} ended: ${resultMessage}`);

    scheduleAutoNextDeal(table);
}

// ===================== CLAIM (ks. suunnitelmat/claim.html) =====================
//
// Pelinviejä (tai robottipelinviejää ohjaava ihmislepääjä) vaatii tikkien
// välissä N jäljellä olevista tikeistä. Peli ja robotit pysähtyvät, kunnes
// kumpikin puolustaja on hyväksynyt (jako päättyy) tai yksikin hylännyt (peli
// jatkuu). Robottipuolustaja päättää ratkaisijalla. Säännöt: lib/claim.js.

let claimCounter = 0;

// Paikka, joka saa vaatia: robottipelinviejää ohjaava ihmislepääjä tai pelinviejä.
function claimSeat(table) {
  const gs = table.gameState;
  if (!gs || !gs.declarer) return null;
  return getEffectiveController(table) || gs.declarer;
}

function seatOfPlayer(table, playerId) {
  return SEATS.find(position => table.players[position] && table.players[position].id === playerId) || null;
}

function isRobotSeat(table, position) {
  return !!table.players[position] && table.players[position].type === 'robot';
}

function claimTable(socket, data) {
  const table = data && tables.get(data.tableCode);
  if (!table || table.state !== 'playing' || !table.gameState) {
    sendError(socket, 'No game in progress');
    return null;
  }
  return table;
}

// Vaatimus selaimille: ei salaisuuksia (kädet lähetetään erikseen puolustajille).
function publicClaim(claim) {
  return { ...claim, responses: { ...claim.responses } };
}

/**
 * Pelinviejän käsi puolustajille vaatimuksen arviointia varten, vain heidän
 * omiin yhteyksiinsä. `only` rajaa yhteen paikkaan (uudelleenyhdistäminen).
 */
function revealClaimHand(table, only = null) {
  const gs = table.gameState;
  const claim = gs && gs.claim;
  if (!claim) return;
  for (const position of Object.keys(claim.responses)) {
    if (only && position !== only) continue;
    const seat = table.players[position];
    if (!seat || seat.type !== 'human' || !seat.id) continue;
    const player = players.get(seat.id);
    if (!player || !player.socket) continue;
    player.socket.emit('claimHandRevealed', {
      claimId: claim.id,
      position: gs.declarer,
      cards: gs.hands[gs.declarer]
    });
  }
}

function makeClaim(socket, playerId, data) {
  const table = claimTable(socket, data);
  if (!table) return;
  const gs = table.gameState;
  const seat = claimSeat(table);
  const seatPlayer = seat ? table.players[seat] : null;
  if (!seatPlayer || seatPlayer.type !== 'human' || seatPlayer.id !== playerId) {
    sendError(socket, 'Only the declarer can claim.');
    return;
  }
  const reason = Claim.claimBlockedReason(gs);
  if (reason) {
    sendError(socket, reason);
    return;
  }
  const remaining = Claim.remainingTricks(gs);
  const tricks = Number(data.tricks);
  if (!Number.isInteger(tricks) || tricks < 0 || tricks > remaining) {
    sendError(socket, `Claim between 0 and ${remaining} tricks.`);
    return;
  }
  startClaim(table, seat, tricks, false);
}

function startClaim(table, claimant, tricks, byRobot) {
  const gs = table.gameState;
  const claim = Claim.createClaim(gs, { claimant, tricks, byRobot, id: ++claimCounter });
  gs.claim = claim;
  table.lastActivity = Date.now();
  sendToTablePlayers(table, { type: 'claimMade', claim: publicClaim(claim) });

  // Luovutuksesta hyötyy vain puolustus, joten sitä ei tarvitse hyväksyä.
  if (claim.concession) {
    acceptClaim(table);
    return;
  }

  revealClaimHand(table);
  const robots = Object.keys(claim.responses).filter(position => isRobotSeat(table, position));
  if (robots.length === 0) return;
  // Robotin oma vaatimus on aina oikein (double dummy -tulos: puolustus ei
  // saa parhaalla pelilläkään enempää).
  if (byRobot) {
    scheduleRobotClaimAnswer(table, claim.id, () => true);
    return;
  }
  scheduleRobotClaimAnswer(table, claim.id, null);
}

/**
 * Robottipuolustajien vastaus hetken kuluttua. `decide` antaa vastauksen
 * suoraan; ilman sitä ratkaisija tarkistaa vaatimuksen.
 */
function scheduleRobotClaimAnswer(table, claimId, decide) {
  const epoch = table.dealEpoch;
  const gs = table.gameState;
  const stillOpen = () => tables.has(table.code) && table.dealEpoch === epoch &&
    table.gameState === gs && gs.claim && gs.claim.id === claimId;

  setTimeout(async () => {
    if (!stillOpen()) return;
    let accept;
    const extra = { robot: true };
    if (decide) {
      accept = decide();
    } else {
      const total = await robot.declaringTricksNow(table);
      if (!stillOpen()) return;
      accept = Claim.robotAccepts(gs, gs.claim, total);
      if (total === null) {
        extra.unchecked = true;
      } else if (!accept && table.gameMode === Practice.MODE) {
        // Harjoituksessa kerrotaan, montako tikkiä puolustus saa parhaalla pelillä.
        extra.defenceTricks = gs.claim.remaining - Claim.remainingFromTotal(gs, total);
      }
    }
    for (const position of Object.keys(gs.claim.responses)) {
      if (!stillOpen()) return;
      if (isRobotSeat(table, position) && gs.claim.responses[position] === null) {
        answerClaim(table, claimId, position, accept, extra);
      }
    }
  }, DELAYS.claimAnswer);
}

function answerClaim(table, claimId, position, accept, extra = {}) {
  const gs = table.gameState;
  const claim = gs && gs.claim;
  if (!claim || claim.id !== claimId) return;
  const outcome = Claim.recordResponse(claim, position, accept);
  sendToTablePlayers(table, {
    type: 'claimResponse',
    claimId,
    position,
    accept: !!accept,
    robot: !!extra.robot
  });
  if (outcome === 'rejected') rejectClaim(table, position, extra);
  else if (outcome === 'accepted') acceptClaim(table);
}

function respondClaim(socket, playerId, data) {
  const table = claimTable(socket, data);
  if (!table) return;
  const claim = table.gameState.claim;
  if (!claim || claim.id !== data.claimId) {
    sendError(socket, 'There is no claim to answer.');
    return;
  }
  const seat = seatOfPlayer(table, playerId);
  if (!seat || !(seat in claim.responses)) {
    sendError(socket, 'Only a defender can answer the claim.');
    return;
  }
  if (claim.responses[seat] !== null) {
    sendError(socket, 'You have already answered the claim.');
    return;
  }
  answerClaim(table, claim.id, seat, data.accept === true);
}

function rejectClaim(table, by, extra = {}) {
  const gs = table.gameState;
  const claim = gs.claim;
  gs.claim = null;
  // Hylkäyksen jälkeen ihminen saa vaatia uudelleen vasta seuraavan tikin
  // jälkeen, robotti ei enää samassa jaossa.
  if (claim.byRobot) gs.robotClaimRejected = true;
  else gs.claimBlockedAt = gs.totalTricks;
  table.lastActivity = Date.now();
  sendToTablePlayers(table, {
    type: 'claimRejected',
    claimId: claim.id,
    by,
    unchecked: !!extra.unchecked,
    defenceTricks: Number.isInteger(extra.defenceTricks) ? extra.defenceTricks : null,
    currentPlayer: gs.currentPlayer
  });
  maybeTriggerRobot(table);
}

/** Vaatimus perutaan: vaatija perui, katkaisi yhteyden tai paikka tyhjeni. */
function cancelClaim(table, reason) {
  const gs = table.gameState;
  const claim = gs && gs.claim;
  if (!claim) return;
  gs.claim = null;
  sendToTablePlayers(table, {
    type: 'claimWithdrawn',
    claimId: claim.id,
    reason,
    currentPlayer: gs.currentPlayer
  });
  maybeTriggerRobot(table);
}

function withdrawClaim(socket, playerId, data) {
  const table = claimTable(socket, data);
  if (!table) return;
  const claim = table.gameState.claim;
  if (!claim || claim.id !== data.claimId) {
    sendError(socket, 'There is no claim to withdraw.');
    return;
  }
  const seat = table.players[claim.claimant];
  if (claim.byRobot || !seat || seat.id !== playerId) {
    sendError(socket, 'Only the player who claimed can withdraw the claim.');
    return;
  }
  cancelClaim(table, 'withdrawn');
}

function acceptClaim(table) {
  const gs = table.gameState;
  Claim.applyClaim(gs, gs.claim);
  table.lastActivity = Date.now();
  endGame(table).catch(err => console.error(`Ending claimed deal failed at table ${table.code}:`, err));
}

/**
 * Automatic new deal after 10 seconds, unless the table has turned this off
 * (a player can still always start the next deal manually, see
 * requestNextDeal()). Called when a deal ends and again when a double dummy
 * review closes, since the review pauses the countdown.
 */
function scheduleAutoNextDeal(table) {
    if (table.pendingNextDealTimeout) {
        clearTimeout(table.pendingNextDealTimeout);
        table.pendingNextDealTimeout = null;
    }

    if (table.autoNextDeal) {
        table.pendingNextDealTimeout = setTimeout(() => {
            table.pendingNextDealTimeout = null;
            if (table && tables.has(table.code)) {
                const activePlayers = Object.values(table.players).filter(p => p !== null);

                if (activePlayers.length === 4) { // Only start if all players still present
                    console.log(`Starting next deal for table ${table.code}`);
                    startNextDeal(table);
                } else {
                    console.log(`Table ${table.code} missing players, not starting next deal`);
                }
            }
        }, DELAYS.autoNextDeal);

        sendToTablePlayers(table, {
            type: 'autoDealCountdownStarted',
            nextDealNumber: (table.dealNumber || 1) + 1,
            nextDealer: getNextDealer(table.currentDealer || 'south'),
            countdown: Math.round(DELAYS.autoNextDeal / 1000)
        });
    }
}

/**
 * Toggle whether the table automatically starts the next deal after a deal
 * ends. Shared table setting -- any seated player may change it, and every
 * player at the table is notified so their checkbox stays in sync.
 */
function setAutoNextDeal(socket, playerId, data) {
    const { tableCode, enabled } = data || {};
    const table = tables.get(tableCode);
    if (!table) {
        sendError(socket, 'Table not found');
        return;
    }

    const player = players.get(playerId);
    if (!player || player.table !== tableCode) {
        sendError(socket, 'You are not seated at this table');
        return;
    }

    if (player.kibitzer && !isCreator(table, playerId)) {
        sendError(socket, 'Kibitzers cannot change this setting');
        return;
    }

    table.autoNextDeal = !!enabled;

    // If a deal has already ended and the automatic next-deal countdown is
    // running, turning auto off should actually cancel it -- not just take
    // effect starting with some future deal.
    if (!table.autoNextDeal && table.pendingNextDealTimeout) {
        clearTimeout(table.pendingNextDealTimeout);
        table.pendingNextDealTimeout = null;
    }

    sendToTablePlayers(table, { type: 'autoNextDealChanged', enabled: table.autoNextDeal });
}

/**
 * Manually start the next deal. Works at any point in the current deal, not
 * only after it has ended -- the creator can abandon a deal they don't want
 * to finish playing. beginDeal()'s dealEpoch bump makes sure anything still
 * in flight for the abandoned deal (a trick-resolution timer, a redeal
 * timer, an in-flight GIB/solver call) recognizes it's stale and no-ops
 * instead of mutating the new deal.
 */
function requestNextDeal(socket, playerId, data) {
    const { tableCode } = data || {};
    const table = tables.get(tableCode);
    if (!table) {
        sendError(socket, 'Table not found');
        return;
    }

    const player = players.get(playerId);
    if (!player || player.table !== tableCode) {
        sendError(socket, 'You are not seated at this table');
        return;
    }

    if (!isCreator(table, playerId)) {
        sendError(socket, 'Only the player who created the table can start the next deal');
        return;
    }

    if (!table.gameState) {
        sendError(socket, 'No deal in progress');
        return;
    }

    const activePlayers = Object.values(table.players).filter(p => p !== null);
    if (activePlayers.length !== 4) {
        sendError(socket, 'Waiting for all players to be present');
        return;
    }

    const abandoned = table.gameState.gamePhase !== 'end';
    if (abandoned) sendTestDealRecord(table, 'abandoned');

    if (table.pendingNextDealTimeout) {
        clearTimeout(table.pendingNextDealTimeout);
        table.pendingNextDealTimeout = null;
    }

    startNextDeal(table, abandoned ? { abandoned: true } : {});
}

/**
 * Replay the just-finished deal: same cards, same dealer, fresh bidding and
 * play. Creator-only, like requestNextDeal(). The deal number and dealer are
 * left untouched (it's the same deal, not the next one), and if the replay
 * reaches the end again, its minibridge score is not added to the table's
 * cumulative total (see endGame()) -- it's for practice/review.
 */
function replayDeal(socket, playerId, data) {
    const { tableCode } = data || {};
    const table = tables.get(tableCode);
    if (!table) {
        sendError(socket, 'Table not found');
        return;
    }

    const player = players.get(playerId);
    if (!player || player.table !== tableCode) {
        sendError(socket, 'You are not seated at this table');
        return;
    }

    if (!isCreator(table, playerId)) {
        sendError(socket, 'Only the player who created the table can replay a deal');
        return;
    }

    if (!table.gameState || table.gameState.gamePhase !== 'end') {
        sendError(socket, 'The current deal has not ended yet');
        return;
    }

    const activePlayers = Object.values(table.players).filter(p => p !== null);
    if (activePlayers.length !== 4) {
        sendError(socket, 'Waiting for all players to be present');
        return;
    }

    if (table.pendingNextDealTimeout) {
        clearTimeout(table.pendingNextDealTimeout);
        table.pendingNextDealTimeout = null;
    }

    const handsToReplay = table.gameState.originalHands;
    // Same board, vulnerability and deal set position: a replayed deal set
    // deal does not take the next deal from the set.
    const { board, vulnerable, dealSet } = table.gameState;

    try {
        table.state = 'playing';
        table.lastActivity = Date.now();
        beginDeal(table, 'newDealStarted', { replayed: true }, handsToReplay, {
            replay: true,
            dealMeta: { board, vulnerable, dealSet }
        });
        console.log(`Replaying deal ${table.dealNumber} for table ${table.code}`);
    } catch (error) {
        console.error(`Error replaying deal for table ${table.code}:`, error);
        sendToTablePlayers(table, {
            type: 'dealError',
            message: 'Error replaying the deal. You can start a new game manually.',
            error: error.message
        });
        table.state = 'waiting';
        table.gameState = null;
        table.biddingState = null;
    }
}

// JAKOSETIT JA JAON TALLENNUS (ks. jaot.html)

const MAX_DEAL_SET_CHARS = 512 * 1024;
const MAX_DEAL_RECORDS = 100;

/**
 * Yhteinen tarkistus luojan toiminnoille: lähettäjä on pöydässä ja sen luoja.
 * Palauttaa pöydän tai null virheen lähettämisen jälkeen.
 */
function getTableForCreator(socket, playerId, data, notCreatorMessage) {
    const { tableCode } = data || {};
    const table = tables.get(tableCode);
    if (!table) {
        sendError(socket, 'Table not found');
        return null;
    }
    const player = players.get(playerId);
    if (!player || player.table !== tableCode) {
        sendError(socket, 'You are not seated at this table');
        return null;
    }
    if (!isCreator(table, playerId)) {
        sendError(socket, notCreatorMessage);
        return null;
    }
    return table;
}

/** Jakosetin yhteenveto selaimille: määrät, ei koskaan käsiä. */
function dealSetSummary(table) {
    const set = table.dealSet;
    if (!set) return null;
    return { total: set.deals.length, remaining: set.deals.length - set.next };
}

function lastDealRecord(table) {
    const records = table.dealRecords || [];
    return records.length > 0 ? records[records.length - 1] : null;
}

/**
 * Luoja tuo pöytään PBN-tiedoston jaot. Setti alkaa seuraavasta jaosta:
 * odotushuoneessa ensimmäisestä, pelin aikana käynnissä oleva jako jatkuu.
 * Uusi tiedosto korvaa edellisen setin.
 */
function loadDealSet(socket, playerId, data) {
    const table = getTableForCreator(socket, playerId, data, 'Only the table creator can load deals');
    if (!table) return;
    if (table.gameMode === Practice.MODE) {
        sendError(socket, 'Deal sets are not available in declarer practice');
        return;
    }

    const { text, fileName } = data || {};
    if (typeof text !== 'string' || text.trim() === '') {
        sendError(socket, 'The file is empty');
        return;
    }
    if (text.length > MAX_DEAL_SET_CHARS) {
        sendError(socket, 'The file is too large. The maximum size is 512 KB.');
        return;
    }

    const parsed = Pbn.parsePbn(text, { maxDeals: Pbn.MAX_DEALS });
    if (parsed.deals.length === 0) {
        const first = parsed.skipped[0];
        sendError(socket, first
            ? `No valid deals in the file. Board ${first.board}: ${first.reason}`
            : 'No deals found in the file');
        return;
    }

    const name = String(fileName || 'deals.pbn').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 100);
    table.dealSet = { deals: parsed.deals, next: 0, fileName: name };
    table.lastActivity = Date.now();

    socket.emit('dealSetLoaded', {
        total: parsed.deals.length,
        firstBoard: parsed.deals[0].board,
        fileName: name,
        skipped: parsed.skipped.slice(0, 20),
        skippedCount: parsed.skipped.length,
        truncated: parsed.truncated,
        maxDeals: Pbn.MAX_DEALS,
        // Tiedoston tarjoukset ja pelatut kortit ohitetaan aina.
        ignoredPlay: parsed.hadPlayedDeals,
        dealInProgress: table.state === 'playing' && !!table.gameState && table.gameState.gamePhase !== 'end'
    });
    sendToTablePlayers(table, { type: 'dealSetChanged', dealSet: dealSetSummary(table), loaded: true });
}

function clearDealSet(socket, playerId, data) {
    const table = getTableForCreator(socket, playerId, data, 'Only the table creator can remove the deal set');
    if (!table) return;
    if (!table.dealSet) return;
    table.dealSet = null;
    table.lastActivity = Date.now();
    sendToTablePlayers(table, { type: 'dealSetChanged', dealSet: null, cleared: true });
}

/**
 * Tilannekuva loppuun pelatusta jaosta (endGame). Tallentaa alkuperäiset
 * kädet, tarjoukset, pelatut kortit, sopimuksen ja tuloksen.
 */
function recordFinishedDeal(table) {
    const gs = table.gameState;
    if (!gs || !gs.contract || !gs.declarer || !gs.originalHands) return null;

    const declarerSide = (gs.declarer === 'north' || gs.declarer === 'south') ? 'ns' : 'ew';
    // Minibridgessä ja pelinviennin harjoituksessa ei tarjota.
    const hasAuction = table.gameMode !== 'minibridge' && table.gameMode !== Practice.MODE;
    const names = {};
    for (const position of SEATS) {
        const seat = table.players[position];
        names[position] = !seat ? '' : (seat.type === 'robot' ? 'Robot' : seat.name);
    }

    const record = {
        tableCode: table.code,
        dealNumber: table.dealNumber || 1,
        board: gs.board || table.dealNumber || 1,
        dealer: table.currentDealer || 'south',
        vulnerable: gs.vulnerable || getVulnerability(table.dealNumber),
        hands: JSON.parse(JSON.stringify(gs.originalHands)),
        players: names,
        auction: hasAuction && table.biddingState
            ? table.biddingState.bidHistory.map(b => ({ player: b.player, bid: b.bid }))
            : null,
        contract: gs.contract,
        declarer: gs.declarer,
        declarerTricks: gs.tricks[declarerSide],
        playedCards: gs.playedCards.map(c => ({ player: c.player, suit: c.suit, card: c.card })),
        openingLeader: gs.openingLeader || getNextPlayer(gs.declarer),
        gameMode: table.gameMode || 'bridge',
        isReplay: !!gs.isReplay,
        // Hyväksytty vaatimus: kaikkia kortteja ei pelattu (PBN:n Play-osa päättyy *-merkkiin).
        claim: gs.claimed ? { ...gs.claimed } : null,
        finishedAt: Date.now()
    };

    if (!table.dealRecords) table.dealRecords = [];
    table.dealRecords.push(record);
    if (table.dealRecords.length > MAX_DEAL_RECORDS) table.dealRecords.shift();
    return record;
}

/**
 * Luoja tallentaa viimeisimmän loppuun pelatun jaon PBN-tiedostoksi. Teksti
 * lähetetään vain pyytäjälle; selain tekee siitä ladattavan tiedoston.
 */
function exportLastDeal(socket, playerId, data) {
    const table = getTableForCreator(socket, playerId, data, 'Only the table creator can save a deal');
    if (!table) return;

    const record = lastDealRecord(table);
    if (!record) {
        sendError(socket, 'No finished deal to save yet');
        return;
    }

    const date = new Date(record.finishedAt);
    const mode = record.gameMode === 'minibridge' ? ' (minibridge)'
        : record.gameMode === Practice.MODE ? ' (declarer practice)' : '';
    const pbn = Pbn.formatPbn({
        ...record,
        event: `AccessibleBridge, table ${record.tableCode}${mode}${record.isReplay ? ' (replay)' : ''}`,
        site: 'AccessibleBridge',
        date
    });
    const pad = n => String(n).padStart(2, '0');
    const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    const fileName = `bridge-${record.tableCode}-board-${record.board}-${day}.pbn`;

    socket.emit('dealExport', { fileName, pbn, board: record.board });
}

/**
 * Score a minibridge deal from the declarer side's point of view
 * (negative return value = contract went down)
 */
function scoreMiniDeal(contract, tricksMade) {
  const level = parseInt(contract[0], 10);
  const strain = contract[1];
  const need = level + 6;
  if (tricksMade < need) return -50 * (need - tricksMade);

  const per = strain === 'C' || strain === 'D' ? 20 : 30;
  const trickPoints = (n) => strain === 'N' ? 40 + 30 * (n - 1) : per * n;
  const contractPoints = trickPoints(level);
  const overtricks = (tricksMade - need) * (strain === 'N' ? 30 : per);
  const bonus = contractPoints >= 100 ? 300 : 50;
  return contractPoints + overtricks + bonus;
}

/**
 * Standard duplicate-bridge vulnerability cycle (16 boards, then repeats),
 * indexed by deal number (lib/pbn.js). A random deal's board number is
 * table.dealNumber; a deal from a deal set brings its own board number and
 * vulnerability (createGameState()). Returns 'None', 'NS', 'EW' or 'Both'.
 */
function getVulnerability(dealNumber) {
    return Pbn.vulnerabilityForBoard(dealNumber);
}

/**
 * Score a completed contract deal in standard (rubber-style points, no
 * matchpoints/IMPs) duplicate bridge scoring, from the declaring side's point
 * of view (negative return value = contract went down, points go to the
 * defenders instead -- same convention as scoreMiniDeal above).
 */
function scoreContractDeal(contract, tricksMade, vulnerable) {
    const level = parseInt(contract.charAt(0), 10);
    const strain = contract.charAt(1); // C/D/H/S/N
    const redoubled = contract.endsWith('XX');
    const doubled = !redoubled && contract.endsWith('X');
    const required = level + 6;

    if (tricksMade < required) {
        const down = required - tricksMade;
        let penalty;
        if (!doubled && !redoubled) {
            penalty = (vulnerable ? 100 : 50) * down;
        } else {
            penalty = 0;
            for (let i = 1; i <= down; i++) {
                if (!vulnerable) {
                    penalty += i === 1 ? 100 : (i <= 3 ? 200 : 300);
                } else {
                    penalty += i === 1 ? 200 : 300;
                }
            }
            if (redoubled) penalty *= 2;
        }
        return -penalty;
    }

    const perTrick = (strain === 'C' || strain === 'D') ? 20 : 30;
    const trickValue = (n) => strain === 'N' ? 40 + 30 * (n - 1) : perTrick * n;
    let contractPoints = trickValue(level);
    const overtricks = tricksMade - required;

    let overtrickPoints;
    if (!doubled && !redoubled) {
        overtrickPoints = (strain === 'N' ? 30 : perTrick) * overtricks;
    } else {
        overtrickPoints = (vulnerable ? 200 : 100) * overtricks * (redoubled ? 2 : 1);
    }

    if (doubled) contractPoints *= 2;
    if (redoubled) contractPoints *= 4;

    const madeBonus = contractPoints >= 100 ? (vulnerable ? 500 : 300) : 50;

    let slamBonus = 0;
    if (level === 6) slamBonus = vulnerable ? 750 : 500;
    else if (level === 7) slamBonus = vulnerable ? 1500 : 1000;

    const insultBonus = redoubled ? 100 : (doubled ? 50 : 0);

    return contractPoints + overtrickPoints + madeBonus + slamBonus + insultBonus;
}

/**
 * Shared checks for the double dummy review messages: the sender must be
 * seated at the table and be its creator. Returns the table, or null after
 * sending an error.
 */
function getReviewTableForCreator(socket, playerId, data) {
    const { tableCode } = data || {};
    const table = tables.get(tableCode);
    if (!table) {
        sendError(socket, 'Table not found');
        return null;
    }

    const player = players.get(playerId);
    if (!player || player.table !== tableCode) {
        sendError(socket, 'You are not seated at this table');
        return null;
    }

    if (!isCreator(table, playerId)) {
        sendError(socket, 'Only the table creator can control the double dummy review');
        return null;
    }

    return table;
}

/**
 * Payload for ddReviewStarted. Holds every player's original hand, so it is
 * only ever sent once the deal has ended (see startDoubleDummyReview()).
 */
function ddReviewPayload(table, extra = {}) {
    const review = table.ddReview;
    return {
        type: 'ddReviewStarted',
        startedBy: table.creatorPosition || null,
        index: review.index,
        contract: review.line.contract,
        declarer: review.line.declarer,
        trump: review.line.trump,
        optimumTricks: review.line.optimumTricks,
        actualTricks: review.line.actualTricks,
        actualLead: review.line.actualLead || null,
        originalHands: review.line.originalHands,
        tricks: review.line.tricks,
        ...extra
    };
}

/**
 * Creator starts the shared double dummy review of the deal that just
 * ended. Every player at the table sees the same trick; only the creator can
 * change it. Pauses the automatic next deal until the review is closed.
 */
async function startDoubleDummyReview(socket, playerId, data) {
    const table = getReviewTableForCreator(socket, playerId, data);
    if (!table) return;

    const gs = table.gameState;
    // The review reveals all four original hands, so never during a deal.
    if (!gs || gs.gamePhase !== 'end') {
        sendError(socket, 'The double dummy review is available only after the deal has ended');
        return;
    }
    if (!gs.contract || !gs.declarer || !gs.originalHands) {
        sendError(socket, 'This deal has no contract to review');
        return;
    }
    if (table.ddReview) {
        socket.emit('ddReviewStarted', ddReviewPayload(table));
        return;
    }

    // The review pauses the automatic next deal for the whole table.
    if (table.pendingNextDealTimeout) {
        clearTimeout(table.pendingNextDealTimeout);
        table.pendingNextDealTimeout = null;
    }

    const epoch = table.dealEpoch;
    if (!table.ddLineCache || table.ddLineCache.epoch !== epoch) {
        let result;
        try {
            result = await solver.optimalLine({
                hands: gs.originalHands,
                trump: gs.trumpSuit || null,
                declarer: gs.declarer,
                leader: gs.openingLeader || getNextPlayer(gs.declarer),
                auction: table.biddingState ? table.biddingState.bidHistory : [],
                // The review starts with the lead made at the table when it
                // was one of the best, so the two never differ needlessly.
                actualLead: gs.playedCards && gs.playedCards[0] || null
            });
        } catch (error) {
            console.error(`Double dummy line failed for table ${table.code}:`, error.message);
            if (table.dealEpoch === epoch) scheduleAutoNextDeal(table);
            sendError(socket, 'Double dummy analysis failed. Try again.');
            return;
        }
        if (table.dealEpoch !== epoch) return; // a new deal started while the solver was thinking

        const declarerSide = (gs.declarer === 'north' || gs.declarer === 'south') ? 'ns' : 'ew';
        table.ddLineCache = {
            epoch,
            contract: gs.contract,
            declarer: gs.declarer,
            trump: gs.trumpSuit || null,
            optimumTricks: result.declaringTricks,
            actualTricks: gs.tricks ? gs.tricks[declarerSide] : null,
            originalHands: gs.originalHands,
            tricks: DdReview.buildTricks(result.plays, gs.trumpSuit || null, gs.declarer),
            // Lead made at the table and the tricks it cost the defence
            // (0 when the review starts with it).
            actualLead: result.actualLeadCost === null ? null : {
                player: gs.playedCards[0].player,
                suit: gs.playedCards[0].suit,
                card: gs.playedCards[0].card,
                cost: result.actualLeadCost
            }
        };
    }

    if (table.ddReview) return; // a second request finished first
    table.ddReview = { line: table.ddLineCache, index: 0 };
    table.lastActivity = Date.now();
    sendToTablePlayers(table, ddReviewPayload(table));
}

function ddReviewGoTo(socket, playerId, data) {
    const table = getReviewTableForCreator(socket, playerId, data);
    if (!table) return;
    if (!table.ddReview) {
        sendError(socket, 'The double dummy review is not open');
        return;
    }

    const index = Number(data && data.index);
    if (!Number.isInteger(index) || index < 0 || index >= table.ddReview.line.tricks.length) {
        sendError(socket, 'No such trick');
        return;
    }

    table.ddReview.index = index;
    table.lastActivity = Date.now();
    sendToTablePlayers(table, { type: 'ddReviewTrick', index });
}

function closeDoubleDummyReview(socket, playerId, data) {
    const table = getReviewTableForCreator(socket, playerId, data);
    if (!table) return;
    if (!table.ddReview) return;
    endDoubleDummyReview(table);
}

/**
 * Closes the review for everyone and resumes the automatic next deal that
 * the review paused.
 */
function endDoubleDummyReview(table) {
    table.ddReview = null;
    sendToTablePlayers(table, { type: 'ddReviewClosed' });
    if (table.gameState && table.gameState.gamePhase === 'end') {
        scheduleAutoNextDeal(table);
    }
}

/**
 * Get next dealer in rotation
 */
function getNextDealer(currentDealer) {
    const dealerOrder = ['south', 'west', 'north', 'east'];
    const currentIndex = dealerOrder.indexOf(currentDealer);
    return dealerOrder[(currentIndex + 1) % 4];
}

/**
 * Start next deal (automatically, or on request)
 */
function startNextDeal(table, extraPayload = {}) {
    try {
        table.currentDealer = getNextDealer(table.currentDealer || 'south');
        table.dealNumber = (table.dealNumber || 1) + 1;

        console.log(`Starting deal ${table.dealNumber}, dealer: ${table.currentDealer} for table ${table.code}`);

        table.state = 'playing';
        table.lastActivity = Date.now();

        beginDeal(table, 'newDealStarted', extraPayload);

        console.log(`Deal ${table.dealNumber} started successfully for table ${table.code}`);
        
    } catch (error) {
        console.error(`Error starting next deal for table ${table.code}:`, error);
        
        sendToTablePlayers(table, {
            type: 'dealError',
            message: 'Error starting new deal. You can start a new game manually.',
            error: error.message
        });
        
        table.state = 'waiting';
        table.gameState = null;
        table.biddingState = null;
    }
}

/**
 * Start new game
 */
function startNewGame(socket, playerId, data) {
  const { tableCode } = data;
  
  if (!tableCode) {
    sendError(socket, 'Table code missing');
    return;
  }
  
  const table = tables.get(tableCode);
  if (!table) {
    sendError(socket, 'Table not found');
    return;
  }
  
  const player = players.get(playerId);
  
  if (!player || player.table !== tableCode) {
    sendError(socket, 'You do not have permission to start the game');
    return;
  }
  
  // Start game
  startGame(socket, playerId, data);
}

/**
 * Send active tables to player
 */
function sendActiveTables(socket) {
  const activeTablesInfo = Array.from(tables.entries())
    .filter(([_, table]) => table.state === 'waiting')
    .map(([code, table]) => {
      const playerCount = Object.values(table.players).filter(p => p !== null).length;
      return {
        code,
        players: playerCount,
        created: table.created,
        gameMode: table.gameMode || 'bridge',
        practiceType: table.practice ? table.practice.specId : null,
        allowKibitzing: !!table.allowKibitzing
      };
    });
  
  socket.emit('activeTablesList', { 
    tables: activeTablesInfo 
  });
}

/**
 * Check if bid is valid. A double is allowed only right after an opponent's
 * contract bid (passes in between are fine), a redouble only right after an
 * opponent's double. `bidHistory` and `position` are needed for those two.
 */
function isBidValid(bid, highestBid, bidHistory = [], position = null) {
  if (bid === 'P') return true;

  if (bid === 'X' || bid === 'XX') {
    const lastAction = [...bidHistory].reverse().find(b => b.bid !== 'P');
    if (!lastAction || !position || sameSide(lastAction.player, position)) return false;
    if (bid === 'X') return !['X', 'XX'].includes(lastAction.bid);
    return lastAction.bid === 'X';
  }

  if (!/^[1-7][CDHSN]$/.test(bid)) return false;

  if (!highestBid) return true;
  
  const bidLevel = parseInt(bid.charAt(0));
  const bidSuit = bid.charAt(1);
  const highestLevel = parseInt(highestBid.charAt(0));
  const highestSuit = highestBid.charAt(1);
  
  const suits = ['C', 'D', 'H', 'S', 'N'];
  const bidSuitIndex = suits.indexOf(bidSuit);
  const highestSuitIndex = suits.indexOf(highestSuit);
  
  if (bidLevel > highestLevel) return true;
  if (bidLevel === highestLevel && bidSuitIndex > highestSuitIndex) return true;

  return false;
}

function sameSide(a, b) {
  const ns = ['north', 'south'];
  return ns.includes(a) === ns.includes(b);
}

/**
 * Send error message to socket
 */
function sendError(socket, message) {
  socket.emit('error', { message });
}

/**
 * Send audio message to all players in table
 */
function sendAudioToTable(table, audioType) {
    const message = {
        type: 'toista_aani',
        aaniTyyppi: audioType
    };
    
    sendToTablePlayers(table, message);
}

/**
 * Send message to all players in table
 */
function sendToTablePlayers(table, message) {
  for (const playerData of Object.values(table.players)) {
    if (playerData && playerData.id) {
      const player = players.get(playerData.id);
      if (player && player.socket) {
        player.socket.emit(message.type, message);
      }
    }
  }
  // Julkiset viestit myös kibitsereille. Yksityiset (yourCards ym.)
  // lähetetään suoraan pelaajan yhteyteen eivätkä kulje tätä kautta.
  if (table.kibitzers) {
    for (const kibitzer of table.kibitzers.values()) {
      if (kibitzer.disconnected || !kibitzer.id) continue;
      const player = players.get(kibitzer.id);
      if (player && player.socket && player.kibitzer && player.table === table.code) {
        player.socket.emit(message.type, message);
      }
    }
  }
}

/**
 * Testitila: lähettää pöydän pelaajille koko jaon tiedot (kaikki neljä
 * alkuperäistä kättä, tarjoukset ja pelatut kortit), jotta testityökalu voi
 * tarkistaa jaon ja toistaa virheellisen jaon. Kutsutaan vain jaon päätyttyä
 * tai hylättäessä, eikä tavallisessa tilassa lähetetä koskaan mitään.
 */
function sendTestDealRecord(table, reason) {
  if (!TEST_MODE || !table.gameState) return;
  const gs = table.gameState;
  const bs = table.biddingState || {};
  sendToTablePlayers(table, {
    type: 'testDealRecord',
    reason,
    dealNumber: table.dealNumber,
    dealEpoch: table.dealEpoch,
    dealer: table.currentDealer,
    gameMode: table.gameMode || 'bridge',
    vulnerable: gs.vulnerable,
    hands: gs.originalHands,
    bidHistory: (bs.bidHistory || []).map(b => ({ player: b.player, bid: b.bid })),
    contract: gs.contract,
    declarer: gs.declarer,
    dummy: gs.dummy,
    trumpSuit: gs.trumpSuit,
    playedCards: gs.playedCards,
    tricks: gs.tricks,
    miniPoints: table.miniState ? table.miniState.points || null : null,
    isReplay: !!gs.isReplay
  });
}

/**
 * Create new table code
 */
function createTableCode() {
  let code;
  do {
    code = Math.floor(1000 + Math.random() * 9000).toString();
  } while (tables.has(code));
  
  return code;
}

/**
 * Create new game state
 */
function createGameState(table, fixedHands, dealMeta = null) {
  const cards = fixedHands ? JSON.parse(JSON.stringify(fixedHands)) : dealCards();
  const meta = dealMeta || {};

  return {
    players: table.players,
    currentPlayer: 'south',
    gamePhase: 'bidding',
    hands: cards,
    // Snapshot of the full deal before any card is removed by play. The
    // double-dummy solver needs every player's complete original hand to
    // replay the deal; `hands` above is mutated as cards are played and
    // cannot be used for that (see lib/robot.js, endGame()).
    originalHands: JSON.parse(JSON.stringify(cards)),
    playedCards: [],
    currentTrick: [],
    contract: null,
    trumpSuit: null,
    declarer: null,
    dummy: null,
    tricks: { ns: 0, ew: 0 },
    totalTricks: 0,
    leadingPlayer: 'south',
    trickLocked: false,
    // 'None'/'NS'/'EW'/'Both' -- see getVulnerability(). Computed for every
    // deal regardless of game mode, but only meaningful (and announced) for
    // standard bridge; minibridge's own scoring (scoreMiniDeal) ignores it.
    // A deal from a deal set (and its replay) keeps the file's own value,
    // and endGame() scores with this field.
    vulnerable: meta.vulnerable || getVulnerability(table.dealNumber),
    // Board number: the file's for a deal set deal, otherwise the deal number.
    board: meta.board || table.dealNumber || 1,
    // { index, total } when the deal came from the creator's deal set.
    dealSet: meta.dealSet || null
  };
}

/**
 * Create new bidding state
 */
function createBiddingState(table) {
    const dealerPosition = table.currentDealer;
    
    return {
        currentBidder: dealerPosition,
        bidHistory: [],
        currentRound: 1,
        consecutivePasses: 0,
        biddingComplete: false,
        highestBid: null,
        contract: null,
        declarer: null,
        dummy: null,
        trumpSuit: null,
        dealer: dealerPosition
    };
}

/**
 * Filter table for client
 */
function filterTable(table) {
  return {
    code: table.code,
    players: filterTablePlayers(table.players),
    state: table.state,
    created: table.created,
    gameMode: table.gameMode || 'bridge',
    practiceType: table.practice ? table.practice.specId : null,
    practiceLabel: table.practice ? Practice.practiceTypeLabel(table.practice.specId) : null,
    creatorPosition: table.creatorPosition || null,
    allowKibitzing: !!table.allowKibitzing,
    kibitzers: kibitzerNames(table),
    // Jakosetistä vain määrät, ei käsiä (ks. jaot.html).
    dealSet: dealSetSummary(table),
    lastDealBoard: lastDealRecord(table) ? lastDealRecord(table).board : null
  };
}

/**
 * Filter table players for client
 */
function filterTablePlayers(tablePlayers) {
  const filteredPlayers = {};
  
  for (const [position, player] of Object.entries(tablePlayers)) {
    if (player) {
      filteredPlayers[position] = {
        name: player.name,
        type: player.type
      };
    } else {
      filteredPlayers[position] = null;
    }
  }
  
  return filteredPlayers;
}

/**
 * Filter game state for client
 */
function filterGameState(gameState, position) {
  if (!gameState) return null;

  const filteredState = { ...gameState };

  // gameState.players is the table's own player map, with every player's
  // secret seat token and socket id -- send only names and types, like
  // filterTablePlayers() does everywhere else.
  if (filteredState.players) filteredState.players = filterTablePlayers(filteredState.players);

  // Remove hands info (sent separately, and only to their owner/dummy-viewers)
  delete filteredState.hands;
  // originalHands is solver-internal (double-dummy comparisons, robot card
  // play) and holds every player's true starting cards unmasked -- it must
  // never reach a client, or any player could read everyone else's hand.
  delete filteredState.originalHands;

  return filteredState;
}

/**
 * Cleanup old tables
 */
function cleanupProcess() {
  const now = Date.now();
  
  for (const [code, table] of tables.entries()) {
    if (now - table.lastActivity > MAX_IDLE_TIME) {
      sendToTablePlayers(table, {
        type: 'tableRemoved',
        message: 'Table closed due to inactivity'
      });
      
      for (const playerData of Object.values(table.players)) {
        if (playerData && playerData.id) {
          const player = players.get(playerData.id);
          if (player) {
            player.table = null;
            player.position = null;
          }
        }
      }
      for (const kibitzer of table.kibitzers ? table.kibitzers.values() : []) {
        const player = kibitzer.id ? players.get(kibitzer.id) : null;
        if (player && player.table === code) {
          player.table = null;
          player.kibitzer = false;
        }
      }

      deleteTable(table);
      console.log(`Table ${code} removed due to inactivity`);
    }
  }
}

/**
 * Format position name
 */
function positionName(position) {
  switch(position) {
    case 'north': return 'North';
    case 'east': return 'East';
    case 'south': return 'South';
    case 'west': return 'West';
    default: return position;
  }
}

/**
 * Format contract
 */
function formatContract(contract) {
  if (!contract) return "No contract";
  
  const level = contract.charAt(0);
  const suit = contract.charAt(1);
  let suitSymbol;
  
  switch(suit) {
    case 'C': suitSymbol = '♣'; break;
    case 'D': suitSymbol = '♦'; break;
    case 'H': suitSymbol = '♥'; break;
    case 'S': suitSymbol = '♠'; break;
    case 'N': suitSymbol = 'NT'; break;
    default: suitSymbol = suit;
  }
  
  let result = `${level}${suitSymbol}`;
  
  if (contract.includes('XX')) {
    result += ' XX';
  } else if (contract.includes('X')) {
    result += ' X';
  }
  
  return result;
}

// Start server
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`BridgeCircle Server running on port ${PORT}`);
  if (TEST_MODE) {
    console.log(`TEST MODE: delays ${FAST_DELAYS ? 'shortened' : 'normal'}, robot bidder ${robot.bidderMode()}, test tool at /testityokalu/`);
  }
  console.log('Features:');
  console.log('- Human players, with robots auto-filling empty seats at start');
  console.log('- Real-time multiplayer bridge');
  console.log('- Automatic dealing and scoring');
  console.log('- Table management and chat');
});