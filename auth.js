const API_URL = "http://localhost:5000/api";

function getToken() {
    return localStorage.getItem("redforums_token");
}

function getCurrentUser() {
    try {
        const token = getToken();
        const user = JSON.parse(localStorage.getItem("redforums_current_user"));
        if (!token || !user) return null;
        return user;
    } catch (e) {
        return null;
    }
}

function saveSession(token, user) {
    localStorage.setItem("redforums_token", token);
    localStorage.setItem("redforums_current_user", JSON.stringify(user));
}

function logoutUser() {
    localStorage.removeItem("redforums_token");
    localStorage.removeItem("redforums_current_user");
    window.location.href = "index.html";
}

async function authFetch(url, options = {}) {
    const token = getToken();
    const headers = {
        "Content-Type": "application/json",
        ...(options.headers || {})
    };

    if (token) {
        headers["Authorization"] = `Bearer ${token}`;
    }

    const response = await fetch(url, { ...options, headers });

    if (response.status === 401 || response.status === 403) {
        const cloned = response.clone();
        const errData = await cloned.json().catch(() => ({}));
        if (errData.error && (errData.error.toLowerCase().includes("token") || errData.error.toLowerCase().includes("askıya"))) {
            alert(errData.error);
            logoutUser();
        }
    }

    return response;
}

// ================= ÜST MENÜ: ADMIN LİNKİ & BİLDİRİM SİSTEMİ =================

async function initNotificationsWidget() {
    const user = getCurrentUser();
    const headerNav = document.getElementById("headerNav");
    if (!user || !headerNav) return;

    // 1. Yönetici (admin) rolü varsa üst menüye otomatik Admin Paneli linki ekle
    if (user.role === "admin" && !document.getElementById("adminNavLink")) {
        const adminLink = document.createElement("a");
        adminLink.id = "adminNavLink";
        adminLink.href = "admin.html";
        adminLink.textContent = "🛡️ admin";
        adminLink.style.cssText = "background:#fef08a; color:#854d0e; padding:4px 10px; border-radius:14px; font-weight:800; font-size:12px; text-decoration:none;";
        headerNav.insertBefore(adminLink, headerNav.firstChild);
    }

    // 2. Bildirim Çanı Bileşeni
    if (document.getElementById("notifBellWrapper")) return;

    const wrapper = document.createElement("div");
    wrapper.id = "notifBellWrapper";
    wrapper.className = "notif-wrapper";
    wrapper.innerHTML = `
        <button type="button" id="notifBellBtn" class="notif-bell-btn" title="bildirimler">
            🔔 <span id="notifBadge" class="notif-badge" style="display:none;">0</span>
        </button>
        <div id="notifDropdown" class="notif-dropdown" style="display:none;">
            <div class="notif-dropdown-header">
                <span>bildirimler</span>
                <button type="button" id="markAllReadBtn" class="notif-read-all">tümünü okundu say</button>
            </div>
            <div id="notifList" class="notif-list">
                <div class="notif-empty">yükleniyor...</div>
            </div>
        </div>
    `;

    headerNav.insertBefore(wrapper, headerNav.firstChild);

    const bellBtn = document.getElementById("notifBellBtn");
    const dropdown = document.getElementById("notifDropdown");
    const markAllBtn = document.getElementById("markAllReadBtn");

    bellBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        dropdown.style.display = dropdown.style.display === "none" ? "block" : "none";
    });

    document.addEventListener("click", (e) => {
        if (!wrapper.contains(e.target)) {
            dropdown.style.display = "none";
        }
    });

    markAllBtn.addEventListener("click", async () => {
        try {
            const res = await authFetch(`${API_URL}/notifications/read-all`, { method: "PUT" });
            if (res.ok) refreshNotifications();
        } catch (err) {}
    });

    refreshNotifications();
}

async function refreshNotifications() {
    if (!getCurrentUser()) return;

    try {
        const res = await authFetch(`${API_URL}/notifications`);
        if (!res.ok) return;
        const data = await res.json();

        const badge = document.getElementById("notifBadge");
        const listEl = document.getElementById("notifList");
        if (!badge || !listEl) return;

        if (data.unreadCount > 0) {
            badge.textContent = data.unreadCount > 9 ? "9+" : data.unreadCount;
            badge.style.display = "inline-block";
        } else {
            badge.style.display = "none";
        }

        if (!data.notifications || data.notifications.length === 0) {
            listEl.innerHTML = '<div class="notif-empty">henüz bildirimin yok.</div>';
            return;
        }

        listEl.innerHTML = "";
        data.notifications.forEach((n) => {
            const item = document.createElement("div");
            item.className = `notif-item ${n.is_read === 0 ? "unread" : ""}`;

            const msgDiv = document.createElement("div");
            msgDiv.className = "notif-msg";
            msgDiv.textContent = n.message;

            const timeDiv = document.createElement("div");
            timeDiv.className = "notif-time";
            timeDiv.textContent = n.created_at;

            item.appendChild(msgDiv);
            item.appendChild(timeDiv);

            item.addEventListener("click", async () => {
                if (n.is_read === 0) {
                    await authFetch(`${API_URL}/notifications/${n.id}/read`, { method: "PUT" }).catch(() => {});
                }
                window.location.href = `baslik.html?id=${n.topic_id}`;
            });

            listEl.appendChild(item);
        });
    } catch (err) {}
}

window.addEventListener("DOMContentLoaded", () => {
    setTimeout(initNotificationsWidget, 50);
});

// ================= KAYIT VE GİRİŞ FORM DİNLEYİCİLERİ =================

const registerForm = document.getElementById("registerForm");
if (registerForm) {
    registerForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const username = document.getElementById("regUsername").value.trim();
        const email = document.getElementById("regEmail").value.trim();
        const password = document.getElementById("regPassword").value;
        const alertBox = document.getElementById("authAlert");

        try {
            const res = await fetch(`${API_URL}/register`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ username, email, password })
            });
            const data = await res.json();

            if (!res.ok) {
                if (alertBox) {
                    alertBox.textContent = data.error || "Kayıt başarısız.";
                    alertBox.style.display = "block";
                } else {
                    alert(data.error || "Kayıt başarısız.");
                }
                return;
            }

            saveSession(data.token, data.user);
            window.location.href = "index.html";
        } catch (err) {
            alert("Sunucuya bağlanılamadı.");
        }
    });
}

const loginForm = document.getElementById("loginForm");
if (loginForm) {
    loginForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const identifier = document.getElementById("loginIdentifier").value.trim();
        const password = document.getElementById("loginPassword").value;
        const alertBox = document.getElementById("authAlert");

        try {
            const res = await fetch(`${API_URL}/login`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ identifier, password })
            });
            const data = await res.json();

            if (!res.ok) {
                if (alertBox) {
                    alertBox.textContent = data.error || "Giriş başarısız.";
                    alertBox.style.display = "block";
                } else {
                    alert(data.error || "Giriş başarısız.");
                }
                return;
            }

            saveSession(data.token, data.user);
            window.location.href = "index.html";
        } catch (err) {
            alert("Sunucuya bağlanılamadı.");
        }
    });
}