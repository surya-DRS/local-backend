const express = require("express");
const cors = require("cors");
const { exec } = require("child_process");
const bodyParser = require("body-parser");
const admin = require("firebase-admin");
const path = require("path");
const db = require("./db"); 

const serviceAccount = require(path.join(
  __dirname,
  "qrscanning-2cfe7-firebase-adminsdk-fbsvc-04c2e923ba.json"
));

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
});

const app = express();
app.use(cors());
app.use(bodyParser.json());
app.use(express.json());

app.get("/", (req, res) => res.send("Backend running ✅"));

/* ======================================================
   1️⃣ REGISTER MOBILE FCM TOKEN + CHECK PENDING STATUSES
   ====================================================== */

app.post("/register-mobile-token", async (req, res) => {
  const { fcmToken } = req.body;
  if (!fcmToken) return res.status(400).json({ error: "Missing fcmToken" });

  console.log("📲 Android Token received:", fcmToken);

  // Get pending items from qr_status
  db.all(
    `SELECT * FROM qr_status WHERE fcmToken = ? AND status = 'pending'`,
    [fcmToken],
    async (err, rows) => {
      if (err) return res.status(500).json({ error: err.message });

      if (!rows || rows.length === 0) {
        console.log("ℹ️ No pending records found");
        return res.json({ success: true, message: "No pending notifications" });
      }

      console.log(`📦 Found ${rows.length} pending items to send , rows`);

      // Send FCM for each record
      for (let row of rows) {
        const message = {
          token: fcmToken,
          android: { priority: "high" },
          notification: {
            title: "Pending Update",
            body: `Hello ${row.name}, status: ${row.status}`,
          },
          data: {
            name: row.name,
            user_id: row.user_id,
            status: row.status,
          },
        };

        try {
          await admin.messaging().send(message);
          console.log(`📨 Sent notification for user_id ${row.user_id}`);

          // mark as delivered
          // const now = new Date().toISOString();
          // db.run(
          //   `UPDATE qr_status SET status = 'delivered', updated_at = ?
          //    WHERE id = ?`,
          //   [now, row.id],
          //   (err) => {
          //     if (err) console.error("DB update error:", err.message);
          //   }
          // );
        } catch (sendError) {
          console.error("❌ FCM send error:", sendError);
        }
      }

      res.json({ success: true, message: "Pending notifications delivered" });
    }
  );
});

app.post("/face-position", (req, res) => {
  console.log("📥 Incoming Face Data:", req.body);
  res.json({ success: true });
});

// ======================================================
// 1️⃣ QR scanned route (Android / mobile)
// ======================================================
app.post("/qr-scanned", async (req, res) => {
  console.log("REQ body : ", req.body)
  const { name, user_id, fcmToken , status , webToken } = req.body;
  if (!name || !user_id || !fcmToken || !status || !webToken)
    return res.status(400).json({ error: "Missing fields" });

  console.log("📸 QR scanned:", { name, user_id, fcmToken , status, webToken});

  const now = new Date().toISOString();
  db.run(
    `INSERT INTO qr_status (user_id, name, fcmToken, status, webToken ,created_at ) VALUES (?, ?, ?, ?, ?, ?)`,
    [user_id, name, fcmToken, status , webToken ,now],
    function (err) {
      if (err) return console.error("❌ DB insert error:", err.message);
      console.log(`✅ QR scan saved with id ${this.lastID}`);
    }
  );

  const message = {
    token: fcmToken,
    android: { priority: "high" },
    notification: {
      title: "QR Scanned ✅",
      body: `${name} (${user_id}) scanned a QR code.`,
    },
    data: {
      name: name.toString(),
      user_id: user_id.toString(),
    },
  };

  try {
    const fcmResponse = await admin.messaging().send(message);
    console.log("✅ FCM sent:", fcmResponse);
    res.json({ success: true, fcmResponse });
  } catch (err) {
    console.error("❌ FCM error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ======================================================
// 2️⃣ Update Status — from Android → notify React Web
// ======================================================
app.post("/update-status", async (req, res) => {
  console.log("REQ BODY:", req.body);
  const { user_id, name, status } = req.body;
  if (!user_id || !name || !status)
    return res.status(400).json({ success: false, message: "Missing fields" });

  const now = new Date().toISOString();
  db.run(
    `UPDATE qr_status SET status = ?, updated_at = ? WHERE user_id = ?`,
    [status, now, user_id],
    async function (err) {
      if (err) return res.status(500).json({ success: false, message: err.message });
      if (this.changes === 0)
        return res.status(404).json({ success: false, message: "User not found" });

      console.log(`✅ Status updated for user_id ${user_id} -> ${status}`);

      // ✅ Fetch all saved web tokens
      db.all(`SELECT token FROM web_tokens`, async (err, rows) => {
        if (err) return console.error("DB read error:", err);
        if (!rows || rows.length === 0) {
          console.log("⚠️ No web tokens found");
          return;
        }

        const tokens = rows.map((r) => r.token);

        const message = {
          notification: {
            title: "Status Updated ✅",
            body: `${name}'s status is now ${status}`,
          },
          webpush: {
            fcmOptions: {
              link: "https://your-website.com", // optional
            },
          },
          tokens,
        };

        try {
          const response = await admin.messaging().sendEachForMulticast(message);
          console.log(
            `🌐 Web FCM sent: ${response.successCount} success, ${response.failureCount} failed`
          );
        } catch (error) {
          console.error("❌ Error sending web FCM:", error);
        }
      });

      res.json({ success: true, message: "Status updated", user_id, name, status });
    }
  );
});

// ======================================================
// 3️⃣ Save Web FCM Token (React web app sends here)
// ======================================================
// app.post("/register-web-token", (req, res) => {
//   const { fcmToken, platform } = req.body;
//   if (!fcmToken) return res.status(400).json({ error: "Missing fcmToken" });

//   console.log(`🌐 Web FCM Token received (${platform}):`, fcmToken);

//   const now = new Date().toISOString();
//   db.run(
//     `CREATE TABLE IF NOT EXISTS web_tokens (
//       id INTEGER PRIMARY KEY AUTOINCREMENT,
//       token TEXT,
//       created_at TEXT
//     )`,
//     () => {
//       db.run(
//         `INSERT INTO web_tokens (token, created_at) VALUES (?, ?)`,
//         [fcmToken, now],
//         function (err) {
//           if (err) return res.status(500).json({ success: false, message: err.message });
//           console.log("✅ Web FCM token saved.");
//           res.json({ success: true });
//         }
//       );
//     }
//   );
// });
// Save React web app's FCM token (register-web-token)
app.post("/register-web-token", (req, res) => {
  const { fcmToken } = req.body;
  if (!fcmToken) return res.status(400).json({ error: "Missing fcmToken" });

  console.log("🌐 Web FCM Token received:", fcmToken);

  const now = new Date().toISOString();

  // Ensure table exists with UNIQUE constraint
  db.run(
    `CREATE TABLE IF NOT EXISTS web_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token TEXT UNIQUE,
      created_at TEXT
    )`,
    (err) => {
      if (err) return res.status(500).json({ success: false, message: err.message });

      // Insert or ignore duplicate token
      db.run(
        `INSERT INTO web_tokens (token, created_at) VALUES (?, ?)
         ON CONFLICT(token) DO UPDATE SET created_at = excluded.created_at`,
        [fcmToken, now],
        function (err) {
          if (err) return res.status(500).json({ success: false, message: err.message });

          console.log("✅ Web token saved/updated successfully");
          res.json({ success: true });
        }
      );
    }
  );
});


// ======================================================
// 4️⃣ Send test notification manually to all web tokens
// ======================================================
app.post("/send-web-notification", (req, res) => {
  db.all(`SELECT token FROM web_tokens`, async (err, rows) => {
    if (err) return res.status(500).json({ success: false, message: err.message });
    if (!rows || rows.length === 0)
      return res.json({ success: false, message: "No web tokens found" });

    const tokens = rows.map((r) => r.token);
    const message = {
      notification: {
        title: "Hello from Server 🎉",
        body: "This is a test web push notification!",
      },
      webpush: {
        fcmOptions: { link: "https://your-website.com" },
      },
      tokens,
    };

    try {
      const response = await admin.messaging().sendEachForMulticast(message);
      console.log("✅ Web notifications sent:", response.successCount, "success,", response.failureCount, "failed");
      res.json({ success: true, response });
    } catch (error) {
      console.error("❌ Error sending web notification:", error);
      res.status(500).json({ success: false, error: error.message });
    }
  });
});


/* ======================================================
   🔔 CHECK PENDING NOTIFICATIONS (ANDROID)
   ====================================================== */
app.post("/check-pending-notification", (req, res) => {
  const { fcmToken } = req.body;

  if (!fcmToken) {
    return res.status(400).json({ success: false, message: "Missing fcmToken" });
  }

  console.log("📡 Checking pending notifications for:", fcmToken);

  db.all(
    `SELECT * FROM qr_status WHERE fcmToken = ? AND status = 'pending'`,
    [fcmToken],
    (err, rows) => {
      if (err)
        return res.status(500).json({ success: false, message: err.message });

      if (!rows || rows.length === 0) {
        console.log("ℹ️ No pending notifications found");
        return res.json({ success: false, message: "No pending notifications" });
      }

      console.log(`📦 Found ${rows.length} pending notifications`);

      // Return the result to Android
      res.json({
        success: true,
        pending: rows,
      });
    }
  );
});

// ======================================================
// 6️⃣ Checking Pending Status for Web
// ======================================================
app.post("/checking-pending-status", (req, res) => {
  const { webToken } = req.body;

  if (!webToken) {
    return res.status(400).json({ success: false, message: "Missing webToken" });
  }

  console.log("🔍 Checking pending status for:", webToken);

  db.get(
    `SELECT * FROM qr_status WHERE webToken = ? AND status = 'pending' LIMIT 1`,
    [webToken],
    (err, row) => {
      if (err) return res.status(500).json({ success: false, message: err.message });

      if (!row) {
        console.log("ℹ️ No pending records found");
        return res.json({ success: false, message: "No pending status" });
      }

      console.log("📦 Pending record found. Deleting record:", row.id);

      db.run(`DELETE FROM qr_status WHERE id = ?`, [row.id], function (deleteErr) {
        if (deleteErr) {
          console.error("❌ Error deleting record:", deleteErr);
          return res.status(500).json({ success: false, message: deleteErr.message });
        }

        console.log("🗑️ Record deleted successfully");
        res.json({ success: true, message: "Pending record deleted" });
      });
    }
  );
});

app.post("/face-movement", (req, res) => {
  console.log("Received movement:", req.body);
  res.send("OK");
});


app.post("/connect-wifi-mac", (req, res) => {
  const { ssid, password } = req.body;

  if (!ssid || !password) {
    return res.status(400).json({ success: false, message: "SSID or Password missing" });
  }

  const device = "en0";

  // Disconnect WiFi first
  const disconnectCmd = `/System/Library/PrivateFrameworks/Apple80211.framework/Versions/Current/Resources/airport -z`;

  exec(disconnectCmd, () => {
    console.log("🔌 WiFi Disconnected");

    const connectCmd = `networksetup -setairportnetwork ${device} "${ssid}" "${password}"`;

    exec(connectCmd, (err, stdout, stderr) => {
      const output = stdout.toString() + stderr.toString();
      console.log("CMD OUTPUT:", output);

      if (output.includes("Failed") || output.includes("failed") || output.includes("Error")) {
        return res.status(200).json({
          success: false,
          message: "❌ Wrong SSID or Password. Failed to connect"
        });
      }

      return res.status(200).json({
        success: true,
        message: "🎉 Connected Successfully",
        ssid
      });
    });
  });
});

const ALLOWED_COMMANDS = new Set([
  "DRSMC + + 20",
  "DRSMC - - 20",
]);


app.post("/command", (req, res) => {
  const { command } = req.body;

  if (!ALLOWED_COMMANDS.has(command)) {
    return res.status(400).json({ error: "Invalid command" });
  }

  console.log("🤖 Executing:", command);

  // // 🔥 Execute EXACT command in background
  // const child = spawn(command, {
  //   shell: true,        // allows shell-built commands
  //   detached: true,     // run in background
  //   stdio: "ignore",    // no terminal output
  // });

  // child.unref(); // allow process to continue after request ends

  res.json({ status: "ok", executed: command });
});



// ======================================================
// 5️⃣ Get status for any user
// ======================================================
app.get("/get-status/:user_id", (req, res) => {
  const { user_id } = req.params;
  db.get(`SELECT * FROM qr_status WHERE user_id = ?`, [user_id], (err, row) => {
    if (err) return res.status(500).json({ success: false, message: err.message });
    if (!row) return res.json({ success: false, message: "No status found" });
    res.json({ success: true, data: row });
  });
});

const PORT = 4000;
app.listen(PORT, "0.0.0.0", () => {
  console.log(`🚀 Server running on http://0.0.0.0:${PORT}`);
});
