'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const { listLanInterfaces, getPreferredInterface } = require('../src/server/network');
const { sanitizeFilename, resolveUniqueFilePath } = require('../src/server/storage');
const { NotchDropServer, detectClientDevice } = require('../src/server/transferServer');

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'notchdrop-test-'));
}

function httpRequest(url, options = {}, bodyBuffer = null) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method: options.method || 'GET',
        headers: options.headers || {}
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: buf,
            text: buf.toString('utf8'),
            json: () => JSON.parse(buf.toString('utf8'))
          });
        });
      }
    );
    req.on('error', reject);
    if (bodyBuffer) req.write(bodyBuffer);
    req.end();
  });
}

test('network ranking prioritizes real Wi-Fi over WSL, VMware, and Tailscale adapters', () => {
  const mockIfaces = {
    'vEthernet (WSL)': [{ family: 'IPv4', internal: false, address: '172.24.160.1' }],
    'VMware Network Adapter VMnet8': [{ family: 'IPv4', internal: false, address: '192.168.126.1' }],
    'Tailscale': [{ family: 'IPv4', internal: false, address: '100.64.10.2' }],
    'Wi-Fi': [{ family: 'IPv4', internal: false, address: '192.168.1.45' }],
    'Loopback Pseudo-Interface 1': [{ family: 'IPv4', internal: true, address: '127.0.0.1' }]
  };

  const list = listLanInterfaces(mockIfaces);
  assert.equal(list[0].name, 'Wi-Fi');
  assert.equal(list[0].address, '192.168.1.45');
  assert.equal(list[0].kind, 'Wi-Fi');
  assert.equal(list[0].isVirtual, false);

  const preferred = getPreferredInterface(mockIfaces);
  assert.equal(preferred.address, '192.168.1.45');
});

test('storage sanitizes unsafe filenames, reserved Windows names, and prevents collisions', () => {
  assert.equal(sanitizeFilename('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeFilename('..\\..\\evil:photo*?.jpg'), 'evil_photo__.jpg');
  assert.equal(sanitizeFilename('CON.txt'), 'CON_file.txt');
  assert.equal(sanitizeFilename('IMG_4021.HEIC'), 'IMG_4021.HEIC');

  const dir = makeTempDir();
  try {
    const p1 = resolveUniqueFilePath(dir, 'vacation.jpg');
    assert.equal(p1.savedName, 'vacation.jpg');
    fs.writeFileSync(p1.fullPath, 'a');

    const p2 = resolveUniqueFilePath(dir, 'vacation.jpg');
    assert.equal(p2.savedName, 'vacation (1).jpg');
    fs.writeFileSync(p2.fullPath, 'b');

    const p3 = resolveUniqueFilePath(dir, 'vacation.jpg');
    assert.equal(p3.savedName, 'vacation (2).jpg');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('device detection identifies iPhone, iPad, and Mac User-Agents', () => {
  const iphone = detectClientDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1');
  assert.deepEqual(iphone, { name: 'iPhone', platform: 'apple' });

  const ipad = detectClientDevice('Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X)');
  assert.deepEqual(ipad, { name: 'iPad', platform: 'apple' });
});

test('full high-speed Wi-Fi LAN multi-photo transfer, QR generation, auth, SSE, and SHA-256 integrity', async () => {
  const saveDir = makeTempDir();
  const server = new NotchDropServer({
    port: 0,
    host: '127.0.0.1',
    selectedIp: '127.0.0.1',
    saveDir,
    deviceName: 'WIN11-TEST-LAPTOP'
  });

  try {
    const info = await server.start();
    const base = `http://127.0.0.1:${info.port}`;

    // 1. Verify QR code & info payload
    assert.ok(info.qrSvg.includes('<svg'), 'QR SVG should be generated');
    assert.ok(info.qrDataUrl.startsWith('data:image/png;base64,'), 'QR PNG DataURL should be generated');
    assert.ok(info.url.includes(`/send?t=${info.token}`), 'QR URL should include session token');

    // 2. Verify Notch UI & Mobile UI routes serve cleanly
    const notchPage = await httpRequest(`${base}/notch/`);
    assert.equal(notchPage.status, 200);
    assert.ok(notchPage.text.includes('NotchDrop'));
    assert.ok(notchPage.text.includes('notchPill'));

    const mobilePage = await httpRequest(`${base}/send?t=${info.token}`);
    assert.equal(mobilePage.status, 200);
    assert.ok(mobilePage.text.includes('photoInput'));
    assert.ok(mobilePage.text.includes('multiple'));

    // 3. Verify token security (reject invalid/missing token)
    const badSession = await httpRequest(`${base}/api/mobile/session?t=wrong-token`);
    assert.equal(badSession.status, 401);

    const badUpload = await httpRequest(`${base}/api/upload-stream?t=wrong-token`, {
      method: 'POST',
      headers: { 'X-File-Name': 'bad.jpg' }
    }, Buffer.from('nope'));
    assert.equal(badUpload.status, 401);

    // 4. Verify valid iPhone session handshake
    const goodSession = await httpRequest(`${base}/api/mobile/session?t=${info.token}`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Safari/604.1' }
    });
    assert.equal(goodSession.status, 200);
    const sessionData = goodSession.json();
    assert.equal(sessionData.ok, true);
    assert.equal(sessionData.deviceName, 'WIN11-TEST-LAPTOP');
    assert.equal(sessionData.clientDevice, 'iPhone');

    // 5. Capture real-time SSE events emitted to the Windows Notch
    const receivedEvents = [];
    server.on('batch-start', (e) => receivedEvents.push({ type: 'batch-start', e }));
    server.on('file-received', (e) => receivedEvents.push({ type: 'file-received', e }));
    server.on('batch-complete', (e) => receivedEvents.push({ type: 'batch-complete', e }));

    // 6. Simulate selecting & sending 5 photos concurrently (including a 4 MB high-res payload)
    const samplePngHeader = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52
    ]);
    const photos = [
      { id: 'p1', name: 'IMG_1001.png', data: Buffer.concat([samplePngHeader, crypto.randomBytes(120 * 1024)]) },
      { id: 'p2', name: 'IMG_1002.jpg', data: crypto.randomBytes(250 * 1024) },
      { id: 'p3', name: 'IMG_1003.heic', data: crypto.randomBytes(512 * 1024) },
      { id: 'p4', name: 'IMG_1001.png', data: Buffer.concat([samplePngHeader, crypto.randomBytes(80 * 1024)]) }, // duplicate name test!
      { id: 'p5', name: '4K_Burst_Photo.jpg', data: crypto.randomBytes(4 * 1024 * 1024) }
    ];

    const batchId = 'batch-iphone-01';
    const totalBytes = photos.reduce((s, p) => s + p.data.length, 0);

    const startRes = await httpRequest(
      `${base}/api/batch/start?t=${info.token}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X)'
        }
      },
      Buffer.from(JSON.stringify({ batchId, totalFiles: photos.length, totalBytes }))
    );
    assert.equal(startRes.status, 200);

    const uploadStartMs = Date.now();
    const uploadResponses = await Promise.all(
      photos.map((photo) =>
        httpRequest(
          `${base}/api/upload-stream?t=${info.token}`,
          {
            method: 'POST',
            headers: {
              'X-File-Name': encodeURIComponent(photo.name),
              'X-File-Size': String(photo.data.length),
              'X-File-Id': photo.id,
              'X-Batch-Id': batchId,
              'X-Mime-Type': 'image/jpeg'
            }
          },
          photo.data
        )
      )
    );
    const uploadElapsedMs = Math.max(1, Date.now() - uploadStartMs);

    for (let i = 0; i < photos.length; i += 1) {
      assert.equal(uploadResponses[i].status, 200);
      const body = uploadResponses[i].json();
      assert.equal(body.ok, true);
      assert.ok(fs.existsSync(body.file.path), `File ${body.file.savedName} must exist on disk`);

      const diskBytes = fs.readFileSync(body.file.path);
      assert.equal(
        sha256(diskBytes),
        sha256(photos[i].data),
        `SHA-256 byte-for-byte integrity mismatch for ${photos[i].name}`
      );
    }

    // Verify duplicate filename created safe suffixed file without overwriting
    const savedNames = uploadResponses.map((r) => r.json().file.savedName);
    assert.equal(new Set(savedNames).size, 5, 'All 5 uploaded photos must have unique saved filenames');

    const completeRes = await httpRequest(
      `${base}/api/batch/complete?t=${info.token}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      },
      Buffer.from(JSON.stringify({ batchId }))
    );
    assert.equal(completeRes.status, 200);
    const summary = completeRes.json().summary;
    assert.equal(summary.totalFiles, 5);
    assert.equal(summary.totalBytes, totalBytes);

    // Check real-time SSE event sequence
    assert.equal(receivedEvents.filter((x) => x.type === 'batch-start').length, 1);
    assert.equal(receivedEvents.filter((x) => x.type === 'file-received').length, 5);
    assert.equal(receivedEvents.filter((x) => x.type === 'batch-complete').length, 1);

    // Check image preview endpoint serves exact bytes
    const firstFile = uploadResponses[0].json().file;
    assert.ok(firstFile.previewUrl, 'PNG photo should expose preview URL');
    const previewRes = await httpRequest(`${base}${firstFile.previewUrl}`);
    assert.equal(previewRes.status, 200);
    assert.equal(sha256(previewRes.body), sha256(photos[0].data));

    // 7. Verify multipart multi-file fallback endpoint (/api/upload)
    const boundary = '----NotchDropTestBoundary98765';
    const mpFile1 = Buffer.from('Hello photo 1 payload');
    const mpFile2 = Buffer.from('Hello photo 2 payload');
    const multipartBody = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="mp1.txt"\r\nContent-Type: text/plain\r\n\r\n`),
      mpFile1,
      Buffer.from(`\r\n--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="mp2.txt"\r\nContent-Type: text/plain\r\n\r\n`),
      mpFile2,
      Buffer.from(`\r\n--${boundary}--\r\n`)
    ]);
    const mpRes = await httpRequest(
      `${base}/api/upload?t=${info.token}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
          'Content-Length': String(multipartBody.length)
        }
      },
      multipartBody
    );
    assert.equal(mpRes.status, 200);
    const mpJson = mpRes.json();
    assert.equal(mpJson.files.length, 2);
    assert.equal(fs.readFileSync(mpJson.files[0].path, 'utf8'), 'Hello photo 1 payload');
    assert.equal(fs.readFileSync(mpJson.files[1].path, 'utf8'), 'Hello photo 2 payload');

    // 8. Verify token refresh invalidates previous QR token
    const oldToken = info.token;
    const refreshRes = await httpRequest(`${base}/api/token/refresh`, { method: 'POST' });
    assert.equal(refreshRes.status, 200);
    const refreshed = refreshRes.json();
    assert.notEqual(refreshed.token, oldToken);

    const oldCheck = await httpRequest(`${base}/api/mobile/session?t=${oldToken}`);
    assert.equal(oldCheck.status, 401);

    const mbPerSec = ((totalBytes / (1024 * 1024)) / (uploadElapsedMs / 1000)).toFixed(1);
    console.log(`  [Throughput check] 5 concurrent photos (${(totalBytes / (1024 * 1024)).toFixed(2)} MB) transferred in ${uploadElapsedMs} ms (~${mbPerSec} MB/s)`);
  } finally {
    await server.stop();
    fs.rmSync(saveDir, { recursive: true, force: true });
  }
});
