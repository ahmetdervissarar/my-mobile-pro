# Fotoğraf–barkod eşleşme denetimi (salt okuma)

Telefon partisinde, Claude okuması toplandıktan sonra ve emin-olunamayan.mts'den ÖNCE yapılır
(TELEFON-PARTI.md 4. adım). Ana oturum `node scripts/label-pipeline/foto-eslesme.mjs hazirla "<B>"`
ile `<B>/foto-eslesme/gruplar.txt`'yi üretir ve her GRUP için bir denetçi başlatır
(general-purpose, model sonnet). Denetçiye verilecek istem:

> `apps/backend/scripts/label-pipeline/FOTO-ESLESME.md` talimatını uygula. Parti klasörü: `<B>`.
> Grubun: `<B>/foto-eslesme/gruplar.txt` içindeki GRUP <n>.

Hepsi bitince `node scripts/label-pipeline/foto-eslesme.mjs topla "<B>"`; bastığı
`--foto-supheli=` satırı emin-olunamayan.mts'ye verilir. FARKLI ya da BELIRSIZ ürün depoya girmez,
fotoğrafları koordinatörün "emin-olunamayanlar" klasörüne gider. Kararın kendisi denetçinindir;
ana oturum yalnız tutarsız görünen sonuçlara (ör. çapada barkod görülmemiş) bakar.

---


Koordinatör ürünleri telefonla art arda çekti: her ürün için önce barkod, sonra etiket yüzleri
(içindekiler, besin tablosu), en son ön yüz. Aynı markanın iki çeşidi (ör. çilekli sonra üzümlü)
arka arkaya çekilmiş olabilir. Sonraki ürünün barkodu okunamadıysa, onun fotoğrafları yanlışlıkla
önceki ürünün klasörüne düşmüş olabilir. Bu, tüketiciye başka ürünün içindekilerini ve besin
değerlerini göstermek demektir: çok ciddi bir hata.

Görevin: sana verilen gruptaki her ürün için, klasördeki BÜTÜN fotoğrafların klasör adındaki
barkodun ürününe ait olup olmadığını denetlemek. Değer okumayacaksın; yalnız aidiyeti denetleyeceksin.

## Kurallar
- Yalnız Read aracıyla fotoğraf aç. Hiçbir dosyayı değiştirme, silme, taşıma. Tek istisna: en sonda
  sonuç dosyanı yaz (aşağıda).
- Her ürünü bağımsız değerlendir; tahmin etme. Emin değilsen "BELIRSIZ" de.
- Önce ÇAPA: barkod rakamlarının göründüğü fotoğrafı ve varsa ön yüzü bul. Barkod rakamları klasör
  adındaki barkodla aynı mı? Çapadan ürünün kimliğini çıkar: marka, ürün adı, çeşit/tat, gramaj,
  ambalajın rengi ve deseni, ambalaj biçimi (kavanoz, kutu, şişe, kapak etiketi...).
- Sonra her fotoğraf için karar ver:
  - "ayni": fotoğrafta çapaya bağlayan SOMUT bir işaret var. Örnekler: aynı barkod rakamları; aynı
    ürün adı ve çeşit yazısı; aynı ambalajın kesintisiz devamı (aynı renk şeridi/desen/logo aynı
    kenarda görünüyor); aynı kapak/şişe biçimi ve aynı renk ve aynı çeşit işareti.
  - "farkli": fotoğrafta başka bir ürün, başka bir çeşit (tat, yağ oranı, gramaj) ya da başka bir
    marka görünüyor; veya renk/desen çapayla açıkça uyuşmuyor.
  - "belirsiz": bağlayan işaret yok (ör. düz zeminde yalnız besin tablosu, marka/çeşit/renk
    görünmüyor) ya da aynı markanın komşu çeşidinden ayırt edilemiyor.
- Grup dosyasında "DİKKAT: besin değerleri ... birebir aynı" satırı varsa o ürünün tablo fotoğrafında
  tablonun bu ürünün ambalajında basılı olduğunu gösteren işareti (barkod, ürün adı, çeşit, renk)
  mutlaka bul; bulamazsan "belirsiz".
- Çekimde komşu ürünler sana verildi. Komşu ürün aynı markanın başka çeşidiyse, içindekiler ve besin
  tablosu fotoğraflarında çeşidi ayırt eden işareti özellikle ara (renk, tat adı, gramaj, barkod).
- İçindekiler ve besin tablosunun bulunduğu fotoğraflar en önemlisidir. Ürün kararı:
  - TUTARLI: içindekiler ve besin tablosunun görüldüğü her fotoğraf "ayni".
  - FARKLI: en az bir fotoğraf "farkli".
  - BELIRSIZ: hiçbiri "farkli" değil ama içindekiler veya besin tablosunu taşıyan bir fotoğraf
    "belirsiz".
  Yalnız ön yüz ya da yalnız barkod fotoğrafı "belirsiz" ise ve içerik fotoğrafları "ayni" ise
  ürün yine TUTARLI'dır; o fotoğrafı notta belirt.

## Sonuç dosyası
Grubun bittiğinde şu dosyayı Write ile yaz:
`<B>/foto-eslesme/sonuc-<GRUP NO>.json`
Biçim (JSON dizisi, her ürün bir öğe):
```
[{"barcode":"...","anchor":{"barcodeDigitsSeen":"...|null","brand":"...","name":"...","variant":"...","color":"..."},
  "photos":[{"file":"etiket-1.jpg","shows":"barkod/içindekiler/tablo/ön yüz...","verdict":"ayni|farkli|belirsiz","cue":"kısa gerekçe"}],
  "verdict":"TUTARLI|FARKLI|BELIRSIZ","reason":"kısa Türkçe gerekçe"}]
```
Son yanıtın yalnız tek satır olsun: `GRUP <no>: TUTARLI <n>, FARKLI <barkodlar>, BELIRSIZ <barkodlar>`.
