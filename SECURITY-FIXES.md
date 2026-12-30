# Bulgular ve yapılan düzeltmeler

Kaynak: [WEB Güvenliği – Penetrasyon Test Raporu](https://github.com/noyanastr/WEB-Guvenligi-Penetrasyon-Test-Raporu/blob/404018ecdee8be90ba18f31a94e3dfc215b17d5f/README.md), commit `404018ecdee8be90ba18f31a94e3dfc215b17d5f`.

Rapordaki üç bulgu, sağlanan yerel dosyalarda doğrulandı. Rapordaki “giderildi” ifadesine rağmen incelenen `server.js` hâlâ proje kökünü sunuyor ve sabit JWT anahtarı kullanıyordu.

| Bulgu | Düzeltme | Doğrulama |
| --- | --- | --- |
| RF-01: istemci rolü ve localStorage oturumu | Oturum kimliği yalnızca HttpOnly çerezde; kullanıcı/rol güncel DB kaydından; admin HTML ve bütün admin API uçları sunucuda korunur. Eski localStorage oturumu temizlenir. | Anonim 401, normal kullanıcı 403; sahte localStorage admin bilgisi etkisiz; rol geri alındığında sonraki istek reddedilir. |
| RF-02: kök klasörün statik sunulması | Arayüz `public/` altında. Klasör mount etmek yerine açık dosya izin listesi kullanılır. Admin HTML ayrıca oturum ve admin izni ister. | Sunucu, DB, WAL/SHM, paket, `.env`, `.git`, `node_modules`, test, yönetim scripti ve alternatif yol kontrolleri 404. |
| RF-03: sabit JWT anahtarı | JWT tamamen kaldırıldı. `crypto.randomBytes` ile üretilen rastgele oturum kimliği kullanılır; sunucuda yalnızca SHA-256 özeti saklanır. Eski Bearer/JWT kabul edilmez. | Eski Bearer girişi reddedilir. Çıkış, süre aşımı ve ban sonrası oturum geçersizdir. Üretim HTTPS yapılandırması ve Secure çerez doğrulanır. |

Ek düzeltmeler:

- Kullanıcı adına göre otomatik admin verme kaldırıldı. Yeni üyeler yalnızca `user` rolüyle kaydolur. Yerel işletmeci komutu kullanıcı ID'siyle yetki verir.
- Profil sahipliği ve kişisel beğeni/öneri erişimi `viewer` sorgusu yerine oturumdan alınır. Başlık beğeni durumu `username` sorgusuna güvenmez.
- Başlık, profil, kategori, admin ve yazar gösterimlerindeki dinamik metinler HTML kaçışından geçirilir; URL bileşenleri kodlanır. Önceden kaydedilmiş içerikler de güvenli görüntülenir.
- Markdown dönüşümü çıktı HTML'ini tekrar işleyen zincir yerine tek geçişli güvenli token işleme kullanır. Kod blokları ve URL'ler birbirini bozmaz.
- Satır içi JavaScript ve HTML olay işleyicileri kaldırıldı. CSP yalnızca aynı kökenden betik kabul eder; satır içi olay kodlarını, iframe yerleştirmeyi ve eklentileri engeller. CSS için mevcut tasarımın gerektirdiği inline stil izni sürer.
- SameSite çerezine ek olarak yazma isteklerinde köken ve oturum başına CSRF doğrulaması vardır; giriş/kayıt da köken kontrolünden geçer.
- JSON gövdesi 64 KB ile sınırlı. Metin uzunluğu, veri tipi, kategori, kimlik ve yeni kayıt şifresi sunucuda doğrulanır. Eski kısa şifreler mevcut hesaplara girişte çalışmaya devam eder; yeni kayıtta en az 12 karakter ve bcrypt için en fazla 72 UTF-8 bayt istenir.
- API, yazma ve giriş/kayıt hız sınırları eklendi. Tek süreçli bellek deposu kullanılır; birden fazla uygulama sürecine geçilirse ortak hız sınırı deposu gerekir.
- Hata yanıtları stack trace veya hassas istek içeriği göstermez. Güvenlik başlıkları ve oturum yanıtlarında `no-store` vardır.
- İç içe iki `listen()` çağrısı tek sunucu başlatma akışına düzeltildi. Veritabanı şeması hazır olmadan dinlemeye başlanmaz.
- Eski oturumları geçerli kılabilecek JWT bağımlılıkları çıkarıldı; bağımlılık taramasındaki `tar` bulgusu güncel sürümle giderildi. Native modül derleme araçlarının yeni çıkarma API'siyle uyumu için `node-gyp` de güncellendi; temiz `npm ci` kurulumu doğrulandı.

Doğrulama kapsamı: yerel API ve DOM regresyon testleri, üretim çerez/konfigürasyon testi ve mevcut veritabanının salt okunur anlık kopyasında veri korunumu kontrolü. Gerçek veritabanının altı tablosundaki kayıtlar geçişten sonra değişmeden kaldı. İnceleme sırasında asıl veritabanına test kaydı eklenmedi.

Bu rapor canlı sunucuya dağıtım veya geçmişte ifşa edilmiş verilerin geri alınması anlamına gelmez. HTTPS ve ters vekil ayarları dağıtım sırasında kontrol edilmelidir. Geçmiş ifşa sonrası hesap güvenliği adımları README'dedir.

## Parola yenileme güncellemesi

- Mevcut hesaplar, tek seferlik şema geçişiyle parola yenilemeye zorlanır. Yeni kayıtlara bu zorunluluk uygulanmaz.
- Önceki oturumlar geçiş sırasında silinir. Sınırlı yenileme oturumu admin ve içerik değiştirme API'lerini kullanamaz.
- `PUT /api/account/password`, mevcut parolayı, yeni parola kurallarını, kökeni, CSRF belirtecini ve istek hızını doğrular. Hedef hesap kimliği gövdeden alınmaz.
- Parola güncellemesi ve tüm oturumların iptali aynı SQLite işleminin parçasıdır; tetikleyiciyle birlikte atomik olarak tamamlanır. Eşzamanlı girişlerde eski parola doğrulamasından sonra oturum açılmasını önleyen koşullu SQL kullanılır.
- Parola formu yalnızca kendi profilinizde görünür. Parolalar localStorage, log, URL veya Git dosyalarında saklanmaz.
- Geçişin tekrar çalışmaması, eski/yeni parolayla giriş, başka cihazların oturumlarının iptali, başka hesapların korunması ve form davranışı ek regresyon testleriyle doğrulanır.

## Uygulama içi otomatik yedekler

Günlük kopyalar SQLite Online Backup API ile alınır. Kopya üzerinde WAL sonlandırılıp bütünlük kontrolü yapılır; doğrulanan dosya atomik yeniden adlandırmayla yayımlanır. Son yedi başarılı kopya saklanır. Eşzamanlı işler kilitlenir, hata alan işler önceki kopyaları silmez ve yeniden denenir.

Yedek klasörü Linux'ta 0700, yeni yedek dosyaları 0600 izinleriyle oluşturulur. Tanınmayan dosyalar ve sembolik bağlantılar saklama temizliğinde silinmez. Yedek kopyasından oturumlar çıkarılır ve geri yükleme sonrası parola yenileme istenir; bu işlemler kaynak hesaba yazmaz.

WAL verisinin korunması, ayrı dosyaya geri yükleme, kaynak kayıtların değişmemesi, yedi kopya sınırı, hata durumunda veri korunumu, kilit toparlama, günlük zamanlama, gerçek sunucu başlangıcı ve API yetki kontrolleri test edilir. Aynı diskteki kopyalar disk kaybına karşı bağımsız felaket kurtarma çözümü değildir.
