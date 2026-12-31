"use strict";

const { isIP } = require("node:net");
const { ipKeyGenerator } = require("express-rate-limit");

function normalizeIp(value) {
    if (typeof value !== "string" || value.length > 64 || value.includes("%")) return null;
    const address = value.trim();
    const version = isIP(address);
    if (!version) return null; // Reject lists, ports, duplicate headers and arbitrary identifiers.
    if (version === 4) return address;
    const normalized = new URL(`http://[${address}]/`).hostname.slice(1, -1);
    const mapped = /^::ffff:([a-f0-9]+):([a-f0-9]+)$/.exec(normalized);
    if (!mapped) return normalized;
    const high = parseInt(mapped[1], 16), low = parseInt(mapped[2], 16);
    return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

function createClientIdentity(env = process.env) {
    const source = env.RATE_LIMIT_IP_SOURCE || "request";
    if (!["request", "railway"].includes(source)) throw new Error("Geçersiz RATE_LIMIT_IP_SOURCE.");
    if (source === "railway" && (!env.RAILWAY_SERVICE_ID || !env.RAILWAY_ENVIRONMENT_ID)) {
        throw new Error("Railway IP modu yalnızca Railway çalışma ortamında kullanılabilir.");
    }
    const keys = new WeakMap();
    return {
        source,
        middleware(req, res, next) {
            let address;
            if (source === "railway") {
                // This is an explicit deployment trust boundary, not a claim that
                // headers authenticate a peer. Only Railway HTTP ingress may be
                // public; all other services in this environment must be trusted.
                const count = (req.rawHeaders || []).filter((_, index, headers) =>
                    index % 2 === 0 && headers[index].toLowerCase() === "x-real-ip").length;
                address = count === 1 ? normalizeIp(req.headers["x-real-ip"]) : null;
            } else {
                // Express resolves this from the socket unless an operator has
                // explicitly configured trusted proxy IPs/CIDRs for another host.
                address = normalizeIp(req.ip);
            }
            if (!address) return res.status(503).json({ error: "İstek adresi doğrulanamadı. Lütfen daha sonra tekrar deneyin." });
            // Normalize IPv4-mapped addresses; group IPv6 by /56 so rotating
            // addresses within a subscriber range cannot create fresh buckets.
            keys.set(req, ipKeyGenerator(address, 56));
            next();
        },
        keyGenerator(req) {
            const key = keys.get(req);
            if (!key) throw new Error("İstek adresi belirlenmeden hız sınırı uygulanamaz.");
            return key;
        }
    };
}

module.exports = { createClientIdentity, normalizeIp };
