const urlParams = new URLSearchParams(window.location.search);
        const currentCategory = (urlParams.get("kat") || "yazilim").toLowerCase();

        document.getElementById("category-title").textContent = `# ${currentCategory}`;
        document.title = `redforums | # ${currentCategory}`;

        const searchInput = document.getElementById("categorySearchInput");
        const clearSearchBtn = document.getElementById("clearSearchBtn");
        const searchStatusInfo = document.getElementById("searchStatusInfo");
        searchInput.placeholder = `# ${currentCategory} içinde başlık veya entry ara...`;

        function updateHeaderAuth() {
            const currentUser = getCurrentUser();
            const headerNav = document.getElementById("headerNav");
            if (currentUser && currentUser.username) {
                headerNav.innerHTML = `
                    <a href="index.html">anasayfa</a>
                    <a href="profil.html?user=${encodeURIComponent(currentUser.username)}" class="user-badge" style="text-decoration:none;">@${escapeHtml(currentUser.username)}</a>
                    <button type="button" data-rf-action="logoutUser">çıkış yap</button>
                `;
            }
        }

        async function loadTopicsFromDB(query = "") {
            const container = document.getElementById("topics-container");
            const cleanQuery = query.trim().toLocaleLowerCase("tr-TR");

            let endpoint = `${API_URL}/topics?category=${encodeURIComponent(currentCategory)}`;
            if (cleanQuery) {
                endpoint += `&q=${encodeURIComponent(cleanQuery)}`;
            }

            try {
                const res = await fetch(endpoint);
                const topics = await res.json();

                container.innerHTML = "";

                if (cleanQuery) {
                    searchStatusInfo.style.display = "block";
                    searchStatusInfo.textContent = `"${cleanQuery}" araması için # ${currentCategory} kategorisinde ${topics.length} sonuç bulundu.`;
                } else {
                    searchStatusInfo.style.display = "none";
                }

                if (!topics || topics.length === 0) {
                    const emptyText = cleanQuery
                        ? `"${cleanQuery}" ile eşleşen bir başlık veya entry bulunamadı.`
                        : `bu kategoride henüz veritabanına kayıtlı başlık yok. ilk başlığı sen aç!`;
                    container.innerHTML = `<div class="topic-card"><p class="topic-content">${escapeHtml(emptyText)}</p></div>`;
                    return;
                }

                topics.forEach((topic) => {
                    const card = document.createElement("div");
                    card.className = "topic-card";

                    if (cleanQuery && !topic.title.toLocaleLowerCase("tr-TR").includes(cleanQuery)) {
                        const matchBadge = document.createElement("div");
                        matchBadge.className = "match-hint-badge";
                        matchBadge.textContent = "entry içeriğinde eşleşti";
                        card.appendChild(matchBadge);
                    }

                    const titleRow = document.createElement("div");
                    titleRow.className = "topic-title-row";

                    const titleLink = document.createElement("a");
                    titleLink.className = "topic-title";
                    titleLink.href = `baslik.html?id=${topic.id}`;
                    titleLink.textContent = topic.title;

                    const badge = document.createElement("span");
                    badge.className = "entry-count-badge";
                    badge.textContent = `${topic.entry_count} entry`;

                    titleRow.appendChild(titleLink);
                    titleRow.appendChild(badge);

                    const contentDiv = document.createElement("div");
                    contentDiv.className = "topic-content";
                    contentDiv.textContent = stripMarkdownPreview(topic.first_entry || "");

                    const metaDiv = document.createElement("div");
                    metaDiv.className = "topic-meta";
                    metaDiv.innerHTML = `<a href="profil.html?user=${encodeURIComponent(topic.author_username)}" style="color:#cc0000; font-weight:700; text-decoration:none;">@${escapeHtml(topic.author_username)}</a><span>${escapeHtml(topic.created_at)}</span>`;

                    card.appendChild(titleRow);
                    card.appendChild(contentDiv);
                    card.appendChild(metaDiv);
                    container.appendChild(card);
                });
            } catch (error) {
                container.innerHTML = '<div class="topic-card"><p class="topic-content">sunucuya bağlanılamadı. terminalde node server.js çalıştığından emin olun.</p></div>';
            }
        }

        let searchTimeout = null;
        searchInput.addEventListener("input", () => {
            const val = searchInput.value;
            clearSearchBtn.style.display = val.length > 0 ? "block" : "none";

            clearTimeout(searchTimeout);
            searchTimeout = setTimeout(() => {
                loadTopicsFromDB(val);
            }, 300);
        });

        clearSearchBtn.addEventListener("click", () => {
            searchInput.value = "";
            clearSearchBtn.style.display = "none";
            searchInput.focus();
            loadTopicsFromDB("");
        });

        function handleNewTopicClick() {
            const currentUser = getCurrentUser();
            const authBox = document.getElementById("authRequiredBox");
            const topicForm = document.getElementById("topicForm");

            if (!currentUser) {
                topicForm.style.display = "none";
                authBox.style.display = (authBox.style.display === "block") ? "none" : "block";
                return;
            }

            authBox.style.display = "none";
            topicForm.style.display = (topicForm.style.display === "block") ? "none" : "block";
            if (topicForm.style.display === "block") document.getElementById("topicTitleInput").focus();
        }

        function closeAuthWarning() { document.getElementById("authRequiredBox").style.display = "none"; }
        function closeTopicForm() { document.getElementById("topicForm").style.display = "none"; }

        async function addTopic() {
            const currentUser = getCurrentUser();
            if (!currentUser) return;

            const titleInput = document.getElementById("topicTitleInput");
            const contentInput = document.getElementById("topicContentInput");
            const title = titleInput.value.trim();
            const content = contentInput.value.trim();

            if (!title || !content) {
                alert("lütfen hem konu başlığını hem de içeriği doldurun!");
                return;
            }

            try {
                const res = await authFetch(`${API_URL}/topics`, {
                    method: "POST",
                    body: JSON.stringify({
                        category: currentCategory,
                        title: title,
                        content: content
                    })
                });

                const data = await res.json();
                if (!res.ok) {
                    alert(data.error || "Başlık eklenemedi.");
                    return;
                }

                titleInput.value = "";
                contentInput.value = "";
                searchInput.value = "";
                clearSearchBtn.style.display = "none";
                closeTopicForm();
                loadTopicsFromDB("");
            } catch (err) {
                alert("Sunucu bağlantı hatası.");
            }
        }

        updateHeaderAuth();
        loadTopicsFromDB("");
