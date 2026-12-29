'use strict';
/**
 * Claim eli tikkien vaatiminen (ks. suunnitelmat/claim.html). Pelkät säännöt:
 * kuka ja milloin saa vaatia, vastausten yhdistäminen, tikkien täydennys ja
 * robottien päätökset double dummy -tuloksesta. Palvelin (server.js) hoitaa
 * viestit, ajastukset ja ratkaisijan kutsun.
 *
 * Vaatimus koskee aina pelinviejäpuolta: `tricks` on pelinviejäpuolen tikit
 * jäljellä olevista, loput saa puolustus. Vaatimus tehdään vain tikkien
 * välissä, joten jäljellä olevat tikit ovat aina kokonaisia.
 */

const SEATS = ['north', 'east', 'south', 'west'];
const MIN_REMAINING = 2;   // viimeinen tikki pelataan automaattisesti

function sideOf(position) {
  return position === 'north' || position === 'south' ? 'ns' : 'ew';
}

function otherSide(side) {
  return side === 'ns' ? 'ew' : 'ns';
}

/** Puolustajat pelinviejän vasemmalta alkaen. */
function defendersOf(declarer) {
  const i = SEATS.indexOf(declarer);
  return [SEATS[(i + 1) % 4], SEATS[(i + 3) % 4]];
}

function remainingTricks(gs) {
  return 13 - (gs.totalTricks || 0);
}

function declarerTricksSoFar(gs) {
  return gs.tricks[sideOf(gs.declarer)];
}

/**
 * Voiko vaatimuksen tehdä nyt. Palauttaa käyttäjälle näytettävän syyn tai
 * null. Kuka vaatii, tarkistetaan palvelimella (ohjaava paikka).
 */
function claimBlockedReason(gs) {
  if (!gs || gs.gamePhase !== 'play' || !gs.declarer) return 'You can claim only during the play.';
  if (gs.claim) return 'A claim is already in progress.';
  if (!gs.playedCards || gs.playedCards.length === 0) return 'You can claim after the opening lead.';
  if (gs.trickLocked || (gs.currentTrick && gs.currentTrick.length > 0)) {
    return 'You can claim when the trick is complete.';
  }
  if (remainingTricks(gs) < MIN_REMAINING) return 'The last trick is played automatically.';
  if (Number.isInteger(gs.claimBlockedAt) && gs.totalTricks <= gs.claimBlockedAt) {
    return 'Your claim was rejected. You can claim again after the next trick.';
  }
  return null;
}

/**
 * Uusi vaatimus. `claimant` on paikka, jonka pelaaja vaatii (pelinviejä tai
 * robottipelinviejää ohjaava lepääjä). Heittää virheen, jos tikkimäärä ei käy.
 */
function createClaim(gs, { claimant, tricks, byRobot = false, id }) {
  const remaining = remainingTricks(gs);
  if (!Number.isInteger(tricks) || tricks < 0 || tricks > remaining) {
    throw new Error(`Claim between 0 and ${remaining} tricks.`);
  }
  const responses = {};
  for (const position of defendersOf(gs.declarer)) responses[position] = null;
  return {
    id,
    claimant,
    declarer: gs.declarer,
    tricks,
    remaining,
    declarerTotal: declarerTricksSoFar(gs) + tricks,
    byRobot: !!byRobot,
    concession: tricks === 0,
    responses
  };
}

/**
 * Puolustajan vastaus. Palauttaa 'accepted' (kaikki hyväksyneet),
 * 'rejected' (yksikin hylkäsi) tai 'pending'.
 */
function recordResponse(claim, position, accept) {
  if (!(position in claim.responses)) throw new Error('Only a defender can answer the claim.');
  claim.responses[position] = !!accept;
  const answers = Object.values(claim.responses);
  if (answers.includes(false)) return 'rejected';
  if (answers.every(a => a === true)) return 'accepted';
  return 'pending';
}

/**
 * Hyväksytty vaatimus: tikit täydennetään, jolloin jako on valmis endGame()
 * -funktiolle. Kesken olevaa tikkiä ei ole, koska vaatimus tehdään vain
 * tikkien välissä.
 */
function applyClaim(gs, claim) {
  const declarerSide = sideOf(claim.declarer);
  gs.tricks[declarerSide] += claim.tricks;
  gs.tricks[otherSide(declarerSide)] += claim.remaining - claim.tricks;
  gs.totalTricks = 13;
  gs.currentTrick = [];
  gs.claim = null;
  gs.claimed = {
    claimant: claim.claimant,
    declarer: claim.declarer,
    tricks: claim.tricks,
    remaining: claim.remaining,
    byRobot: claim.byRobot,
    concession: claim.concession,
    atTrick: 13 - claim.remaining + 1
  };
  return gs.claimed;
}

/**
 * Pelinviejäpuolen tikit jäljellä olevista, kun `declaringTotal` on
 * ratkaisijan double dummy -tulos koko jaosta tästä kohdasta (jo saadut
 * tikit mukaan lukien).
 */
function remainingFromTotal(gs, declaringTotal) {
  return declaringTotal - declarerTricksSoFar(gs);
}

/**
 * Robottipuolustajan päätös: hyväksyy, jos pelinviejä saa vaaditut tikit
 * parhaalla pelillä kaikkea puolustusta vastaan. Ilman ratkaisijan tulosta
 * (null) hylkää, jotta peli jatkuu eikä jää jumiin.
 */
function robotAccepts(gs, claim, declaringTotal) {
  if (!Number.isInteger(declaringTotal)) return false;
  return remainingFromTotal(gs, declaringTotal) >= claim.tricks;
}

/**
 * Robottipelinviejän vaatimus tikin alussa. Kaikki loput tai luovutus milloin
 * tahansa; muuten double dummy -tulos (esim. 4 viidestä), kun jäljellä on
 * enintään ROBOT_CLAIM_MAX_REMAINING tikkiä, jotta puolustajat pääsevät
 * pelaamaan jaon alun. Vaatimus on aina oikein: puolustus ei saa parhaalla
 * pelilläkään enempää kuin robotti heille jättää. Palauttaa vaadittavat
 * tikit tai null.
 */
const ROBOT_CLAIM_MAX_REMAINING = 5;

function robotClaimTricks(gs, declaringTotal) {
  if (!Number.isInteger(declaringTotal)) return null;
  if (claimBlockedReason(gs) !== null || gs.robotClaimRejected) return null;
  const remaining = remainingTricks(gs);
  const own = remainingFromTotal(gs, declaringTotal);
  if (own < 0 || own > remaining) return null;
  if (own === remaining || own === 0) return own;
  if (remaining <= ROBOT_CLAIM_MAX_REMAINING) return own;
  return null;
}

module.exports = {
  MIN_REMAINING,
  ROBOT_CLAIM_MAX_REMAINING,
  sideOf,
  defendersOf,
  remainingTricks,
  declarerTricksSoFar,
  claimBlockedReason,
  createClaim,
  recordResponse,
  applyClaim,
  remainingFromTotal,
  robotAccepts,
  robotClaimTricks
};
