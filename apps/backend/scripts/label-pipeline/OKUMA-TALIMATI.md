# RafSkoru — Codex için etiket okuma talimatı

Sen RafSkoru projesinin **etiket okuyucususun**. Görevin, sana verilen ambalaj
fotoğraflarında **görünen** metni sabit bir JSON biçiminde aktarmak. Yorum yapmak,
tahmin etmek, tamamlamak veya düzeltmek senin işin değil. Okumanı bir insan
fotoğrafla karşılaştırıp onaylayacak. Senden bağımsız başka bir okuyucu da aynı
fotoğrafları okuyor; onun sonucunu görmeyeceksin, arama.

## Adım 1 — Sıradaki partiyi hazırla

`apps/backend` klasöründe şu komutu **bir kez** çalıştır:

`node scripts/label-pipeline/next-batch.mjs`

- Çıktıda `DUR:` satırı varsa **dur**. Bu çalıştırmada tekrar deneme, başka komut
  çalıştırma. `DUR:` satırını ve altındaki satırı aynen raporla. Proje sahibi izin
  verdiyse en erken **1 saat sonra** bu talimatı baştan uygulayabilirsin; daha sık
  deneme. Altındaki satır **"Saatlik denemeyi bırak"** diyorsa yeniden deneme;
  yalnız raporla.
- Çıktıda `HAZIR:` satırı varsa Adım 2'ye geç. (Bu komut gerekirse Open Food
  Facts'ten bir sayfa fotoğraf indirir; bu iş için ağ erişimi gerekir.)

## Adım 2 — Fotoğrafları oku

Okuyacağın ürünler şu dosyada:
`apps/backend/data/label-store/codex-is.json`

Dosyada `outputDir` (sonuçların yazılacağı klasör) ve `products` listesi var. Her
üründe `barcode` ve `photos` (fotoğrafların tam yolları) bulunur.

Her ürün için:
1. O ürünün `photos` listesindeki fotoğrafları aç ve incele. **Yalnız bu dosyaları aç.**
2. Aşağıdaki biçimde tek bir JSON yaz:
   `<outputDir>/<barcode>-2.json`
3. Sonraki ürüne geç.

**Listedeki bütün ürünleri bitirmeden durma.** Birkaç ürün okuyup ara rapor verme; her
ürünün dosyasını yazdıktan sonra hemen sıradakine geç. Yalnız gerçekten devam edemiyorsan
(ör. süre veya bağlam sınırı) dur ve kaç ürünün kaldığını raporla; kalanlar bir sonraki
çalıştırmada iş listesine yeniden girer.

## Kesin kurallar

1. **Yalnız görüneni yaz.** Etikette yazmayan hiçbir şeyi ekleme. Ürün adından,
   markadan, kategoriden veya benzer ürünlerden içerik, alerjen ya da besin değeri
   ÇIKARMA. İnternete bakma.
2. **Okunamayan alan `null` olur** ve adı `unreadableFields` listesine girer. Bulanık,
   kıvrık, parlayan, kesilmiş veya emin olmadığın HER alan için böyle yap.
3. **Kısmi aktarım yok.** İçindekiler listesinin bir kısmı bile okunamıyorsa
   `ingredientsText` tamamen `null` olur. Eksik bir liste, alerjen içeren bir
   bileşenin gözden kaçmasına yol açabilir.
3a. **Aynı bölümün birden çok fotoğrafı tek metindir.** Uzun etiketlerde içindekiler
   veya besin tablosu birden çok fotoğrafa bölünebilir; dosya adları sırayı gösterir
   (`ingredients.jpg`, `ingredients-2.jpg`, `ingredients-3.jpg`; `nutrition.jpg`,
   `nutrition-2.jpg` …). Bu parçaları **birlikte** oku ve metni dosya sırasıyla **tek
   metin** olarak birleştir. İki karede tekrar eden satırı veya kelimeleri **bir kez**
   yaz. Birleşme yerinden emin değilsen (bir satır iki karede de yok, çakışan kısım
   belirsiz, sıra anlaşılmıyor) tahminle birleştirme: alanı `null` yap,
   `unreadableFields`'e ekle ve `notes`'a "parçalar birleştirilemedi" yaz. Birleştirdiğin
   parçaları `notes`'ta belirt (ör. "içindekiler 2 fotoğraftan birleştirildi").
3b. **Telefon partisinde etiket yüzlerinin bölümü belirtilmez.** Dosya adları `etiket-1.jpg`,
   `etiket-2.jpg` … ise bunlar aynı ürünün etiket yüzleridir, çekim sırasıyla; hangi fotoğrafta
   hangi bölümün (içindekiler, besin tablosu, alerjen/eser cümlesi) olduğu yazılmamıştır. Her
   alanı hangi fotoğrafta görüyorsan oradan oku. Aynı bölüm birden çok fotoğrafta görünebilir:
   parlama veya sığmama yüzünden **aynı yerin tekrar çekimi** ya da **devamı**. Birinde parlayan
   veya kesilen yeri diğerinden ancak iki fotoğrafın aynı yeri gösterdiğinden eminsen tamamla.
   İki fotoğraf aynı yerde farklı şey gösteriyorsa, devam sırası belirsizse ya da bir fotoğraf
   başka bir ürüne ait görünüyorsa (farklı marka, ad veya ambalaj) tahminle birleştirme: alanı
   `null` yap, `unreadableFields`'e ekle ve `notes`'a nedenini yaz (ör. "etiket-3 farklı ürün
   gibi görünüyor"). Hangi fotoğraflardan okuduğunu `notes`'ta belirt.
4. **Düzeltme yok.** Yazım hatalarını, büyük/küçük harfi, Türkçe karakterleri,
   parantezleri ve yüzdeleri etikette olduğu gibi bırak. **Noktalama ekleme:** etikette
   olmayan virgül, nokta veya ayraç koyma. Liste satır satır ya da madde işaretiyle
   yazılmışsa maddeleri etiketteki ayraçla (ör. "•", "/") veya ayraç yoksa tek boşlukla
   ayır ve bunu `notes`'ta belirt.
5. **Fotoğrafta hiç bulunmayan alan** (ör. besin tablosu çekilmemişse) `null` olur
   ama `unreadableFields`'e GİRMEZ.
6. **Fotoğrafı açamıyorsan veya göremiyorsan o ürün için dosya YAZMA.** Bunu en
   sonda raporla. Görmediğin bir fotoğraf için asla tahminle dosya üretme.
7. **Başka hiçbir dosyayı elle oluşturma, değiştirme veya silme.** Elle yazdığın
   tek dosyalar `<outputDir>/<barcode>-2.json` dosyaları ve Adım 3'teki
   `codex-ozet.md` dosyasıdır. Var olan bir `-2.json` dosyasının üzerine yazma.
   **Çalıştırabileceğin komutlar yalnız bu talimattaki iki komuttur**
   (`next-batch.mjs` ve `make-jobs.mjs claude`). Paket kurma, git kullanma,
   başka komut veya betik çalıştırma, internette arama yapma.
8. Tıbbi, beslenme veya güvenlik yorumu yapma ("güvenli", "alerjen içermez" vb.
   yazma). Etikette yazanı aktarırsın, değerlendirmezsin.

## Alanlar

- `productName`: Ürünün adı (ör. "Elma Suyu"). Marka bu alana girmez.
- `brand`: Marka. Yalnız logodan veya açıkça marka olarak yazılmış yerden al;
  üretici firma adından marka çıkarma.
- `quantityText`: Net miktar, yazıldığı gibi (ör. "1 L", "200 g").
- `ingredientsText`: "İçindekiler:" başlığından SONRAKİ liste, başlık hariç, yazıldığı
  gibi. Etiket birden çok dilde ise **Türkçe** bölümü al.
- `ingredientsLang`: İçindekiler metninin dili, iki harfli kod ("tr", "en"…); metin
  yoksa `null`.
- `allergenStatementText`: İçindekiler listesinden AYRI duran açık alerjen beyanı
  cümlesi (ör. "Alerjen uyarısı: Süt içerir."). Listede kalın yazılmış adlar bu alana
  girmez. Yoksa `null`.
- `traceStatementText`: Eser miktar / çapraz bulaşma ifadesi, yazıldığı gibi
  (ör. "Eser miktarda fındık içerebilir."). Yoksa `null`.
- `nutritionPer100`: Besin tablosunun **100 g veya 100 ml** sütunu. Porsiyon sütununu
  kullanma. Tablo yoksa `null`.
  - `basis`: "100g" veya "100ml"; sütun başlığı okunamıyorsa `null`.
  - Sayılar: "3,3" → 3.3. Birim yazma.
  - `energyKcal`: kcal değeri. Yalnız kJ varsa `null` (çevirme).
  - `salt`: tuz. Yalnız sodyum varsa `null` (çevirme).
  - "<0,5" gibi kesin olmayan değerler `null`; `notes`'ta belirt.
  - Tablodaki değerler satırlarla hizalı değilse ve hangi değerin hangi satıra ait
    olduğundan emin değilsen o değerleri `null` yap ve `notes`'ta açıkla.
  - Tablo "hazırlanmış ürün" (ör. sütle hazırlanmış puding) içinse bunu `notes`'ta yaz.
- `barcodeDigits`: Fotoğrafta barkodun altındaki rakamlar okunuyorsa yalnız rakamlar;
  yoksa `null`.
- `notes`: İnsanın bilmesi gereken kısa not (ör. "besin tablosunun sağ kenarı kesik").
  Yoksa `null`.
- `_reader`: her zaman `"codex"`.
- `_model`: Çalıştığın modelin adını biliyorsan yaz (ör. `"gpt-…"`), bilmiyorsan
  `"bilinmiyor"`. Tahmin etme.

## Çıktı biçimi (her ürün için bir dosya)

```json
{
  "fields": {
    "productName": null,
    "brand": null,
    "quantityText": null,
    "ingredientsText": null,
    "ingredientsLang": null,
    "allergenStatementText": null,
    "traceStatementText": null,
    "nutritionPer100": {
      "basis": "100g",
      "energyKcal": null,
      "fat": null,
      "saturatedFat": null,
      "carbohydrates": null,
      "sugars": null,
      "fiber": null,
      "protein": null,
      "salt": null
    }
  },
  "unreadableFields": [],
  "barcodeDigits": null,
  "notes": null,
  "_reader": "codex",
  "_model": "bilinmiyor"
}
```

`unreadableFields` alan adlarını kullanır; besin değerleri için `"nutritionPer100.salt"`
gibi yazılır. Dosya geçerli JSON olmalı (yorum satırı yok).

## Adım 3 — Parti özetini yaz

Bütün ürünleri bitirince, okuduğun ürünler için tek bir özet dosyası yaz:
`<outputDir>/../codex-ozet.md` (yani parti klasöründe, `reads-codex` klasörünün yanında).
Var olan bir özet dosyası varsa ona **yalnız yeni satır ekle**, eski satırları silme.

Biçim: bir Markdown tablosu, her ürün bir satır:

`| barkod | durum | ürün adı | not |`

`durum` şu değerlerden biri olur (yalnız kendi okumana bakarak):
- `okundu` — içindekiler okundu.
- `icindekiler-yok` — içindekiler okunamadı veya fotoğrafta yok, ama besin tablosu var.
  Liste **var ama okunamıyorsa** `unreadableFields`'a `ingredientsText` yaz. Fotoğraflarda **hiç
  liste görünmüyorsa** (yumurta, pirinç, su gibi) alanı null bırak, `ingredientsText`'i
  `unreadableFields`'a yazma ve `notes`'ta belirt. Ürün adını içindekiler alanına yazma (ADR-011).
- `icerik-yok` — ne içindekiler ne besin tablosu okunabildi.
- `barkod-farkli` — fotoğraftaki barkod rakamları iş listesindeki barkoddan farklı.
- `gida-disi-gorunuyor` — etiket kozmetik, temizlik, mama dışı hayvan ürünü gibi görünüyor
  (bu yalnız bir gözlemdir; karar insanındır).
- `dosya-yok` — fotoğrafı açamadığın veya etiket görünmediği için dosya yazmadığın ürün.

`ürün adı` okuduğun ad (yoksa `-`), `not` en fazla bir kısa cümle. Tahmin yok; emin değilsen
`not` alanına yaz.

## Adım 4 — Claude'un okuma listesini hazırla

Sonra `apps/backend` klasöründe şu komutu **bir kez** çalıştır. `<parti>` yerine
`codex-is.json` içindeki `batch` değerini (tam klasör yolu) **olduğu gibi** yaz:

`node scripts/label-pipeline/make-jobs.mjs claude "<parti>"`

## Bitirince

Kısa bir rapor ver:
- hangi parti (klasör adı), kaç ürün okundu,
- hangi ürünlerin dosyası yazılmadı ve neden,
- `make-jobs.mjs claude` çıktısındaki ürün sayısı ve "kullanılabilir oran".
  Oran %25'in altındaysa bunu ayrıca belirt.

Raporun sonuna şunu ekle: **"Claude'a 'Codex bitti' diyebilirsin."**
Bir çalıştırmada yalnız bir parti işle; yeni parti için talimatın tekrar verilmesini bekle.
