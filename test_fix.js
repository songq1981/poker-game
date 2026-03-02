// Test script for engine.js
const PokerEngine = require('./engine');

const players = [
    { socketId: 'p1', name: 'SB', chips: 1000, connected: true },
    { socketId: 'p2', name: 'BB', chips: 1000, connected: true },
    { socketId: 'p3', name: 'UTG', chips: 1000, connected: true },
    { socketId: 'p4', name: 'D', chips: 1000, connected: true }
];

const logger = (msg) => console.log(`[LOG] ${msg}`);
const engine = new PokerEngine(players, logger, () => { }, () => { });

// Setup
engine.startNextHand(10, 20); // SB=10, BB=20

console.log(`\n--- Preflop Starts ---`);
console.log(`Stage: ${engine.stage}`);
console.log(`Turn is: ${players[engine.turnIndex].name}`); // should be UTG

// 1. UTG raises to 40
console.log(`\n>>> UTG Raises to 40`);
engine.act('p3', 'raise', 40);
console.log(`Turn is: ${players[engine.turnIndex].name}`); // should be D

// 2. D reraises to 80
console.log(`\n>>> D Raises to 80`);
engine.act('p4', 'raise', 80);
console.log(`Turn is: ${players[engine.turnIndex].name}`); // should be SB

// 3. SB reraises to 160
console.log(`\n>>> SB Raises to 160`);
engine.act('p1', 'raise', 160);
console.log(`Turn is: ${players[engine.turnIndex].name}`); // should be BB

// 4. BB calls 160
console.log(`\n>>> BB Calls 160`);
engine.act('p2', 'call'); // amount doesn't matter for call, deducts automatically
console.log(`Turn is: ${players[engine.turnIndex].name}`); // should be UTG

// 5. UTG calls 160
console.log(`\n>>> UTG Calls 160`);
engine.act('p3', 'call');
console.log(`Turn is: ${players[engine.turnIndex].name}`); // should be D

// 6. D calls 160
console.log(`\n>>> D Calls 160`);
engine.act('p4', 'call');

// AT THIS POINT, preflop betting round should end!
console.log(`\n--- Check Stage After Everyone Called ---`);
console.log(`Stage: ${engine.stage}`);
if (engine.stage === 'flop') {
    console.log(`SUCCESS! Advanced to flop.`);
    console.log(`Turn is: ${players[engine.turnIndex].name}`); // should be SB
} else {
    console.log(`FAILED! Stuck in ${engine.stage}.`);
    console.log(`Turn is: ${players[engine.turnIndex].name}`);
}

process.exit(0);
