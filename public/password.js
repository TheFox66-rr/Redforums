"use strict";

(() => {
    const section = document.getElementById("password-settings");
    const form = document.getElementById("passwordChangeForm");
    const user = getCurrentUser();
    const target = new URLSearchParams(window.location.search).get("user") || user?.username;
    if (!section || !form || !user || target.toLowerCase() !== user.username.toLowerCase()) return;
    section.hidden = false;
    if (user.must_change_password) {
        document.getElementById("passwordNotice").textContent =
            "Güvenlik güncellemesi nedeniyle devam etmeden önce parolanı yenilemelisin. Yeni parolanı yalnızca bu formda belirle.";
    }
    form.addEventListener("submit", async event => {
        event.preventDefault();
        const button = document.getElementById("passwordChangeButton");
        const result = document.getElementById("passwordResult");
        const currentPassword = document.getElementById("currentPassword").value;
        const newPassword = document.getElementById("newPassword").value;
        const confirmation = document.getElementById("confirmNewPassword").value;
        result.textContent = "";
        if (newPassword !== confirmation) {
            result.textContent = "Yeni parolalar eşleşmiyor.";
            return;
        }
        if (newPassword.length < 12 || new TextEncoder().encode(newPassword).length > 72 || !newPassword.trim()) {
            result.textContent = "Yeni parola en az 12 karakter, en fazla 72 UTF-8 bayt olmalı.";
            return;
        }
        button.disabled = true;
        try {
            const response = await authFetch(`${API_URL}/account/password`, {
                method: "PUT", body: JSON.stringify({ currentPassword, newPassword })
            });
            const data = await response.json();
            if (!response.ok) {
                result.textContent = data.error || "Parola değiştirilemedi.";
                return;
            }
            form.reset();
            saveSession({ user: null, csrfToken: null });
            window.location.href = "giris.html?passwordChanged=1";
        } catch {
            result.textContent = "Bağlantı kurulamadı. Tekrar denemeden önce bağlantını kontrol et.";
        } finally {
            button.disabled = false;
        }
    });
})();
