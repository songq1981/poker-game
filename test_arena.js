const PokerEngine = require('./engine');

class ArenaSandbox {
    constructor(numBots = 6, startChips = 10000, sbAmt = 10, bbAmt = 20) {
        this.numBots = numBots;
        this.startChips = startChips;
        this.sbAmt = sbAmt;
        this.bbAmt = bbAmt;
        this.gamesPlayed = 0;
        this.totalSteps = 0;

        // Create mock bots
        this.players = [];
        for (let i = 0; i < numBots; i++) {
            this.players.push({
                socketId: `bot_${i}`,
                id: i,
                name: `RL_Bot_${i}`,
                chips: startChips,
                initialChips: startChips,
                dbSyncChips: startChips,
                profit: 0,
                hand: [],
                folded: false,
                status: '',
                allIn: false,
                roundBet: 0,
                totalBet: 0,
                disconnected: false,
                isBot: true,
                style: ['Tight', 'Loose', 'Aggressive'][i % 3], // Mix of styles initially
                isWaiting: false
            });
        }

        // Initialize engine
        this.engine = new PokerEngine(
            this.players,
            (msg, type) => { /* SILENT LOGGER for max speed */ }, 
            () => { /* SILENT STATE BROADCAST */ },
            (kickedSocketId) => { /* Mock kick */ },
            (player, amount) => {
                // Auto rebuy silently
                player.dbSyncChips += amount;
            },
            () => {
                // onEndHand callback - signal that the hand is over
                this.handInProgress = false;
            }
        );

        // Override botTurn to remove arbitrary setTimeout delay
        this.overrideBotTurn();
        this.overrideTimer();
    }

    overrideTimer() {
        // Disable asynchronous timers completely to allow synchronous run loop
        this.engine.resetTurnTimer = function() {
            this.clearTurnTimer();
            if (this.stage === 'showdown' || this.stage === 'waiting') return;
            // Instantly execute the bot turn instead of setting a timeout
            const currentP = this.players[this.turnIndex];
            if (currentP && currentP.isBot) {
                this.botTurn(currentP);
            }
        };
    }

    overrideBotTurn() {
        this.engine.botTurn = function(p) {
            if (!p || !this.players.find(x => x.socketId === p.socketId)) return;
            try {
                // **HOOK POINT**: This is where we will inject the Q-Table lookup later
                const actData = this.getBotDecision(p); 
                
                const act = actData.action;
                const amt = actData.amt;
                if (act === 'raise') {
                    let t = amt;
                    if (t > p.chips + p.roundBet) t = p.chips + p.roundBet;
                    const minLegal = this.maxBet + Math.max(this.lastRaise, 20);
                    if (t < minLegal && t < p.chips + p.roundBet) this.act(p.socketId, 'call');
                    else this.act(p.socketId, 'raise', t);
                } else {
                    this.act(p.socketId, act);
                }
            } catch (err) {
                console.error("Bot strategy error:", err);
                this.act(p.socketId, 'fold');
            }
        };
    }

    playOneHand() {
        this.handInProgress = true;
        
        // startNextHand will internally trigger postBlind and then resetTurnTimer
        // Since we overrode resetTurnTimer to instantly call botTurn, the entire hand 
        // will resolve synchronously down the call stack!
        const started = this.engine.startNextHand(this.sbAmt, this.bbAmt);
        
        if (!started) {
            console.log("Failed to start hand. Checking player chips...");
            this.players.forEach(p => {
                if (p.chips < 1000) {
                    p.chips += 10000;
                    p.isWaiting = false;
                }
            });
            return false;
        }

        // Just a safety check to ensure it resolved
        if (this.handInProgress) {
            console.warn("Hand did not complete synchronously. This shouldn't happen.");
            // Force it to turn by turn if it somehow got stuck
            let safety = 1000;
            while(this.handInProgress && safety-- > 0) {
                const currentP = this.engine.players[this.engine.turnIndex];
                if(currentP) this.engine.botTurn(currentP);
            }
        }

        this.gamesPlayed++;
        return true;
    }

    runBenchmark(numHands) {
        console.log(`\n=== Starting Arena Benchmark (${numHands} hands) ===`);
        const startTime = Date.now();
        
        for (let i = 0; i < numHands; i++) {
            this.playOneHand();
        }
        
        const endTime = Date.now();
        const durationMs = endTime - startTime;
        const tps = (numHands / (durationMs / 1000)).toFixed(2);
        
        console.log(`Executed ${numHands} hands in ${durationMs}ms`);
        console.log(`Speed: ${tps} hands/sec`);

        // Print final status
        console.log("\n=== Final Bot Profits ===");
        this.players.forEach(p => {
            const netProfit = p.chips - p.initialChips;
            console.log(`${p.name} [${p.style}]: $${netProfit}`);
        });

        return { durationMs, tps };
    }
}

// If run directly
if (require.main === module) {
    const arena = new ArenaSandbox(6);
    arena.runBenchmark(10000);
}

module.exports = ArenaSandbox;
