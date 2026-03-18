const sqlite3 = require('sqlite3').verbose();
const bcrypt = require('bcrypt');
const path = require('path');

const dbPath = path.resolve(__dirname, 'poker.db');
const db = new sqlite3.Database(dbPath);

db.serialize(() => {
    db.run(`CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        email TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        chips INTEGER DEFAULT 5000,
        total_claimed INTEGER DEFAULT 5000,
        profit INTEGER DEFAULT 0,
        is_bot INTEGER DEFAULT 0
    )`);

    // Ensure backwards compatibility by adding profit column if missing
    db.run(`ALTER TABLE users ADD COLUMN profit INTEGER DEFAULT 0`, (err) => { });
    db.run(`ALTER TABLE users ADD COLUMN total_claimed INTEGER DEFAULT 5000`, (err) => { });
    db.run(`ALTER TABLE users ADD COLUMN is_bot INTEGER DEFAULT 0`, (err) => { });
    db.run(`ALTER TABLE users ADD COLUMN is_rl_bot INTEGER DEFAULT 0`, (err) => { });

    // Insert Bots
    const bots = [
        'Bot Alex', 'Bot Bob', 'Bot Charlie',
        'Bot Dave', 'Bot Eve', 'Bot Frank',
        'Bot Grace', 'Bot Heidi', 'Bot Ivan', 'Bot Judy'
    ];
    const stmt = db.prepare(`INSERT OR IGNORE INTO users (username, email, password_hash, chips, total_claimed, profit, is_bot) VALUES (?, ?, 'none', 5000, 5000, 0, 1)`);
    bots.forEach(b => stmt.run(b, b.toLowerCase().replace(/ /g, '') + '@bot.local'));
    stmt.finalize();
});

const registerUser = (username, email, password, callback) => {
    db.get(`SELECT id FROM users WHERE LOWER(username) = LOWER(?) OR LOWER(email) = LOWER(?)`, [username, email], (err, row) => {
        if (err) return callback({ error: 'Database error' });
        if (row) return callback({ error: 'Username or Email already exists' });

        bcrypt.hash(password, 10, (err, hash) => {
            if (err) return callback({ error: 'Hashing error' });

            db.run(`INSERT INTO users (username, email, password_hash, chips, total_claimed, profit, is_bot) VALUES (?, ?, ?, 5000, 5000, 0, 0)`,
                [username, email, hash],
                function (err) {
                    if (err) return callback({ error: 'Database insertion error' });
                    callback(null, { id: this.lastID, username, email, chips: 5000 });
                });
        });
    });
};

const verifyLogin = (identifier, password, callback) => {
    // identifier can be username or email
    db.get(`SELECT * FROM users WHERE LOWER(username) = LOWER(?) OR LOWER(email) = LOWER(?)`, [identifier, identifier], (err, user) => {
        if (err) return callback({ error: 'Database error' });
        if (!user) return callback({ error: 'Invalid username/email or password' });

        bcrypt.compare(password, user.password_hash, (err, isValid) => {
            if (err) return callback({ error: 'Auth error' });
            if (!isValid) return callback({ error: 'Invalid username/email or password' });

            callback(null, { id: user.id, username: user.username, email: user.email, chips: user.chips });
        });
    });
};

const updateChips = (userId, changeAmount, callback) => {
    db.run(`UPDATE users SET chips = chips + ?, profit = profit + ? WHERE id = ?`, [changeAmount, changeAmount, userId], function (err) {
        if (err) return callback({ error: 'Database update error' });
        // Fetch new amount
        db.get(`SELECT chips FROM users WHERE id = ?`, [userId], (err, row) => {
            if (err) return callback({ error: 'Failed to fetch updated chips' });
            callback(null, { chips: row ? row.chips : 0 });
        });
    });
};

const getTopPlayers = (limit, callback) => {
    db.all(`SELECT username, profit, chips FROM users ORDER BY profit DESC LIMIT ?`, [limit], (err, rows) => {
        if (err) return callback({ error: 'Database error' });
        callback(null, rows);
    });
};

const getUserRank = (userId, callback) => {
    const query = `
        SELECT rank, username, profit, chips
        FROM (
            SELECT id, username, profit, chips,
                   RANK() OVER (ORDER BY profit DESC) as rank
            FROM users
        )
        WHERE id = ?
    `;
    db.get(query, [userId], (err, row) => {
        if (err) return callback({ error: 'Database error' });
        callback(null, row);
    });
};

const claimDBChips = (userId, claimAmount, callback) => {
    db.run(`UPDATE users SET chips = chips + ?, total_claimed = total_claimed + ? WHERE id = ?`, [claimAmount, claimAmount, userId], function (err) {
        if (err) return callback({ error: 'Database update error' });
        db.get(`SELECT chips FROM users WHERE id = ?`, [userId], (err, row) => {
            if (err) return callback({ error: 'Failed to fetch updated chips' });
            callback(null, { chips: row ? row.chips : 0 });
        });
    });
};

const getBots = (callback) => {
    db.all(`SELECT id, username, chips, total_claimed, profit, is_rl_bot FROM users WHERE is_bot = 1`, [], (err, rows) => {
        if (err) return callback({ error: 'Database error' });
        callback(null, rows);
    });
};

module.exports = {
    db,
    registerUser,
    verifyLogin,
    updateChips,
    claimDBChips,
    getTopPlayers,
    getUserRank,
    getBots
};
