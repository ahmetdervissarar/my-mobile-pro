# ADR-011: Etiketinde içindekiler listesi olmayan ürünler

Date: 2026-12-23
Status: Accepted — proje sahibi kararı (2026-12-23): "yumurta, pirinç gibi ürünlerde içindekiler
olmasa bile biz oraya yazalım; barkodu eksik olanları yine depoya alma."

## Context

Pirinç, mercimek, yumurta, su gibi ürünlerin etiketinde çoğu zaman "İçindekiler" bölümü yoktur.
Bu ürünler "içindekiler okunamadı" ile aynı sayılıyor ve depoya girmiyordu. Alan boş bırakılsaydı
yumurta alerjisi olan biri yumurta okuttuğunda yalnız "alerjen bilgisi eksik" görecekti.

**Mevzuat.** Gıda Etiketleme ve Tüketicileri Bilgilendirme Yönetmeliği (RG 26.01.2017/29960 mük.,
Resmî Gazete metninden doğrulandı; sonraki değişiklikler ayrıca incelenmedi):

- Adı bileşeniyle aynı olan tek bileşenli gıdada liste zorunlu değildir (madde 22/1-e).
- Liste yoksa alerjen "… içerir" diye yazılır (madde 24/1-c).
- **Gıdanın adı alerjene açıkça atıf yapıyorsa ayrıca bildirim gerekmez** (madde 24/1-d).

Yani yumurta kolisinde "yumurta içerir" yazmaması kurala uygundur ve etikette basılı gıda adı bu
durumda beyan yerine geçer. Alerjen cümlesinin bulunmaması da hiçbir şey kanıtlamaz.

## Decision

1. **İçindekiler alanı etiketteki gıda adından otomatik dolar.** Kaynak sabit bir sözlüktür
   (`labelStore/foodNameIngredients.ts`: yumurta, pirinç, bulgur, irmik, bakliyat, mısır, nişasta,
   şeker, bal, kahve, su, süt, çiğ kuruyemiş). Adda sözlük dışı tek sözcük kalırsa ("aromalı",
   "tuzlu", "yumurtalı erişte") öneri üretilmez. LLM ya da kategori çıkarımı yoktur.
2. **Koşullar (hepsi birden):** iki bağımsız okuma da listeyi görmedi ve aynı gıdayı okudu; liste,
   ad, alerjen ve eser cümlesi "okunamadı" işaretli değil; basılı alerjen cümlesi başka bir alerjen
   söylemiyor; ön yüz ve etiket yüzü çekilmiş; kayıt katalog/market kaynaklı değil. Barkodu
   görünmeyen ya da çözülemeyen ürün, her ürün gibi, depoya alınmaz.
3. **Son sözü insan söyler.** Okumalar değişmez; öneri onay ekranında dolu gelir. "Etiketin bütün
   yüzlerine baktım; içindekiler listesi yok" işareti olmadan onaylanamaz. Ad ya da alerjen cümlesi
   onayda düzeltilirse kural son hâle yeniden uygulanır. Ürün adı "basılı liste" diye girilemez.
4. **Köken taşınır.** Kayıt ve `ProductFacts` `ingredientsOrigin: 'food_name'` taşır; ekran bilginin
   etiketteki addan yazıldığını söyler. Metin içerik puanına girmez.
5. **Alerjen.** Gıdanın adı alerjenin kendisiyse (yumurta, bulgur, süt, ceviz…) alerjen beyan edilmiş
   sayılır (`allergenInfo.source: 'label_food_name'`): profil uyarısı çıkar, "alerjen bilgisi eksik"
   denmez. Etiketteki eser cümlesi aynen taşınır ve taranır.
6. **Adı alerjen olmayan gıdada** (pirinç, su, bal) içindekiler dolar, ama "alerjen bilgisi eksik"
   uyarısı kalır: bulaşma beyanı olmadığından "alerjen yok" denemez.
7. **OFF listesi varsa** ürün sayfasında OFF listesi gösterilir; addan yazılan metin onun yerine
   geçmez, yalnız alerjen kontrolüne eklenir.

CLAUDE.md ilke 3 ("ürün adından çıkarım güvenlik kararına giremez") için bu dar bir istisnadır:
kaynak, insan onaylı etikette basılı yasal gıda adıdır. `riskEngine.ts` değişmedi.

## İnceleme

`allergen-safety-reviewer` (2026-12-23) altı bulgu verdi. Düzeltilenler: marka sözcüğü silinince
"Soya Sütü"nün "Süt"e dönmesi; onayda değiştirilen adın denetlenmemesi; adın elle yazılıp basılı
liste sayılması; basılı cümleyle çelişen ad; ayrıntı panelindeki başlık. Hepsi testlidir.

**Açık kalan (proje sahibi kararı bekler):** Ürün OFF kataloğunda da varsa ve OFF'ta alerjen durumu
"bilinmiyor" ise, ürün sayfası yumurta uyarısını verir; ama arama, sepet ve alternatif çipi "veri
yok" göstermeye devam eder. Düzeltmek `catalogAllergenChip.ts` (alerjen kapısı) değişikliği ister.
Aynı çip, OFF'ta alerjen listesi varsa addan gelen yumurta için "içindekilerde geçiyor" diyebilir.

## Kabul testleri

- `labelStore/reviewRoutes.smoke.ts`: sözlük (kabul/ret örnekleri), koşullar, onay kapısı.
- `productFacts/verifiedLabelFacts.smoke.ts`: köken, alerjen bilgisi, olumsuz/kısmi cümle, OFF birleşimi.
- mobil `labelStatementAllergen.smoke.ts` §17: alerjen gıda × profil eşleşmesi; pirinç, su vb. × on
  profil alerjeni → "eksik" uyarısı kalır.

## Geri alma

Tek commit, `git revert`. Bu yolla giren kayıtlar `ingredientsOrigin` ile bulunur. Aktarımdan önce
yedek alınır.

## Consequences

- Temel gıdalar uygulamada bulunur; yumurta alerjisi olan yumurtada uyarı alır.
- Onaylayana bu ürünlerde bir işaret eklenir.
- Gönüllü sayfasında "bu etikette liste yok" seçeneği ayrı iştir (sunucuya yükleme onayı ister).
