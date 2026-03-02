const io = require('socket.io-client');
const axios = require('axios');

const BASE_URL = 'http://localhost:3000';

async function runTest() {
    console.log("Starting Room Cleanup Automated Test...");

    try {
        // 1. Register a test user
        const username = 'testuser_' + Math.random().toString(36).substring(7);
        const reg = await axios.post(`${BASE_URL}/api/register`, {
            username,
            email: `${username}@test.com`,
            password: 'password123'
        });
        const token = reg.data.token;
        console.log(`Registered user: ${username}`);

        const socket = io(BASE_URL, { transports: ['websocket'] });

        return new Promise((resolve, reject) => {
            socket.on('connect', () => {
                console.log("Connected to server");

                // 2. Create custom room
                socket.emit('createRoom', { token, roomName: 'Test Persistence', minStake: 1, maxStake: 2 });
            });

            socket.on('roomCreated', (roomId) => {
                console.log(`Room created: ${roomId}`);

                // 3. Join room
                socket.emit('joinRoom', { token, roomId });

                let botInvited = false;
                socket.on('gameUpdate', async (state) => {
                    // 4. Invite bot
                    if (!botInvited && state.players.length === 1) {
                        console.log("Inviting bot...");
                        socket.emit('adminAction', 'inviteBot');
                        botInvited = true;
                        return;
                    }

                    // 5. Once bot is in, leave
                    if (state.players.length >= 2 && state.players.some(p => p.isBot)) {
                        console.log("Bot joined. Disconnecting...");
                        socket.disconnect();

                        // Wait for server to process disconnect
                        setTimeout(async () => {
                            try {
                                const res = await axios.get(`${BASE_URL}/api/rooms`);
                                const room = res.data.find(r => r.id === roomId);
                                if (room) {
                                    console.error("FAIL: Custom room still exists in lobby!");
                                    console.error("Room details:", JSON.stringify(room));
                                    resolve(false);
                                } else {
                                    console.log("SUCCESS: Custom room cleaned up correctly.");
                                    resolve(true);
                                }
                            } catch (e) {
                                reject(e);
                            }
                        }, 2000);
                    }
                });
            });

            socket.on('error', (err) => {
                console.error("Socket error:", err);
                reject(err);
            });
        });
    } catch (err) {
        console.error("Test failed with error:", err.message);
        return false;
    }
}

runTest().then(success => {
    console.log(success ? "TEST PASSED" : "TEST FAILED");
    process.exit(success ? 0 : 1);
});
