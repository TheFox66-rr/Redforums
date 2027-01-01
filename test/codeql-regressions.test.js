"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { isEmailAddress } = require("../email-address");
const { installSecurity, validateApiInput } = require("../security");

test("email syntax accepts ordinary addresses and rejects malformed input", () => {
    for (const value of ["user@example.com", "first.last+tag@sub.example.com", "USER@EXAMPLE.COM"]) {
        assert.equal(isEmailAddress(value), true, value);
    }
    for (const value of [null, {}, 42, "", "@example.com", "user@", "user@example", "user@.com", "user@example.", "user@@example.com", "user name@example.com", "<user@example.com>", "user@example.com\n", "user\0@example.com"]) {
        assert.equal(isEmailAddress(value), false, String(value));
    }
});

test("email validation enforces length and handles repeated dots", () => {
    const boundary = "a".repeat(248) + "@b.com";
    assert.equal(boundary.length, 254);
    assert.equal(isEmailAddress(boundary), true);
    assert.equal(isEmailAddress("a" + boundary), false);
    for (const repeats of [1, 10, 100, 10000]) {
        assert.equal(isEmailAddress("!@!." + "!.".repeat(repeats)), false);
    }
});

test("registration rejects malformed email before reaching the handler", () => {
    let nextCalled = false;
    const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
    validateApiInput({ path: "/register", method: "POST", query: {}, body: { username: "tester", email: "!@!." + "!.".repeat(100), password: "Example-test-phrase" } }, res, () => { nextCalled = true; });
    assert.equal(nextCalled, false);
    assert.equal(res.code, 400);
});

test("server errors never log error-derived secrets and keep generic responses", t => {
    const previousOrigin = process.env.PUBLIC_ORIGIN;
    process.env.PUBLIC_ORIGIN = "https://forum.example.com";
    t.after(() => {
        if (previousOrigin === undefined) delete process.env.PUBLIC_ORIGIN;
        else process.env.PUBLIC_ORIGIN = previousOrigin;
    });
    const security = installSecurity(express(), {});
    const calls = [];
    t.mock.method(console, "error", (...args) => calls.push(args));
    const res = { headersSent: false, status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
    security.serverError(res, { code: "sensitive-error-code", name: "sensitive-name", message: "sensitive-message" });
    assert.deepEqual(calls, [["Sunucu işlemi başarısız: SERVER_REQUEST_FAILED"]]);
    assert.equal(res.code, 500);
    assert.deepEqual(res.body, { error: "İşlem tamamlanamadı." });
    security.serverError({ headersSent: true, status() { assert.fail("response already sent"); } }, new Error("private-detail"));
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1], calls[0]);
});
