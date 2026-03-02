const PokerEngine = require('../engine');

// Helper to create mock players
function createMockPlayers(count, chips = 1000) {
    let players = [];
    for (let i = 0; i < count; i++) {
        players.push({
            id: `p${i + 1}`,
            socketId: `socket_${i + 1}`,
            name: `Player ${i + 1}`,
            chips: chips,
            hand: [],
            folded: false,
            allIn: false,
            roundBet: 0,
            totalBet: 0,
            disconnected: false,
            isWaiting: false
        });
    }
    return players;
}

describe('PokerEngine Core Logic', () => {
    let engine;
    let players;
    let logMock;
    let broadcastStateMock;

    beforeEach(() => {
        players = createMockPlayers(3, 1000);
        logMock = jest.fn();
        broadcastStateMock = jest.fn();
        // Bypassing kickAFK logic for now
        engine = new PokerEngine(players, logMock, broadcastStateMock, jest.fn());
    });

    afterEach(() => {
        if (engine) engine.clearTurnTimer();
    });

    test('should initialize and push blinds correctly', () => {
        engine.startNextHand(10, 20); // SB 10, BB 20

        expect(engine.stage).toBe('preflop');
        expect(engine.maxBet).toBe(20);
        expect(engine.pot).toBe(30); // Pot immediately collects blinds

        // Initial dealer is 0, so nextDealerIdx finds 1 (p2).
        // Dealer: p2 (index 1), SB: p3 (index 2), BB: p1 (index 0)
        expect(engine.dealer).toBe(1);
        expect(engine.sb).toBe(2);
        expect(engine.bb).toBe(0);

        expect(players[2].roundBet).toBe(10); // SB
        expect(players[0].roundBet).toBe(20); // BB

        expect(players[2].chips).toBe(990);
        expect(players[0].chips).toBe(980);
    });

    test('should progress round to flop if all call/check', () => {
        engine.startNextHand(10, 20); // Dealer p2, SB p3, BB p1

        // Turn is UTG, which in 3-handed is Dealer (p2)
        expect(players[engine.turnIndex].id).toBe('p2');

        // p2 calls 20
        engine.act(players[1].socketId, 'call', 20);
        expect(players[1].roundBet).toBe(20);

        // Turn is p3 (SB)
        expect(players[engine.turnIndex].id).toBe('p3');
        engine.act(players[2].socketId, 'call', 20); // calls the remaining 10
        expect(players[2].roundBet).toBe(20);

        // Turn is p1 (BB)
        expect(players[engine.turnIndex].id).toBe('p1');
        engine.act(players[0].socketId, 'check');

        // Should progress to flop
        expect(engine.stage).toBe('flop');
        expect(engine.pot).toBe(60); // 3 * 20 
        expect(engine.comm.length).toBe(3);

        // Everyone should be reset for the new street
        players.forEach(p => {
            expect(p.roundBet).toBe(0);
            expect(p.acted).toBe(false);
        });
    });

    test('should award pot to last remaining player if everyone else folds', () => {
        engine.startNextHand(10, 20); // D: p2, SB: p3, BB: p1. Turn: p2

        // p2 folds
        engine.act(players[1].socketId, 'fold');
        expect(players[1].folded).toBe(true);

        // Turn is p3 (SB), they fold
        engine.act(players[2].socketId, 'fold');

        // Game should end, p1 (BB) wins the pot of 30 (10 SB + 20 BB)
        expect(engine.stage).toBe('showdown'); // CheckWinByFold resets stage 

        // BB had 1000 originally. Lost 20 for blind. Won 30 from pot. 1010
        expect(players[0].chips).toBe(1010);
    });

    test('should calculate side pots correctly for multiway all-ins', () => {
        players[1].chips = 100; // p2
        players[2].chips = 300; // p3
        players[0].chips = 500; // p1

        engine.startNextHand(10, 20); // D p2, SB p3, BB p1. Turn: p2

        // p2 (Dealer) goes all in for 100
        engine.act(players[1].socketId, 'raise', 100);

        // p3 (SB) goes all in for 300 (which is raising to 300 total)
        // Wait, sb already posted 10, so they raise an additional 290
        engine.act(players[2].socketId, 'raise', 300);

        // p1 (BB) calls the 300
        engine.act(players[0].socketId, 'call', 300);

        expect(engine.pot).toBe(700); // 100 + 300 + 300

        // Progress down to showdown manually by calling advance (or acting through all empty streets if auto-advances)
        // Since there is only 1 active non-allin player (P1) and 2 all-ins, the engine should fast forward
        expect(engine.stage).toBe('showdown');

        expect(engine.comm.length).toBe(5);

        const totalChips = players.reduce((sum, p) => sum + p.chips, 0);
        expect(totalChips).toBe(900); // the total chips in play preserves conservation of chips
    });

    test('should prevent raising more than available chips', () => {
        engine.startNextHand(10, 20); // D p2, SB p3, BB p1. Turn: p2 

        // p2 tries to raise 5000, but only has 1000
        engine.act(players[1].socketId, 'raise', 5000);

        // Engine caps the bet to 1000 (all-in)
        expect(players[1].allIn).toBe(true);
        expect(players[1].chips).toBe(0);
        expect(players[1].roundBet).toBe(1000);
    });
});
