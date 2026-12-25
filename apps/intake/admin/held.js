/**
 * RafSkoru — Yönetici paneli: Bekleyenler sekmesi (ADR-012)
 * apps/intake/admin/held.js
 *
 * Emin olunamadığı için depoya alınmamış ürünleri insanın tamamlaması içindir.
 * /api/label-review/held uçlarını kullanır; alan adları ve yardımcılar labels.js'ten
 * gelir (window.RafLabelForm).
 *
 * Kurallar (sunucu da ayrıca denetler):
 *   - yalnız iki okumanın aynı okuduğu alan dolu gelir; öbürleri boş gelir ve
 *     okumalar yanında "Kullan" düğmesiyle gösterilir
 *   - işaretler (barkod, neden, karşılaştırma) taslağa yazılmaz; her onayda yeniden verilir
 *   - veri kaybı ya da çelişki varsa sunucu ayrıca onay ister (confirmation_needed)
 */
(() => {
  'use strict';

  const F = window.RafLabelForm;
  const { escapeHtml, NUTRIENTS, TEXT_FIELDS, SLOT_LABELS } = F;
  const el = (id) => document.getElementById(id);
  const MAX_EDGE = 3200;
  const MAX_BYTES = 6 * 1024 * 1024;

  let items = [];
  let current = null; // açık ürün
  let dirty = false;
  let objectUrls = [];
  let slots = {}; // fotoğraf kimliği → tür | null
  let openToken = 0;

  async function call(path, options) {
    let response;
    try {
      response = await F.labelFetch(`/held${path}`, options);
    } catch {
      throw new Error('Sunucuya ulaşılamadı. Bilgisayardaki sunucu açık mı?');
    }
    const body = await response.json().catch(() => ({}));
    if (response.ok) return body;
    const error = new Error(
      body.message
        || (response.status === 401 ? 'Yönetici anahtarı hatalı.'
          : response.status === 503 ? 'Etiket deposu bu sunucuda hazır değil.'
            : response.status === 413 ? 'Fotoğraf çok büyük.' : 'İşlem yapılamadı.'),
    );
    error.confirmations = body.confirmations;
    throw error;
  }

  const postJson = (path, body) => call(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  function releaseUrls() {
    for (const url of objectUrls) URL.revokeObjectURL(url);
    objectUrls = [];
  }

  function showError(id, message) {
    const node = el(id);
    if (!node) return;
    node.textContent = message || '';
    node.hidden = !message;
  }

  // ── Liste ─────────────────────────────────────────────────────────────────
  async function loadList(message) {
    openToken += 1;
    current = null;
    dirty = false;
    releaseUrls();
    el('heldDetailView').hidden = true;
    el('heldDetailView').innerHTML = '';
    el('heldListView').hidden = false;
    el('heldMessage').hidden = !message;
    el('heldMessage').textContent = message || '';
    showError('heldListError', '');
    try {
      items = (await call(`?status=${el('heldFilter').value.split(':')[0]}`)).held;
      renderList();
    } catch (err) {
      items = [];
      renderList();
      showError('heldListError', err.message);
    }
  }

  function renderList() {
    const kind = el('heldFilter').value.split(':')[1];
    const query = el('heldSearch').value.trim().toLocaleLowerCase('tr-TR');
    const shown = items.filter((item) =>
      (!kind || item.kind === kind) && (!query || `${item.title || ''} ${item.barcode}`.toLocaleLowerCase('tr-TR').includes(query)));
    el('heldCount').textContent = `${shown.length} ürün`;
    const tbody = el('heldTable').querySelector('tbody');
    tbody.innerHTML = shown.length ? shown.map((item) => `<tr>
      <td><button type="button" class="code-link" data-id="${escapeHtml(item.id)}">${escapeHtml(item.title || (item.kind === 'new' ? 'Yeni ürün' : 'Adı okunmadı'))}</button><div class="held-barcode">${escapeHtml(item.barcode)}</div></td>
      <td>${escapeHtml(item.closeReason || item.reason)}</td>
      <td>${escapeHtml(item.needed || '—')}</td>
      <td>${item.photoCount}</td>
      <td>${item.decidedAt ? escapeHtml(F.formatDateTime(item.decidedAt)) : item.hasDraft ? '<span class="status status-disagreed">Taslak var</span>' : '—'}</td>
    </tr>`).join('') : '<tr class="empty-row"><td colspan="5">Bu listede ürün yok.</td></tr>';
    for (const button of tbody.querySelectorAll('[data-id]')) button.addEventListener('click', () => void openDetail(button.dataset.id));
  }

  async function addNew(event) {
    event.preventDefault();
    showError('heldListError', '');
    try {
      const body = await postJson('', { barcode: el('heldNewBarcode').value.trim() });
      el('heldNewBarcode').value = '';
      renderDetail(body, body.existing ? 'Bu barkod zaten bekleyenler listesindeydi; o kaydı açtım.' : '');
    } catch (err) {
      showError('heldListError', err.message);
    }
  }

  // ── Ayrıntı ───────────────────────────────────────────────────────────────
  async function openDetail(id) {
    const token = ++openToken;
    try {
      const detail = await call(`/${encodeURIComponent(id)}`);
      if (token === openToken) renderDetail(detail);
    } catch (err) {
      showError('heldListError', err.message);
    }
  }

  const same = (a, b) => typeof a === 'string' && typeof b === 'string'
    ? a.trim().toLocaleLowerCase('tr-TR') === b.trim().toLocaleLowerCase('tr-TR')
    : a === b;
  const isEmpty = (value) => value === null || value === undefined || value === '';

  /** Okumalardaki değerler; ikisi aynıysa alan dolu gelir, değilse insan seçer. */
  function seenValues(held, pick) {
    const reads = [held.firstRead, held.secondRead].filter(Boolean);
    const values = reads.map((read) => pick(read.fields)).map((value) => (isEmpty(value) ? null : value));
    const agreed = reads.length === 2 && values[0] !== null && same(values[0], values[1]) ? values[0] : null;
    return { agreed, options: agreed === null ? values.filter((value) => value !== null) : [], read: reads.length > 0 };
  }

  function fieldHtml(id, label, seen, draftValue, control) {
    const value = draftValue !== undefined ? draftValue : seen.agreed === null ? '' : String(seen.agreed);
    const options = seen.options.map((option) => `<div class="held-seen"><code>${escapeHtml(option)}</code>
      <button type="button" class="secondary" data-use="${escapeHtml(id)}" data-value="${escapeHtml(option)}">Kullan</button></div>`).join('');
    const note = seen.options.length === 1 ? 'Yalnız bir okuma gördü; fotoğrafa bakıp doğruysa kullanın:' : 'İki okuma farklı; doğrusunu seçin ya da yazın:';
    return `<div class="field ${seen.agreed === null && seen.read ? 'missing' : ''}">
      <label for="${id}">${escapeHtml(label)}</label>
      ${options ? `<div class="choice"><span class="choice-title">${note}</span>${options}</div>` : ''}
      ${control(value)}
    </div>`;
  }

  function renderDetail(detail, message) {
    openToken += 1;
    current = detail.held;
    dirty = false;
    const held = current;
    const draft = held.draft;
    slots = Object.fromEntries(held.photos.map((photo) => [photo.id, photo.slot]));
    el('heldListView').hidden = true;
    const view = el('heldDetailView');
    view.hidden = false;
    releaseUrls();

    const name = draft?.text.productName || held.title || held.firstRead?.fields.productName || held.secondRead?.fields.productName || (held.kind === 'new' ? 'Yeni ürün' : 'Adı okunmadı');
    const head = `<button class="secondary" id="heldBack" type="button">← Listeye dön</button>
      <h2>${escapeHtml(name)} <span class="hint">· ${escapeHtml(held.barcode)}</span></h2>
      <div class="flag"><strong>Neden bekliyor:</strong> ${escapeHtml(held.reason)}${held.needed ? `<br /><strong>Gereken:</strong> ${escapeHtml(held.needed)}` : ''}</div>
      ${message ? `<p class="hint">${escapeHtml(message)}</p>` : ''}`;

    if (held.status !== 'open') {
      view.innerHTML = `${head}<div class="decision"><p><strong>${held.status === 'approved' ? 'Onaylandı' : 'Listeden çıkarıldı'}</strong> — ${escapeHtml(held.decidedBy || '?')}, ${escapeHtml(F.formatDateTime(held.decidedAt))}</p>
        ${held.closeReason ? `<p>Neden: ${escapeHtml(held.closeReason)}</p>` : ''}</div>
        ${held.status === 'closed' ? '<div class="held-actions"><button class="secondary" id="heldReopen" type="button">Listeye geri al</button></div>' : ''}
        <p id="heldError" class="error" hidden></p><h3>Fotoğraflar</h3><div class="review-photos" id="heldPhotos"></div>`;
      el('heldBack').addEventListener('click', () => void loadList());
      el('heldReopen')?.addEventListener('click', async () => {
        try { renderDetail(await postJson(`/${held.id}/reopen`, {})); } catch (err) { showError('heldError', err.message); }
      });
      renderPhotos(false);
      return;
    }

    void F.loadMetaOnce().then((meta) => {
      if (current !== held) return;
      renderForm(view, head, detail, meta);
    }).catch(() => showError('heldListError', 'Form açılamadı.'));
  }

  function renderForm(view, head, detail, meta) {
    const held = current;
    const draft = held.draft;
    const textRows = TEXT_FIELDS.map((field) => fieldHtml(`h-${field.key}`, field.label, seenValues(held, (fields) => fields[field.key]), draft?.text[field.key], (value) =>
      field.multiline
        ? `<textarea id="h-${field.key}" rows="${field.key === 'ingredientsText' ? 6 : 2}">${escapeHtml(value)}</textarea>`
        : `<input id="h-${field.key}" type="text" value="${escapeHtml(value)}" />`)
      + ([held.firstRead, held.secondRead].some((read) => read?.unreadableFields.includes(field.key)) ? '<p class="hint held-unreadable">Okuyucu bu bölümü pakette gördü ama tam okuyamadı.</p>' : '')
      + (field.key === 'ingredientsText' ? '<label class="inline"><input type="checkbox" id="heldNoList" /> Etiketin <strong>bütün yüzlerine</strong> baktım; içindekiler listesi yok (yumurta, pirinç, su gibi tek maddeli ürün). İçindekiler ürün adından yazılsın.</label>' : '')
      + (field.key === 'allergenStatementText' ? '<p class="hint">Pakette alerjen cümlesi yoksa boş bırakın. Uygulama "alerjen yok" demez, "belirtilmemiş" der.</p>' : '')).join('');
    const nutrientRows = NUTRIENTS.map((n) => fieldHtml(`hn-${n.key}`, n.label, seenValues(held, (fields) => fields.nutritionPer100?.[n.key]), draft?.nutrition[n.key], (value) =>
      `<input id="hn-${n.key}" type="text" inputmode="decimal" value="${escapeHtml(value)}" />`)).join('');
    const basisSeen = seenValues(held, (fields) => fields.nutritionPer100?.basis);
    const kinds = meta.productKinds.map((kind) => `<option value="${escapeHtml(kind.key === null ? F.UNKNOWN_KIND : kind.key)}">${escapeHtml(kind.label)}</option>`).join('');
    const notes = [held.firstRead, held.secondRead].map((read, index) =>
      read?.notes ? `<div class="reader-note"><strong>Okuyucu ${index + 1} notu:</strong> ${escapeHtml(read.notes)}</div>` : '').join('');

    view.innerHTML = `${head}
      <div class="review-grid">
        <div class="review-photos">
          <details class="held-upload" ${held.photos.length ? '' : 'open'}><summary>Yeni fotoğraf ekle</summary>
            <label for="heldFile">Fotoğraf (JPEG ya da PNG)</label><input id="heldFile" type="file" accept="image/jpeg,image/png" />
            <label for="heldFileSlot">Hangi yüz?</label>
            <select id="heldFileSlot"><option value="">Seçin…</option>${slotOptions(undefined)}</select>
            <label for="heldFileDate">Çekildiği gün</label><input id="heldFileDate" type="date" />
            <p id="heldUploadError" class="error" hidden></p>
            <button type="button" class="secondary" id="heldUpload" style="margin-top:12px">Fotoğrafı ekle</button>
          </details>
          <div id="heldPhotos"></div>
        </div>
        <div class="review-form">
          ${notes}
          ${detail.store.verifiedVersion ? `<div class="flag">Bu barkodun onaylı kaydı zaten var (sürüm ${detail.store.verifiedVersion}).</div>` : ''}
          <h3>Barkod</h3>
          <label for="h-barcode">Barkod numarası</label><input id="h-barcode" type="text" inputmode="numeric" value="${escapeHtml(draft?.barcode || held.barcode)}" />
          <h3>Etiket bilgileri</h3>
          <p class="hint">Etikette ne yazıyorsa onu yazın. Bilmediğiniz alanı boş bırakın, tahminle doldurmayın.</p>
          ${textRows}
          <h3>Besin tablosu (100 g / 100 ml)</h3>
          <label class="inline"><input type="checkbox" id="heldNoNutrition" /> Etikette besin tablosu yok / okunamıyor</label>
          <div id="heldNutrition">
            <div class="field"><label for="hn-basis">Tablonun birimi</label>
              <select id="hn-basis"><option value="">Seçin…</option><option value="100g">100 g</option><option value="100ml">100 ml</option></select></div>
            <div class="nutrient-grid">${nutrientRows}</div>
          </div>
          <h3>Ürün türü</h3>
          <label for="heldKind">Türü ürünün etiketine bakarak seçin</label>
          <select id="heldKind"><option value="">Seçin…</option>${kinds}</select>
          <h3>Onaydan önce</h3>
          <div class="check-row">
            <label class="inline"><input type="checkbox" id="heldBarcodeChecked" /> Barkod numarasını paketten ya da fotoğraftan kontrol ettim.</label>
            <label class="inline"><input type="checkbox" id="heldReasonChecked" /> Bekleme nedenini gördüm ve giderdim.</label>
            <label class="inline" id="heldIngredientsRow"><input type="checkbox" id="heldIngredientsChecked" /> İçindekileri fotoğrafla <strong>kelime kelime</strong> karşılaştırdım.</label>
          </div>
          <label for="heldApprover">Onaylayan</label><input id="heldApprover" type="text" maxlength="60" />
          <div id="heldConfirm" class="held-confirm" aria-live="polite" hidden></div>
          <p id="heldError" class="error" role="alert" hidden></p>
          <p id="heldSaved" class="success" aria-live="polite" hidden></p>
          <div class="held-actions">
            <button type="button" class="secondary" id="heldSave">Taslağı kaydet</button>
            <button type="button" class="primary" id="heldApprove">Onayla</button>
          </div>
          <details class="reject-box"><summary>Listeden çıkar, yeniden çekilsin</summary>
            <p class="hint">Ürün bekleyenlerden kalkar ve <strong>yeniden çekilecekler</strong> listesine girer (ön yüz, içindekiler, besin tablosu). Eski fotoğrafları ve bilgileri silinmez; geri alabilirsiniz.</p>
            <label for="heldCloseReason">Neden</label><input id="heldCloseReason" type="text" maxlength="500" value="Bilgileri eksik, yeniden çekilecek" />
            <button type="button" class="danger" id="heldClose">Listeden çıkar, yeniden çekilsin</button></details>
        </div>
      </div>`;

    el('hn-basis').value = draft ? draft.basis : basisSeen.agreed || '';
    el('heldNoNutrition').checked = Boolean(draft?.noNutrition);
    // "Liste yok" beyanı da işaretler gibi her açılışta yeniden verilir; taslaktan işaretli gelmez.
    el('heldNoList').checked = false;
    el('heldKind').value = draft?.productKind || '';
    el('heldApprover').value = localStorage.getItem(F.APPROVER_STORAGE_KEY) || 'proje-sahibi';
    el('heldFileDate').max = localDay(new Date());

    const sync = () => {
      el('heldNutrition').hidden = el('heldNoNutrition').checked;
      const noList = el('heldNoList').checked;
      el('h-ingredientsText').disabled = noList;
      el('heldIngredientsRow').hidden = noList || !el('h-ingredientsText').value.trim();
      if (el('heldIngredientsRow').hidden) el('heldIngredientsChecked').checked = false;
    };
    // Değer değişince önceki ek onaylar geçersizdir; sunucu yeniden sorar.
    const changed = () => {
      dirty = true;
      el('heldSaved').hidden = true;
      clearConfirm();
      sync();
    };
    const form = view.querySelector('.review-form');
    // Kontrol işareti, kontrol edilen değer içindir: değer değişince kalkar.
    const uncheck = (id) => {
      if (id === 'h-barcode') el('heldBarcodeChecked').checked = false;
      if (id === 'h-ingredientsText') el('heldIngredientsChecked').checked = false;
    };
    form.addEventListener('input', (event) => { uncheck(event.target.id); if (!event.target.closest('.check-row, #heldConfirm, .reject-box') && event.target.id !== 'heldApprover') changed(); });
    for (const button of form.querySelectorAll('[data-use]')) {
      button.addEventListener('click', () => { el(button.dataset.use).value = button.dataset.value; uncheck(button.dataset.use); changed(); });
    }
    sync();

    el('heldBack').addEventListener('click', () => { if (mayLeave()) void loadList(); });
    el('heldSave').addEventListener('click', () => void saveDraft());
    el('heldApprove').addEventListener('click', () => void approve());
    el('heldClose').addEventListener('click', () => void closeItem());
    el('heldUpload').addEventListener('click', () => void upload());
    el('heldFile').addEventListener('change', () => {
      const file = el('heldFile').files[0];
      if (file) el('heldFileDate').value = localDay(new Date(Math.min(file.lastModified, Date.now())));
    });
    renderPhotos(true);
  }

  const mayLeave = () => !dirty || window.confirm('Kaydetmediğiniz değişiklikler silinecek. Yine de çıkılsın mı?');

  function localDay(date) {
    return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  }

  // ── Fotoğraflar ───────────────────────────────────────────────────────────
  function slotOptions(selected) {
    const labels = { ...SLOT_LABELS, front: 'Ön yüz', ingredients: 'İçindekiler / arka yüz', nutrition: 'Besin tablosu', barcode: 'Barkod' };
    return Object.entries(labels).map(([key, label]) => `<option value="${key}" ${selected === key ? 'selected' : ''}>${escapeHtml(label)}</option>`).join('');
  }

  function renderPhotos(editable) {
    const box = el('heldPhotos');
    box.innerHTML = current.photos.length ? '' : '<p class="hint">Henüz fotoğraf yok.</p>';
    for (const photo of current.photos) box.appendChild(photoFigure(photo, editable));
  }

  function photoFigure(photo, editable) {
    const figure = document.createElement('figure');
    const id = `slot-${photo.id}`;
    figure.classList.toggle('unused', slots[photo.id] === null);
    figure.innerHTML = `<figcaption>${photo.origin === 'uploaded' ? 'Sizin eklediğiniz' : 'Partiden gelen'} · ${escapeHtml(new Date(photo.takenAt).toLocaleDateString('tr-TR'))}</figcaption>
      <p class="hint" data-image>Yükleniyor…</p>
      ${photo.attribution ? `<p class="hint attribution">${escapeHtml(photo.attribution)}</p>` : ''}
      <div class="held-photo-controls"><label for="${id}">Bu fotoğraf</label>
        <select id="${id}" ${editable ? '' : 'disabled'}><option value="">Kullanma</option>${slotOptions(slots[photo.id])}</select></div>`;
    figure.querySelector('select').addEventListener('change', (event) => {
      slots[photo.id] = event.target.value || null;
      figure.classList.toggle('unused', !event.target.value);
      dirty = true;
      clearConfirm();
    });
    void loadPhoto(current.id, photo.id, figure.querySelector('[data-image]'));
    return figure;
  }

  async function loadPhoto(heldId, photoId, target) {
    try {
      const response = await F.labelFetch(`/held/${heldId}/photos/${photoId}`);
      if (!response.ok) throw new Error();
      const blob = await response.blob();
      if (!target.isConnected) return;
      const url = URL.createObjectURL(blob);
      objectUrls.push(url);
      const link = document.createElement('a');
      Object.assign(link, { href: url, target: '_blank', rel: 'noopener', title: 'Tam boy açmak için tıklayın' });
      const image = document.createElement('img');
      Object.assign(image, { src: url, alt: 'Etiket fotoğrafı' });
      link.appendChild(image);
      target.replaceWith(link);
    } catch {
      target.textContent = 'Fotoğraf yüklenemedi.';
    }
  }

  /** Tarayıcıda yeniden çizilir: yön düzelir, boyut küçülür, konum bilgisi kalmaz (sunucu da siler). */
  async function shrink(file) {
    let bitmap;
    try {
      bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      throw new Error('Bu dosya açılamadı. JPEG ya da PNG fotoğraf seçin.');
    }
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    for (const quality of [0.92, 0.8, 0.65]) {
      const blob = await new Promise((resolve) => { canvas.toBlob(resolve, 'image/jpeg', quality); });
      if (blob && blob.size <= MAX_BYTES) return blob;
    }
    throw new Error('Fotoğraf çok büyük.');
  }

  async function upload() {
    const held = current;
    const button = el('heldUpload');
    showError('heldUploadError', '');
    try {
      const file = el('heldFile').files[0];
      const slot = el('heldFileSlot').value;
      const day = el('heldFileDate').value;
      if (!file) throw new Error('Önce fotoğraf seçin.');
      if (!slot) throw new Error('Fotoğrafın hangi yüz olduğunu seçin.');
      if (!day) throw new Error('Fotoğrafın çekildiği günü yazın.');
      button.disabled = true;
      button.textContent = 'Ekleniyor…';
      const body = await call(`/${held.id}/photos?slot=${slot}&takenOn=${day}`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: await shrink(file) });
      if (current !== held) return;
      // Yalnız fotoğraf listesi yenilenir; formda yazılanlar yerinde kalır.
      const added = body.held.photos.find((photo) => photo.id === body.photoId);
      held.photos.push(added);
      slots[added.id] = added.slot;
      if (held.photos.length === 1) el('heldPhotos').innerHTML = '';
      el('heldPhotos').prepend(photoFigure(added, true));
      el('heldFile').value = '';
      el('heldFileSlot').value = '';
      clearConfirm();
    } catch (err) {
      showError('heldUploadError', err.message);
    } finally {
      button.disabled = false;
      button.textContent = 'Fotoğrafı ekle';
    }
  }

  // ── Kaydet / onayla ───────────────────────────────────────────────────────
  function readDraft() {
    return {
      barcode: el('h-barcode').value,
      text: Object.fromEntries(TEXT_FIELDS.map((field) => [field.key, el(`h-${field.key}`).value])),
      nutrition: Object.fromEntries(NUTRIENTS.map((n) => [n.key, el(`hn-${n.key}`).value])),
      basis: el('hn-basis').value,
      noNutrition: el('heldNoNutrition').checked,
      noIngredientsList: el('heldNoList').checked,
      productKind: el('heldKind').value,
    };
  }

  async function saveDraft() {
    const held = current;
    showError('heldError', '');
    try {
      const body = await postJson(`/${held.id}/draft`, { draft: readDraft(), photoSlots: slots });
      if (current !== held) return;
      held.draft = body.held.draft;
      dirty = false;
      el('heldSaved').textContent = 'Taslak kaydedildi. Uygulamada henüz görünmüyor.';
      el('heldSaved').hidden = false;
    } catch (err) {
      showError('heldError', err.message);
    }
  }

  function readFields(draft) {
    const fields = Object.fromEntries(TEXT_FIELDS.map((field) => [field.key, F.textOrNull(draft.text[field.key])]));
    if (draft.noIngredientsList) fields.ingredientsText = null;
    fields.nutritionPer100 = null;
    if (!draft.noNutrition) {
      const nutrition = { basis: draft.basis || null };
      for (const n of NUTRIENTS) nutrition[n.key] = F.parseNumber(draft.nutrition[n.key], n.label);
      if (NUTRIENTS.some((n) => nutrition[n.key] !== null)) fields.nutritionPer100 = nutrition;
    }
    return fields;
  }

  function clearConfirm() {
    const box = el('heldConfirm');
    if (!box) return;
    box.hidden = true;
    box.innerHTML = '';
  }

  function showConfirm(confirmations) {
    const box = el('heldConfirm');
    const known = new Set([...box.querySelectorAll('input:checked')].map((input) => input.value));
    const previous = [...box.querySelectorAll('input')].map((input) => ({ code: input.value, message: input.dataset.message }));
    const all = [...previous.filter((item) => known.has(item.code)), ...confirmations];
    box.innerHTML = `<strong>Onaydan önce bunları tek tek okuyup işaretleyin, sonra yeniden "Onayla"ya basın:</strong>${all.map((item) =>
      `<label class="inline"><input type="checkbox" value="${escapeHtml(item.code)}" data-message="${escapeHtml(item.message)}" ${known.has(item.code) ? 'checked' : ''} /> <span>${escapeHtml(item.message)}</span></label>`).join('')}`;
    box.hidden = false;
    box.scrollIntoView({ block: 'center' });
  }

  async function approve() {
    const held = current;
    const button = el('heldApprove');
    showError('heldError', '');
    try {
      const draft = readDraft();
      const fields = readFields(draft);
      if (!draft.productKind) throw new Error('Ürün türünü seçin ("Bilinmiyor" da seçilebilir).');
      const approvedBy = F.textOrNull(el('heldApprover').value);
      if (!approvedBy) throw new Error('Onaylayan adı boş olamaz.');
      button.disabled = true;
      const body = await postJson(`/${held.id}/approve`, {
        approvedBy,
        barcode: draft.barcode.trim(),
        photoSlots: slots,
        fields,
        productKind: draft.productKind === F.UNKNOWN_KIND ? null : draft.productKind,
        noIngredientsList: draft.noIngredientsList,
        ingredientsChecked: el('heldIngredientsChecked').checked,
        barcodeChecked: el('heldBarcodeChecked').checked,
        reasonChecked: el('heldReasonChecked').checked,
        confirmed: [...el('heldConfirm').querySelectorAll('input:checked')].map((input) => input.value),
      });
      localStorage.setItem(F.APPROVER_STORAGE_KEY, approvedBy);
      await loadList(`${fields.productName} onaylandı (barkod ${body.verified.barcode}).`);
    } catch (err) {
      if (err.confirmations) showConfirm(err.confirmations);
      else showError('heldError', err.message);
      button.disabled = false;
    }
  }

  async function closeItem() {
    showError('heldError', '');
    try {
      const closedBy = F.textOrNull(el('heldApprover').value);
      if (!closedBy) throw new Error('Onaylayan adı boş olamaz.');
      await postJson(`/${current.id}/close`, { closedBy, reason: el('heldCloseReason').value });
      await loadList('Ürün listeden çıkarıldı; yeniden çekilecek. "Listeden çıkardıklarım" bölümünden geri alabilirsiniz.');
    } catch (err) {
      showError('heldError', err.message);
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    el('heldFilter').addEventListener('change', () => void loadList());
    el('heldSearch').addEventListener('input', renderList);
    el('heldNewForm').addEventListener('submit', (event) => void addNew(event));
  });
  // Yarım form varken sekme değişip geri gelinirse form korunur.
  document.addEventListener('admin-tab', (event) => { if (event.detail === 'held' && !dirty) void loadList(); });
  window.addEventListener('beforeunload', (event) => { if (dirty) event.preventDefault(); });
})();
