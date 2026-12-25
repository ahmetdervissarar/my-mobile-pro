/**
 * RafSkoru — Intake gönüllü sayfası
 * apps/intake/app.js
 *
 * Sade, framework'süz vanilla JS. Backend bu dizini statik olarak sunar
 * (bkz. apps/backend/src/index.ts). GTIN doğrulaması BURADA tekrarlanmaz —
 * sunucu (GET /lookup) tek doğruluk kaynağıdır (bkz. görev onayı: mevcut
 * GTIN doğrulama kodu yeniden kullanılsın, kopyalanmasın; bu istemci ayrı
 * bir çalışma zamanı olduğundan backend'in TS modülünü import edemez).
 */
(() => {
  'use strict';

  const STORAGE_CODE = 'intake_code';
  const STORAGE_KEY = 'intake_key';
  const SESSION_CHAIN = 'intake_chain';
  const SESSION_CITY = 'intake_city';
  const SESSION_MARKET_OTHER = 'intake_market_other';
  const LOCAL_MARKET_CHAIN_KEY = 'yerel';
  // Yalnız anlık istemci geri bildirimi için — SUNUCUNUN kendi doğrulaması
  // (constants.ts, isValidLocalMarketName) tek doğruluk kaynağıdır; bu
  // istemci o TS modülünü import edemediği için kural burada aynı biçimde
  // (bilerek) tekrarlanır (bkz. dosya başı GTIN yorumu — aynı gerekçe).
  const LOCAL_MARKET_NAME_MAX_LENGTH = 60;
  const LOCAL_MARKET_NAME_PATTERN = /^[\p{L}0-9 .-]+$/u;

  const HEADER_CODE = 'x-intake-volunteer-code';
  const HEADER_KEY = 'x-intake-volunteer-key';

  const MAX_PHOTO_DIMENSION = 1600;
  const JPEG_QUALITY = 0.8;
  const SYNC_INTERVAL_MS = 15_000;

  const SLOT_LABELS = { front: 'Ön yüz', ingredients: 'İçindekiler', nutrition: 'Besin tablosu', barcode: 'Barkod' };

  // ── DOM ────────────────────────────────────────────────────────────────
  const el = (id) => document.getElementById(id);
  const screens = {
    login: el('screen-login'),
    session: el('screen-session'),
    scan: el('screen-scan'),
    result: el('screen-result'),
    password: el('screen-password'),
    account: el('screen-account'),
  };

  function showScreen(name) {
    for (const key of Object.keys(screens)) {
      screens[key].hidden = key !== name;
    }
  }

  // ── Kimlik (localStorage'da hatırlanır) ──────────────────────────────────
  function getSavedCredentials() {
    return { code: localStorage.getItem(STORAGE_CODE) || '', key: localStorage.getItem(STORAGE_KEY) || '' };
  }

  function saveCredentials(code, key) {
    localStorage.setItem(STORAGE_CODE, code);
    localStorage.setItem(STORAGE_KEY, key);
  }

  function clearCredentials() {
    localStorage.removeItem(STORAGE_CODE);
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(STORAGE_REYONLAR);
  }

  // ── Atanmış reyonlar (koordinatör belirler; yalnız yönlendirme, engel değil) ──
  const STORAGE_REYONLAR = 'intake_volunteer_reyonlar';

  // ── Kullanılmış fotoğraf izleri (yalnız bu telefonda) ────────────────────
  // Galeride eski fotoğraflar kaldığında aynı fotoğrafın yanlışlıkla yeni bir ürüne
  // bağlanmasını önlemek için, gönderilen her fotoğrafın İZİ saklanır: içeriğin SHA-256
  // özetinin ilk 16 baytı (fotoğrafın kendisi değil). Hiçbir şey sunucuya gitmez.
  const STORAGE_USED_PHOTOS = 'intake_used_photos';
  const USED_PHOTO_MAX = 3000;
  const USED_PHOTO_DAYS = 120;

  function loadUsedPhotos() {
    try {
      const list = JSON.parse(localStorage.getItem(STORAGE_USED_PHOTOS) || '[]');
      return Array.isArray(list) ? list.filter((e) => e && typeof e.f === 'string' && typeof e.t === 'number') : [];
    } catch {
      return [];
    }
  }

  function rememberUsedPhotos(fingerprints) {
    const unique = [...new Set(fingerprints.filter(Boolean))];
    if (unique.length === 0) return;
    const now = Date.now();
    const cutoff = now - USED_PHOTO_DAYS * 24 * 60 * 60 * 1000;
    const list = loadUsedPhotos().filter((e) => e.t >= cutoff && !unique.includes(e.f));
    for (const f of unique) list.push({ f, t: now });
    try {
      localStorage.setItem(STORAGE_USED_PHOTOS, JSON.stringify(list.slice(-USED_PHOTO_MAX)));
    } catch {
      // Depolama doluysa iz tutulamaz; akış durmaz.
    }
  }

  async function photoFingerprint(file) {
    try {
      if (window.crypto?.subtle) {
        const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
        return `h:${[...new Uint8Array(digest)].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('')}`;
      }
    } catch {
      // aşağıdaki yedeğe düş
    }
    return `n:${file.name}|${file.size}|${file.lastModified}`;
  }

  /**
   * Galeriden seçilen dosya daha önce bir üründe kullanıldıysa sorar. Dönüş: { ok, fp }.
   * ok=false: gönüllü vazgeçti, dosya kullanılmamalı.
   */
  async function checkNotReused(file, fromGallery) {
    const fp = await photoFingerprint(file);
    if (!fromGallery) return { ok: true, fp };
    const used = loadUsedPhotos().find((e) => e.f === fp);
    if (!used) return { ok: true, fp };
    const ok = window.confirm(
      `Bu fotoğrafı ${formatClock(used.t)} tarihinde bir üründe zaten kullandın. Galeride eski fotoğraflar kalmış olabilir.

Yine de bu fotoğraf kullanılsın mı?`,
    );
    return { ok, fp };
  }

  function getAssignedReyonlar() {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_REYONLAR) || '[]');
      return Array.isArray(parsed) ? parsed.filter((r) => typeof r === 'string') : [];
    } catch {
      return [];
    }
  }

  function saveAssignedReyonlar(reyonlar) {
    localStorage.setItem(STORAGE_REYONLAR, JSON.stringify(Array.isArray(reyonlar) ? reyonlar : []));
  }

  /**
   * Bağlantı varsa atanmış reyonları sunucudan tazeler; yoksa son bilineni kullanır.
   * Dönüş: 'must_change' (geçici anahtarla giriliyor), 'invalid' (şifre değişmiş/sıfırlanmış),
   * 'ok' ya da 'offline'.
   */
  async function refreshAssignedReyonlar() {
    try {
      const response = await apiFetch('/auth/ping');
      if (response.status === 401) return 'invalid';
      if (!response.ok) return 'offline';
      const body = await response.json();
      saveAssignedReyonlar(body.reyonlar);
      return body.mustChangePassword ? 'must_change' : 'ok';
    } catch {
      // Çevrimdışı: kayıtlı liste kullanılır.
      return 'offline';
    }
  }

  function reyonLabel(key) {
    return (metaCache?.categories || []).find((c) => c.key === key)?.label ?? key;
  }

  /** Sonuç ekranında kategoriyi atanmış reyona ayarlar ve bilgi/uyarı metnini yazar. */
  function applyAssignedReyon(preselect) {
    const assigned = getAssignedReyonlar();
    const select = el('categorySelect');
    const hint = el('reyonHint');
    if (assigned.length === 0) {
      hint.hidden = true;
      return;
    }
    if (preselect && !assigned.includes(select.value)) select.value = assigned[0];
    const names = assigned.map(reyonLabel).join(', ');
    hint.textContent = assigned.includes(select.value)
      ? `Reyonun: ${names}`
      : `Bu ürün senin reyonunda değil (${names}). Yine de gönderebilirsin; kategoriyi ürünün bulunduğu reyona göre seç.`;
    hint.className = assigned.includes(select.value) ? 'hint' : 'hint warn';
    hint.hidden = false;
  }

  // ── Oturum (market + şehir, sessionStorage'da — sekme kapanınca biter) ───
  function getSession() {
    return {
      chain: sessionStorage.getItem(SESSION_CHAIN) || '',
      marketChainOther: sessionStorage.getItem(SESSION_MARKET_OTHER) || '',
      city: sessionStorage.getItem(SESSION_CITY) || '',
    };
  }

  function saveSession(chain, city, marketChainOther) {
    sessionStorage.setItem(SESSION_CHAIN, chain);
    sessionStorage.setItem(SESSION_CITY, city);
    if (chain === LOCAL_MARKET_CHAIN_KEY) {
      sessionStorage.setItem(SESSION_MARKET_OTHER, marketChainOther || '');
    } else {
      sessionStorage.removeItem(SESSION_MARKET_OTHER);
    }
  }

  function clearSession() {
    sessionStorage.removeItem(SESSION_CHAIN);
    sessionStorage.removeItem(SESSION_CITY);
    sessionStorage.removeItem(SESSION_MARKET_OTHER);
  }

  function isValidLocalMarketName(name) {
    return name.length > 0 && name.length <= LOCAL_MARKET_NAME_MAX_LENGTH && LOCAL_MARKET_NAME_PATTERN.test(name);
  }

  // ── API ────────────────────────────────────────────────────────────────
  async function apiFetch(path, options = {}) {
    const { code, key } = getSavedCredentials();
    const headers = Object.assign({}, options.headers, { [HEADER_CODE]: code, [HEADER_KEY]: key });
    const response = await fetch(`/api/intake${path}`, Object.assign({}, options, { headers }));
    return response;
  }

  // ── IndexedDB kuyruğu ─────────────────────────────────────────────────
  // Her iş (job): { id (auto), barcode, marketChain, marketChainOther, city,
  //   category, clientCreatedAt, requestedSlots: string[], extraSlots: string[] (devam
  //   parçaları, isteğe bağlı), photos: {slot: Blob},
  //   submissionId: string|null, uploadedSlots: string[], lastError: string|null }
  const DB_NAME = 'rafskoru-intake-queue';
  const STORE_NAME = 'jobs';
  let dbPromise = null;

  function openQueueDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id', autoIncrement: true });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return dbPromise;
  }

  async function queueAdd(job) {
    const db = await openQueueDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const req = tx.objectStore(STORE_NAME).add(job);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function queueGetAll() {
    const db = await openQueueDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function queuePut(job) {
    const db = await openQueueDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const req = tx.objectStore(STORE_NAME).put(job);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  async function queueDelete(id) {
    const db = await openQueueDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const req = tx.objectStore(STORE_NAME).delete(id);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  async function updatePendingIndicator() {
    const jobs = await queueGetAll();
    const indicator = el('pendingIndicator');
    if (jobs.length === 0) {
      indicator.hidden = true;
      return;
    }
    indicator.hidden = false;
    indicator.textContent = `Beklemede: ${jobs.length}`;
  }

  // ── Kuyruk senkronizasyonu ────────────────────────────────────────────
  let isSyncing = false;

  async function syncQueue() {
    if (isSyncing || !navigator.onLine) return;
    isSyncing = true;

    try {
      const jobs = await queueGetAll();

      for (const job of jobs) {
        try {
          if (!job.submissionId) {
            const response = await apiFetch('/submissions', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                barcode: job.barcode,
                marketChain: job.marketChain,
                marketChainOther: job.marketChainOther || undefined,
                city: job.city,
                category: job.category,
                clientCreatedAt: job.clientCreatedAt,
              }),
            });

            if (response.status === 201) {
              const body = await response.json();
              job.submissionId = body.submissionId;
              await queuePut(job);
            } else if (response.status === 409) {
              // Zaten toplanmış/tamamlanmış — bu işin yapacak bir şeyi kalmadı.
              await queueDelete(job.id);
              continue;
            } else {
              job.lastError = `submission ${response.status}`;
              await queuePut(job);
              continue;
            }
          }

          let allUploaded = true;
          for (const slot of [...job.requestedSlots, ...(job.extraSlots || [])]) {
            if (job.uploadedSlots.includes(slot)) continue;
            const blob = job.photos[slot];
            if (!blob) {
              allUploaded = false;
              continue;
            }

            const warnList = (job.photoWarnings && job.photoWarnings[slot]) || [];
            const warnQuery = warnList.length ? `?uyari=${encodeURIComponent(warnList.join(','))}` : '';
            const uploadResponse = await apiFetch(`/submissions/${job.submissionId}/photos/${slot}${warnQuery}`, {
              method: 'PUT',
              headers: { 'Content-Type': 'image/jpeg' },
              body: blob,
            });

            if (uploadResponse.ok) {
              job.uploadedSlots.push(slot);
              await queuePut(job);
            } else {
              allUploaded = false;
              job.lastError = `photo ${slot} ${uploadResponse.status}`;
              await queuePut(job);
            }
          }

          if (allUploaded) {
            await queueDelete(job.id);
            void refreshProgress();
          }
        } catch (err) {
          // Ağ hatası — bu iş kuyrukta kalır, bir sonraki denemede tekrar denenir.
          job.lastError = String(err && err.message ? err.message : err);
          await queuePut(job).catch(() => {});
        }
      }
    } finally {
      isSyncing = false;
      await updatePendingIndicator();
    }
  }

  window.addEventListener('online', () => void syncQueue());
  setInterval(() => void syncQueue(), SYNC_INTERVAL_MS);

  // ── İlerleme ───────────────────────────────────────────────────────────
  async function refreshProgress() {
    try {
      const response = await apiFetch('/progress');
      if (!response.ok) return;
      const body = await response.json();
      const badge = el('progressBadge');
      badge.hidden = false;
      badge.textContent = `Bugün sen: ${body.today} ürün · toplam: ${body.totalAll}`;
    } catch {
      // Sessizce geç — ilerleme rozeti isteğe bağlı bir gösterge, akışı bloklamaz.
    }
  }

  // ── Görsel küçültme (uzun kenar 1600px, JPEG ~0.8) ──────────────────────
  function resizeImageFile(file) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);

      img.onload = () => {
        URL.revokeObjectURL(url);
        const scale = Math.min(1, MAX_PHOTO_DIMENSION / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('toBlob failed'))), 'image/jpeg', JPEG_QUALITY);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('image load failed'));
      };
      img.src = url;
    });
  }

  // ── Barkod okuma (tek fotoğraftan, BarcodeDetector varsa) ────────────────
  // Canlı kamera akışı KULLANILMAZ — native kamera uygulaması tek bir
  // fotoğraf çeker, barkod o görüntü üzerinde okunur (bkz. görev onayı:
  // "kamera akışından değil, çekilmiş görüntüden"). Fotoğraf hiçbir zaman
  // ürün fotoğraflarıyla birlikte 'barcode' olarak gönderilir (barkodun hangi ürüne ait olduğunun kanıtı).
  // Yalnız EAN-13/EAN-8 ile sınırlanır (görev onayı, madde 3) — yanlış
  // okuma riskini azaltır; .wasm boyutunu etkilemez (tüm formatlar zaten
  // derlenmiş haldedir, bu yalnız çalışma zamanı bir filtredir).
  const BARCODE_FORMATS = ['ean_13', 'ean_8'];

  // Bazı Android tarayıcılarında (Xiaomi/MIUI tarayıcısı, Google Play hizmetleri eksik
  // cihazlar vb.) window.BarcodeDetector VAR ama hiçbir şey okumuyor. Bu yüzden native
  // dedektöre körü körüne güvenilmez: desteklenen biçimler denetlenir ve native okuyamazsa
  // vendor edilmiş zxing yedeği de denenir. Native sınıf, yedek yüklenmeden ÖNCE saklanır.
  const NativeBarcodeDetector = 'BarcodeDetector' in window ? window.BarcodeDetector : null;
  let zxingBarcodeDetector = null;
  let nativeDetectorUsablePromise = null;

  function hasBarcodeDetectorSupport() {
    return Boolean(NativeBarcodeDetector || zxingBarcodeDetector);
  }

  function nativeDetectorUsable() {
    if (!nativeDetectorUsablePromise) {
      nativeDetectorUsablePromise = (async () => {
        if (!NativeBarcodeDetector || typeof NativeBarcodeDetector.getSupportedFormats !== 'function') return false;
        try {
          const formats = await NativeBarcodeDetector.getSupportedFormats();
          return Array.isArray(formats) && formats.includes('ean_13');
        } catch {
          return false;
        }
      })();
    }
    return nativeDetectorUsablePromise;
  }

  // ── iOS dahil native desteği olmayan tarayıcılar için vendor edilmiş
  // yedek (bkz. apps/intake/vendor/README.md) — CDN'e GİTMEZ, yalnız
  // tembel yüklenir (native destek varsa hiç indirilmez) ve bir kez
  // yüklenir (tekrar tekrar <script> eklenmez).
  let barcodePolyfillReadyPromise = null;

  function loadBarcodeDetectorPolyfill() {
    if (barcodePolyfillReadyPromise) return barcodePolyfillReadyPromise;

    barcodePolyfillReadyPromise = new Promise((resolve, reject) => {
      // Yedek, yalnız window.BarcodeDetector boşsa kendini kurar: native varsa geçici
      // olarak boşaltılır, yedeğin sınıfı alınır, native geri konur.
      if (NativeBarcodeDetector) window.BarcodeDetector = undefined;
      const script = document.createElement('script');
      script.src = 'vendor/barcode-detector.polyfill.js';
      script.onload = () => {
        try {
          zxingBarcodeDetector = window.BarcodeDetector || null;
          if (NativeBarcodeDetector) window.BarcodeDetector = NativeBarcodeDetector;
          if (!zxingBarcodeDetector) throw new Error('barcode_polyfill_not_installed');
          // .wasm'ın varsayılan jsDelivr CDN yolu yerine yerel vendor
          // kopyasından okunmasını sağlar — bu olmadan devam etmek CDN'e
          // istek göndermek demektir, bu yüzden başarısızsa reddedilir.
          window.BarcodeDetectionAPI.setZXingModuleOverrides({
            locateFile: (fileName) => `vendor/${fileName}`,
          });
          resolve();
        } catch (err) {
          reject(err);
        }
      };
      script.onerror = () => {
        if (NativeBarcodeDetector) window.BarcodeDetector = NativeBarcodeDetector;
        reject(new Error('barcode_polyfill_script_failed'));
      };
      document.head.appendChild(script);
    }).then(
      () => true,
      () => false,
    );

    return barcodePolyfillReadyPromise;
  }

  /**
   * Telefon kameraları 12–50 MP fotoğraf üretir; bu boyutta okuyucular yavaşlar ya da
   * başarısız olur. Görüntü birkaç makul boyuta küçültülüp sırayla denenir. Fotoğrafın
   * yönü (EXIF) createImageBitmap ile düzeltilir.
   */
  /** Görüntüyü çözer: önce createImageBitmap, olmazsa (eski iPhone'lar) <img> ile. */
  async function decodeImageFile(file) {
    if (typeof createImageBitmap === 'function') {
      try {
        return await createImageBitmap(file, { imageOrientation: 'from-image' });
      } catch {
        try {
          return await createImageBitmap(file); // seçeneği tanımayan tarayıcılar
        } catch {
          // <img> yoluna düş
        }
      }
    }
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('image_decode_failed'));
        image.src = url;
      });
      return { width: img.naturalWidth, height: img.naturalHeight, source: img };
    } finally {
      // <img> çizildikten sonra bırakılır (aşağıda drawImage senkron)
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    }
  }

  /** Son barkod denemesinin teknik özeti (kişisel veri içermez). */
  let lastBarcodeDiag = {};

  async function barcodeImageCandidates(file) {
    const bitmap = await decodeImageFile(file);
    lastBarcodeDiag.image = `${bitmap.width}×${bitmap.height}`;
    const longEdge = Math.max(bitmap.width, bitmap.height);
    const candidates = [];
    for (const target of [1600, 2600, 1000]) {
      const scale = Math.min(1, target / longEdge);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext('2d').drawImage(bitmap.source || bitmap, 0, 0, canvas.width, canvas.height);
      candidates.push(canvas);
      if (scale === 1) break; // görüntü zaten küçük: tek aday yeter
    }
    if (typeof bitmap.close === 'function') bitmap.close();
    return candidates;
  }

  /** Dönüş: { value, failed } — failed: okuyucu hiç çalışamadı (her denemede hata). */
  async function detectWith(DetectorClass, images, label) {
    let detector;
    try {
      detector = new DetectorClass({ formats: BARCODE_FORMATS });
    } catch (err) {
      lastBarcodeDiag.errors.push(`${label}:${err?.name || 'hata'}`);
      return { value: null, failed: true };
    }
    let errors = 0;
    for (const image of images) {
      try {
        const found = await detector.detect(image);
        if (found.length > 0 && found[0].rawValue) return { value: found[0].rawValue, failed: false };
      } catch (err) {
        errors += 1;
        lastBarcodeDiag.errors.push(`${label}:${err?.name || 'hata'}`);
      }
    }
    return { value: null, failed: errors === images.length };
  }

  /** Dönüş: { value, readerFailed } — readerFailed: hiçbir okuyucu bu telefonda çalışamadı. */
  async function detectBarcodeFromFile(file) {
    lastBarcodeDiag = { paths: [], errors: [] };
    const images = await barcodeImageCandidates(file);
    const outcomes = [];
    if (NativeBarcodeDetector && (await nativeDetectorUsable())) {
      lastBarcodeDiag.paths.push('telefon');
      const result = await detectWith(NativeBarcodeDetector, images, 'telefon');
      if (result.value) return { value: result.value, readerFailed: false };
      outcomes.push(result.failed);
    }
    // Native yok, çalışmıyor ya da okuyamadı: zxing yedeği.
    if ((await loadBarcodeDetectorPolyfill()) && zxingBarcodeDetector) {
      lastBarcodeDiag.paths.push('yedek');
      const result = await detectWith(zxingBarcodeDetector, images, 'yedek');
      if (result.value) return { value: result.value, readerFailed: false };
      outcomes.push(result.failed);
    } else {
      lastBarcodeDiag.errors.push('yedek:yuklenemedi');
      outcomes.push(true);
    }
    return { value: null, readerFailed: outcomes.every(Boolean) };
  }

  function deviceSummary() {
    const ua = navigator.userAgent || '';
    const os = (ua.match(/iPhone OS [\d_]+|iPad; CPU OS [\d_]+|Android [\d.]+/) || ['?'])[0].replace(/_/g, '.');
    // Öncelik sırasıyla: özel tarayıcılar UA'da "Chrome/" da içerdiği için önce onlar aranır.
    const patterns = [/MiuiBrowser\/[\d.]+/, /SamsungBrowser\/[\d.]+/, /HuaweiBrowser\/[\d.]+/, /OPR\/\d+/, /EdgA?\/\d+/,
      /CriOS\/\d+/, /FxiOS\/\d+/, /Firefox\/\d+/, /Chrome\/\d+/, /Version\/[\d.]+.*Safari/];
    const hit = patterns.map((re) => ua.match(re)).find(Boolean);
    const browser = hit ? hit[0].replace(/ Mobile\/\S+/, '') : '?';
    return `${os} · ${browser}`;
  }

  function showBarcodeDiag() {
    const d = lastBarcodeDiag || {};
    const parts = [
      deviceSummary(),
      `okuyucu: ${(d.paths || []).join('+') || 'yok'}`,
      d.image ? `görüntü ${d.image}` : null,
      (d.errors || []).length ? `hata: ${[...new Set(d.errors)].join(', ')}` : null,
    ].filter(Boolean);
    const diag = el('scanDiag');
    diag.textContent = `Teknik bilgi: ${parts.join(' · ')}`;
    diag.hidden = false;
  }

  // Gözle karşılaştırma için 4'erli grupla gösterir (ör. "8690 5650 1755 5").
  function formatBarcodeForDisplay(value) {
    return String(value).replace(/(\d{4})(?=\d)/g, '$1 ');
  }

  // ── Meta (market/şehir/kategori listeleri) ──────────────────────────────
  let metaCache = null;

  async function loadMeta() {
    if (metaCache) return metaCache;
    const response = await fetch('/api/intake/meta');
    metaCache = await response.json();
    return metaCache;
  }

  function fillSelect(selectEl, options) {
    selectEl.innerHTML = '';
    for (const option of options) {
      const optionEl = document.createElement('option');
      optionEl.value = option.key;
      optionEl.textContent = option.label;
      selectEl.appendChild(optionEl);
    }
  }

  // ── Ekran: Giriş ─────────────────────────────────────────────────────────
  function initLoginScreen() {
    const saved = getSavedCredentials();
    if (saved.code) el('loginCode').value = saved.code;

    el('loginSubmit').addEventListener('click', async () => {
      const code = el('loginCode').value.trim();
      const key = el('loginKey').value.trim();
      const errorEl = el('loginError');
      errorEl.hidden = true;

      if (!code || !key) {
        errorEl.textContent = 'Gönüllü kodu ve anahtar gerekli.';
        errorEl.hidden = false;
        return;
      }

      if (!el('loginAck').checked) {
        errorEl.textContent = 'Devam etmek için bilgilendirme metnini ve çalışma kurallarını okuduğunu işaretle.';
        errorEl.hidden = false;
        return;
      }

      try {
        const response = await fetch('/api/intake/auth/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code, key }),
        });

        if (!response.ok) {
          errorEl.textContent = 'Kod veya anahtar hatalı.';
          errorEl.hidden = false;
          return;
        }

        saveCredentials(code, key);
        let mustChange = false;
        try {
          const body = await response.json();
          saveAssignedReyonlar(body.reyonlar);
          mustChange = body.mustChangePassword === true;
        } catch {
          saveAssignedReyonlar([]);
        }
        el('loginKey').value = '';
        if (mustChange) {
          openPasswordScreen(true);
          return;
        }
        await proceedAfterLogin();
      } catch {
        errorEl.textContent = 'Bağlantı kurulamadı, tekrar deneyin.';
        errorEl.hidden = false;
      }
    });
  }

  async function proceedAfterLogin() {
    el('accountBtn').hidden = false;
    void refreshProgress();
    const state = await refreshAssignedReyonlar();
    if (state === 'invalid') {
      // Şifre başka yerde değiştirilmiş ya da koordinatör sıfırlamış.
      clearCredentials();
      el('accountBtn').hidden = true;
      showScreen('login');
      const errorEl = el('loginError');
      errorEl.textContent = 'Şifren değişmiş görünüyor; yeniden giriş yap.';
      errorEl.hidden = false;
      return;
    }
    if (state === 'must_change') {
      openPasswordScreen(true);
      return;
    }
    const session = getSession();
    if (session.chain && session.city) {
      showScreen('scan');
    } else {
      await initSessionScreen();
      showScreen('session');
    }
  }

  // ── Ekran: Oturum (market + şehir) ───────────────────────────────────────
  async function initSessionScreen() {
    const meta = await loadMeta();
    fillSelect(el('sessionChain'), meta.marketChains);
    fillSelect(el('sessionCity'), meta.cities);
    el('localMarketNameWrap').hidden = el('sessionChain').value !== LOCAL_MARKET_CHAIN_KEY;
    el('localMarketName').value = '';
    el('sessionError').hidden = true;
  }

  function bindSessionScreen() {
    el('sessionChain').addEventListener('change', () => {
      el('localMarketNameWrap').hidden = el('sessionChain').value !== LOCAL_MARKET_CHAIN_KEY;
    });

    el('sessionSubmit').addEventListener('click', () => {
      const chain = el('sessionChain').value;
      const city = el('sessionCity').value;
      const errorEl = el('sessionError');
      errorEl.hidden = true;

      let marketChainOther = '';
      if (chain === LOCAL_MARKET_CHAIN_KEY) {
        marketChainOther = el('localMarketName').value.trim();
        if (!isValidLocalMarketName(marketChainOther)) {
          errorEl.textContent =
            'Market adı gerekli — yalnız harf, rakam, boşluk, nokta ve tire, en fazla 60 karakter.';
          errorEl.hidden = false;
          return;
        }
      }

      saveSession(chain, city, marketChainOther);
      renderSessionInfo();
      showScreen('scan');
    });

    el('changeSessionBtn').addEventListener('click', async () => {
      clearSession();
      await initSessionScreen();
      showScreen('session');
    });
  }

  function renderSessionInfo() {
    const session = getSession();
    const { code } = getSavedCredentials();
    const marketLabel = session.chain === LOCAL_MARKET_CHAIN_KEY ? session.marketChainOther : session.chain;
    el('sessionInfoText').textContent = `${code} · ${marketLabel} · ${session.city}`;
  }

  // ── Ekran: Barkod çekme/onay/arama ──────────────────────────────────────
  let barcodeDecodeFailures = 0;
  let pendingBarcode = null;

  function openManualEntry() {
    el('manualEntryWrap').hidden = false;
    el('manualEntryLinkBtn').hidden = true;
  }

  // Elle giriş açıkken bile yeniden çekme adımına dönülebilsin diye
  // captureStep'i her zaman desteğe göre ayarlar; manuel alanın durumuna
  // dokunmaz (zaten açıksa açık kalır).
  function resetScanState() {
    barcodeDecodeFailures = 0;
    pendingBarcode = null;
    el('confirmStep').hidden = true;
    el('scanError').hidden = true;
    el('scanDiag').hidden = true;
    el('barcodeReaderLoading').hidden = true;
    el('manualBarcode').value = '';

    const supported = hasBarcodeDetectorSupport();
    el('captureStep').hidden = !supported;
    if (supported) {
      el('manualEntryWrap').hidden = true;
      // "Barkodu elle gir" her zaman görünür: okunmayan barkodda gönüllü beklemek zorunda kalmasın.
      el('manualEntryLinkBtn').hidden = false;
    }
  }

  // Lookup başarısız olup ekrandan ayrılmadığımızda kullanıcı eylemsiz
  // kalmasın — yeniden çekme adımı geri gösterilir (elle giriş zaten
  // açıksa açık kalır, kapatılmaz).
  function restoreScanActionableUI() {
    el('confirmStep').hidden = true;
    el('captureStep').hidden = !hasBarcodeDetectorSupport();
  }

  // ── Evden yükleme: çekim zamanı ve barkod fotoğrafı ─────────────────────
  // Galeriden seçilen dosyada File.lastModified çoğu Android'de çekim anıdır; iPhone'da
  // seçme anı olabilir. Yalnız makul aralıktaysa (gelecekte değil, son 60 gün) kullanılır.
  const MAX_GALLERY_AGE_MS = 60 * 24 * 60 * 60 * 1000;
  const SAME_PRODUCT_WINDOW_MS = 10 * 60 * 1000;

  function photoTakenAt(file, fromGallery) {
    const now = Date.now();
    if (!fromGallery) return now;
    const t = Number(file.lastModified);
    return Number.isFinite(t) && t <= now + 60_000 && t >= now - MAX_GALLERY_AGE_MS ? Math.min(t, now) : null;
  }

  function formatClock(ms) {
    try {
      return new Date(ms).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  }

  /** Son okunan barkodun fotoğrafı; ürünle birlikte gönderilir. */
  let barcodeCapture = null; // { blob, previewUrl, takenAt, fromGallery, fp }

  function setBarcodeCapture(value) {
    if (barcodeCapture?.previewUrl) URL.revokeObjectURL(barcodeCapture.previewUrl);
    barcodeCapture = value;
  }

  async function handleBarcodePhoto(inputId = 'barcodePhotoInput', fromGallery = false) {
    const input = el(inputId);
    const file = input.files[0];
    input.value = '';
    if (!file) return;

    const errorEl = el('scanError');
    errorEl.hidden = true;
    el('scanDiag').hidden = true;

    const reuse = await checkNotReused(file, fromGallery);
    if (!reuse.ok) {
      errorEl.textContent = 'Bu fotoğraf kullanılmadı. Galeriden bu ürünün barkod fotoğrafını seç.';
      errorEl.hidden = false;
      return;
    }

    // Okuma ilk seferde birkaç saniye sürebilir (yedek okuyucu yüklenir): göster ve düğmeleri kilitle.
    const busy = el('barcodeReaderLoading');
    busy.textContent = 'Barkod okunuyor…';
    busy.hidden = false;
    el('startScanBtn').disabled = true;
    el('startGalleryBtn').disabled = true;

    let readerFailed = false;
    try {
      const result = await detectBarcodeFromFile(file);
      readerFailed = result.readerFailed;
      const rawValue = result.value;
      if (!rawValue) throw new Error('not_detected');

      const blob = await resizeImageFile(file);
      pendingBarcode = rawValue;
      setBarcodeCapture({
        blob,
        previewUrl: URL.createObjectURL(blob),
        takenAt: photoTakenAt(file, fromGallery),
        fromGallery,
        fp: reuse.fp,
      });
      el('confirmBarcodeDisplay').textContent = formatBarcodeForDisplay(rawValue);
      el('captureStep').hidden = true;
      el('confirmStep').hidden = false;
    } catch (err) {
      barcodeDecodeFailures += 1;
      if (err?.message !== 'not_detected') lastBarcodeDiag.errors = [...(lastBarcodeDiag.errors || []), `goruntu:${err?.message || 'hata'}`];
      if (readerFailed || err?.message !== 'not_detected') {
        errorEl.textContent = 'Bu telefonda barkod okuyucu çalışmadı. Barkodu elle yazabilirsin; sorun sürerse alttaki teknik bilgiyi koordinatöre ilet.';
        openManualEntry();
      } else {
        errorEl.textContent = 'Barkod okunamadı — yakından, düz ve iyi ışıkta tekrar çek ya da "Barkodu elle gir"e dokun.';
        if (el('manualEntryWrap').hidden) el('manualEntryLinkBtn').hidden = false;
      }
      errorEl.hidden = false;
      if (barcodeDecodeFailures >= 2 || readerFailed) showBarcodeDiag();
    } finally {
      busy.hidden = true;
      busy.textContent = 'Barkod okuyucu hazırlanıyor…';
      el('startScanBtn').disabled = false;
      el('startGalleryBtn').disabled = false;
    }
  }

  // Native destek varsa anında hazır; yoksa vendor edilmiş yedeği tembel
  // yükler ("Barkod okuyucu hazırlanıyor…" gösterirken) — yalnız YEDEK DE
  // YÜKLENEMEZSE "bu tarayıcıda otomatik okunmuyor" mesajına ve doğrudan
  // açık elle girişe düşer (bkz. görev onayı, madde 5).
  async function initBarcodeCaptureUI() {
    if (NativeBarcodeDetector) {
      el('captureStep').hidden = false;
      // Native okuyamazsa diye yedek arka planda hazırlanır (yalnız küçük betik; okuma
      // dosyası ilk kullanımda iner).
      void loadBarcodeDetectorPolyfill();
      return;
    }

    el('captureStep').hidden = true;
    el('barcodeReaderLoading').hidden = false;

    const ready = await loadBarcodeDetectorPolyfill();

    el('barcodeReaderLoading').hidden = true;
    if (ready) {
      el('captureStep').hidden = false;
    } else {
      el('noScannerHint').hidden = false;
      openManualEntry();
    }
  }

  function bindScanScreen() {
    void initBarcodeCaptureUI();

    el('startScanBtn').addEventListener('click', () => {
      el('barcodePhotoInput').click();
    });

    el('barcodePhotoInput').addEventListener('change', () => void handleBarcodePhoto('barcodePhotoInput', false));

    el('startGalleryBtn').addEventListener('click', () => {
      el('barcodeGalleryInput').click();
    });
    el('barcodeGalleryInput').addEventListener('change', () => void handleBarcodePhoto('barcodeGalleryInput', true));

    el('confirmYesBtn').addEventListener('click', () => {
      if (!pendingBarcode) return;
      const barcode = pendingBarcode;
      pendingBarcode = null;
      el('confirmStep').hidden = true;
      void lookupBarcode(barcode);
    });

    el('confirmRetryBtn').addEventListener('click', () => {
      pendingBarcode = null;
      el('confirmStep').hidden = true;
      el('captureStep').hidden = !hasBarcodeDetectorSupport();
    });

    el('manualEntryLinkBtn').addEventListener('click', () => openManualEntry());

    el('manualLookupBtn').addEventListener('click', () => {
      const barcode = el('manualBarcode').value.trim();
      setBarcodeCapture(null);
      if (barcode) void lookupBarcode(barcode);
    });

    el('backToScanBtn').addEventListener('click', () => {
      showScreen('scan');
      resetScanState();
    });

    // Sonuç ekranındaki ürün elindeki ürün değilse: barkodu düzeltmek için elle giriş,
    // yanlış barkod kutuda hazır gelir; önceki barkod fotoğrafı unutulur.
    el('wrongProductBtn').addEventListener('click', () => {
      const previous = currentLookup?.barcode || '';
      setBarcodeCapture(null);
      showScreen('scan');
      resetScanState();
      openManualEntry();
      const input = el('manualBarcode');
      input.value = previous;
      const errorEl = el('scanError');
      errorEl.textContent = 'Barkodu paketteki numarayla karşılaştırıp düzelt ve "Ara"ya bas. Ya da barkodu yeniden çek.';
      errorEl.hidden = false;
      input.focus();
    });
  }

  let currentLookup = null; // { barcode, status, neededSlots, ... }

  async function lookupBarcode(barcode) {
    const errorEl = el('scanError');
    errorEl.hidden = true;

    try {
      const response = await apiFetch(`/lookup?barcode=${encodeURIComponent(barcode)}`);
      const body = await response.json();

      if (!response.ok) {
        errorEl.textContent =
          body.error === 'invalid_gtin' ? 'Geçersiz barkod (sağlama toplamı tutmuyor).' : 'Barkod aranamadı.';
        errorEl.hidden = false;
        restoreScanActionableUI();
        return;
      }

      currentLookup = Object.assign({ barcode }, body);
      renderResultScreen();
      showScreen('result');
    } catch {
      errorEl.textContent = 'Bağlantı kurulamadı, tekrar deneyin.';
      errorEl.hidden = false;
      restoreScanActionableUI();
    }
  }

  // ── Ekran: Sonuç + fotoğraf toplama ─────────────────────────────────────
  const capturedPhotos = {}; // slot -> { blob, previewUrl }

  function renderResultScreen() {
    const statusEl = el('resultStatus');
    const captureForm = el('captureForm');
    statusEl.className = `result-status ${currentLookup.status}`;
    renderProductCard();

    if (currentLookup.status === 'duplicate') {
      const date = currentLookup.collectedAt ? new Date(currentLookup.collectedAt).toLocaleString('tr-TR') : '?';
      statusEl.textContent = `Bu barkod zaten toplandı — ${date}, ${currentLookup.volunteerCode || '?'}`;
      captureForm.hidden = true;
      return;
    }

    if (currentLookup.status === 'complete') {
      statusEl.textContent = 'Katalogda var, verisi tam — fotoğraf gerekmiyor.';
      captureForm.hidden = true;
      return;
    }

    if (currentLookup.status === 'pending_review') {
      statusEl.textContent = 'Bu ürünün etiketi okundu, onay bekliyor — fotoğraf gerekmiyor. Sıradaki ürüne geç.';
      captureForm.hidden = true;
      return;
    }

    // Ürün adı ve markası yukarıdaki ürün kartında gösterilir; burada tekrar edilmez.
    if (currentLookup.needReason === 'teyit') {
      const note = currentLookup.note ? ` Not: ${currentLookup.note}` : '';
      statusEl.textContent = `Yeniden çekim gerekiyor — ${currentLookup.neededSlots.length} fotoğraf çek.${note}`;
    } else {
      statusEl.textContent =
        currentLookup.status === 'new'
          ? 'Yeni ürün — 3 fotoğraf gerekiyor.'
          : `Katalogda var ama eksik — ${currentLookup.neededSlots.length} fotoğraf gerekiyor.`;
    }

    captureForm.hidden = false;
    applyAssignedReyon(true);
    for (const key of Object.keys(capturedPhotos)) {
      if (capturedPhotos[key]?.previewUrl) URL.revokeObjectURL(capturedPhotos[key].previewUrl);
      delete capturedPhotos[key];
    }
    const thumbWrap = el('barcodeThumbWrap');
    if (barcodeCapture) {
      el('barcodeThumb').src = barcodeCapture.previewUrl;
      thumbWrap.hidden = false;
    } else {
      thumbWrap.hidden = true;
      el('barcodeThumb').removeAttribute('src'); // önceki ürünün resmi kalmasın
    }
    el('timeWarningAck').checked = false;
    // Adı bilinmeyen üründe yanlış barkod ancak numaradan anlaşılır: göndermeden önce
    // gönüllü numarayı paketle karşılaştırdığını işaretler.
    el('barcodeCheckAck').checked = false;
    el('barcodeCheckRow').hidden = hasKnownIdentity();
    // Barkod elle yazıldıysa okunmuş bir barkod fotoğrafı yoktur: ayrıca istenir.
    renderSlots(barcodeCapture ? currentLookup.neededSlots : ['barcode', ...currentLookup.neededSlots]);
    updateTimeWarning();
    updateSubmitButtonState();
  }

  function hasKnownIdentity() {
    return Boolean((currentLookup.productName || '').trim() || (currentLookup.brand || '').trim());
  }

  // Ürün kartı: barkod numarası ve sistemdeki marka/ad. Ad yoksa "bilinmiyor" denir;
  // hiçbir zaman tahmin edilmez.
  function renderProductCard() {
    el('productCardBarcode').textContent = currentLookup.barcode;
    const name = (currentLookup.productName || '').trim();
    const brand = (currentLookup.brand || '').trim();
    const nameEl = el('productCardName');
    if (name || brand) {
      nameEl.textContent = [brand, name].filter(Boolean).join(' — ');
      nameEl.classList.remove('unknown');
      // Ad katalogdan değil, veri paketlerindeki doğrulanmamış listeden geliyorsa açıkça söylenir.
      el('productCardHint').textContent = currentLookup.nameUnverified
        ? 'Bu ad doğrulanmamış bir listeden geliyor. Elindeki ürün bu değilse barkodu paketteki numarayla karşılaştır.'
        : 'Elindeki ürün bu değilse barkod yanlış okunmuş ya da yazılmış olabilir.';
    } else {
      nameEl.textContent = 'Ürün adı bilinmiyor (sistemde yok)';
      nameEl.classList.add('unknown');
      el('productCardHint').textContent =
        'Adı olmadığı için yanlış barkodu ancak numaradan anlayabilirsin: numarayı paketteki numarayla rakam rakam karşılaştır.';
    }
  }

  // Uzun içindekiler / besin tablosu: aynı metnin 2. ve 3. parçası (isteğe bağlı).
  const CONTINUATION_SLOTS = { ingredients: ['ingredients_2', 'ingredients_3'], nutrition: ['nutrition_2', 'nutrition_3'] };

  function slotBase(slot) {
    return String(slot).split('_')[0];
  }

  function slotLabel(slot) {
    const [base, part] = String(slot).split('_');
    const name = SLOT_LABELS[base] || base;
    return part ? `${name} — devamı (${part}. fotoğraf)` : name;
  }

  /** Bu ürün için seçilmiş bütün fotoğraf yuvaları: istenen bölümler + onların devam parçaları, sırayla. */
  function capturedSlotsInOrder() {
    const order = ['barcode']; // yalnız barkod elle yazıldıysa doludur
    for (const slot of currentLookup?.neededSlots || []) {
      order.push(slot);
      for (const extra of CONTINUATION_SLOTS[slot] || []) order.push(extra);
    }
    return order.filter((slot) => capturedPhotos[slot]);
  }

  // ── Fotoğraf ön testi (telefonda; içerik okunmaz, yalnız piksel ölçümü) ─────
  // Eşikler gönüllülerin gerçek 264 fotoğrafında ölçülerek seçildi (2026-12-13): iyi
  // fotoğraflarda uyarı çıkmasın diye temkinli. Uyarı engel değildir; gönüllü kontrol
  // ettiğini işaretleyip gönderebilir, sunucuda "uyarı ile gönderildi" diye işaretlenir.
  const QUALITY_BLUR_P95 = 50;
  const QUALITY_DARK_MEAN = 50;
  const QUALITY_GLARE_PCT = 8;
  const QUALITY_MIN_LONG_EDGE = 900;
  const QUALITY_MESSAGES = {
    bulanik: 'Fotoğraf bulanık görünüyor; yazılar okunmayabilir. Yeniden çekmeni öneririz.',
    karanlik: 'Fotoğraf çok karanlık.',
    parlama: 'Parlama var; yazının bir kısmı görünmüyor olabilir. Açıyı biraz değiştir.',
    kucuk: 'Fotoğraf çok küçük (ekran görüntüsü olabilir).',
  };
  // İçindekiler ve besin tablosu: gönüllü fotoğrafa bakıp tamamının göründüğünü işaretler.
  const COMPLETENESS_TEXT = {
    ingredients: 'Listenin başı ve sonu görünüyor (alerjen / "içerebilir" cümlesi dahil). Sığmadıysa "Devamını ekle".',
    nutrition: 'Tablonun bütün satırları ve sayıları görünüyor. Sığmadıysa "Devamını ekle".',
  };

  async function assessPhotoQuality(blob) {
    try {
      const image = await decodeImageFile(blob);
      const longEdge = Math.max(image.width, image.height);
      const scale = Math.min(1, 1000 / longEdge);
      const w = Math.max(1, Math.round(image.width * scale));
      const h = Math.max(1, Math.round(image.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(image.source || image, 0, 0, w, h);
      if (typeof image.close === 'function') image.close();
      const data = ctx.getImageData(0, 0, w, h).data;
      const gray = new Float32Array(w * h);
      let sum = 0;
      let glare = 0;
      for (let i = 0; i < w * h; i += 1) {
        const v = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
        gray[i] = v;
        sum += v;
        if (v >= 250) glare += 1;
      }
      // Netlik: 16×16 karonun Laplace varyansı; metin bölgeleri keskinse üst %5 yüksek olur.
      const T = 16;
      const tw = Math.floor(w / T);
      const th = Math.floor(h / T);
      const tiles = [];
      for (let ty = 0; ty < T; ty += 1) {
        for (let tx = 0; tx < T; tx += 1) {
          let s1 = 0;
          let s2 = 0;
          let k = 0;
          for (let y = Math.max(1, ty * th); y < Math.min(h - 1, (ty + 1) * th); y += 1) {
            for (let x = Math.max(1, tx * tw); x < Math.min(w - 1, (tx + 1) * tw); x += 1) {
              const i = y * w + x;
              const lap = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - w] - gray[i + w];
              s1 += lap;
              s2 += lap * lap;
              k += 1;
            }
          }
          if (k) {
            const m = s1 / k;
            tiles.push(s2 / k - m * m);
          }
        }
      }
      tiles.sort((a, b) => a - b);
      const sharpness = tiles.length ? tiles[Math.floor(tiles.length * 0.95)] : 0;
      const issues = [];
      if (sharpness < QUALITY_BLUR_P95) issues.push('bulanik');
      if (sum / (w * h) < QUALITY_DARK_MEAN) issues.push('karanlik');
      if ((100 * glare) / (w * h) > QUALITY_GLARE_PCT) issues.push('parlama');
      if (longEdge < QUALITY_MIN_LONG_EDGE) issues.push('kucuk');
      return issues;
    } catch {
      return []; // Ölçülemezse uyarı yok; akış durmaz.
    }
  }

  /** 12 haneli UPC-A ile başına 0 eklenmiş 13 haneli yazımı aynı barkoddur. */
  function sameBarcodeNumber(a, b) {
    const norm = (v) => String(v).replace(/\D/g, '').replace(/^0+/, '');
    return norm(a) === norm(b);
  }

  function buildSlotCard(slot, { removable = false, onRemove = null } = {}) {
    const card = document.createElement('div');
    card.className = 'slot-card';
    card.dataset.slotCard = slot;
    const partHint = slot.includes('_')
      ? '<p class="hint part-hint">Önceki fotoğrafın son satırı bu karede de görünsün; okuyucu iki kareyi böyle birleştirir.</p>'
      : '';
    card.innerHTML = `
      <div class="slot-title">
        <span>${slotLabel(slot)}</span>
        <span class="slot-status pending" data-slot-status="${slot}">bekliyor</span>
      </div>
      ${partHint}
      <p class="slot-when" data-slot-when="${slot}" hidden></p>
      <div class="quality-warn" data-quality="${slot}" hidden>
        <ul data-quality-list="${slot}"></ul>
        <label class="ack-row"><input type="checkbox" data-quality-ack="${slot}" /><span>Kontrol ettim, yazılar okunuyor.</span></label>
      </div>
      ${
        COMPLETENESS_TEXT[slot]
          ? `<label class="ack-row completeness" data-complete-wrap="${slot}" hidden><input type="checkbox" data-complete-ack="${slot}" /><span>${COMPLETENESS_TEXT[slot]}</span></label>`
          : ''
      }
      <input type="file" accept="image/*" capture="environment" data-slot-input="${slot}" />
      <input type="file" accept="image/*" data-slot-gallery="${slot}" />
      <div class="slot-btns">
        <button type="button" class="secondary slot-capture-btn" data-slot-btn="${slot}">Fotoğraf çek</button>
        <button type="button" class="secondary slot-capture-btn" data-slot-gallery-btn="${slot}">Galeriden seç</button>
      </div>
      ${removable ? `<button type="button" class="link part-remove" data-slot-remove="${slot}">Bu devam fotoğrafını kaldır</button>` : ''}
    `;

    const input = card.querySelector(`[data-slot-input="${slot}"]`);
    const galleryInput = card.querySelector(`[data-slot-gallery="${slot}"]`);
    card.querySelectorAll('input[type="checkbox"]').forEach((box) => box.addEventListener('change', () => updateSubmitButtonState()));
    card.querySelector(`[data-slot-btn="${slot}"]`).addEventListener('click', () => input.click());
    card.querySelector(`[data-slot-gallery-btn="${slot}"]`).addEventListener('click', () => galleryInput.click());
    if (removable) {
      card.querySelector(`[data-slot-remove="${slot}"]`).addEventListener('click', () => {
        if (capturedPhotos[slot]?.previewUrl) URL.revokeObjectURL(capturedPhotos[slot].previewUrl);
        delete capturedPhotos[slot];
        card.remove();
        if (onRemove) onRemove();
        updateTimeWarning();
        updateSubmitButtonState();
      });
    }

    const onPicked = async (sourceInput, fromGallery) => {
      const file = sourceInput.files[0];
      sourceInput.value = '';
      if (!file) return;

      const statusBadge = card.querySelector(`[data-slot-status="${slot}"]`);
      statusBadge.textContent = 'işleniyor...';

      const reuse = await checkNotReused(file, fromGallery);
      if (!reuse.ok) {
        statusBadge.textContent = capturedPhotos[slot] ? (capturedPhotos[slot].fromGallery ? 'seçildi' : 'çekildi') : 'bekliyor';
        statusBadge.className = `slot-status ${capturedPhotos[slot] ? 'captured' : 'pending'}`;
        return;
      }

      try {
        if (slot === 'barcode') {
          // Elle yazılan numara fotoğraftakiyle çelişiyorsa gönderilmez; okunamıyorsa fotoğraf yine alınır.
          const { value } = await detectBarcodeFromFile(file);
          if (value && !sameBarcodeNumber(value, currentLookup.barcode)) {
            if (capturedPhotos.barcode?.previewUrl) URL.revokeObjectURL(capturedPhotos.barcode.previewUrl);
            delete capturedPhotos.barcode;
            card.querySelector('img.slot-preview')?.remove();
            statusBadge.textContent = `farklı barkod: ${value}`;
            statusBadge.className = 'slot-status error';
            updateTimeWarning();
            updateSubmitButtonState();
            return;
          }
        }
        const blob = await resizeImageFile(file);
        if (capturedPhotos[slot]?.previewUrl) URL.revokeObjectURL(capturedPhotos[slot].previewUrl);
        const warnings = await assessPhotoQuality(blob);
        capturedPhotos[slot] = {
          blob,
          previewUrl: URL.createObjectURL(blob),
          takenAt: photoTakenAt(file, fromGallery),
          fromGallery,
          fp: reuse.fp,
          warnings,
        };
        // Yeni fotoğrafta önceki onaylar geçersiz.
        const warnBox = card.querySelector(`[data-quality="${slot}"]`);
        card.querySelector(`[data-quality-ack="${slot}"]`).checked = false;
        card.querySelector(`[data-quality-list="${slot}"]`).innerHTML = warnings
          .map((w) => `<li>⚠ ${QUALITY_MESSAGES[w]}</li>`)
          .join('');
        warnBox.hidden = warnings.length === 0;
        const completeWrap = card.querySelector(`[data-complete-wrap="${slot}"]`);
        if (completeWrap) {
          completeWrap.hidden = false;
          card.querySelector(`[data-complete-ack="${slot}"]`).checked = false;
        }
        const when = card.querySelector(`[data-slot-when="${slot}"]`);
        when.hidden = !(fromGallery && capturedPhotos[slot].takenAt);
        if (!when.hidden) when.textContent = `Çekim: ${formatClock(capturedPhotos[slot].takenAt)}`;

        let preview = card.querySelector('img.slot-preview');
        if (!preview) {
          preview = document.createElement('img');
          preview.className = 'slot-preview';
          card.insertBefore(preview, card.firstChild);
        }
        preview.src = capturedPhotos[slot].previewUrl;

        statusBadge.textContent = fromGallery ? 'seçildi' : 'çekildi';
        statusBadge.className = 'slot-status captured';
        card.querySelector(`[data-slot-btn="${slot}"]`).textContent = 'Yeniden çek';
        card.querySelector(`[data-slot-gallery-btn="${slot}"]`).textContent = 'Başka seç';
        card.dispatchEvent(new CustomEvent('slot-captured', { bubbles: true }));
      } catch {
        statusBadge.textContent = 'hata — tekrar dene';
        statusBadge.className = 'slot-status error';
      }

      updateTimeWarning();
      updateSubmitButtonState();
    };
    input.addEventListener('change', () => void onPicked(input, false));
    galleryInput.addEventListener('change', () => void onPicked(galleryInput, true));
    return card;
  }

  function renderSlots(slots) {
    const wrap = el('slotsWrap');
    wrap.innerHTML = '';

    for (const slot of slots) {
      const card = buildSlotCard(slot);
      wrap.appendChild(card);

      const extras = CONTINUATION_SLOTS[slot];
      if (!extras) continue;

      // Devam parçaları: ilk fotoğraf seçildikten sonra "Devamını ekle" görünür; en fazla 3 fotoğraf.
      const parts = document.createElement('div');
      parts.className = 'slot-parts';
      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'part-add';
      addBtn.textContent = '+ Devamını ekle (yazı tek kareye sığmadıysa)';
      addBtn.hidden = true;
      wrap.appendChild(parts);
      wrap.appendChild(addBtn);

      const refresh = () => {
        const present = extras.filter((extra) => parts.querySelector(`[data-slot-card="${extra}"]`));
        addBtn.hidden = !capturedPhotos[slot] || present.length >= extras.length;
        // Yalnız son devam parçası kaldırılabilir (sıra bozulmasın).
        parts.querySelectorAll('.part-remove').forEach((btn, index, all) => {
          btn.hidden = index !== all.length - 1;
        });
      };
      card.addEventListener('slot-captured', refresh);
      addBtn.addEventListener('click', () => {
        const next = extras.find((extra) => !parts.querySelector(`[data-slot-card="${extra}"]`));
        if (!next) return;
        parts.appendChild(buildSlotCard(next, { removable: true, onRemove: refresh }));
        refresh();
      });
    }
  }

  /**
   * Barkod ve ürün fotoğrafları arasında 10 dakikadan fazla fark varsa (zamanı bilinenler
   * arasında) farklı ürünlere ait olabilir: uyarı gösterilir, onay kutusu işaretlenmeden
   * gönderilemez. Zamanı bilinmeyen (iPhone galerisi) fotoğraflar karşılaştırmaya girmez.
   */
  function photoTimes() {
    const times = [];
    if (barcodeCapture?.takenAt) times.push(barcodeCapture.takenAt);
    for (const slot of capturedSlotsInOrder()) {
      if (capturedPhotos[slot]?.takenAt) times.push(capturedPhotos[slot].takenAt);
    }
    return times;
  }

  function timeSpreadMs() {
    const times = photoTimes();
    return times.length < 2 ? 0 : Math.max(...times) - Math.min(...times);
  }

  function updateTimeWarning() {
    const spread = timeSpreadMs();
    const box = el('timeWarning');
    if (spread > SAME_PRODUCT_WINDOW_MS) {
      const minutes = Math.round(spread / 60000);
      const span = minutes >= 120 ? `${Math.round(minutes / 60)} saat` : `${minutes} dakika`;
      el('timeWarningText').textContent =
        `Bu fotoğraflar arasında ${span} fark var. Hepsi aynı ürüne mi ait? Emin değilsen barkodu ve fotoğrafları yeniden seç.`;
      box.hidden = false;
    } else {
      box.hidden = true;
      el('timeWarningAck').checked = false;
    }
  }

  function updateSubmitButtonState() {
    const allCaptured =
      currentLookup.neededSlots.every((slot) => capturedPhotos[slot]) && Boolean(barcodeCapture || capturedPhotos.barcode);
    const timeOk = el('timeWarning').hidden || el('timeWarningAck').checked;
    const barcodeOk = el('barcodeCheckRow').hidden || el('barcodeCheckAck').checked;
    // Uyarılı her fotoğraf için "kontrol ettim"; içindekiler/besin tablosu için "tamamı görünüyor".
    const wrap = el('slotsWrap');
    const qualityOk = capturedSlotsInOrder().every((slot) => {
      if (!capturedPhotos[slot]?.warnings?.length) return true;
      return wrap.querySelector(`[data-quality-ack="${slot}"]`)?.checked === true;
    });
    const completeOk = currentLookup.neededSlots.every((slot) => {
      const box = wrap.querySelector(`[data-complete-ack="${slot}"]`);
      return !box || !capturedPhotos[slot] || box.checked;
    });
    el('submitProductBtn').disabled =
      !allCaptured || currentLookup.neededSlots.length === 0 || !timeOk || !barcodeOk || !qualityOk || !completeOk;
  }

  async function submitProduct() {
    const errorEl = el('submitError');
    const successEl = el('submitSuccess');
    errorEl.hidden = true;
    successEl.hidden = true;

    const session = getSession();
    const category = el('categorySelect').value;
    const photos = {};
    const ordered = capturedSlotsInOrder();
    for (const slot of ordered) photos[slot] = capturedPhotos[slot].blob;
    // Devam parçaları (ingredients_2 vb.) isteğe bağlıdır; istenen bölümlerden sonra gönderilir.
    const extraSlots = ordered.filter((slot) => !currentLookup.neededSlots.includes(slot));
    // Okunmuş barkodun fotoğrafı da gider: ürün fotoğraflarında barkod çoğu zaman görünmüyor.
    if (barcodeCapture?.blob && !photos.barcode) {
      photos.barcode = barcodeCapture.blob;
      extraSlots.push('barcode');
    }
    const photoWarnings = {};
    for (const slot of ordered) if (capturedPhotos[slot].warnings?.length) photoWarnings[slot] = capturedPhotos[slot].warnings;

    const job = {
      barcode: currentLookup.barcode,
      marketChain: session.chain,
      marketChainOther: session.chain === LOCAL_MARKET_CHAIN_KEY ? session.marketChainOther : '',
      city: session.city,
      category,
      // Evden yüklemede gözlem zamanı, bilinen en erken çekim anıdır (galeri); yoksa şimdi.
      clientCreatedAt: new Date(Math.min(Date.now(), ...photoTimes())).toISOString(),
      requestedSlots: currentLookup.neededSlots,
      extraSlots,
      photoWarnings,
      photos,
      submissionId: null,
      uploadedSlots: [],
      lastError: null,
    };

    await queueAdd(job);
    rememberUsedPhotos([barcodeCapture?.fp, ...ordered.map((slot) => capturedPhotos[slot]?.fp)]);
    await updatePendingIndicator();
    successEl.textContent = 'Kuyruğa eklendi — bağlantı varsa birazdan gönderilecek.';
    successEl.hidden = false;

    void syncQueue();

    setBarcodeCapture(null);
    setTimeout(() => {
      showScreen('scan');
      resetScanState();
    }, 1200);
  }

  function bindResultScreen() {
    el('submitProductBtn').addEventListener('click', () => void submitProduct());
    el('timeWarningAck').addEventListener('change', () => updateSubmitButtonState());
    el('barcodeCheckAck').addEventListener('change', () => updateSubmitButtonState());
    el('categorySelect').addEventListener('change', () => applyAssignedReyon(false));
  }

  // ── Ekran: Şifre belirleme / değiştirme ─────────────────────────────────
  let passwordForced = false;

  const WEAK_PASSWORD_MESSAGES = {
    too_short: 'Şifre en az 8 karakter olmalı.',
    too_long: 'Şifre çok uzun (en fazla 128 karakter).',
    same_as_current: 'Yeni şifre mevcut şifreyle aynı olamaz.',
    contains_code: 'Şifre gönüllü kodunu içermemeli.',
  };

  function openPasswordScreen(forced) {
    passwordForced = forced;
    el('passwordTitle').textContent = forced ? 'Kendi şifreni belirle' : 'Şifremi değiştir';
    el('passwordIntro').hidden = !forced;
    el('currentPasswordWrap').hidden = forced;
    el('passwordBackBtn').hidden = forced;
    el('accountBtn').hidden = forced;
    for (const id of ['currentPassword', 'newPassword', 'newPasswordRepeat']) el(id).value = '';
    el('passwordError').hidden = true;
    showScreen('password');
  }

  function bindPasswordScreen() {
    el('passwordBackBtn').addEventListener('click', () => void openAccount());
    el('passwordSubmit').addEventListener('click', async () => {
      const errorEl = el('passwordError');
      errorEl.hidden = true;
      const { code, key } = getSavedCredentials();
      // Zorunlu ilk değişimde mevcut şifre, girişte yazılan geçici anahtardır.
      const current = passwordForced ? key : el('currentPassword').value;
      const next = el('newPassword').value;
      const repeat = el('newPasswordRepeat').value;

      const fail = (message) => {
        errorEl.textContent = message;
        errorEl.hidden = false;
      };
      if (!passwordForced && !current) return fail('Mevcut şifreni yaz.');
      if (next !== repeat) return fail('Yeni şifreler birbirini tutmuyor.');
      if (next.length < 8) return fail(WEAK_PASSWORD_MESSAGES.too_short);
      if (next.toLocaleLowerCase('tr-TR').includes(code.toLocaleLowerCase('tr-TR'))) return fail(WEAK_PASSWORD_MESSAGES.contains_code);

      try {
        const response = await apiFetch('/account/password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ currentPassword: current, newPassword: next }),
        });
        if (response.ok) {
          saveCredentials(code, next);
          for (const id of ['currentPassword', 'newPassword', 'newPasswordRepeat']) el(id).value = '';
          if (passwordForced) {
            passwordForced = false;
            await proceedAfterLogin();
          } else {
            await openAccount('Şifren değiştirildi.');
          }
          return;
        }
        const body = await response.json().catch(() => ({}));
        if (body.error === 'weak_password') return fail(WEAK_PASSWORD_MESSAGES[body.reason] || 'Şifre kurala uymuyor.');
        if (body.error === 'wrong_current_password') return fail('Mevcut şifre hatalı.');
        if (response.status === 429) return fail('Çok fazla deneme yapıldı; bir dakika sonra tekrar dene.');
        if (response.status === 401) return fail('Oturumun geçersiz; çıkış yapıp yeniden gir.');
        fail('Şifre kaydedilemedi, tekrar dene.');
      } catch {
        fail('Bağlantı kurulamadı. Şifre değiştirmek için internet gerekli.');
      }
    });
  }

  // ── Ekran: Hesabım ────────────────────────────────────────────────────
  const STATE_LABELS = { complete: 'Tamamlandı', missing_photos: 'Eksik fotoğraf', abandoned: 'Yeniden açıldı' };

  function formatDateTime(iso) {
    try {
      return new Date(iso).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    } catch {
      return iso;
    }
  }

  async function openAccount(notice) {
    const { code } = getSavedCredentials();
    el('accountCode').textContent = code;
    const reyonlar = getAssignedReyonlar();
    el('accountReyon').textContent = reyonlar.length ? `Reyon: ${reyonlar.map(reyonLabel).join(', ')}` : 'Reyon atanmamış';
    for (const id of ['statToday', 'statWeek', 'statTotal']) el(id).textContent = '–';
    const list = el('accountList');
    list.textContent = '';
    const info = el('accountListInfo');
    info.textContent = notice || 'Yükleniyor…';
    showScreen('account');

    try {
      const response = await apiFetch('/account/submissions');
      if (!response.ok) {
        info.textContent = response.status === 401 ? 'Oturumun geçersiz; çıkış yapıp yeniden gir.' : 'Liste alınamadı.';
        return;
      }
      const body = await response.json();
      el('statToday').textContent = String(body.today);
      el('statWeek').textContent = String(body.week);
      el('statTotal').textContent = String(body.total);
      const pending = (await queueGetAll()).length;
      const pendingNote = pending ? ` Telefonda gönderilmeyi bekleyen ${pending} ürün var; bağlantı gelince eklenecek.` : '';
      info.textContent =
        (notice ? `${notice} ` : '') +
        (body.submissions.length ? `Son ${body.submissions.length} kayıt.` : 'Henüz gönderdiğin ürün yok.') +
        pendingNote;
      for (const item of body.submissions) {
        const li = document.createElement('li');
        const name = document.createElement('div');
        name.className = 'name';
        name.textContent = item.productName || 'Adı bilinmeyen ürün';
        const meta = document.createElement('div');
        meta.className = 'meta';
        meta.textContent = `${formatBarcodeForDisplay(item.barcode)} · ${formatDateTime(item.createdAt)} · ${reyonLabel(item.category)}`;
        const tag = document.createElement('span');
        tag.className = `state-tag ${item.state}`;
        tag.textContent =
          item.state === 'missing_photos'
            ? `${STATE_LABELS.missing_photos}: ${item.missingSlots.map((slot) => SLOT_LABELS[slot] || slot).join(', ')}`
            : STATE_LABELS[item.state] || item.state;
        li.append(name, meta, tag);
        list.append(li);
      }
    } catch {
      info.textContent = 'Bağlantı yok; liste bağlantı gelince görünür.';
    }
  }

  async function logout() {
    const pending = (await queueGetAll()).length;
    if (pending > 0) {
      const ok = window.confirm(
        `Telefonda henüz gönderilmemiş ${pending} ürün var. Çıkış yaparsan bunlar gönderilemez. Yine de çıkılsın mı?`,
      );
      if (!ok) return;
    }
    clearCredentials();
    clearSession();
    el('accountBtn').hidden = true;
    el('progressBadge').hidden = true;
    el('loginCode').value = '';
    el('loginKey').value = '';
    el('loginAck').checked = false;
    el('loginError').hidden = true;
    showScreen('login');
  }

  function bindAccountScreen() {
    el('accountBtn').addEventListener('click', () => void openAccount());
    el('accountBackBtn').addEventListener('click', async () => {
      const session = getSession();
      if (session.chain && session.city) {
        renderSessionInfo();
        showScreen('scan');
      } else {
        await initSessionScreen();
        showScreen('session');
      }
    });
    el('changePasswordBtn').addEventListener('click', () => openPasswordScreen(false));
    el('logoutBtn').addEventListener('click', () => void logout());
  }

  // ── Başlangıç ─────────────────────────────────────────────────────────
  async function init() {
    initLoginScreen();
    bindSessionScreen();
    bindScanScreen();
    bindResultScreen();
    bindPasswordScreen();
    bindAccountScreen();

    const meta = await loadMeta();
    fillSelect(el('categorySelect'), meta.categories);

    await updatePendingIndicator();
    void syncQueue();

    const { code, key } = getSavedCredentials();
    if (code && key) {
      renderSessionInfo();
      await proceedAfterLogin();
    } else {
      showScreen('login');
    }
  }

  document.addEventListener('DOMContentLoaded', () => void init());
})();
