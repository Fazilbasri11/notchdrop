'use strict';

(function () {
  const params = new URLSearchParams(window.location.search);
  const token = params.get('t') || '';

  const pcNameEl = document.getElementById('pcName');
  const statusBadge = document.getElementById('statusBadge');
  const statusLabel = document.getElementById('statusLabel');
  const errorCard = document.getElementById('errorCard');
  const errorMessage = document.getElementById('errorMessage');
  const senderMain = document.getElementById('senderMain');

  const photoInput = document.getElementById('photoInput');
  const fileInput = document.getElementById('fileInput');
  const pickerCard = document.getElementById('pickerCard');
  const queueCard = document.getElementById('queueCard');
  const queueCountText = document.getElementById('queueCountText');
  const queueSizeText = document.getElementById('queueSizeText');
  const clearQueueBtn = document.getElementById('clearQueueBtn');
  const previewGrid = document.getElementById('previewGrid');

  const progressCard = document.getElementById('progressCard');
  const progressTitle = document.getElementById('progressTitle');
  const progressPercent = document.getElementById('progressPercent');
  const progressFill = document.getElementById('progressFill');
  const progressFiles = document.getElementById('progressFiles');
  const progressSpeed = document.getElementById('progressSpeed');

  const doneCard = document.getElementById('doneCard');
  const doneTitle = document.getElementById('doneTitle');
  const doneSummary = document.getElementById('doneSummary');
  const sendMoreBtn = document.getElementById('sendMoreBtn');

  const sendBar = document.getElementById('sendBar');
  const sendBtn = document.getElementById('sendBtn');
  const sendBtnText = document.getElementById('sendBtnText');

  const state = {
    token,
    maxConcurrent: 3,
    items: [], // { id, file, objectUrl, status: 'ready'|'uploading'|'done'|'error', loaded }
    uploading: false,
    eventSource: null
  };

  function formatBytes(bytes) {
    const val = Number(bytes) || 0;
    if (val < 1024) return `${val} B`;
    if (val < 1024 * 1024) return `${(val / 1024).toFixed(1)} KB`;
    if (val < 1024 * 1024 * 1024) return `${(val / (1024 * 1024)).toFixed(1)} MB`;
    return `${(val / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function formatSpeed(bps) {
    const val = Number(bps) || 0;
    if (val <= 0) return 'LAN Cepat';
    if (val < 1024 * 1024) return `${(val / 1024).toFixed(0)} KB/s`;
    return `${(val / (1024 * 1024)).toFixed(1)} MB/s`;
  }

  function getExt(name) {
    const idx = String(name || '').lastIndexOf('.');
    if (idx === -1) return 'FILE';
    return name.slice(idx + 1, idx + 5).toUpperCase();
  }

  function isPreviewableImage(file) {
    if (!file) return false;
    const type = (file.type || '').toLowerCase();
    if (type.startsWith('image/') && !type.includes('heic') && !type.includes('heif')) {
      return true;
    }
    return /\.(jpe?g|png|gif|webp|bmp|avif)$/i.test(file.name || '');
  }

  function makeId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return `f_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  }

  function showError(msg) {
    errorMessage.textContent = msg;
    errorCard.classList.remove('hidden');
    senderMain.classList.add('hidden');
    sendBar.classList.add('hidden');
    statusBadge.classList.remove('connected');
    statusLabel.textContent = 'Terputus';
  }

  function revokeAllPreviews() {
    for (const item of state.items) {
      if (item.objectUrl) {
        URL.revokeObjectURL(item.objectUrl);
      }
    }
  }

  function addFiles(fileList) {
    if (!fileList || fileList.length === 0) return;
    doneCard.classList.add('hidden');

    const existingKeys = new Set(
      state.items.map((i) => `${i.file.name}:${i.file.size}:${i.file.lastModified}`)
    );

    for (const file of Array.from(fileList)) {
      const key = `${file.name}:${file.size}:${file.lastModified}`;
      if (existingKeys.has(key)) continue;
      existingKeys.add(key);

      const objectUrl = isPreviewableImage(file) ? URL.createObjectURL(file) : null;
      state.items.push({
        id: makeId(),
        file,
        objectUrl,
        status: 'ready',
        loaded: 0
      });
    }

    renderQueue();
  }

  function removeItem(id) {
    if (state.uploading) return;
    const idx = state.items.findIndex((item) => item.id === id);
    if (idx === -1) return;
    const [removed] = state.items.splice(idx, 1);
    if (removed && removed.objectUrl) {
      URL.revokeObjectURL(removed.objectUrl);
    }
    renderQueue();
  }

  function clearQueue() {
    if (state.uploading) return;
    revokeAllPreviews();
    state.items = [];
    renderQueue();
  }

  function getSelectionNoun(items) {
    if (items.length === 0) return 'file';
    const allPhotos = items.every(
      (i) => (i.file.type || '').startsWith('image/') || /\.(jpe?g|png|heic|heif|webp|gif)$/i.test(i.file.name)
    );
    return allPhotos ? 'foto' : 'file';
  }

  function renderQueue() {
    const count = state.items.length;
    if (count === 0) {
      queueCard.classList.add('hidden');
      sendBar.classList.add('hidden');
      pickerCard.classList.remove('hidden');
      return;
    }

    const totalBytes = state.items.reduce((sum, i) => sum + (i.file.size || 0), 0);
    const noun = getSelectionNoun(state.items);

    pickerCard.classList.add('hidden');
    queueCard.classList.remove('hidden');
    sendBar.classList.toggle('hidden', state.uploading);

    queueCountText.textContent = `${count} ${noun} dipilih`;
    queueSizeText.textContent = formatBytes(totalBytes);
    sendBtnText.textContent = `Kirim ${count} ${noun === 'foto' ? 'Foto' : 'File'}`;
    sendBtn.disabled = state.uploading;

    previewGrid.innerHTML = '';
    for (const item of state.items) {
      const tile = document.createElement('div');
      tile.className = 'preview-tile';
      tile.dataset.itemId = item.id;

      if (item.objectUrl) {
        const img = document.createElement('img');
        img.className = 'preview-img';
        img.src = item.objectUrl;
        img.alt = item.file.name;
        tile.appendChild(img);
      } else {
        const fb = document.createElement('div');
        fb.className = 'preview-file-fallback';

        const ext = document.createElement('span');
        ext.className = 'file-ext-pill';
        ext.textContent = getExt(item.file.name);

        const nm = document.createElement('span');
        nm.className = 'file-tile-name';
        nm.textContent = item.file.name;

        fb.appendChild(ext);
        fb.appendChild(nm);
        tile.appendChild(fb);
      }

      if (!state.uploading && item.status === 'ready') {
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'remove-tile-btn';
        rm.setAttribute('aria-label', `Hapus ${item.file.name}`);
        rm.textContent = '×';
        rm.addEventListener('click', () => removeItem(item.id));
        tile.appendChild(rm);
      }

      if (item.status === 'uploading') {
        const ov = document.createElement('div');
        ov.className = 'tile-overlay';
        const pct = item.file.size > 0 ? Math.min(99, Math.round((item.loaded / item.file.size) * 100)) : 50;
        ov.textContent = `${pct}%`;
        tile.appendChild(ov);
      } else if (item.status === 'done') {
        const ov = document.createElement('div');
        ov.className = 'tile-overlay done';
        ov.textContent = '✓';
        tile.appendChild(ov);
      } else if (item.status === 'error') {
        const ov = document.createElement('div');
        ov.className = 'tile-overlay';
        ov.textContent = 'Gagal';
        tile.appendChild(ov);
      }

      previewGrid.appendChild(tile);
    }
  }

  function updateTileOverlay(item) {
    const tile = previewGrid.querySelector(`[data-item-id="${item.id}"]`);
    if (!tile) return;
    let ov = tile.querySelector('.tile-overlay');
    if (!ov) {
      ov = document.createElement('div');
      ov.className = 'tile-overlay';
      tile.appendChild(ov);
    }
    if (item.status === 'uploading') {
      ov.className = 'tile-overlay';
      const pct = item.file.size > 0 ? Math.min(99, Math.round((item.loaded / item.file.size) * 100)) : 50;
      ov.textContent = `${pct}%`;
    } else if (item.status === 'done') {
      ov.className = 'tile-overlay done';
      ov.textContent = '✓';
    } else if (item.status === 'error') {
      ov.className = 'tile-overlay';
      ov.textContent = 'Gagal';
    }
  }

  function uploadSingleFile(item, batchId, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const url = `/api/upload-stream?t=${encodeURIComponent(state.token)}`;
      xhr.open('POST', url, true);
      xhr.setRequestHeader('X-File-Name', encodeURIComponent(item.file.name || 'photo.jpg'));
      xhr.setRequestHeader('X-File-Size', String(item.file.size || 0));
      xhr.setRequestHeader('X-File-Id', item.id);
      xhr.setRequestHeader('X-Batch-Id', batchId);
      if (item.file.type) {
        xhr.setRequestHeader('X-Mime-Type', item.file.type);
      }

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable) {
          item.loaded = ev.loaded;
          onProgress();
          updateTileOverlay(item);
        }
      };

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          item.loaded = item.file.size;
          item.status = 'done';
          updateTileOverlay(item);
          onProgress();
          try {
            resolve(JSON.parse(xhr.responseText));
          } catch {
            resolve({ ok: true });
          }
        } else {
          item.status = 'error';
          updateTileOverlay(item);
          reject(new Error(`HTTP ${xhr.status}`));
        }
      };

      xhr.onerror = () => {
        item.status = 'error';
        updateTileOverlay(item);
        reject(new Error('Koneksi Wi-Fi terputus'));
      };

      item.status = 'uploading';
      updateTileOverlay(item);
      xhr.send(item.file);
    });
  }

  async function startUpload() {
    if (state.uploading || state.items.length === 0) return;

    state.uploading = true;
    sendBar.classList.add('hidden');
    doneCard.classList.add('hidden');
    progressCard.classList.remove('hidden');
    renderQueue();

    const batchId = makeId();
    const totalFiles = state.items.length;
    const totalBytes = state.items.reduce((sum, i) => sum + (i.file.size || 0), 0);
    const startedAt = Date.now();
    let completedFiles = 0;

    const updateGlobalProgress = () => {
      const sentBytes = state.items.reduce((sum, i) => sum + (i.loaded || 0), 0);
      const pct = totalBytes > 0
        ? Math.min(100, Math.round((sentBytes / totalBytes) * 100))
        : Math.round((completedFiles / totalFiles) * 100);
      const elapsedSec = Math.max((Date.now() - startedAt) / 1000, 0.05);
      const bps = Math.round(sentBytes / elapsedSec);

      progressPercent.textContent = `${pct}%`;
      progressFill.style.width = `${pct}%`;
      progressFiles.textContent = `${completedFiles} / ${totalFiles} file`;
      progressSpeed.textContent = formatSpeed(bps);
    };

    updateGlobalProgress();

    try {
      await fetch(`/api/batch/start?t=${encodeURIComponent(state.token)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          batchId,
          totalFiles,
          totalBytes,
          files: state.items.map((i) => ({
            id: i.id,
            name: i.file.name,
            size: i.file.size,
            type: i.file.type
          }))
        })
      });

      // High-speed parallel upload queue (3 concurrent Wi-Fi streams)
      let cursor = 0;
      const workerCount = Math.min(state.maxConcurrent, state.items.length);

      const runWorker = async () => {
        while (cursor < state.items.length) {
          const item = state.items[cursor];
          cursor += 1;
          try {
            await uploadSingleFile(item, batchId, updateGlobalProgress);
          } catch {
            // One automatic retry on transient mobile Wi-Fi hiccup
            item.loaded = 0;
            await uploadSingleFile(item, batchId, updateGlobalProgress);
          }
          completedFiles += 1;
          updateGlobalProgress();
        }
      };

      await Promise.all(Array.from({ length: workerCount }, runWorker));

      await fetch(`/api/batch/complete?t=${encodeURIComponent(state.token)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ batchId })
      });

      const durationMs = Math.max(1, Date.now() - startedAt);
      const avgBps = Math.round((totalBytes * 1000) / durationMs);
      const noun = getSelectionNoun(state.items);

      progressCard.classList.add('hidden');
      queueCard.classList.add('hidden');
      doneCard.classList.remove('hidden');
      doneTitle.textContent = `${totalFiles} ${noun === 'foto' ? 'Foto' : 'File'} Terkirim!`;
      doneSummary.textContent = `${formatBytes(totalBytes)} diterima laptop Windows • ${formatSpeed(avgBps)}`;
    } catch (err) {
      progressTitle.textContent = `Gagal mengirim: ${err.message || 'Periksa Wi-Fi'}`;
      sendBar.classList.remove('hidden');
      sendBtn.disabled = false;
    } finally {
      state.uploading = false;
    }
  }

  photoInput.addEventListener('change', (ev) => {
    addFiles(ev.target.files);
    ev.target.value = '';
  });

  fileInput.addEventListener('change', (ev) => {
    addFiles(ev.target.files);
    ev.target.value = '';
  });

  clearQueueBtn.addEventListener('click', clearQueue);
  sendBtn.addEventListener('click', startUpload);

  sendMoreBtn.addEventListener('click', () => {
    clearQueue();
    doneCard.classList.add('hidden');
    pickerCard.classList.remove('hidden');
  });

  async function initSession() {
    if (!state.token) {
      showError('Token QR tidak ditemukan. Scan barcode QR dari notch laptop Windows.');
      return;
    }

    try {
      const res = await fetch(`/api/mobile/session?t=${encodeURIComponent(state.token)}`);
      const data = await res.json();
      if (!res.ok || !data.ok) {
        showError(data.error || 'QR Code sudah tidak berlaku. Scan ulang dari laptop Windows.');
        return;
      }

      pcNameEl.textContent = data.deviceName || 'Laptop Windows';
      state.maxConcurrent = data.maxConcurrent || 3;
      statusBadge.classList.add('connected');
      statusLabel.textContent = 'Wi-Fi Terhubung';

      // Notify Windows Notch immediately that iPhone scanned & connected!
      state.eventSource = new EventSource(`/api/mobile/events?t=${encodeURIComponent(state.token)}`);
      state.eventSource.onerror = () => {
        statusBadge.classList.remove('connected');
        statusLabel.textContent = 'Menyambung...';
      };
      state.eventSource.addEventListener('connected', () => {
        statusBadge.classList.add('connected');
        statusLabel.textContent = 'Wi-Fi Terhubung';
      });
    } catch {
      showError('Tidak bisa terhubung ke laptop Windows. Pastikan Wi-Fi sama dengan laptop.');
    }
  }

  initSession();
})();
