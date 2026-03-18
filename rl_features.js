class RLFeatureExtractor {
    // ------------------------------------------------------------------------
    // 1. ACTION SPACE (5 Discrete Actions)
    // ------------------------------------------------------------------------
    static ACTIONS = {
        0: 'fold',
        1: 'check_call',
        2: 'min_raise',
        3: 'pot_raise',
        4: 'all_in'
    };

    static getActionName(actionIndex) {
        return this.ACTIONS[actionIndex];
    }

    // Convert continuous intent into discrete buckets for the Engine
    static decodeAction(actionIndex, engine, p) {
        const callAmt = engine.maxBet - p.roundBet;
        const check = (callAmt === 0);
        const pot = engine.pot;
        const minRaise = engine.maxBet + Math.max(engine.lastRaise, 20);

        let actionStr = 'fold';
        let amount = 0;

        switch (actionIndex) {
            case 0: // Fold
                actionStr = check ? 'check' : 'fold';
                break;
            case 1: // Check/Call
                actionStr = check ? 'check' : 'call';
                break;
            case 2: // Min Raise
                actionStr = 'raise';
                amount = engine.roundToSB ? engine.roundToSB(minRaise) : minRaise;
                break;
            case 3: // Pot Raise
                actionStr = 'raise';
                amount = engine.roundToSB ? engine.roundToSB(minRaise + pot) : (minRaise + pot);
                break;
            case 4: // All-in
                actionStr = 'raise';
                amount = p.chips + p.roundBet;
                break;
        }
        return { action: actionStr, amt: amount };
    }

    // ------------------------------------------------------------------------
    // 2. STATE SPACE (Creating the String Key for Q-Table)
    // ------------------------------------------------------------------------
    static extractState(engine, player) {
        // S1: Stage of the game
        const stageMap = { 'preflop': 0, 'flop': 1, 'turn': 2, 'river': 3 };
        const s_stage = stageMap[engine.stage] || 0;

        // S2: Hand Strength (0: Trash, 1: Weak, 2: Medium, 3: Strong, 4: Monster)
        let s_strength = 0;
        if (engine.stage === 'preflop') {
            const tier = engine.getPreFlopTier(player.hand); 
            // Tier 1 is best, Tier 5 is worst
            s_strength = Math.max(0, 5 - tier); 
        } else {
            const myScoreObj = engine.evalFull([...player.hand, ...engine.comm]);
            const boardOnly = engine.comm.length > 0 ? engine.comm : [player.hand[0]]; // fallback to avoid crash
            const boardScoreObj = engine.evalFull(boardOnly);
            const myScore = myScoreObj.v;
            
            if (myScore > 60000000000) s_strength = 4;      // Full house or better
            else if (myScore > 30000000000) s_strength = 3; // Flush / Straight
            else if (myScore > 10000000000) {               // Pair / Two Pair
                if (myScore <= boardScoreObj.v * 1.05) s_strength = 0; // Board plays
                else s_strength = 2; // Medium pair
            } else {
                s_strength = 0; // High card
            }
            // Draw potential boost
            if (engine.stage !== 'river' && engine.checkDraw(player.hand, engine.comm)) {
                s_strength = Math.min(4, s_strength + 1);
            }
        }

        // S3: Pot Odds / Cost to Play (0: Free/Check, 1: Cheap, 2: Expensive)
        const callAmt = engine.maxBet - player.roundBet;
        let s_odds = 0;
        if (callAmt > 0) {
            const potOdds = callAmt / (engine.pot + callAmt);
            if (potOdds > 0.3) s_odds = 2; // Requires >30% equity
            else s_odds = 1;               // Requires <30% equity
        } // 0 means Free to check

        // S4: Aggression / Raises in round
        const s_aggro = Math.min(2, engine.raisesInRound);

        // S5: SPR (Stack-to-Pot Ratio)
        // 0: Short stack / Pot committed (SPR <= 1)
        // 1: Medium stack (1 < SPR <= 5)
        // 2: Deep stack (SPR > 5)
        const spr = player.chips / (engine.pot || 1);
        let s_spr = 0;
        if (spr > 5) s_spr = 2;
        else if (spr > 1) s_spr = 1;

        // Combine into a string key for Tabular Lookup: "Stage_Strength_Odds_Aggro_SPR"
        // Total States = 4 * 5 * 3 * 3 * 3 = 540 abstract states
        return `${s_stage}_${s_strength}_${s_odds}_${s_aggro}_${s_spr}`;
    }
}

module.exports = RLFeatureExtractor;
