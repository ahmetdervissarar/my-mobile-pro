# RafSkoru — Gönüllü toplama sunucusu kurulumu

Bu sunucu yalnız gönüllü toplama aracını (`apps/intake` + `/api/intake`) internete açar.
Etiket deposu, onay ekranı ve okuma hattı proje sahibinin bilgisayarında kalır; sunucuya
yalnız gönüllü aracı, OFF kataloğu ve toplama ihtiyaç listesi gider.

| | |
|---|---|
| Sağlayıcı | Natro XCloud 1 (1 vCPU, 1 GB bellek, 20 GB disk; Türkiye lokasyonu), Ubuntu 24.04 |
| Ölçüm (2026-12-02) | Program yaklaşık 140 MB bellek kullanır; gönüllü fotoğrafı yaklaşık 0,5 MB (ürün başı ~1,5 MB). Disk, fotoğraflar bilgisayara çekilip sunucudan silinerek boş tutulur. |
| Adres | `https://gonullu.rafskoru.com.tr` |
| Program | `/srv/rafskoru/apps/backend`, systemd hizmeti `rafskoru-backend` |
| HTTPS | Caddy, Let's Encrypt (otomatik yenileme) |
| Veri | `/srv/rafskoru/apps/backend/data/intake/` (gönüllü kayıtları, fotoğraflar, `volunteers.json`) |

Kurallar: her dış kaynak (paket deposu, sertifika) kurulum anında proje sahibine söylenir.
Şifre kullanılmaz; yalnız SSH anahtarı. Yönetici anahtarı yalnız sunucudaki `.env`
dosyasında durur (izin 600) ve proje sahibine bir kez iletilir; hiçbir belgeye yazılmaz.

## 0. Proje sahibinin yapacakları
1. Natro'dan XCloud 1 paketini Ubuntu 24.04 ile al (aylık ya da 3 aylık ödeme); root/SSH ve 1 IPv4
   olduğunu doğrula. Bellek yetmezse paket sonradan büyütülür.
2. Bilgisayarda SSH anahtarı üret (PowerShell): `ssh-keygen -t ed25519 -f $HOME\.ssh\rafskoru_sunucu -C rafskoru-sunucu`
   Açık anahtar `rafskoru_sunucu.pub` dosyasıdır; sunucuya yalnız o verilir.
3. Natro alan adı panelinde DNS kaydı: tür `A`, ad `gonullu`, değer `<sunucu IPv4>`.

## 1. İlk bağlantı ve sertleştirme
```bash
adduser --disabled-password --gecos "" yonetici && usermod -aG sudo yonetici
# yonetici kullanıcısına açık anahtarı koy, sonra:
#   /etc/ssh/sshd_config: PasswordAuthentication no, PermitRootLogin no
apt update && apt -y upgrade && apt -y install unattended-upgrades ufw
ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443/tcp && ufw enable   # 3001 dışarıya KAPALI
# 1 GB bellek kurulumda (npm ci) dar kalabilir: 2 GB yedek bellek (swap) ekle
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab
```

## 2. Node.js (>= 22.5) ve Caddy
Ubuntu 24.04'teki Node sürümü yetersiz; Node resmî kaynaktan (NodeSource ya da nodejs.org),
Caddy kendi resmî apt deposundan kurulur. Hangisinin kullanılacağı kurulum anında onaylanır.

## 3. Program
```bash
adduser --system --group --home /srv/rafskoru rafskoru
```
Kod bilgisayardan kopyalanır (depo özel olduğu için sunucuya GitHub erişimi verilmez):
```bash
# bilgisayarda, depo kökünden:
git archive --format=tar HEAD apps/backend apps/intake | ssh -i ~/.ssh/rafskoru_sunucu yonetici@<IP> "sudo tar -x -C /srv/rafskoru && sudo chown -R rafskoru:rafskoru /srv/rafskoru"
# sunucuda:
cd /srv/rafskoru/apps/backend && sudo -u rafskoru npm ci --include=dev
```
Veri dosyaları (bilgisayardan `scp` ile): `data/off-tr/products.jsonl` (OFF kataloğu, ODbL),
`data/intake/toplama-ihtiyac.json`. `data/intake/volunteers.json` boş `{}` olarak başlar;
gönüllüler yönetici panelinden eklenir. **`INTAKE_VOLUNTEERS_JSON` sunucuda tanımlanmaz**
(tanımlıysa panelden gönüllü eklenemez).

`.env` (izin 600, sahibi rafskoru):
```
NODE_ENV=production
PORT=3001
INTAKE_ADMIN_KEY=<sunucuda üretilir: openssl rand -base64 32>
```

## 4. Hizmetler
```bash
cp deploy/rafskoru-backend.service /etc/systemd/system/ && systemctl daemon-reload
systemctl enable --now rafskoru-backend
cp deploy/Caddyfile /etc/caddy/Caddyfile && systemctl reload caddy
```
Denetim: `https://gonullu.rafskoru.com.tr/intake/` açılır; `http://` → `https://` yönlenir;
`/api/price/...` ve `/api/label-review/...` dışarıdan 404 döner; `:3001` dışarıdan kapalıdır.

## 5. Güncelleme
3. adımdaki `git archive` kopyası + `npm ci --include=dev` + `systemctl restart rafskoru-backend`.
`data/` klasörüne dokunulmaz.

## 6. Bilgisayarla eşitleme ve yedek
Gönüllü kayıtları ve fotoğrafları düzenli olarak bilgisayara çekilir (aynı zamanda yedek);
köprü betiği (`gonullu-parti.mts`) bilgisayarda çalışır. Toplama ihtiyaç listesi
(`toplama-ihtiyac.mts`) her parti oturumundan sonra sunucuya gönderilir. Eşitleme betiği
sunucu kurulunca yazılacak.

## Gizlilik notları (hukuk incelemesine)
- Sunucu Türkiye'de; gönüllü verisi yurt dışına aktarılmaz.
- Caddy erişim günlüğü IP adresi içerir; 10 MB × 5 dosyayla sınırlı tutulur (yaklaşık
  saklama süresi trafiğe bağlı). Süre hukuk incelemesinde netleşecek.
- Uygulama günlüklerinde gönüllü anahtarı ve yönetici anahtarı asla yazılmaz.
