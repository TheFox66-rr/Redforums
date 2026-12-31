const currentUser = getCurrentUser();
        if (!currentUser || currentUser.role !== "admin") {
            alert("Bu sayfaya erişim yetkiniz yok.");
            window.location.href = "index.html";
        }

        if (currentUser && currentUser.role === "admin") {
        document.getElementById("headerNav").innerHTML = `
            <a href="index.html">anasayfa</a>
            <a href="profil.html?user=${encodeURIComponent(currentUser.username)}" class="user-badge" style="text-decoration:none;">@${escapeHtml(currentUser.username)}</a>
            <button type="button" data-rf-action="logoutUser">çıkış yap</button>
        `;
        document.getElementById("adminUserLabel").textContent = `yönetici: @${currentUser.username}`;
        }

        let dashboardData = null;
        let activeTab = "users";

        async function loadSecurityAlerts() {
            const status = document.getElementById("securityAlertsStatus");
            const button = document.getElementById("securityAlertsTest");
            try {
                const res = await authFetch(`${API_URL}/admin/security-alerts`);
                const data = await res.json();
                if (!res.ok) throw new Error("status");
                button.disabled = !data.enabled || !data.recipientReady;
                if (!data.enabled) { status.textContent = "Güvenlik e-postaları henüz etkinleştirilmedi."; return; }
                if (!data.recipientReady) { status.textContent = "Alıcı hazır değil: seçilen hesabın yönetici ve e-posta adresinin doğrulanmış olması gerekiyor."; return; }
                const sent = data.lastSentAt ? new Date(data.lastSentAt).toLocaleString("tr-TR") : "henüz gönderilmedi";
                status.textContent = `Bildirimler etkin. Bekleyen: ${data.pending}. Son gönderim: ${sent}.` +
                    (data.lastError ? " Son deneme tamamlanamadı; yeniden denenecek. Railway günlüklerini kontrol et." : "");
            } catch { button.disabled = true; status.textContent = "Bildirim durumu alınamadı. Daha sonra yeniden dene."; }
        }

        async function testSecurityAlerts() {
            const button = document.getElementById("securityAlertsTest");
            button.disabled = true;
            try {
                const res = await authFetch(`${API_URL}/admin/security-alerts/test`, { method: "POST", body: JSON.stringify({}) });
                const data = await res.json();
                document.getElementById("securityAlertsStatus").textContent = res.ok ?
                    "Test bildirimi sıraya alındı. Bir dakika içinde gönderilmeye çalışılacak; posta kutunu kontrol et. Tekrarlanan testler 30 dakikalık pencerede birleştirilir." :
                    (data.error || "Test bildirimi sıraya alınamadı.");
            } catch { document.getElementById("securityAlertsStatus").textContent = "Sunucuya ulaşılamadı. Durumu yenileyerek kontrol et."; }
            finally { button.disabled = false; }
        }
        if (currentUser && currentUser.role === "admin") void loadSecurityAlerts();

        async function loadAdminDashboard() {
            try {
                const res = await authFetch(`${API_URL}/admin/dashboard`);
                const data = await res.json();

                if (!res.ok) {
                    alert(data.error || "Yönetim verileri alınamadı.");
                    window.location.href = "index.html";
                    return;
                }

                dashboardData = data;
                document.getElementById("statUsers").textContent = data.stats.totalUsers;
                document.getElementById("statBanned").textContent = data.stats.bannedUsers;
                document.getElementById("statTopics").textContent = data.stats.totalTopics;
                document.getElementById("statEntries").textContent = data.stats.totalEntries;

                renderAdminTable();
            } catch (err) {
                alert("Sunucu bağlantı hatası.");
            }
        }

        function switchAdminTab(tab) {
            activeTab = tab;
            document.querySelectorAll(".admin-tab-btn").forEach(b => b.classList.remove("active"));
            document.getElementById(`tabBtn-${tab}`).classList.add("active");
            renderAdminTable();
        }

        function renderAdminTable() {
            if (!dashboardData) return;
            const container = document.getElementById("adminTabContent");

            if (activeTab === "users") {
                let html = `
                    <table>
                        <thead>
                            <tr>
                                <th>id</th>
                                <th>kullanıcı adı</th>
                                <th>e-posta</th>
                                <th>rol</th>
                                <th>durum</th>
                                <th>içerik</th>
                                <th>işlemler</th>
                            </tr>
                        </thead>
                        <tbody>
                `;

                dashboardData.users.forEach(u => {
                    const isFounder = u.id === currentUser.id;
                    html += `
                        <tr>
                            <td>#${u.id}</td>
                            <td><a href="profil.html?user=${encodeURIComponent(u.username)}" style="color:#cc0000; font-weight:700; text-decoration:none;">@${escapeHtml(u.username)}</a></td>
                            <td>${escapeHtml(u.email)}</td>
                            <td><span class="role-pill ${u.role === 'admin' ? 'role-admin' : 'role-user'}">${escapeHtml(u.role)}</span></td>
                            <td>${u.is_banned === 1 ? '<span class="status-banned">banlı</span>' : '<span class="status-active">aktif</span>'}</td>
                            <td>${u.topic_count} başlık / ${u.entry_count} entry</td>
                            <td>
                                ${isFounder ? '<span style="font-size:11px; color:#888;">mevcut yönetici</span>' : `
                                    <button type="button" class="btn-sm" data-rf-action="toggleUserRole" data-rf-arg0="${u.id}">${u.role === 'admin' ? 'yetkiyi al' : 'admin yap'}</button>
                                    <button type="button" class="btn-sm ${u.is_banned === 1 ? '' : 'danger'}" data-rf-action="toggleUserBan" data-rf-arg0="${u.id}">${u.is_banned === 1 ? 'banı kaldır' : 'banla'}</button>
                                `}
                            </td>
                        </tr>
                    `;
                });

                html += `</tbody></table>`;
                container.innerHTML = html;
            } else if (activeTab === "topics") {
                let html = `
                    <table>
                        <thead>
                            <tr>
                                <th>id</th>
                                <th>kategori</th>
                                <th>başlık</th>
                                <th>yazar</th>
                                <th>entry</th>
                                <th>tarih</th>
                                <th>işlem</th>
                            </tr>
                        </thead>
                        <tbody>
                `;

                dashboardData.topics.forEach(t => {
                    html += `
                        <tr>
                            <td>#${t.id}</td>
                            <td># ${escapeHtml(t.category)}</td>
                            <td><a href="baslik.html?id=${t.id}" style="color:#111; font-weight:600; text-decoration:none;">${escapeHtml(t.title)}</a></td>
                            <td>@${escapeHtml(t.author_username)}</td>
                            <td>${t.entry_count}</td>
                            <td>${escapeHtml(t.created_at)}</td>
                            <td>
                                <button type="button" class="btn-sm danger" data-rf-action="adminDeleteTopic" data-rf-arg0="${t.id}">başlığı sil</button>
                            </td>
                        </tr>
                    `;
                });

                html += `</tbody></table>`;
                container.innerHTML = html;
            } else if (activeTab === "entries") {
                let html = `
                    <table>
                        <thead>
                            <tr>
                                <th>id</th>
                                <th>başlık</th>
                                <th>içerik özeti</th>
                                <th>yazar</th>
                                <th>tarih</th>
                                <th>işlem</th>
                            </tr>
                        </thead>
                        <tbody>
                `;

                dashboardData.entries.forEach(e => {
                    const preview = stripMarkdownPreview(e.content).slice(0, 90);
                    html += `
                        <tr>
                            <td>#${e.id}</td>
                            <td><a href="baslik.html?id=${e.topic_id}" style="color:#cc0000; font-weight:600; text-decoration:none;">${escapeHtml(e.topic_title)}</a></td>
                            <td>${escapeHtml(preview)}...</td>
                            <td>@${escapeHtml(e.author_username)}</td>
                            <td>${escapeHtml(e.created_at)}</td>
                            <td>
                                <button type="button" class="btn-sm danger" data-rf-action="adminDeleteEntry" data-rf-arg0="${e.id}">entry'yi sil</button>
                            </td>
                        </tr>
                    `;
                });

                html += `</tbody></table>`;
                container.innerHTML = html;
            }
        }

        async function toggleUserBan(userId) {
            if (!confirm("Bu kullanıcının erişim durumunu değiştirmek istediğinize emin misiniz?")) return;
            const res = await authFetch(`${API_URL}/admin/users/${userId}/ban`, { method: "PUT" });
            const data = await res.json();
            if (!res.ok) alert(data.error || "İşlem başarısız.");
            loadAdminDashboard();
        }

        async function toggleUserRole(userId) {
            if (!confirm("Bu kullanıcının rolünü değiştirmek istediğinize emin misiniz?")) return;
            const res = await authFetch(`${API_URL}/admin/users/${userId}/role`, { method: "PUT" });
            const data = await res.json();
            if (!res.ok) alert(data.error || "İşlem başarısız.");
            loadAdminDashboard();
        }

        async function adminDeleteTopic(topicId) {
            if (!confirm("Yönetici olarak bu başlığı kalıcı silmek istediğinize emin misiniz?")) return;
            const res = await authFetch(`${API_URL}/topics/${topicId}`, { method: "DELETE" });
            if (res.ok) loadAdminDashboard();
        }

        async function adminDeleteEntry(entryId) {
            if (!confirm("Yönetici olarak bu entry'yi kalıcı silmek istediğinize emin misiniz?")) return;
            const res = await authFetch(`${API_URL}/entries/${entryId}`, { method: "DELETE" });
            if (res.ok) loadAdminDashboard();
        }

        if (currentUser && currentUser.role === "admin") loadAdminDashboard();
