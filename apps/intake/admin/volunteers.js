/**
 * RafSkoru — Yönetici paneli: gönüllü üyeliği
 * apps/intake/admin/volunteers.js
 *
 * Koordinatör yeni gönüllü ekler (reyon seçerek) ve mevcut gönüllülerin
 * reyonlarını değiştirir. Geçici anahtar yalnız eklendiği / sıfırlandığı an
 * bir kez gösterilir; listede ve hiçbir log'da görünmez. Gönüllü ilk girişte
 * kendi şifresini belirler. Yönetici anahtarı yalnız header ile gönderilir.
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'intake_admin_key';
  const ADMIN_KEY_HEADER = 'x-intake-admin-key';
  const el = (id) => document.getElementById(id);
  let categories = [];

  function adminFetch(path, options = {}) {
    const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers, {
      [ADMIN_KEY_HEADER]: localStorage.getItem(STORAGE_KEY) || '',
    });
    return fetch(`/api/intake/admin${path}`, Object.assign({}, options, { headers }));
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  function labelFor(key) {
    return categories.find((c) => c.key === key)?.label ?? key;
  }

  function reyonCheckboxes(container, selected, name) {
    container.innerHTML = categories
      .map(
        (c) => `<label class="reyon-option"><input type="checkbox" name="${escapeHtml(name)}" value="${escapeHtml(c.key)}"${
          selected.includes(c.key) ? ' checked' : ''
        } /> ${escapeHtml(c.label)}</label>`,
      )
      .join('');
  }

  function checkedValues(container) {
    return [...container.querySelectorAll('input[type="checkbox"]:checked')].map((input) => input.value);
  }

  function showError(text) {
    const errorEl = el('volunteerError');
    errorEl.textContent = text;
    errorEl.hidden = !text;
  }

  function errorText(code) {
    if (code === 'invalid_reyon') return 'En az bir reyon seç.';
    if (code === 'volunteers_managed_by_env') return 'Bu sunucuda gönüllüler ortam değişkeniyle yönetiliyor; panelden değiştirilemez.';
    if (code === 'volunteer_not_found') return 'Gönüllü bulunamadı (listeyi yenile).';
    if (code === 'invalid_admin_key') return 'Yönetici anahtarı geçersiz; yeniden giriş yap.';
    return 'İşlem yapılamadı, tekrar deneyin.';
  }

  async function loadMeta() {
    if (categories.length) return;
    const response = await fetch('/api/intake/meta');
    const body = await response.json();
    categories = Array.isArray(body.categories) ? body.categories : [];
  }

  async function loadVolunteers() {
    showError('');
    try {
      await loadMeta();
      reyonCheckboxes(el('newVolunteerReyonlar'), [], 'yeniReyon');
      const response = await adminFetch('/volunteers');
      const body = await response.json();
      if (!response.ok) {
        showError(errorText(body.error));
        return;
      }
      renderTable(body.volunteers || []);
    } catch {
      showError('Bağlantı kurulamadı, tekrar deneyin.');
    }
  }

  function renderTable(volunteers) {
    const tbody = el('volunteerAdminTable').querySelector('tbody');
    if (volunteers.length === 0) {
      tbody.innerHTML = '<tr class="empty-row"><td colspan="4">Henüz gönüllü yok.</td></tr>';
      return;
    }
    tbody.innerHTML = '';
    for (const v of volunteers) {
      const row = document.createElement('tr');
      const reyonText = v.reyonlar.length ? v.reyonlar.map(labelFor).join(', ') : 'atanmamış';
      const added = v.olusturuldu ? new Date(v.olusturuldu).toLocaleDateString('tr-TR') : '—';
      const pwNote = v.mustChange ? '<br><small class="muted">şifresini henüz belirlemedi</small>' : '';
      row.innerHTML = `<td>${escapeHtml(v.code)}${pwNote}</td><td class="reyon-cell">${escapeHtml(reyonText)}</td><td>${escapeHtml(added)}</td><td><button class="secondary" type="button" data-act="edit">Düzenle</button> <button class="secondary" type="button" data-act="reset">Şifre sıfırla</button></td>`;
      row.querySelector('[data-act="edit"]').addEventListener('click', () => editRow(row, v));
      row.querySelector('[data-act="reset"]').addEventListener('click', () => void resetPassword(v.code));
      tbody.appendChild(row);
    }
  }

  function editRow(row, volunteer) {
    const cell = row.querySelector('.reyon-cell');
    const box = document.createElement('div');
    box.className = 'reyon-grid';
    reyonCheckboxes(box, volunteer.reyonlar, `reyon-${volunteer.code}`);
    const save = document.createElement('button');
    save.className = 'secondary';
    save.type = 'button';
    save.textContent = 'Kaydet';
    cell.innerHTML = '';
    cell.appendChild(box);
    cell.appendChild(save);
    save.addEventListener('click', async () => {
      showError('');
      try {
        const response = await adminFetch(`/volunteers/${encodeURIComponent(volunteer.code)}`, {
          method: 'PUT',
          body: JSON.stringify({ reyonlar: checkedValues(box) }),
        });
        const body = await response.json();
        if (!response.ok) {
          showError(errorText(body.error));
          return;
        }
        await loadVolunteers();
      } catch {
        showError('Bağlantı kurulamadı, tekrar deneyin.');
      }
    });
  }

  async function resetPassword(code) {
    showError('');
    const ok = window.confirm(
      `${code} için yeni geçici anahtar üretilsin mi? Eski şifresi hemen geçersiz olur; gönüllü yeni anahtarla girip kendi şifresini belirler.`,
    );
    if (!ok) return;
    const result = el('newVolunteerResult');
    result.hidden = true;
    try {
      const response = await adminFetch(`/volunteers/${encodeURIComponent(code)}/reset-password`, { method: 'POST' });
      const body = await response.json();
      if (!response.ok) {
        showError(errorText(body.error));
        return;
      }
      result.innerHTML = `
        <p><strong>Şifre sıfırlandı.</strong> Yeni geçici anahtarı gönüllüye ilet; bir daha gösterilmeyecek.</p>
        <p>Gönüllü kodu: <code>${escapeHtml(body.code)}</code></p>
        <p>Geçici anahtar: <code>${escapeHtml(body.key)}</code></p>`;
      result.hidden = false;
      await loadVolunteers();
    } catch {
      showError('Bağlantı kurulamadı, tekrar deneyin.');
    }
  }

  async function createVolunteer() {
    showError('');
    const result = el('newVolunteerResult');
    result.hidden = true;
    const reyonlar = checkedValues(el('newVolunteerReyonlar'));
    if (reyonlar.length === 0) {
      showError('En az bir reyon seç.');
      return;
    }
    const button = el('createVolunteerBtn');
    button.disabled = true;
    try {
      const response = await adminFetch('/volunteers', { method: 'POST', body: JSON.stringify({ reyonlar }) });
      const body = await response.json();
      if (!response.ok) {
        showError(errorText(body.error));
        return;
      }
      result.innerHTML = `
        <p><strong>Gönüllü eklendi.</strong> Bu bilgileri gönüllüye ilet; anahtar bir daha gösterilmeyecek. Gönüllü ilk girişte kendi şifresini belirleyecek.</p>
        <p>Gönüllü kodu: <code>${escapeHtml(body.code)}</code></p>
        <p>Geçici anahtar: <code>${escapeHtml(body.key)}</code></p>
        <p>Reyonlar: ${escapeHtml(reyonlar.map(labelFor).join(', '))}</p>`;
      result.hidden = false;
      await loadVolunteers();
    } catch {
      showError('Bağlantı kurulamadı, tekrar deneyin.');
    } finally {
      button.disabled = false;
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    el('createVolunteerBtn').addEventListener('click', () => void createVolunteer());
  });
  document.addEventListener('admin-tab', (event) => {
    if (event.detail === 'volunteers') {
      el('newVolunteerResult').hidden = true;
      void loadVolunteers();
    }
  });
})();
