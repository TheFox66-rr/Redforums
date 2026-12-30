// ================= XSS KORUMALI MARKDOWN & KOD BLOĞU MOTORU =================

function renderMarkdown(rawText) {
    if (!rawText) return "";
    // Parse raw tokens once. Generated HTML never passes through later regexes.
    // In particular, a URL must not consume the markup of an inline code token.
    function inline(text) {
        const tokens = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|https?:\/\/[^\s<>"'`*]+/g;
        let html = "";
        let offset = 0;
        for (const match of text.matchAll(tokens)) {
            html += escapeHtml(text.slice(offset, match.index));
            if (match[1] !== undefined) html += `<code class="md-inline-code">${escapeHtml(match[1])}</code>`;
            else if (match[2] !== undefined) html += `<strong>${escapeHtml(match[2])}</strong>`;
            else if (match[3] !== undefined) html += `<em>${escapeHtml(match[3])}</em>`;
            else {
                try {
                    const url = new URL(match[0]);
                    if (!["http:", "https:"].includes(url.protocol)) throw new Error("Unsupported URL");
                    html += `<a href="${escapeHtml(url.href)}" target="_blank" rel="noopener noreferrer" class="md-link">${escapeHtml(match[0])}</a>`;
                } catch { html += escapeHtml(match[0]); }
            }
            offset = match.index + match[0].length;
        }
        return html + escapeHtml(text.slice(offset));
    }
    function prose(text) {
        return text.split("\n").map(line => line.startsWith(">")
            ? `<blockquote class="md-quote">${inline(line.slice(1).trimStart())}</blockquote>`
            : inline(line)).join("\n");
    }
    const text = String(rawText);
    const fences = /```([a-zA-Z0-9+#_-]*)\n?([\s\S]*?)```/g;
    let html = "";
    let offset = 0;
    for (const match of text.matchAll(fences)) {
        html += prose(text.slice(offset, match.index));
        html += `<div class="md-code-wrapper"><div class="md-code-header">` +
            `<span class="md-code-lang">${escapeHtml(match[1] || "kod")}</span>` +
            `<button type="button" class="md-copy-btn" data-rf-action="copyCodeBlock">kopyala</button></div>` +
            `<pre class="md-code-pre"><code>${escapeHtml(match[2].replace(/\n$/, ""))}</code></pre></div>`;
        offset = match.index + match[0].length;
    }
    return html + prose(text.slice(offset));
}

// Kategori ve profil kartlarındaki kısa önizlemeler için sade metin özeti
function stripMarkdownPreview(rawText) {
    if (!rawText) return "";
    return String(rawText)
        .replace(/```[\s\S]*?```/g, " [kod bloğu] ")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/\*([^*]+)\*/g, "$1")
        .replace(/^>\s?/gm, "")
        .replace(/\s+/g, " ")
        .trim();
}

// Kod bloğu kopyalama butonu işlevi
function copyCodeBlock(btn) {
    const wrapper = btn.closest(".md-code-wrapper");
    if (!wrapper) return;
    const codeEl = wrapper.querySelector("code");
    if (!codeEl) return;

    navigator.clipboard.writeText(codeEl.textContent).then(() => {
        const oldText = btn.textContent;
        btn.textContent = "kopyalandı ✓";
        btn.classList.add("copied");
        setTimeout(() => {
            btn.textContent = oldText;
            btn.classList.remove("copied");
        }, 1600);
    });
}

// Editör araç çubuğu biçimlendirme yardımcısı
function applyMarkdownFormat(textareaId, type) {
    const ta = document.getElementById(textareaId);
    if (!ta) return;

    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const text = ta.value;
    const selected = text.substring(start, end);

    let replacement = "";
    let cursorOffset = 0;

    if (type === "bold") {
        const inner = selected || "kalın metin";
        replacement = `**${inner}**`;
        cursorOffset = selected ? replacement.length : 2;
    } else if (type === "italic") {
        const inner = selected || "italik metin";
        replacement = `*${inner}*`;
        cursorOffset = selected ? replacement.length : 1;
    } else if (type === "inlineCode") {
        const inner = selected || "değişken";
        replacement = `\`${inner}\``;
        cursorOffset = selected ? replacement.length : 1;
    } else if (type === "codeBlock") {
        const inner = selected || "// kodunuzu buraya yazın";
        const prefix = start > 0 && text[start - 1] !== "\n" ? "\n" : "";
        replacement = `${prefix}\`\`\`js\n${inner}\n\`\`\`\n`;
        cursorOffset = prefix.length + 6;
    } else if (type === "quote") {
        const inner = selected || "alıntı metni";
        const prefix = start > 0 && text[start - 1] !== "\n" ? "\n" : "";
        replacement = `${prefix}> ${inner}\n`;
        cursorOffset = replacement.length;
    }

    ta.value = text.substring(0, start) + replacement + text.substring(end);
    ta.focus();
    const newPos = selected ? start + replacement.length : start + cursorOffset;
    ta.setSelectionRange(newPos, newPos);
}
