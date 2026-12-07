'use strict';

const path = require('path');
const fs = require('fs');
const {
  app,
  BrowserWindow,
  screen,
  ipcMain,
  shell,
  clipboard,
  Tray,
  Menu,
  nativeImage,
  globalShortcut
} = require('electron');

const { NotchDropServer, DEFAULT_PORT } = require('../server/transferServer');

const WINDOW_WIDTH = 460;
const WINDOW_HEIGHT = 560;

let mainWindow = null;
let tray = null;
let transferServer = null;
let serverInfo = null;
let isQuitting = false;

// Prevent multiple instances of NotchDrop
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

function getNotchBounds() {
  const display = screen.getPrimaryDisplay();
  const { x, y, width } = display.bounds;
  return {
    x: Math.round(x + (width - WINDOW_WIDTH) / 2),
    y: Math.round(y),
    width: WINDOW_WIDTH,
    height: WINDOW_HEIGHT
  };
}

function positionNotchWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.setBounds(getNotchBounds(), false);
}

function loadTrayIcon() {
  const iconPath = path.join(__dirname, '..', '..', 'assets', 'icon.png');
  if (fs.existsSync(iconPath)) {
    const img = nativeImage.createFromPath(iconPath);
    if (!img.isEmpty()) {
      return img.resize({ width: 16, height: 16 });
    }
  }
  // Minimal 16x16 fallback PNG
  return nativeImage.createFromDataURL(
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAWElEQVQ4T2NkoBAwUqifYdQAhtEwYGRk/M/IyPiPkZHxP1kG/P///z8DAwMjIyMjA1kG/P///z8jIyMDWQYwMjIyMjIyMpBlACMDAwMjIyMDWQYwMlAOAAD4QwgX3K1kewAAAABJRU5ErkJggg=='
  );
}

function createTray() {
  if (tray) return;
  tray = new Tray(loadTrayIcon());
  tray.setToolTip('NotchDrop — Fast Wi-Fi AirDrop Notch');

  const rebuildMenu = () => {
    const visible = mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible();
    const menu = Menu.buildFromTemplate([
      {
        label: 'Buka / Tutup QR Notch (Ctrl+Shift+D)',
        click: () => {
          if (!mainWindow) return;
          if (!mainWindow.isVisible()) mainWindow.showInactive();
          mainWindow.webContents.send('notch:toggle-expand');
        }
      },
      {
        label: 'Buka Folder Downloads/NotchDrop',
        click: () => {
          if (transferServer) {
            shell.openPath(transferServer.saveDir);
          }
        }
      },
      {
        label: 'Refresh QR Code',
        click: async () => {
          if (transferServer) {
            await transferServer.rotateToken();
          }
        }
      },
      { type: 'separator' },
      {
        label: visible ? 'Sembunyikan Notch' : 'Tampilkan Notch',
        click: () => {
          if (!mainWindow) return;
          if (mainWindow.isVisible()) {
            mainWindow.hide();
          } else {
            positionNotchWindow();
            mainWindow.showInactive();
          }
          rebuildMenu();
        }
      },
      { type: 'separator' },
      {
        label: 'Keluar NotchDrop',
        click: () => {
          isQuitting = true;
          app.quit();
        }
      }
    ]);
    tray.setContextMenu(menu);
  };

  rebuildMenu();
  tray.on('click', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (!mainWindow.isVisible()) {
      positionNotchWindow();
      mainWindow.showInactive();
    }
    mainWindow.webContents.send('notch:toggle-expand');
  });
}

function createNotchWindow() {
  const bounds = getNotchBounds();

  mainWindow = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false
    }
  });

  // Float above normal windows like macOS Dynamic Island
  mainWindow.setAlwaysOnTop(true, 'screen-saver', 1);
  mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  // Pass clicks through transparent areas outside the glass notch pill
  mainWindow.setIgnoreMouseEvents(true, { forward: true });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    positionNotchWindow();
    mainWindow.showInactive();
  });

  mainWindow.on('blur', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('notch:blur');
    }
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
}

function registerIpc() {
  ipcMain.handle('notch:get-server-config', async () => {
    const info = transferServer ? await transferServer.getInfo() : serverInfo;
    return {
      baseUrl: `http://127.0.0.1:${info.port}`,
      info
    };
  });

  ipcMain.on('notch:set-mouse-ignore', (_event, ignore) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (ignore) {
      mainWindow.setIgnoreMouseEvents(true, { forward: true });
    } else {
      mainWindow.setIgnoreMouseEvents(false);
    }
  });

  ipcMain.handle('notch:open-folder', async () => {
    if (!transferServer) return false;
    const err = await shell.openPath(transferServer.saveDir);
    return !err;
  });

  ipcMain.handle('notch:open-file', async (_event, filePath) => {
    if (!filePath || typeof filePath !== 'string') return false;
    const resolved = path.resolve(filePath);
    const saveRoot = transferServer ? path.resolve(transferServer.saveDir) : '';
    if (!saveRoot || !resolved.startsWith(saveRoot)) return false;
    const err = await shell.openPath(resolved);
    return !err;
  });

  ipcMain.handle('notch:show-in-folder', (_event, filePath) => {
    if (!filePath || typeof filePath !== 'string') return false;
    const resolved = path.resolve(filePath);
    const saveRoot = transferServer ? path.resolve(transferServer.saveDir) : '';
    if (!saveRoot || !resolved.startsWith(saveRoot)) return false;
    shell.showItemInFolder(resolved);
    return true;
  });

  ipcMain.handle('notch:copy-text', (_event, text) => {
    if (typeof text === 'string') {
      clipboard.writeText(text);
      return true;
    }
    return false;
  });

  ipcMain.on('notch:hide', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.hide();
    }
  });

  ipcMain.on('notch:quit', () => {
    isQuitting = true;
    app.quit();
  });
}

app.on('second-instance', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (!mainWindow.isVisible()) mainWindow.showInactive();
    mainWindow.webContents.send('notch:toggle-expand');
  }
});

app.whenReady().then(async () => {
  const downloadsDir = app.getPath('downloads');
  const saveDir = path.join(downloadsDir, 'NotchDrop');

  transferServer = new NotchDropServer({
    port: process.env.NOTCHDROP_PORT ? Number(process.env.NOTCHDROP_PORT) : DEFAULT_PORT,
    saveDir
  });
  serverInfo = await transferServer.start();

  registerIpc();
  createNotchWindow();
  createTray();

  screen.on('display-metrics-changed', positionNotchWindow);
  screen.on('display-added', positionNotchWindow);
  screen.on('display-removed', positionNotchWindow);

  try {
    globalShortcut.register('CommandOrControl+Shift+D', () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (!mainWindow.isVisible()) {
        positionNotchWindow();
        mainWindow.showInactive();
      }
      mainWindow.webContents.send('notch:toggle-expand');
    });
  } catch {
    // Ignore shortcut conflicts
  }
});

app.on('before-quit', async () => {
  isQuitting = true;
  globalShortcut.unregisterAll();
  if (transferServer) {
    await transferServer.stop();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
