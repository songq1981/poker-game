const fs = require('fs');
const ArenaSandbox = require('./test_arena');
const RLFeatureExtractor = require('./rl_features');

const Q_TABLE_FILE = './q_table.json';

class QLearningTrainer {
    constructor(numBots = 6, alpha = 0.1, gamma = 0.9) {
        this.arena = new ArenaSandbox(numBots);
        this.alpha = alpha;   // Learning Rate
        this.gamma = gamma;   // Discount Factor
        this.epsilon = 1.0;   // Exploration Rate, starts at 100%
        
        // This holds the State-Action History for each bot in the current episode (hand)
        // Format: bot.id -> [{ state: '...', actionIndex: 2 }, ...]
        this.episodeHistory = {}; 
        
        this.loadQTable();
        this.interceptBotDecisions();
    }

    loadQTable() {
        if (fs.existsSync(Q_TABLE_FILE)) {
            this.qTable = JSON.parse(fs.readFileSync(Q_TABLE_FILE, 'utf8'));
            console.log(`Loaded existing Q-Table with ${Object.keys(this.qTable).length} states.`);
        } else {
            this.qTable = {}; // Map of state_string -> array [Q(A0), Q(A1), Q(A2), Q(A3), Q(A4)]
            console.log(`Initialized fresh Q-Table.`);
        }
    }

    saveQTable() {
        fs.writeFileSync(Q_TABLE_FILE, JSON.stringify(this.qTable, null, 2));
    }

    getQValues(stateStr) {
        if (!this.qTable[stateStr]) {
            // Initialize with 0 for the 5 possible actions
            this.qTable[stateStr] = [0, 0, 0, 0, 0];
        }
        return this.qTable[stateStr];
    }

    chooseActionEpsilonGreedy(stateStr) {
        // EXPLORE
        if (Math.random() < this.epsilon) {
            return Math.floor(Math.random() * 5); // Random action 0-4
        }
        // EXPLOIT
        const qVals = this.getQValues(stateStr);
        let maxVal = -Infinity;
        let bestActions = [];
        
        for (let i = 0; i < 5; i++) {
            if (qVals[i] > maxVal) {
                maxVal = qVals[i];
                bestActions = [i];
            } else if (qVals[i] === maxVal) {
                bestActions.push(i);
            }
        }
        // Break ties randomly
        return bestActions[Math.floor(Math.random() * bestActions.length)];
    }

    interceptBotDecisions() {
        // We override the sandbox's bot execution to use our Q-Learning Logic
        this.arena.engine.botTurn = (p) => {
            if (!p || !this.arena.players.find(x => x.socketId === p.socketId)) return;
            try {
                // 1. EXTRACT STATE
                const stateStr = RLFeatureExtractor.extractState(this.arena.engine, p);
                
                // 2. CHOOSE ACTION (Epsilon Greedy)
                const actionIndex = this.chooseActionEpsilonGreedy(stateStr);
                
                // 3. RECORD HISTORY FOR LATER UPDATE
                if (!this.episodeHistory[p.id]) this.episodeHistory[p.id] = [];
                this.episodeHistory[p.id].push({ state: stateStr, actionIndex: actionIndex });

                // 4. DECODE INTENT TO ACTUAL ENGINE ACTION
                const decodedAct = RLFeatureExtractor.decodeAction(actionIndex, this.arena.engine, p);
                const act = decodedAct.action;
                const amt = decodedAct.amt;

                // Execute in Engine (Safeguards from Arena)
                if (act === 'raise') {
                    let t = amt;
                    if (t > p.chips + p.roundBet) t = p.chips + p.roundBet;
                    const minLegal = this.arena.engine.maxBet + Math.max(this.arena.engine.lastRaise, 20);
                    if (t < minLegal && t < p.chips + p.roundBet) this.arena.engine.act(p.socketId, 'call');
                    else this.arena.engine.act(p.socketId, 'raise', t);
                } else {
                    this.arena.engine.act(p.socketId, act);
                }
            } catch (err) {
                console.error("Bot strategy error:", err);
                this.arena.engine.act(p.socketId, 'fold');
            }
        };
    }

    updateQTableBackwards(botId, finalProfit) {
        const history = this.episodeHistory[botId] || [];
        if (history.length === 0) return;

        // Backward update: Q(S,A) <- Q(S,A) + alpha * [R + gamma * max(Q(S')) - Q(S,A)]
        // The only reward is at the very end of the hand (the finalProfit). Intermediate rewards are 0.
        
        let nextMaxQ = 0; // Value of terminal state is 0 because the hand is over

        for (let i = history.length - 1; i >= 0; i--) {
            const step = history[i];
            const qVals = this.getQValues(step.state);
            
            // Only the LAST action gets the immediate reward; previous actions get 0 + discounted future reward
            const reward = (i === history.length - 1) ? finalProfit : 0; 

            const oldQ = qVals[step.actionIndex];
            const newQ = oldQ + this.alpha * (reward + this.gamma * nextMaxQ - oldQ);
            
            // Update table
            this.qTable[step.state][step.actionIndex] = newQ;
            
            // Update nextMaxQ for the previous step in the loop
            nextMaxQ = Math.max(...this.qTable[step.state]);
        }
    }

    train(episodes = 10000) {
        console.log(`=== Starting Q-Learning Training for ${episodes} hands ===`);
        const startTime = Date.now();
        
        const minEpsilon = 0.05;
        const decayRate = 0.9995; // Decay epsilon per episode

        let prints = 0;

        for (let e = 1; e <= episodes; e++) {
            // Snapshot chips before hand to calc profit later
            const preHandChips = {};
            this.arena.players.forEach(p => preHandChips[p.id] = p.chips);

            // Clear history for new hand
            this.episodeHistory = {};

            // Play one fast hand
            this.arena.playOneHand();

            // Calculate profit and update Q-Table for each bot
            this.arena.players.forEach(p => {
                const profit = p.chips - preHandChips[p.id];
                this.updateQTableBackwards(p.id, profit);
            });

            // Decay epsilon
            if (this.epsilon > minEpsilon) {
                this.epsilon *= decayRate;
            }

            // Progress Log
            if (e % Math.floor(episodes / 10) === 0) {
                console.log(`Hand ${e}/${episodes} | Epsilon: ${this.epsilon.toFixed(4)} | Q-States: ${Object.keys(this.qTable).length}`);
            }
        }

        const endTime = Date.now();
        
        console.log(`\n=== Training Complete in ${endTime - startTime}ms ===`);
        this.saveQTable();
        console.log(`Saved Q-Table to ${Q_TABLE_FILE}`);
    }
}

// Run training if executed directly
if (require.main === module) {
    const trainer = new QLearningTrainer();
    // 5 Million Hands Brute Force for SPR Expanded Q-Table
    trainer.train(5000000);
}

module.exports = QLearningTrainer;
