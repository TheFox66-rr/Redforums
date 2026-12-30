"use strict";
try {
    document.documentElement.setAttribute("data-theme", localStorage.getItem("redforums_theme") === "dark" ? "dark" : "light");
} catch { document.documentElement.setAttribute("data-theme", "light"); }
