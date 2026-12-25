// RafSkoru — Barkodu fotoğrafta görülmeyen gönüllü ürününü kabul eder (proje sahibi kararı, 2026-12-23).
//
// Gönüllü sayfası barkodu telefonda okutuyor ama 2026-12-23'e kadar barkod fotoğrafını göndermiyordu.
// Ölçüm: fotoğrafından barkod çözülebilen 58 gönüllü ürününün 56'sında numara doğruydu; 2'sinde başka
// ürünün fotoğrafı karışmıştı. Bu yüzden barkodu görünmeyen ürün şu koşullarda aday olabilir:
//   1. Kaynak gönüllü kaydı; ön yüz, içindekiler ve besin tablosu fotoğraflarının üçü de var.
//   2. İki okumadan hiçbiri fotoğrafta BAŞKA bir barkod görmedi.
//   3. Ana oturum üç yüzün aynı ürüne ait olduğunu gözle denetledi (barkodlar elle verilir).
// Aktarım dosyasına barcodeEvidence: "volunteer_entry" yazılır; onay ekranı bunu uyarı olarak gösterir.
// İçerik kuralları değişmez: ardından emin-olunamayan.mts çalıştırılır.
//
// Kullanım (apps/backend içinden), emin-olunamayan.mts'ten ÖNCE:
//   npx tsx scripts/label-pipeline/barkod-kabul.mts <parti-klasörü> --barkod=<barkod,barkod> [--kuru]
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const batchArg = args.find((a) => !a.startsWith('--'));
const barcodes = (args.find((a) => a.startsWith('--barkod='))?.slice(9) ?? '').split(',').map((s) => s.trim()).filter(Boolean);
if (!batchArg || barcodes.length === 0) {
  console.error('Kullanım: barkod-kabul.mts <parti-klasörü> --barkod=<barkod,barkod> [--kuru]');
  process.exit(1);
}
const dry = args.includes('--kuru');
const batchDir = resolve(batchArg);
const norm = (v: unknown): string => String(v ?? '').replace(/\D/g, '').replace(/^0+/, '');

const accepted: { bc: string; from: string; to: string; body: string }[] = [];
const refused: string[] = [];
for (const bc of barcodes) {
  const to = join(batchDir, 'imports', `${bc}.json`);
  const from = [to, join(batchDir, 'imports-bekletilen', `${bc}.json`)].find((p) => existsSync(p));
  if (!from) { refused.push(`${bc}: aktarım dosyası yok`); continue; }
  const imp = JSON.parse(readFileSync(from, 'utf8'));
  const slots = new Set((imp.photos ?? []).map((p: { slot: string }) => p.slot));
  const missing = ['front', 'ingredients', 'nutrition'].filter((s) => !slots.has(s));
  if (imp.photoSource !== 'intake') { refused.push(`${bc}: gönüllü kaydı değil`); continue; }
  if (missing.length) { refused.push(`${bc}: fotoğraf eksik (${missing.join(', ')})`); continue; }
  const other = [1, 2]
    .map((n) => join(batchDir, 'reads', `${bc}-${n}.json`))
    .filter((p) => existsSync(p))
    .map((p) => norm(JSON.parse(readFileSync(p, 'utf8')).barcodeDigits))
    // Kısmen görünen numara (ör. son 6 hane) kendi barkodunun parçasıysa çelişki değildir.
    .find((seen) => seen !== '' && !norm(bc).includes(seen));
  if (other) { refused.push(`${bc}: fotoğrafta başka barkod okunmuş (${other})`); continue; }
  accepted.push({ bc, from, to, body: JSON.stringify({ ...imp, barcodeEvidence: 'volunteer_entry' }, null, 2) + '\n' });
}

console.log(`Kabul: ${accepted.length} | reddedilen: ${refused.length}${refused.length ? '\n  ' + refused.join('\n  ') : ''}`);
if (dry) {
  console.log('Kuru çalıştırma: hiçbir şey yazılmadı.');
  process.exit(0);
}
for (const a of accepted) {
  writeFileSync(a.to, a.body, 'utf8');
  if (a.from !== a.to) unlinkSync(a.from);
}
