// RafSkoru — Gönüllü sunucusundan bilgisayara eşitleme.
//
// Sunucudaki gönüllü kayıtlarının tutarlı bir kopyasını ve henüz bilgisayarda olmayan
// fotoğrafları data/intake-sunucu/ altına çeker. Yerel deneme verisine (data/intake/)
// DOKUNMAZ. Sunucuda hiçbir şeyi silmez veya değiştirmez (yalnız geçici kopya dosyası
// oluşturup indirdikten sonra siler).
//
// Kullanım (apps/backend içinden, PowerShell ya da Git Bash):
//   npx tsx scripts/label-pipeline/sunucudan-cek.mts            # kayıtlar + yeni fotoğraflar
//   npx tsx scripts/label-pipeline/sunucudan-cek.mts --kuru     # yalnız ne ineceğini gösterir
//   npx tsx scripts/label-pipeline/sunucudan-cek.mts --ihtiyac-gonder
//       # data/intake/toplama-ihtiyac.json dosyasını (varsa barkod-adlari.json'ı da) sunucuya gönderir
// Seçenekler: --sunucu=root@IP (varsayılan aşağıda), --anahtar=<özel anahtar yolu>
//
// Sonraki adım: npx tsx scripts/label-pipeline/gonullu-parti.mts --kaynak=sunucu
//
// Gizlilik: volunteers.json (gönüllü anahtarları) ve .env ÇEKİLMEZ. Çekilen kayıtlar gönüllü
// kodu, market ve şehir içerir; data/intake-sunucu/ .gitignore'dadır ve yalnız bu bilgisayarda kalır.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const arg = (name: string, def: string): string =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? def;

const host = arg('sunucu', 'root@80.253.240.46');
const keyPath = arg('anahtar', join(homedir(), '.ssh', 'rafskoru_sunucu'));
const dry = process.argv.includes('--kuru');
const sendNeeds = process.argv.includes('--ihtiyac-gonder');

const REMOTE = '/srv/rafskoru/apps/backend/data/intake';
const b = process.cwd();
const localRoot = join(b, 'data', 'intake-sunucu');
const localPhotos = join(localRoot, 'photos');
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// Windows'ta kullanıcının PowerShell'de kullandığı OpenSSH ve tar'ı kullan (Git Bash'inkiler
// Windows yollarını farklı yorumlayabiliyor).
const winBin = (rel: string): string | null => {
  if (process.platform !== 'win32') return null;
  const p = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', rel);
  return existsSync(p) ? p : null;
};
const SSH = winBin('OpenSSH\\ssh.exe') ?? 'ssh';
const TAR = winBin('tar.exe') ?? 'tar';

if (!existsSync(keyPath)) {
  console.error(`DUR: SSH anahtarı bulunamadı: ${keyPath}`);
  process.exit(1);
}

const sshArgs = [
  '-i', keyPath,
  '-o', `UserKnownHostsFile=${join(homedir(), '.ssh', 'known_hosts')}`,
  '-o', 'BatchMode=yes',
  '-o', 'ConnectTimeout=20',
  '-o', 'ServerAliveInterval=30',
  host,
];

/**
 * SSH çağrısı; bağlantı ara sıra ilk denemede kopuyor (2026-12-16 gözlemi), bu yüzden başarısız
 * olursa 3 sn sonra bir kez daha denenir. İkisi de başarısızsa ikinci denemenin sonucu döner.
 */
function sshWithRetry(args: string[], options: Parameters<typeof spawnSync>[2]) {
  let r = spawnSync(SSH, args, options);
  if (r.status !== 0) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000);
    r = spawnSync(SSH, args, options);
  }
  return r;
}

/** Sunucuda bash betiği çalıştırır (betik stdin'den gider; tırnak sorunları olmaz). */
function remote(script: string): string {
  const r = sshWithRetry([...sshArgs, 'bash -s'], { input: script, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`sunucu komutu başarısız (${r.status ?? r.error?.message}): ${(r.stderr ?? '').trim()}`);
  return r.stdout;
}

/** Sunucudaki bir dosyayı ikili olarak indirir. */
function download(remotePath: string): Buffer {
  const r = sshWithRetry([...sshArgs, `cat '${remotePath}'`], { maxBuffer: 1024 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`indirme başarısız: ${remotePath} — ${r.stderr?.toString().trim()}`);
  return r.stdout as Buffer;
}

function upload(localPath: string, remotePath: string): void {
  const r = sshWithRetry([...sshArgs, `cat > '${remotePath}'`], { input: readFileSync(localPath), maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`gönderme başarısız: ${remotePath} — ${r.stderr?.toString().trim()}`);
}

// --- İhtiyaç listesini gönder -------------------------------------------------------------
if (sendNeeds) {
  const src = join(b, 'data', 'intake', 'toplama-ihtiyac.json');
  if (!existsSync(src)) {
    console.error(`DUR: ${src} yok. Önce: npx tsx scripts/label-pipeline/toplama-ihtiyac.mts`);
    process.exit(1);
  }
  const parsed = JSON.parse(readFileSync(src, 'utf8'));
  const count = Object.keys(parsed.products ?? {}).length;
  if (count === 0) {
    console.error('DUR: ihtiyaç listesi boş görünüyor; gönderilmedi.');
    process.exit(1);
  }
  if (dry) {
    console.log(`Kuru çalıştırma: ${count} ürünlük ihtiyaç listesi gönderilecekti.`);
    if (existsSync(join(b, 'data', 'intake', 'barkod-adlari.json'))) console.log('Kuru çalıştırma: barkod–ad listesi de gönderilecekti.');
    process.exit(0);
  }
  upload(src, `${REMOTE}/toplama-ihtiyac.json.incoming`);
  const out = remote(`set -e
cd '${REMOTE}'
chown rafskoru:rafskoru toplama-ihtiyac.json.incoming
mv toplama-ihtiyac.json.incoming toplama-ihtiyac.json
sha256sum toplama-ihtiyac.json | cut -c1-16
`).trim();
  const { createHash } = await import('node:crypto');
  const localHash = createHash('sha256').update(readFileSync(src)).digest('hex').slice(0, 16);
  if (out !== localHash) {
    console.error(`UYARI: sunucudaki dosyanın özeti (${out}) yerelle (${localHash}) aynı değil.`);
    process.exit(1);
  }
  console.log(`HAZIR: ihtiyaç listesi sunucuda (${count} ürün, özet ${out}). Gönüllü aracı yeni listeyi hemen kullanır.`);

  // Doğrulanmamış barkod–ad listesi (barkod-adlari.mts); yoksa atlanır.
  const namesSrc = join(b, 'data', 'intake', 'barkod-adlari.json');
  if (existsSync(namesSrc)) {
    const namesCount = Object.keys(JSON.parse(readFileSync(namesSrc, 'utf8')).products ?? {}).length;
    upload(namesSrc, `${REMOTE}/barkod-adlari.json.incoming`);
    const namesOut = remote(`set -e
cd '${REMOTE}'
chown rafskoru:rafskoru barkod-adlari.json.incoming
mv barkod-adlari.json.incoming barkod-adlari.json
sha256sum barkod-adlari.json | cut -c1-16
`).trim();
    const namesLocal = createHash('sha256').update(readFileSync(namesSrc)).digest('hex').slice(0, 16);
    if (namesOut !== namesLocal) {
      console.error(`UYARI: sunucudaki ad listesinin özeti (${namesOut}) yerelle (${namesLocal}) aynı değil.`);
      process.exit(1);
    }
    console.log(`HAZIR: barkod–ad listesi sunucuda (${namesCount} barkod, özet ${namesOut}).`);
  }
  process.exit(0);
}

// --- Sunucudaki fotoğraf listesi ----------------------------------------------------------
const listing = remote(`cd '${REMOTE}' && if [ -d photos ]; then find photos -maxdepth 1 -type f -printf '%f\\t%s\\n'; fi`);
const remoteFiles = new Map<string, number>();
for (const line of listing.split('\n')) {
  if (!line.trim()) continue;
  const [name, size] = line.split('\t');
  if (!SAFE_NAME.test(name)) {
    console.log(`UYARI: beklenmeyen dosya adı atlandı: ${JSON.stringify(name)}`);
    continue;
  }
  remoteFiles.set(name, Number(size));
}

mkdirSync(localPhotos, { recursive: true });
const localSize = (name: string): number | null => {
  const p = join(localPhotos, name);
  return existsSync(p) ? statSync(p).size : null;
};
const toFetch = [...remoteFiles].filter(([name, size]) => localSize(name) !== size).map(([name]) => name);

console.log(`Sunucuda fotoğraf: ${remoteFiles.size} | bilgisayarda zaten olan: ${remoteFiles.size - toFetch.length} | inecek: ${toFetch.length}`);
if (dry) {
  console.log('Kuru çalıştırma: hiçbir şey indirilmedi.');
  process.exit(0);
}

// --- Kayıtların tutarlı kopyası (VACUUM INTO; hizmet çalışırken güvenli) -------------------
const snapName = '.cek-anlik.db';
remote(`set -e
cd '${REMOTE}'
rm -f '${snapName}'
sudo -u rafskoru node --no-warnings -e "const {DatabaseSync}=require('node:sqlite'); const db=new DatabaseSync('intake.db'); db.exec(\\"VACUUM INTO '${snapName}'\\"); db.close();"
`);
const dbBytes = download(`${REMOTE}/${snapName}`);
remote(`rm -f '${REMOTE}/${snapName}'`);
if (dbBytes.length < 512 || dbBytes.subarray(0, 15).toString('latin1') !== 'SQLite format 3') {
  throw new Error('İndirilen kayıt kopyası geçerli bir SQLite dosyası değil; hiçbir şey değiştirilmedi.');
}

// --- Yeni fotoğraflar (tek tar akışı) -----------------------------------------------------
async function fetchPhotos(names: string[]): Promise<void> {
  if (names.length === 0) return;
  await new Promise<void>((resolve, reject) => {
    const src = spawn(SSH, [...sshArgs, `tar -C '${REMOTE}/photos' -cf - -T -`], { stdio: ['pipe', 'pipe', 'pipe'] });
    const sink = spawn(TAR, ['-xf', '-'], { cwd: localPhotos, stdio: ['pipe', 'ignore', 'pipe'] });
    let err = '';
    src.stderr.on('data', (d) => (err += d));
    sink.stderr.on('data', (d) => (err += d));
    src.stdout.pipe(sink.stdin);
    src.stdin.end(names.join('\n') + '\n');
    let done = 0;
    const finish = (who: string) => (code: number | null) => {
      if (code !== 0) return reject(new Error(`${who} hata kodu ${code}: ${err.trim()}`));
      if (++done === 2) resolve();
    };
    src.on('close', finish('sunucu tar'));
    sink.on('close', finish('yerel tar'));
    src.on('error', reject);
    sink.on('error', reject);
  });
}
await fetchPhotos(toFetch);

const bad = toFetch.filter((name) => localSize(name) !== remoteFiles.get(name));
if (bad.length) {
  console.error(`UYARI: boyutu tutmayan ${bad.length} fotoğraf: ${bad.slice(0, 5).join(' ')}${bad.length > 5 ? ' …' : ''}`);
  console.error('Kayıt kopyası güncellenmedi; komutu yeniden çalıştır.');
  process.exit(1);
}

// --- Kayıt kopyasını yerine koy (eski WAL/SHM artıkları önce silinir) -----------------------
mkdirSync(localRoot, { recursive: true });
const dbPath = join(localRoot, 'intake.db');
const incoming = `${dbPath}.incoming`;
writeFileSync(incoming, dbBytes);
for (const suffix of ['-wal', '-shm']) rmSync(`${dbPath}${suffix}`, { force: true });
renameSync(incoming, dbPath);

const db = new DatabaseSync(dbPath, { readOnly: true });
const total = (db.prepare('SELECT count(*) AS n FROM submissions').get() as { n: number }).n;
const rows = db.prepare('SELECT requested_slots, received_slots, abandoned_at FROM submissions').all() as {
  requested_slots: string; received_slots: string; abandoned_at: string | null;
}[];
db.close();
const complete = rows.filter((r) => {
  const req: string[] = JSON.parse(r.requested_slots);
  const got: string[] = JSON.parse(r.received_slots);
  return !r.abandoned_at && req.length > 0 && req.every((s) => got.includes(s));
}).length;

const localPhotoCount = readdirSync(localPhotos).length;
writeFileSync(
  join(localRoot, 'son-esitleme.json'),
  JSON.stringify({ zaman: new Date().toISOString(), sunucu: host, kayit: total, tamamlanmis: complete, fotograf: localPhotoCount, yeniFotograf: toFetch.length }, null, 2) + '\n',
  'utf8',
);
console.log(`HAZIR: ${total} kayıt (${complete} tamamlanmış), ${toFetch.length} yeni fotoğraf indi; bilgisayarda toplam ${localPhotoCount} fotoğraf.`);
console.log('Sonraki adım: npx tsx scripts/label-pipeline/gonullu-parti.mts --kaynak=sunucu');
