const io = require('socket.io-client');
const axios = require('axios');

const SERVER_URL = 'http://localhost:3000';

async function createGuest(nickname) {
    const res = await axios.post(`${SERVER_URL}/api/guest-login`, { nickname });
    return res.data;
}

async function runOverflowTest() {
    console.log("Starting Room Overflow Test...");
    try {
        const clients = [];

        // Connect 8 humans to room 101 to fill it up completely
        for (let i = 1; i <= 8; i++) {
            const user = await createGuest(`Human_${i}`);
            const client = io(SERVER_URL, { query: { token: user.token } });

            client.on('connect', () => {
                client.emit('joinRoom', { token: user.token, roomId: '101' });
            });

            client.on('error', (err) => console.log(`Human ${i} error:`, err));

            clients.push(client);
        }

        // Wait a brief moment for the 8 humans to be seated
        setTimeout(async () => {
            console.log("\nRoom 101 should now be full with 8 humans.");
            console.log("Connecting the 9th human via matchmaking to see where they go...");

            // Human 9 tries to join via default matchmaking
            const user9 = await createGuest('Human_9_Overflow');

            // Check the matchmaking API directly
            const matchmakeRes = await axios.get(`${SERVER_URL}/api/matchmake`, {
                headers: { authorization: `Bearer ${user9.token}` }
            });

            console.log("Matchmaking API returned targetRoom:", matchmakeRes.data.targetRoom);

            if (matchmakeRes.data.targetRoom === '102') {
                console.log("SUCCESS! The 9th player successfully spilled over into room 102!");
                process.exit(0);
            } else {
                console.log("FAILURE! The 9th player was directed to:", matchmakeRes.data.targetRoom);
                process.exit(1);
            }

        }, 1500);

    } catch (e) {
        console.error("Test failed", e.message);
        process.exit(1);
    }
}

runOverflowTest();
