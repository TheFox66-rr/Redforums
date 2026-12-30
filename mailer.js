"use strict";

const nodemailer = require("nodemailer");

function createMailer(env = process.env, { smtpTransport, fetchImpl = fetch } = {}) {
    const provider = env.MAIL_PROVIDER || (env.RESEND_API_KEY ? "resend" : env.SMTP_HOST ? "smtp" : "none");
    if (!["none", "smtp", "resend"].includes(provider)) throw new Error("Geçersiz MAIL_PROVIDER.");
    const from = env.MAIL_FROM || "";
    if (/[\r\n]/.test(from)) throw new Error("Geçersiz gönderici adresi.");
    const origin = env.PUBLIC_ORIGIN || "";
    const enabled = Boolean(from && origin && (provider === "resend" ? env.RESEND_API_KEY :
        provider === "smtp" && env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS));
    let transport = smtpTransport;
    if (enabled && provider === "smtp" && !transport) {
        const port = Number(env.SMTP_PORT || 587);
        if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Geçersiz SMTP_PORT.");
        transport = nodemailer.createTransport({
            host: env.SMTP_HOST, port, secure: port === 465,
            requireTLS: port !== 465, ignoreTLS: false,
            tls: { minVersion: "TLSv1.2", rejectUnauthorized: true },
            auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
            connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 20000,
            disableFileAccess: true, disableUrlAccess: true,
            logger: false, debug: false
        });
    }
    return {
        enabled, provider, origin,
        async send({ to, subject, text }) {
            if (!enabled) throw new Error("E-posta gönderimi ayarlanmadı.");
            if (/[\r\n]/.test(to + subject)) throw new Error("Geçersiz e-posta başlığı.");
            if (provider === "smtp") {
                await transport.sendMail({ from, to, subject, text, disableFileAccess: true, disableUrlAccess: true });
            } else {
                const response = await fetchImpl("https://api.resend.com/emails", {
                    method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
                    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
                    body: JSON.stringify({ from, to: [to], subject, text })
                });
                if (!response.ok) {
                    const error = new Error("E-posta sağlayıcısı isteği kabul etmedi.");
                    error.code = "MAIL_DELIVERY_FAILED";
                    throw error;
                }
                await response.body?.cancel();
            }
        }
    };
}
module.exports = { createMailer };
