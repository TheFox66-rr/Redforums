# GitHub güvenlik korumaları

Bu pakette kaynak dosyaları hazırlanmıştır. Dosyanın varlığı, GitHub hesabındaki yönetim ayarlarının açıldığını göstermez. Bağlı entegrasyon yönetim API'sini 403 ile reddettiği için aşağıdaki hesap ayarları depo sahibinin oturumunda uygulanıp ayrıca doğrulanmalıdır. Anahtar/token paylaşımı gerekmez.

## 1. Dosyaları yayımlama

`.github/workflows/security.yml`, `.github/dependabot.yml` ve `SECURITY.md` dosyalarını GitHub'a gönderin. `.github` gizli klasörünü atlamayın. Uygulama veya Railway sırrı Actions'a eklenmez.

**Actions → Security checks** altında şunların başarılı olmasını bekleyin:

- `Tests (Node 24)`
- `Tests (Node 26)`
- `Dependency audit`

`Dependency review` yalnız pull request'te çalışır. Kökü `main` olan push, pull request, haftalık zamanlama ve elle çalıştırma desteklenir. Testlerde geçici DB ve sahte e-posta taşıyıcıları kullanılır. Workflow yalnız `contents: read` ister, checkout kimlik bilgilerini saklamaz; `pull_request_target`, uygulama sırları ve otomatik birleştirme kullanılmaz. Action sürümleri doğrulanmış tam commit SHA'larına sabitlenmiştir; Dependabot bunlar için güncelleme PR'ı açar.

`npm audit` üretim ve geliştirme bağımlılıklarını lockfile üzerinden kontrol eder, yüksek/kritik bulguda başarısız olur. PR bağımlılık incelemesi de yüksek/kritik yeni bulguları reddeder. Daha düşük önem seviyeleri göz ardı edilmiş sayılmaz; Dependabot ve audit çıktısı üzerinden incelenir.

## 2. Depo güvenlik özellikleri

[Settings → Advanced Security](https://github.com/TheFox66-rr/Redforums/settings/security_analysis) sayfasında:

1. **Dependabot alerts**: açık.
2. **Dependabot security updates**: açık. Bu, haftalık sürüm güncelleme dosyasından ayrı ayardır.
3. **Secret scanning**: açık.
4. **Push protection**: açık. Gerçek bir anahtar bulunursa push'u aşmayın; anahtarı iptal edip yenileyin.
5. **CodeQL analysis → Set up → Default → Enable CodeQL**: JavaScript/TypeScript için açın. İlk taramanın tamamlandığını Security bölümünden doğrulayın. Default setup seçildiği için pakete ikinci bir CodeQL workflow'u eklenmedi.
6. **Private vulnerability reporting**: açık. Böylece SECURITY.md'deki özel bildirim bağlantısı kullanılabilir.

Bu özelliklerin mevcut değeri yönetim izni olmadan okunamadı; kapalı oldukları varsayılmamıştır. Ücretli bir paket veya deneme başlatmayın; depo herkese açıktır. Bir seçenek ücretli plan istiyorsa durup plan/uygunluğu kontrol edin.

## 3. Actions izinleri

[Settings → Actions → General](https://github.com/TheFox66-rr/Redforums/settings/actions):

- **Workflow permissions → Read repository contents and packages permissions** seçin.
- **Allow GitHub Actions to create and approve pull requests** kapalı kalsın.
- Dış katkıcı workflow onayında **Require approval for all external contributors** seçin.
- Workflow'ların standart GitHub hosted runner'larda çalışmasına izin verin. Bu proje için kendi bilgisayarınızı self-hosted runner olarak eklemeyin.

## 4. main dalı koruması — ilk CI geçtikten sonra

İlk dosya gönderimi ve yukarıdaki üç kontrolün başarılı olması tamamlanmadan bu aşamayı açmayın.

[Settings → Branches](https://github.com/TheFox66-rr/Redforums/settings/branches) sayfasında `main` için branch protection rule:

- **Require a pull request before merging**: açık.
- Tek geliştirici olduğu için **Require approvals**: kapalı / onay sayısı 0. Böylece kendi PR'ınız bağımsız bir incelemeci bulunmadığı için kilitlenmez.
- **Require status checks to pass before merging**: açık. GitHub Actions kaynaklı `Tests (Node 24)`, `Tests (Node 26)` ve `Dependency audit` kontrollerini seçin.
- **Require branches to be up to date before merging**: açık.
- **Require conversation resolution before merging**: açık.
- **Do not allow bypassing the above settings**: açık.
- **Allow force pushes** ve **Allow deletions**: kapalı.

Başka bir mevcut korumayı kaldırmayın veya zayıflatmayın. Bu kurulumdan sonra doğrudan `main` push yerine yeni dal → PR → başarılı kontroller → merge kullanılır. Railway birleştirilmiş `main` commitini yayımlar. CodeQL/Dependency review'u zorunlu durum kontrolü yapmadan önce PR'larda gerçekten çalıştığını ve doğru check adını doğrulayın.

## 5. Son doğrulama

İlk push sonrasında CI koşusunu; zararsız bir belge değişikliği içeren ayrı PR ile de PR testleri ve Dependency review'u doğrulayın. Sonrasında örnek PR birleştirilmeyebilir veya kapatılabilir. Gerçek bir gizli anahtarı test amacıyla commit etmeyin. Depo güvenlik özellikleri yalnız dosyaların yüklenmesiyle tamamlandı sayılmaz.

Kaynaklar:

- [GitHub güvenlik başlangıcı](https://docs.github.com/en/code-security/getting-started/quickstart-for-securing-your-repository)
- [CodeQL default setup](https://docs.github.com/en/code-security/code-scanning/enabling-code-scanning/configuring-default-setup-for-code-scanning)
- [Branch protection](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches)
