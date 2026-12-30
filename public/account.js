"use strict";

(() => {
    const page = document.body.dataset.accountPage;
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const token = fragment.get("token") || "";
    if (window.location.hash) history.replaceState(null, "", window.location.pathname + window.location.search);
    const validToken = /^[a-f0-9]{64}$/.test(token);
    let recoveryCodes = [];
    const show = (id, message) => { document.getElementById(id).textContent = message; };
    const value = id => document.getElementById(id).value;
    async function send(url, data, authenticated = false) {
        const options = { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data), credentials: "same-origin" };
        const response = authenticated ? await authFetch(url, options) : await fetch(url, options);
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "İşlem tamamlanamadı.");
        return body;
    }
    function bind(formId, resultId, handler) {
        const form = document.getElementById(formId);
        form?.addEventListener("submit", async event => {
            event.preventDefault();
            const buttons = [...form.querySelectorAll("button")];
            if (buttons.some(button => button.disabled)) return;
            buttons.forEach(button => { button.disabled = true; });
            show(resultId, "İşlem yapılıyor…");
            try { await handler(event); }
            catch (error) { show(resultId, error.message || "Bağlantı kurulamadı."); }
            finally { buttons.forEach(button => { button.disabled = false; }); }
        });
    }
    function displayRecovery(data) {
        document.getElementById("securityActions").hidden = true;
        document.getElementById("recoveryCard").hidden = false;
        recoveryCodes = data.recoveryCodes;
        const list = document.getElementById("recoveryCodes");
        list.replaceChildren();
        recoveryCodes.forEach(code => {
            const item = document.createElement("li"); item.textContent = code; list.appendChild(item);
        });
        document.querySelectorAll('input[type="password"]').forEach(input => { input.value = ""; });
        show("securityResult", data.message);
        saveSession({ user: null, csrfToken: null });
    }
    if (page === "forgot") {
        void fetch("/api/auth/config").then(response => response.json()).then(config => {
            if (!config.emailReady) {
                document.querySelector("#forgotForm button").disabled = true;
                show("forgotResult", "Parola sıfırlama e-postaları henüz etkinleştirilmedi. Lütfen daha sonra tekrar dene.");
            }
        }).catch(() => show("forgotResult", "Sunucuya bağlanılamadı."));
        bind("forgotForm", "forgotResult", async () => {
            const result = await send("/api/password/forgot", { email: value("resetEmail").trim() });
            show("forgotResult", result.message);
        });
    }
    if (page === "reset") {
        if (!validToken) {
            document.querySelector("#resetForm button").disabled = true;
            show("resetResult", "Geçerli bir sıfırlama bağlantısı yok. E-postandaki bağlantıyı yeniden aç veya yeni bağlantı iste.");
        }
        bind("resetForm", "resetResult", async () => {
            if (value("resetNewPassword") !== value("resetConfirmPassword")) throw new Error("Yeni parolalar eşleşmiyor.");
            const result = await send("/api/password/reset", { token, newPassword: value("resetNewPassword"), code: value("resetFactor").trim() });
            document.getElementById("resetForm").reset();
            show("resetResult", result.message);
            document.getElementById("resetForm").hidden = true;
            // Leave the success message visible after clearing password fields.
            const notice = document.createElement("p"); notice.className = "result"; notice.textContent = result.message;
            document.getElementById("resetForm").after(notice);
        });
    }
    if (page === "mfa-login") {
        bind("mfaLoginForm", "mfaLoginResult", async () => {
            const result = await send("/api/login/mfa", { code: value("loginFactor").trim() });
            saveSession(result);
            document.getElementById("mfaLoginForm").reset();
            window.location.href = postLoginUrl(result.user);
        });
    }
    if (page !== "security") return;
    if (validToken) {
        document.getElementById("verifyCard").hidden = false;
        document.getElementById("verifyEmailButton").addEventListener("click", async event => {
            event.target.disabled = true;
            try {
                const result = await send("/api/email/verify", { token });
                show("verifyResult", result.message);
                document.getElementById("securityActions").hidden = true;
                saveSession({ user: null, csrfToken: null });
            } catch (error) { show("verifyResult", error.message); event.target.disabled = false; }
        });
    }
    const user = getCurrentUser();
    if (!user) {
        show("securityResult", validToken ? "Yukarıdaki bağlantıyı onaylayabilirsin; diğer ayarlar için giriş yap." : "Hesap güvenliği ayarları için giriş yap.");
        document.getElementById("securityLogin").hidden = false;
        return;
    }
    void authFetch("/api/account/security").then(async response => {
        const state = await response.json();
        if (!response.ok) throw new Error(state.error);
        show("securityResult", state.mustChangePassword ? "Önce profilindeki parola yenileme işlemini tamamla." : "E-posta adresini ve giriş güvenliğini buradan yönetebilirsin.");
        if (state.mustChangePassword) return;
        document.getElementById("securityActions").hidden = false;
        show("accountEmail", state.email);
        show("emailStatus", state.emailVerified ? "E-posta adresin doğrulanmış." : "E-posta adresin henüz doğrulanmadı.");
        document.getElementById("sendVerification").disabled = !state.emailReady || state.emailVerified;
        document.querySelector("#changeEmailForm button").disabled = !state.emailReady;
        if (!state.emailReady) show("emailResult", "E-posta gönderimi henüz etkin değil.");
        document.getElementById("mfaSetupArea").hidden = state.mfaEnabled;
        document.getElementById("mfaManageArea").hidden = !state.mfaEnabled;
        document.querySelector("#mfaSetupForm button").disabled = !state.totpReady || (!state.emailVerified && state.emailReady);
        show("mfaStatus", state.mfaEnabled ? "İki aşamalı doğrulama etkin." : state.totpReady ? "İki aşamalı doğrulamayı uygulama koduyla etkinleştirebilirsin." : "İki aşamalı doğrulama henüz kullanıma hazır değil.");
        if (!state.emailVerified && state.emailReady) show("mfaStatus", "Kuruluma başlamadan önce e-posta adresini doğrula.");
        show("recoveryCount", `${state.recoveryCodesRemaining} kullanılmamış kurtarma kodu var.`);
    }).catch(error => show("securityResult", error.message || "Ayarlar yüklenemedi."));
    document.getElementById("sendVerification").addEventListener("click", async event => {
        event.target.disabled = true;
        try { show("emailResult", (await send("/api/account/email/send", {}, true)).message); }
        catch (error) { show("emailResult", error.message); }
        finally { event.target.disabled = false; }
    });
    bind("changeEmailForm", "changeEmailResult", async () => {
        const result = await send("/api/account/email/change", { email: value("newEmail").trim(), currentPassword: value("emailPassword"), code: value("emailFactor").trim() }, true);
        document.getElementById("changeEmailForm").reset(); show("changeEmailResult", result.message);
    });
    bind("mfaSetupForm", "setupResult", async () => {
        const result = await send("/api/account/mfa/setup", { currentPassword: value("setupPassword") }, true);
        document.getElementById("setupPassword").value = "";
        document.getElementById("mfaSecretArea").hidden = false;
        document.getElementById("totpQr").src = result.qrDataUrl;
        show("totpSecret", result.secret); show("setupResult", result.message);
    });
    bind("mfaConfirmForm", "confirmResult", async () => {
        const result = await send("/api/account/mfa/confirm", { code: value("confirmFactor").trim() }, true);
        document.getElementById("totpQr").removeAttribute("src"); show("totpSecret", "");
        displayRecovery(result);
    });
    bind("mfaManageForm", "manageResult", async event => {
        const action = event.submitter?.value;
        if (!["disable", "recovery"].includes(action)) throw new Error("Yapılacak işlemi seç.");
        const result = await send(`/api/account/mfa/${action}`, { currentPassword: value("managePassword"), code: value("manageFactor").trim() }, true);
        document.getElementById("mfaManageForm").reset();
        if (result.recoveryCodes) displayRecovery(result);
        else { saveSession({ user: null, csrfToken: null }); window.location.href = "giris.html"; }
    });
    document.getElementById("downloadRecovery").addEventListener("click", () => {
        if (!recoveryCodes.length) return;
        const blob = new Blob(["RedForums kurtarma kodları — gizli tut. Her kod tek kullanımlıktır.\n\n" + recoveryCodes.join("\n")], { type: "text/plain;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a"); link.href = url; link.download = "redforums-kurtarma-kodlari.txt"; link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
})();
