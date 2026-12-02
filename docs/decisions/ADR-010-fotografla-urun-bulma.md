# ADR-010: Fotoğrafla ürün bulma ("Bu ürün mü?")

Date: 2026-12-02
Status: Proposed — proje sahibinin onayı, alerjen güvenliği ve hukuk/gizlilik incelemesi bekleniyor

## Context

Tüketici her zaman barkod okutamaz: barkod yırtık, kıvrımda, rafın arkasında ya da kamera
okuyamıyor olabilir. Uygulamada bir "fotoğrafla ara" ekranı var
(`apps/mobile/app/(tabs)/photo-search.tsx`), ancak çekilen fotoğraf bugün ürünü tanımak için
kullanılmıyor: yalnızca `photoSource` olarak sonuç ekranına taşınıyor
(`apps/mobile/app/(tabs)/product-result.tsx:94-98`).

ADR-007 fotoğraftan ürün tanımayı "barkod daha güvenilir bir kimlik kaynağı" diyerek kapsam
dışı bırakmıştı. Bu karar o gerekçeyi değiştirmez: barkod yine birincil kimliktir. Fotoğraf
yalnızca barkodun okunamadığı durumda **ürünü bulmaya yardım eden bir arama yolu** olur.

Asıl risk: aynı markanın çeşitleri (sade / fındıklı / sütlü) ön yüzde neredeyse aynı görünür.
Tüketici yanlış adaya "evet" derse başka bir ürünün alerjen bilgisini görür.

## Decision

### 1. Fotoğraf yalnız ürünü bulur; karar onaylı kayıttan gelir

Akış: ön yüz fotoğrafı → telefonda yazı okuma (marka, ürün adı, gramaj) → mevcut ad araması
→ en fazla 3 aday, ön yüz görseliyle → **"Seçtiğiniz ürün bu mu?"** → tüketici seçerse o
barkodun kayıtlı bilgisi açılır. Okunan yazı hiçbir zaman içindekiler, alerjen veya skor
kaynağı olmaz; tüketicinin fotoğrafından ürün bilgisi çıkarılmaz.

### 2. Otomatik seçim yok

Tek aday çıksa bile tüketici "Bu mu?" sorusunu onaylamadan sonuç ekranı açılmaz. Aday
listesinde "Hiçbiri değil" seçeneği her zaman bulunur.

### 3. Kimlik bilgisi sonuç ekranında görünür

Fotoğrafla bulunan üründe sonuç ekranının başında şu not durur:
"Fotoğrafla eşleştirildi — barkodla doğrulanmadı. Paketteki adı ve gramajı kontrol edin."
Yanında "Barkodu okut" düğmesi bulunur. Barkod okutulup aynı ürün çıkarsa not kalkar.

### 4. Çeşit ayrışma kuralı (alerjen kapısının ÖNÜNDE, kapıyı değiştirmeden)

Tüketicinin alerji profili varsa, aday listesindeki ürünler mevcut risk motoruyla
(`riskEngine.ts`, **değiştirilmeden**, salt okunur çağrı) ayrı ayrı değerlendirilir.
Adaylar profil açısından farklı sonuç veriyorsa (biri profildeki alerjeni beyan ediyor,
diğeri etmiyor ya da verisi yok) fotoğraf yolu sonuç vermez:
"Bu ürünün çeşitleri alerjen bakımından farklı. Emin olmak için barkodu okutun."
Kullanıcı yine de bir aday seçerse 3. maddedeki not kırmızı/sarı vurguyla gösterilir.

### 5. Tanıyamazsa tahmin yok

Okunan yazı çok kısaysa, aday çıkmazsa ya da eşleşme puanı eşiğin altındaysa:
"Ürünü tanıyamadık." → seçenekler: barkodu okut / adıyla ara / ürünü ekle
(mevcut katkı ekranı `product-contribution.tsx`).

### 6. Fotoğraf telefondan çıkmaz

Yazı okuma telefonun içinde yapılır. Sunucuya yalnız okunan kelimelerden oluşan kısa bir
arama metni gider; bu, kullanıcının elle yazdığı aramayla aynıdır. Fotoğraf saklanmaz,
yüklenmez, günlüğe yazılmaz. Sağlık profili hiçbir koşulda sunucuya gitmez (4. maddedeki
karşılaştırma telefonda yapılır).

### 7. Sözleşme değişmez

Mevcut `GET /api/search/suggest` kullanılır; dönen sonuç zaten `brand`, `packageSize` ve
`imageUrl` taşıyor (`apps/mobile/src/api/productSuggestionClient.ts:21-33`). Aday sıralama
mobilde saf bir fonksiyon olarak yazılır ve smoke testle sınanır. Backend'de yeni uç nokta
açılmaz.

## Uygulama adımları (her biri ayrı onay ve ayrı commit)

| # | Adım | Ön koşul / not |
|---|---|---|
| 0 | Bu ADR'nin incelenmesi: `allergen-safety-reviewer` (4. madde), `legal-privacy-reviewer` (6. madde) | Proje sahibinin onayı |
| 1 | Telefonda yazı okuma paketinin seçimi (ad, sürüm, lisans, boyut, alternatif) | Yeni paket onayı. ADR-007'deki SKT okuma ile aynı paket kullanılır. |
| 2 | Geliştirme derlemesi (EAS dev client). Expo Go'da yerel yazı okuma çalışmaz. | iPhone için Apple Developer üyeliği (yıllık ücret) gerekir; Android için gerekmez. |
| 3 | Aday sıralama fonksiyonu + smoke testi (marka eşleşmesi, ad kelimeleri, gramaj) | Kod; ağ çağrısı yok |
| 4 | "Bu ürün mü?" ekranı + kimlik notu (3. madde) + çeşit ayrışma kuralı (4. madde) | Alerjen akışına dokunduğu için kabul senaryoları eklenir |
| 5 | Ölçüm: en az 100 ürünün ön yüz fotoğrafıyla deneme (gönüllü fotoğrafları kullanılabilir) | Sonuç kabul ölçütleriyle karşılaştırılır |
| 6 | Bayrakla kapalı beta; bayrak kapalıyken fotoğrafla ara ekranı eski hâlinde kalır | Geri alma: bayrağı kapatmak |

## Kabul ölçütleri (önerilen; proje sahibi kesinleştirir)

- Doğru ürün ilk 3 aday içinde: ölçüm setinin en az %85'inde.
- "Tanıyamadık" demesi gerekirken yanlış tek aday gösterme: ölçüm setinde en fazla %2.
- Çeşit ayrışma kuralının devreye girmesi gereken her durumda devreye girmesi: %100
  (alerjen kabul senaryolarında sınanır).
- Fotoğrafın telefondan çıkmadığı ağ kaydıyla doğrulanır.

## Open questions

- Ön yüzde marka adı logo biçiminde (süslü yazı) olduğunda yazı okuma başarısı düşük olabilir;
  ölçüm 5. adımda yapılacak.
- Gramaj okunamazsa aynı ürünün farklı boyları ayrılamaz. Bu bir alerjen riski değildir, ama
  skor ve fiyat karşılaştırmasında yanlış boy gösterilebilir; 3. maddedeki not bunu da kapsar.
- Arama metni sunucu günlüklerine yazılıyor mu? 0. adımda kontrol edilecek. Yazılıyorsa
  fotoğraftan gelen aramalar için kapatılır.

## Scope dışı

- Tüketici fotoğrafından içindekiler veya alerjen okumak (bu ADR-009 hattının işidir; tüketici
  fotoğrafı ancak katkı ekranından o hatta girer ve iki okuma + insan onayından geçer).
- Görsel benzerlik (renk/şekil) ile eşleştirme; ilk sürüm yalnız yazıya dayanır.
- Fotoğrafı yapay zekâ servisine gönderen bir yol. 1. adımda telefonda okuma yetersiz
  kalırsa ayrı bir ADR ve hukuk incelemesi gerekir (veri yurt dışına çıkar).
