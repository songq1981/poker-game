const io = require('socket.io-client');
const axios = require('axios');

async function runTest() {
    let res = await axios.post('http://localhost:3000/api/guest-login', { nickname: 'test_leave' });
    const { token, autoRoom } = res.data;
    const roomId = autoRoom;
    console.log("Room ID:", roomId);
    let socket = io('http://localhost:3000');
    socket.on('connect', () => socket.emit('joinRoom', { token, roomId }));
    
    let stateUpdates = 0;
    socket.on('gameUpdate', (state) => {
        stateUpdates++;
        if (stateUpdates === 1) {
            socket.emit('adminAction', 'inviteBot');
            setTimeout(() => socket.emit('adminAction', 'start'), 200);
        }
        if (stateUpdates === 3) {
            socket.io.engine.close();
            setTimeout(() => {
                let socket2 = io('http://localhost:3000');
                socket2.on('connect', () => socket2.emit('joinRoom', { token, roomId }));
                socket2.on('gameUpdate', st => { console.log("New tab update:", st.players.map(p=>p.name)); process.exit(0); });
                socket2.on('error', err => { console.log("Error:", err); process.exit(1); });
                socket2.on('gameError', err => { console.log("GameError:", err); process.exit(1); });
            }, 600);
        }
    });
}
runTest();
