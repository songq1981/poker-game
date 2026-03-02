const io = require('socket.io-client');
const axios = require('axios');
const { db } = require('./db');
const BASE_URL = 'http://localhost:3000';

async function registerFreshUser(prefix) {
    const username = prefix + '_' + Math.random().toString(36).substring(7);
    const res = await axios.post(`${BASE_URL}/api/register`, {
        username, email: `${username}@test.com`, password: '123'
    });
    return { token: res.data.token, user: res.data.user || { id: res.data.id } }; // SQLite id map
}

async function runTest() {
    console.log("Starting Zero-Sum Profit Stress Test...");

    try {
        const u1 = await registerFreshUser('zs1');
        const token1 = u1.token;
        const u2 = await registerFreshUser('zs2');
        const token2 = u2.token;

        let socket1 = io(BASE_URL, { transports: ['websocket'] });
        let socket2 = io(BASE_URL, { transports: ['websocket'] });
        const roomId = 'advanced';

        let handsPlayed = 0;
        let finalHistory = [];

        await new Promise((resolve) => {
            socket1.on('connect', () => socket1.emit('joinRoom', { token: token1, roomId }));
            socket2.on('connect', () => socket2.emit('joinRoom', { token: token2, roomId }));

            socket1.on('joined', () => {
                socket1.emit('adminAction', 'inviteBot');
                socket1.emit('adminAction', 'inviteBot');
                setTimeout(() => socket1.emit('adminAction', 'start'), 1000);
            });

            const handleUpdate = (s, isP1) => (state) => {
                const myId = isP1 ? u1.user.id : u2.user.id;
                if (isP1) finalHistory = state.history;

                if (state.turn === myId && state.stage !== 'showdown') {
                    setTimeout(() => s.emit('playerAction', { type: 'allin' }), 50);
                }

                if (isP1) {
                    const isReadyToStart = (state.gameStarted === false && state.stage === 'waiting') || state.stage === 'showdown';
                    if (isReadyToStart) {
                        if (s.waitingForNext) return;
                        s.waitingForNext = true;

                        if (handsPlayed < 10) {
                            console.log(`Starting hand ${handsPlayed + 1}`);
                            handsPlayed++;

                            // Midway claim chips
                            if (handsPlayed === 5) {
                                console.log("P1 claiming chips midway...");
                                s.emit('claimChips');
                            }

                            setTimeout(() => { s.emit('adminAction', 'start'); s.waitingForNext = false; }, 2000);
                        } else {
                            console.log("Play complete. Disconnecting...");
                            socket1.disconnect();
                            socket2.disconnect();
                            resolve();
                        }
                    }
                }
            };

            socket1.on('gameUpdate', handleUpdate(socket1, true));
            socket2.on('gameUpdate', handleUpdate(socket2, false));
        });

        console.log("Waiting for DB sync...");
        await new Promise(r => setTimeout(r, 2000));

        db.get(`SELECT SUM(profit) as total_profit FROM users`, [], (err, row) => {
            if (err) {
                console.error("DB Error:", err);
                process.exit(1);
            }
            console.log(`\n============================`);
            console.log(`⚖️ TOTAL SYSTEM PROFIT: ${row.total_profit}`);
            console.log(`============================\n`);

            if (row.total_profit !== 0) {
                console.error("❌ TEST FAILED: System is no longer zero-sum!");
                db.all(`SELECT username, chips, total_claimed, profit FROM users`, (e, rows) => {
                    console.table(rows);
                    process.exit(1);
                });
            } else {
                console.log("✅ TEST PASSED: Perfect zero-sum profit tracking maintained.");
                db.all(`SELECT username, chips, total_claimed, profit FROM users`, (e, rows) => {
                    console.table(rows);
                    process.exit(0);
                });
            }
        });

    } catch (err) {
        console.error("Test execution failed:", err.message);
        process.exit(1);
    }
}

runTest();
