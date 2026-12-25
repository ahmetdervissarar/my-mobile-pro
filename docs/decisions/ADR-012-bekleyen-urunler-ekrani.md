# ADR-012: Bekleyen ürünler ekranı (elle tamamlama)

Date: 2026-12-23
Status: Accepted (2026-12-23, proje sahibi: "Evet, başla"; aynı gün uygulandı) — proje sahibinin isteği (2026-12-23): emin olunamayan ürünleri elle tamamlayıp
kaydedebileceği ve yayına alabileceği bir ekran. Uygulama onay bekliyor; kod yazılmadı.

## Context

- Emin olunamayan ürün depoya hiç girmez: aktarım dosyası `imports-bekletilen/` altında, fotoğrafları
  masaüstündeki `emin-olunamayanlar/` klasöründe, nedeni `LISTE.md` ve `teyit-listesi.md`'de durur.
  Proje sahibinin bu ürünleri tamamlayabileceği bir yer yoktur.
- Ölçüm (2026-12-23): gönüllü ve telefon partilerinde aktarım dosyası bekleyen, depoda bulunmayan
  167 ürün var (gönüllü 102, telefon 65); hepsinin fotoğrafı diskte. 103'ünde en az bir okuma
  içindekileri okumuş, 64'ünde okunmuş içindekiler yok. Okumaya hiç girmemiş birkaç ürün bu sayının dışında.
- Onay ekranında (`apps/intake/admin/labels.js`) alan düzeltme, fotoğraf görüntüleme ve onay zaten
  var; yalnız depodaki adayları gösterir ve fotoğraf eklenemez.

## Decision (öneri)

1. Yönetici paneline **"Bekleyenler"** sekmesi eklenir. Liste: ürün, barkod, bekleme nedeni, gereken.
   Arama ve süzme: "karar gerekiyor" / "bilgi eksik" / "barkod".
2. Ürün açılınca solda fotoğraflar, sağda form. İki okumanın aynı okuduğu alan dolu gelir; ayrışan
   alanda seçim istenir; okunamayan alan boş ve işaretli gelir.
3. **Fotoğraf eklenir:** eksik yüz (ön, içindekiler, besin tablosu, barkod) bilgisayardan yüklenir.
   Türü, boyutu ve içeriği sunucuda denetlenir; konum bilgisi (EXIF) silinir. Yeni paket gerekmez.
4. **Barkod düzeltilebilir**; sağlama basamağı denetlenir, eski numara kayıtta kalır.
5. İki düğme: **"Taslağı kaydet"** (yarım iş kaybolmaz, uygulamada görünmez) ve **"Onayla"**.
6. **"Yeni ürün ekle":** listede olmayan ürün barkod + fotoğraf + form ile girilir.
7. "Listeden çıkar" ürünü nedeni yazılarak kapatır; dosyası silinmez. Çıkarılan her ürün yeniden
   çekilecekler listesine girer (proje sahibi kararı, 2026-12-23).

## Değişmeyen kurallar

- Fotoğrafı olmayan bölüm onaylanamaz (ADR-009 §4: tarih + etiket fotoğrafı + onaylayan).
- "İçindekileri fotoğrafla karşılaştırdım" işareti zorunludur. Boş alerjen cümlesi "yok" değil,
  "belirtilmemiş" sayılır; hiçbir alan tahminle doldurulmaz.
- Elle girilen değer köken olarak işaretlenir (`human_entry`); makine okumaları değişmeden saklanır.
- Bekleme nedeni ekranda durur; onaylayan nedeni gördüğünü işaretler. Enerji değeri öteki
  değerlerle tutmuyorsa yalnız uyarılır, değer düzeltilmez.
- Risk motoru, alerjen kapısı ve puanlama değişmez.

## Uygulama

| Parça | Değişiklik |
|---|---|
| `labelStore/types.ts`, `db.ts` | `human_entry` okuyucu türü; taslak tablosu |
| `labelStore/held.ts` (yeni) + `reviewRoutes.ts` | bekleyenleri listele/aç, fotoğraf ekle, taslak kaydet, onayla, kapat |
| `apps/intake/admin/` | "Bekleyenler" sekmesi; formun ortak kısmı mevcut onay ekranından |
| `bekleyenleri-ice-al.mts` (yeni) | partilerdeki yüklenmeyen ürünleri nedenleriyle listeye alır; tekrar çalıştırılabilir |
| `toplama-ihtiyac.mts` | ekranda onaylanan ürün yeniden istenmez; listeden çıkarılan ürün üç yüzüyle yeniden istenir |

Onay tek işlemdir: aday oluşturma ve onay birlikte yazılır, hata olursa ikisi de yazılmaz. Geri alma:
tek commit; depoya yalnız yeni tablo eklenir. Önce yedek alınır.

Testler: fotoğrafsız bölüm reddedilir; işaretsiz onay reddedilir; geçersiz barkod reddedilir; taslak
uygulamaya çıkmaz; elle girilen alerjen cümlesi mevcut kontrole aynen gider; resim olmayan dosya
reddedilir; ekran geçici bir depo kopyasında uçtan uca denenir. `product-data-contract-reviewer` ve
`allergen-safety-reviewer` incelemesi yapılır.

## Uygulama sırasında alınan kararlar (2026-12-23)

- **Ek onaylar** (`held.ts::heldConfirmations`): değer değiştirilmez, sorulur. Kod mesajın özetini taşır;
  değer sonradan değişirse eski onay geçmez. Sorulanlar: okumada ya da eski onaylı kayıtta geçen alerjenin
  son metinde olmaması, cümlenin hafiflemesi ("içerir" → "içerebilir"), okuyucunun görüp okuyamadığı cümle,
  okuması olmayan üründe boş cümle, fotoğrafta görünmeyen barkod, OFF'tan alınmış yüz, enerji tutarsızlığı.
- **"Liste yok" (ADR-011):** iki okuma koşulunun yerine insanın işareti ve ayrı bir onay geçer. Bir okuma
  liste görmüşse reddedilir; okuyucu listeyi okuyamamışsa ancak yeni eklenen arka yüz fotoğrafıyla denebilir.
- **Fotoğrafı başka ürüne ait olabilecek kayıtta** okumalar forma taşınmaz, fotoğraf türlerini insan seçer.
- Yüklenen fotoğrafın konum gibi üst verisi diske yazılmadan silinir.
- `mentionedAllergenTags` yalnız hatırlatma içindir; alerjen kararının ayrıştırması değişmedi.
- Bilinen sınır: listede açık kaydı olan barkod yeni bir partide de yüklenemezse yeni fotoğraflar kayda
  eklenmez; betik bu barkodları yazar. Tek okumalı üründe o okuma adaya değil bekleyen kaydına bağlı kalır.

## Kapsam dışı

- Onaylı deponun internetteki bir sunucuya taşınması. Depo ve onay ekranı bugün proje sahibinin
  bilgisayarındadır (`docs/sunucu-kurulum.md`); bu ayrı bir karardır.
- `teyit-listesi.md`'deki OFF kaynaklı eski satırlar: ilk sürümde yoktur, "Yeni ürün ekle" ile girilebilir.
