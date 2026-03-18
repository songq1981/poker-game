#!/bin/bash
sed -i '' '13a\
\
const fs = require("fs");\
const RLFeatureExtractor = require("./rl_features");\
\
class PokerEngine {\
    static GLOBAL_Q_TABLE = null;\
    static GLOBAL_Q_TABLE_DIRTY = false;\
\
    static loadQTable() {\
        try {\
            if (fs.existsSync("./q_table.json")) {\
                PokerEngine.GLOBAL_Q_TABLE = JSON.parse(fs.readFileSync("./q_table.json", "utf8"));\
                console.log(`[PokerEngine] RL Q-Table Loaded with ${Object.keys(PokerEngine.GLOBAL_Q_TABLE).length} states.`);\
            }\
        } catch (e) {\
            console.error("[PokerEngine] Could not load Q-Table, falling back to heuristic bots.", e);\
        }\
    }\
\
    constructor(playersArr, logger, broadcastStateCallback, onKickAFK, onRebuy, onEndHand) {\
' engine.js
