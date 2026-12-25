# RafSkoru — Gönüllü partisi talimatı

Gönüllü aracıyla (`apps/intake`) toplanan fotoğraflar, OFF partileriyle aynı iki okumalı yoldan
geçer. Fark yalnız başlangıçtadır: fotoğraflar OFF'tan indirilmez, gönüllü aracından alınır.
CLAUDE.md'deki bütün kurallar geçerlidir; bu oturum onay vermez, commit/push yapmaz.

Komutlar `apps/backend` klasöründen çalışır.

## 0. Sunucudan çek (gönüllüler sunucuyu kullanıyorsa)
- `npx tsx scripts/label-pipeline/sunucudan-cek.mts` → sunucudaki kayıtların kopyasını ve yeni
  fotoğrafları `data/intake-sunucu/` altına indirir (sunucuda hiçbir şeyi silmez). `--kuru` yalnız
  ne ineceğini gösterir. Aşağıdaki `gonullu-parti.mts` komutlarına `--kaynak=sunucu` eklenir.

## 1. Partiyi hazırla (ana oturum)
- `npx tsx scripts/label-pipeline/gonullu-parti.mts --kaynak=sunucu --kuru` → kaç kaydın aktarılacağını gösterir.
- `npx tsx scripts/label-pipeline/gonullu-parti.mts --kaynak=sunucu` → `data/label-store/gonullu/<tarih>-g<n>/`
  klasörünü (`<B>`) yazar. Yalnız tamamlanmış, terk edilmemiş, daha önce aktarılmamış kayıtlar
  alınır; aynı barkodun en yeni kaydı kullanılır. İçindekiler fotoğrafı istenmemiş eski kayıtlar
  partiye konmaz (depoya alınamıyorlar); komut bunların barkodlarını listeler, teyit listesine yazılır.
- `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/label-pipeline/shrink-photos.ps1 -BatchDir "<B>"`
- `node scripts/label-pipeline/make-jobs.mjs codex "<B>"`

## 2. Codex okuması
Gönüllü partisinde kuyruk adımı yoktur. Codex'e yeni konuşmada şunu ver:

> `apps/backend/scripts/label-pipeline/OKUMA-TALIMATI.md` dosyasındaki talimatı uygula, ama
> Adım 1'i ATLA (`next-batch.mjs`'i çalıştırma). Doğrudan Adım 2'den başla:
> `apps/backend/data/label-store/codex-is.json` dosyasındaki ürünleri oku. Ardından Adım 3 ve 4'ü uygula.

## 3. Claude parti oturumu
`PARTI-OTURUMU.md`'nin 1–4. adımları `<B>` ile aynen uygulanır (Okuma 1, toplama, yedek,
`label:import`, teyit listesi). Fark:
- Köken kontrolünde `imports/*.json` içinde `photoSource` = `intake` olmalı.
- **Barkod fotoğrafta görünmüyorsa** ürün yalnız bu yüzden bekletilmez (proje sahibi kararı 2026-12-23).
  Ön yüz, içindekiler ve besin tablosu gözle denetlenir; üçü aynı ürüne aitse ve hiçbirinde başka barkod
  yoksa `emin-olunamayan.mts`ten önce:
  `npx tsx scripts/label-pipeline/barkod-kabul.mts "<B>" --barkod=<barkod,barkod>` (önce `--kuru`).
  Onay ekranında "barkod fotoğrafta görülmedi" uyarısı çıkar. Yüzlerden biri eksikse ya da ürün
  kimliği seçilemiyorsa ürün eskisi gibi bekletilir. Yeni kayıtlarda `barcode.jpg` varsa numara oradan denetlenir.
- Teyit listesine "gönüllü partisi <tarih>-g<n>" başlığıyla yazılır.
- 5. adım (sonraki OFF partisi) uygulanmaz.

## 3a. İstenmemiş yüzleri Open Food Facts'ten tamamla (ADR-009 §18)
- OFF dökümünden ürün satırlarını süz (yaklaşık 12 dakika, arka planda):
  `gzip -dc ~/RafSkoru-veri/off-dokum/openfoodfacts-products.jsonl.gz | grep -F -f <barkodlar.txt> > <satırlar.jsonl>`
- **Ön yüzü eksik, içeriği okunmuş ürün:** `npx tsx scripts/label-pipeline/off-tamamla.mts "<B>" --on-yuz=<barkodlar> --dokum=<satırlar.jsonl>`
  (önce `--kuru`). Sonra OFF ön yüzünü gönüllünün fotoğraflarıyla gözle karşılaştır: marka, ad, çeşit
  ve miktar tutmuyorsa `--foto-supheli` ile beklet. Tutuyorsa `barkod-kabul.mts`.
- **İçindekiler fotoğrafı hiç istenmemiş kayıtlar:** `npx tsx scripts/label-pipeline/off-tamamla.mts --parti --dokum=<satırlar.jsonl>`
  → `<tarih>-o<n>/` partisi. 1. adımdaki küçültme ve `make-jobs.mjs` ile olağan yoldan geçer.
  Yarım kalırsa `--devam=<parti-klasörü>` ile sürer.
  **Codex'ten önce gözle bak:** gönüllünün karesinde içindekiler okunuyorsa OFF'un içindekiler fotoğrafını `manifest.json`'dan
  çıkar ve `observedAt`'i gönüllünün tarihi yap (OFF listesi çoğu kez eski). Gönüllünün o karesini
  `photos`'a `slot: "ingredients"` ile ikinci kez yaz (aynı `ref` ve `localPath`); yoksa aktarım reddeder. Paketi ya da listesi değişmiş, OFF fotoğrafı
  içindekiler olmayan ürünü `manifest.json`'dan `ayrilan.json`'a taşı. İçindekileri yalnız 2026'dan eski OFF
  fotoğrafında olan ürün de oraya gider ve teyit listesine yazılır (proje sahibi kararı, ADR-009 §18).
- OFF fotoğrafı inerken yedek alma; dosya sayımı tutmaz.

## 4. Gönüllü aracının ihtiyaç listesini tazele
- `npx tsx scripts/label-pipeline/bekleyenleri-ice-al.mts` (önce `--kuru`; listeler ve teyit satırları
  yazıldıktan SONRA): yüklenmeyen ürünler yönetici panelindeki "Bekleyenler" listesine girer (ADR-012).
- `npx tsx scripts/label-pipeline/toplama-ihtiyac.mts`
  Gönüllü çekimi depoya aktarılan teyit ürünleri artık "onay bekliyor" olur; gönüllülerden bir daha
  istenmez.
- `npx tsx scripts/label-pipeline/sunucudan-cek.mts --ihtiyac-gonder` → yeni listeyi sunucuya
  gönderir (özet karşılaştırılır); gönüllü aracı yeni listeyi hemen kullanır.

## Çok parçalı fotoğraflar
Uzun etiketlerde gönüllü içindekiler veya besin tablosu için "Devamını ekle" ile en fazla 3
fotoğraf gönderebilir. Parti klasöründe bunlar `ingredients.jpg`, `ingredients-2.jpg`,
`ingredients-3.jpg` (besin tablosu için `nutrition…`) olarak sırayla durur; depoya yine
`ingredients`/`nutrition` slotuyla, sırası korunarak girer. Okuyucular (OKUMA-TALIMATI.md ve
label-reader kural 3a) parçaları tek metin olarak birleştirir; birleşme yerinden emin
değillerse alanı okunamadı sayar ve ürün teyit listesine düşer. Onayda parçaları sırayla,
birleşme yerlerine özellikle bakarak karşılaştır.

## Ön test uyarıları
Gönüllü sayfası her fotoğrafı telefonda ölçer (bulanık, karanlık, parlama, küçük; içerik
okunmaz). Gönüllü uyarıya rağmen "kontrol ettim" diyerek gönderdiyse sunucuda kaydedilir;
`gonullu-parti.mts` bunları manifest'te `qualityWarnings` olarak taşır ve sonda "NOT: ön test
uyarısıyla gönderilmiş … fotoğraf" diye listeler. Onayda bu ürünlere ayrıca dikkat et.

## Gizlilik
Parti klasörüne gönüllü kodu, market ya da şehir yazılmaz; yalnız kayıt kimliği yazılır. Kimin
çektiği bilgisi yalnız gönüllü aracının kendi veritabanında kalır. Fotoğraflarda insan varsa
okumaya alınmaz; onay ekranında reddedilir.
