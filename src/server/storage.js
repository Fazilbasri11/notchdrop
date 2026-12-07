'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const WINDOWS_RESERVED_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9'
]);

const IMAGE_EXTENSIONS = new Set([
  '.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.avif', '.svg'
]);

const APPLE_MEDIA_IMAGE_EXTENSIONS = new Set([
  ...IMAGE_EXTENSIONS,
  '.heic', '.heif'
]);

const MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v',
  '.webm': 'video/webm',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.ico': 'image/x-icon'
};

function getDefaultSaveDir() {
  return path.join(os.homedir(), 'Downloads', 'NotchDrop');
}

function ensureDirSync(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
  return dirPath;
}

/**
 * Sanitizes incoming filenames against path traversal, illegal Windows characters,
 * reserved device names, and excessive length while preserving the file extension.
 */
function sanitizeFilename(rawName) {
  let base = String(rawName || '').replace(/\\/g, '/');
  base = path.posix.basename(base);

  // Strip control characters and Windows-forbidden characters
  base = base.replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, '_').trim();
  // Remove leading/trailing dots and spaces
  base = base.replace(/^[\s.]+|[\s.]+$/g, '');

  if (!base) {
    return `file_${Date.now()}`;
  }

  let ext = path.extname(base);
  let stem = ext ? base.slice(0, -ext.length) : base;

  // Clean trailing dots/spaces on stem
  stem = stem.replace(/[\s.]+$/g, '') || `file_${Date.now()}`;

  if (WINDOWS_RESERVED_NAMES.has(stem.toUpperCase())) {
    stem = `${stem}_file`;
  }

  if (ext.length > 20) {
    ext = ext.slice(0, 20);
  }
  const maxStemLen = 160;
  if (stem.length > maxStemLen) {
    stem = stem.slice(0, maxStemLen);
  }

  return `${stem}${ext}`;
}

/**
 * Resolves a collision-safe target file path inside saveDir.
 */
function resolveUniqueFilePath(saveDir, sanitizedName) {
  ensureDirSync(saveDir);
  const ext = path.extname(sanitizedName);
  const stem = ext ? sanitizedName.slice(0, -ext.length) : sanitizedName;

  let candidateName = sanitizedName;
  let candidatePath = path.join(saveDir, candidateName);
  let counter = 1;

  while (fs.existsSync(candidatePath)) {
    candidateName = `${stem} (${counter})${ext}`;
    candidatePath = path.join(saveDir, candidateName);
    counter += 1;
  }

  return {
    savedName: candidateName,
    fullPath: candidatePath
  };
}

function createTempFilePath(saveDir) {
  ensureDirSync(saveDir);
  const token = crypto.randomBytes(6).toString('hex');
  return path.join(saveDir, `.notchdrop-${Date.now()}-${token}.part`);
}

function safeUnlink(filePath) {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // Best-effort cleanup
  }
}

function getMimeType(filename) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}

function isBrowserPreviewableImage(filename) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  return IMAGE_EXTENSIONS.has(ext);
}

function isPhotoOrImage(filename) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  return APPLE_MEDIA_IMAGE_EXTENSIONS.has(ext);
}

module.exports = {
  getDefaultSaveDir,
  ensureDirSync,
  sanitizeFilename,
  resolveUniqueFilePath,
  createTempFilePath,
  safeUnlink,
  getMimeType,
  isBrowserPreviewableImage,
  isPhotoOrImage
};
