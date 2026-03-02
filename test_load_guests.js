const http = require('http');

const SERVER_URL = 'http://localhost:3000';
const NUM_GUESTS = 30;

async function loginGuest(nickname) {
    return new Promise((resolve, reject) => {
        const data = JSON.stringify({ nickname });
        const req = http.request(`${SERVER_URL}/api/guest-login`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Content-Length': data.length
            }
        }, (res) => {
            let body = '';
            res.on('data', chunk => body += chunk);
            res.on('end', () => {
                if (res.statusCode === 200) {
                    resolve(JSON.parse(body));
                } else {
                    reject(new Error(`Status ${res.statusCode}: ${body}`));
                }
            });
        });

        req.on('error', reject);
        req.write(data);
        req.end();
    });
}

// Emulate connecting the socket to actually "join" the room
// The autoRoom logic only checks players already in the room!
// If we just call /api/guest-login, they are NOT in the roomData yet. 
// They must socket.emit('joinRoom')!
const io = require('socket.io-client');
function connectAndJoin(token, roomId) {
    return new Promise((resolve, reject) => {
        const socket = io(SERVER_URL, { reconnection: false });
        socket.on('connect', () => {
            socket.emit('joinRoom', { token, roomId });
        });

        // Wait a tiny bit for the server to process joinRoom
        setTimeout(() => {
            resolve(socket);
        }, 150);
    });
}

async function runTest() {
    console.log(`Starting load test with ${NUM_GUESTS} guests...`);
    const results = {};
    const sockets = [];

    try {
        for (let i = 1; i <= NUM_GUESTS; i++) {
            const nickname = `TestGuest${i}`;
            const data = await loginGuest(nickname);
            const roomId = data.autoRoom;

            if (!results[roomId]) results[roomId] = 0;
            results[roomId]++;

            console.log(`[${i}/${NUM_GUESTS}] ${nickname} assigned to room ${roomId}`);

            // Connect to server to register them in that room, so the limit is reached for the next user
            const socket = await connectAndJoin(data.token, roomId);
            sockets.push(socket);
        }

        console.log('\n--- Final Room Allocation Summary ---');
        for (const [roomId, count] of Object.entries(results)) {
            console.log(`Room ${roomId}: ${count} players`);
        }

        // Validate expectations (8 per room, creating 104)
        if (results['101'] === 8 && results['102'] === 8 && results['103'] === 8 && results['104'] === 6) {
            console.log('\n✅ TEST PASSED! The room limit and dynamic creation works perfectly.');
        } else {
            console.log('\n❌ TEST FAILED. Unexpected room distribution.');
        }

        console.log('Cleaning up connections...');
        sockets.forEach(s => s.disconnect());
        setTimeout(() => process.exit(0), 1000);

    } catch (err) {
        console.error('Test Execution Failed:', err);
        process.exit(1);
    }
}

runTest();
