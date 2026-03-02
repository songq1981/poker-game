const { db } = require('./db');

console.log("Starting DB Bot Profit Alignment...");

db.serialize(() => {
    // We logically define total_claimed = chips - profit for all bots 
    // to fix the previously unrecorded "free top ups" that ruined the zero-sum logic.
    db.run(`UPDATE users SET total_claimed = chips - profit WHERE is_bot = 1`, function (err) {
        if (err) {
            console.error("Failed to update bot total_claimed:", err);
            return;
        }
        console.log(`Updated ${this.changes} bot records to align total_claimed with chips/profit.`);

        db.all(`SELECT username, chips, total_claimed, profit FROM users WHERE is_bot = 1`, (err, rows) => {
            console.table(rows);

            // Re-verify zero-sum
            db.get(`SELECT SUM(profit) as total_profit FROM users`, (err, row) => {
                console.log(`\n============================`);
                console.log(`⚖️ TOTAL SYSTEM PROFIT: ${row.total_profit}`);
                console.log(`============================\n`);
                process.exit(0);
            });
        });
    });
});
