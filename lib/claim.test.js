'use strict';
// Claim eli tikkien vaatiminen: säännöt (lib/claim.js) ja ratkaisijan tulos
// mistä tahansa pelin kohdasta (declaringTricksFromHere). Ks. suunnitelmat/claim.html.
const test = require('node:test');
const assert = require('node:assert');
const Claim = require('./claim');
const solver = require('./bridge_solver_wasm');
const { dealCards } = require('./deal');
const DdReview = require('../public/js/dd-review');

const SUITS = ['spades', 'hearts', 'diamonds', 'clubs'];
const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];

// Pelitila tikkien välissä: etelä pelinviejä, pohjoinen lepääjä.
function playState(overrides = {}) {
  return {
    gamePhase: 'play',
    declarer: 'south',
    dummy: 'north',
    playedCards: new Array(4 * 3).fill({}),
    currentTrick: [],
    trickLocked: false,
    totalTricks: 3,
    tricks: { ns: 2, ew: 1 },
    claim: null,
    ...overrides
  };
}

test('vaatimus vain pelivaiheessa, lähdön jälkeen ja tikkien välissä', () => {
  assert.strictEqual(Claim.claimBlockedReason(playState()), null);
  assert.match(Claim.claimBlockedReason(playState({ gamePhase: 'bidding' })), /only during the play/);
  assert.match(Claim.claimBlockedReason(playState({ playedCards: [], totalTricks: 0, tricks: { ns: 0, ew: 0 } })),
    /after the opening lead/);
  assert.match(Claim.claimBlockedReason(playState({ currentTrick: [{}] })), /trick is complete/);
  assert.match(Claim.claimBlockedReason(playState({ trickLocked: true })), /trick is complete/);
  assert.match(Claim.claimBlockedReason(playState({ totalTricks: 12, tricks: { ns: 8, ew: 4 } })), /last trick/);
  assert.match(Claim.claimBlockedReason(playState({ claim: {} })), /already in progress/);
});

test('hylkäyksen jälkeen uusi vaatimus vasta seuraavan tikin jälkeen', () => {
  assert.match(Claim.claimBlockedReason(playState({ claimBlockedAt: 3 })), /after the next trick/);
  assert.strictEqual(Claim.claimBlockedReason(playState({ claimBlockedAt: 2 })), null);
});

test('vaatimus koskee jäljellä olevia tikkejä ja puolustajat vastaavat', () => {
  const gs = playState();
  const claim = Claim.createClaim(gs, { claimant: 'south', tricks: 8, id: 1 });
  assert.strictEqual(claim.remaining, 10);
  assert.strictEqual(claim.declarerTotal, 10);
  assert.deepStrictEqual(Object.keys(claim.responses).sort(), ['east', 'west']);
  assert.strictEqual(claim.concession, false);
  assert.throws(() => Claim.createClaim(gs, { claimant: 'south', tricks: 11, id: 2 }));
  assert.throws(() => Claim.createClaim(gs, { claimant: 'south', tricks: -1, id: 2 }));
  assert.throws(() => Claim.createClaim(gs, { claimant: 'south', tricks: 1.5, id: 2 }));
  assert.strictEqual(Claim.createClaim(gs, { claimant: 'south', tricks: 0, id: 3 }).concession, true);

  assert.strictEqual(Claim.recordResponse(claim, 'west', true), 'pending');
  assert.strictEqual(Claim.recordResponse(claim, 'east', true), 'accepted');
  const other = Claim.createClaim(gs, { claimant: 'south', tricks: 8, id: 4 });
  assert.strictEqual(Claim.recordResponse(other, 'east', false), 'rejected');
  assert.throws(() => Claim.recordResponse(other, 'north', true));
});

test('hyväksytty vaatimus täydentää tikit 13:een', () => {
  const gs = playState();
  const claim = Claim.createClaim(gs, { claimant: 'south', tricks: 8, id: 1 });
  gs.claim = claim;
  const claimed = Claim.applyClaim(gs, claim);
  assert.deepStrictEqual(gs.tricks, { ns: 10, ew: 3 });
  assert.strictEqual(gs.totalTricks, 13);
  assert.strictEqual(gs.claim, null);
  assert.strictEqual(claimed.tricks, 8);
  assert.strictEqual(claimed.atTrick, 4);

  const ew = playState({ declarer: 'west', dummy: 'east' });
  Claim.applyClaim(ew, Claim.createClaim(ew, { claimant: 'west', tricks: 4, id: 2 }));
  assert.deepStrictEqual(ew.tricks, { ns: 8, ew: 5 });
});

test('robottipuolustaja hyväksyy vain, jos tikit saa parhaalla pelillä', () => {
  const gs = playState();   // pelinviejäpuolella 2 tikkiä
  const claim = Claim.createClaim(gs, { claimant: 'south', tricks: 7, id: 1 });
  assert.strictEqual(Claim.robotAccepts(gs, claim, 9), true);    // 7 jäljellä
  assert.strictEqual(Claim.robotAccepts(gs, claim, 10), true);
  assert.strictEqual(Claim.robotAccepts(gs, claim, 8), false);
  assert.strictEqual(Claim.robotAccepts(gs, claim, null), false);
});

test('robottipelinviejä: kaikki tai ei mitään aina, muuten vasta 5 tikin kohdalla', () => {
  const gs = playState();   // 10 jäljellä, pelinviejäpuolella 2
  assert.strictEqual(Claim.robotClaimTricks(gs, 12), 10);
  assert.strictEqual(Claim.robotClaimTricks(gs, 2), 0);
  assert.strictEqual(Claim.robotClaimTricks(gs, 9), null);   // 7 kymmenestä: liian aikaisin

  // 5 jäljellä (8 tikkiä pelattu), pelinviejäpuolella 6: tulos 10 = 4 viidestä.
  const late = playState({ totalTricks: 8, tricks: { ns: 6, ew: 2 }, playedCards: new Array(32).fill({}) });
  assert.strictEqual(Claim.robotClaimTricks(late, 10), 4);
  assert.strictEqual(Claim.robotClaimTricks(late, 7), 1);
  // 6 jäljellä: vielä ei.
  const six = playState({ totalTricks: 7, tricks: { ns: 5, ew: 2 }, playedCards: new Array(28).fill({}) });
  assert.strictEqual(Claim.robotClaimTricks(six, 9), null);
  assert.strictEqual(Claim.robotClaimTricks(six, 11), 6);
  assert.strictEqual(Claim.robotClaimTricks(gs, undefined), null);
  assert.strictEqual(Claim.robotClaimTricks(playState({ robotClaimRejected: true }), 12), null);
  assert.strictEqual(Claim.robotClaimTricks(playState({ currentTrick: [{}] }), 12), null);
});

// Jako, jossa etelällä on kaikki padat, pohjoisella hertat, idällä ruudut ja
// lännellä ristit. Patavaltissa etelä saa kaikki tikit, sangessa ei yhtään.
function suitDeal() {
  const hands = {};
  const owner = { south: 'spades', north: 'hearts', east: 'diamonds', west: 'clubs' };
  for (const [position, suit] of Object.entries(owner)) {
    hands[position] = { spades: [], hearts: [], diamonds: [], clubs: [] };
    hands[position][suit] = RANKS.slice();
  }
  return hands;
}

function allCards(hand) {
  const cards = [];
  for (const suit of SUITS) for (const card of hand[suit] || []) cards.push({ suit, card });
  return cards;
}

test('ratkaisija: kaikki tikit valttina, ei yhtään sangessa', async () => {
  const hands = suitDeal();
  const args = { hands, declarer: 'south', leader: 'west', playedCards: [], legalCards: allCards(hands.west) };
  assert.strictEqual(await solver.declaringTricksFromHere({ ...args, trump: 'spades' }), 13);
  assert.strictEqual(await solver.declaringTricksFromHere({ ...args, trump: null }), 0);
});

test('ratkaisija: tulos tikkien välissä vastaa optimaalista linjaa', async () => {
  for (let round = 0; round < 3; round++) {
    const hands = dealCards();
    const trump = 'hearts';
    const line = await solver.optimalLine({ hands, trump, declarer: 'south', leader: 'west', auction: [] });
    const tricks = DdReview.buildTricks(line.plays, trump, 'south');
    for (const t of [1, 4, 8, 11]) {
      const played = line.plays.slice(0, t * 4);
      const remaining = JSON.parse(JSON.stringify(hands));
      for (const p of played) remaining[p.player][p.suit] = remaining[p.player][p.suit].filter(c => c !== p.card);
      const mover = tricks[t - 1].winner;
      const total = await solver.declaringTricksFromHere({
        hands, trump, declarer: 'south', leader: 'west', playedCards: played, legalCards: allCards(remaining[mover])
      });
      assert.strictEqual(total, line.declaringTricks, `jako ${round}, tikin ${t} jälkeen`);
    }
  }
});

test('ratkaisija: tyhjä korttilista antaa null', async () => {
  assert.strictEqual(await solver.declaringTricksFromHere({
    hands: suitDeal(), trump: null, declarer: 'south', leader: 'west', playedCards: [], legalCards: []
  }), null);
});
