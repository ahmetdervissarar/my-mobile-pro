# RafSkoru — Claude parti oturumu talimatı (ADR-009 §16)

Bu talimat, Codex bir partiyi okuduktan sonra **kısa ömürlü ayrı bir Claude oturumunda** uygulanır.
Amaç token tasarrufu: uzun ana oturum her okuma bildiriminde yeniden uyanmasın.
CLAUDE.md'deki bütün kurallar geçerlidir. Bu oturum **onay vermez, commit/push yapmaz**,
kod değiştirmez; yalnız aşağıdaki adımları uygular ve kısa rapor verir.

Komutlar `apps/backend` klasöründen çalışır. `<B>` = açık parti klasörünün tam yolu
(`data/label-store/off/ilerleme.json` → `acikParti`).

## 1. Kontrol
- `<B>/reads-codex/` dosya sayısını ve `<B>/codex-ozet.md`yi oku (Codex'in sınıflandırması).
- `node scripts/label-pipeline/make-jobs.mjs claude "<B>"` → `data/label-store/claude-is.json`.

## 2. Okuma 1 (Claude Sonnet, 5'li gruplar)
- `node scripts/label-pipeline/claude-prompts.mjs` → `claude-is.json`daki ürünleri 5'li gruplara bölüp
  her grup için hazır bir istem yazdırır ("=== İSTEM n/N ===" ayırıcısı istemin parçası değildir).
- Her istem için bir `label-reader` alt-ajanı, `model: "sonnet"`, istemi **olduğu gibi** ver.
  **Arka planda başlatma** (`run_in_background` kullanma): bütün grupları tek mesajda birlikte çağır
  (en fazla 20); hepsi paralel çalışır ve sonuçlar birlikte döner. (Arka plan alt-ajanları her bitişte
  turu bitirip başka oturumları boşuna uyandırır; grup okuma sabit yükü 5'te birine indirir.)
- Bir grupta "ATLANDI" ya da eksik kalan ürün olursa yalnız onları yeni bir grupla tekrar okut.

## 3. Topla, yedekle, aktar
- `node scripts/label-pipeline/collect-reads.mjs "C:/Users/Derviş/.claude/projects/C--Users-Dervi--Desktop-my-mobile-pro" "<B>"`
  → "iki okuması tamam" sayısı claude-is.json ürün sayısına eşit olmalı; değilse eksikleri yeniden okut.
- Köken kontrolü: `imports/*.json` içinde `extractRead.model` = `label-reader (claude-sonnet-…)`,
  `verifyRead.model` = `codex (…)`.
- `node scripts/label-pipeline/backup.mjs` (önce).
- **Emin olunamayanları ayır (proje sahibi kuralı, 2026-12-20: emin olunamayan ürün depoya
  alınmaz).** Önce 4. adımdaki "Okunan değerden emin değilim" ölçütüne giren barkodları belirle
  (iki okuma aynı olsa bile okuyucu notu tablo kayması, parlama, eksik hücre, başka ürün
  fotoğrafı bildiriyorsa). Sonra:
  `npx tsx scripts/label-pipeline/emin-olunamayan.mts "<B>" --ekle=<barkod,barkod> --kuru` → listeyi
  oku; aynı komutu `--kuru` olmadan çalıştır. İçerik alanlarında (içindekiler, alerjen, eser, besin
  değerleri) ayrışan, içindekileri iki okumada da olmayan veya notu başka ürün bildiren ürünleri
  araç kendisi de ekler. Bu ürünlerin aktarım dosyası `imports-bekletilen/`e taşınır, fotoğrafları
  `<B>/emin-olunamayan/` klasörüne (`LISTE.md` ile) kopyalanır.
  **Anlamı aynı fark şüphe değildir (proje sahibi kararı, 2026-12-21):** büyük/küçük harf,
  noktalama, küçük yazım farkı ("artırıcı / arttırıcı", "Stabilizör / Stabilizatör") ve içindekilerden
  sonra bir okumanın fazladan aldığı açıklama cümlesi ürünü bekletmez; araç bunları "Anlamı aynı
  fark" diye ayrı listeler (kural: `anlam-farki.mts`). Bu ürünler depoya iki okumayla girer, doğru
  yazımı onayda insan seçer. Alerjen/eser cümlesinin yalnız başındaki "Alerjen Uyarısı:" /
  "Alerjen Bilgisi:" başlığı (ambalajda "Allerjen" yazılmışsa o da) farklıysa ya da bir okumada yoksa da
  ürün beklemez; kesme işareti farkı ("Yağ'dan / Yağdan") da bekletmez (2026-12-22).
  Yalnız yazı biçimini anlatan "Alerjenler koyu yazılmıştır." türü cümlenin bir okumada olmaması da
  bekletmez (2026-12-23); içinde alerjen adı ya da başka bir kelime geçiyorsa bekletir. Bunun dışında
  alerjen/eser cümlesinin kendisinin bir okumada olmaması, yeni alerjen getiren fark
  ve besin değeri farkı yine bekletir. Bu ürünleri `--ekle` ile elle bekletme.
- Sonra `npm run -s label:import -- <B>/imports/*.json` (yalnız kalan, emin olunan ürünler).

## 4. Teyit listesi
`data/label-store/teyit-listesi.md` sonuna, mevcut biçimde bir "kuyruk partisi N" bölümü ekle
(`_Son güncelleme_` satırını güncelle):
- **Okunan değerden emin değilim:** içindekiler/alerjen/eser alanı iki okumada farklı **ve** okuyucu
  notu belirsizlik bildiriyor; besin tablosu kaymış; iki fotoğraf farklı ürün.
- **İçindekiler okunamadı:** gıda ürünü, iki okumadan en az birinde içindekiler yok. (İstisna:
  etiketinde liste olmayan tek maddeli gıda — yumurta, pirinç, su… — aday olur; koşullar ADR-011.)
- **Aday oluşmadı:** `codex-ozet.md`de `icerik-yok`, `barkod-farkli`, `dosya-yok` olanlar
  (sade su hariç; "listeye almadıklarım" satırına yaz).
- Gıda dışı ürünleri (kozmetik, temizlik, hayvan maması) "gıda dışı seçilmeli" notuyla yaz ve
  `scripts/label-pipeline/onay-listesi.mts` içindeki `NON_FOOD` kümesine barkodlarını ekle.
- Takviye edici gıda, bebek maması ve keten tohumu yağı **gıdadır** (proje sahibi kararı, 2026-11-24).

## 5. Sonraki parti
- `node scripts/label-pipeline/next-batch.mjs --yalniz-indir`. Codex'in dosya yazmadığı ürün
  yüzünden "önce Codex bitirmeli" derse: `<B>/durum.json`da `codexDeneme: 2`,
  `codexOkunanSon: <okunan sayı>` yap ve bayraksız `node scripts/label-pipeline/next-batch.mjs`
  çalıştır; sonra yeni partinin `durum.json`unda `codexDeneme: 0` yap.
- Küçük kopyalar (proje sahibinin izin verdiği tek komut):
  `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/label-pipeline/shrink-photos.ps1 -BatchDir "<yeni parti tam yolu>"`
- `node scripts/label-pipeline/make-jobs.mjs codex "<yeni parti tam yolu>"` → 50 ürünün hepsi
  `codex` kopyalarına bakmalı.

## 6. Rapor (en fazla 10 satır, Türkçe, sade)
Partide aday sayısı (aynı / farklı), depodaki toplam bekleyen, teyit listesine eklenen sayı,
gıda dışı sayısı, varsa karar gerektiren konu, sonraki partinin hazır olduğu. Son satır:
"Codex'e yeni konuşmada talimatı verebilirsin."
