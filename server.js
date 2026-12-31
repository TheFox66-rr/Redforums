const express = require("express");
const sqlite3 = require("sqlite3").verbose();
const bcrypt = require("bcryptjs");
const { installSecurity, validateApiInput } = require("./security");
const path = require("path");
const { BackupService } = require("./backups");
const { createAccountSecurity } = require("./account-security");
const { createOffsiteBackups } = require("./offsite-backups");
const { createSecurityAlerts } = require("./security-alerts");

const app = express();
const PORT = Number(process.env.PORT || 5000);
const HOST = process.env.HOST || "127.0.0.1";
const DB_PATH = process.env.DB_PATH || path.join(__dirname, "redforums.db");
const db = new sqlite3.Database(DB_PATH);
const alerts = createSecurityAlerts(db);
const backups = new BackupService(db, { directory: path.join(path.dirname(DB_PATH), "backups"), offsite: createOffsiteBackups(),
    onFailure: () => alerts.record("backup_failed") });
const security = installSecurity(app, db, { onSecurityEvent: (type, details) => alerts.record(type, details) });
app.use("/api", validateApiInput);

// Tabloları Oluştur ve RBAC Sütunlarını Ekle
db.serialize(() => {
    db.run("PRAGMA foreign_keys = ON;");

    db.run(`
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE NOT NULL,
            email TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            bio TEXT DEFAULT '',
            role TEXT DEFAULT 'user',
            is_banned INTEGER DEFAULT 0,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `);

    db.run(`ALTER TABLE users ADD COLUMN bio TEXT DEFAULT ''`, () => {});
    db.run(`ALTER TABLE users ADD COLUMN role TEXT DEFAULT 'user'`, () => {});
    db.run(`ALTER TABLE users ADD COLUMN is_banned INTEGER DEFAULT 0`, () => {});


    db.run(`
        CREATE TABLE IF NOT EXISTS topics (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            category TEXT NOT NULL,
            title TEXT NOT NULL,
            author_username TEXT NOT NULL,
            created_at TEXT NOT NULL
        )
    `);

    db.run(`
        CREATE TABLE IF NOT EXISTS entries (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            topic_id INTEGER NOT NULL,
            content TEXT NOT NULL,
            author_username TEXT NOT NULL,
            created_at TEXT NOT NULL,
            FOREIGN KEY (topic_id) REFERENCES topics(id) ON DELETE CASCADE
        )
    `);

    db.run(`
        CREATE TABLE IF NOT EXISTS entry_likes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            entry_id INTEGER NOT NULL,
            username TEXT NOT NULL,
            UNIQUE(entry_id, username),
            FOREIGN KEY (entry_id) REFERENCES entries(id) ON DELETE CASCADE
        )
    `);

    db.run(`
        CREATE TABLE IF NOT EXISTS entry_comments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            entry_id INTEGER NOT NULL,
            content TEXT NOT NULL,
            author_username TEXT NOT NULL,
            created_at TEXT NOT NULL,
            FOREIGN KEY (entry_id) REFERENCES entries(id) ON DELETE CASCADE
        )
    `);

    db.run(`
        CREATE TABLE IF NOT EXISTS notifications (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            recipient_username TEXT NOT NULL,
            actor_username TEXT NOT NULL,
            type TEXT NOT NULL,
            topic_id INTEGER NOT NULL,
            message TEXT NOT NULL,
            is_read INTEGER DEFAULT 0,
            created_at TEXT NOT NULL
        )
    `);
});

function createNotification(recipient, actor, type, topicId, message) {
    if (!recipient || !actor || recipient.toLowerCase() === actor.toLowerCase()) return;

    const now = new Date();
    const dateStr = now.toLocaleDateString("tr-TR") + " " + now.toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" });

    db.run(
        `INSERT INTO notifications (recipient_username, actor_username, type, topic_id, message, is_read, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)`,
        [recipient.toLowerCase(), actor.toLowerCase(), type, topicId, message, dateStr],
        (err) => {
            if (err) console.error("Bildirim kaydedilemedi:", err.message);
        }
    );
}

// ================= OTURUM & RBAC (ADMIN) MIDDLEWARE KATMANLARI =================

// Authoritative identity and role come from the current database record.
const authenticateToken = security.requireSession;
const requireAdmin = security.requireAdmin;
const accounts = createAccountSecurity(app, db, security);

app.get("/api/admin/backups", authenticateToken, requireAdmin, async (req, res, next) => {
    try { res.json(await backups.status()); }
    catch (error) { next(error); }
});
app.get("/api/admin/security-alerts", authenticateToken, requireAdmin, async (req,res,next) => {
    try { res.json(await alerts.status()); } catch(error) { next(error); }
});
app.post("/api/admin/security-alerts/test", authenticateToken, requireAdmin, async (req,res,next) => {
    try {
        if(!alerts.enabled) return res.status(503).json({error:"Güvenlik bildirimleri etkin değil."});
        if(!(await alerts.status()).recipientReady) return res.status(503).json({error:"Doğrulanmış yönetici alıcısı hazır değil."});
        if(!await alerts.record("configuration_test",{actorId:req.user.id})) return res.status(503).json({error:"Test bildirimi sıraya alınamadı."});
        res.status(202).json({message:"Test bildirimi sıraya alındı. Aynı türde testler 30 dakika içinde birleştirilir."});
    } catch(error) { next(error); }
});

// ================= AUTH API'LERİ =================

app.post("/api/register", async (req, res) => {
    const { username, email, password } = req.body;
    if (!username || !email || !password) {
        return res.status(400).json({ error: "Tüm alanların doldurulması zorunludur." });
    }

    try {
        const salt = await bcrypt.genSalt(12);
        const passwordHash = await bcrypt.hash(password, salt);
        const cleanUsername = username.toLowerCase();
        const cleanEmail = email.toLowerCase();
        const assignedRole = "user";

        const sql = `INSERT INTO users (username, email, password_hash, role, is_banned) VALUES (?, ?, ?, ?, 0)`;
        db.run(sql, [cleanUsername, cleanEmail, passwordHash, assignedRole], function (err) {
            if (err) {
                if (err.message.includes("UNIQUE")) {
                    return res.status(409).json({ error: "Bu kullanıcı adı veya e-posta zaten kayıtlı." });
                }
                return res.status(500).json({ error: "Veritabanı kayıt hatası oluştu." });
            }

            security.startSession(req, res, {
                id: this.lastID, username: cleanUsername, email: cleanEmail, role: assignedRole
            }, 201, "Kayıt başarılı!", passwordHash).then(() => accounts.afterRegistration(this.lastID))
                .catch(nextError => security.serverError(res, nextError));
        });
    } catch (error) {
        res.status(500).json({ error: "Sunucu hatası oluştu." });
    }
});

app.post("/api/login", (req, res) => {
    const { identifier, password } = req.body;
    if (!identifier || !password) {
        return res.status(400).json({ error: "Kullanıcı adı/e-posta ve şifre gereklidir." });
    }

    const cleanId = identifier.toLowerCase();
    db.get(`SELECT * FROM users WHERE username = ? OR email = ?`, [cleanId, cleanId], async (err, user) => {
        if (err) return res.status(500).json({ error: "Veritabanı sorgu hatası." });
        if (!user) return res.status(401).json({ error: "Kullanıcı adı/e-posta veya şifre hatalı." });

        try {
        const isMatch = await bcrypt.compare(password, user.password_hash);
        if (!isMatch) return res.status(401).json({ error: "Kullanıcı adı/e-posta veya şifre hatalı." });

        if (user.is_banned === 1) {
            return res.status(403).json({ error: "Hesabınız yönetici tarafından banlanmıştır." });
        }

        await accounts.login(req, res, user);
        } catch (error) { security.serverError(res, error); }
    });
});

app.put("/api/account/password", authenticateToken, async (req, res) => {
    const { currentPassword, newPassword } = req.body;
    db.get("SELECT password_hash, auth_version FROM users WHERE id = ?", [req.user.id], async (error, account) => {
        if (error) return security.serverError(res, error);
        if (!account) return res.status(401).json({ error: "Hesap bulunamadı." });
        try {
            if (!await bcrypt.compare(currentPassword, account.password_hash)) {
                return res.status(400).json({ error: "Mevcut parola hatalı." });
            }
            if (!await accounts.assertSecondFactor(req.user.id, req.body.code, account.auth_version)) {
                return res.status(400).json({ error: "İkinci doğrulama kodu gerekli veya geçersiz.", code: "MFA_REQUIRED" });
            }
            if (await bcrypt.compare(newPassword, account.password_hash)) {
                return res.status(400).json({ error: "Yeni parola mevcut parolanızdan farklı olmalı." });
            }
            const nextHash = await bcrypt.hash(newPassword, 12);
            db.run(`UPDATE users SET password_hash = ?, must_change_password = 0
                WHERE id = ? AND password_hash = ? AND auth_version = ?`, [nextHash, req.user.id, account.password_hash, account.auth_version], function (updateError) {
                if (updateError) return security.serverError(res, updateError);
                if (this.changes !== 1) return res.status(409).json({ error: "Parola başka bir işlemde değişti. Tekrar giriş yapın." });
                // The database trigger already revoked every session atomically.
                security.clearSessionCookie(res);
                res.json({ message: "Parolanız yenilendi. Tüm cihazlardan çıkış yapıldı; yeni parolanızla giriş yapın." });
            });
        } catch (passwordError) { security.serverError(res, passwordError); }
    });
});

// ================= ADMIN PANELİ API'LERİ (Oturum + Admin Yetkisi) =================

// 1. Genel Dashboard Verileri (İstatistikler, Üyeler, Son Başlıklar, Son Entry'ler)
app.get("/api/admin/dashboard", authenticateToken, requireAdmin, (req, res) => {
    const usersSql = `
        SELECT u.id, u.username, u.email, u.role, u.is_banned, u.created_at,
               (SELECT COUNT(*) FROM topics WHERE author_username = u.username) as topic_count,
               (SELECT COUNT(*) FROM entries WHERE author_username = u.username) as entry_count
        FROM users u
        ORDER BY u.id ASC
    `;

    db.all(usersSql, [], (uErr, users) => {
        if (uErr) return res.status(500).json({ error: "Kullanıcı listesi alınamadı." });

        const topicsSql = `
            SELECT t.*, (SELECT COUNT(*) FROM entries WHERE topic_id = t.id) as entry_count
            FROM topics t
            ORDER BY t.id DESC
            LIMIT 50
        `;

        db.all(topicsSql, [], (tErr, topics) => {
            if (tErr) return res.status(500).json({ error: "Başlık listesi alınamadı." });

            const entriesSql = `
                SELECT e.id, e.topic_id, e.content, e.author_username, e.created_at, t.title as topic_title, t.category
                FROM entries e
                INNER JOIN topics t ON e.topic_id = t.id
                ORDER BY e.id DESC
                LIMIT 50
            `;

            db.all(entriesSql, [], (eErr, entries) => {
                if (eErr) return res.status(500).json({ error: "Entry listesi alınamadı." });

                db.get(`SELECT COUNT(*) as totalTopics FROM topics`, [], (_, tcRow) => {
                    db.get(`SELECT COUNT(*) as totalEntries FROM entries`, [], (_, ecRow) => {
                        res.json({
                            stats: {
                                totalUsers: users.length,
                                bannedUsers: users.filter((u) => u.is_banned === 1).length,
                                totalTopics: tcRow ? tcRow.totalTopics : topics.length,
                                totalEntries: ecRow ? ecRow.totalEntries : entries.length
                            },
                            users,
                            topics,
                            entries
                        });
                    });
                });
            });
        });
    });
});

// 2. Kullanıcı Banlama / Ban Kaldırma
app.put("/api/admin/users/:id/ban", authenticateToken, requireAdmin, (req, res) => {
    const targetId = parseInt(req.params.id, 10);

    db.get(`SELECT id, username, role, is_banned FROM users WHERE id = ?`, [targetId], (err, target) => {
        if (err || !target) return res.status(404).json({ error: "Kullanıcı bulunamadı." });
        if (target.id === req.user.id) {
            return res.status(400).json({ error: "Kendi hesabınızı banlayamazsınız." });
        }

        const nextState = target.is_banned === 1 ? 0 : 1;
        db.run(`UPDATE users SET is_banned = ? WHERE id = ?`, [nextState, targetId], async (updErr) => {
            if (updErr) return res.status(500).json({ error: "İşlem başarısız." });
            try {
            if (nextState === 1) await security.revokeSessions(targetId);
            await alerts.record("admin_ban_changed", { actorId:req.user.id,targetId:target.id,banned:nextState===1 });
            res.json({
                message: nextState === 1 ? `@${target.username} banlandı.` : `@${target.username} banı kaldırıldı.`,
                is_banned: nextState
            });
            } catch (error) { security.serverError(res, error); }
        });
    });
});

// 3. Kullanıcı Rolünü Değiştirme (Admin Yap / Yetki Al)
app.put("/api/admin/users/:id/role", authenticateToken, requireAdmin, (req, res) => {
    const targetId = parseInt(req.params.id, 10);

    db.get(`SELECT id, username, role FROM users WHERE id = ?`, [targetId], (err, target) => {
        if (err || !target) return res.status(404).json({ error: "Kullanıcı bulunamadı." });
        if (target.id === req.user.id) {
            return res.status(400).json({ error: "Kendi yönetici yetkinizi bu işlemle kaldıramazsınız." });
        }

        const nextRole = target.role === "admin" ? "user" : "admin";
        db.run(`UPDATE users SET role = ? WHERE id = ?`, [nextRole, targetId], async (updErr) => {
            if (updErr) return res.status(500).json({ error: "Rol güncellenemedi." });
            await alerts.record("admin_role_changed", { actorId:req.user.id,targetId:target.id,role:nextRole });
            res.json({ message: `@${target.username} yeni rolü: ${nextRole}`, role: nextRole });
        });
    });
});

// ================= BİLDİRİM API'LERİ =================

app.get("/api/notifications", authenticateToken, (req, res) => {
    const username = req.user.username;

    db.all(
        `SELECT * FROM notifications WHERE recipient_username = ? ORDER BY id DESC LIMIT 20`,
        [username],
        (err, rows) => {
            if (err) return res.status(500).json({ error: "Bildirimler getirilemedi." });
            const unreadCount = rows.filter((r) => r.is_read === 0).length;
            res.json({ notifications: rows, unreadCount });
        }
    );
});

app.put("/api/notifications/read-all", authenticateToken, (req, res) => {
    const username = req.user.username;

    db.run(`UPDATE notifications SET is_read = 1 WHERE recipient_username = ?`, [username], (err) => {
        if (err) return res.status(500).json({ error: "Bildirimler güncellenemedi." });
        res.json({ message: "Tüm bildirimler okundu işaretlendi." });
    });
});

app.put("/api/notifications/:id/read", authenticateToken, (req, res) => {
    const notifId = req.params.id;
    const username = req.user.username;

    db.run(
        `UPDATE notifications SET is_read = 1 WHERE id = ? AND recipient_username = ?`,
        [notifId, username],
        (err) => {
            if (err) return res.status(500).json({ error: "Bildirim güncellenemedi." });
            res.json({ message: "Bildirim okundu." });
        }
    );
});

// ================= KONU, ENTRY, BEĞENİ VE ALT YORUM API'LERİ =================

app.get("/api/topics", (req, res) => {
    const category = (req.query.category || "").toLowerCase();
    const searchQuery = (req.query.q || "").trim().toLocaleLowerCase("tr-TR");

    let sql = `
        SELECT 
            t.id, t.category, t.title, t.author_username, t.created_at,
            (SELECT content FROM entries WHERE topic_id = t.id ORDER BY id ASC LIMIT 1) as first_entry,
            (SELECT COUNT(*) FROM entries WHERE topic_id = t.id) as entry_count
        FROM topics t
    `;

    const conditions = [];
    const params = [];

    if (category) {
        conditions.push(`t.category = ?`);
        params.push(category);
    }

    if (searchQuery) {
        conditions.push(`(
            LOWER(t.title) LIKE ? 
            OR EXISTS (
                SELECT 1 FROM entries e 
                WHERE e.topic_id = t.id AND LOWER(e.content) LIKE ?
            )
        )`);
        const likePattern = `%${searchQuery}%`;
        params.push(likePattern, likePattern);
    }

    if (conditions.length > 0) {
        sql += ` WHERE ` + conditions.join(" AND ");
    }

    sql += ` ORDER BY t.id DESC`;

    db.all(sql, params, (err, rows) => {
        if (err) return res.status(500).json({ error: "Başlıklar getirilemedi." });
        res.json(rows);
    });
});

app.post("/api/topics", authenticateToken, (req, res) => {
    const { category, title, content } = req.body;
    const author_username = req.user.username;

    if (!category || !title || !content) {
        return res.status(400).json({ error: "Kategori, başlık ve içerik zorunludur." });
    }

    const now = new Date();
    const dateStr = now.toLocaleDateString("tr-TR") + " " + now.toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" });
    const cleanTitle = title.trim().toLowerCase();
    const cleanCat = category.trim().toLowerCase();

    db.run(
        `INSERT INTO topics (category, title, author_username, created_at) VALUES (?, ?, ?, ?)`,
        [cleanCat, cleanTitle, author_username, dateStr],
        function (err) {
            if (err) return res.status(500).json({ error: "Başlık oluşturulamadı." });

            const topicId = this.lastID;

            db.run(
                `INSERT INTO entries (topic_id, content, author_username, created_at) VALUES (?, ?, ?, ?)`,
                [topicId, content.trim(), author_username, dateStr],
                function (entryErr) {
                    if (entryErr) return res.status(500).json({ error: "İlk entry kaydedilemedi." });

                    res.status(201).json({
                        message: "Başlık yayınlandı!",
                        topic: {
                            id: topicId,
                            category: cleanCat,
                            title: cleanTitle,
                            first_entry: content.trim(),
                            author_username,
                            created_at: dateStr,
                            entry_count: 1
                        }
                    });
                }
            );
        }
    );
});

app.get("/api/topics/:id", (req, res) => {
    const topicId = req.params.id;
    const currentUser = req.user ? req.user.username : "";

    db.get(`SELECT * FROM topics WHERE id = ?`, [topicId], (err, topic) => {
        if (err) return res.status(500).json({ error: "Veritabanı hatası." });
        if (!topic) return res.status(404).json({ error: "Başlık bulunamadı." });

        const entrySql = `
            SELECT 
                e.*,
                (SELECT COUNT(*) FROM entry_likes WHERE entry_id = e.id) as like_count,
                (SELECT COUNT(*) FROM entry_likes WHERE entry_id = e.id AND username = ?) as user_liked
            FROM entries e
            WHERE e.topic_id = ?
            ORDER BY e.id ASC
        `;

        db.all(entrySql, [currentUser, topicId], (entryErr, entries) => {
            if (entryErr) return res.status(500).json({ error: "Entry'ler getirilemedi." });

            const commentsSql = `
                SELECT c.* 
                FROM entry_comments c
                INNER JOIN entries e ON c.entry_id = e.id
                WHERE e.topic_id = ?
                ORDER BY c.id ASC
            `;

            db.all(commentsSql, [topicId], (commErr, comments) => {
                if (commErr) return res.status(500).json({ error: "Yorumlar getirilemedi." });

                const enrichedEntries = entries.map((entry) => ({
                    ...entry,
                    user_liked: entry.user_liked > 0,
                    comments: comments.filter((c) => c.entry_id === entry.id)
                }));

                res.json({ topic, entries: enrichedEntries });
            });
        });
    });
});

app.post("/api/topics/:id/entries", authenticateToken, (req, res) => {
    const topicId = req.params.id;
    const { content } = req.body;
    const author_username = req.user.username;

    if (!content) {
        return res.status(400).json({ error: "İçerik zorunludur." });
    }

    const now = new Date();
    const dateStr = now.toLocaleDateString("tr-TR") + " " + now.toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" });

    db.run(
        `INSERT INTO entries (topic_id, content, author_username, created_at) VALUES (?, ?, ?, ?)`,
        [topicId, content.trim(), author_username, dateStr],
        function (err) {
            if (err) return res.status(500).json({ error: "Entry kaydedilemedi." });

            const newEntryId = this.lastID;

            db.get(`SELECT title, author_username FROM topics WHERE id = ?`, [topicId], (tErr, topic) => {
                if (!tErr && topic) {
                    createNotification(
                        topic.author_username,
                        author_username,
                        "entry",
                        topicId,
                        `@${author_username}, "${topic.title}" başlığına yeni bir entry girdi.`
                    );
                }
            });

            res.status(201).json({ message: "Entry eklendi!", id: newEntryId });
        }
    );
});

app.post("/api/entries/:id/like", authenticateToken, (req, res) => {
    const entryId = req.params.id;
    const username = req.user.username;

    db.get(`SELECT id FROM entry_likes WHERE entry_id = ? AND username = ?`, [entryId, username], (err, row) => {
        if (err) return res.status(500).json({ error: "Veritabanı hatası." });

        if (row) {
            db.run(`DELETE FROM entry_likes WHERE id = ?`, [row.id], (delErr) => {
                if (delErr) return res.status(500).json({ error: "Beğeni kaldırılamadı." });
                res.json({ liked: false });
            });
        } else {
            db.run(`INSERT INTO entry_likes (entry_id, username) VALUES (?, ?)`, [entryId, username], (insErr) => {
                if (insErr) return res.status(500).json({ error: "Beğeni eklenemedi." });

                db.get(
                    `SELECT e.author_username, e.topic_id, t.title FROM entries e INNER JOIN topics t ON e.topic_id = t.id WHERE e.id = ?`,
                    [entryId],
                    (infoErr, info) => {
                        if (!infoErr && info) {
                            createNotification(
                                info.author_username,
                                username,
                                "like",
                                info.topic_id,
                                `@${username}, "${info.title}" başlığındaki entry'ni beğendi.`
                            );
                        }
                    }
                );

                res.json({ liked: true });
            });
        }
    });
});

app.post("/api/entries/:id/comments", authenticateToken, (req, res) => {
    const entryId = req.params.id;
    const { content } = req.body;
    const author_username = req.user.username;

    if (!content) {
        return res.status(400).json({ error: "Yorum içeriği gereklidir." });
    }

    const now = new Date();
    const dateStr = now.toLocaleDateString("tr-TR") + " " + now.toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" });

    db.run(
        `INSERT INTO entry_comments (entry_id, content, author_username, created_at) VALUES (?, ?, ?, ?)`,
        [entryId, content.trim(), author_username, dateStr],
        function (err) {
            if (err) return res.status(500).json({ error: "Yorum kaydedilemedi." });

            const newCommentId = this.lastID;

            db.get(
                `SELECT e.author_username, e.topic_id, t.title FROM entries e INNER JOIN topics t ON e.topic_id = t.id WHERE e.id = ?`,
                [entryId],
                (infoErr, info) => {
                    if (!infoErr && info) {
                        createNotification(
                            info.author_username,
                            author_username,
                            "comment",
                            info.topic_id,
                            `@${author_username}, "${info.title}" başlığındaki entry'ne cevap yazdı.`
                        );
                    }
                }
            );

            res.status(201).json({ message: "Yorum eklendi!", id: newCommentId });
        }
    );
});

// ================= İÇERİK DÜZENLEME & SİLME (SAHİBİ VEYA ADMIN) =================

app.put("/api/entries/:id", authenticateToken, (req, res) => {
    const entryId = req.params.id;
    const { content } = req.body;
    const username = req.user.username;

    if (!content) {
        return res.status(400).json({ error: "İçerik zorunludur." });
    }

    db.get(`SELECT author_username FROM entries WHERE id = ?`, [entryId], (err, row) => {
        if (err) return res.status(500).json({ error: "Veritabanı hatası." });
        if (!row) return res.status(404).json({ error: "Entry bulunamadı." });
        if (row.author_username !== username && req.user.role !== "admin") {
            return res.status(403).json({ error: "Sadece kendi entry'nizi düzenleyebilirsiniz." });
        }

        db.run(`UPDATE entries SET content = ? WHERE id = ?`, [content.trim(), entryId], (updErr) => {
            if (updErr) return res.status(500).json({ error: "Güncelleme başarısız." });
            res.json({ message: "Entry güncellendi." });
        });
    });
});

app.delete("/api/entries/:id", authenticateToken, (req, res) => {
    const entryId = req.params.id;
    const username = req.user.username;

    db.get(`SELECT topic_id, author_username FROM entries WHERE id = ?`, [entryId], (err, row) => {
        if (err) return res.status(500).json({ error: "Veritabanı hatası." });
        if (!row) return res.status(404).json({ error: "Entry bulunamadı." });
        if (row.author_username !== username && req.user.role !== "admin") {
            return res.status(403).json({ error: "Bu entry'yi silme yetkiniz yok." });
        }

        const topicId = row.topic_id;

        db.run(`DELETE FROM entry_likes WHERE entry_id = ?`, [entryId], () => {
            db.run(`DELETE FROM entry_comments WHERE entry_id = ?`, [entryId], () => {
                db.run(`DELETE FROM entries WHERE id = ?`, [entryId], (delErr) => {
                    if (delErr) return res.status(500).json({ error: "Entry silinemedi." });

                    db.get(`SELECT COUNT(*) as cnt FROM entries WHERE topic_id = ?`, [topicId], (cErr, cRow) => {
                        if (!cErr && cRow && cRow.cnt === 0) {
                            db.run(`DELETE FROM topics WHERE id = ?`, [topicId], () => {
                                res.json({ message: "Entry ve boş kalan başlık silindi.", topicDeleted: true });
                            });
                        } else {
                            res.json({ message: "Entry silindi.", topicDeleted: false });
                        }
                    });
                });
            });
        });
    });
});

app.delete("/api/topics/:id", authenticateToken, (req, res) => {
    const topicId = req.params.id;
    const username = req.user.username;

    db.get(`SELECT author_username FROM topics WHERE id = ?`, [topicId], (err, topic) => {
        if (err) return res.status(500).json({ error: "Veritabanı hatası." });
        if (!topic) return res.status(404).json({ error: "Başlık bulunamadı." });
        if (topic.author_username !== username && req.user.role !== "admin") {
            return res.status(403).json({ error: "Bu başlığı silme yetkiniz yok." });
        }

        db.run(`DELETE FROM entry_comments WHERE entry_id IN (SELECT id FROM entries WHERE topic_id = ?)`, [topicId], () => {
            db.run(`DELETE FROM entry_likes WHERE entry_id IN (SELECT id FROM entries WHERE topic_id = ?)`, [topicId], () => {
                db.run(`DELETE FROM entries WHERE topic_id = ?`, [topicId], () => {
                    db.run(`DELETE FROM topics WHERE id = ?`, [topicId], (delErr) => {
                        if (delErr) return res.status(500).json({ error: "Başlık silinemedi." });
                        res.json({ message: "Başlık tamamen silindi." });
                    });
                });
            });
        });
    });
});

app.put("/api/comments/:id", authenticateToken, (req, res) => {
    const commentId = req.params.id;
    const { content } = req.body;
    const username = req.user.username;

    if (!content) {
        return res.status(400).json({ error: "Yorum içeriği zorunludur." });
    }

    db.get(`SELECT author_username FROM entry_comments WHERE id = ?`, [commentId], (err, row) => {
        if (err) return res.status(500).json({ error: "Veritabanı hatası." });
        if (!row) return res.status(404).json({ error: "Yorum bulunamadı." });
        if (row.author_username !== username && req.user.role !== "admin") {
            return res.status(403).json({ error: "Sadece kendi yorumunuzu düzenleyebilirsiniz." });
        }

        db.run(`UPDATE entry_comments SET content = ? WHERE id = ?`, [content.trim(), commentId], (updErr) => {
            if (updErr) return res.status(500).json({ error: "Yorum güncellenemedi." });
            res.json({ message: "Yorum güncellenendi." });
        });
    });
});

app.delete("/api/comments/:id", authenticateToken, (req, res) => {
    const commentId = req.params.id;
    const username = req.user.username;

    db.get(`SELECT author_username FROM entry_comments WHERE id = ?`, [commentId], (err, row) => {
        if (err) return res.status(500).json({ error: "Veritabanı hatası." });
        if (!row) return res.status(404).json({ error: "Yorum bulunamadı." });
        if (row.author_username !== username && req.user.role !== "admin") {
            return res.status(403).json({ error: "Bu yorumu silme yetkiniz yok." });
        }

        db.run(`DELETE FROM entry_comments WHERE id = ?`, [commentId], (delErr) => {
            if (delErr) return res.status(500).json({ error: "Yorum silinemedi." });
            res.json({ message: "Yorum silindi." });
        });
    });
});

// ================= PROFİL, BİYOGRAFİ VE ÖNERİ MOTORU API'LERİ =================

app.put("/api/users/:username/bio", authenticateToken, (req, res) => {
    const targetUser = req.params.username.toLowerCase();
    const { bio } = req.body;

    if (req.user.username !== targetUser) {
        return res.status(403).json({ error: "Sadece kendi biyografinizi düzenleyebilirsiniz." });
    }

    const cleanBio = (bio || "").trim().slice(0, 240);
    db.run(`UPDATE users SET bio = ? WHERE username = ?`, [cleanBio, targetUser], function (err) {
        if (err) return res.status(500).json({ error: "Biyografi güncellenemedi." });
        res.json({ message: "Biyografi güncellendi.", bio: cleanBio });
    });
});

app.get("/api/users/:username", (req, res) => {
    const targetUser = req.params.username.toLowerCase();
    const isOwner = Boolean(req.user && req.user.username === targetUser);

    db.get(`SELECT id, username, bio, role, created_at FROM users WHERE username = ?`, [targetUser], (err, user) => {
        if (err) return res.status(500).json({ error: "Veritabanı hatası." });
        if (!user) return res.status(404).json({ error: "Kullanıcı bulunamadı." });

        const entriesSql = `
            SELECT e.id, e.topic_id, e.content, e.created_at, t.title as topic_title, t.category,
                   (SELECT COUNT(*) FROM entry_likes WHERE entry_id = e.id) as like_count
            FROM entries e
            INNER JOIN topics t ON e.topic_id = t.id
            WHERE e.author_username = ?
            ORDER BY e.id DESC
        `;

        db.all(entriesSql, [targetUser], (eErr, userEntries) => {
            if (eErr) return res.status(500).json({ error: "Entry'ler alınamadı." });

            const topicsSql = `
                SELECT t.id, t.category, t.title, t.created_at,
                       (SELECT COUNT(*) FROM entries WHERE topic_id = t.id) as entry_count
                FROM topics t
                WHERE t.author_username = ?
                ORDER BY t.id DESC
            `;

            db.all(topicsSql, [targetUser], (tErr, userTopics) => {
                if (tErr) return res.status(500).json({ error: "Başlıklar alınamadı." });

                const likesSql = `
                    SELECT e.id, e.topic_id, e.content, e.author_username, e.created_at, t.title as topic_title, t.category
                    FROM entry_likes l
                    INNER JOIN entries e ON l.entry_id = e.id
                    INNER JOIN topics t ON e.topic_id = t.id
                    WHERE l.username = ?
                    ORDER BY l.id DESC
                `;

                db.all(likesSql, [targetUser], (lErr, likedEntries) => {
                    if (lErr) return res.status(500).json({ error: "Beğeniler alınamadı." });

                    const commentCatsSql = `
                        SELECT t.category, c.content
                        FROM entry_comments c
                        INNER JOIN entries e ON c.entry_id = e.id
                        INNER JOIN topics t ON e.topic_id = t.id
                        WHERE c.author_username = ?
                    `;

                    db.all(commentCatsSql, [targetUser], (cErr, userComments) => {
                        const totalLikesReceived = userEntries.reduce((sum, item) => sum + (item.like_count || 0), 0);

                        const catScores = Object.create(null);
                        const addCatScore = (cat, pts) => {
                            if (!cat) return;
                            catScores[cat] = (catScores[cat] || 0) + pts;
                        };

                        userEntries.forEach(e => addCatScore(e.category, 3));
                        userTopics.forEach(t => addCatScore(t.category, 3));
                        (userComments || []).forEach(c => addCatScore(c.category, 2));
                        likedEntries.forEach(l => addCatScore(l.category, 1));

                        const sortedCats = Object.entries(catScores).sort((a, b) => b[1] - a[1]);
                        const favoriteCategory = sortedCats.length > 0 ? sortedCats[0][0] : null;

                        const stopWords = new Set(["ve", "ile", "bir", "bu", "şu", "o", "ama", "fakat", "lakin", "için", "gibi", "daha", "en", "çok", "az", "var", "yok", "mi", "mı", "mu", "mü", "da", "de", "ki", "ne", "nasıl", "neden", "bence", "olan", "olarak", "kadar"]);
                        const keywordFreq = Object.create(null);
                        const corpusText = [
                            ...userEntries.map(e => e.content + " " + e.topic_title),
                            ...likedEntries.map(l => l.content + " " + l.topic_title),
                            ...(userComments || []).map(c => c.content)
                        ].join(" ").toLocaleLowerCase("tr-TR");

                        corpusText.split(/[^a-zçğıöşü0-9+#]+/).forEach(word => {
                            if (word.length >= 4 && !stopWords.has(word)) {
                                keywordFreq[word] = (keywordFreq[word] || 0) + 1;
                            }
                        });

                        const topKeywords = Object.entries(keywordFreq)
                            .sort((a, b) => b[1] - a[1])
                            .slice(0, 8)
                            .map(item => item[0]);

                        const allTopicsSql = `
                            SELECT t.id, t.category, t.title, t.author_username, t.created_at,
                                   (SELECT content FROM entries WHERE topic_id = t.id ORDER BY id ASC LIMIT 1) as first_entry,
                                   (SELECT COUNT(*) FROM entries WHERE topic_id = t.id) as entry_count
                            FROM topics t
                            ORDER BY t.id DESC
                        `;

                        db.all(allTopicsSql, [], (allErr, allTopics) => {
                            const participatedTopicIds = new Set([
                                ...userTopics.map(t => t.id),
                                ...userEntries.map(e => e.topic_id)
                            ]);

                            const candidates = (allTopics || [])
                                .filter(t => !participatedTopicIds.has(t.id))
                                .map(t => {
                                    let score = 0;
                                    let reasons = [];

                                    if (catScores[t.category]) {
                                        score += catScores[t.category] * 2;
                                        reasons.push(`# ${t.category} kategorisindeki etkileşimlerine göre`);
                                    }

                                    const topicText = `${t.title} ${t.first_entry || ""}`.toLocaleLowerCase("tr-TR");
                                    const matchedWords = topKeywords.filter(kw => topicText.includes(kw));
                                    if (matchedWords.length > 0) {
                                        score += matchedWords.length * 4;
                                        reasons.push(`"${matchedWords[0]}" ilgi alanınla eşleşiyor`);
                                    }

                                    score += (t.entry_count || 1);

                                    return {
                                        ...t,
                                        matchScore: score,
                                        reason: reasons[0] || "forumdaki aktif tartışmalardan"
                                    };
                                })
                                .sort((a, b) => b.matchScore - a.matchScore)
                                .slice(0, 4);

                            res.json({
                                profile: user,
                                isOwner,
                                stats: {
                                    topicCount: userTopics.length,
                                    entryCount: userEntries.length,
                                    likesReceived: totalLikesReceived,
                                    favoriteCategory: favoriteCategory || "-"
                                },
                                entries: userEntries,
                                topics: userTopics,
                                likedEntries: isOwner ? likedEntries : [],
                                recommendations: isOwner ? candidates : []
                            });
                        });
                    });
                });
            });
        });
    });
});

app.use((req, res) => res.status(404).json({ error: "Kaynak bulunamadı." }));
app.use(security.errorHandler);

const ready = security.initialize().then(() => accounts.initialize()).then(() => alerts.initialize());
if (require.main === module) {
    ready.then(async () => {
        const server = app.listen(PORT, HOST, () => {
            console.log(`RedForums: http://${HOST}:${PORT}/index.html`);
            void backups.start();
            void alerts.start();
        });
        const shutdown = () => {
            server.close(() => { void backups.stop().finally(() => alerts.stop()).finally(() => db.close()); });
        };
        process.once("SIGTERM", shutdown);
        process.once("SIGINT", shutdown);
    }).catch(error => {
        console.error("Sunucu başlatılamadı:", error.message);
        db.close();
        process.exitCode = 1;
    });
}
module.exports = { app, db, ready, backups, accounts, alerts };
