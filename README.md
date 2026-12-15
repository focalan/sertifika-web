# Toplu Sertifika Hazırlama – Web Sürümü

Python/Windows uygulamasının (v0.9.2) tarayıcıda çalışan karşılığıdır. Sunucu yoktur:
Excel listesi, PDF şablonları ve öğrenci bilgileri **yalnızca kullanıcının kendi tarayıcısında** işlenir, hiçbir yere gönderilmez.

## Özellikler
- Pastel renkli, numaralı adımlarla ilerleyen arayüz (tamamlanan adımlarda ✓ işareti, Geri/Sonraki düğmeleri)
- Excel ve PDF dosyalarını sayfaya sürükleyip bırakarak yükleme
- Excel (.xlsx) veya CSV ile öğrenci listesi (sütunlar: İSİM, SOYİSİM, OKUL, SEVİYE; isteğe bağlı: Okul Müdürü, ŞUBE, TARİH, SERTİFİKA NO)
- Okul bazında müdür adını düzenleme; müdür adlarını ayrı bir Excel dosyasından (OKUL, Okul Müdürü sütunları) toplu yükleme
- PDF şablonu üzerinde öğrenci ve müdür adı konumunu tıklayarak / sürükleyerek belirleme, ızgara, canlı yazı önizlemesi
- Yazı tipi: hazır Türkçe destekli paket, **bilgisayarınızdaki yazı tipleri** (Chrome/Edge: Arial, Times New Roman, Calibri… listeden seçilir) veya kendi .ttf dosyanız; her alan için ayrı yazı tipi, punto ve renk (her PDF şablonu için ayrı saklanır ve yedeğe dahildir; "Yazı ayarlarını tüm şablonlara kopyala" düğmesiyle çoğaltılabilir)
- Seviye – şablon eşleştirme: seviyeler ANASINIFI (3-5 yaş), İLKOKUL (1-4), ORTAOKUL (5-8), LİSE (9-12) gruplarında listelenir (`10`, `10.`, `10. sınıf` aynı seviye sayılır)
- Ek alanlar: tarih, şube ve sertifika numarası (konumları PDF üzerinde belirlenir; yalnızca konumu verilen alanlar yazdırılır)
- Sertifika numarası: önek + başlangıç + basamak sayısı ile otomatik (ör. SRT-2026-0100). Excel'de SERTİFİKA NO sütunu varsa o kullanılır
- İsim biçimi: olduğu gibi / Ad Soyad / AD SOYAD / ad soyad (Türkçe İ-ı kurallarıyla), öğrenci ve müdür için ayrı
- Okul ve seviye seçerek üretim (numaralar seçimden etkilenmez, böylece tek okulu yeniden üretince aynı numaralar çıkar)
- Test sertifikası (seçili öğrenci ile, sayfada önizlemeli)
- Toplu üretim: okul klasörleri içinde birleşik PDF'ler, tek ZIP olarak indirilir
- Yedek alma / yedekten yükleme (ayarlar + şablonlar + yazı tipleri)

## GitHub Pages ile yayınlama
1. GitHub'da yeni bir depo (repository) oluşturun.
2. Bu klasörün **içindeki** dosyaları (index.html, js/, css/, vendor/, fonts/ …) depoya yükleyin.
3. Depoda **Settings → Pages → Build and deployment**: Source = *Deploy from a branch*, Branch = `main`, klasör = `/ (root)` → Save.
4. Birkaç dakika sonra `https://KULLANICI-ADINIZ.github.io/DEPO-ADI/` adresinde yayında olur. Bu adresi paylaşın.

> Not: Ücretsiz GitHub hesaplarında Pages için depo herkese açık (public) olmalıdır; adresi bilen herkes uygulamayı açabilir.
> Depoda öğrenci verisi bulunmaz; veriler her kullanıcının kendi tarayıcısında kalır.

## Yerelde çalıştırma
Dosyaya çift tıklayarak açmak çalışmaz (tarayıcılar bunu engeller). Klasörde şunu çalıştırın:

    python -m http.server 8000

ve tarayıcıda `http://localhost:8000` adresini açın.

## Yazı tipi motoru (fontkit)
PDF'e özel yazı tipi gömmek için `fontkit` kütüphanesi gerekir. `vendor/fontkit.umd.min.js` dosyası yoksa ilk kullanımda jsDelivr CDN'inden yüklenir.
Siteye gömmek için bu adresteki dosyayı kaydedip `vendor/` klasörüne koyun ve GitHub'a gönderin:
`https://cdn.jsdelivr.net/npm/@pdf-lib/fontkit@1.1.1/dist/fontkit.umd.min.js`
Uygulama önce oradakini kullanır; çıktı sekmesinin altındaki satır hangi modda çalıştığını gösterir.

## Yazı tipleri hakkında
- Yalnızca TrueType (.ttf) tabanlı yazı tipleri PDF'e güvenle gömülür. CFF tabanlı .otf ve .ttc koleksiyonları reddedilir.
- Yazı tipi PDF'e tam olarak gömülür (alt küme değil); bu yüzden PDF dosyaları yazı tipi boyutu kadar büyür, ama metin her görüntüleyicide doğru görünür.
- Bilgisayardaki yazı tiplerini listeleme özelliği yalnızca Chrome ve Edge'de vardır ve izin ister. Seçilen yazı tipleri yalnızca o tarayıcıda saklanır.

## Sınırlamalar
- Eski `.xls` biçimi desteklenmez; Excel'de "Farklı Kaydet → .xlsx" yapın.
- Ayarlar tarayıcıya özeldir (başka bilgisayara taşımak için Yedek Al / Yedekten Yükle).
- Her şablonun yalnızca ilk sayfası kullanılır.
