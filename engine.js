const SUITS = ['♠', '♥', '♣', '♦'];
const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];

class Card {
    constructor(r, s) { this.r = r; this.s = s; this.rank = RANKS[r]; this.suit = SUITS[s]; this.val = r + 2; this.color = (s === 1 || s === 3) ? 'red' : 'black'; }
}

class Deck {
    constructor() { this.reset(); }
    reset() { this.cards = []; for (let s = 0; s < 4; s++)for (let r = 0; r < 13; r++)this.cards.push(new Card(r, s)); this.shuffle(); }
    shuffle() { this.cards.sort(() => Math.random() - 0.5); }
    deal() { return this.cards.pop(); }
}

const fs = require("fs");
const RLFeatureExtractor = require("./rl_features");

class PokerEngine {
    static GLOBAL_Q_TABLE = null;
    static GLOBAL_Q_TABLE_DIRTY = false;

    static loadQTable() {
        try {
            if (fs.existsSync("./q_table.json")) {
                PokerEngine.GLOBAL_Q_TABLE = JSON.parse(fs.readFileSync("./q_table.json", "utf8"));
                console.log(`[PokerEngine] RL Q-Table Loaded with ${Object.keys(PokerEngine.GLOBAL_Q_TABLE).length} states.`);
            }
        } catch (e) {
            console.error("[PokerEngine] Could not load Q-Table, falling back to heuristic bots.", e);
        }
    }

    constructor(playersArr, logger, broadcastStateCallback, onKickAFK, onRebuy, onEndHand) {
        this.deck = new Deck();
        this.players = playersArr; // Reference to the room's players array
        this.onKickAFK = onKickAFK;
        this.onRebuy = onRebuy;
        this.onEndHand = onEndHand;
        this.pot = 0; this.comm = [];
        this.dealer = 0; this.sb = 0; this.bb = 0; this.turnIndex = 0;
        this.stage = 'waiting';
        this.maxBet = 0; this.lastRaise = 20; this.lastRaiser = -1;
        this.raisesInRound = 0;
        this.message = "Waiting to start...";
        this.log = logger;
        this.broadcastState = broadcastStateCallback;
        this.turnTimer = null;
        this.timeRemaining = 0;
        this.turnDuration = 60; // 60 seconds auto-fold

        // RL Online Learning properties
        this.rlHistory = {}; // bot.id -> [{state: '...', actionIndex: 2}]
        this.alpha = 0.05; // lower learning rate for live games
        this.gamma = 0.9;
    }

    startNextHand(sbAmt, bbAmt) {
        this.clearTurnTimer();
        this.rlHistory = {}; // clear history for the new hand
        this.deck.reset(); this.pot = 0; this.comm = []; this.maxBet = 0;
        this.stage = 'preflop'; this.lastRaise = bbAmt; this.raisesInRound = 0;

        // Reset player states, mark disconnected or waiting as folded
        let activeIndices = [];
        this.players.forEach((p, i) => {
            p.hand = [];
            p.acted = false;
            p.handProfit = undefined;
            p.txt = undefined;
            p.sv = undefined;

            // Auto-rebuy logic for bots and humans (if < 1000, add 10,000)
            if (p.chips < 1000 && !p.disconnected) {
                const amount = 10000;
                p.chips += amount;
                this.log(`${p.name} 筹码偏低，系统自动充值 $10,000。`, 'normal');
                if (p.initialChips !== undefined) p.initialChips += amount; // Track for profit calc
                if (this.onRebuy) this.onRebuy(p, amount);
            }

            // Clear isWaiting since we are starting a new hand, but only if they have chips
            if (p.chips > 0 && !p.disconnected) {
                p.isWaiting = false;
            }

            if (p.disconnected || p.chips <= 0 || p.isWaiting) {
                p.folded = true;
                if (p.chips <= 0 && !p.disconnected) {
                    p.isWaiting = true; // Stay in waiting state so they can claim chips from the UI
                    p.status = '破产待领筹码';
                } else if (!p.disconnected) {
                    p.status = '等待下一局';
                } else {
                    p.status = 'Left';
                }
                p.allIn = false;
                p.roundBet = 0; p.totalBet = 0;
            } else {
                p.folded = false;
                p.allIn = false;
                p.roundBet = 0; p.totalBet = 0;
                p.status = '';
                activeIndices.push(i);
                p.hand = [this.deck.deal(), this.deck.deal()];
            }
        });

        if (activeIndices.length < 2) {
            this.stage = 'waiting';
            this.message = "玩家人数不足，无法开始。";

            // Clean up players for waiting state since start failed
            this.players.forEach(p => {
                p.hand = [];
                p.roundBet = 0;
                p.totalBet = 0;
                p.folded = false;
                p.status = '等待玩家加入...';
                p.isWaiting = true;
            });
            return false;
        }

        // Determine Button, SB, BB among active players
        let nextDealerIdx = activeIndices.findIndex(idx => idx > this.dealer);
        if (nextDealerIdx === -1) nextDealerIdx = 0;
        this.dealer = activeIndices[nextDealerIdx];

        let sbIdx = (nextDealerIdx + 1) % activeIndices.length;
        let bbIdx = (nextDealerIdx + 2) % activeIndices.length;
        let utgIdx = (nextDealerIdx + 3) % activeIndices.length;

        if (activeIndices.length === 2) {
            sbIdx = nextDealerIdx;
            bbIdx = (nextDealerIdx + 1) % activeIndices.length;
            utgIdx = sbIdx;
        }

        this.sb = activeIndices[sbIdx];
        this.bb = activeIndices[bbIdx];
        this.turnIndex = activeIndices[utgIdx];
        this.lastRaiser = this.bb;

        this.postBlind(this.sb, sbAmt);
        this.postBlind(this.bb, bbAmt);

        this.message = "翻牌前: 等待行动";
        this.log("--- NEW HAND ---", "turn");

        if (this.broadcastState) this.broadcastState();

        this.resetTurnTimer();
        return true;
    }

    resetTurnTimer() {
        this.clearTurnTimer();
        if (this.stage === 'showdown' || this.stage === 'waiting') return;

        this.timeRemaining = this.turnDuration;

        // Check if current player is a bot
        const p = this.players[this.turnIndex];
        if (p && p.isBot) {
            const delay = 1000 + Math.random() * 2000;
            setTimeout(() => {
                const currentP = this.players[this.turnIndex];
                if (this.stage === 'showdown' || !currentP || currentP.socketId !== p.socketId) return;
                this.botTurn(currentP);
            }, delay);
            return;
        }

        this.turnTimer = setInterval(() => {
            this.timeRemaining--;
            if (this.timeRemaining <= 0) {
                this.clearTurnTimer();
                const p = this.players[this.turnIndex];
                if (p) {
                    this.log(`${p.name} 超时未行动，已自动弃牌。`, 'err');
                    this.act(p.socketId, 'fold', 0, true);
                    if (this.broadcastState) this.broadcastState();
                }
            }
        }, 1000);
    }

    clearTurnTimer() {
        if (this.turnTimer) {
            clearInterval(this.turnTimer);
            this.turnTimer = null;
        }
        this.timeRemaining = 0;
    }

    extendTimer(socketId) {
        const p = this.players[this.turnIndex];
        if (!p || p.socketId !== socketId || p.isBot) return false;

        if (this.turnTimer && this.timeRemaining < 300) {
            this.timeRemaining = 300; // 5 minutes
            this.log(`${p.name} 使用了思考时间，倒计时重置为 5 分钟。`);
            return true;
        }
        return false;
    }

    postBlind(i, amt) {
        const p = this.players[i]; const b = Math.min(p.chips, amt);
        p.chips -= b; p.roundBet += b; p.totalBet += b; this.pot += b;
        if (p.roundBet > this.maxBet) this.maxBet = p.roundBet;
        if (p.chips === 0) p.allIn = true;
    }

    act(socketId, type, amt = 0, isTimeout = false) {
        const p = this.players[this.turnIndex];
        if (!p || p.socketId !== socketId) return;

        if (isTimeout) {
            p.timeoutCount = (p.timeoutCount || 0) + 1;
            if (p.timeoutCount >= 2 && this.onKickAFK) {
                this.onKickAFK(p.socketId);
            }
        } else {
            p.timeoutCount = 0;
        }

        p.acted = true;

        const call = this.maxBet - p.roundBet; let real = 0; let txt = "";

        if (type === 'fold') { p.folded = true; p.status = 'Fold'; txt = "选择弃牌"; }
        else if (type === 'check') { p.status = 'Check'; txt = "选择过牌"; }
        else if (type === 'call') {
            real = Math.min(p.chips, call); p.status = 'Call'; txt = `跟注 $${real}`;
        }
        else if (type === 'raise') {
            const cost = amt - p.roundBet;
            real = Math.min(p.chips, cost);
            if (real + p.roundBet > this.maxBet) {
                this.lastRaise = (real + p.roundBet) - this.maxBet;
                this.maxBet = real + p.roundBet;
                this.lastRaiser = this.turnIndex;
                this.raisesInRound++;
                if (real === p.chips) {
                    p.status = 'All-In';
                    txt = `全下加注到 $${this.maxBet} (AI)`;
                } else {
                    p.status = 'Raise';
                    txt = `加注到 $${this.maxBet}`;
                }
            } else { p.status = 'All-In'; txt = `全下跟注 $${real} (AI)`; }
        }

        p.chips -= real; p.roundBet += real; p.totalBet += real; this.pot += real;
        if (p.chips === 0 && real > 0) p.allIn = true;
        this.log(`${p.name} ${txt}`);

        this.advTurn();
    }

    checkWinByFold() {
        if (this.stage === 'showdown' || this.stage === 'waiting') return true;

        const unFolded = this.players.filter(p => !p.folded);
        if (unFolded.length === 1) {
            this.stage = 'showdown';
            unFolded[0].chips += this.pot;

            this.players.forEach(p => {
                let wonAmount = (p.id === unFolded[0].id) ? this.pot : 0;
                p.handProfit = wonAmount - p.totalBet;
            });

            this.message = `${unFolded[0].name} 赢得了 $${this.pot} (其他玩家全部弃牌)`;
            this.log(this.message, "win");
            this.clearTurnTimer();
            if (this.onEndHand) {
                this.onEndHand();
            }
            return true;
        }
        return false;
    }

    removePlayer(socketId) {
        const idx = this.players.findIndex(p => p.socketId === socketId);
        if (idx === -1) return;

        const isCurrentTurn = (this.turnIndex === idx);

        this.players.splice(idx, 1);

        if (this.dealer > idx) this.dealer--;
        else if (this.dealer === idx) this.dealer = 0;

        if (this.sb > idx) this.sb--;
        if (this.bb > idx) this.bb--;

        if (this.lastRaiser > idx) this.lastRaiser--;
        else if (this.lastRaiser === idx) this.lastRaiser = -1;

        if (this.turnIndex > idx) this.turnIndex--;

        if (this.players.length > 0 && this.turnIndex >= this.players.length) {
            this.turnIndex = 0;
        }

        if (isCurrentTurn) {
            // Re-evaluate win condition and advance the turn immediately 
            // since the player whose turn it was just evaporated.
            if (!this.checkWinByFold()) {
                // Because we removed the player at turnIndex, the *new* player at turnIndex 
                // is effectively the "next" player. However, advTurn looks at findNextActivePlayer.
                // We need to step the turnIndex back one so findNextActivePlayer finds the right guy.
                this.turnIndex--;
                if (this.turnIndex < 0) this.turnIndex = this.players.length - 1;
                this.advTurn();
            }
        }
    }

    findNextActivePlayer(startIndex) {
        if (this.players.length === 0) return 0;
        let n = (startIndex + 1) % this.players.length;
        let startN = n;
        while (this.players[n] && (this.players[n].folded || this.players[n].allIn)) {
            n = (n + 1) % this.players.length;
            if (n === startN || n === startIndex) break; // looped
        }
        return n;
    }

    advTurn() {
        this.clearTurnTimer();
        if (this.checkWinByFold()) return;

        let activeCount = this.players.filter(p => !p.folded && !p.allIn).length;
        if (activeCount === 0 && this.players.filter(p => !p.folded).length > 1) { this.advStage(); return; }

        let nextIdx = this.findNextActivePlayer(this.turnIndex);

        // Check if betting round is over correctly using state
        const active = this.players.filter(p => !p.folded && !p.allIn);
        let isRoundOver = false;

        if (active.length === 0) {
            isRoundOver = true;
        } else if (active.length === 1) {
            if (active[0].roundBet >= this.maxBet) isRoundOver = true;
        } else {
            const unacted = active.filter(p => !p.acted || p.roundBet < this.maxBet);
            if (unacted.length === 0) isRoundOver = true;
        }

        if (isRoundOver) {
            this.advStage();
            return;
        }

        this.turnIndex = nextIdx;
        this.resetTurnTimer();
    }

    advStage() {
        this.players.forEach(p => {
            p.roundBet = 0;
            p.acted = false;
        });
        this.maxBet = 0; this.raisesInRound = 0;

        let nextToAct = this.findNextActivePlayer(this.dealer);
        this.lastRaiser = nextToAct;
        this.turnIndex = nextToAct;

        if (this.stage === 'preflop') {
            this.stage = 'flop';
            this.comm = [this.deck.deal(), this.deck.deal(), this.deck.deal()];
            this.message = "翻牌圈";
            this.log(`FLOP: ${this.comm.map(c => c.rank + c.suit).join(' ')}`, 'turn');
        }
        else if (this.stage === 'flop') {
            this.stage = 'turn';
            const c = this.deck.deal();
            this.comm.push(c);
            this.message = "转牌圈";
            this.log(`TURN: ${c.rank + c.suit}`, 'turn');
        }
        else if (this.stage === 'turn') {
            this.stage = 'river';
            const c = this.deck.deal();
            this.comm.push(c);
            this.message = "河牌圈";
            this.log(`RIVER: ${c.rank + c.suit}`, 'turn');
        }
        else if (this.stage === 'river') {
            this.showdown();
            return;
        }

        const activeCount = this.players.filter(p => !p.folded && !p.allIn).length;
        if (activeCount <= 1 && this.players.filter(p => !p.folded).length > 1) {
            this.advStage();
            return;
        }

        this.resetTurnTimer();
    }

    // --- BOT STRATEGY LOGIC ---
    roundToSB(amount) {
        const sbValue = 10;
        return Math.round(amount / sbValue) * sbValue;
    }

    getPreFlopTier(hand) {
        const c = hand.map(card => card.val).sort((a, b) => b - a);
        const v1 = c[0], v2 = c[1];
        const isPair = (v1 === v2);
        const isSuited = (hand[0].suit === hand[1].suit);
        const isConnector = (v1 - v2 === 1);
        const isGapper = (v1 - v2 <= 3);

        if (isPair && v1 >= 12) return 1;
        if (isSuited && v1 === 14 && v2 === 13) return 1;
        if (v1 === 14 && v2 === 13) return 1;

        if (isPair && v1 >= 10) return 2;
        if (v1 === 14 && v2 === 12) return 2;
        if (isSuited && v1 === 14 && v2 >= 11) return 2;
        if (isSuited && v1 === 13 && v2 === 12) return 2;

        if (isPair) return 3;
        if (v1 >= 10 && v2 >= 9) return 3;
        if (isSuited && v1 === 14) return 3;
        if (isSuited && isConnector && v2 >= 4) return 3;

        if (isSuited && isGapper) return 4;
        if (isConnector && v2 >= 6) return 4;
        if (v1 === 14) return 4;

        return 5;
    }

    isWetBoard() {
        if (this.comm.length < 3) return false;
        const suits = {};
        this.comm.forEach(c => suits[c.suit] = (suits[c.suit] || 0) + 1);
        return Object.values(suits).some(c => c >= 3);
    }

    checkDraw(h, c) {
        if (!h || !c) return 0;
        const a = [...h, ...c], s = {};
        a.forEach(x => { if (x && x.suit) s[x.suit] = (s[x.suit] || 0) + 1; });
        return Object.values(s).some(v => v === 4) ? 20 : 0;
    }

    getBotDecision(p) {
        const call = this.maxBet - p.roundBet;
        const check = (call === 0);
        const activeCount = this.players.filter(pl => !pl.folded).length;
        const isLatePos = ((p.id - this.dealer + this.players.length) % this.players.length) >= this.players.length - 2;

        if (this.stage === 'preflop') {
            const tier = this.getPreFlopTier(p.hand);
            const aggression = this.raisesInRound;
            const r = Math.random();

            if (aggression === 0) {
                if (check) return { action: 'check', amt: 0 };
                if (p.style === 'Loose' || isLatePos) {
                    if (tier <= 4) return { action: 'raise', amt: this.roundToSB(this.maxBet * 3) };
                    if (r > 0.8) return { action: 'raise', amt: this.roundToSB(this.maxBet * 3) };
                } else {
                    if (tier <= 3) return { action: 'raise', amt: this.roundToSB(this.maxBet * 3) };
                }
                if (tier === 4 && p.style !== 'Tight') return { action: 'call', amt: 0 };
                return { action: 'fold', amt: 0 };
            }
            if (aggression === 1) {
                if (tier === 1) return { action: 'raise', amt: this.roundToSB(this.maxBet * 3.5) };
                if (p.style === 'Aggressive' && tier <= 2) return { action: 'raise', amt: this.roundToSB(this.maxBet * 3.5) };
                if (tier <= 3) return { action: 'call', amt: 0 };
                if (p.style === 'Loose' && tier <= 4) return { action: 'call', amt: 0 };
                return { action: 'fold', amt: 0 };
            }
            if (aggression >= 2) {
                if (tier === 1) {
                    let fourBet = this.maxBet * 2.5;
                    if (fourBet > p.chips * 0.4) return { action: 'raise', amt: this.roundToSB(p.chips + p.roundBet) };
                    else return { action: 'raise', amt: this.roundToSB(fourBet) };
                }
                if (tier <= 2) return { action: 'call', amt: 0 };
                if (tier === 3 && p.style !== 'Tight') return { action: 'call', amt: 0 };
                if (tier === 4 && p.style === 'Loose') return { action: 'call', amt: 0 };
                return { action: 'fold', amt: 0 };
            }
        }

        let strength = 0;
        const boardCopy = [...this.comm];
        const boardScore = this.evalFull(boardCopy).v;
        const boardVals = this.comm.map(c => c.val);
        const isBoardPaired = new Set(boardVals).size < boardVals.length;

        const myHandCopy = [...p.hand, ...this.comm];
        const myScoreObj = this.evalFull(myHandCopy);
        const myScore = myScoreObj.v;

        let base = 0;
        if (myScore > 60000000000) base = 100;
        else if (myScore > 30000000000) base = 95;
        else if (myScore > 20000000000) {
            if (isBoardPaired) {
                const p1 = Math.floor((myScore % 10000000000) / 100000000);
                const p2 = Math.floor((myScore % 100000000) / 1000000);
                const counts = {}; boardVals.forEach(v => counts[v] = (counts[v] || 0) + 1);
                const boardPairVal = parseInt(Object.keys(counts).find(k => counts[k] >= 2) || 0);
                if (p1 > boardPairVal && p2 > boardPairVal) base = 85;
                else if (p1 > boardPairVal && p2 === boardPairVal) base = 70;
                else base = 45;
            } else base = 80;
        }
        else if (myScore > 10000000000) {
            if (myScore <= boardScore * 1.05) base = 5;
            else {
                const pairRank = Math.floor((myScore % 10000000000) / 100000000);
                const boardHigh = Math.max(...this.comm.map(c => c.val));
                base = (pairRank >= boardHigh) ? 65 : 35;
            }
        }
        else base = 5;

        if (this.stage !== 'river') {
            if (this.checkDraw(p.hand, this.comm)) base += 25;
        }

        strength = base;
        let perception = strength;
        if (this.raisesInRound === 0) {
            if (p.style === 'Loose') perception += 15;
            if (p.style === 'Aggressive') perception += 10;
        } else {
            if (strength < 60) perception -= 10;
        }

        const r = Math.random();
        if (check) {
            const isRaiser = (p.id === this.lastRaiser);
            const shouldCBet = isRaiser && perception > 30;
            if (perception > 50 || shouldCBet) {
                let raiseAmt = 0;
                const wet = this.isWetBoard();
                if (perception > 50) raiseAmt = Math.floor(this.pot * (wet ? 1.0 : 0.75));
                else raiseAmt = Math.floor(this.pot * 0.45);
                let totalRaise = this.maxBet + Math.max(raiseAmt, 20);
                totalRaise = Math.min(totalRaise, p.chips + p.roundBet); // Cap to player stack
                return { action: 'raise', amt: this.roundToSB(totalRaise) };
            }
            return { action: 'check', amt: 0 };
        } else {
            const isReRaise = this.raisesInRound >= 1;
            let raiseThreshold = isReRaise ? 80 : 70;
            const canBluff = (perception > 40 && r > 0.8 && !isReRaise);
            if (perception > raiseThreshold || canBluff) {
                let raiseAmt = this.maxBet + Math.floor(this.pot * 0.75);
                raiseAmt = Math.min(raiseAmt, p.chips + p.roundBet); // Cap to player stack
                return { action: 'raise', amt: this.roundToSB(raiseAmt) };
            }
            if (strength >= 25 || (p.style === 'Loose' && r > 0.4 && !isReRaise)) return { action: 'call', amt: 0 };
            return { action: 'fold', amt: 0 };
        }
    }

    botTurn(p) {
        if (!p || !this.players.find(x => x.socketId === p.socketId)) return;
        try {
            // First try to use the RL Strategy if Q-Table is available AND the player is tagged as an RL bot
            let actData = null;
            if (PokerEngine.GLOBAL_Q_TABLE && p.isRLBot) {
                const stateStr = RLFeatureExtractor.extractState(this, p);
                const qVals = PokerEngine.GLOBAL_Q_TABLE[stateStr];
                if (qVals) {
                    // Pick best action based on Q-values
                    let maxVal = -Infinity;
                    let bestActions = [];
                    for (let i = 0; i < 5; i++) {
                        if (qVals[i] > maxVal) { maxVal = qVals[i]; bestActions = [i]; }
                        else if (qVals[i] === maxVal) { bestActions.push(i); }
                    }
                    const chosenIdx = bestActions[Math.floor(Math.random() * bestActions.length)];
                    actData = RLFeatureExtractor.decodeAction(chosenIdx, this, p);
                    
                    // Style adjustments: Loose players might call slightly more instead of folding
                    if (p.style === 'Loose' && actData.action === 'fold' && qVals[1] > -100 && Math.random() < 0.2) {
                        actData = RLFeatureExtractor.decodeAction(1, this, p);
                        // Record the modified action index for correct learning
                        if (!this.rlHistory[p.id]) this.rlHistory[p.id] = [];
                        this.rlHistory[p.id].push({ state: stateStr, actionIndex: 1 });
                    } else {
                        // Record actual taken action for learning
                        if (!this.rlHistory[p.id]) this.rlHistory[p.id] = [];
                        this.rlHistory[p.id].push({ state: stateStr, actionIndex: chosenIdx });
                    }
                    
                    this.log(`[AI Thinking] Model matched state: ${stateStr}`, 'normal');
                }
            }
            
            // Fallback to old heuristic logic
            if (!actData) {
                actData = this.getBotDecision(p);
            }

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
            if (this.broadcastState) this.broadcastState();
        } catch (err) {
            console.error("Bot strategy error:", err);
            this.act(p.socketId, 'fold');
        }
    }

    evalFull(cardsInput) {
        const cards = [...cardsInput];
        if (!cards || cards.length === 0) return { v: 0, t: "高牌" };
        cards.sort((a, b) => b.val - a.val);

        const getStraightHigh = (cardVals) => {
            const uniq = [...new Set(cardVals)];
            if (uniq.includes(14)) uniq.push(1);
            uniq.sort((a, b) => b - a);
            let run = 0, high = 0;
            for (let i = 0; i < uniq.length - 1; i++) {
                if (uniq[i] - uniq[i + 1] === 1) { run++; if (run >= 4) high = uniq[i - 3]; }
                else { run = 0; }
            }
            return high;
        };

        const r = {}, s = {};
        cards.forEach(c => { if (c) { r[c.val] = (r[c.val] || 0) + 1; s[c.suit] = (s[c.suit] || 0) + 1; } });

        const flushSuit = Object.keys(s).find(k => s[k] >= 5);
        let fCards = flushSuit ? cards.filter(c => c.suit === flushSuit) : [];
        let strFlushHigh = 0;
        if (fCards.length >= 5) strFlushHigh = getStraightHigh(fCards.map(c => c.val));
        const strHigh = getStraightHigh(cards.map(c => c.val));
        const co = Object.entries(r).map(([v, n]) => ({ v: parseInt(v), c: n })).sort((a, b) => b.c - a.c || b.v - a.v);

        let t = 0, n = "高牌", k = [];
        if (strFlushHigh > 0) { t = 8; n = "同花顺"; k = [strFlushHigh]; }
        else if (co[0].c === 4) { t = 7; n = "四条"; k = [co[0].v, co[1].v]; }
        else if (co[0].c === 3 && co[1] && co[1].c >= 2) { t = 6; n = "葫芦"; k = [co[0].v, co[1].v]; }
        else if (flushSuit) { t = 5; n = "同花"; k = fCards.slice(0, 5).map(c => c.val); }
        else if (strHigh > 0) { t = 4; n = "顺子"; k = [strHigh]; }
        else if (co[0].c === 3) { t = 3; n = "三条"; k = [co[0].v, (co[1] ? co[1].v : 0), (co[2] ? co[2].v : 0)]; }
        else if (co[0].c === 2 && co[1] && co[1].c === 2) {
            t = 2; n = "两对";
            let p1 = co[0].v, p2 = co[1].v, mx = 0;
            for (let i = 2; i < co.length; i++) if (co[i] && co[i].v > mx) mx = co[i].v;
            k = [p1, p2, mx];
        }
        else if (co[0].c === 2) { t = 1; n = "一对"; k = [co[0].v, (co[1] ? co[1].v : 0), (co[2] ? co[2].v : 0), (co[3] ? co[3].v : 0)]; }
        else { t = 0; n = "高牌"; k = cards.slice(0, 5).map(c => c.val); }

        let sc = t * 1e10;
        if (k[0]) sc += k[0] * 1e8; if (k[1]) sc += k[1] * 1e6; if (k[2]) sc += k[2] * 1e4; if (k[3]) sc += k[3] * 1e2; if (k[4]) sc += k[4];
        return { v: sc, t: n };
    }

    showdown() {
        this.clearTurnTimer();
        this.stage = 'showdown';
        const activePlayers = this.players.filter(p => !p.folded);
        let bets = [...new Set(activePlayers.map(p => p.totalBet).filter(b => b > 0))].sort((a, b) => a - b);
        let pots = []; let prevBet = 0;

        for (let betLevel of bets) {
            let potAmount = 0; let contributors = [];
            this.players.forEach(p => {
                if (p.totalBet > prevBet) {
                    potAmount += Math.min(p.totalBet - prevBet, betLevel - prevBet);
                    if (!p.folded && p.totalBet >= betLevel) contributors.push(p);
                }
            });
            if (potAmount > 0 && contributors.length > 0) pots.push({ amount: potAmount, players: contributors });
            prevBet = betLevel;
        }

        let tableMsg = "";
        pots.forEach((pot, index) => {
            let bestScore = -1;
            pot.players.forEach(p => {
                if (p.folded) return; // Do not evaluate hand for folded players
                const handCopy = [...p.hand, ...this.comm];
                const res = this.evalFull(handCopy);
                p.sv = res.v; p.txt = res.t;
                if (res.v > bestScore) bestScore = res.v;
            });
            let winners = pot.players.filter(p => p.sv === bestScore);
            let share = Math.floor(pot.amount / winners.length);
            winners.forEach(w => {
                w.chips += share;
                w._tempWonAmount = (w._tempWonAmount || 0) + share;
            });

            let potName = index === 0 ? "主奖池" : `边池 ${index}`;
            tableMsg += `${potName} ($${pot.amount}): ${winners.map(w => w.name).join('&')} (${winners[0].txt})\n`;
        });

        this.players.forEach(p => {
            let wonAmount = p._tempWonAmount || 0;
            p.handProfit = wonAmount - p.totalBet;
            p._tempWonAmount = 0;

            // ---- ONLINE FINE TUNING (Backward Q-Learning Update) ----
            if (PokerEngine.GLOBAL_Q_TABLE && p.isRLBot && this.rlHistory[p.id] && this.rlHistory[p.id].length > 0) {
                const history = this.rlHistory[p.id];
                let nextMaxQ = 0;
                for (let i = history.length - 1; i >= 0; i--) {
                    const step = history[i];
                    if (!PokerEngine.GLOBAL_Q_TABLE[step.state]) PokerEngine.GLOBAL_Q_TABLE[step.state] = [0,0,0,0,0];
                    const qVals = PokerEngine.GLOBAL_Q_TABLE[step.state];
                    // Only terminal state gets actual profit as reward
                    const reward = (i === history.length - 1) ? p.handProfit : 0; 
                    const oldQ = qVals[step.actionIndex];
                    const newQ = oldQ + this.alpha * (reward + this.gamma * nextMaxQ - oldQ);
                    
                    PokerEngine.GLOBAL_Q_TABLE[step.state][step.actionIndex] = newQ;
                    nextMaxQ = Math.max(...PokerEngine.GLOBAL_Q_TABLE[step.state]);
                }
                PokerEngine.GLOBAL_Q_TABLE_DIRTY = true; // Mark for saving
            }
        });

        this.message = tableMsg.trim();
        this.log(this.message, 'win');

        if (this.onEndHand) {
            this.onEndHand();
        }

        // Return winners to sync back to DB outside of engine if needed
        return { winners: tableMsg, pots };
    }
}

module.exports = PokerEngine;
