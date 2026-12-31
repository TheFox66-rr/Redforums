const API_URL = "/api";
const THEME_KEY = "redforums_theme";

let sessionData = window.RED_FORUMS_SESSION || { user: null, csrfToken: null };
delete window.RED_FORUMS_SESSION;
// Discard credentials left by the previous version.
localStorage.removeItem("redforums_token");
localStorage.removeItem("redforums_current_user");

function getCurrentUser() {
    return sessionData.user;
}

function saveSession(data) {
    sessionData = { user: data.user, csrfToken: data.csrfToken };
}

function postLoginUrl(user) {
    return user?.must_change_password
        ? `profil.html?user=${encodeURIComponent(user.username)}#password-settings`
        : user?.email_verification_required ? "hesap.html#email" : "index.html";
}

function finishLogin(data) {
    if (data.mfaRequired) { window.location.href = "iki-adim.html"; return; }
    saveSession(data);
    window.location.href = postLoginUrl(data.user);
}

async function logoutUser() {
    try {
        const response = await authFetch(`${API_URL}/logout`, { method: "POST" });
        if (!response.ok && response.status !== 401) throw new Error("Çıkış yapılamadı.");
        sessionData = { user: null, csrfToken: null };
        window.location.href = "index.html";
    } catch (error) {
        alert("Çıkış yapılamadı. Bağlantınızı kontrol edip tekrar deneyin.");
    }
}

async function authFetch(url, options = {}) {
    const target = new URL(url, window.location.href);
    if (target.origin !== window.location.origin) throw new Error("Geçersiz API adresi.");
    const method = (options.method || "GET").toUpperCase();
    const headers = new Headers(options.headers || {});
    if (!["GET", "HEAD"].includes(method)) {
        headers.set("Content-Type", "application/json");
        if (sessionData.csrfToken) headers.set("X-CSRF-Token", sessionData.csrfToken);
    }
    const response = await fetch(target, { ...options, method, headers, credentials: "same-origin" });
    if (response.status === 401) {
        sessionData = { user: null, csrfToken: null };
        window.location.href = "giris.html";
    } else if (response.status === 403) {
        const problem = await response.clone().json().catch(() => ({}));
        if (problem.code === "PASSWORD_CHANGE_REQUIRED" && sessionData.user &&
            !window.location.pathname.endsWith("/profil.html")) {
            window.location.href = postLoginUrl({ ...sessionData.user, must_change_password: true });
        }
        if (problem.code === "EMAIL_VERIFICATION_REQUIRED" && !window.location.pathname.endsWith("/hesap.html")) {
            window.location.href = "hesap.html#email";
        }
    }
    return response;
}

// Only named application actions are dispatched. No eval or inline JS handlers.
document.addEventListener("click", event => {
    const button = event.target.closest("[data-rf-action]");
    if (!button) return;
    const name = button.dataset.rfAction;
    const arg0 = button.dataset.rfArg0;
    const arg1 = button.dataset.rfArg1;
    const simple = new Set(["logoutUser", "deleteWholeTopic", "loadTopicDetails",
        "submitEntry", "handleNewTopicClick", "closeAuthWarning", "closeTopicForm",
        "addTopic", "openBioEditor", "closeBioEditor", "saveBio"]);
    const numeric = new Set(["toggleUserRole", "toggleUserBan", "adminDeleteTopic",
        "adminDeleteEntry", "saveEditEntry", "saveEditComment"]);
    if (simple.has(name) && typeof window[name] === "function") window[name]();
    else if (numeric.has(name) && /^[1-9][0-9]*$/.test(arg0 || "") && Number.isSafeInteger(Number(arg0))) window[name](Number(arg0));
    else if (name === "switchAdminTab" && ["users", "topics", "entries"].includes(arg0)) window.switchAdminTab(arg0);
    else if (name === "loadSecurityAlerts" && typeof window.loadSecurityAlerts === "function") window.loadSecurityAlerts();
    else if (name === "testSecurityAlerts" && typeof window.testSecurityAlerts === "function") window.testSecurityAlerts();
    else if (name === "switchTab" && ["entries", "topics", "likes"].includes(arg0)) window.switchTab(arg0);
    else if (name === "openRedforumsInfo" && ["rules", "about", "help", "terms", "privacy"].includes(arg0)) window.openRedforumsInfo(arg0);
    else if (name === "applyMarkdownFormat") window.applyMarkdownFormat(arg0, arg1);
    else if (name === "copyCodeBlock") window.copyCodeBlock(button);
});

// Used whenever untrusted text is inserted into an HTML template.
function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[char]);
}

// ================= KARANLIK / AYDINLIK MOD =================

function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem(THEME_KEY, theme);
    const btn = document.getElementById("rfThemeToggle");
    if (btn) {
        btn.textContent = theme === "dark" ? "☀️ aydınlık" : "🌙 karanlık";
    }
}

function toggleTheme() {
    const current = document.documentElement.getAttribute("data-theme") || "light";
    applyTheme(current === "dark" ? "light" : "dark");
}

function initThemeSystem() {
    const saved = localStorage.getItem(THEME_KEY) || "light";
    applyTheme(saved);

    const nav = document.getElementById("headerNav") || document.querySelector(".nav-links");
    if (!nav || document.getElementById("rfThemeToggle")) return;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = "rfThemeToggle";
    btn.onclick = toggleTheme;
    btn.textContent = saved === "dark" ? "☀️ aydınlık" : "🌙 karanlık";
    btn.style.cssText = "background:rgba(255,255,255,0.18); color:white; border:1px solid rgba(255,255,255,0.4); padding:4px 10px; border-radius:14px; font-size:12px; font-weight:700; cursor:pointer; margin-left:10px;";
    nav.appendChild(btn);
}

// ================= KURALLAR & KURUMSAL MODALLAR =================

const INFO_PAGES = {
    rules: {
        title: "forum kuralları",
        html: `
            <h4>1. saygılı iletişim</h4>
            <p>diğer üyelere hakaret, tehdit, taciz veya ayrımcılık içeren paylaşımlar yasaktır.</p>
            <h4>2. yasalara uygunluk</h4>
            <p>zararlı yazılım paylaşımı, dolandırıcılık ve izinsiz veri sızıntısı gibi içerikler kesinlikle yasaktır.</p>
            <h4>3. spam ve reklam</h4>
            <p>konu dışı tekrarlayan mesajlar ve izinsiz reklam bağlantıları silinir.</p>
            <h4>4. kategori düzeni</h4>
            <p>başlıkları anlaşılır ve doğru kategori altında açmaya özen gösterin.</p>
        `
    },
    about: {
        title: "hakkında",
        html: `
            <p><strong>redforums</strong>, tarih, bilim, siyaset, yazılım ve oyun üzerine bilgi paylaşımı ve tartışma amacıyla kurulmuş bağımsız bir topluluk platformudur.</p>
        `
    },
    help: {
        title: "yardım & sss",
        html: `
            <h4>nasıl hesap oluştururum?</h4>
            <p>üst menüdeki <strong>kayıt ol</strong> sayfasından kullanıcı adı, e-posta ve güçlü bir şifre ile hesabınızı oluşturabilirsiniz.</p>
            <h4>şifremi veya profil bilgilerimi nasıl değiştiririm?</h4>
            <p>giriş yaptıktan sonra profil sayfanıza gidip <strong>biyografiyi düzenle</strong> veya <strong>şifre değiştir</strong> bölümünü kullanabilirsiniz.</p>
        `
    },
    terms: {
        title: "kullanım şartları",
        html: `
            <ul>
                <li>paylaştığınız içeriklerin sorumluluğu size aittir.</li>
                <li>hesap güvenliğinizi ve şifrenizi korumak sizin sorumluluğunuzdadır.</li>
                <li>topluluk kurallarını ihlal eden hesaplar uyarılmaksızın askıya alınabilir.</li>
            </ul>
        `
    },
    privacy: {
        title: "gizlilik bildirimi",
        html: `
            <p>verilerinize saygı duyuyoruz. redforums yalnızca hesabınızı çalıştırmak için gereken temel bilgileri saklar.</p>
            <ul>
                <li>şifreleriniz veritabanında düz metin olarak değil, şifrelenmiş (hash) olarak tutulur.</li>
                <li>kişisel verileriniz üçüncü taraf reklam şirketlerine satılmaz.</li>
                <li>oturumunuz HttpOnly çerezle yönetilir; yalnızca tema tercihiniz localStorage üzerinde saklanır.</li>
            </ul>
        `
    }
};

function ensureInfoModal() {
    let backdrop = document.getElementById("rfInfoModal");
    if (backdrop) return backdrop;

    backdrop = document.createElement("div");
    backdrop.id = "rfInfoModal";
    backdrop.style.cssText = "position:fixed; inset:0; background:rgba(0,0,0,0.65); display:none; align-items:center; justify-content:center; padding:20px; z-index:99999;";
    backdrop.innerHTML = `
        <div id="rfInfoModalCard" style="background:#fff; color:#222; border-top:4px solid #cc0000; border-radius:10px; max-width:560px; width:100%; max-height:85vh; overflow-y:auto; padding:22px; box-shadow:0 10px 30px rgba(0,0,0,0.3);">
            <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid #eee; padding-bottom:10px; margin-bottom:14px;">
                <h3 id="rfInfoModalTitle" style="color:#cc0000; font-size:18px; margin:0;">bilgi</h3>
                <button type="button" id="rfInfoModalClose" style="background:#eee; border:none; padding:5px 12px; border-radius:6px; cursor:pointer; font-weight:700;">kapat</button>
            </div>
            <div id="rfInfoModalBody" style="font-size:14px; line-height:1.6;"></div>
        </div>
    `;
    document.body.appendChild(backdrop);

    backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) backdrop.style.display = "none";
    });
    document.getElementById("rfInfoModalClose").addEventListener("click", () => {
        backdrop.style.display = "none";
    });
    return backdrop;
}

window.openRedforumsInfo = (key) => {
    const page = INFO_PAGES[key];
    if (!page) return;
    const backdrop = ensureInfoModal();
    const isDark = document.documentElement.getAttribute("data-theme") === "dark";
    const card = document.getElementById("rfInfoModalCard");
    card.style.background = isDark ? "#1a1f2b" : "#ffffff";
    card.style.color = isDark ? "#f1f5f9" : "#222222";
    document.getElementById("rfInfoModalTitle").textContent = page.title;
    document.getElementById("rfInfoModalBody").innerHTML = page.html;
    backdrop.style.display = "flex";
};

function enhanceFooter() {
    const footer = document.querySelector("footer");
    if (!footer || document.getElementById("rfFooterLinks")) return;

    const linksDiv = document.createElement("div");
    linksDiv.id = "rfFooterLinks";
    linksDiv.style.cssText = "margin-top:8px; display:flex; flex-wrap:wrap; justify-content:center; gap:14px;";
    linksDiv.innerHTML = `
        <button type="button" data-rf-action="openRedforumsInfo" data-rf-arg0="rules" style="background:none;border:none;color:inherit;cursor:pointer;font-size:12px;text-decoration:underline;">forum kuralları</button>
        <button type="button" data-rf-action="openRedforumsInfo" data-rf-arg0="about" style="background:none;border:none;color:inherit;cursor:pointer;font-size:12px;text-decoration:underline;">hakkında</button>
        <button type="button" data-rf-action="openRedforumsInfo" data-rf-arg0="help" style="background:none;border:none;color:inherit;cursor:pointer;font-size:12px;text-decoration:underline;">yardım</button>
        <button type="button" data-rf-action="openRedforumsInfo" data-rf-arg0="terms" style="background:none;border:none;color:inherit;cursor:pointer;font-size:12px;text-decoration:underline;">kullanım şartları</button>
        <button type="button" data-rf-action="openRedforumsInfo" data-rf-arg0="privacy" style="background:none;border:none;color:inherit;cursor:pointer;font-size:12px;text-decoration:underline;">gizlilik bildirimi</button>
    `;
    footer.appendChild(linksDiv);
}

// ================= ŞİFRE GÖSTER / GİZLE & ŞİFRE GÜVENLİĞİ =================

function initPasswordHelpers() {
    if (new URLSearchParams(window.location.search).get("passwordChanged") === "1") {
        const message = document.getElementById("alertBox") || document.getElementById("authAlert");
        if (message) {
            message.textContent = "Parolan yenilendi ve tüm oturumların kapatıldı. Yeni parolanla giriş yap.";
            message.className = "alert-box alert-success";
            message.style.display = "block";
        }
    }
    // 1. Şifreyi Gör butonları (giris.html & kayit.html)
    document.querySelectorAll(".toggle-pass").forEach((btn) => {
        btn.addEventListener("click", () => {
            const targetId = btn.getAttribute("data-target");
            const input = document.getElementById(targetId);
            if (!input) return;
            const isHidden = input.type === "password";
            input.type = isHidden ? "text" : "password";
            btn.textContent = isHidden ? "gizle" : "göster";
        });
    });

    // 2. Canlı şifre güvenliği ölçer (kayit.html)
    const regPassword = document.getElementById("regPassword");
    const strengthFill = document.getElementById("strengthFill");
    const strengthText = document.getElementById("strengthText");

    if (regPassword && strengthFill && strengthText) {
        regPassword.addEventListener("input", () => {
            const val = regPassword.value;
            if (!val) {
                strengthFill.style.width = "0%";
                strengthText.textContent = "şifre güvenliği: bekleniyor";
                strengthText.style.color = "#777";
                return;
            }
            let score = 0;
            if (val.length >= 12) score++;
            if (val.length >= 16) score++;
            if (/[a-z]/.test(val) && /[A-Z]/.test(val)) score++;
            if (/[0-9]/.test(val)) score++;
            if (/[^A-Za-z0-9]/.test(val)) score++;

            const levels = [
                { label: "çok zayıf", color: "#dc2626", width: "20%" },
                { label: "zayıf", color: "#ea580c", width: "40%" },
                { label: "orta", color: "#d97706", width: "60%" },
                { label: "güçlü", color: "#16a34a", width: "80%" },
                { label: "çok güçlü", color: "#059669", width: "100%" }
            ];
            const lvl = levels[Math.min(score, levels.length - 1)];
            strengthFill.style.width = lvl.width;
            strengthFill.style.backgroundColor = lvl.color;
            strengthText.textContent = `şifre güvenliği: ${lvl.label}`;
            strengthText.style.color = lvl.color;
        });
    }

    // 3. Forum kuralları linklerini bağla (kayit.html)
    document.querySelectorAll("a").forEach((a) => {
        const txt = (a.textContent || "").trim().toLowerCase();
        if (txt.includes("forum kurallar")) {
            a.addEventListener("click", (e) => {
                e.preventDefault();
                window.openRedforumsInfo("rules");
            });
        }
    });

}

// ================= ÜST MENÜ: ADMIN LİNKİ & BİLDİRİM SİSTEMİ =================

async function initNotificationsWidget() {
    const user = getCurrentUser();
    const headerNav = document.getElementById("headerNav");
    if (!user || user.must_change_password || user.email_verification_required || !headerNav) return;

    if (user.role === "admin" && !document.getElementById("adminNavLink")) {
        const adminLink = document.createElement("a");
        adminLink.id = "adminNavLink";
        adminLink.href = "admin.html";
        adminLink.textContent = "🛡️ admin";
        adminLink.style.cssText = "background:#fef08a; color:#854d0e; padding:4px 10px; border-radius:14px; font-weight:800; font-size:12px; text-decoration:none;";
        headerNav.insertBefore(adminLink, headerNav.firstChild);
    }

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
    initThemeSystem();
    initPasswordHelpers();
    enhanceFooter();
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
        const passwordConfirm = document.getElementById("regPasswordConfirm")?.value;
        const termsCheck = document.getElementById("termsCheck");
        const alertBox = document.getElementById("alertBox") || document.getElementById("authAlert");

        const showErr = (msg) => {
            if (alertBox) {
                alertBox.className = "alert-box alert-error";
                alertBox.textContent = msg;
                alertBox.style.display = "block";
            } else {
                alert(msg);
            }
        };

        if (passwordConfirm !== undefined && password !== passwordConfirm) {
            return showErr("Şifreler birbiriyle eşleşmiyor.");
        }
        if (termsCheck && !termsCheck.checked) {
            return showErr("Devam etmek için forum kurallarını kabul etmelisiniz.");
        }

        try {
            const res = await fetch(`${API_URL}/register`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ username, email, password })
            });
            const data = await res.json();

            if (!res.ok) return showErr(data.error || "Kayıt başarısız.");

            finishLogin(data);
        } catch (err) {
            showErr("Sunucuya bağlanılamadı.");
        }
    });
}

const loginForm = document.getElementById("loginForm");
if (loginForm) {
    loginForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const identifier = document.getElementById("loginIdentifier").value.trim();
        const password = document.getElementById("loginPassword").value;
        const alertBox = document.getElementById("alertBox") || document.getElementById("authAlert");

        const showErr = (msg) => {
            if (alertBox) {
                alertBox.className = "alert-box alert-error";
                alertBox.textContent = msg;
                alertBox.style.display = "block";
            } else {
                alert(msg);
            }
        };

        try {
            const res = await fetch(`${API_URL}/login`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ identifier, password })
            });
            const data = await res.json();

            if (!res.ok) return showErr(data.error || "Giriş başarısız.");

            finishLogin(data);
        } catch (err) {
            showErr("Sunucuya bağlanılamadı.");
        }
    });
}
