# RedForums — güvenlik güncellemesi

Bu sürüm, [RedForums güvenlik raporundaki](https://github.com/noyanastr/WEB-Guvenligi-Penetrasyon-Test-Raporu) RF-01, RF-02 ve RF-03 bulgularını giderir. Ayrıntılı eşleştirme ve testler `SECURITY-FIXES.md` içindedir.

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

## Admin hesabı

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

JSON yazma istekleri doğru `Origin` ister. Giriş/kayıt dışında oturum gerektiren yazma istekleri ayrıca `/api/session` yanıtındaki `csrfToken` değerini `X-CSRF-Token` başlığında ister. Uygulama arayüzündeki `authFetch` bunu otomatik yapar. CORS açılmaz; arayüz ve API aynı kökende çalışır.

## Önceden gerçekleşmiş ifşa

Bu güncelleme geçmişte indirilmiş verileri geri alamaz. Rapor veritabanı ifşasını doğruladığı için mevcut hesap parolalarının yenilenmesini sağlayın; admin hesaplarını, yetki değişikliklerini ve erişim günlüklerini inceleyin. Eski JWT sistemi tamamen kaldırıldığı için sızmış JWT anahtarı ve bütün eski JWT'ler bu sürümde kullanılamaz. Üretimde eski Node sürecini kapatıp güncel sunucuyu yeniden başlatın; eski süreci erişilebilir bırakmayın.

Veritabanını, `.env` dosyasını ve yedeklerini GitHub'a yüklemeyin. `.gitignore` geçmişte commit edilmiş dosyaları geçmişten silmez. Bunlar daha önce yayımlandıysa ilgili Git geçmişi ve kopyaları ayrıca ele alınmalıdır. Başka sistemlerde kullanılan ifşa olmuş sırları da değiştirin.

## Test ve bağımlılıklar

```powershell
npm test
npm audit
```

Testler geçici veritabanı ve yerel HTTP sunucusu kullanır; asıl kullanıcı verilerine yazmaz. API kontrollerine ek olarak jsdom ile sayfa betikleri, güvenli metin gösterimi ve düğme davranışları kontrol edilir. Canlı sunucuda HTTPS/vekil ayarlarının doğrulanması ayrıca gereklidir.

`sqlite3` kurulum zincirindeki eski `tar` sürümü güvenlik nedeniyle `overrides` ile güncel `8.2.3+` serisine alınmıştır. Bu sürümün çıkarma API'siyle uyum için `node-gyp` de `13.2.0+` serisine alınmıştır. Kilit dosyasını koruyun. `sqlite3` bağımlılığı güncellendiğinde bu geçici override'ları yeniden değerlendirin.

Mevcut projenizde `redforums.db` ve `node_modules` Git tarafından zaten izleniyor. `.gitignore` bunları kendiliğinden takipten çıkarmaz. Dosyaları bilgisayarınızda tutup sonraki commitlerden çıkarmak için:

```powershell
git rm --cached -- redforums.db
git rm -r --cached -- node_modules
```

Bu komutlar Git geçmişindeki eski kopyaları silmez. Geçmiş temizliği ekipteki diğer klonları da etkileyebileceğinden ayrıca planlanmalıdır; bu güncelleme uzak depoya push veya geçmiş yeniden yazımı yapmaz.
