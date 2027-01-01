"use strict";

// Bounded, linear-time syntax check. Ownership is verified by an email link.
function isEmailAddress(value) {
    if (typeof value !== "string" || value.length > 254 || /[\s<>"\u0000-\u001f\u007f]/u.test(value)) return false;
    const at = value.indexOf("@");
    if (at < 1 || at !== value.lastIndexOf("@")) return false;
    const dot = value.lastIndexOf(".");
    return dot > at + 1 && dot < value.length - 1;
}

module.exports = { isEmailAddress };
