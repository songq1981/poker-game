const io = require('socket.io-client');
const axios = require('axios');

const SERVER_URL = 'http://localhost:3000';

async function createGuest(nickname) {
    const res = await axios.post(`${SERVER_URL}/api/guest-login`, { nickname });
    return res.data;
}

async function runChaosTest() {
    console.log("Starting Chaos Test...");
    try {
        const aliceUser = await createGuest('Alice_Chaos');
        const bobUser = await createGuest('Bob_Chaos');

        const alice = io(SERVER_URL, { query: { token: aliceUser.token } });
        const bob = io(SERVER_URL, { query: { token: bobUser.token } });

        let p1HandCount = 0;
        let actionTriggered = false;
        let bobActionTriggered = false;

        alice.on('connect', () => {
            console.log("Alice connected. ID:", alice.id);
            alice.emit('joinRoom', { token: aliceUser.token, roomId: '101' });
        });

        alice.on('error', (err) => console.log("Alice Error:", err));
        bob.on('error', (err) => console.log("Bob Error:", err));

        bob.on('connect', () => {
            // Bob waits
        });

        alice.on('gameUpdate', (state) => {
            // console.log(`[Alice] State: admin=${state.adminId}, me=${alice.id}, players=${state.players.length}, started=${state.gameStarted}, stage=${state.stage}`);

            if (!state.gameStarted) {
                const meInPlayers = state.players.find(p => p.socketId === alice.id);
                if (meInPlayers && state.adminId === alice.id) {
                    if (state.players.length < 6) {
                        alice.emit('adminAction', 'inviteBot');
                    } else if (state.players.length === 6) {
                        console.log("Alice starting game with 6 players...");
                        alice.emit('adminAction', 'start');
                    }
                }
            }

            // Act if it's Alice's turn
            if (state.gameStarted) {
                const myIdx = state.players.findIndex(p => p.socketId === alice.id);
                if (myIdx !== -1 && state.players[myIdx].id === state.turn) {
                    alice.emit('playerAction', { type: 'fold' });
                }
            }

            if (state.gameStarted && state.stage === 'flop') {
                if (!actionTriggered) {
                    actionTriggered = true;
                    console.log("\n--- INITIATING CHAOS ON FLOP ---");
                    // 1. Kick a random bot
                    const bots = state.players.filter(p => p.isBot);
                    if (bots.length > 0) {
                        const target = bots[Math.floor(Math.random() * bots.length)];
                        console.log(`[Chaos] Alice kicks Bot: ${target.name} (ID: ${target.id})`);
                        alice.emit('removeBot', target.id);
                    }

                    // 2. Add a new bot
                    console.log("[Chaos] Alice invites a new bot mid-game...");
                    alice.emit('adminAction', 'inviteBot');

                    // 3. Bob joins the room
                    console.log("[Chaos] Bob joins the room mid-game...");
                    bob.emit('joinRoom', { token: bobUser.token, roomId: '101' });

                    // 4. Wait for Bob to actually join before Alice leaves
                    setTimeout(() => {
                        console.log("[Chaos] Alice leaves the room abruptly...");
                        alice.emit('leaveRoom');
                    }, 1000);
                }
            }
        });

        let lastStage = '';
        bob.on('gameUpdate', (state) => {
            if (state.stage !== lastStage) {
                console.log(`[Bob] Stage changed to: ${state.stage}`);
                lastStage = state.stage;
            }
            // Auto start if Bob ends up alone in waiting room as admin
            if (state.stage === 'waiting' && state.adminId === bob.id) {
                if (state.players.length < 6) {
                    bob.emit('adminAction', 'inviteBot');
                } else if (!state.gameStarted) {
                    console.log("[Chaos] Bob is admin and starting game...");
                    bob.emit('adminAction', 'start');
                }
            }
            if (actionTriggered) {
                const myIdx = state.players.findIndex(p => p.socketId === bob.id);
                // console.log(`[Bob] State: stage=${state.stage}, myTurn?=${myIdx !== -1 && state.players[myIdx].id === state.turn}`);
                if (myIdx !== -1 && state.players[myIdx].id === state.turn) {
                    bob.emit('playerAction', { type: 'fold' });
                }

                if (state.stage === 'showdown') {
                    if (!bobActionTriggered) {
                        bobActionTriggered = true;
                        p1HandCount++;
                        console.log(`--- Hand completed successfully! Hand Count: ${p1HandCount} ---`);
                        setTimeout(() => {
                            console.log("Chaos test passed. System survived without crashing.");
                            process.exit(0);
                        }, 500);
                    }
                }
            }
        });

        let timer = setTimeout(() => {
            console.log("Test timed out after 60 seconds. Game may be hung.");
            process.exit(1);
        }, 60000);

    } catch (e) {
        console.error("Test failed to initialize", e.message);
        process.exit(1);
    }
}

runChaosTest();
