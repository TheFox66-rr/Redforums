const urlParams = new URLSearchParams(window.location.search);
        const loggedUser = getCurrentUser();
        const targetUsername = (urlParams.get("user") || (loggedUser ? loggedUser.username : "")).toLowerCase();

        function updateHeaderAuth() {
            const headerNav = document.getElementById("headerNav");
            if (loggedUser && loggedUser.username) {
                headerNav.innerHTML = `
                    <a href="index.html">anasayfa</a>
                    <a href="profil.html?user=${encodeURIComponent(loggedUser.username)}" class="user-badge" style="text-decoration:none;">@${escapeHtml(loggedUser.username)}</a>
                    <button type="button" data-rf-action="logoutUser">çıkış yap</button>
                `;
            }
        }

        let profileData = null;
        let currentTab = "entries";

        async function loadProfile() {
            if (!targetUsername) {
                document.getElementById("profileUsername").textContent = "kullanıcı belirtilmedi.";
                return;
            }


            try {
                const res = await fetch(`${API_URL}/users/${encodeURIComponent(targetUsername)}`);
                const data = await res.json();

                if (!res.ok) {
                    document.getElementById("profileUsername").textContent = data.error || "kullanıcı bulunamadı.";
                    return;
                }

                profileData = data;
                const { profile, isOwner, stats, recommendations } = data;

                document.title = `redforums | @${profile.username}`;
                document.getElementById("avatarInitial").textContent = profile.username.charAt(0);
                document.getElementById("profileUsername").textContent = `@${profile.username}`;
                document.getElementById("profileJoined").textContent = `katılım tarihi: ${profile.created_at || "2026"}`;

                const bioTextEl = document.getElementById("bioText");
                if (profile.bio && profile.bio.trim().length > 0) {
                    bioTextEl.textContent = profile.bio;
                    bioTextEl.classList.remove("bio-empty");
                } else {
                    bioTextEl.textContent = isOwner ? "kendini tanıtan kısa bir biyografi ekleyebilirsin." : "bu kullanıcı henüz biyografi eklememiş.";
                    bioTextEl.classList.add("bio-empty");
                }

                if (isOwner) {
                    document.getElementById("editBioBtn").style.display = "inline-block";
                    document.getElementById("tab-likes").style.display = "inline-block";
                    document.getElementById("recCardTitle").textContent = "ilgini çekebilecek tartışmalar";
                }

                document.getElementById("statEntries").textContent = stats.entryCount;
                document.getElementById("statTopics").textContent = stats.topicCount;
                document.getElementById("statLikes").textContent = stats.likesReceived;
                document.getElementById("statFavCat").textContent = stats.favoriteCategory !== "-" ? `# ${stats.favoriteCategory}` : "-";

                renderTabContent();
                renderRecommendations(recommendations);
            } catch (err) {
                document.getElementById("profileUsername").textContent = "sunucuya bağlanılamadı.";
            }
        }

        function switchTab(tabName) {
            currentTab = tabName;
            document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
            document.getElementById(`tab-${tabName}`).classList.add("active");
            renderTabContent();
        }

        function renderTabContent() {
            if (!profileData) return;
            const container = document.getElementById("tabContentContainer");
            container.innerHTML = "";

            if (currentTab === "entries") {
                if (profileData.entries.length === 0) {
                    container.innerHTML = '<div class="profile-item-card"><p class="item-body">henüz girilmiş bir entry bulunmuyor.</p></div>';
                    return;
                }
                profileData.entries.forEach(e => {
                    const card = document.createElement("div");
                    card.className = "profile-item-card";
                    card.innerHTML = `
                        <a href="baslik.html?id=${e.topic_id}" class="item-topic-link">
                            <span class="item-cat-pill"># ${escapeHtml(e.category)}</span> ${escapeHtml(e.topic_title)}
                        </a>
                        <div class="item-body"></div>
                        <div class="item-meta">
                            <span>▲ ${e.like_count} beğeni</span>
                            <span>${escapeHtml(e.created_at)}</span>
                        </div>
                    `;
                    card.querySelector(".item-body").innerHTML = renderMarkdown(e.content);
                    container.appendChild(card);
                });
            } else if (currentTab === "topics") {
                if (profileData.topics.length === 0) {
                    container.innerHTML = '<div class="profile-item-card"><p class="item-body">henüz açılmış bir başlık bulunmuyor.</p></div>';
                    return;
                }
                profileData.topics.forEach(t => {
                    const card = document.createElement("div");
                    card.className = "profile-item-card";
                    card.innerHTML = `
                        <a href="baslik.html?id=${t.id}" class="item-topic-link">
                            <span class="item-cat-pill"># ${escapeHtml(t.category)}</span> ${escapeHtml(t.title)}
                        </a>
                        <div class="item-meta">
                            <span>${t.entry_count} entry</span>
                            <span>${escapeHtml(t.created_at)}</span>
                        </div>
                    `;
                    container.appendChild(card);
                });
            } else if (currentTab === "likes") {
                if (profileData.likedEntries.length === 0) {
                    container.innerHTML = '<div class="profile-item-card"><p class="item-body">henüz beğenilen bir entry yok.</p></div>';
                    return;
                }
                profileData.likedEntries.forEach(l => {
                    const card = document.createElement("div");
                    card.className = "profile-item-card";
                    card.innerHTML = `
                        <a href="baslik.html?id=${l.topic_id}" class="item-topic-link">
                            <span class="item-cat-pill"># ${escapeHtml(l.category)}</span> ${escapeHtml(l.topic_title)}
                        </a>
                        <div class="item-body"></div>
                        <div class="item-meta">
                            <span>yazar: <a href="profil.html?user=${encodeURIComponent(l.author_username)}" style="color:#cc0000; font-weight:700; text-decoration:none;">@${escapeHtml(l.author_username)}</a></span>
                            <span>${escapeHtml(l.created_at)}</span>
                        </div>
                    `;
                    card.querySelector(".item-body").innerHTML = renderMarkdown(l.content);
                    container.appendChild(card);
                });
            }
        }

        function renderRecommendations(recs) {
            const recContainer = document.getElementById("recommendationsContainer");
            recContainer.innerHTML = "";

            if (!recs || recs.length === 0) {
                recContainer.innerHTML = '<p style="font-size: 13px; color: #777;">şu an için yeni tartışma önerisi bulunmuyor; tüm konulara zaten katılmışsın!</p>';
                return;
            }

            recs.forEach(r => {
                const div = document.createElement("div");
                div.className = "rec-item";

                const link = document.createElement("a");
                link.className = "rec-title";
                link.href = `baslik.html?id=${r.id}`;
                link.textContent = r.title;

                const snippet = document.createElement("div");
                snippet.className = "rec-snippet";
                snippet.textContent = stripMarkdownPreview(r.first_entry || "");

                const reasonBadge = document.createElement("span");
                reasonBadge.className = "rec-reason";
                reasonBadge.textContent = `${r.reason} • ${r.entry_count} entry`;

                div.appendChild(link);
                div.appendChild(snippet);
                div.appendChild(reasonBadge);
                recContainer.appendChild(div);
            });
        }

        function openBioEditor() {
            document.getElementById("bioDisplayBox").style.display = "none";
            document.getElementById("bioEditForm").style.display = "block";
            const input = document.getElementById("bioInput");
            input.value = (profileData && profileData.profile.bio) ? profileData.profile.bio : "";
            input.focus();
        }

        function closeBioEditor() {
            document.getElementById("bioEditForm").style.display = "none";
            document.getElementById("bioDisplayBox").style.display = "flex";
        }

        async function saveBio() {
            if (!loggedUser) return;
            const newBio = document.getElementById("bioInput").value.trim();

            try {
                const res = await authFetch(`${API_URL}/users/${encodeURIComponent(loggedUser.username)}/bio`, {
                    method: "PUT",
                    body: JSON.stringify({ bio: newBio })
                });
                if (res.ok) {
                    closeBioEditor();
                    loadProfile();
                }
            } catch (err) {
                alert("biyografi kaydedilemedi.");
            }
        }

        updateHeaderAuth();
        loadProfile();
