const sqlite3 = require("sqlite3").verbose();
const path = require("path");

// Database file (will be created if it doesn't exist)
const db = new sqlite3.Database(path.join(__dirname, "qr_status.db"), (err) => {
  if (err) console.error("❌ DB error:", err.message);
  else console.log("✅ SQLite DB connected");
});

// Create table if not exists
db.serialize(() => {
  db.run(`
    CREATE TABLE IF NOT EXISTS qr_status (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      fcmToken TEXT,
      status TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT
    )
  `);
});

module.exports = db;
