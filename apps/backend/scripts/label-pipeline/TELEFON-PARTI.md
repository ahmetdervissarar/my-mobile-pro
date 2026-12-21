# RafSkoru — Telefon partisi talimatı (koordinatörün kendi fotoğrafları)

Koordinatörün telefonla çektiği ürün fotoğrafları, gönüllü partileriyle aynı iki okumalı yoldan
geçer. Fark başlangıçtadır: fotoğraflar tek bir klasörde, ürünlere ayrılmamış olarak gelir.
CLAUDE.md'deki bütün kurallar geçerlidir; bu oturum onay vermez, commit/push yapmaz.

Komutlar `apps/backend` klasöründen çalışır.

## Çekim kuralı (koordinatör için)
Her ürün için **önce barkod**, sonra etiket yüzleri (içindekiler, besin tablosu; parlayan veya
sığmayan yer için 2–3 çekim olabilir), en son ön yüz. Barkod fotoğrafı yeni ürünü başlatır.
Fotoğraflar kablo ya da iCloud ile, **çekim zamanı korunarak** (`IMG_….JPEG`) bilgisayara alınır;
WhatsApp'tan geri kaydedilen kopyalarda çekim zamanı ve sıra kaybolur, bu yol için uygun değildir.

## 1. Ayırma ve gözle kontrol (ana oturum)
- Fotoğraflar çekim zamanına göre sıralanır; her fotoğrafta barkod aranır (yerel tarayıcı sayfası,
  `apps/intake/vendor` içindeki barkod okuyucu; ağa çıkmaz). Barkodu okunan fotoğraf yeni ürünü
  başlatır.
- Ana oturum her grubu küçük resimlerle **tek tek** kontrol eder:
  - Sonraki ürünün barkodu okunamadığı için iki ürün birleşmişse ayırır; hangi ürüne ait olduğu
    belirsiz fotoğrafı **okumaya almaz**.
  - Barkodu makineyle okunamayan ürün okumaya girmez; koordinatöre "barkod okunamadı" listesiyle
    bildirilir (yeniden çekim veya elle teyit).
  - Aynı barkod iki ayrı grupta çıktıysa (ürün sonradan yeniden çekilmiş) gruplar birleşir.
  - İnsan, kişisel ya da ürün dışı fotoğraflar okumaya girmez.
  - Her fotoğraf "ön yüz" (`front`) ya da "etiket yüzü" (`label`) diye işaretlenir.
- Sonuç bir grup dosyasıdır: `data/label-store/telefon/gruplar-<tarih>.json`
  (`kaynak: "koordinator_telefonu"`, `klasor`, `urunler[{barcode, photos[{file, slot, takenAt}]}]`,
  `disarida`, `kullaniciListesi`).

## 2. Partiyi hazırla
- `npx tsx scripts/label-pipeline/telefon-parti.mts --gruplar=data/label-store/telefon/gruplar-<tarih>.json --kuru`
- `npx tsx scripts/label-pipeline/telefon-parti.mts --gruplar=data/label-store/telefon/gruplar-<tarih>.json`
  → `data/label-store/telefon/<tarih>-t<n>/` (`<B>`), en fazla 50 ürün. Barkod geçersizse, dosya
  yoksa ya da bir üründe etiket yüzü yoksa hiçbir şey yazılmaz. Depoda zaten adayı veya onaylı
  kaydı olan ürünler aktarılmaz, listelenir. Aktarılan barkodlar `telefon/aktarilan.json`'da tutulur.
- `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/label-pipeline/shrink-photos.ps1 -BatchDir "<B>"`
- `node scripts/label-pipeline/make-jobs.mjs codex "<B>"`

Parti klasöründe ön yüzler `front.jpg`, `front-2.jpg` …; etiket yüzleri çekim sırasıyla
`etiket-1.jpg`, `etiket-2.jpg` … adını alır. Okuyucular bunları kural **3b** ile okur (hangi
fotoğrafta hangi bölüm olduğu belirtilmez; aynı yerin tekrar çekimi yalnız eminse birleştirilir).

## 3. Codex okuması
Gönüllü partisindeki gibi, kuyruk adımı yoktur. Codex'e yeni konuşmada şunu ver:

> `apps/backend/scripts/label-pipeline/OKUMA-TALIMATI.md` dosyasındaki talimatı uygula, ama
> Adım 1'i ATLA (`next-batch.mjs`'i çalıştırma). Doğrudan Adım 2'den başla:
> `apps/backend/data/label-store/codex-is.json` dosyasındaki ürünleri oku. Ardından Adım 3 ve 4'ü uygula.

## 4. Claude parti oturumu
`PARTI-OTURUMU.md`'nin 1–4. adımları `<B>` ile aynen uygulanır. Fark:
- Köken kontrolünde `imports/*.json` içinde `photoSource` = `intake` olmalı (sahada çekilmiş
  fotoğraf); "koordinatör telefonu" bilgisi `<B>/manifest.json` (`collectedBy`) ve `durum.json`'da kalır.
- **Foto–barkod eşleşme denetimi** (okumalar toplandıktan sonra, 3. adımdan önce): ürünler art arda
  çekildiği için bir ürünün içindekiler/tablo fotoğrafı komşu ürünün klasörüne düşmüş olabilir.
  `FOTO-ESLESME.md`'ye göre `foto-eslesme.mjs hazirla` → her grup için bir denetçi →
  `foto-eslesme.mjs topla`. Bastığı `--foto-supheli=` satırı 3. adımdaki emin-olunamayan.mts
  komutuna eklenir. Bir ürünün sonucu eksikse 3. adıma geçilmez.
- Teyit listesine "telefon partisi <tarih>-t<n>" başlığıyla yazılır.
- Emin olunamayan ürünler (3. adım) koordinatörün fotoğraf klasörüne kopyalanır:
  `--hedef="<fotoğraf klasörü>/emin-olunamayanlar/<tarih>-t<n>"`. Koordinatör onlara ayrıca bakar.
- 5. adım (sonraki OFF partisi) uygulanmaz; sıradaki telefon partisi 2. adımla hazırlanır.

## Gizlilik
Grup dosyası ve parti klasörü yalnız bu bilgisayarda kalır (`data/` git'e girmez). Fotoğraflarda
insan varsa okumaya alınmaz; onay ekranında da reddedilir.
