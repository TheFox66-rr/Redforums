function syncAuthUI() {
            const user = getCurrentUser();
            const headerNav = document.getElementById("headerNav");
            const loginCard = document.getElementById("loginCard");
            const profileCard = document.getElementById("profileCard");
            const quickTopicCard = document.getElementById("quickTopicCard");

            const catSelect = document.getElementById("quickCategory");
            const titleInput = document.getElementById("quickTopicTitle");
            const contentInput = document.getElementById("quickTopicContent");
            const submitBtn = document.getElementById("quickTopicBtn");

            if (user && user.username) {
                headerNav.innerHTML = `
                    <a href="profil.html?user=${encodeURIComponent(user.username)}" class="user-badge" style="text-decoration:none;">@${escapeHtml(user.username)}</a>
                    <button type="button" data-rf-action="logoutUser">çıkış yap</button>
                `;
                loginCard.style.display = "none";
                profileCard.style.display = "block";
                document.getElementById("welcomeUsername").textContent = `hoş geldin @${user.username}`;
                document.getElementById("goProfileBtn").href = `profil.html?user=${encodeURIComponent(user.username)}`;

                quickTopicCard.classList.remove("disabled-card");
                catSelect.disabled = false;
                titleInput.disabled = false;
                titleInput.placeholder = "başlığı buraya yazın...";
                contentInput.disabled = false;
                contentInput.placeholder = "ilk entry içeriğini yazın...";
                submitBtn.style.display = "block";
            }
        }

        async function loadLatestTopic() {
            try {
                const res = await fetch(`${API_URL}/topics`);
                const topics = await res.json();
                if (topics && topics.length > 0) {
                    const latest = topics[0];
                    const titleEl = document.getElementById("featuredTitle");
                    titleEl.innerHTML = `<a href="baslik.html?id=${latest.id}" style="color:#111; text-decoration:none;">son başlık (${escapeHtml(latest.category)}): ${escapeHtml(latest.title)}</a>`;
                    document.getElementById("featuredContent").textContent = latest.first_entry;
                    document.getElementById("featuredAuthor").innerHTML = `#${latest.id} • <a href="profil.html?user=${encodeURIComponent(latest.author_username)}" style="color:#cc0000; text-decoration:none;">@${escapeHtml(latest.author_username)}</a>`;
                    document.getElementById("featuredDate").textContent = latest.created_at;
                }
            } catch (e) {}
        }

        const quickLoginForm = document.getElementById("quickLoginForm");
        if (quickLoginForm) {
            quickLoginForm.addEventListener("submit", async (e) => {
                e.preventDefault();
                const alertBox = document.getElementById("quickLoginAlert");
                const identifier = document.getElementById("quickIdentifier").value.trim().toLowerCase();
                const password = document.getElementById("quickPassword").value;

                try {
                    const res = await fetch(`${API_URL}/login`, {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ identifier, password })
                    });
                    const data = await res.json();

                    if (!res.ok) {
                        alertBox.textContent = data.error || "giriş başarısız.";
                        alertBox.className = "alert-msg alert-err";
                        alertBox.style.display = "block";
                        return;
                    }

                    saveSession(data);
                    window.location.href = postLoginUrl(data.user);
                } catch (err) {
                    alertBox.textContent = "sunucuya bağlanılamadı (node server.js açık mı?).";
                    alertBox.className = "alert-msg alert-err";
                    alertBox.style.display = "block";
                }
            });
        }

        const quickTopicForm = document.getElementById("quickTopicForm");
        if (quickTopicForm) {
            quickTopicForm.addEventListener("submit", async (e) => {
                e.preventDefault();
                const user = getCurrentUser();
                if (!user) return;

                const category = document.getElementById("quickCategory").value;
                const title = document.getElementById("quickTopicTitle").value.trim();
                const content = document.getElementById("quickTopicContent").value.trim();
                const alertBox = document.getElementById("quickTopicAlert");

                if (!title || !content) {
                    alertBox.textContent = "başlık ve içerik alanlarını doldurun.";
                    alertBox.className = "alert-msg alert-err";
                    alertBox.style.display = "block";
                    return;
                }

                try {
                    const res = await authFetch(`${API_URL}/topics`, {
                        method: "POST",
                        body: JSON.stringify({ category, title, content })
                    });
                    const data = await res.json();

                    if (!res.ok) {
                        alertBox.textContent = data.error || "başlık eklenemedi.";
                        alertBox.className = "alert-msg alert-err";
                        alertBox.style.display = "block";
                        return;
                    }

                    document.getElementById("quickTopicTitle").value = "";
                    document.getElementById("quickTopicContent").value = "";

                    alertBox.textContent = "başlık veritabanına kaydedildi!";
                    alertBox.className = "alert-msg alert-ok";
                    alertBox.style.display = "block";
                    loadLatestTopic();
                } catch (err) {
                    alertBox.textContent = "sunucu bağlantı hatası.";
                    alertBox.className = "alert-msg alert-err";
                    alertBox.style.display = "block";
                }
            });
        }

        syncAuthUI();
        loadLatestTopic();
