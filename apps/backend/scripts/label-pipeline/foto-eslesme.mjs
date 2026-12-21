// RafSkoru — Telefon partisinde fotoğraf–barkod eşleşme denetimi (proje sahibi kuralı, 2026-12-21).
//
// Ürünler art arda çekildiği için (ör. çilekli, hemen ardından üzümlü) bir ürünün içindekiler veya
// besin tablosu fotoğrafı komşu ürünün klasörüne düşmüş olabilir. Bu, tüketiciye başka ürünün
// değerlerini göstermek demektir. Denetim iki parçadır:
//
//   hazirla <parti>  → <parti>/foto-eslesme/gruplar.txt : 5'er ürünlük gruplar; her üründe çekimdeki
//                      önceki/sonraki ürün ve fotoğraf yolları. Her grup bir denetçiye verilir
//                      (FOTO-ESLESME.md). Ayrıca deterministik uyarılar basar: partide (ve aynı
//                      gruplar dosyasının diğer partilerinde) besin değerleri birebir aynı olan
//                      farklı barkodlar. Bunlar denetçiye "özellikle bak" diye yazılır.
//   topla <parti>    → <parti>/foto-eslesme/sonuc-*.json dosyalarını okur; eksik ürün varsa DUR der;
//                      FARKLI ve BELIRSIZ ürünleri listeler ve emin-olunamayan.mts için
//                      satırını (--foto-supheli=) basar. Hiçbir dosyayı taşımaz, depoya dokunmaz.
//
// Kullanım (apps/backend içinden):
//   node scripts/label-pipeline/foto-eslesme.mjs hazirla "<B>"
//   node scripts/label-pipeline/foto-eslesme.mjs topla "<B>"
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

const [mode, batchArg] = process.argv.slice(2);
if (!['hazirla', 'topla'].includes(mode) || !batchArg) {
  console.error('Kullanım: foto-eslesme.mjs hazirla|topla <parti-klasörü>');
  process.exit(1);
}
const B = resolve(batchArg);
const OUT = join(B, 'foto-eslesme');
const manifest = JSON.parse(readFileSync(join(B, 'manifest.json'), 'utf8'));
const GROUP = 5;

const readImport = (dir, bc) => {
  for (const d of ['imports', 'imports-bekletilen']) {
    const p = join(dir, d, `${bc}.json`);
    if (existsSync(p)) return JSON.parse(readFileSync(p, 'utf8'));
  }
  return null;
};
const label = (imp, e) => {
  const f = imp?.extractRead?.fields ?? {}, g = imp?.verifyRead?.fields ?? {};
  return [f.brand ?? g.brand ?? e.brands, f.productName ?? g.productName ?? e.productName, f.quantityText ?? g.quantityText]
    .filter(Boolean).join(' / ') || '(ad okunmadı)';
};
const NUT = ['energyKcal', 'fat', 'saturatedFat', 'carbohydrates', 'sugars', 'protein', 'salt'];
const nutKey = (imp) => {
  for (const r of [imp?.extractRead, imp?.verifyRead]) {
    const n = r?.fields?.nutritionPer100;
    if (n && NUT.filter((k) => n[k] != null).length >= 5) return NUT.map((k) => n[k] ?? '-').join('|');
  }
  return null;
};

if (mode === 'hazirla') {
  // Çekim sırası: her ürünün ilk fotoğrafının zamanı.
  const t = (e) => e.photos.map((p) => p.takenAt).filter(Boolean).sort()[0] ?? '';
  const order = [...manifest].sort((a, b) => t(a).localeCompare(t(b)));
  const info = new Map(order.map((e) => [e.barcode, { e, imp: readImport(B, e.barcode) }]));

  // Aynı besin tablosu: bu parti + kardeş partiler (aynı telefon klasörü).
  const all = [];
  for (const d of readdirSync(dirname(B))) {
    const p = join(dirname(B), d);
    if (!existsSync(join(p, 'manifest.json'))) continue;
    for (const e of JSON.parse(readFileSync(join(p, 'manifest.json'), 'utf8'))) {
      const imp = readImport(p, e.barcode);
      const k = nutKey(imp);
      if (k) all.push({ bc: e.barcode, batch: d, k, name: label(imp, e) });
    }
  }
  const twins = new Map();
  for (const x of all) {
    if (!info.has(x.bc)) continue;
    const same = all.filter((y) => y.k === x.k && y.bc !== x.bc);
    if (same.length) twins.set(x.bc, same.map((y) => `${y.bc} (${y.name}${y.batch !== basename(B) ? `, ${y.batch}` : ''})`));
  }

  const lines = [];
  order.forEach((e, i) => {
    if (i % GROUP === 0) lines.push(`\n=== GRUP ${i / GROUP + 1} ===\n`);
    const prev = order[i - 1], next = order[i + 1];
    const nm = (x) => (x ? `${x.barcode} (${label(info.get(x.barcode).imp, x)})` : 'yok');
    lines.push(`ÜRÜN ${e.barcode} — okumalara göre: ${label(info.get(e.barcode).imp, e)}`);
    lines.push(`  Çekimde hemen önceki ürün: ${nm(prev)}`);
    lines.push(`  Çekimde hemen sonraki ürün: ${nm(next)}`);
    if (twins.has(e.barcode)) lines.push(`  DİKKAT: besin değerleri şu ürün(ler)le birebir aynı okundu: ${twins.get(e.barcode).join('; ')}. Tablonun bu ürünün ambalajında olduğunu özellikle teyit et.`);
    for (const p of e.photos) lines.push(`  - ${p.localPath}`);
    lines.push('');
  });
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, 'gruplar.txt'), lines.join('\n').trimStart() + '\n', 'utf8');
  const groups = Math.ceil(order.length / GROUP);
  console.log(`Parti: ${basename(B)} | ürün: ${order.length} | grup: ${groups} → ${join(OUT, 'gruplar.txt')}`);
  console.log(`Aynı besin tablosu uyarısı: ${twins.size} ürün`);
  for (const [bc, s] of twins) console.log(`  ${bc} ≡ ${s.join('; ')}`);
  console.log(`Her grup için bir denetçi: FOTO-ESLESME.md (sonuç: ${join(OUT, 'sonuc-<grup>.json')}).`);
} else {
  if (!existsSync(OUT)) {
    console.error(`DUR: ${OUT} yok; önce "hazirla" çalıştırılmalı.`);
    process.exit(1);
  }
  const res = new Map();
  for (const f of readdirSync(OUT).filter((x) => /^sonuc-\d+\.json$/.test(x))) {
    for (const r of JSON.parse(readFileSync(join(OUT, f), 'utf8'))) res.set(String(r.barcode), r);
  }
  const missing = manifest.map((e) => e.barcode).filter((bc) => !res.has(bc));
  const bad = [], unsure = [];
  for (const [bc, r] of res) {
    const photos = r.photos ?? [];
    const v = photos.some((p) => p.verdict === 'farkli') ? 'FARKLI' : r.verdict;
    const anchorOk = String(r.anchor?.barcodeDigitsSeen ?? '').replace(/\D/g, '').endsWith(bc.slice(-6));
    if (v === 'FARKLI') bad.push(`${bc}: ${r.reason}`);
    else if (v !== 'TUTARLI') unsure.push(`${bc}: ${r.reason}`);
    else if (!anchorOk) unsure.push(`${bc}: barkod rakamları çapada görülmemiş (${r.anchor?.barcodeDigitsSeen ?? 'null'})`);
  }
  console.log(`Parti: ${basename(B)} | denetlenen: ${res.size}/${manifest.length} | TUTARLI: ${res.size - bad.length - unsure.length} | FARKLI: ${bad.length} | BELIRSIZ: ${unsure.length}`);
  for (const x of bad) console.log(`  FARKLI   ${x}`);
  for (const x of unsure) console.log(`  BELIRSIZ ${x}`);
  if (missing.length) {
    console.log(`DUR: sonucu olmayan ürün var: ${missing.join(', ')}`);
    process.exit(2);
  }
  const ek = [...bad, ...unsure].map((x) => x.split(':')[0]);
  if (ek.length) console.log(`emin-olunamayan.mts için: --foto-supheli=${ek.join(',')}`);
}
