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
  alınır; aynı barkodun en yeni kaydı kullanılır.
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
- Teyit listesine "gönüllü partisi <tarih>-g<n>" başlığıyla yazılır.
- 5. adım (sonraki OFF partisi) uygulanmaz.

## 4. Gönüllü aracının ihtiyaç listesini tazele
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
