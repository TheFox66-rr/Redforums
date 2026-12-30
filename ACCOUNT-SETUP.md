# Hesap güvenliği kurulumu

Bu sürüm koyu tema okunabilirliğini düzeltir, profil parola formunu açılır bölüme alır ve `hesap.html` sayfasını ekler. E-posta sahipliği, parola sıfırlama, doğrulama uygulaması (TOTP) ve tek kullanımlık kurtarma kodları sunucu tarafında denetlenir. Şema mevcut veritabanına yeni sütun ve tablolar ekler; kullanıcı/parola/içerik kayıtlarını değiştirmez.

## Railway ve Resend

Railway Free/Trial/Hobby planlarında SMTP çıkışı kapalıdır; bu kurulum HTTPS üzerinden Resend API kullanabilir. Kod kurulumu tek başına e-posta gönderimini etkinleştirmez.

1. Resend hesabında sahibi olduğunuz bir alan adını veya alt alan adını ekleyin. Sağlayıcının verdiği DNS kayıtlarını alan adı yönetiminizde doğrulayın. Railway'in `up.railway.app` alan adını veya kendinize ait olmayan bir adresi gönderen alan adı olarak kullanmayın.
2. Gönderim yetkili bir API anahtarı oluşturun; mümkünse yalnızca ilgili alan adına izin verin. Anahtarı sohbet, GitHub veya kaynak dosyaya yazmayın.
3. Railway → Redforums → Variables bölümüne aşağıdaki değerleri ekleyin. Bunlar örnektir; anahtar ve gönderen adresini gerçek değerlerle değiştirin:

```dotenv
MAIL_PROVIDER=resend
MAIL_FROM=RedForums <hesap@size-ait-alan-adi.example>
RESEND_API_KEY=RESEND_PANELINDEKI_ANAHTAR
PUBLIC_ORIGIN=https://redforums-production.up.railway.app
```

4. Resend'de bu gönderim için bağlantı tıklama/açılma takibini kapatın. Sıfırlama bağlantılarının izleme servislerinde yeniden yazılmaması tercih edilir.
5. Yeniden dağıtımın ardından kendi hesabınızla `hesap.html` sayfasından doğrulama isteyin. E-posta bağlantısını açıp **Adresi doğrula** düğmesine basın. Yeni girişte adresin doğrulanmış göründüğünü kontrol edin. Sonra kendi hesabınızda parola sıfırlama akışını deneyin.

Gerçek üyelere gönderim için doğrulanmış gönderen alan adı gerekir; sağlayıcının test adresi genel kullanım için uygun değildir. Bu proje hesap açmaz, alan adı satın almaz veya plan yükseltmez. API isteğinin kabul edilmesi tek başına teslimat garantisi değildir; sağlayıcının teslimat günlüklerini de kontrol edin. Uygulama günlükleri e-posta gövdesini, bağlantı tokenını ve API anahtarını yazmaz.

## Genel SMTP alternatifi

SMTP'ye izin veren bir ortamda `MAIL_PROVIDER=smtp`, `MAIL_FROM`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` ayarlayın. 465 doğrudan TLS, diğer portlar zorunlu STARTTLS kullanır. Sertifika doğrulaması kapatılmaz. Resend seçildiğinde SMTP ayarları kullanılmaz; gönderim başarısız olduğunda başka sağlayıcıya sessizce geçilmez.

## TOTP şifreleme anahtarı

`MFA_ENCRYPTION_KEY`, 32 rastgele baytın base64 değeridir. Yalnızca ilk kurulumda oluşturup Railway Variables'a kaydedin. Anahtarı gizli bir parola yöneticisinde ayrıca koruyun. Bu anahtar veritabanı yedeğinde yoktur; yedek geri yüklerken aynı anahtar gerekir. Etkin MFA hesapları varken değiştirmek doğrulama uygulamasıyla girişi bozabilir. Anahtar yoksa yeni MFA kurulumu kapalı kalır; var olan kurtarma kodları kullanılabilir.

PowerShell'de anahtarı ekrana yazdırmadan Railway'e kaydetme (mevcut anahtarın üstüne **çalıştırmayın**):

```powershell
$mfaSetupKey = node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('base64'))"
$mfaSetupKey | railway variable set MFA_ENCRYPTION_KEY --stdin --skip-deploys
Remove-Variable mfaSetupKey
```

Değişkenlerin uygulanması için yeniden dağıtım gerekir. Varsayılan `DB_PATH=/data/redforums.db` ve `/data` kalıcı disk ayarlarını koruyun. Çalışan veritabanını eski bir dosyayla değiştirmeyin.

## Kullanıcı akışları

- **E-posta:** Mevcut hesaplar otomatik doğrulanmış sayılmaz. Gönderim yapılandırıldıktan sonra giriş yapılabilir; doğrulanmamış hesapların korumalı işlemleri doğrulamaya yönlendirilir. Yeni kayıt doğrulama e-postası gönderir. Yanlış eski adres, mevcut parola ve etkinse ikinci faktörle yeni adrese taşınabilir; yeni adres kanıtlanana kadar mevcut adres korunur.
- **Parolamı unuttum:** Giriş sayfasındaki bağlantı e-posta formunu açar. Var/yok hesap için aynı yanıt verilir; yalnızca doğrulanmış adrese gönderim yapılır. 30 dakikalık bağlantı tek kullanımlıdır. Etkin MFA varsa uygulama veya kurtarma kodu da gerekir. Yeni parola en az 12 karakter, en fazla 72 UTF-8 bayt olmalıdır. Değişiklik tüm oturumları kapatır.
- **MFA:** Profil → Hesap güvenliği → mevcut parola → QR veya elle kurulum anahtarı → uygulama koduyla onay. Onay tamamlanmadan etkinleşmez. 10 kurtarma kodu yalnızca bir kez gösterilir; güvenli yere kaydedin. Girişte parola yalnızca 5 dakikalık ara doğrulama oluşturur. Tam oturum ikinci faktörden sonra açılır. Uygulama kodunun yeniden kullanılması ve bir kurtarma kodunun iki kez tüketilmesi engellenir.
- **Kapatma / kurtarma kodlarını yenileme:** Mevcut parola ve geçerli ikinci faktör gerekir; tüm oturumlar kapanır. Kodları yenilemek önceki kurtarma kodlarının tamamını iptal eder. E-posta sıfırlaması MFA'yı kaldırmaz. Uygulama ve tüm kurtarma kodları kayıpsa otomatik bir MFA atlama yolu yoktur.
- **Sınırlar:** Doğrulama 24 saat, adres değişikliği ve sıfırlama 30 dakika, MFA kurulumu 10 dakika geçerlidir. E-posta yeniden gönderimi hesap/amaç başına en az 60 saniye bekler. Giriş/kurulum başına 5 kod denemesi ve hesap düzeyinde 15 dakikada 10 ikinci faktör denemesi sınırı vardır; ayrıca IP hız sınırları uygulanır.

E-posta doğrulaması adresin gelen kutusuna erişimi kanıtlar; gerçek kimliği veya kişinin güvenilirliğini kanıtlamaz. Mail ayarı eksikse ilgili işlemler kullanılamaz olarak görünür; hesaplar sırf yapılandırma eksik diye kilitlenmez. Hatalı fakat dolu sağlayıcı ayarı gönderimi engelleyebilir; gerçek teslimat testi bu nedenle gereklidir.

## Yedek geri yükleme

Günlük 7 kopya ve mevcut zamanlama korunur. Yeni yedeklerden oturumlar, bekleyen e-posta/giriş/kurulum tokenları ve kurtarma kodu özetleri çıkarılır. Böylece kullanılmış kurtarma kodları geri yüklemeyle yeniden geçerli olmaz. MFA açık kalır: geri yüklenen kullanıcı doğrulama uygulamasıyla giriş yapar, parolasını yeniler ve yeni kurtarma kodları üretir. Yedekleme canlı kullanıcının MFA/kod/oturum verilerini değiştirmez.

## Doğrulama

`npm ci`, `npm test`, `npm audit` çalıştırın. Testler geçici veri, sahte gönderici ve sabit test anahtarı kullanır; gerçek e-posta göndermez. HTTPS, gönderen DNS doğrulaması, teslimat ve kalıcı anahtarın saklanması canlı ortamda ayrıca tamamlanmalıdır.

Kaynaklar: [Railway e-posta çıkışı](https://docs.railway.com/networking/outbound-networking), [Resend alan adı doğrulama](https://resend.com/docs/dashboard/domains/introduction), [OWASP parola sıfırlama](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html), [OWASP MFA](https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html).
