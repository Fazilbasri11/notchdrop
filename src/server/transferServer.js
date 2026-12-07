'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const QRCode = require('qrcode');
const Busboy = require('busboy');

const {
  listLanInterfaces,
  getPreferredInterface,
  getDeviceDisplayName
} = require('./network');
const {
  getDefaultSaveDir,
  ensureDirSync,
  sanitizeFilename,
  resolveUniqueFilePath,
  createTempFilePath,
  safeUnlink,
  getMimeType,
  isBrowserPreviewableImage,
  isPhotoOrImage
} = require('./storage');

const DEFAULT_PORT = 47821;
const MAX_RECENT_FILES = 100;
const PROGRESS_EMIT_INTERVAL_MS = 85;

function detectClientDevice(userAgent) {
  const ua = String(userAgent || '');
  if (/iPhone/i.test(ua)) return { name: 'iPhone', platform: 'apple' };
  if (/iPad/i.test(ua)) return { name: 'iPad', platform: 'apple' };
  if (/Macintosh|Mac OS X/i.test(ua)) return { name: 'Mac', platform: 'apple' };
  if (/Android/i.test(ua)) return { name: 'Android', platform: 'android' };
  if (/Windows/i.test(ua)) return { name: 'Windows', platform: 'windows' };
  return { name: 'Perangkat', platform: 'other' };
}

function isLoopbackAddress(remoteAddress) {
  if (!remoteAddress) return false;
  return (
    remoteAddress === '127.0.0.1' ||
    remoteAddress === '::1' ||
    remoteAddress === '::ffff:127.0.0.1'
  );
}

function constantTimeTokenMatch(expected, provided) {
  if (!expected || !provided || typeof provided !== 'string') return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error('Payload too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (err) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function sendStaticFile(res, baseDir, relativePath) {
  const normalized = path.normalize(relativePath).replace(/^(\.\.(\/|\\|$))+/, '');
  const fullPath = path.join(baseDir, normalized);
  if (!fullPath.startsWith(baseDir)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.stat(fullPath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': getMimeType(fullPath),
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache'
    });
    fs.createReadStream(fullPath).pipe(res);
  });
}

class NotchDropServer extends EventEmitter {
  constructor(options = {}) {
    super();
    this.port = options.port !== undefined ? options.port : DEFAULT_PORT;
    this.host = options.host || '0.0.0.0';
    this.saveDir = ensureDirSync(options.saveDir || getDefaultSaveDir());
    this.deviceName = options.deviceName || getDeviceDisplayName();
    this.rendererDir = options.rendererDir || path.join(__dirname, '..', 'renderer');
    this.mobileDir = options.mobileDir || path.join(__dirname, '..', 'mobile');

    this.token = this._generateToken();
    this.selectedIp = options.selectedIp || null;
    this.server = null;
    this.actualPort = null;

    this.notchSseClients = new Set();
    this.mobileClients = new Map(); // clientId -> { id, device, platform, connectedAt, res }
    this.recentFiles = []; // newest first
    this.filesById = new Map();
    this.activeBatches = new Map(); // batchId -> { ... }

    this.qrCache = { url: null, svg: '', dataUrl: '' };
  }

  _generateToken() {
    return crypto.randomBytes(12).toString('base64url');
  }

  _resolveActiveIp() {
    const interfaces = listLanInterfaces();
    if (this.selectedIp) {
      const exists = interfaces.find((iface) => iface.address === this.selectedIp);
      if (exists) return { ip: exists.address, interfaces };
      if (this.selectedIp === '127.0.0.1') {
        return { ip: '127.0.0.1', interfaces };
      }
    }
    const preferred = getPreferredInterface();
    return { ip: preferred.address, interfaces };
  }

  getShareUrl() {
    const { ip } = this._resolveActiveIp();
    const port = this.actualPort || this.port;
    return `http://${ip}:${port}/send?t=${encodeURIComponent(this.token)}`;
  }

  async _getQrPayload() {
    const url = this.getShareUrl();
    if (this.qrCache.url === url && this.qrCache.svg && this.qrCache.dataUrl) {
      return this.qrCache;
    }

    const qrOptions = {
      errorCorrectionLevel: 'M',
      margin: 2,
      color: {
        dark: '#0A0D14',
        light: '#FFFFFF'
      }
    };

    const [svg, dataUrl] = await Promise.all([
      QRCode.toString(url, { ...qrOptions, type: 'svg' }),
      QRCode.toDataURL(url, { ...qrOptions, width: 320 })
    ]);

    this.qrCache = { url, svg, dataUrl };
    return this.qrCache;
  }

  async getInfo() {
    const { ip, interfaces } = this._resolveActiveIp();
    const qr = await this._getQrPayload();
    return {
      deviceName: this.deviceName,
      port: this.actualPort || this.port,
      ip,
      interfaces,
      url: qr.url,
      shortUrl: `http://${ip}:${this.actualPort || this.port}`,
      qrSvg: qr.svg,
      qrDataUrl: qr.dataUrl,
      saveDir: this.saveDir,
      token: this.token,
      activeBatchesCount: this.activeBatches.size,
      connectedClients: this._listConnectedClients(),
      recentFiles: this.recentFiles.slice(0, 30)
    };
  }

  _listConnectedClients() {
    return Array.from(this.mobileClients.values()).map((c) => ({
      id: c.id,
      device: c.device,
      platform: c.platform,
      connectedAt: c.connectedAt
    }));
  }

  async setSelectedIp(ip) {
    this.selectedIp = ip || null;
    this.qrCache.url = null;
    const info = await this.getInfo();
    this._broadcastToNotch('qr-updated', info);
    return info;
  }

  async rotateToken() {
    this.token = this._generateToken();
    this.qrCache.url = null;
    // Disconnect old mobile SSE clients since token rotated
    for (const client of this.mobileClients.values()) {
      try {
        client.res.end();
      } catch {
        // ignore
      }
    }
    this.mobileClients.clear();
    const info = await this.getInfo();
    this._broadcastToNotch('qr-updated', info);
    return info;
  }

  _broadcastToNotch(eventName, data) {
    this.emit(eventName, data);
    const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of this.notchSseClients) {
      try {
        res.write(payload);
      } catch {
        this.notchSseClients.delete(res);
      }
    }
  }

  _extractToken(req, parsedUrl) {
    return (
      parsedUrl.searchParams.get('t') ||
      req.headers['x-notchdrop-token'] ||
      ''
    );
  }

  _isValidToken(req, parsedUrl) {
    return constantTimeTokenMatch(this.token, this._extractToken(req, parsedUrl));
  }

  _recordReceivedFile(record) {
    this.recentFiles.unshift(record);
    this.filesById.set(record.id, record);
    if (this.recentFiles.length > MAX_RECENT_FILES) {
      const removed = this.recentFiles.pop();
      if (removed) this.filesById.delete(removed.id);
    }
  }

  _updateBatchOnProgress(batchId, fileId, bytesReceived, fileTotalBytes) {
    const batch = this.activeBatches.get(batchId);
    if (!batch) return null;

    batch.fileBytes.set(fileId, bytesReceived);
    let receivedSum = 0;
    for (const val of batch.fileBytes.values()) {
      receivedSum += val;
    }
    if (fileTotalBytes > 0 && !batch.knownFileSizes.has(fileId)) {
      batch.knownFileSizes.set(fileId, fileTotalBytes);
    }
    const elapsedSec = Math.max((Date.now() - batch.startedAt) / 1000, 0.05);
    const speedBps = Math.round(receivedSum / elapsedSec);
    const totalBytes = Math.max(batch.totalBytes, receivedSum, 1);
    const percent = Math.min(100, Math.round((receivedSum / totalBytes) * 100));

    return {
      batchId,
      receivedBytes: receivedSum,
      totalBytes,
      completedFiles: batch.completedFiles,
      totalFiles: batch.totalFiles,
      percent,
      speedBps
    };
  }

  async _handleRequest(req, res) {
    // Low-latency TCP for fast LAN chunks
    if (req.socket && typeof req.socket.setNoDelay === 'function') {
      req.socket.setNoDelay(true);
    }

    const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;
    const method = req.method || 'GET';

    // Handle CORS preflight cleanly for local dev/tests
    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-NotchDrop-Token, X-File-Name, X-File-Size, X-File-Id, X-Batch-Id, X-Mime-Type'
      });
      res.end();
      return;
    }

    // ---------- Local / Notch UI Routes ----------
    if (method === 'GET' && (pathname === '/' || pathname === '/notch')) {
      res.writeHead(302, { Location: '/notch/' });
      res.end();
      return;
    }

    if (method === 'GET' && pathname === '/notch/') {
      sendStaticFile(res, this.rendererDir, 'index.html');
      return;
    }

    if (method === 'GET' && pathname.startsWith('/notch/')) {
      sendStaticFile(res, this.rendererDir, pathname.slice('/notch/'.length));
      return;
    }

    // ---------- Mobile / iPhone Sender Routes ----------
    if (method === 'GET' && (pathname === '/send' || pathname === '/send/')) {
      // Always serve index.html; the page validates token via /api/mobile/session
      // so invalid/expired QR shows a crisp glassmorphism "Scan Ulang" message.
      sendStaticFile(res, this.mobileDir, 'index.html');
      return;
    }

    if (method === 'GET' && pathname.startsWith('/mobile/')) {
      sendStaticFile(res, this.mobileDir, pathname.slice('/mobile/'.length));
      return;
    }

    // ---------- Local Notch Control APIs (loopback only) ----------
    if (pathname === '/api/info' && method === 'GET') {
      if (!isLoopbackAddress(req.socket.remoteAddress)) {
        sendJson(res, 403, { error: 'Forbidden' });
        return;
      }
      const info = await this.getInfo();
      sendJson(res, 200, info);
      return;
    }

    if (pathname === '/api/events' && method === 'GET') {
      if (!isLoopbackAddress(req.socket.remoteAddress)) {
        sendJson(res, 403, { error: 'Forbidden' });
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      });
      if (typeof res.flushHeaders === 'function') res.flushHeaders();
      if (req.socket && typeof req.socket.setKeepAlive === 'function') {
        req.socket.setKeepAlive(true, 15000);
      }
      res.write(': connected\n\n');
      this.notchSseClients.add(res);

      const info = await this.getInfo();
      res.write(`event: init\ndata: ${JSON.stringify(info)}\n\n`);

      const keepAlive = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch {
          clearInterval(keepAlive);
          this.notchSseClients.delete(res);
        }
      }, 20000);

      req.on('close', () => {
        clearInterval(keepAlive);
        this.notchSseClients.delete(res);
      });
      return;
    }

    if (pathname === '/api/network/select' && method === 'POST') {
      if (!isLoopbackAddress(req.socket.remoteAddress)) {
        sendJson(res, 403, { error: 'Forbidden' });
        return;
      }
      try {
        const body = await readJsonBody(req);
        const info = await this.setSelectedIp(body.ip);
        sendJson(res, 200, info);
      } catch (err) {
        sendJson(res, 400, { error: err.message });
      }
      return;
    }

    if (pathname === '/api/token/refresh' && method === 'POST') {
      if (!isLoopbackAddress(req.socket.remoteAddress)) {
        sendJson(res, 403, { error: 'Forbidden' });
        return;
      }
      const info = await this.rotateToken();
      sendJson(res, 200, info);
      return;
    }

    if (method === 'GET' && pathname.startsWith('/api/files/') && pathname.endsWith('/preview')) {
      if (!isLoopbackAddress(req.socket.remoteAddress)) {
        sendJson(res, 403, { error: 'Forbidden' });
        return;
      }
      const id = decodeURIComponent(pathname.slice('/api/files/'.length, -'/preview'.length));
      const record = this.filesById.get(id);
      if (!record || !fs.existsSync(record.path)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const stat = fs.statSync(record.path);
      res.writeHead(200, {
        'Content-Type': record.mimeType || getMimeType(record.savedName),
        'Content-Length': stat.size,
        'Cache-Control': 'private, max-age=300'
      });
      fs.createReadStream(record.path).pipe(res);
      return;
    }

    // ---------- Mobile Session & Transfer APIs (Token Authenticated) ----------
    if (pathname === '/api/mobile/session' && method === 'GET') {
      if (!this._isValidToken(req, parsedUrl)) {
        sendJson(res, 401, {
          ok: false,
          error: 'Sesi QR tidak valid atau sudah kedaluwarsa. Scan ulang QR di laptop Windows.'
        });
        return;
      }
      const deviceInfo = detectClientDevice(req.headers['user-agent']);
      sendJson(res, 200, {
        ok: true,
        deviceName: this.deviceName,
        clientDevice: deviceInfo.name,
        clientPlatform: deviceInfo.platform,
        maxConcurrent: 3,
        protocol: 'lan-wifi-stream'
      });
      return;
    }

    if (pathname === '/api/mobile/events' && method === 'GET') {
      if (!this._isValidToken(req, parsedUrl)) {
        sendJson(res, 401, { error: 'Invalid token' });
        return;
      }

      const deviceInfo = detectClientDevice(req.headers['user-agent']);
      const clientId = crypto.randomBytes(6).toString('hex');

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      });
      if (typeof res.flushHeaders === 'function') res.flushHeaders();
      res.write(`event: connected\ndata: ${JSON.stringify({ clientId, deviceName: this.deviceName })}\n\n`);

      const clientRecord = {
        id: clientId,
        device: deviceInfo.name,
        platform: deviceInfo.platform,
        connectedAt: Date.now(),
        res
      };
      this.mobileClients.set(clientId, clientRecord);

      this._broadcastToNotch('client-connected', {
        client: {
          id: clientRecord.id,
          device: clientRecord.device,
          platform: clientRecord.platform,
          connectedAt: clientRecord.connectedAt
        },
        connectedClients: this._listConnectedClients()
      });

      const keepAlive = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch {
          clearInterval(keepAlive);
        }
      }, 20000);

      req.on('close', () => {
        clearInterval(keepAlive);
        if (this.mobileClients.delete(clientId)) {
          this._broadcastToNotch('client-disconnected', {
            clientId,
            connectedClients: this._listConnectedClients()
          });
        }
      });
      return;
    }

    if (pathname === '/api/batch/start' && method === 'POST') {
      if (!this._isValidToken(req, parsedUrl)) {
        sendJson(res, 401, { error: 'Invalid token' });
        return;
      }
      try {
        const body = await readJsonBody(req);
        const batchId = String(body.batchId || crypto.randomBytes(8).toString('hex'));
        const totalFiles = Math.max(1, Number(body.totalFiles) || 1);
        const totalBytes = Math.max(0, Number(body.totalBytes) || 0);
        const deviceInfo = detectClientDevice(req.headers['user-agent']);

        const batch = {
          batchId,
          totalFiles,
          totalBytes,
          completedFiles: 0,
          startedAt: Date.now(),
          device: deviceInfo.name,
          platform: deviceInfo.platform,
          fileBytes: new Map(),
          knownFileSizes: new Map(),
          files: []
        };
        this.activeBatches.set(batchId, batch);

        this._broadcastToNotch('batch-start', {
          batchId,
          totalFiles,
          totalBytes,
          device: batch.device,
          platform: batch.platform,
          files: Array.isArray(body.files) ? body.files.slice(0, 50) : []
        });

        sendJson(res, 200, { ok: true, batchId });
      } catch (err) {
        sendJson(res, 400, { error: err.message });
      }
      return;
    }

    if (pathname === '/api/upload-stream' && method === 'POST') {
      if (!this._isValidToken(req, parsedUrl)) {
        sendJson(res, 401, { error: 'Invalid token' });
        return;
      }
      await this._handleRawStreamUpload(req, res, parsedUrl);
      return;
    }

    if (pathname === '/api/upload' && method === 'POST') {
      if (!this._isValidToken(req, parsedUrl)) {
        sendJson(res, 401, { error: 'Invalid token' });
        return;
      }
      await this._handleMultipartUpload(req, res, parsedUrl);
      return;
    }

    if (pathname === '/api/batch/complete' && method === 'POST') {
      if (!this._isValidToken(req, parsedUrl)) {
        sendJson(res, 401, { error: 'Invalid token' });
        return;
      }
      try {
        const body = await readJsonBody(req);
        const batchId = String(body.batchId || '');
        const batch = this.activeBatches.get(batchId);
        if (!batch) {
          sendJson(res, 200, { ok: true });
          return;
        }
        const durationMs = Math.max(1, Date.now() - batch.startedAt);
        const totalReceivedBytes = batch.files.reduce((sum, f) => sum + f.size, 0);
        const avgSpeedBps = Math.round((totalReceivedBytes * 1000) / durationMs);

        const summary = {
          batchId,
          device: batch.device,
          totalFiles: batch.files.length,
          totalBytes: totalReceivedBytes,
          durationMs,
          avgSpeedBps,
          saveDir: this.saveDir,
          files: batch.files
        };

        this.activeBatches.delete(batchId);
        this._broadcastToNotch('batch-complete', summary);
        sendJson(res, 200, { ok: true, summary });
      } catch (err) {
        sendJson(res, 400, { error: err.message });
      }
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  }

  /**
   * High-speed raw binary streaming upload:
   * Streams incoming request body directly to disk with zero buffering overhead.
   */
  _handleRawStreamUpload(req, res, parsedUrl) {
    return new Promise((resolve) => {
      const rawNameHeader = req.headers['x-file-name'] || parsedUrl.searchParams.get('name') || 'photo.bin';
      let decodedName = String(rawNameHeader);
      try {
        decodedName = decodeURIComponent(decodedName);
      } catch {
        // Keep original if malformed URI encoding
      }

      const sanitizedName = sanitizeFilename(decodedName);
      const batchId = String(req.headers['x-batch-id'] || parsedUrl.searchParams.get('batchId') || '');
      const fileId = String(req.headers['x-file-id'] || crypto.randomBytes(6).toString('hex'));
      const expectedSize = Math.max(
        0,
        Number(req.headers['x-file-size'] || req.headers['content-length'] || 0)
      );
      const mimeType = String(req.headers['x-mime-type'] || getMimeType(sanitizedName));

      const tempPath = createTempFilePath(this.saveDir);
      const writeStream = fs.createWriteStream(tempPath, { highWaterMark: 256 * 1024 });

      const startedAt = Date.now();
      let receivedBytes = 0;
      let lastProgressAt = 0;
      let finished = false;

      const fail = (statusCode, message) => {
        if (finished) return;
        finished = true;
        writeStream.destroy();
        safeUnlink(tempPath);
        this._broadcastToNotch('transfer-error', { batchId, fileId, name: sanitizedName, error: message });
        if (!res.headersSent) {
          sendJson(res, statusCode, { ok: false, error: message });
        }
        resolve();
      };

      req.on('aborted', () => fail(499, 'Upload dibatalkan oleh pengirim'));
      req.on('error', (err) => fail(500, err.message || 'Kesalahan jaringan saat upload'));
      writeStream.on('error', (err) => fail(500, err.message || 'Gagal menulis file ke disk'));

      req.on('data', (chunk) => {
        receivedBytes += chunk.length;
        const now = Date.now();
        if (now - lastProgressAt >= PROGRESS_EMIT_INTERVAL_MS) {
          lastProgressAt = now;
          const batchProgress = batchId
            ? this._updateBatchOnProgress(batchId, fileId, receivedBytes, expectedSize)
            : null;
          const elapsedSec = Math.max((now - startedAt) / 1000, 0.05);
          this._broadcastToNotch('file-progress', {
            batchId,
            fileId,
            name: sanitizedName,
            receivedBytes,
            totalBytes: expectedSize || receivedBytes,
            speedBps: Math.round(receivedBytes / elapsedSec),
            batch: batchProgress
          });
        }
      });

      writeStream.on('finish', () => {
        if (finished) return;
        finished = true;
        try {
          const { savedName, fullPath } = resolveUniqueFilePath(this.saveDir, sanitizedName);
          fs.renameSync(tempPath, fullPath);

          const durationMs = Math.max(1, Date.now() - startedAt);
          const speedBps = Math.round((receivedBytes * 1000) / durationMs);
          const recordId = crypto.randomBytes(8).toString('hex');

          const record = {
            id: recordId,
            fileId,
            batchId,
            originalName: decodedName,
            savedName,
            path: fullPath,
            size: receivedBytes,
            mimeType,
            isImage: isBrowserPreviewableImage(savedName),
            isPhoto: isPhotoOrImage(savedName),
            previewUrl: isBrowserPreviewableImage(savedName)
              ? `/api/files/${encodeURIComponent(recordId)}/preview`
              : null,
            receivedAt: Date.now(),
            durationMs,
            speedBps
          };

          this._recordReceivedFile(record);

          let batchProgress = null;
          if (batchId && this.activeBatches.has(batchId)) {
            const batch = this.activeBatches.get(batchId);
            batch.completedFiles += 1;
            batch.files.push(record);
            batchProgress = this._updateBatchOnProgress(batchId, fileId, receivedBytes, receivedBytes);
          }

          this._broadcastToNotch('file-received', {
            file: record,
            batch: batchProgress
          });

          sendJson(res, 200, { ok: true, file: record });
          resolve();
        } catch (err) {
          safeUnlink(tempPath);
          sendJson(res, 500, { ok: false, error: err.message });
          resolve();
        }
      });

      req.pipe(writeStream);
    });
  }

  /**
   * Standard multipart/form-data streaming upload (supports multiple files in a single POST).
   */
  _handleMultipartUpload(req, res, parsedUrl) {
    return new Promise((resolve) => {
      const contentType = req.headers['content-type'] || '';
      if (!contentType.includes('multipart/form-data')) {
        sendJson(res, 400, { ok: false, error: 'Expected multipart/form-data' });
        resolve();
        return;
      }

      const batchId = String(req.headers['x-batch-id'] || parsedUrl.searchParams.get('batchId') || crypto.randomBytes(6).toString('hex'));
      const startedAt = Date.now();
      const fileTasks = [];
      const savedRecords = [];
      let hadError = false;

      let busboy;
      try {
        busboy = Busboy({
          headers: req.headers,
          highWaterMark: 256 * 1024
        });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
        resolve();
        return;
      }

      busboy.on('file', (_fieldName, fileStream, info) => {
        const rawName = (info && info.filename) || 'upload.bin';
        const mimeType = (info && info.mimeType) || getMimeType(rawName);
        const sanitizedName = sanitizeFilename(rawName);
        const tempPath = createTempFilePath(this.saveDir);
        const writeStream = fs.createWriteStream(tempPath, { highWaterMark: 256 * 1024 });
        const fileStart = Date.now();
        let fileBytes = 0;

        const task = new Promise((resTask, rejTask) => {
          fileStream.on('data', (chunk) => {
            fileBytes += chunk.length;
          });
          fileStream.on('error', (err) => {
            writeStream.destroy();
            safeUnlink(tempPath);
            rejTask(err);
          });
          writeStream.on('error', (err) => {
            safeUnlink(tempPath);
            rejTask(err);
          });
          writeStream.on('finish', () => {
            try {
              const { savedName, fullPath } = resolveUniqueFilePath(this.saveDir, sanitizedName);
              fs.renameSync(tempPath, fullPath);
              const durationMs = Math.max(1, Date.now() - fileStart);
              const recordId = crypto.randomBytes(8).toString('hex');
              const record = {
                id: recordId,
                fileId: recordId,
                batchId,
                originalName: rawName,
                savedName,
                path: fullPath,
                size: fileBytes,
                mimeType,
                isImage: isBrowserPreviewableImage(savedName),
                isPhoto: isPhotoOrImage(savedName),
                previewUrl: isBrowserPreviewableImage(savedName)
                  ? `/api/files/${encodeURIComponent(recordId)}/preview`
                  : null,
                receivedAt: Date.now(),
                durationMs,
                speedBps: Math.round((fileBytes * 1000) / durationMs)
              };
              this._recordReceivedFile(record);
              savedRecords.push(record);
              this._broadcastToNotch('file-received', { file: record, batch: null });
              resTask(record);
            } catch (err) {
              safeUnlink(tempPath);
              rejTask(err);
            }
          });
          fileStream.pipe(writeStream);
        });

        fileTasks.push(task);
      });

      busboy.on('error', (err) => {
        hadError = true;
        if (!res.headersSent) {
          sendJson(res, 500, { ok: false, error: err.message });
        }
        resolve();
      });

      busboy.on('close', async () => {
        if (hadError) return;
        try {
          await Promise.all(fileTasks);
          const durationMs = Math.max(1, Date.now() - startedAt);
          const totalBytes = savedRecords.reduce((s, r) => s + r.size, 0);
          const summary = {
            batchId,
            device: detectClientDevice(req.headers['user-agent']).name,
            totalFiles: savedRecords.length,
            totalBytes,
            durationMs,
            avgSpeedBps: Math.round((totalBytes * 1000) / durationMs),
            saveDir: this.saveDir,
            files: savedRecords
          };
          this._broadcastToNotch('batch-complete', summary);
          sendJson(res, 200, { ok: true, files: savedRecords, summary });
        } catch (err) {
          if (!res.headersSent) {
            sendJson(res, 500, { ok: false, error: err.message });
          }
        }
        resolve();
      });

      req.pipe(busboy);
    });
  }

  async start() {
    if (this.server) return this.getInfo();

    this.server = http.createServer((req, res) => {
      this._handleRequest(req, res).catch((err) => {
        if (!res.headersSent) {
          sendJson(res, 500, { error: err.message || 'Internal Server Error' });
        }
      });
    });

    this.server.keepAliveTimeout = 65000;
    this.server.headersTimeout = 66000;
    this.server.requestTimeout = 0;

    await new Promise((resolve, reject) => {
      const onError = (err) => {
        // If preferred port is busy, fall back to ephemeral OS port
        if (err.code === 'EADDRINUSE' && this.port !== 0) {
          this.port = 0;
          this.server.listen(0, this.host);
          return;
        }
        reject(err);
      };
      this.server.on('error', onError);
      this.server.listen(this.port, this.host, () => {
        this.server.off('error', onError);
        const addr = this.server.address();
        this.actualPort = typeof addr === 'object' && addr ? addr.port : this.port;
        resolve();
      });
    });

    return this.getInfo();
  }

  async stop() {
    for (const res of this.notchSseClients) {
      try {
        res.end();
      } catch {
        // ignore
      }
    }
    this.notchSseClients.clear();

    for (const client of this.mobileClients.values()) {
      try {
        client.res.end();
      } catch {
        // ignore
      }
    }
    this.mobileClients.clear();

    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    await new Promise((resolve) => {
      srv.close(() => resolve());
      if (typeof srv.closeAllConnections === 'function') {
        srv.closeAllConnections();
      }
    });
  }
}

module.exports = {
  NotchDropServer,
  DEFAULT_PORT,
  detectClientDevice,
  isLoopbackAddress
};
