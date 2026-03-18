require('dotenv').config();
const express = require('express');
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const { db, registerUser, verifyLogin, updateChips, getTopPlayers, claimDBChips, getBots } = require('./db');
const PokerEngine = require('./engine');
PokerEngine.loadQTable();

const app = express();

let server;
const certPath = path.join(__dirname, 'cert.pem');
const keyPath = path.join(__dirname, 'key.pem');

if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
    const credentials = {
        key: fs.readFileSync(keyPath, 'utf8'),
        cert: fs.readFileSync(certPath, 'utf8')
    };
    server = https.createServer(credentials, app);
    console.log("🔒 HTTPS Server Enabled");
} else {
    server = http.createServer(app);
    console.log("🔓 HTTP Server Enabled (cert.pem/key.pem not found)");
}

const io = new Server(server);

app.use(express.static(__dirname));
app.use(express.json());

const crypto = require('crypto');
const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(64).toString('hex');

// --- Multi-Room State Management ---
const ROOMLIST = {
    '101': { name: '101房间', minStake: 10, maxStake: 20, limit: 8 },
    '102': { name: '102房间', minStake: 10, maxStake: 20, limit: 8 },
    '103': { name: '103房间', minStake: 10, maxStake: 20, limit: 8 }
};

const roomData = {
    '101': { players: [], adminId: null, game: null, history: {}, actionQueue: Promise.resolve() },
    '102': { players: [], adminId: null, game: null, history: {}, actionQueue: Promise.resolve() },
    '103': { players: [], adminId: null, game: null, history: {}, actionQueue: Promise.resolve() }
};

// Optional helper to serialize async operations cleanly per room to prevent rapid button-smashing races
function queueRoomAction(roomId, actionFn) {
    const r = roomData[roomId];
    if (r) {
        r.actionQueue = r.actionQueue.then(actionFn).catch(err => console.error(err));
    }
}

// --- BOT POOL DEFINITION ---
let BOT_POOL = [];

getBots((err, bots) => {
    if (!err && bots) {
        BOT_POOL = bots.map((b, i) => ({
            id: b.id,
            name: b.username.replace(/^Bot\s+/i, ''), // Strip "Bot " prefix
            style: ['Tight', 'Loose', 'Aggressive'][i % 3], // Even for RL bots, this imparts slight tendencies
            chips: b.chips,
            total_claimed: b.total_claimed,
            profit: b.profit,
            isRLBot: !!b.is_rl_bot
        }));
        console.log(`Loaded ${BOT_POOL.length} bots from database (${BOT_POOL.filter(b => b.isRLBot).length} RL, ${BOT_POOL.filter(b => !b.isRLBot).length} Classic).`);
    }
});

// --- GUEST STATE MANAGEMENT ---
const activeGuests = new Set();
let guestIdCounter = Date.now(); // Simple unique ID generator for guests

// --- RL ONLINE LEARNING PERSISTENCE ---
setInterval(() => {
    // PokerEngine class maintains this dirty flag in node module cache
    const PokerEngine = require('./engine');
    // We cannot easily export a let flag, so let's bind the dirty state directly to PokerEngine class statics instead.
    if (PokerEngine.GLOBAL_Q_TABLE_DIRTY && PokerEngine.GLOBAL_Q_TABLE) {
        fs.writeFile('./q_table.json', JSON.stringify(PokerEngine.GLOBAL_Q_TABLE, null, 2), (err) => {
            if (err) console.error("[RL] Error saving Q-Table:", err);
            else console.log("[RL] Q-Table online learning checkpoint saved.");
            PokerEngine.GLOBAL_Q_TABLE_DIRTY = false;
        });
    }
}, 60000); // Check every 60 seconds

// --- HTTP REST APIs ---
app.post('/api/guest-login', (req, res) => {
    let { nickname } = req.body;
    if (!nickname) return res.status(400).json({ error: '请输入访客昵称' });

    db.all(`SELECT username FROM users WHERE username LIKE ?`, [`${nickname}%`], (err, rows) => {
        let finalNickname = nickname;
        let suffix = 2;

        const dbNames = rows ? rows.map(r => r.username.toLowerCase()) : [];

        const checkConflict = (name) => {
            const lowerName = name.toLowerCase();
            let inGuests = false;
            for (let g of activeGuests) {
                if (g.toLowerCase() === lowerName) {
                    inGuests = true;
                    break;
                }
            }
            return inGuests || dbNames.includes(lowerName);
        };

        if (checkConflict(finalNickname)) {
            while (true) {
                let tempName = `${nickname}${suffix}`;
                if (!checkConflict(tempName)) {
                    finalNickname = tempName;
                    break;
                }
                suffix++;
            }
        }

        activeGuests.add(finalNickname);
        const guestId = `guest_${guestIdCounter++}`;

        const user = {
            id: guestId,
            username: finalNickname,
            chips: 10000,
            isGuest: true
        };

        const token = jwt.sign({ id: user.id, username: user.username, isGuest: true }, JWT_SECRET, { expiresIn: '12h' });
        const autoRoom = getAutoMatchedRoom();
        res.json({ token, user, autoRoom });
    });
});

app.post('/api/register', (req, res) => {
    const { username, email, password } = req.body;
    registerUser(username, email, password, (err, user) => {
        if (err) return res.status(400).json(err);
        const token = jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, { expiresIn: '7d' });
        const autoRoom = getAutoMatchedRoom();
        res.json({ token, user, autoRoom });
    });
});

app.post('/api/login', (req, res) => {
    const { identifier, password } = req.body;
    verifyLogin(identifier, password, (err, user) => {
        if (err) return res.status(400).json(err);
        const token = jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, { expiresIn: '7d' });
        const autoRoom = getAutoMatchedRoom();
        res.json({ token, user, autoRoom });
    });
});

const authenticateToken = (req, res, next) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];
    if (!token) return res.sendStatus(401);
    jwt.verify(token, JWT_SECRET, (err, user) => {
        if (err) return res.sendStatus(403);
        req.user = user;
        next();
    });
};

app.get('/api/me', authenticateToken, (req, res) => {
    if (req.user.isGuest) {
        return res.json({
            id: req.user.id,
            username: req.user.username,
            chips: 10000, // Guests always have 10k virtually
            isGuest: true
        });
    }

    db.get(`SELECT id, username, email, chips FROM users WHERE id = ?`, [req.user.id], (err, user) => {
        if (err || !user) return res.sendStatus(404);
        res.json(user);
    });
});

app.post('/api/claim-chips', authenticateToken, (req, res) => {
    db.get(`SELECT chips FROM users WHERE id = ?`, [req.user.id], (err, user) => {
        if (err || !user) return res.status(400).json({ error: 'User not found' });
        if (user.chips >= 10000) return res.status(400).json({ error: 'Balance too high' });

        claimDBChips(req.user.id, 10000, (err, result) => {
            if (err) return res.status(400).json({ error: 'Update failed' });
            res.json({ chips: result.chips });
        });
    });
});

// --- MATCHMAKING LOGIC ---
const getAutoMatchedRoom = () => {
    let roomNum = 101;
    while (true) {
        const roomId = roomNum.toString();

        // If room doesn't exist in ROOMLIST, means we checked all previous sequence rooms and they were full.
        // So we dynamically create this one.
        if (!ROOMLIST[roomId]) {
            ROOMLIST[roomId] = { name: `${roomId}房间`, minStake: 10, maxStake: 20, limit: 8 };
            roomData[roomId] = { players: [], adminId: null, game: null, history: {}, actionQueue: Promise.resolve() };
            return roomId;
        }

        const players = roomData[roomId].players.filter(p => !p.disconnected);
        const humanCount = players.filter(p => !p.isBot).length;
        const botCount = players.filter(p => p.isBot).length;

        // We can join this room if human count is strictly less than the room limit
        if (humanCount < ROOMLIST[roomId].limit) {
            return roomId;
        }

        // Otherwise, this room has exactly 8 real humans. Move to the next room!
        roomNum++;
    }
};

app.get('/api/matchmake', (req, res) => {
    const targetRoom = getAutoMatchedRoom();
    res.json({ targetRoom });
});

app.get('/api/leaderboard', (req, res) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    getTopPlayers(10, (err, topPlayers) => {
        if (err) return res.status(400).json({ error: 'Failed' });

        if (token) {
            jwt.verify(token, JWT_SECRET, (err, decoded) => {
                if (err) return res.json({ top: topPlayers });

                const { getUserRank } = require('./db');
                getUserRank(decoded.id, (err, userRank) => {
                    res.json({ top: topPlayers, me: userRank });
                });
            });
        } else {
            res.json({ top: topPlayers });
        }
    });
});

app.get('/api/rooms', (req, res) => {
    const list = [];
    for (const [roomId, data] of Object.entries(roomData)) {
        const config = ROOMLIST[roomId];
        if (!config) continue;
        list.push({
            id: roomId,
            name: config.name || roomId,
            minStake: config.minStake,
            maxStake: config.maxStake,
            limit: config.limit,
            count: data.players.filter(p => !p.disconnected).length,
            isCustom: !!config.isCustom
        });
    }
    res.json(list);
});


const broadcastState = (roomId) => {
    const r = roomData[roomId];
    if (!r) return;

    r.players.forEach(p => {
        const pProfit = p.chips - (p.initialChips || p.chips);
        p.profit = pProfit;
        // Only update history if player has non-zero profit or is currently active
        // This prevents 0-profit entries from cluttering history for users who haven't played
        if (pProfit !== 0 || !p.disconnected) {
            r.history[p.id] = {
                id: p.id,
                name: p.name.split(" (Left)")[0],
                profit: pProfit,
                chips: p.chips,
                isGuest: !!p.isGuest,
                lastUpdate: Date.now()
            };
        }
    });

    // Convert history object to sorted array for the UI
    const historyArray = Object.values(r.history)
        .sort((a, b) => (b.profit || 0) - (a.profit || 0));

    const publicPlayers = r.players.map(p => {
        let engP = r.game ? r.game.players.find(x => x.id === p.id) : null;
        return {
            id: p.id, socketId: p.socketId, name: p.name, chips: p.chips,
            roundBet: p.roundBet, folded: p.folded, status: p.status,
            isWaiting: p.isWaiting, profit: p.profit, isBot: !!p.isBot, isRLBot: !!p.isRLBot,
            handProfit: engP ? engP.handProfit : undefined,
            handTxt: (engP && !p.folded) ? engP.txt : undefined
        };
    });

    const stateData = {
        roomId: roomId,
        roomName: ROOMLIST[roomId] ? ROOMLIST[roomId].name : roomId,
        adminId: r.adminId,
        inProgress: r.game !== null,
        gameStarted: r.game !== null,
        pot: r.game ? r.game.pot : 0,
        comm: r.game ? r.game.comm : [],
        stage: r.game ? r.game.stage : 'waiting',
        message: r.game ? r.game.message : 'Waiting for admin to start...',
        maxBet: r.game ? r.game.maxBet : 0,
        turn: r.game && r.game.players[r.game.turnIndex] ? r.game.players[r.game.turnIndex].id : null,
        timeRemaining: r.game ? r.game.timeRemaining : 0,
        nextHandTimeRemaining: r.nextHandStartTime ? Math.max(0, Math.ceil((r.nextHandStartTime - Date.now()) / 1000)) : 0,
        history: historyArray,
        bigBlind: ROOMLIST[roomId] ? ROOMLIST[roomId].maxStake : 20
    };

    if (r.game) {
        stateData.dealerId = r.game.players[r.game.dealer] ? r.game.players[r.game.dealer].id : null;
        stateData.sbId = r.game.players[r.game.sb] ? r.game.players[r.game.sb].id : null;
        stateData.bbId = r.game.players[r.game.bb] ? r.game.players[r.game.bb].id : null;
    }

    r.players.forEach(p => {
        const myState = JSON.parse(JSON.stringify(stateData));
        myState.players = publicPlayers.map(pubP => {
            const playerCopy = { ...pubP };

            let engP = r.game ? r.game.players.find(x => x.id === pubP.id) : null;
            if (engP) {
                playerCopy.isDealer = (engP.id === stateData.dealerId);
                playerCopy.isSB = (engP.id === stateData.sbId);
                playerCopy.isBB = (engP.id === stateData.bbId);
            }

            if (pubP.folded) {
                playerCopy.hand = [];
            } else if (pubP.id === p.id || myState.stage === 'showdown') {
                playerCopy.hand = engP ? engP.hand : [];
            } else {
                playerCopy.hand = (engP && engP.hand.length > 0) ? [null, null] : [];
            }
            return playerCopy;
        });
        io.to(p.socketId).emit('gameUpdate', myState);

        if (r.game) {
            let myEngP = r.game.players.find(x => x.id === p.id);
            if (myEngP && myEngP.hand.length > 0 && !myEngP.folded) {
                io.to(p.socketId).emit('privateCards', myEngP.hand);
            }
        }
    });
};

const broadcastLog = (roomId, msg, type = 'normal') => {
    io.to(roomId).emit('log', msg);
};

io.on('connection', (socket) => {
    socket.on('createRoom', ({ token, roomName, minStake, maxStake }) => {
        jwt.verify(token, JWT_SECRET, (err, decoded) => {
            if (err) return socket.emit('loggedOut');

            const min = parseInt(minStake) || 1;
            const max = parseInt(maxStake) || 2;
            const roomId = `custom-${Math.random().toString(36).substring(2, 8)}`;
            const finalName = roomName || `${decoded.username} 的房间`;

            ROOMLIST[roomId] = {
                name: finalName,
                minStake: min,
                maxStake: max,
                limit: 8,
                isCustom: true,
                creatorId: decoded.id
            };
            roomData[roomId] = { players: [], adminId: null, game: null, history: {} };

            socket.emit('roomCreated', roomId);
        });
    });

    socket.on('joinRoom', ({ token, roomId }) => {
        if (!ROOMLIST[roomId]) return socket.emit('error', 'Invalid room');

        jwt.verify(token, JWT_SECRET, (err, decoded) => {
            if (err) return socket.emit('loggedOut');

            db.get(`SELECT id, username, chips FROM users WHERE id = ?`, [decoded.id], (err, user) => {
                let finalUserId = decoded.id;
                let finalUsername = decoded.username;
                let finalChips = decoded.isGuest ? 10000 : (user ? user.chips : 0);

                if (!decoded.isGuest && (err || !user)) return socket.emit('loggedOut');

                queueRoomAction(roomId, () => {
                    const r = roomData[roomId];
                    if (!r) return;

                    let existingPlayer = r.players.find(p => p.id === finalUserId);
                    const activePlayers = r.players.filter(p => !p.disconnected);

                    if (!existingPlayer && activePlayers.length >= ROOMLIST[roomId].limit) {
                        // Check if we can kick a bot
                        const botsInRoom = activePlayers.filter(p => p.isBot);
                        if (botsInRoom.length > 0) {
                            const botToKick = botsInRoom[0];
                            const idx = r.players.findIndex(p => p.id === botToKick.id && p.isBot);

                            if (idx !== -1) {
                                const p = r.players[idx];
                                if (r.game && r.game.stage !== 'showdown' && !p.isWaiting) {
                                    // Force fold and calculate win condition
                                    if (!p.folded && r.game.players[r.game.turnIndex].socketId === p.socketId) {
                                        r.game.act(p.socketId, 'fold');
                                    } else if (!p.folded) {
                                        p.folded = true;
                                        p.status = 'Fold';
                                        r.game.checkWinByFold();
                                    }
                                }
                                // Save chips immediately
                                if (!p.isGuest && p.dbSyncChips !== p.chips) {
                                    updateChips(p.id, p.chips - p.dbSyncChips, () => { });
                                }

                                if (r.game) r.game.removePlayer(p.socketId);
                                r.players.splice(idx, 1);
                                broadcastLog(roomId, `${p.name} 离开了房间，为新玩家腾出位置。`);
                                broadcastState(roomId);
                            }
                        } else {
                            return socket.emit('error', 'Room is full');
                        }
                    }

                    socket.join(roomId);
                    socket.roomId = roomId;
                    socket.userId = finalUserId;

                    if (existingPlayer) {
                        if (r.adminId === existingPlayer.socketId) {
                            r.adminId = socket.id;
                        }
                        existingPlayer.socketId = socket.id;
                        existingPlayer.disconnected = false;
                        if (existingPlayer.name.endsWith(" (Left)")) {
                            existingPlayer.name = existingPlayer.name.replace(" (Left)", "");
                        }
                        if (r.game) {
                            let engP = r.game.players.find(p => p.id === finalUserId);
                            if (engP) engP.socketId = socket.id;
                        }
                        if (!r.adminId) r.adminId = socket.id;

                        socket.emit('joined', finalUserId);
                        broadcastLog(roomId, `${finalUsername} 重新连接。`);
                        broadcastState(roomId);
                    } else {
                        // Cleanup from other rooms (Room Exclusivity)
                        for (let rId in roomData) {
                            const targetRoom = roomData[rId];
                            const existingIdx = targetRoom.players.findIndex(p => p.id === finalUserId);
                            if (existingIdx !== -1) {
                                const p = targetRoom.players[existingIdx];
                                if (targetRoom.game && targetRoom.game.stage !== 'showdown' && !p.isWaiting) {
                                    // If in a game, mark as disconnected ghost
                                    p.disconnected = true;
                                    if (!p.name.endsWith(" (Left)")) p.name += " (Left)";
                                } else {
                                    // Otherwise, remove completely
                                    targetRoom.players.splice(existingIdx, 1);
                                    if (p.socketId === targetRoom.adminId) {
                                        const activeHumans = targetRoom.players.filter(pl => !pl.disconnected && !pl.isBot);
                                        targetRoom.adminId = activeHumans.length > 0 ? activeHumans[0].socketId : null;
                                    }
                                }
                                broadcastState(rId);
                            }
                        }

                        const previousHistory = r.history[finalUserId];
                        const initial = previousHistory ? (finalChips - previousHistory.profit) : finalChips;

                        const joinWaiting = r.game !== null && r.game.stage !== 'showdown' && r.game.stage !== 'waiting';
                        const newPlayer = {
                            socketId: socket.id,
                            id: finalUserId,
                            name: finalUsername,
                            chips: finalChips,
                            initialChips: initial,
                            dbSyncChips: finalChips,
                            profit: 0,
                            hand: [],
                            folded: joinWaiting,
                            status: joinWaiting ? '等待下一局' : '',
                            allIn: false,
                            roundBet: 0,
                            totalBet: 0,
                            disconnected: false,
                            isWaiting: joinWaiting,
                            isGuest: !!decoded.isGuest
                        };

                        r.players.push(newPlayer);
                        if (!r.adminId) r.adminId = socket.id;

                        broadcastLog(roomId, `${finalUsername} 加入了房间。`);

                        // Auto-fill bots if this is the very first player in the room
                        if (r.players.length === 1) {
                            const rlBots = BOT_POOL.filter(b => b.isRLBot);
                            const classicBots = BOT_POOL.filter(b => !b.isRLBot);
                            const shuffle = (arr) => {
                                for (let i = arr.length - 1; i > 0; i--) {
                                    const j = Math.floor(Math.random() * (i + 1));
                                    [arr[i], arr[j]] = [arr[j], arr[i]];
                                }
                                return arr;
                            };
                            
                            shuffle(rlBots);
                            shuffle(classicBots);
                            
                            // Guarantee a mix of 3 RL bots and 2 Classic bots, then shuffle seating order
                            const selectedBots = shuffle([...rlBots.slice(0, 3), ...classicBots.slice(0, 2)]);
                            
                            selectedBots.forEach(botInfo => {
                                const newBot = {
                                    socketId: `bot-${botInfo.id}`,
                                    id: botInfo.id,
                                    name: botInfo.name + (botInfo.isRLBot ? " [🧠]" : " [💻]"),
                                    chips: 10000,
                                    initialChips: 10000,
                                    dbSyncChips: 10000,
                                    profit: 0,
                                    hand: [],
                                    folded: joinWaiting,
                                    status: joinWaiting ? '等待下一局' : '',
                                    allIn: false,
                                    roundBet: 0,
                                    totalBet: 0,
                                    disconnected: false,
                                    isWaiting: joinWaiting,
                                    isBot: true,
                                    isRLBot: botInfo.isRLBot,
                                    style: botInfo.style,
                                    timeoutCount: 0
                                };
                                r.players.push(newBot);
                            });
                            broadcastLog(roomId, `系统已自动邀请 5 名机器人陪练加入房间。`);
                        }

                        broadcastState(roomId);
                    }
                });
            });
        });
    });

    socket.on('adminAction', (action) => {
        const roomId = socket.roomId;
        if (!roomId) return;
        const r = roomData[roomId];

        let pIndex = r.players.findIndex(p => p.socketId === socket.id);
        if (pIndex === -1 || r.players[pIndex].isBot) return; // Only humans can perform these actions

        if (action === 'start' || action === 'next') {
            if (r.game && r.game.stage !== 'showdown' && r.game.stage !== 'waiting') return;

            r.players = r.players.filter(p => !p.disconnected);
            if (r.players.length > 0 && r.players.findIndex(p => p.socketId === r.adminId) === -1) {
                const activeHumans = r.players.filter(pl => !pl.isBot);
                r.adminId = activeHumans.length > 0 ? activeHumans[0].socketId : null;
            }

            if (r.players.length < 2) {
                broadcastLog(roomId, "人数不足，至少需要两名玩家才能开始游戏。");
                socket.emit('gameError', '人数不足，至少需要两名玩家入座才能开始游戏。\n请等待其他玩家加入。');
                return;
            }

            if (!r.game) {
                const PokerEngine = require('./engine');
                r.game = new PokerEngine(
                    [...r.players],
                    (msg, type) => broadcastLog(roomId, msg, type),
                    () => broadcastState(roomId),
                    (kickedSocketId) => {
                        const targetSocket = io.sockets.sockets.get(kickedSocketId);
                        if (targetSocket) {
                            targetSocket.emit('kickedAFK');
                            targetSocket.disconnect(true);
                        } else {
                            handleDisconnect(kickedSocketId);
                        }
                    },
                    (player, amount) => {
                        claimDBChips(player.id, amount, (err) => {
                            if (!err) {
                                player.dbSyncChips += amount;
                            }
                        });
                    },
                    () => {
                        // onEndHand callback for 10s auto timer
                        const activeHumans = r.players.filter(p => !p.disconnected && !p.isBot);
                        if (activeHumans.length === 0) {
                            broadcastLog(roomId, "房间内没有真实玩家，游戏结算后自动结束。");
                            // Execute same stop logic to clean up the room
                            r.players.forEach(p => {
                                if (p.dbSyncChips !== p.chips) {
                                    updateChips(p.id, p.chips - p.dbSyncChips, () => { });
                                    p.dbSyncChips = p.chips;
                                }
                            });
                            r.game = null;
                            r.nextHandStartTime = null;

                            // RELEASE all guests associated with this room when it stops
                            Object.values(r.history).forEach(h => {
                                if (h.isGuest) {
                                    activeGuests.delete(h.name);
                                }
                            });

                            r.players = [];
                            r.history = {};

                            broadcastState(roomId);
                            io.to(roomId).emit('gameStopped');
                            return;
                        }

                        broadcastLog(roomId, "请房主手动点击'开始游戏'开启下一局。");
                        r.nextHandStartTime = null;
                        broadcastState(roomId);

                        // User disabled auto-starting to allow for review
                        if (r.nextHandTimer) {
                            clearTimeout(r.nextHandTimer);
                            r.nextHandTimer = null;
                        }

                        /*
                        if (r.nextHandTimer) clearTimeout(r.nextHandTimer);
                        r.nextHandTimer = setTimeout(() => {
                            if (!r.game) return;
                            broadcastLog(roomId, "10秒后自动开始下一局...");
                            r.nextHandStartTime = Date.now() + 10000;
                            broadcastState(roomId);

                            r.nextHandTimer = setTimeout(() => {
                                r.nextHandStartTime = null;
                                if (!r.game) return;
                                const currentActiveHumans = r.players.filter(p => !p.disconnected && !p.isBot);
                                if (currentActiveHumans.length === 0) {
                                    r.game = null;
                                    r.players = r.players.filter(p => !p.disconnected && !p.isBot);
                                    broadcastState(roomId);
                                    io.to(roomId).emit('gameStopped');
                                    return;
                                }

                                r.players = r.players.filter(p => !p.disconnected);

                                // Synchronize the engine's roster before starting the next hand
                                // so that any bots or players who joined late are officially dealt in.
                                r.game.players = [...r.players];

                                const rule = ROOMLIST[roomId];
                                if (r.game.startNextHand(rule.minStake, rule.maxStake)) {
                                    broadcastState(roomId);
                                } else {
                                    // Sync the 'waiting' stat changes back out to the main players array
                                    r.game.players.forEach(engP => {
                                        let rp = r.players.find(x => x.id === engP.id);
                                        if (rp) {
                                            rp.isWaiting = true;
                                            rp.status = '等待玩家加入...';
                                            rp.folded = false;
                                            rp.hand = [];
                                        }
                                    });
                                    broadcastLog(roomId, "人数不足，等待新玩家加入...");
                                    broadcastState(roomId);
                                }
                            }, 10000);
                        }, 5000);
                        */
                    }
                );
            } else {
                r.game.players = [...r.players];
            }

            queueRoomAction(roomId, () => {
                if (!r.game) return;

                // Allow manually ending current timer if forcing next hand early
                if (r.nextHandTimer) {
                    clearTimeout(r.nextHandTimer);
                    r.nextHandTimer = null;
                    r.nextHandStartTime = null;
                }

                const rule = ROOMLIST[roomId];
                const started = r.game.startNextHand(rule.minStake, rule.maxStake);
                if (!started) {
                    // Sync the 'waiting' stat changes back out to the main players array
                    r.game.players.forEach(engP => {
                        let rp = r.players.find(x => x.id === engP.id);
                        if (rp) {
                            rp.isWaiting = true;
                            rp.status = '等待玩家加入...';
                            rp.folded = false;
                            rp.hand = [];
                        }
                    });

                    io.to(socket.id).emit('gameError', '人数不足或带有筹码的玩家少于2名，无法发牌。\n请等待玩家“+ 领筹码”补充买入。');
                }
                broadcastState(roomId);
            });
        }
        else if (action === 'inviteBot') {
            const roomId = socket.roomId;
            const r = roomData[roomId];

            queueRoomAction(roomId, async () => {
                // Limit check
                const activeCount = r.players.filter(p => !p.disconnected).length;
                if (activeCount >= ROOMLIST[roomId].limit) {
                    socket.emit('gameError', '房间已满，无法邀请机器人。');
                    return;
                }

                // Find bots not currently in ANY room
                const busyBotIds = new Set();
                for (let rId in roomData) {
                    roomData[rId].players.forEach(p => { if (p.isBot) busyBotIds.add(p.id); });
                }

                const availableBots = BOT_POOL.filter(b => !busyBotIds.has(b.id));
                if (availableBots.length === 0) {
                    socket.emit('gameError', '所有机器人都在忙，请稍后再试。');
                    return;
                }

                const botInfo = availableBots[Math.floor(Math.random() * availableBots.length)];

                // We must use a Promise wrapper for db.get if we want the action queue to wait
                try {
                    const row = await new Promise((resolve, reject) => {
                        db.get(`SELECT chips FROM users WHERE id = ?`, [botInfo.id], (err, r) => {
                            if (err) reject(err); else resolve(r);
                        });
                    });

                    if (!row) return socket.emit('gameError', 'Bot load failed.');

                    // Re-check room limits since this is async
                    const activeCountAsync = r.players.filter(p => !p.disconnected).length;
                    if (activeCountAsync >= ROOMLIST[roomId].limit) return socket.emit('gameError', '房间已满。');

                    const joinWaiting = r.game !== null && r.game.stage !== 'showdown' && r.game.stage !== 'waiting';
                    const newBot = {
                        socketId: `bot-${botInfo.id}`,
                        id: botInfo.id,
                        name: botInfo.name + (botInfo.isRLBot ? " [🧠]" : " [💻]"),
                        chips: row.chips,
                        initialChips: row.chips,
                        dbSyncChips: row.chips,
                        profit: 0,
                        hand: [],
                        folded: joinWaiting,
                        status: joinWaiting ? '等待下一局' : '',
                        allIn: false,
                        roundBet: 0,
                        totalBet: 0,
                        disconnected: false,
                        isBot: true,
                        isRLBot: botInfo.isRLBot,
                        style: botInfo.style,
                        isWaiting: joinWaiting
                    };

                    r.players.push(newBot);
                    broadcastLog(roomId, `${newBot.name} 加入了房间。`);
                    broadcastState(roomId);
                } catch (err) {
                    socket.emit('gameError', 'Bot DB Error');
                }
            });
        }
    });

    socket.on('removeBot', (botId) => {
        const roomId = socket.roomId;
        const r = roomData[roomId];

        queueRoomAction(roomId, () => {
            let pIndex = r.players.findIndex(p => p.socketId === socket.id);
            if (pIndex === -1 || r.players[pIndex].isBot) return;

            const idx = r.players.findIndex(p => p.id === botId && p.isBot);
            if (idx !== -1) {
                const p = r.players[idx];

                // Save chips to DB if this bot somehow has un-synced profit (though bots usually don't need this, it's safe)
                if (!p.isGuest && p.dbSyncChips !== p.chips) {
                    updateChips(p.id, p.chips - p.dbSyncChips, () => { });
                }

                if (r.game && r.game.stage !== 'showdown' && !p.isWaiting) {
                    // Let the engine gracefully handle the removal, index shifts, and turn advancement
                    r.game.removePlayer(p.socketId);
                }

                // Finally, remove from the room list so they disappear from the UI
                r.players.splice(idx, 1);
                broadcastLog(roomId, `${p.name} 被移出了房间。`);
                broadcastState(roomId);
            }
        });
    });

    const syncRoomShowdown = (roomId) => {
        const r = roomData[roomId];
        if (!r || !r.game || r.game.stage !== 'showdown') return;
        r.players.forEach(p => {
            if (!p.isGuest && p.dbSyncChips !== p.chips) {
                updateChips(p.id, p.chips - p.dbSyncChips, () => { });
                p.dbSyncChips = p.chips;
            }
        });
        let revealed = r.game.players.filter(p => !p.folded).map(p => ({ id: p.id, hand: p.hand }));
        io.to(roomId).emit('showdown', { winners: [], allHands: revealed });
    };

    socket.on('playerAction', (data) => {
        const roomId = socket.roomId;
        if (!roomId) return;
        const r = roomData[roomId];

        if (r.game) {
            let amt = 0;
            if (data.type === 'raise') {
                if (!data.amount || isNaN(data.amount)) return;
                amt = parseInt(data.amount);
            } else if (data.type === 'allin') {
                data.type = 'raise';
                let p = r.game.players.find(x => x.socketId === socket.id);
                amt = p ? p.chips + p.roundBet : 0;
            }

            r.game.act(socket.id, data.type, amt);

            if (r.game.stage === 'showdown') {
                syncRoomShowdown(roomId);
            }

            broadcastState(roomId);
        }
    });

    socket.on('claimChips', () => {
        const roomId = socket.roomId;
        if (!roomId) return;
        const r = roomData[roomId];
        let p = r.players.find(x => x.socketId === socket.id);
        if (!p) return;

        if (r.game && r.game.stage !== 'showdown' && r.game.stage !== 'waiting' && !p.isWaiting) {
            return socket.emit('gameError', '游戏中无法领取筹码，请等待本局结束。');
        }

        if (p.chips >= 10000) return socket.emit('gameError', '总筹码已超过 10,000，无需领取。');

        claimDBChips(p.id, 10000, (err, result) => {
            if (err) return;
            p.chips += 10000;
            p.dbSyncChips += 10000;
            p.initialChips += 10000;
            if (r.history[p.id]) r.history[p.id].chips = p.chips;

            broadcastLog(roomId, `${p.name} 领取了 10,000 免费筹码。`);
            broadcastState(roomId);
        });
    });

    socket.on('requestTimeBank', () => {
        const roomId = socket.roomId;
        if (!roomId) return;
        const r = roomData[roomId];
        if (r && r.game) {
            if (r.game.extendTimer(socket.id)) {
                broadcastState(roomId);
            }
        }
    });

    // --- WebRTC Signaling ---
    socket.on('webrtc-offer', (data) => { io.to(data.target).emit('webrtc-offer', { ...data, sender: socket.id }); });
    socket.on('webrtc-answer', (data) => { io.to(data.target).emit('webrtc-answer', { ...data, sender: socket.id }); });
    socket.on('webrtc-ice', (data) => { io.to(data.target).emit('webrtc-ice', { ...data, sender: socket.id }); });
    socket.on('voice-active', (isActive) => { socket.broadcast.to(socket.roomId).emit('voice-status', { id: socket.userId, active: isActive }); });

    const handleLeave = () => {
        const roomId = socket.roomId;
        if (!roomId) return;

        queueRoomAction(roomId, () => {
            const r = roomData[roomId];
            if (!r) return;

            const pIndex = r.players.findIndex(p => p.socketId === socket.id);
            if (pIndex !== -1) {
                const p = r.players[pIndex];

                if (!p.isGuest && p.dbSyncChips !== p.chips) updateChips(p.id, p.chips - p.dbSyncChips, () => { });

                // If the player is NOT currently in a hand (waiting), we can remove them instantly.
                // Otherwise they are marked 'Left' and removed at the start of next hand.
                if (p.isWaiting || !r.game || r.game.stage === 'waiting' || r.game.stage === 'showdown') {
                    // We NO LONGER delete activeGuests or r.history here 
                    // as per the requirement to retain them until room disbandment.
                    if (r.game) r.game.removePlayer(p.socketId);
                    r.players.splice(pIndex, 1);
                    broadcastLog(roomId, `${p.name} 离开了房间。`);
                } else {
                    // In-hand: mark as left
                    const currentActingPlayer = r.game.players[r.game.turnIndex];
                    if (!p.folded && currentActingPlayer && currentActingPlayer.socketId === socket.id) r.game.act(socket.id, 'fold');
                    else if (!p.folded) { p.folded = true; p.status = 'Left'; r.game.checkWinByFold(); }

                    if (p.isBot) {
                        r.game.removePlayer(p.socketId);
                        delete r.history[p.id];
                        r.players.splice(pIndex, 1);
                    } else {
                        if (!p.name.includes(" (Left)")) {
                            p.name += " (Left)";
                        }
                        p.disconnected = true;
                        broadcastLog(roomId, `${p.name} 将在本局结束后离开。`);
                    }
                }

                if (r.game && r.game.stage === 'showdown') {
                    syncRoomShowdown(roomId);
                }
            }

            if (r && socket.id === r.adminId) {
                const activeHumans = r.players.filter(x => !x.disconnected && !x.isBot);
                r.adminId = activeHumans.length > 0 ? activeHumans[0].socketId : null;
            }

            broadcastState(roomId);

            // Cleanup logic: 
            // 1. If it's a custom room AND no humans (live or disconnected) remain, delete it.
            // 2. Otherwise, if no live humans remain, stop the game.
            if (r) {
                const allHumans = r.players.filter(pl => !pl.isBot);
                const liveHumans = allHumans.filter(pl => !pl.disconnected);
                const config = ROOMLIST[roomId];

                if (config && config.isCustom && allHumans.length === 0) {
                    r.players.forEach(p => {
                        if (p.dbSyncChips !== p.chips) updateChips(p.id, p.chips - p.dbSyncChips, () => { });
                    });
                    delete ROOMLIST[roomId];
                    delete roomData[roomId];
                } else if (liveHumans.length === 0) {
                    if (r.game && r.game.stage !== 'showdown' && r.game.stage !== 'waiting') {
                        broadcastLog(roomId, "房间内已无真人玩家，正在停止游戏...");
                    }
                    r.players.forEach(p => {
                        if (p.dbSyncChips !== p.chips) updateChips(p.id, p.chips - p.dbSyncChips, () => { });
                    });

                    // RELEASE all guests associated with this room when it stops
                    Object.values(r.history).forEach(h => {
                        if (h.isGuest) {
                            activeGuests.delete(h.name);
                        }
                    });

                    r.game = null;
                    r.nextHandStartTime = null;
                    if (r.nextHandTimer) { clearTimeout(r.nextHandTimer); r.nextHandTimer = null; }
                    r.players = [];
                    r.adminId = null;
                    r.history = {};
                    broadcastState(roomId);
                    io.to(roomId).emit('gameStopped');
                }
            }
        });
    };
    socket.on('disconnect', handleLeave);
    socket.on('leaveRoom', handleLeave);
});

server.listen(3000, () => console.log('Multiplayer Poker running on http://localhost:3000'));