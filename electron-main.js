const startTime = performance.now();
const { app, BrowserWindow, session } = require('electron');

// Phase 2: Force explicit GC
app.commandLine.appendSwitch('js-flags', '--expose-gc');

// Phase 3: Widevine DRM Support
const path = require('path');
const widevinePath = path.join(__dirname, 'WidevineCdm', '_platform_specific', 'win_x64', 'widevinecdm.dll');
const widevineVersion = "4.10.2934.0";
app.commandLine.appendSwitch('widevine-cdm-path', widevinePath);
app.commandLine.appendSwitch('widevine-cdm-version', widevineVersion);
app.commandLine.appendSwitch('enable-features', 'Widevine');

const SettingsManager = require('./src-main/SettingsManager');

// Read hardware settings BEFORE app is ready
const hardwareAccel = SettingsManager.get('hardwareAccel');
if (hardwareAccel === false) {
    app.disableHardwareAcceleration();
}

const startupBoost = SettingsManager.get('startupBoost');
if (startupBoost) {
    // Keeps Electron running in the system tray when closed
    app.setLoginItemSettings({ openAtLogin: true }); 
}

const WindowManager = require('./src-main/WindowManager');
const IpcHandler = require('./src-main/IpcHandler');
const AdBlockManager = require('./src-main/AdBlockManager');
const DownloadManager = require('./src-main/DownloadManager');

// Global Error Handling for Main Process
process.on('uncaughtException', (err) => {
    const WindowManager = require('./src-main/WindowManager');
    WindowManager.log(`CRITICAL ERROR: ${err.message}\n${err.stack}`, 'error');
    const win = WindowManager.getMainWindow();
    if (win && !win.isDestroyed()) {
        win.webContents.send('settings-updated', { key: 'nobot-toast', value: `FATAL (Main): ${err.message}` });
    }
});

process.on('unhandledRejection', (reason, promise) => {
    const WindowManager = require('./src-main/WindowManager');
    WindowManager.log(`PROMISE REJECTION: ${reason}\n${reason ? reason.stack : ''}`, 'error');
    const win = WindowManager.getMainWindow();
    if (win && !win.isDestroyed()) {
        const msg = reason && reason.message ? reason.message : reason;
        win.webContents.send('settings-updated', { key: 'nobot-toast', value: `PROMISE FAIL (Main): ${msg}` });
    }
});

app.whenReady().then(async () => {
    IpcHandler.init();
    AdBlockManager.init().then(() => {
        console.log('[AdBlock] Background initialization complete.');
    }).catch(err => {
        console.error('[AdBlock] Background initialization failed:', err);
    });

    // Permission Matrix for DRM (PHASE 3)
    session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
        if (permission === 'media' || permission === 'mediaKeySystem') {
            return callback(true);
        }
        callback(false);
    });

    // Phase 1 Baseline Automation
    // Disable automatic baseline tab creation by default so the app opens a fresh session.
    // Set to `true` only when intentionally running baseline profiling.
    const isTestMode = false;
    if (isTestMode) {
        WindowManager.log("[BASELINE] Clearing storage and state...");
        const Store = require('electron-store');
        const store = new (Store.default || Store)();
        store.delete('browser-state');
        // Clear all session data (fire and forget to avoid hang)
        session.defaultSession.clearStorageData();
    }
    
    WindowManager.log("[BASELINE] Creating window...");
    WindowManager.createDebugWindow();
    const win = WindowManager.createWindow(isTestMode ? 'shampan://newtab?restore=false' : null);
    
    // Ensure DevTools is closed for accurate baseline
    win.webContents.closeDevTools();
    
    if (isTestMode) {
        const baselineTabs = [
            'https://en.wikipedia.org/wiki/Main_Page',
            'https://www.youtube.com',
            'https://github.com',
            'https://www.reddit.com',
            'https://www.bbc.com'
        ];
        
        let i = 0;
        const autoLoad = setInterval(() => {
             if (i < baselineTabs.length) {
                console.log(`[BASELINE] Triggering Programmatic Tab Creation...`);
                win.webContents.send('create-tab-request', baselineTabs[i]);
                i++;
            } else {
                clearInterval(autoLoad);
                setTimeout(() => {
                    console.log(`[BASELINE] Forcing sleep for all background tabs!`);
                    win.webContents.send('test-sleep-all');
                }, 10000);
            }
        }, 1000);
    }

    const ContextMenuManager = require('./src-main/ContextMenuManager');
    app.on('web-contents-created', (event, contents) => {
        contents.on('context-menu', (e, params) => {
            const win = BrowserWindow.fromWebContents(contents) || BrowserWindow.getFocusedWindow();
            ContextMenuManager.show(params, contents, win);
        });
    });

    session.defaultSession.on('will-download', (event, item, webContents) => {
        DownloadManager.handleDownload(event, item, webContents);
    });

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
            WindowManager.createWindow();
        }
    });

    const { globalShortcut } = require('electron');
    globalShortcut.register('MediaPlayPause', () => {
        const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
        if (win) win.webContents.send('media-command', 'playPause');
    });
    globalShortcut.register('MediaNextTrack', () => {
        const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
        if (win) win.webContents.send('media-command', 'next');
    });
    globalShortcut.register('MediaPreviousTrack', () => {
        const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
        if (win) win.webContents.send('media-command', 'previous');
    });
});

app.on('will-quit', () => {
    const { globalShortcut } = require('electron');
    globalShortcut.unregisterAll();
});

let isQuitting = false;

app.on('before-quit', () => {
    app.isQuitting = true;
});

app.on('window-all-closed', () => {
    const SettingsManager = require('./src-main/SettingsManager');
    const startupBoost = SettingsManager.get('startupBoost');
    if (!startupBoost || app.isQuitting) {
        if (process.platform !== 'darwin') {
            app.quit();
        }
    }
});

// Update WindowManager to handle hiding if needed
// Actually, it's easier to handle it in the window-all-closed or in the close event of the window.
