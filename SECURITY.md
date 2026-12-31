# Güvenlik politikası

Güvenlik düzeltmeleri güncel `main` sürümüne uygulanır. Eski kopyalar ve fork'lar için ayrı bakım garantisi verilmez; güncellemeleri kendi kurulumunuza uygulayın.

## Açık bildirme

Depodaki **Security → Report a vulnerability** üzerinden özel bildirim gönderin. Özellik henüz etkin değilse, herkese açık bir issue'da yalnızca özel iletişim talep edin; açığın ayrıntılarını veya kullanıcı verilerini yayımlamayın.

Özel rapora etkilenen sürüm/commit, ilgili uç veya dosya, beklenen ve gözlenen davranış ile kendi test verilerinizdeki sınırlı yeniden üretim adımlarını ekleyin. Gerçek parola, oturum, API anahtarı, kişisel veri veya veritabanı kopyası göndermeyin.

Canlı sistemde veri silme/değiştirme, diğer kullanıcıların hesaplarına erişme, yoğun trafik oluşturma veya üçüncü taraf hizmetleri test etme yetkisi bu belgeyle verilmez. Testleri yerel kurulum ve kendi hesaplarınızla sınırlandırın.

## Bakım

Bağımlılık ve GitHub Actions güncellemeleri Dependabot pull request'leriyle incelenir. Güvenlik testleri yeni açıklara ilişkin tüm olasılıkları kapsamaz; başarılı tarama güvenlik garantisi değildir. Açıkların ayrıntıları, etkilenen kullanıcılar ve düzeltme durumu dikkate alınarak koordineli paylaşılmalıdır.
