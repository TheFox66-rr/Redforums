const urlParams = new URLSearchParams(window.location.search);
        const topicId = urlParams.get("id");
        const openCommentBoxes = new Set();
        let currentTopicCategory = "yazilim";

        function updateHeaderAuth() {
            const user = getCurrentUser();
            const headerNav = document.getElementById("headerNav");
            if (user && user.username) {
                headerNav.innerHTML = `
                    <a href="index.html">anasayfa</a>
                    <a href="profil.html?user=${encodeURIComponent(user.username)}" class="user-badge" style="text-decoration:none;">@${escapeHtml(user.username)}</a>
                    <button type="button" data-rf-action="logoutUser">çıkış yap</button>
                `;
            }
        }

        async function loadTopicDetails() {
            if (!topicId) {
                document.getElementById("topicMainTitle").textContent = "geçersiz başlık adresi.";
                return;
            }

            const user = getCurrentUser();

            try {
                const res = await fetch(`${API_URL}/topics/${encodeURIComponent(topicId)}`);
                const data = await res.json();

                if (!res.ok) {
                    document.getElementById("topicMainTitle").textContent = data.error || "başlık bulunamadı.";
                    return;
                }

                const { topic, entries } = data;
                currentTopicCategory = topic.category;
                document.title = `redforums | ${topic.title}`;
                document.getElementById("topicMainTitle").textContent = topic.title;

                const catBadge = document.getElementById("topicCatBadge");
                catBadge.textContent = `# ${topic.category}`;
                catBadge.href = `kategori.html?kat=${topic.category}`;

                const backLink = document.getElementById("backToCatLink");
                backLink.textContent = `← # ${topic.category} kategorisine dön`;
                backLink.href = `kategori.html?kat=${topic.category}`;

                const deleteTopicBtn = document.getElementById("deleteTopicBtn");
                if (user && user.username === topic.author_username) {
                    deleteTopicBtn.style.display = "inline-block";
                } else {
                    deleteTopicBtn.style.display = "none";
                }

                const container = document.getElementById("entriesContainer");
                container.innerHTML = "";

                entries.forEach((entry, index) => {
                    if (entry.comments.length > 0) openCommentBoxes.add(entry.id);

                    const card = document.createElement("div");
                    card.className = "entry-item";
                    card.id = `entry-card-${entry.id}`;

                    const body = document.createElement("div");
                    body.className = "entry-body";
                    body.id = `entry-body-${entry.id}`;
                    body.innerHTML = renderMarkdown(entry.content);

                    const footer = document.createElement("div");
                    footer.className = "entry-footer";

                    const actionsDiv = document.createElement("div");
                    actionsDiv.className = "entry-actions";

                    const likeBtn = document.createElement("button");
                    likeBtn.className = `action-btn ${entry.user_liked ? "liked" : ""}`;
                    likeBtn.innerHTML = `▲ beğen (${entry.like_count})`;
                    likeBtn.onclick = () => toggleLike(entry.id);

                    const discussBtn = document.createElement("button");
                    discussBtn.className = "action-btn";
                    discussBtn.innerHTML = `💬 tartış (${entry.comments.length})`;
                    discussBtn.onclick = () => toggleComments(entry.id);

                    actionsDiv.appendChild(likeBtn);
                    actionsDiv.appendChild(discussBtn);

                    const metaSpan = document.createElement("span");
                    metaSpan.innerHTML = `#${index + 1} • <a href="profil.html?user=${encodeURIComponent(entry.author_username)}" class="entry-author">@${escapeHtml(entry.author_username)}</a> • ${escapeHtml(entry.created_at)}`;

                    if (user && user.username === entry.author_username) {
                        const ownerSpan = document.createElement("span");
                        ownerSpan.className = "owner-controls";

                        const editBtn = document.createElement("button");
                        editBtn.className = "owner-link";
                        editBtn.textContent = "düzenle";
                        editBtn.onclick = () => startEditEntry(entry.id, entry.content);

                        const delBtn = document.createElement("button");
                        delBtn.className = "owner-link danger";
                        delBtn.textContent = "sil";
                        delBtn.onclick = () => deleteEntry(entry.id);

                        ownerSpan.appendChild(editBtn);
                        ownerSpan.appendChild(delBtn);
                        metaSpan.appendChild(ownerSpan);
                    }

                    footer.appendChild(actionsDiv);
                    footer.appendChild(metaSpan);

                    const commentsSection = document.createElement("div");
                    commentsSection.className = "comments-section";
                    commentsSection.id = `comments-box-${entry.id}`;
                    commentsSection.style.display = openCommentBoxes.has(entry.id) ? "block" : "none";

                    if (entry.comments.length === 0) {
                        const emptyMsg = document.createElement("div");
                        emptyMsg.className = "comment-meta";
                        emptyMsg.textContent = "bu entry hakkında henüz tartışma başlatılmamış. ilk cevabı sen yaz!";
                        commentsSection.appendChild(emptyMsg);
                    } else {
                        entry.comments.forEach((c) => {
                            const cItem = document.createElement("div");
                            cItem.className = "comment-item";
                            cItem.id = `comment-item-${c.id}`;

                            const cText = document.createElement("div");
                            cText.className = "comment-text";
                            cText.id = `comment-text-${c.id}`;
                            cText.innerHTML = renderMarkdown(c.content);

                            const cMeta = document.createElement("div");
                            cMeta.className = "comment-meta";

                            const leftMeta = document.createElement("span");
                            leftMeta.innerHTML = `<a href="profil.html?user=${encodeURIComponent(c.author_username)}">@${escapeHtml(c.author_username)}</a> • ${escapeHtml(c.created_at)}`;
                            cMeta.appendChild(leftMeta);

                            if (user && user.username === c.author_username) {
                                const cOwnerSpan = document.createElement("span");
                                cOwnerSpan.className = "owner-controls";

                                const cEditBtn = document.createElement("button");
                                cEditBtn.className = "owner-link";
                                cEditBtn.textContent = "düzenle";
                                cEditBtn.onclick = () => startEditComment(c.id, c.content);

                                const cDelBtn = document.createElement("button");
                                cDelBtn.className = "owner-link danger";
                                cDelBtn.textContent = "sil";
                                cDelBtn.onclick = () => deleteComment(c.id);

                                cOwnerSpan.appendChild(cEditBtn);
                                cOwnerSpan.appendChild(cDelBtn);
                                cMeta.appendChild(cOwnerSpan);
                            }

                            cItem.appendChild(cText);
                            cItem.appendChild(cMeta);
                            commentsSection.appendChild(cItem);
                        });
                    }

                    if (user) {
                        const formRow = document.createElement("div");
                        formRow.className = "comment-form-row";

                        const input = document.createElement("input");
                        input.type = "text";
                        input.className = "comment-input";
                        input.id = `comment-input-${entry.id}`;
                        input.placeholder = `@${user.username} olarak bu entry'ye cevap yaz...`;
                        input.addEventListener("keypress", (e) => {
                            if (e.key === "Enter") submitComment(entry.id);
                        });

                        const sendBtn = document.createElement("button");
                        sendBtn.type = "button";
                        sendBtn.className = "comment-send-btn";
                        sendBtn.textContent = "yanıtla";
                        sendBtn.onclick = () => submitComment(entry.id);

                        formRow.appendChild(input);
                        formRow.appendChild(sendBtn);
                        commentsSection.appendChild(formRow);
                    } else {
                        const hint = document.createElement("div");
                        hint.className = "comment-login-hint";
                        hint.innerHTML = `bu entry'ye cevap yazmak için <a href="giris.html">giriş yap</a> veya <a href="kayit.html">kayıt ol</a>.`;
                        commentsSection.appendChild(hint);
                    }

                    card.appendChild(body);
                    card.appendChild(footer);
                    card.appendChild(commentsSection);
                    container.appendChild(card);
                });

                renderReplyBox();
            } catch (err) {
                document.getElementById("topicMainTitle").textContent = "sunucuya bağlanılamadı.";
            }
        }

        function startEditEntry(entryId, oldContent) {
            const bodyEl = document.getElementById(`entry-body-${entryId}`);
            if (!bodyEl) return;

            const taId = `edit-textarea-${entryId}`;
            bodyEl.innerHTML = `
                <div class="inline-edit-box">
                    <div class="md-toolbar">
                        <button type="button" class="md-tool-btn" data-rf-action="applyMarkdownFormat" data-rf-arg0="${taId}" data-rf-arg1="bold">B</button>
                        <button type="button" class="md-tool-btn" data-rf-action="applyMarkdownFormat" data-rf-arg0="${taId}" data-rf-arg1="italic"><em>I</em></button>
                        <button type="button" class="md-tool-btn" data-rf-action="applyMarkdownFormat" data-rf-arg0="${taId}" data-rf-arg1="inlineCode">\`kod\`</button>
                        <button type="button" class="md-tool-btn" data-rf-action="applyMarkdownFormat" data-rf-arg0="${taId}" data-rf-arg1="codeBlock">&lt;/&gt; kod bloğu</button>
                        <button type="button" class="md-tool-btn" data-rf-action="applyMarkdownFormat" data-rf-arg0="${taId}" data-rf-arg1="quote">“” alıntı</button>
                    </div>
                    <textarea id="${taId}" class="inline-edit-textarea" rows="5"></textarea>
                    <div class="inline-edit-actions">
                        <button type="button" class="btn-cancel-sm" data-rf-action="loadTopicDetails">vazgeç</button>
                        <button type="button" class="btn-save-sm" data-rf-action="saveEditEntry" data-rf-arg0="${entryId}">kaydet</button>
                    </div>
                </div>
            `;
            const ta = document.getElementById(taId);
            ta.value = oldContent;
            ta.focus();
        }

        async function saveEditEntry(entryId) {
            if (!getCurrentUser()) return;
            const newContent = document.getElementById(`edit-textarea-${entryId}`).value.trim();
            if (!newContent) {
                alert("entry içeriği boş bırakılamaz.");
                return;
            }

            try {
                const res = await authFetch(`${API_URL}/entries/${entryId}`, {
                    method: "PUT",
                    body: JSON.stringify({ content: newContent })
                });
                const data = await res.json();
                if (!res.ok) {
                    alert(data.error || "güncelleme başarısız.");
                    return;
                }
                loadTopicDetails();
            } catch (err) {
                alert("sunucu bağlantı hatası.");
            }
        }

        async function deleteEntry(entryId) {
            if (!getCurrentUser()) return;
            if (!confirm("bu entry'yi silmek istediğinize emin misiniz? (eğer başlıktaki tek entry ise başlık da silinir)")) {
                return;
            }

            try {
                const res = await authFetch(`${API_URL}/entries/${entryId}`, {
                    method: "DELETE"
                });
                const data = await res.json();
                if (!res.ok) {
                    alert(data.error || "silme işlemi başarısız.");
                    return;
                }

                if (data.topicDeleted) {
                    window.location.href = `kategori.html?kat=${currentTopicCategory}`;
                } else {
                    loadTopicDetails();
                }
            } catch (err) {
                alert("sunucu bağlantı hatası.");
            }
        }

        async function deleteWholeTopic() {
            if (!getCurrentUser()) return;
            if (!confirm("bu başlığı ve altındaki tüm entry/yorumları kalıcı olarak silmek istediğinize emin misiniz?")) {
                return;
            }

            try {
                const res = await authFetch(`${API_URL}/topics/${topicId}`, {
                    method: "DELETE"
                });
                const data = await res.json();
                if (!res.ok) {
                    alert(data.error || "başlık silinemedi.");
                    return;
                }
                window.location.href = `kategori.html?kat=${currentTopicCategory}`;
            } catch (err) {
                alert("sunucu bağlantı hatası.");
            }
        }

        function startEditComment(commentId, oldContent) {
            const textEl = document.getElementById(`comment-text-${commentId}`);
            if (!textEl) return;

            textEl.innerHTML = `
                <div class="comment-form-row" style="margin-top:4px; margin-bottom:6px;">
                    <input type="text" id="edit-comment-input-${commentId}" class="comment-input">
                    <button type="button" class="btn-save-sm" data-rf-action="saveEditComment" data-rf-arg0="${commentId}">kaydet</button>
                    <button type="button" class="btn-cancel-sm" data-rf-action="loadTopicDetails">iptal</button>
                </div>
            `;
            const inp = document.getElementById(`edit-comment-input-${commentId}`);
            inp.value = oldContent;
            inp.focus();
        }

        async function saveEditComment(commentId) {
            if (!getCurrentUser()) return;
            const newContent = document.getElementById(`edit-comment-input-${commentId}`).value.trim();
            if (!newContent) return;

            try {
                const res = await authFetch(`${API_URL}/comments/${commentId}`, {
                    method: "PUT",
                    body: JSON.stringify({ content: newContent })
                });
                if (res.ok) loadTopicDetails();
            } catch (err) {
                alert("yorum güncellenemedi.");
            }
        }

        async function deleteComment(commentId) {
            if (!getCurrentUser()) return;
            if (!confirm("bu yorumu silmek istediğinize emin misiniz?")) return;

            try {
                const res = await authFetch(`${API_URL}/comments/${commentId}`, {
                    method: "DELETE"
                });
                if (res.ok) loadTopicDetails();
            } catch (err) {
                alert("yorum silinemedi.");
            }
        }

        async function toggleLike(entryId) {
            if (!getCurrentUser()) {
                alert("entry beğenmek için önce üye girişi yapmalısın!");
                window.location.href = "giris.html";
                return;
            }

            try {
                const res = await authFetch(`${API_URL}/entries/${entryId}/like`, {
                    method: "POST"
                });
                if (res.ok) loadTopicDetails();
            } catch (err) {
                alert("sunucu hatası.");
            }
        }

        function toggleComments(entryId) {
            const box = document.getElementById(`comments-box-${entryId}`);
            if (!box) return;

            if (box.style.display === "none") {
                box.style.display = "block";
                openCommentBoxes.add(entryId);
                const inp = document.getElementById(`comment-input-${entryId}`);
                if (inp) inp.focus();
            } else {
                box.style.display = "none";
                openCommentBoxes.delete(entryId);
            }
        }

        async function submitComment(entryId) {
            if (!getCurrentUser()) return;
            const input = document.getElementById(`comment-input-${entryId}`);
            const content = input.value.trim();
            if (!content) return;

            try {
                const res = await authFetch(`${API_URL}/entries/${entryId}/comments`, {
                    method: "POST",
                    body: JSON.stringify({ content: content })
                });
                if (res.ok) {
                    openCommentBoxes.add(entryId);
                    loadTopicDetails();
                }
            } catch (err) {
                alert("yorum gönderilemedi.");
            }
        }

        function renderReplyBox() {
            const user = getCurrentUser();
            const replySection = document.getElementById("replySection");

            if (!user) {
                replySection.innerHTML = `
                    <h3>bu başlığa yeni entry gir</h3>
                    <div class="info-banner" style="margin-bottom: 14px;">
                        bu başlığa düşüncelerini yazmak için üye girişi yapmalısın.
                    </div>
                    <a href="giris.html" class="btn-red" style="display:inline-block; width:auto; padding:9px 18px; text-decoration:none; margin-right:8px;">giriş yap</a>
                    <a href="kayit.html" class="btn-outline" style="display:inline-block; width:auto; padding:8px 18px;">kayıt ol</a>
                `;
                return;
            }

            replySection.innerHTML = `
                <h3>@${escapeHtml(user.username)} olarak başlığa yeni entry gir</h3>
                <div class="form-group">
                    <div class="md-toolbar">
                        <button type="button" class="md-tool-btn" data-rf-action="applyMarkdownFormat" data-rf-arg0="newEntryContent" data-rf-arg1="bold">B</button>
                        <button type="button" class="md-tool-btn" data-rf-action="applyMarkdownFormat" data-rf-arg0="newEntryContent" data-rf-arg1="italic"><em>I</em></button>
                        <button type="button" class="md-tool-btn" data-rf-action="applyMarkdownFormat" data-rf-arg0="newEntryContent" data-rf-arg1="inlineCode">\`kod\`</button>
                        <button type="button" class="md-tool-btn" data-rf-action="applyMarkdownFormat" data-rf-arg0="newEntryContent" data-rf-arg1="codeBlock">&lt;/&gt; kod bloğu</button>
                        <button type="button" class="md-tool-btn" data-rf-action="applyMarkdownFormat" data-rf-arg0="newEntryContent" data-rf-arg1="quote">“” alıntı</button>
                    </div>
                    <textarea id="newEntryContent" rows="5" placeholder="bu başlık hakkındaki kendi görüşünü yaz... (kod bloğu için üstteki </> butonunu kullanabilirsin)"></textarea>
                </div>
                <button type="button" class="btn-red" style="width:auto; padding:10px 22px;" data-rf-action="submitEntry">entry'yi yayınla</button>
            `;
        }

        async function submitEntry() {
            if (!getCurrentUser()) return;
            const textarea = document.getElementById("newEntryContent");
            const content = textarea.value.trim();
            if (!content) {
                alert("lütfen boş entry göndermeyin.");
                return;
            }

            try {
                const res = await authFetch(`${API_URL}/topics/${topicId}/entries`, {
                    method: "POST",
                    body: JSON.stringify({ content: content })
                });
                if (res.ok) {
                    textarea.value = "";
                    loadTopicDetails();
                }
            } catch (err) {
                alert("sunucu bağlantı hatası.");
            }
        }

        updateHeaderAuth();
        loadTopicDetails();
