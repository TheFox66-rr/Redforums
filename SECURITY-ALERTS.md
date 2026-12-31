# Güvenlik e-postaları

Mevcut Resend HTTPS API veya SMTP yapılandırması kullanılır; yeni hizmet/hesap gerekmez. Özellik varsayılan olarak kapalıdır. Kaynak kodu yayımlamadan önce etkinleştirmeyin.

## Etkinleştirme

Yeni kod canlıya çıktıktan sonra Railway Redforums / production Variables:

```dotenv
SECURITY_ALERT_USERNAME=raymond
SECURITY_ALERTS_ENABLED=true
```

Bu kullanıcı adı, **sizin mevcut yönetici hesabınız** olmalıdır. Alıcı her gönderimde veritabanından yeniden bulunur: hesap admin rolünde, banlı olmayan ve e-posta adresi doğrulanmış olmalıdır. Başka yöneticiye otomatik geçiş veya istemciden alıcı adresi kabulü yoktur. E-posta, MFA, PUBLIC_ORIGIN ve yedekleme anahtarlarını değiştirmeyin. Yapılandırılmış mail servisi eksikse etkin yapılandırma başlangıçta reddedilir; alıcı uygun değilse e-posta gönderilmez ve kuyruk bekler.

İlk etkinleştirmede seçilen hesap için bir test bildirimi sıraya alınır. Gönderim sağlayıcısının kabul ettiği zaman, yönetici panelindeki **güvenlik bildirimleri** bölümünde görünür. Bu zaman, posta kutusuna teslim garantisi değildir; gelen kutusu ve spam bölümünü kontrol edin. Aynı bölümden test mesajı ve durum yenilemesi yapılabilir.

Gerçek sunucu ortamında komut satırı alternatifi:

```powershell
npm run security-alerts:test
```

Bu komut gerçek hedef ortamın DB_PATH ve mail değişkenleriyle çalıştırılmalıdır. Boş yerel DB üzerinde canlı kurulumu doğrulamaz; kullanıcı parolası veya token değeri istemez. Mevcut dosyayı açar, bulunmayan bir DB oluşturmaz.

## Hangi olaylar bildirilir?

- Otomatik yerel/R2 yedekleme adımının başarısız olması. R2'nin 15 dakikalık tekrar düzeni korunur.
- IP bazlı giriş/kayıt deneme sınırına ulaşılması; parola sıfırlama/e-posta/MFA deneme ve hesap yönetimi limitleri.
- Başarılı yönetici rol değişikliği ve ban/ban kaldırma işlemleri. Reddedilen bir değişiklik başarılı işlem olarak bildirilmez.
- Yönetici tarafından veya ilk etkinleştirmede üretilen test mesajı.

Giriş uyarısı bir deneme sınırına ulaşıldığını söyler; bunun saldırı olduğu sonucunu tek başına çıkarmaz. Ayrı kullanıcı kimliğine yönelik her başarısız giriş veya tüm sunucu hataları için bildirim üretmez. MFA'nın kendi sayaçları korunur; bu sürüm bildirimlerini HTTP deneme sınırlarına bağlar.

## Gizlilik ve tekrar sınırları

Mesajlarda yalnız olay türü, UTC zamanları, aynı penceredeki olay sayısı ve gerektiğinde işlemi yapan/hedef kullanıcı ID'si, yeni rol veya ban durumu bulunur. Parola, girişte yazılan kullanıcı/e-posta, ham IP, istek gövdesi, oturum çerezi, CSRF/doğrulama/kurtarma kodu veya içerik metni saklanmaz/gönderilmez.

Her olay türü sabit **30 dakikalık UTC pencerelerinde** birleştirilir. E-postada en son ayrıntılar ve gönderim anındaki toplam olay sayısı bulunur; ara durumların tamamı e-postada yer almaz. Başarılı yönetici rol/ban işlemleri ayrıca her seferinde Railway günlüğüne yalnız izinli alanlarla kaydedilir. Gönderimden sonra aynı pencerede gelen olay yeni e-posta üretmez; pencere sınırında iki uyarı kısa aralıkla gelebilir.

Gönderimler varsayılan 60 saniyelik döngüde denenir. UTC saat/gün sınırlarına göre **saatte en fazla 6, günde en fazla 24 gönderim denemesi**, en fazla 200 bekleyen kayıt ve 7 günlük kuyruk saklama sınırı vardır. Başarısız denemeler de bu sınırları tüketir. Eski kayıt temizliği yeni olay kaydedilirken yapılır. Kapasite dolarsa yeni e-posta sıraya alınamaz ve güvenli hata kodu günlüğe yazılır.

Sağlayıcı hatasında olay SQLite kuyruğunda kalır; 1, 2, 4, 8… dakika, en fazla bir saat arayla tekrar denenir. Süreç yeniden başlasa da kuyruk, tekrar pencereleri ve saatlik bütçe korunur. Sağlayıcı mesajı kabul ettikten hemen sonra süreç kapanır veya DB kaydı başarısız olursa tekrar mesajı oluşabilir; tam bir kez teslim garantisi yoktur. Alıcı ve gönderim durumu loglara açık adres veya gizli anahtar yazmadan izlenir.

Yedeklerin temizlenmesi sırasında bildirim kuyruğu ve saatlik gönderim bütçesi **yalnız yeni yedek kopyasında** boşaltılır. Böylece geri yükleme eski bildirimleri tekrar göndermez; canlı kuyruk korunur. İlk kurulum test işareti saklanır, yönetici yeni bir testi elle başlatabilir.

## Yönetici uçları

- `GET /api/admin/security-alerts`: etkinlik, alıcı hazırlığı, bekleyen kayıt sayısı, son sağlayıcı kabul zamanı ve güvenli hata kodu. Alıcı adresi veya anahtarlar döndürülmez.
- `POST /api/admin/security-alerts/test`: admin oturumu, CSRF ve aynı köken gerektirir; test mesajını sıraya alır. Yanıttaki 202 gönderildi anlamına gelmez.

## Kapsam ve testler

Bu özellik çalışan uygulamanın içindedir. Uygulama/DB kapalıysa veya e-posta sağlayıcısı erişilemezse anlık haber veremez; kuyruk uygun koşullarda daha sonra denenir. Harici kesinti izleme hizmetinin yerine geçmez. Aynı altyapıdaki disk kaybında henüz R2'ye alınmamış kuyruk kayıtları da kaybolabilir.

Testler sahte posta taşıyıcısı ve ayrı SQLite DB kullanır: doğru alıcı, doğrulama/rol/ban kontrolü, sırların filtrelenmesi, tekrar ve saatlik sınırların yeniden başlatma boyunca korunması, kuyruk kapasitesi, başarısız gönderim ve tekrar, eşzamanlı gönderici, ilk test mesajı, gerçek rol/ban/deneme sınırı kancaları ve anonim/kullanıcı/CSRF kontrolleri.
