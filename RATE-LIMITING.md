# Ziyaretçi IP'si ve giriş denemesi sınırları

Railway'in HTTP edge'i ile uygulama arasındaki bağlantı adresi ziyaretçinin adresi değildir. IP bazlı hız sınırlarını varsayılan `req.ip` ile uygulamak ziyaretçilerin aynı vekil adresi altında sayılmasına yol açabilir. Bu sürüm bütün mevcut sınırlar için tek bir IP kaynağı kullanır.

## Railway kurulumu

```dotenv
RATE_LIMIT_IP_SOURCE=railway
```

Bu mod `RAILWAY_SERVICE_ID` ve `RAILWAY_ENVIRONMENT_ID` çalışma ortamı değişkenlerini gerektirir. Railway bunları sağlar; yerelde modu zorlamak için sahte değerler tanımlamayın. Mod seçimi başlangıçta sabitlenir. Bilinmeyen mod veya eksik Railway ortamı uygulamanın başlamasını engeller.

Railway modunda `X-Real-IP` başlığının yalnızca tek bir geçerli IP adresi içermesi gerekir. Eksik, yinelenmiş veya bozuk adres API isteğinde 503 döndürür; ortak bir vekil adresine sessizce düşülmez. `X-Forwarded-For`, `Forwarded` ve `CF-Connecting-IP` uygulama tarafından IP kimliği olarak okunmaz. Ham IP değeri bir debug API'siyle yayımlanmaz veya günlüklere yazılmaz. Railway başlığının gerçek IP'yi yansıtması, platformun HTTP edge davranışına bağlıdır; bu davranış canlıda yeniden doğrulanmalıdır.

Express'in genel `trust proxy` ayarı bu düzeltme için açılmaz. Sabit sayıda hop, gözlemlenen bir Railway iç IP aralığı veya `TRUST_PROXY=true` kullanılmaz. Böylece hız sınırını düzeltirken diğer yönlendirme başlıklarına genel güven eklenmez.

## Güven sınırı

Bu mod yalnızca Railway'in HTTP edge'i üzerinden internete açılan, **TCP proxy bulunmayan ve aynı ortamındaki tüm servislerin güvenilir olduğu** kurulum içindir. Aynı özel ağdaki bir servis `X-Real-IP` dahil kendi başlıklarını gönderebilir; bu başlık tek başına göndericiyi doğrulamaz. Railway sabit güvenilir edge CIDR listesi veya bu başlığı imzalayan bir mekanizma sunmuyor. Yeni servis, TCP proxy veya farklı bir giriş yolu eklendiğinde bu mimari tekrar değerlendirilmelidir. `RATE_LIMIT_IP_SOURCE=railway` uygulama içinde bu ağ koşullarını otomatik denetleyemez.

Kurulum kontrolünde production ortamında tek Redforums servisi ve sıfır TCP proxy görüldü. Bu, gelecekte yapılacak ağ değişiklikleri için garanti değildir.

## Diğer ortamlar

Varsayılan kaynak `request` değeridir. Express'in çözdüğü adres kullanılır; varsayılan olarak bu doğrudan bağlantı adresidir ve istemcinin eklediği proxy başlıkları yok sayılır. Başka bir sunucuda güvenilir bir ters vekil varsa yalnızca gerçek IP/CIDR aralığını `TRUST_PROXY` ile belirtin. Railway için bu değeri tahmin etmeyin.

## Korunan limitler

Limit miktarları ve mevcut MFA hesap kilidi politikası değişmedi:

| Kapsam | IP başına sınır |
|---|---|
| Genel API | 15 dakikada 1000 istek |
| Giriş ve kayıt | 15 dakikada 10 istek |
| Parola değiştirme | 15 dakikada 10 istek |
| API yazma işlemleri | Dakikada 60 istek |
| Sıfırlama, e-posta doğrulama ve MFA giriş uçları | Ortak 15 dakikada 10 istek |
| E-posta ve MFA yönetimi | Ortak 15 dakikada 20 istek |

Giriş/kayıt sınırı `/api/login` altındaki MFA adımıyla da paylaşılır. Birden fazla katman bir isteği sayabilir. Başarılı ve başarısız istekler mevcut politikayla sayılır. Sınır aşımında 429 ve `Retry-After` döner. IPv6 adresleri /56 ağına göre gruplanır; IPv4-mapped IPv6 aynı IPv4 adresiyle aynı sayaca gider.

IP sınırı hesap kimliği değildir: aynı internet bağlantısını kullanan kişiler sayacı paylaşabilir; farklı ağlar farklı adresler kullanabilir. TOTP için veritabanındaki hesap bazlı deneme sınırı ve tek kullanımlık kod denetimleri ayrıca devam eder.

## Saklama ve ölçekleme

IP sayaçları süreç belleğindedir. Yeniden dağıtım/başlatmada sıfırlanır ve çoklu replica arasında paylaşılmaz. Bu düzenleme tek çalışan süreç içindir. Replica sayısı artırılırsa paylaşılan bir sayaç deposu ayrıca gereklidir. MFA'nın hesap bazlı başarısız deneme/kilit alanları veritabanında saklanmaya devam eder.

## Testler

`npm test`, aynı vekilden gelen iki IP'nin ayrı sayılmasını, 11. istekte 429 verilmesini, farklı yönlendirme başlıklarının sayacı değiştirmemesini, doğrudan modda sahte başlıkların yok sayılmasını, IPv6 /56 gruplamasını ve eksik/bozuk/yinelenen başlıklarda kapalı davranışı kontrol eder. Parola, e-posta ve MFA limitlerinin aynı kaynağı kullandığı da sınanır. Testler canlı kullanıcı hesabına veya veritabanına dokunmaz.

Kaynaklar: [Railway teknik ağ özellikleri](https://docs.railway.com/networking/public-networking/specs-and-limits), [Railway IP güven sınırı açıklaması](https://station.railway.com/questions/railway-http-ingress-and-trusted-client-a25955eb), [Express proxy güveni](https://expressjs.com/guide/behind-proxies/), [express-rate-limit IP anahtarı](https://express-rate-limit.mintlify.app/reference/configuration#keygenerator).
