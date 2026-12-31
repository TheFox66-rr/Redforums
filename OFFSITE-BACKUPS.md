# Railway diskinden bağımsız, şifreli R2 yedekleri

Bu özellik günlük SQLite yedeğinin şifreli bir kopyasını özel Cloudflare R2 bucket'ına gönderir. Mevcut günlük 03:00 UTC zamanlaması ve son 7 yerel kopya korunur; R2'de ayrıca son 7 başarılı kopya tutulur. Özellik varsayılan olarak kapalıdır. Kodun yayımlanması tek başına R2 hesabı oluşturmaz, abonelik başlatmaz veya veri yüklemez.

## 1. R2 hesabı ve özel bucket

1. Cloudflare hesabının ana sayfasında Storage & databases → R2 Object Storage → Overview bölümünü açın.
2. R2 aboneliği yoksa kayıt/ödeme koşullarını kendiniz inceleyip etkinleştirin. Standard sınıfında aylık ücretsiz kullanım kotası vardır; aşan kullanım ücretlidir. Ücretsiz kullanım, sınırsız veya ücret çıkmayacağı garantisi değildir.
3. `redforums-backups` adında bir bucket oluşturun. Standard sınıfını ve Automatic konumu seçin. Bu kurulum varsayılan global R2 endpoint'ini kullanır.
4. Bucket Settings'te Public Development URL (`r2.dev`) kapalı kalsın ve Custom Domain bağlamayın. Yedekleri herkese açmayın; R2'ye ait yeni DNS kaydı gerekmez.

## 2. S3 erişim anahtarları

R2 Overview → Manage R2 API Tokens bölümünden bir anahtar oluşturun. İzin **Object Read & Write**, erişim yalnızca **redforums-backups** bucket'ı olsun. Tüm Cloudflare hesabına veya tüm bucket'lara yönetici yetkisi vermeyin. Bu izin listeleme, okuma, yükleme ve eski yedekleri silmek için kullanılır.

Oluşturulan **Access Key ID** ve **Secret Access Key** değerlerini doğrudan Railway Variables'a girin; sohbet, kaynak dosya, ekran görüntüsü veya GitHub'a koymayın. Normal Cloudflare API tokenı bu iki S3 anahtarı yerine kullanılamaz. Endpoint adresini bucket/hesap ayrıntılarındaki S3 API alanından alın.

## 3. Ayrı şifreleme anahtarı

R2'ye veri gitmeden önce uygulama Node.js'in AES-256-GCM desteğiyle şifreler. `BACKUP_ENCRYPTION_KEY`, 32 rastgele baytın base64 değeridir; MFA anahtarından farklı olmalıdır. Anahtarı yalnızca bir kez oluşturun. Kendi terminalinizde üretme örneği:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

Çıktıyı Railway'e ve Railway'den bağımsız güvenli parola yöneticinize kaydedin; paylaşmayın veya görüntüsünü göndermeyin. **BACKUP_ENCRYPTION_KEY ve mevcut MFA_ENCRYPTION_KEY, Railway projesi silinse de erişebileceğiniz yerde saklanmalıdır.** İlki olmadan şifreli yedek açılamaz; ikincisi olmadan yedekteki TOTP kurulumları kullanılamayabilir. Anahtarlar veritabanı yedeğine eklenmez. Eski yedekleri açmak için o tarihte kullanılan anahtar gerekir; anahtarları gelişigüzel yenilemeyin.

## 4. Railway değişkenleri

Önce aşağıdaki değerleri ekleyin; gerçek gizli değerleri yalnızca Railway paneline yazın:

```dotenv
BACKUP_S3_ENDPOINT=https://HESAP_ID.r2.cloudflarestorage.com
BACKUP_S3_BUCKET=redforums-backups
BACKUP_S3_PREFIX=redforums/production/
BACKUP_S3_ACCESS_KEY_ID=S3_ACCESS_KEY_ID
BACKUP_S3_SECRET_ACCESS_KEY=S3_SECRET_ACCESS_KEY
BACKUP_ENCRYPTION_KEY=AYRI_32_BAYT_BASE64_ANAHTAR
```

Kod güncellemesi yayımlandıktan ve anahtarları güvenli yere kaydettikten sonra **en son** `OFFSITE_BACKUP_ENABLED=true` ekleyip Deploy yapın. Yanlış/eksik etkin yapılandırma başlangıçta reddedilir. `DB_PATH=/data/redforums.db`, `PUBLIC_ORIGIN` ve mevcut MFA/IP ayarlarını koruyun. `TRUST_PROXY` ile ilgili bir değişiklik gerekmez.

R2 endpoint'i yalnızca `https://<32 haneli hesap ID>.r2.cloudflarestorage.com` biçiminde kabul edilir; başka bir sunucuya veya HTTP adresine gizli anahtar/veri gönderilmez. SDK bölgesi `auto` değeridir. Bucket public erişim durumu panelde ayrıca doğrulanmalıdır; uygulama bunu R2'nin S3 API'sinden doğrulayamaz veya değiştiremez.

## 5. İlk aktarım ve günlük çalışma

- Sunucu açılırken bugünün yerel yedeği yoksa alınır. Ardından en yeni yerel kopya R2'ye aktarılır; bugün zaten yerel yedek varsa yeni kopya üretmeden onu gönderir.
- Kaynak, çalışan DB dosyası değil, SQLite Online Backup API ile oluşturulmuş ve bütünlük kontrolünden geçmiş tek dosyalık kopyadır. Yedek hazırlama canlı kullanıcıları değiştirmez.
- Dosya AES-256-GCM ile şifrelenir. Nesne adı örneği: `redforums/production/redforums-20270110T030000000Z-12345678.db.rfbak`. Plaintext dosya R2'ye gönderilmez.
- Koşullu yükleme aynı nesnenin üzerine yazmaz. Yükleme yanıtı kaybolmuşsa sonraki deneme mevcut kopyayı kontrol eder; rastgele ikinci bir nesne yaratmaz.
- Yüklenen nesne geri indirilir, şifresi doğrulanır ve yerelde doğrulanmış SQLite dosyasıyla SHA-256 eşitliği kontrol edilir. Bu tamamlanmadan eski R2 kopyaları silinmez.
- Yalnızca bu prefix altında uygulamanın dosya adı biçimine uyan nesneler yönetilir. Başka prefix ve tanınmayan dosyalar silinmez. Prefix'i bu uygulama için ayırın.
- Son 7 kopya tutulur; elle alınan ek kopyalar da bu sayıya dahildir. Bu, her durumda 7 takvim günü saklama garantisi değildir.
- Aktarım hatasında yerel yedek korunur, hata kaydı oluşturulur ve 15 dakika sonra aynı en yeni kopya yeniden denenir. Uzak servis yavaşlığı uygulamanın HTTP sunucusunun açılmasını bekletmez.
- Şifreleme ve doğrulamada belleğin sınırlı kullanımı için bir SQLite kopyasının sınırı **64 MiB**'dır. Sınır aşılırsa uzak aktarım durur ve hata verir; sessizce yedeksiz başarı gösterilmez. Veri büyüdüğünde disk ve bu sınır yeniden planlanmalıdır.
- Uygulama kapalıyken yeni yedek üretilmez. Site çalışmıyorsa günlük yeni kopyanın dışarıdan bağımsız alınması bu özelliğin kapsamı değildir.

Başarılı aktarım günlüğü `Disk dışı şifreli yedek geri indirilerek doğrulandı` ifadesini içerir. Yönetici oturumuyla `/api/admin/backups` yanıtındaki `offsite.enabled`, `lastVerifiedAt`, `lastObjectCreatedAt` ve `lastError` alanları durum verir. Yapılandırma anahtarları ve yedek içerikleri bu yanıtta veya günlüklerde gösterilmez.

Elle yeni bir yerel kopya alıp etkin R2'ye göndermek için `npm run backup` kullanılır. Bu komut **sunucunun doğru DB_PATH ve gizli değişkenlerinin olduğu ortamda** çalıştırılmalıdır. Boş bir yerel projede çalıştırmak canlı Railway verisini yedeklemez.

## 6. İndirme ve güvenli geri yükleme denemesi

R2 panelinden `.rfbak` nesnesini özel bilgisayarınıza indirebilirsiniz. S3 ayarları ve şifreleme anahtarı güvenli yerel ortamınızda varsa komut satırı alternatifi:

```powershell
npm run backup:remote -- list
npm run backup:remote -- download redforums-20270110T030000000Z-12345678.db "C:\private\download.rfbak"
npm run backup:decrypt -- "C:\private\download.rfbak" "C:\private\restored-test.db"
npm run backup:check -- "C:\private\restored-test.db"
```

Örnekteki dosya adını gerçek listeden alın. `download` komutu `.rfbak` eki olmadan listedeki `.db` adını ister. Çıktı klasörü önceden var olmalı; kullanıcıya özel bir klasör seçin. Dosya indirme ve şifre çözme mevcut dosyanın üzerine yazmaz. Şifre çözme doğru anahtarı ve SQLite bütünlüğünü doğruladıktan sonra **yeni bir dosya** oluşturur; yapılandırılmış canlı DB yoluna yazmayı reddeder. İşlem sırasında süreç kesilirse yarım çıktı kalabilir; onu kullanmayın, farklı yeni adla tekrar deneyip kontrol edin.

İlk gerçek kopya oluşturulduktan sonra bu denemeyi yapın. `restored-test.db` içindeki beklenen forum verilerini ayrı bir test ortamında kontrol edin; testi çalışan sitenin dosyasının üzerine kopyalama yaparak uygulamayın. `.db`, `.rfbak`, `.env` ve anahtarlar Git dışında kalır. Çözülmüş kopya kişisel veriler içerir; güvenli yerel dizinde tutun ve ihtiyaç kalmadığında kendiniz kaldırın.

Gerçek kurtarmada bakım penceresi açın, mümkünse güncel durumu da yedekleyin, doğrulanmış kopyayı kontrollü taşıyın ve **aynı MFA anahtarını** kullanın. Yedek tarihinden sonraki içerik ve parola değişikliklerinin geri alınacağını hesaba katın. Yedeklerde oturumlar ve bekleyen doğrulama/giriş tokenları yoktur; kullanıcılar parola yenilemeye işaretlidir ve eski kurtarma kodları çıkarılmıştır. MFA açık kalır: uygulama koduyla giriş yapılır, parola yenilenir ve yeni kurtarma kodları oluşturulur.

## Kapsam ve testler

Bu çözüm Railway diski/projesi kaybına karşı başka sağlayıcıda bir kopya sağlar. R2 hesabının, yazma/silme anahtarının veya Railway çalışma ortamının ele geçirilmesine karşı değiştirilemez yedek garantisi sunmaz. R2 ve Cloudflare hesabında 2FA kullanın, erişim anahtarını tek bucket ile sınırlayın. Daha güçlü silinme koruması/ayrı hesap politikası ayrıca planlanabilir.

Otomatik testler gerçek SQLite kopyasıyla şifreleme/çözme ve ayrı dosyaya geri dönüşü; yanlış anahtar, bozulmuş dosya, uzak erişim hatası, cevabı kaybolmuş yükleme, 7 kopya saklama, prefix izolasyonu, 15 dakika sonra yeniden deneme ve kapanış davranışını kontrol eder. Gerçek AWS SDK istek biçimi de sahte ağ taşıyıcısıyla test edilir. Bu testler gerçek R2 hesabına bağlanmaz; gerçek hesabınızda ilk yükleme ve geri yükleme denemesi ayrıca tamamlanmalıdır.

Kaynaklar: [R2 başlangıç](https://developers.cloudflare.com/r2/get-started/), [fiyatlandırma ve ücretsiz kota](https://developers.cloudflare.com/r2/pricing/), [özel/public bucket davranışı](https://developers.cloudflare.com/r2/buckets/public-buckets/), [R2 S3 erişim anahtarları](https://developers.cloudflare.com/r2/api/tokens/), [koşullu yükleme](https://developers.cloudflare.com/r2/api/s3/conditional-operations/).
