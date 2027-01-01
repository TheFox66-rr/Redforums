# RedForums — güvenlik güncellemesi

Bu sürüm, [RedForums güvenlik raporundaki](https://github.com/noyanastr/WEB-Guvenligi-Penetrasyon-Test-Raporu) RF-01, RF-02 ve RF-03 bulgularını giderir. Ayrıntılı eşleştirme ve testler `SECURITY-FIXES.md` içindedir.

## Proje ve güvenlik raporu

[RedForums Proje ve Güvenlik Durum Raporu (PDF, v1.0)](RedForums-Proje-ve-Guvenlik-Raporu-v1.0.pdf)

01.01.2027 tarihli rapor; uygulamanın teknik yapısını, güvenlik düzeltmelerini, test ve dağıtım sonuçlarını, bakım kapsamını ve katkı kaydını açıklar.

## Kurulum ve çalıştırma

Node.js 22.22.2+, 24.15.0+ veya 26+ kullanın. Test bağımlılıkları da bu sürümleri gerektirir.

```powershell
npm ci
Copy-Item .env.example .env
npm test
npm start
```

`http://127.0.0.1:5000/index.html` adresini açın. `.env` zaten varsa üzerine kopyalamayın; mevcut dosyayı düzenleyin. Oturumlar artık HttpOnly çerez kullanır, eski sürümdeki girişler geçersizdir; tekrar giriş yapın. Sayfaları dosyaya çift tıklayarak değil, bu sunucu üzerinden açın.

Bu pakette kullanıcı veritabanı ve `node_modules` bulunmaz. Mevcut kurulumda `server.js` yanındaki **kendi `redforums.db` dosyanızı koruyun**. Dosya yoksa boş bir veritabanı oluşturulur. İlk açılışta mevcut tablolar korunarak oturum tablosu eklenir.

## Parola yenileme ve ifşa sonrası geçiş

Bu güvenlik güncellemesi ilk açılışta mevcut hesapları bir kez parola yenilemeye zorlar ve mevcut oturumları kapatır. Hesaplar, roller ve forum içerikleri korunur; yeni parola kullanıcı tarafından belirlenir.

1. Mevcut kullanıcı adı ve parolanızla giriş yapın.
2. Kendi profilinizdeki **Parolayı yenile** formuna yönlendirilirsiniz.
3. Mevcut parolanızı, önceki paroladan farklı en az 12 karakterlik yeni parolanızı ve tekrarını girin. En fazla 72 UTF-8 bayt kabul edilir.
4. Değişiklik tamamlandığında bütün cihazlardaki oturumlar iptal edilir. Yeni parolanızla tekrar giriş yapın.

Yenileme tamamlanana kadar oturum, parola değiştirme ve çıkış işlemleriyle sınırlıdır; admin API'leri ve içerik değiştirme işlemleri kullanılamaz. Yeni kayıt olan hesaplar eski veri ifşası geçişine dahil edilmez. Geçiş kaydı veritabanında saklanır; uygulamanın yeniden başlaması parolasını zaten yenilemiş kişileri yeniden zorlamaz. Başka servislerde aynı parolayı kullandıysanız o servislerde de ayrı bir parola belirleyin. Parolanızı GitHub'a, terminal komutlarına veya sohbetlere yazmayın.

## Admin hesabının yönetimi

Mevcut veritabanındaki roller korunur. Yeni kayıtlara, `raymond` adı dahil, otomatik admin yetkisi verilmez. İlk admini yalnızca sunucuya yerel erişimi olan işletmeci belirler:

```powershell
npm run admin -- 1
```

Buradaki `1`, önceden kayıt olmuş ve kimliğini doğruladığınız kişinin gerçek kullanıcı ID'si olmalıdır; rastgele kullanmayın. Bu komut kullanıcı adına güvenmez ve HTTP üzerinden sunulmaz. Güncel rol her istekte veritabanından alınır. Yönetici kendi hesabını banlayamaz veya kendi admin yetkisini kaldıramaz.

## Canlı ortam

`.env` dosyasında gerçek site adresini belirtin:

```dotenv
NODE_ENV=production
HOST=127.0.0.1
PORT=5000
PUBLIC_ORIGIN=https://forum.example.com
# Yalnızca gerçekten aynı makinede güvenilir ters vekil varsa:
TRUST_PROXY=loopback
```

HTTPS'i ters vekilde etkinleştirin. Vekil yalnızca uygulamaya trafik iletmeli, proje klasöründen dosya sunmamalıdır. Uygulama portunu doğrudan internete açmayın; vekilin `Host`, `X-Forwarded-Proto` ve `X-Forwarded-For` başlıklarını doğru ilettiğini doğrulayın. Farklı bir makinedeki vekil için `TRUST_PROXY` değerini yalnızca o vekilin IP/CIDR adresine göre ayarlayın. `PUBLIC_ORIGIN` gerçek tarayıcı adresiyle birebir eşleşmelidir; köken kontrolünü kapatmayın.

Üretimde HTTPS kökeni yoksa uygulama başlamaz. Üretim çerezi `__Host-` öneki, `Secure`, `HttpOnly`, `SameSite=Strict` ve `Path=/` kullanır. HTTP üzerinde çalışan yerel geliştirmede `Secure` kullanılmaz. Oturum ömrü 12 saattir; kullanıcı başına en fazla 10 oturum saklanır. Girişte mevcut oturum yenilenir, çıkışta sunucudan silinir, banlandığında tüm oturumları iptal edilir.

Railway kurulumunda veritabanını Git deposuna eklemeyin. Kalıcı diski `/data` yoluna bağlayın, veritabanını güvenli dosya aktarımıyla diske taşıyın ve yalnızca taşıma doğrulandıktan sonra `DB_PATH=/data/redforums.db` ayarlayın. Railway servisi için `HOST=0.0.0.0` kullanın. Çalışan veritabanının üzerine eski bir kopya yüklemeyin; eski yedeği geri yüklemek, sonradan değiştirilen parolaları ve kayıtları geri alabilir.

JSON yazma istekleri doğru `Origin` ister. Giriş/kayıt dışında oturum gerektiren yazma istekleri ayrıca `/api/session` yanıtındaki `csrfToken` değerini `X-CSRF-Token` başlığında ister. Uygulama arayüzündeki `authFetch` bunu otomatik yapar. CORS açılmaz; arayüz ve API aynı kökende çalışır.

Railway'de ziyaretçi IP'sine göre hız sınırlarını doğru uygulamak için `RATE_LIMIT_IP_SOURCE=railway` kullanılır; genel `trust proxy` açılmaz. Aynı ortamda yalnızca güvenilir servisler bulunmalı ve TCP proxy kapalı olmalıdır. Diğer ortamlarda varsayılan `request` modu geçerlidir. Kurulum, sınırlar ve tek süreçli sayaçların kapsamı için [RATE-LIMITING.md](RATE-LIMITING.md) belgesine bakın.

## Önceden gerçekleşmiş ifşa

Bu güncelleme geçmişte indirilmiş verileri geri alamaz. Rapor veritabanı ifşasını doğruladığı için mevcut hesap parolalarının yenilenmesini sağlayın; admin hesaplarını, yetki değişikliklerini ve erişim günlüklerini inceleyin. Eski JWT sistemi tamamen kaldırıldığı için sızmış JWT anahtarı ve bütün eski JWT'ler bu sürümde kullanılamaz. Üretimde eski Node sürecini kapatıp güncel sunucuyu yeniden başlatın; eski süreci erişilebilir bırakmayın.

Veritabanını, `.env` dosyasını ve yedeklerini GitHub'a yüklemeyin. `.gitignore` geçmişte commit edilmiş dosyaları geçmişten silmez. Bunlar daha önce yayımlandıysa ilgili Git geçmişi ve kopyaları ayrıca ele alınmalıdır. Başka sistemlerde kullanılan ifşa olmuş sırları da değiştirin.

## Günlük uygulama yedekleri

Uygulama çalışırken her gün **03:00 UTC** zamanında SQLite Online Backup API ile tutarlı bir veritabanı kopyası oluşturulur. Railway'de `DB_PATH=/data/redforums.db` kullanıldığında kopyalar **`/data/backups`** klasörüne yazılır. Yerelde varsayılan konum `redforums.db` yanındaki `backups/` klasörüdür.

- İlk açılışta yedek yoksa hemen bir yedek alınır. Günün planlanan yedeği uygulama kapalı olduğu için kaçırıldıysa sonraki açılışta tamamlanır.
- Son **7 başarılı kopya** tutulur. Yeni yedek tamamlanıp bütünlük kontrolünden geçmeden önce eski kopyalar silinmez. Elle alınan kopyalar da bu sınıra dahildir.
- WAL içeriği dahil edilir ve yedek, başka dosyalara ihtiyaç duymayan tek bir SQLite dosyası olarak tamamlanır. Kaynak veritabanının çalışma modu değişmez.
- Yedek kopyasındaki oturumlar çıkarılır ve hesaplar parola yenilemeye işaretlenir. Böylece yedek geri yüklendiğinde eski oturumlar yeniden kullanılmaz. Canlı hesaplardaki parola ve oturumlar bu hazırlıktan etkilenmez.
- Yedekleme başarısız olursa hata kaydı oluşturulur ve 15 dakika sonra tekrar denenir. Başarısız ve yarım kopyalar başarılı yedek listesine alınmaz.
- Yedekler statik dosya olarak sunulmaz; yalnızca yetkili sunucu erişimiyle indirilebilir. Yönetici hesabıyla `/api/admin/backups` adresinden zamanlama, son başarılı kopya ve hata durumu görülebilir.

Elle ek bir yedek oluşturmak ve indirilen bir kopyayı kontrol etmek için:

```powershell
npm run backup
npm run backup:check -- "YEDEK_DOSYASI.db"
```

**Kapsam:** Bu sistem Railway'in Pro planındaki disk yedekleme özelliği değildir. Kopyalar asıl veritabanıyla aynı kalıcı diskte tutulur; disk/proje silinirse onlar da kaybolur. Uygulama çalışmadığı sırada yeni yedek üretilemez. Ayrı bir depolama alanına alınan kopyalar ayrıca planlanmalıdır.

Disk dışı yedekleme için isteğe bağlı, uygulama tarafında şifrelenen Cloudflare R2 desteği vardır. Varsayılan olarak kapalıdır; özel bucket, sınırlı S3 anahtarları ve Railway dışında da saklanan ayrı bir şifreleme anahtarı gerekir. Kurulum, gerçek aktarım kontrolü ve canlı veritabanına dokunmadan geri yükleme denemesi için [OFFSITE-BACKUPS.md](OFFSITE-BACKUPS.md) belgesine bakın. Özellik açıldığında yerelde 7 kopya korunur, R2'de ayrıca 7 şifreli kopya tutulur.

**Geri yükleme:** Önce yedeği ayrı bir dosyada doğrulayın. Canlı dosyanın üzerine çalışan uygulama varken kopyalama yapmayın. Bakım penceresinde güncel veriyi de yedekleyerek kontrollü geri yükleyin; yedek tarihinden sonraki kayıt ve parola değişikliklerinin geri alınacağını hesaba katın. Geri yüklenen hesaplar eski yedekteki parolalarıyla giriş yaptıktan sonra yeni parola belirlemelidir.

## Test ve bağımlılık kontrolleri

GitHub Actions testleri, bağımlılık incelemesi, Dependabot güncellemeleri ve depo güvenlik ayarları için [GITHUB-SECURITY.md](GITHUB-SECURITY.md), özel açık bildirimleri için [SECURITY.md](SECURITY.md) belgelerine bakın.

Yedekleme hatası, giriş deneme sınırları ve yönetici rol/ban değişiklikleri için doğrulanmış yönetici e-postasına bildirim desteği vardır. Özellik varsayılan kapalıdır; kurulum ve test adımları [SECURITY-ALERTS.md](SECURITY-ALERTS.md) belgesindedir.

E-posta doğrulaması, parola sıfırlama, SMTP/Resend ve doğrulama uygulamasıyla iki aşamalı giriş kurulumu için [ACCOUNT-SETUP.md](ACCOUNT-SETUP.md) belgesine bakın. Eksik mail veya MFA anahtarı ayarları arayüzde açıkça belirtilir. Gönderici hesabı ve alan adı doğrulaması ayrıca tamamlanmalıdır.

```powershell
npm test
npm audit
```

Testler geçici veritabanı ve yerel HTTP sunucusu kullanır; asıl kullanıcı verilerine yazmaz. API kontrollerine ek olarak jsdom ile sayfa betikleri, güvenli metin gösterimi ve düğme davranışları kontrol edilir. Canlı sunucuda HTTPS/vekil ayarlarının doğrulanması ayrıca gereklidir.

`sqlite3` kurulum zincirindeki eski `tar` sürümü güvenlik nedeniyle `overrides` ile güncel `8.2.3+` serisine alınmıştır. Bu sürümün çıkarma API'siyle uyum için `node-gyp` de `13.2.0+` serisine alınmıştır. Kilit dosyasını koruyun. `sqlite3` bağımlılığı güncellendiğinde bu geçici override'ları yeniden değerlendirin.

Veritabanı, yedek klasörü, `.env` ve `node_modules` Git dışında tutulur. Başka bir kurulumda bu dosyalar önceden izlenmişse `.gitignore` tek başına takipten çıkarmaz. Böyle bir kurulumda dosyaları bilgisayarınızda tutup Git takibinden çıkarmak için:

```powershell
git rm --cached --ignore-unmatch -- redforums.db .env
git rm -r --cached --ignore-unmatch -- node_modules
```

Bu komutlar eski commitlerdeki kopyaları silmez. Redforums geçmişindeki veritabanı ve eski JWT sabiti ayrı bir temizlikle kaldırıldı. Temizlik öncesi bir klonun eski geçmişini tekrar birleştirip göndermeyin; temiz geçmişten yeni klon alın. GitHub önbellekleri ve başkalarının kopyaları ayrıca ele alınmalıdır.
