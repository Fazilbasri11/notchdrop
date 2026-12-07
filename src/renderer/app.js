'use strict';

(function () {
  const api = window.notchAPI || null;
  const isElectron = Boolean(api && api.isElectron);

  if (!isElectron) {
    document.body.classList.add('preview-mode');
  }

  const notchShell = document.getElementById('notchShell');
  const notchPill = document.getElementById('notchPill');
  const notchBody = document.getElementById('notchBody');
  const pillTitle = document.getElementById('pillTitle');
  const pillMeta = document.getElementById('pillMeta');
  const pillDot = document.getElementById('pillDot');
  const pillProgressSvg = document.getElementById('pillProgressSvg');
  const pillRingBar = document.getElementById('pillRingBar');

  const collapseHeaderTrigger = document.getElementById('collapseHeaderTrigger');
  const closeNotchBtn = document.getElementById('closeNotchBtn');
  const openFolderBtn = document.getElementById('openFolderBtn');
  const footerOpenFolderBtn = document.getElementById('footerOpenFolderBtn');
  const refreshQrBtn = document.getElementById('refreshQrBtn');
  const copyUrlBtn = document.getElementById('copyUrlBtn');

  const connectionStatusText = document.getElementById('connectionStatusText');
  const tabQr = document.getElementById('tabQr');
  const tabFiles = document.getElementById('tabFiles');
  const receivedCountBadge = document.getElementById('receivedCountBadge');

  const qrView = document.getElementById('qrView');
  const filesView = document.getElementById('filesView');
  const transferView = document.getElementById('transferView');

  const qrContainer = document.getElementById('qrContainer');
  const lanUrlText = document.getElementById('lanUrlText');
  const networkSelectWrap = document.getElementById('networkSelectWrap');
  const networkSelect = document.getElementById('networkSelect');

  const transferRingBar = document.getElementById('transferRingBar');
  const transferPercent = document.getElementById('transferPercent');
  const transferHeadline = document.getElementById('transferHeadline');
  const transferCurrentFile = document.getElementById('transferCurrentFile');
  const transferCount = document.getElementById('transferCount');
  const transferSpeed = document.getElementById('transferSpeed');

  const batchToast = document.getElementById('batchToast');
  const filesList = document.getElementById('filesList');

  const PILL_CIRCUMFERENCE = 56.55;
  const BIG_CIRCUMFERENCE = 219.91;

  const state = {
    baseUrl: '',
    expanded: false,
    activeTab: 'qr',
    transferring: false,
    info: null,
    connectedClients: [],
    recentFiles: [],
    doneTimer: null,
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
    if (val <= 0) return 'LAN';
    if (val < 1024 * 1024) return `${(val / 1024).toFixed(0)} KB/s`;
    return `${(val / (1024 * 1024)).toFixed(1)} MB/s`;
  }

  function getExtBadge(filename) {
    const idx = String(filename || '').lastIndexOf('.');
    if (idx === -1) return 'FILE';
    return filename.slice(idx + 1, idx + 5).toUpperCase();
  }

  function setExpanded(next) {
    state.expanded = Boolean(next);
    notchShell.dataset.state = state.expanded ? 'expanded' : 'compact';
    notchPill.setAttribute('aria-expanded', String(state.expanded));
    notchBody.setAttribute('aria-hidden', String(!state.expanded));

    if (isElectron && !state.expanded) {
      api.setMouseIgnore(true);
    }
  }

  function setActiveTab(tab) {
    state.activeTab = tab;
    tabQr.classList.toggle('active', tab === 'qr');
    tabFiles.classList.toggle('active', tab === 'files');
    qrView.classList.toggle('hidden', tab !== 'qr');
    filesView.classList.toggle('hidden', tab !== 'files');
  }

  function updateCompactPill() {
    if (state.transferring) {
      notchShell.dataset.activity = 'transferring';
      pillDot.classList.add('hidden');
      pillProgressSvg.classList.remove('hidden');
      return;
    }

    pillProgressSvg.classList.add('hidden');
    pillDot.classList.remove('hidden');

    if (state.connectedClients.length > 0) {
      const first = state.connectedClients[0];
      notchShell.dataset.activity = 'connected';
      pillTitle.textContent = `${first.device} Terhubung`;
      pillMeta.textContent = 'Siap';
      connectionStatusText.textContent = `${first.device} terhubung • Wi-Fi LAN`;
      connectionStatusText.className = 'brand-status connected';
    } else {
      notchShell.dataset.activity = 'idle';
      pillTitle.textContent = 'NotchDrop';
      pillMeta.textContent = state.recentFiles.length > 0 ? `${state.recentFiles.length} file` : 'QR';
      connectionStatusText.textContent = 'Siap Scan • Wi-Fi LAN';
      connectionStatusText.className = 'brand-status';
    }
  }

  function setProgressRings(percent) {
    const clamped = Math.max(0, Math.min(100, Number(percent) || 0));
    const pillOffset = PILL_CIRCUMFERENCE * (1 - clamped / 100);
    const bigOffset = BIG_CIRCUMFERENCE * (1 - clamped / 100);
    pillRingBar.style.strokeDashoffset = pillOffset.toFixed(2);
    transferRingBar.style.strokeDashoffset = bigOffset.toFixed(2);
    transferPercent.textContent = `${clamped}%`;
  }

  let transferWatchdog = null;

  function scheduleTransferWatchdog() {
    clearTimeout(transferWatchdog);
    if (!state.transferring) return;
    transferWatchdog = setTimeout(() => {
      if (state.transferring) {
        syncFromServer(true);
      }
    }, 2000);
  }

  async function syncFromServer(reconcileTransfer = false) {
    if (!state.baseUrl) return;
    try {
      const res = await fetch(`${state.baseUrl}/api/info`, { cache: 'no-store' });
      if (!res.ok) return;
      const info = await res.json();
      const wasTransferring = state.transferring;
      renderInfo(info);
      if ((wasTransferring || reconcileTransfer) && info.activeBatchesCount === 0 && wasTransferring) {
        state.transferring = false;
        clearTimeout(transferWatchdog);
        setProgressRings(100);
        transferView.classList.add('hidden');
        setActiveTab('files');
        setExpanded(true);
        updateCompactPill();
      }
    } catch {
      // ignore transient fetch errors
    }
  }

  function renderInfo(info) {
    if (!info) return;
    const wasTransferring = state.transferring;
    state.info = info;
    state.connectedClients = Array.isArray(info.connectedClients) ? info.connectedClients : [];
    if (Array.isArray(info.recentFiles)) {
      state.recentFiles = info.recentFiles;
    }

    if (wasTransferring && info.activeBatchesCount === 0) {
      state.transferring = false;
      clearTimeout(transferWatchdog);
      setProgressRings(100);
      transferView.classList.add('hidden');
      setActiveTab('files');
      setExpanded(true);
    }

    if (info.qrSvg) {
      qrContainer.innerHTML = info.qrSvg;
    } else if (info.qrDataUrl) {
      qrContainer.innerHTML = `<img src="${info.qrDataUrl}" alt="QR Code NotchDrop" />`;
    }

    lanUrlText.textContent = info.url || info.shortUrl || '';
    lanUrlText.title = info.url || '';

    const interfaces = Array.isArray(info.interfaces) ? info.interfaces : [];
    if (interfaces.length > 1) {
      networkSelectWrap.classList.remove('hidden');
      networkSelect.innerHTML = '';
      for (const iface of interfaces) {
        const opt = document.createElement('option');
        opt.value = iface.address;
        opt.textContent = iface.label;
        if (iface.address === info.ip) opt.selected = true;
        networkSelect.appendChild(opt);
      }
    } else {
      networkSelectWrap.classList.add('hidden');
    }

    renderFiles();
    updateCompactPill();
  }

  function renderFiles() {
    receivedCountBadge.textContent = String(state.recentFiles.length);

    if (state.recentFiles.length === 0) {
      filesList.innerHTML = `
        <div class="empty-files">
          <p class="empty-title">Belum ada file diterima</p>
          <p class="empty-sub">Scan QR dengan iPhone untuk mengirim foto &amp; file dengan cepat.</p>
        </div>
      `;
      return;
    }

    filesList.innerHTML = '';
    for (const file of state.recentFiles) {
      const item = document.createElement('div');
      item.className = 'file-item';

      if (file.isImage && file.previewUrl) {
        const img = document.createElement('img');
        img.className = 'file-thumb';
        const previewSrc = `${state.baseUrl}${file.previewUrl}`;
        img.src = previewSrc;
        img.alt = file.savedName;
        img.dataset.retried = '0';
        img.addEventListener('error', () => {
          if (img.dataset.retried === '0') {
            img.dataset.retried = '1';
            setTimeout(() => {
              img.src = `${previewSrc}?r=${Date.now()}`;
            }, 350);
          }
        });
        item.appendChild(img);
      } else {
        const badge = document.createElement('div');
        badge.className = 'file-thumb';
        badge.textContent = getExtBadge(file.savedName);
        item.appendChild(badge);
      }

      const infoEl = document.createElement('div');
      infoEl.className = 'file-info';

      const nameEl = document.createElement('div');
      nameEl.className = 'file-name';
      nameEl.textContent = file.savedName;
      nameEl.title = file.savedName;

      const subEl = document.createElement('div');
      subEl.className = 'file-sub';
      subEl.textContent = `${formatBytes(file.size)} • ${formatSpeed(file.speedBps)}`;

      infoEl.appendChild(nameEl);
      infoEl.appendChild(subEl);
      item.appendChild(infoEl);

      if (isElectron) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'file-open-btn';
        btn.textContent = 'Buka';
        btn.addEventListener('click', () => api.openFile(file.path));
        item.appendChild(btn);
      }

      filesList.appendChild(item);
    }
  }

  function connectEvents() {
    if (state.eventSource) {
      state.eventSource.close();
    }
    const es = new EventSource(`${state.baseUrl}/api/events`);
    state.eventSource = es;

    es.addEventListener('init', (ev) => {
      try {
        renderInfo(JSON.parse(ev.data));
      } catch {
        // ignore parse errors
      }
    });

    es.addEventListener('qr-updated', (ev) => {
      try {
        renderInfo(JSON.parse(ev.data));
      } catch {
        // ignore
      }
    });

    es.addEventListener('client-connected', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        state.connectedClients = data.connectedClients || [];
        updateCompactPill();
      } catch {
        // ignore
      }
    });

    es.addEventListener('client-disconnected', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        state.connectedClients = data.connectedClients || [];
        updateCompactPill();
      } catch {
        // ignore
      }
    });

    es.addEventListener('batch-start', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        clearTimeout(state.doneTimer);
        state.transferring = true;
        scheduleTransferWatchdog();
        transferView.classList.remove('hidden');
        transferHeadline.textContent = `Menerima dari ${data.device || 'iPhone'}...`;
        transferCurrentFile.textContent = `${data.totalFiles} file sedang ditransfer`;
        transferCount.textContent = `0 / ${data.totalFiles} file`;
        transferSpeed.textContent = 'LAN Cepat';
        setProgressRings(2);
        pillTitle.textContent = `Menerima 0/${data.totalFiles}`;
        pillMeta.textContent = 'LAN';
        connectionStatusText.textContent = `Menerima ${data.totalFiles} file...`;
        connectionStatusText.className = 'brand-status transferring';
        updateCompactPill();
        setExpanded(true);
      } catch {
        // ignore
      }
    });

    es.addEventListener('file-progress', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        state.transferring = true;
        scheduleTransferWatchdog();
        transferView.classList.remove('hidden');
        transferCurrentFile.textContent = data.name || 'Mengirim file...';
        const batch = data.batch;
        if (batch) {
          setProgressRings(batch.percent);
          transferCount.textContent = `${batch.completedFiles} / ${batch.totalFiles} file`;
          const speedLabel = formatSpeed(batch.speedBps);
          transferSpeed.textContent = speedLabel;
          pillTitle.textContent = `Menerima ${batch.completedFiles}/${batch.totalFiles}`;
          pillMeta.textContent = speedLabel;
        } else {
          const pct = data.totalBytes > 0 ? Math.min(100, Math.round((data.receivedBytes / data.totalBytes) * 100)) : 50;
          setProgressRings(pct);
          transferSpeed.textContent = formatSpeed(data.speedBps);
        }
        updateCompactPill();
      } catch {
        // ignore
      }
    });

    es.addEventListener('file-received', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        scheduleTransferWatchdog();
        if (data.file) {
          state.recentFiles = state.recentFiles.filter((f) => f.id !== data.file.id);
          state.recentFiles.unshift(data.file);
          renderFiles();
        }
        if (data.batch) {
          setProgressRings(data.batch.percent);
          transferCount.textContent = `${data.batch.completedFiles} / ${data.batch.totalFiles} file`;
          transferSpeed.textContent = formatSpeed(data.batch.speedBps);
        }
      } catch {
        // ignore
      }
    });

    es.addEventListener('batch-complete', (ev) => {
      try {
        const summary = JSON.parse(ev.data);
        state.transferring = false;
        clearTimeout(transferWatchdog);
        setProgressRings(100);
        transferView.classList.add('hidden');
        if (Array.isArray(summary.files) && summary.files.length > 0) {
          for (const f of summary.files) {
            state.recentFiles = state.recentFiles.filter((existing) => existing.id !== f.id);
            state.recentFiles.unshift(f);
          }
          renderFiles();
        }
        setActiveTab('files');
        setExpanded(true);

        const count = summary.totalFiles || 0;
        const totalSize = formatBytes(summary.totalBytes || 0);
        const speed = formatSpeed(summary.avgSpeedBps || 0);
        batchToast.textContent = `${count} file diterima (${totalSize} • ${speed})`;
        batchToast.classList.remove('hidden');

        notchShell.dataset.activity = 'done';
        pillTitle.textContent = `${count} File Diterima`;
        pillMeta.textContent = totalSize;
        connectionStatusText.textContent = `${count} file tersimpan di Downloads/NotchDrop`;
        connectionStatusText.className = 'brand-status connected';

        clearTimeout(state.doneTimer);
        state.doneTimer = setTimeout(() => {
          batchToast.classList.add('hidden');
          updateCompactPill();
        }, 12000);
      } catch {
        // ignore
      }
    });
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      syncFromServer(true);
    }
  });
  window.addEventListener('focus', () => {
    syncFromServer(true);
  });

  // Click-through mouse handling for Electron transparent overlay
  if (isElectron) {
    notchShell.addEventListener('mouseenter', () => api.setMouseIgnore(false));
    notchShell.addEventListener('mouseleave', () => {
      if (!state.expanded) {
        api.setMouseIgnore(true);
      }
    });
    api.onWindowBlur(() => {
      if (!state.transferring) {
        setExpanded(false);
      }
    });
    api.onToggleExpand(() => {
      setExpanded(!state.expanded);
    });
  }

  // Click compact notch pill -> expand & show QR code immediately
  notchPill.addEventListener('click', () => {
    if (!state.transferring) {
      setActiveTab('qr');
    }
    setExpanded(true);
  });

  collapseHeaderTrigger.addEventListener('click', () => setExpanded(false));
  closeNotchBtn.addEventListener('click', () => setExpanded(false));

  tabQr.addEventListener('click', () => setActiveTab('qr'));
  tabFiles.addEventListener('click', () => setActiveTab('files'));

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && state.expanded) {
      setExpanded(false);
    }
  });

  copyUrlBtn.addEventListener('click', async () => {
    const url = state.info && state.info.url;
    if (!url) return;
    try {
      if (isElectron) {
        await api.copyText(url);
      } else if (navigator.clipboard) {
        await navigator.clipboard.writeText(url);
      }
      copyUrlBtn.textContent = 'Tersalin';
      setTimeout(() => {
        copyUrlBtn.textContent = 'Salin';
      }, 1500);
    } catch {
      copyUrlBtn.textContent = 'Gagal';
    }
  });

  refreshQrBtn.addEventListener('click', async () => {
    try {
      const res = await fetch(`${state.baseUrl}/api/token/refresh`, { method: 'POST' });
      if (res.ok) {
        const info = await res.json();
        renderInfo(info);
      }
    } catch {
      // ignore
    }
  });

  networkSelect.addEventListener('change', async () => {
    const ip = networkSelect.value;
    try {
      const res = await fetch(`${state.baseUrl}/api/network/select`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ip })
      });
      if (res.ok) {
        const info = await res.json();
        renderInfo(info);
      }
    } catch {
      // ignore
    }
  });

  const handleOpenFolder = () => {
    if (isElectron) {
      api.openFolder();
    } else if (state.info && state.info.saveDir) {
      batchToast.textContent = `Folder simpan: ${state.info.saveDir}`;
      batchToast.classList.remove('hidden');
    }
  };
  openFolderBtn.addEventListener('click', handleOpenFolder);
  footerOpenFolderBtn.addEventListener('click', handleOpenFolder);

  async function init() {
    try {
      if (isElectron) {
        const config = await api.getServerConfig();
        state.baseUrl = config.baseUrl;
        if (config.info) renderInfo(config.info);
      } else {
        state.baseUrl = window.location.origin;
        const res = await fetch(`${state.baseUrl}/api/info`);
        if (res.ok) {
          renderInfo(await res.json());
        }
      }
      connectEvents();
    } catch (err) {
      qrContainer.innerHTML = '<div class="qr-loading">Server tidak aktif</div>';
    }
  }

  init();
})();
