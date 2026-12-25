// RafSkoru — Emin olunamayan ürünleri depoya almadan ayırır (proje sahibi kuralı, 2026-12-20).
//
// "Emin olmadıklarını sisteme yükleme": tüketici bir ürünü okuttuğunda başka bir ürünün
// içindekileri veya besin değerleriyle değerlendirilmemeli. Bu yüzden içerik alanlarında şüphe
// olan ürün aday bile olmaz; fotoğrafları koordinatörün bakacağı ayrı bir klasöre kopyalanır.
//
// Emin olunamayan sayılır (kurallar, deterministik):
//   1. İki okuma içindekiler, alerjen cümlesi, eser cümlesi veya herhangi bir besin değerinde ayrışıyor.
//   2. İki okumada da içindekiler yok. İstisna (ADR-011): etikette liste görünmüyor ve basılı ad tek
//      maddeli bir gıda (yumurta, pirinç, su…); koşullar src/labelStore/foodNameIngredients.ts.
//   3. Bir okuyucunun notu başka bir ürünü ya da birleştirilemeyen parçaları bildiriyor.
//   4. Parti oturumunun teyit kararı: --ekle=<barkod,barkod> (ör. besin tablosu kaymış, iki okuma
//      aynı olsa bile okuyucu emin değil).
//   5. Foto–barkod eşleşme denetimi FARKLI/BELIRSIZ dedi: --foto-supheli=<barkod,barkod>
//      (foto-eslesme.mjs topla bu satırı basar; içindekiler/tablo fotoğrafı başka ürüne ait olabilir).
// Ad, marka veya net miktardaki yazım farkları tek başına şüphe sayılmaz (onayda görülür).
// Metin alanlarında ANLAMI AYNI farklar da şüphe sayılmaz (proje sahibi kararı, 2026-12-21):
// harf/noktalama farkı, alerjen/eser cümlesinin "Alerjen Uyarısı:/Bilgisi:" başlığı (2026-12-22),
// yalnız yazı biçimini anlatan alerjen cümlesinin bir okumada olmaması (2026-12-23),
// içindekilerde küçük yazım farkı, listeden sonra eklenmiş açıklama cümlesi.
// Kural ve sınırları: anlam-farki.mts. Bunlar depoya girer; doğru yazımı onayda insan seçer.
//
// Kullanım (apps/backend içinden), label:import'tan ÖNCE:
//   npx tsx scripts/label-pipeline/emin-olunamayan.mts <parti-klasörü> [--ekle=..] [--hedef=<klasör>] [--kuru]
//   --kuru: yalnız listeyi gösterir, hiçbir şey taşımaz.
//   --hedef: fotoğrafların kopyalanacağı klasör (varsayılan <parti>/emin-olunamayan).
//   --depodan-cikar: bu ürünler bu partiden zaten aday olduysa (aktarım önceden yapıldıysa) o aday
//     kayıtlarını siler. Yalnız onaylanmamış/reddedilmemiş ve fotoğrafı bu partiden gelen adaylar
//     silinir; önce backup.mjs çalıştırılmış olmalıdır. Aktarım dosyası imports-bekletilen/ altında
//     kaldığı için silinen aday aynen geri yüklenebilir.
//
// imports/<barkod>.json → imports-bekletilen/<barkod>.json taşınır; böylece sonraki
// `label:import -- <parti>/imports/*.json` bu ürünleri almaz. Kaynak fotoğraflara dokunulmaz.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { basename, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const b = process.cwd();
const { compareLabelReads } = await import(pathToFileURL(join(b, 'src/labelStore/compareReads.ts')).href);
const { sameMeaning } = await import(pathToFileURL(join(b, 'scripts/label-pipeline/anlam-farki.mts')).href);

const { foodNameIngredientsFor } = await import(pathToFileURL(join(b, 'src/labelStore/foodNameIngredients.ts')).href);

const args = process.argv.slice(2);
const batchArg = args.find((a) => !a.startsWith('--'));
if (!batchArg) {
  console.error('Kullanım: emin-olunamayan.mts <parti-klasörü> [--ekle=..] [--foto-supheli=..] [--hedef=..] [--kuru] [--depodan-cikar]');
  process.exit(1);
}
const batchDir = resolve(batchArg);
const dry = args.includes('--kuru');
const removeFromStore = args.includes('--depodan-cikar');
const list = (flag: string) => new Set((args.find((a) => a.startsWith(flag))?.slice(flag.length) ?? '').split(',').map((s) => s.trim()).filter(Boolean));
const extra = list('--ekle=');
const photoSuspect = list('--foto-supheli=');
const target = resolve(args.find((a) => a.startsWith('--hedef='))?.slice(8) ?? join(batchDir, 'emin-olunamayan'));

const importsDir = join(batchDir, 'imports');
const heldDir = join(batchDir, 'imports-bekletilen');
const manifest: any[] = JSON.parse(readFileSync(join(batchDir, 'manifest.json'), 'utf8'));
const byBarcode = new Map(manifest.map((e) => [e.barcode, e]));
for (const bc of [...extra, ...photoSuspect]) {
  if (!byBarcode.has(bc)) {
    console.error(`DUR: --ekle/--foto-supheli içindeki ${bc} bu partide yok.`);
    process.exit(1);
  }
}

const CONTENT = /^(ingredientsText|allergenStatementText|traceStatementText|nutritionPer100)/;
// "başka üründen değer taşınmadı" gibi olumsuz cümleler yakalanmasın diye yalnız aidiyet ifadeleri aranır.
const NOTE_FLAG = /farklı ürün|başka (bir )?ürüne ait|ait değil|birleştirilemedi/i;
const sources = (bc: string): string[] =>
  [join(importsDir, `${bc}.json`), join(heldDir, `${bc}.json`)].filter((p) => existsSync(p));

type Row = { barcode: string; name: string; reasons: string[] };
const rows: Row[] = [];
const tolerated: string[] = [];
const fromName: string[] = [];
const TEXT_FIELDS = new Set(['ingredientsText', 'allergenStatementText', 'traceStatementText']);
for (const e of manifest) {
  const bc = e.barcode as string;
  const file = sources(bc)[0];
  const reasons: string[] = [];
  let name = e.productName ?? '';
  if (file) {
    const imp = JSON.parse(readFileSync(file, 'utf8'));
    const a = imp.extractRead, v = imp.verifyRead;
    name = [a?.fields?.brand ?? v?.fields?.brand, a?.fields?.productName ?? v?.fields?.productName].filter(Boolean).join(' — ') || name;
    const diff: string[] = compareLabelReads(a, v).filter((f: string) => {
      if (!CONTENT.test(f)) return false;
      if (!TEXT_FIELDS.has(f)) return true;
      const m = sameMeaning(f, a?.fields?.[f], v?.fields?.[f]);
      if (m.same) tolerated.push(`  ${bc}  ${f}: anlamı aynı (${m.kind}${m.detail ? ' — ' + m.detail : ''})`);
      return !m.same;
    });
    if (diff.length) reasons.push(`iki okuma ayrışıyor: ${diff.join(', ')}`);
    if (!a?.fields?.ingredientsText && !v?.fields?.ingredientsText) {
      const food = foodNameIngredientsFor({ photoSource: imp.photoSource, photos: imp.photos, extractRead: a, verifyRead: v });
      if (food) fromName.push(`  ${bc}  ${name}: içindekiler etiketteki addan "${food}" (onayda işaretlenir)`);
      else reasons.push('içindekiler iki okumada da yok');
    }
    for (const [who, r] of [['okuma 1', a], ['okuma 2', v]] as const) {
      if (typeof r?.notes === 'string' && NOTE_FLAG.test(r.notes)) reasons.push(`${who} notu: ${r.notes.match(/[^.;]*(farklı ürün|başka (bir )?ürüne ait|ait değil|birleştirilemedi)[^.;]*/i)?.[0]?.trim()}`);
    }
  }
  if (extra.has(bc)) reasons.push('parti oturumu teyidi (okuyucu emin değil)');
  if (photoSuspect.has(bc)) reasons.push('foto–barkod denetimi: bir fotoğraf başka ürüne ait olabilir');
  if (reasons.length) rows.push({ barcode: bc, name, reasons });
}

console.log(`Parti: ${basename(batchDir)} | ürün: ${manifest.length} | emin olunamayan: ${rows.length}`);
if (tolerated.length) console.log(`Anlamı aynı fark (bekletilmez, onayda seçilir): ${tolerated.length}\n${tolerated.join('\n')}`);
if (fromName.length) console.log(`Etiketinde liste olmayan tek maddeli gıda (ADR-011): ${fromName.length}\n${fromName.join('\n')}`);
for (const r of rows) console.log(`  ${r.barcode}  ${r.name}  — ${r.reasons.join('; ')}`);
if (dry || rows.length === 0) {
  if (dry) console.log('Kuru çalıştırma: hiçbir şey taşınmadı.');
  process.exit(0);
}

// 1) Aktarım dosyaları beklemeye alınır (label:import bunları görmez).
mkdirSync(heldDir, { recursive: true });
for (const r of rows) {
  const src = join(importsDir, `${r.barcode}.json`);
  if (existsSync(src)) renameSync(src, join(heldDir, `${r.barcode}.json`));
}

// 2) Fotoğraflar koordinatör klasörüne kopyalanır (asıllar; küçük kopyalar değil).
mkdirSync(target, { recursive: true });
const safe = (s: string) => s.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
for (const r of rows) {
  const dir = join(target, safe(`${r.barcode} ${r.name}`));
  mkdirSync(dir, { recursive: true });
  for (const p of byBarcode.get(r.barcode).photos ?? []) {
    if (p.localPath && existsSync(p.localPath)) copyFileSync(p.localPath, join(dir, basename(p.localPath)));
  }
}
const listPath = join(target, 'LISTE.md');
const header = `# Emin olunamayan ürünler — ${basename(batchDir)}\n\nBu ürünler depoya ALINMADI. Her klasörde ürünün fotoğrafları var.\n\n| Barkod | Ürün | Neden |\n|---|---|---|\n`;
const prev = existsSync(listPath) ? readFileSync(listPath, 'utf8') : header;
const known = new Set([...prev.matchAll(/^\| (\d{8,14}) \|/gm)].map((m) => m[1]));
const add = rows.filter((r) => !known.has(r.barcode)).map((r) => `| ${r.barcode} | ${r.name.replace(/\|/g, '/')} | ${r.reasons.join('; ').replace(/\|/g, '/')} |`).join('\n');
writeFileSync(listPath, prev.trimEnd() + (add ? '\n' + add : '') + '\n', 'utf8');

// 3) İstenirse bu partiden zaten oluşmuş adaylar silinir.
let removed = 0;
if (removeFromStore) {
  const dbPath = join(b, 'data', 'label-store', 'label-store.db');
  const batchRef = relative(join(b, 'data'), batchDir).split('\\').join('/') + '/';
  const db = new DatabaseSync(dbPath);
  db.exec('BEGIN');
  try {
    const del = db.prepare(`DELETE FROM label_candidates WHERE barcode = ? AND status IN ('awaiting_read','read','agreed','disagreed') AND instr(photos, ?) > 0`);
    for (const r of rows) removed += Number(del.run(r.barcode, batchRef).changes);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  } finally {
    db.close();
  }
}

console.log(`AYRILDI: ${rows.length} ürün → ${target}`);
console.log(`Aktarım dosyaları: ${relative(b, heldDir)}${removeFromStore ? ` | depodan silinen aday: ${removed}` : ''}`);
if (readdirSync(importsDir).length) console.log(`Kalan aktarım: ${readdirSync(importsDir).length} ürün (label:import -- <parti>/imports/*.json).`);
