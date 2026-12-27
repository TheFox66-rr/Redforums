// ================= XSS KORUMALI MARKDOWN & KOD BLOĞU MOTORU =================

function escapeHtml(str) {
    return String(str || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function renderMarkdown(rawText) {
    if (!rawText) return "";

    const codeBlocks = [];
    // 1. Çok satırlı kod bloklarını (```dil ... ```) önce yakala ve güvenli yer tutuculara al
    let processed = String(rawText).replace(/```([a-zA-Z0-9+#_-]*)\n?([\s\S]*?)```/g, (_, lang, code) => {
        const cleanLang = escapeHtml((lang || "kod").trim());
        const cleanCode = escapeHtml(code.replace(/\n$/, ""));
        const blockHtml = `
            <div class="md-code-wrapper">
                <div class="md-code-header">
                    <span class="md-code-lang">${cleanLang}</span>
                    <button type="button" class="md-copy-btn" onclick="copyCodeBlock(this)">kopyala</button>
                </div>
                <pre class="md-code-pre"><code>${cleanCode}</code></pre>
            </div>
        `;
        const placeholder = `@@MD_CODE_BLOCK_${codeBlocks.length}@@`;
        codeBlocks.push(blockHtml);
        return placeholder;
    });

    // 2. Kalan tüm metni XSS'e karşı HTML escape işleminden geçir
    processed = escapeHtml(processed);

    // 3. Satır içi kod (`kod`)
    processed = processed.replace(/`([^`\n]+)`/g, '<code class="md-inline-code">$1</code>');

    // 4. Alıntı satırları (> alıntı) — escape sonrası '&gt; ' olarak görünür
    processed = processed.replace(/^&gt;\s?(.*)$/gm, '<blockquote class="md-quote">$1</blockquote>');

    // 5. Kalın (**metin**) ve İtalik (*metin*)
    processed = processed.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
    processed = processed.replace(/\*([^*\n]+)\*/g, "<em>$1</em>");

    // 6. Güvenli URL bağlantıları (yalnızca http:// ve https://)
    processed = processed.replace(
        /(https?:\/\/[^\s<]+)/g,
        '<a href="$1" target="_blank" rel="noopener noreferrer" class="md-link">$1</a>'
    );

    // 7. Kod bloklarını yer tutucularına geri yerleştir
    codeBlocks.forEach((html, idx) => {
        processed = processed.replace(`@@MD_CODE_BLOCK_${idx}@@`, html);
    });

    return processed;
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