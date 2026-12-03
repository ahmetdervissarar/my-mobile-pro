# RafSkoru — Gönüllü toplama sunucusu kurulumu

Bu sunucu yalnız gönüllü toplama aracını (`apps/intake` + `/api/intake`) internete açar.
Etiket deposu, onay ekranı ve okuma hattı proje sahibinin bilgisayarında kalır; sunucuya
yalnız gönüllü aracı, OFF kataloğu ve toplama ihtiyaç listesi gider.

| | |
|---|---|
| Sağlayıcı | Natro XCloud 1 (1 vCPU, 1 GB bellek, 20 GB disk; Türkiye lokasyonu), Ubuntu 24.04 |
| Ölçüm | Program sunucuda ~240 MB bellek kullanır (tsx + node, 2026-12-03); gönüllü fotoğrafı ~0,5 MB (ürün başı ~1,5 MB). Disk, fotoğraflar bilgisayara çekilip sunucudan silinerek boş tutulur. |
| Sunucu | IPv4 `80.253.240.46`, IPv6 yok; Natro adı `xcloud137956`; dönem 2026-12-02 → 2027-06-02 |
| Adres | `https://gonullu.rafskoru.com.tr` |
| Program | `/srv/rafskoru/apps/backend`, systemd hizmeti `rafskoru-backend` (kullanıcı `rafskoru`) |
| HTTPS | Caddy (resmî depo), Let's Encrypt (otomatik yenileme) |
| Veri | `/srv/rafskoru/apps/backend/data/intake/` (gönüllü kayıtları, fotoğraflar, `volunteers.json`) |

Kurallar: her dış kaynak (paket deposu, sertifika) kurulum anında proje sahibine söylenir.
Şifreyle giriş kapalıdır; yalnız SSH anahtarı. Yönetici anahtarı yalnız sunucudaki `.env`
dosyasında durur (izin 600); proje sahibi onu kendi bilgisayarından okur (aşağıda), hiçbir
belgeye ya da sohbete yazılmaz. Acil durumda Natro panelindeki **Konsol** root şifresiyle açılır.

## 0. Proje sahibinin yapacakları
1. Natro'dan XCloud 1 paketini Ubuntu 24.04 ile al (en kısa dönem 6 ay; kontrol paneli, veritabanı ve
   güvenlik duvarı eklentisi seçilmez — HTTPS'i Caddy, güvenlik duvarını ufw sağlar).
   Root şifresi: panel → hizmet detayı → **Kurulum – İşletim Sistemi → Şifre** (Pass 1/Pass 2 ve
   "Panel Şifresi" root şifresi DEĞİLDİR).
2. Bilgisayarda SSH anahtarı üret (PowerShell). `.ssh` klasörü yoksa önce oluştur:
   `New-Item -ItemType Directory -Force "$HOME\.ssh"` →
   `ssh-keygen -t ed25519 -f "$HOME\.ssh\rafskoru_sunucu" -C rafskoru-sunucu` (parola boş).
3. Açık anahtarı root'a ekle (root şifresi bir kez sorulur; PowerShell'de yapıştırma görünmez):
   `type "$HOME\.ssh\rafskoru_sunucu.pub" | ssh root@<IP> "mkdir -p ~/.ssh && chmod 700 ~/.ssh && cat >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys"`
4. Natro alan adı panelinde DNS kaydı: tür `A`, ad `gonullu`, değer `<sunucu IPv4>`.

## 1. Sertleştirme ve ağ (2026-12-03'te yapıldı)
```bash
# Yalnız anahtarla giriş (Ubuntu'da sshd_config.d içindeki ilk değer geçerlidir)
cat > /etc/ssh/sshd_config.d/00-rafskoru.conf <<EOF
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
EOF
sshd -t && systemctl restart ssh
ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443/tcp && ufw --force enable   # 3001 dışarıya KAPALI
# unattended-upgrades kurulu ve açık geldi (20auto-upgrades = 1)

# Natro ad sunucuları (89.19.21.250/251) özyinelemeli sorguyu REDDEDİYOR -> genel çözücü
cat > /etc/systemd/resolved.conf.d/rafskoru.conf <<EOF
[Resolve]
DNS=9.9.9.9 149.112.112.112
FallbackDNS=1.1.1.1 1.0.0.1
Domains=~.
EOF
systemctl restart systemd-resolved
# Sunucuda IPv6 yok: apt ve diğer araçlar IPv4'ü tercih etsin
echo 'Acquire::ForceIPv4 "true";' > /etc/apt/apt.conf.d/99force-ipv4
echo 'precedence ::ffff:0:0/96  100' >> /etc/gai.conf
```
Yedek bellek: kalıpta 1,9 GB `/swap.img` hazır geldi; ayrıca eklenmedi. Disk 18 GB'ın tamamı kullanılabilir.

## 2. Node.js ve Caddy (resmî apt depoları)
```bash
apt-get install -y ca-certificates curl gnupg debian-keyring debian-archive-keyring apt-transport-https
install -d -m 0755 /etc/apt/keyrings
curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg
echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" > /etc/apt/sources.list.d/nodesource.list
curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
apt-get update && apt-get install -y nodejs caddy     # kurulan: node v22.23.5, caddy v2.11.9
```

## 3. Program
```bash
adduser --system --group --home /srv/rafskoru --shell /usr/sbin/nologin rafskoru
```
Kod bilgisayardan kopyalanır (depo özel olduğu için sunucuya GitHub erişimi verilmez). Bilgisayarda,
depo kökünden (Git Bash):
```bash
S="ssh -i ~/.ssh/rafskoru_sunucu root@<IP>"
git archive --format=tar HEAD apps/backend apps/intake | $S "tar -x -C /srv/rafskoru && chown -R rafskoru:rafskoru /srv/rafskoru"
$S "cd /srv/rafskoru/apps/backend && sudo -u rafskoru -H env HOME=/srv/rafskoru npm ci --include=dev --no-audit --no-fund"
```
Veri dosyaları (`ssh ... "cat > hedef" < kaynak`; sonra sha256 karşılaştırılır):
`data/off-tr/products.jsonl` (OFF kataloğu, ODbL), `data/intake/toplama-ihtiyac.json`.
`data/intake/volunteers.json` boş `{}` olarak başlar (izin 600); gönüllüler yönetici panelinden
eklenir. **`INTAKE_VOLUNTEERS_JSON` sunucuda tanımlanmaz** (tanımlıysa panelden gönüllü eklenemez).

`.env` (izin 600, sahibi rafskoru) sunucuda, anahtar ekrana basılmadan üretilir:
```bash
umask 077; { echo NODE_ENV=production; echo PORT=3001; echo "INTAKE_ADMIN_KEY=$(openssl rand -hex 32)"; } > .env
chown rafskoru:rafskoru .env
```
Proje sahibi yönetici anahtarını kendi PowerShell'inde okur (çıktı yalnız onun ekranında kalır):
`ssh -i "$HOME\.ssh\rafskoru_sunucu" root@<IP> "grep INTAKE_ADMIN_KEY /srv/rafskoru/apps/backend/.env"`

## 4. Hizmetler
```bash
cp deploy/rafskoru-backend.service /etc/systemd/system/ && systemctl daemon-reload
systemctl enable --now rafskoru-backend
cp deploy/Caddyfile /etc/caddy/Caddyfile
install -d -o caddy -g caddy /var/log/caddy
systemctl reload caddy
```
Dikkat: `caddy validate` root olarak çalıştırılırsa `/var/log/caddy/gonullu.log` dosyasını root
sahipliğinde oluşturur ve sonraki `reload` başarısız olur → `chown caddy:caddy /var/log/caddy/gonullu.log`.

Denetim (2026-12-03): `http://` → `https://` 308 yönlenir; `:3001` dışarıdan kapalı; şifreyle giriş
"Permission denied (publickey)"; HTTPS ön ekiyle gelmeyen API isteği 403 `https_required`.
Sertifika, `gonullu` DNS kaydı görünür olunca Caddy tarafından kendiliğinden alınır.

## 5. Güncelleme
3. adımdaki `git archive` kopyası + `npm ci --include=dev` + `systemctl restart rafskoru-backend`.
`data/` klasörüne ve `.env`'e dokunulmaz.

## 6. Bilgisayarla eşitleme ve yedek
Gönüllü kayıtları ve fotoğrafları düzenli olarak bilgisayara çekilir (aynı zamanda yedek).
Bilgisayarda, `apps/backend` içinden:
- `npx tsx scripts/label-pipeline/sunucudan-cek.mts` — kayıtların tutarlı kopyası (`VACUUM INTO`,
  hizmet çalışırken güvenli) ve yalnız yeni fotoğraflar `data/intake-sunucu/` altına iner; boyutlar
  karşılaştırılır. `volunteers.json` ve `.env` çekilmez. Sunucuda hiçbir şey silinmez.
- `npx tsx scripts/label-pipeline/gonullu-parti.mts --kaynak=sunucu` — okuma partisi bu kopyadan hazırlanır.
- `npx tsx scripts/label-pipeline/sunucudan-cek.mts --ihtiyac-gonder` — her parti oturumundan sonra
  toplama ihtiyaç listesi sunucuya gönderilir.

Sunucudan eski fotoğrafların silinmesi henüz yok (disk ~13 GB boş); ilk partiler sorunsuz akınca,
yalnız bilgisayarda doğrulanmış ve partiye aktarılmış fotoğrafları silen ayrı bir adım eklenecek.

## Gizlilik notları (hukuk incelemesine)
- Sunucu Türkiye'de; gönüllü verisi yurt dışına aktarılmaz.
- Sunucunun adres sorguları (DNS) Quad9/Cloudflare çözücülerine gider; bunlar yalnız sunucunun
  bağlandığı alan adlarını içerir (ubuntu, nodesource, letsencrypt), gönüllü verisi içermez.
- Bilgilendirme metni (2026-12-03): gönüllü kişisel verileri gönüllülük bitiminden sonra en fazla
  6 ay saklanır. Buna uygun olarak Caddy erişim günlüğü (IP içerir) 10 MB × 5 dosya ve en fazla 90 gün
  (`roll_keep_for 2160h`), sistem günlüğü (`/etc/systemd/journald.conf.d/rafskoru.conf`,
  `MaxRetentionSec=90day`) en fazla 90 gün tutulur. Gönüllü kayıtları (`intake.db`) ve bilgisayardaki
  kopyalar için 6 aylık silme/anonimleştirme adımı ayrıca yapılmalıdır.
- Veri sorumlusu metinde "RafSkoru proje sahibi" olarak yazılıdır (tüzel kişilik yok); hukukçu
  incelemesi henüz yapılmadı.
- Uygulama günlüklerinde gönüllü anahtarı ve yönetici anahtarı asla yazılmaz.
