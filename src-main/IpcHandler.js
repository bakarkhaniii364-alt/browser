const { ipcMain, app, BrowserWindow, webContents, Menu, clipboard } = require('electron');
const WindowManager = require('./WindowManager');

class IpcHandler {
    init() {
        ipcMain.on('app-quit', () => {
            app.quit();
        });

        ipcMain.handle('window-close', (event) => {
            const win = BrowserWindow.fromWebContents(event.sender) || BrowserWindow.getFocusedWindow();
            console.log(`[IPC] window-close | Win ID: ${win ? win.id : 'NONE'}`);
            if (win) {
                win.close();
                return true;
            }
            app.quit();
            return true;
        });

        ipcMain.handle('window-minimize', (event) => {
            const win = BrowserWindow.fromWebContents(event.sender) || BrowserWindow.getFocusedWindow();
            console.log(`[IPC] window-minimize | Win ID: ${win ? win.id : 'NONE'}`);
            if (win) win.minimize();
            return true;
        });

        ipcMain.handle('window-maximize', (event) => {
            const win = BrowserWindow.fromWebContents(event.sender) || BrowserWindow.getFocusedWindow();
            console.log(`[IPC] window-maximize | Win ID: ${win ? win.id : 'NONE'}`);
            if (win) {
                if (win.isMaximized()) win.unmaximize();
                else win.maximize();
            }
            return true;
        });

        ipcMain.handle('toggle-adblock', () => {
            const AdBlockManager = require('./AdBlockManager');
            return AdBlockManager.toggle();
        });

        // 🚀 ROBUST SCRIPT EXECUTION BRIDGE
        // Map of tabId -> webContentsId to allow main process to find the correct guest view
        this.tabToWcMap = new Map();

        ipcMain.on('register-tab-wc', (event, tabId, wcId) => {
            console.log(`[IPC] Registering tab ${tabId} with webContents ${wcId}`);
            this.tabToWcMap.set(tabId, wcId);
        });

        ipcMain.handle('execute-script', async (event, tabId, script) => {
            // Robust retry logic: if the tab isn't registered yet, wait briefly.
            // This handles cases where scripts are triggered immediately on load.
            let attempts = 0;
            while (!this.tabToWcMap.has(tabId) && attempts < 20) {
                await new Promise(r => setTimeout(r, 100));
                attempts++;
            }

            const wcId = this.tabToWcMap.get(tabId);
            if (!wcId) {
                console.error(`[IPC] Cannot execute script: Tab ${tabId} never registered webContents`);
                return null;
            }
            try {
                const wc = webContents.fromId(wcId);
                if (wc && !wc.isDestroyed()) {
                    return await wc.executeJavaScript(script);
                }
            } catch (err) {
                console.error(`[IPC] execute-script error for tab ${tabId}:`, err);
            }
            return null;
        });

        // Persistence IPCs
        ipcMain.on('add-history', (e, { url, title }) => {
            const DatabaseManager = require('./DatabaseManager');
            DatabaseManager.addHistory(url, title);
        });

        ipcMain.handle('get-history', (e, limit) => {
            const DatabaseManager = require('./DatabaseManager');
            return DatabaseManager.getHistory(limit);
        });

        ipcMain.handle('seed-history', (e, count) => {
            const DatabaseManager = require('./DatabaseManager');
            DatabaseManager.seedHistory(count);
            return true;
        });

        ipcMain.handle('get-bookmarks', () => {
            const DatabaseManager = require('./DatabaseManager');
            return DatabaseManager.getBookmarks();
        });

        ipcMain.handle('toggle-bookmark', (e, { url, title }) => {
            const DatabaseManager = require('./DatabaseManager');
            if (DatabaseManager.isBookmarked(url)) {
                DatabaseManager.removeBookmark(url);
                return false;
            } else {
                DatabaseManager.addBookmark(url, title);
                return true;
            }
        });

        ipcMain.handle('remove-bookmark', (e, url) => {
            const DatabaseManager = require('./DatabaseManager');
            DatabaseManager.removeBookmark(url);
            return true;
        });

        ipcMain.handle('update-bookmark', (e, { url, title }) => {
            const DatabaseManager = require('./DatabaseManager');
            return DatabaseManager.updateBookmark(url, title);
        });

        ipcMain.handle('is-bookmarked', (e, url) => {
            const DatabaseManager = require('./DatabaseManager');
            return DatabaseManager.isBookmarked(url);
        });

        ipcMain.handle('get-settings', () => {
            const SettingsManager = require('./SettingsManager');
            return SettingsManager.getAll();
        });

        ipcMain.on('save-setting', (e, { key, value }) => {
            const SettingsManager = require('./SettingsManager');
            SettingsManager.set(key, value);

            // Special trigger for AdBlock strictness change
            if (key === 'adBlockLevel') {
                const AdBlockManager = require('./AdBlockManager');
                AdBlockManager.updateLevel(value);
            }
            // Special trigger for AdBlock granular setting changes
            if (key.startsWith('adBlock')) {
                const AdBlockManager = require('./AdBlockManager');
                try {
                    if (typeof AdBlockManager.updateFromSettings === 'function') {
                        AdBlockManager.updateFromSettings();
                    }
                    if (key === 'adBlockPausedSites' && typeof AdBlockManager.updatePausedSites === 'function') {
                        AdBlockManager.updatePausedSites(value);
                    }
                } catch (e) {}
            }
            // Special trigger for AdBlock enable/disable
            if (key === 'adBlockEnabled') {
                const AdBlockManager = require('./AdBlockManager');
                try {
                    if (value) AdBlockManager.enable();
                    else AdBlockManager.disable();
                } catch (e) {}
            }
            
            // Special trigger for startup boost
            if (key === 'startupBoost') {
                const { app } = require('electron');
                app.setLoginItemSettings({ openAtLogin: value });
            }

            // Special trigger for hardware acceleration: requires restart
            if (key === 'hardwareAccel') {
                const { dialog, app } = require('electron');
                const win = BrowserWindow.getAllWindows()[0];
                try {
                    dialog.showMessageBox(win, {
                        type: 'question',
                        buttons: ['Relaunch now', 'Later'],
                        defaultId: 0,
                        cancelId: 1,
                        title: 'Restart required',
                        message: 'Changing hardware acceleration requires restarting the app. Relaunch now to apply?'
                    }).then(({ response }) => {
                        if (response === 0) {
                            // Relaunch with same args
                            app.relaunch();
                            app.exit(0);
                        }
                    });
                } catch (e) {}
            }

            // Broadcast setting change to all renderer windows so other windows can update live
            try {
                const { BrowserWindow } = require('electron');
                BrowserWindow.getAllWindows().forEach(win => {
                    try { win.webContents.send('settings-updated', { key, value }); } catch (err) {}
                });
            } catch (err) {}
        });

        ipcMain.handle('clear-browsing-data', async () => {
            const { session } = require('electron');
            await session.defaultSession.clearStorageData({
                storages: ['appcache', 'cookies', 'filesystem', 'indexdb', 'localstorage', 'shadercache', 'websql', 'serviceworkers', 'cachestorage']
            });
            return true;
        });

        ipcMain.handle('get-downloads', () => {
            const DownloadManager = require('./DownloadManager');
            return DownloadManager.getDownloads();
        });

        ipcMain.on('open-download-folder', (e, filePath) => {
            const DownloadManager = require('./DownloadManager');
            DownloadManager.openFolder(filePath);
        });

        ipcMain.on('show-tab-context-menu', (e, tabId) => {
            const ContextMenuManager = require('./ContextMenuManager');
            ContextMenuManager.showTabMenu(e.sender, tabId);
        });
        
        ipcMain.on('show-main-menu', (e) => {
            const ContextMenuManager = require('./ContextMenuManager');
            const win = BrowserWindow.fromWebContents(e.sender);
            if (win) ContextMenuManager.showMainMenu(win);
        });

        ipcMain.handle('get-userscripts', () => {
            const ExtensionManager = require('./ExtensionManager');
            return ExtensionManager.getScripts();
        });

        ipcMain.handle('add-userscript', (e, script) => {
            const ExtensionManager = require('./ExtensionManager');
            return ExtensionManager.addScript(script);
        });

        ipcMain.handle('update-userscript', (e, { id, updates }) => {
            const ExtensionManager = require('./ExtensionManager');
            return ExtensionManager.updateScript(id, updates);
        });

        ipcMain.handle('remove-userscript', (e, id) => {
            const ExtensionManager = require('./ExtensionManager');
            ExtensionManager.removeScript(id);
            return true;
        });

        ipcMain.handle('get-matching-scripts', (e, url) => {
            const ExtensionManager = require('./ExtensionManager');
            return ExtensionManager.getScriptsForUrl(url);
        });

        // Vault IPCs
        ipcMain.handle('vault-save', async (e, domain, user, pass) => {
            const VaultManager = require('./VaultManager');
            return VaultManager.savePassword(domain, user, pass);
        });

        ipcMain.handle('vault-get', async (e, domain) => {
            const VaultManager = require('./VaultManager');
            return VaultManager.getPasswords(domain);
        });

        ipcMain.handle('vault-list', async () => {
            const VaultManager = require('./VaultManager');
            return VaultManager.listPasswords();
        });

        ipcMain.handle('vault-delete', async (e, domain, username) => {
            const VaultManager = require('./VaultManager');
            return VaultManager.deletePassword(domain, username);
        });

        ipcMain.on('save-state', (e, data) => {
            const Store = require('electron-store');
            const store = new (Store.default || Store)();
            store.set('browser-state', data);
        });

        ipcMain.handle('get-state', () => {
            const Store = require('electron-store');
            const store = new (Store.default || Store)();
            return store.get('browser-state') || { tabs: [] };
        });

        ipcMain.on('create-window', (e, url, isIncognito) => {
            const WindowManager = require('./WindowManager');
            WindowManager.createWindow(url, isIncognito);
        });

        ipcMain.on('get-preload-path', (event, filename) => {
            const path = require('path');
            event.returnValue = path.join(__dirname, '..', filename);
        });

        ipcMain.handle('select-download-folder', async (event) => {
            const win = BrowserWindow.fromWebContents(event.sender);
            const { dialog } = require('electron');
            const result = await dialog.showOpenDialog(win, {
                title: 'Select Download Location',
                properties: ['openDirectory', 'createDirectory']
            });
            
            if (!result.canceled) {
                const newPath = result.filePaths[0];
                const SettingsManager = require('./SettingsManager');
                SettingsManager.set('downloadLocation', newPath);
                return newPath;
            }
            return null;
        });

        ipcMain.on('show-webview-context-menu', (e, params, webContentsId) => {
            const ContextMenuManager = require('./ContextMenuManager');
            const wc = webContents.fromId(webContentsId);
            const win = BrowserWindow.fromWebContents(e.sender);
            if (wc && win) ContextMenuManager.show(params, wc, win);
        });

        ipcMain.on('relay-to-debug', (e, level, msg, source) => {
            const WindowManager = require('./WindowManager');
            WindowManager.relayToDebug(level, msg, source);
        });

        ipcMain.on('show-context-menu', (event, params) => {
            const template = [];
            const win = BrowserWindow.fromWebContents(event.sender);

            if (params.linkURL) {
                template.push({ label: 'Open Link in New Tab', click: () => event.sender.send('create-tab-request', params.linkURL) });
                template.push({ label: 'Open Link in New Window', click: () => {
                    const WindowManager = require('./WindowManager');
                    WindowManager.createWindow(params.linkURL);
                }});
                template.push({ type: 'separator' });
            }
            if (params.srcURL && params.mediaType === 'image') {
                template.push({ label: 'Copy Image', role: 'copyImage' });
                template.push({ label: 'Save Image As...', click: () => event.sender.downloadURL(params.srcURL) });
                template.push({ type: 'separator' });
            }
            if (params.selectionText) {
                template.push({ label: 'Copy', role: 'copy' });
                template.push({ label: 'Search DuckDuckGo', click: () => event.sender.send('create-tab-request', `https://duckduckgo.com/?q=${encodeURIComponent(params.selectionText)}`) });
                template.push({ type: 'separator' });
            }

            template.push({ label: 'Back', click: () => event.sender.goBack(), enabled: params.canGoBack });
            template.push({ label: 'Forward', click: () => event.sender.goForward(), enabled: params.canGoForward });
            template.push({ label: 'Reload', click: () => event.sender.reload() });
            template.push({ type: 'separator' });
            template.push({ label: 'Inspect Element', click: () => event.sender.inspectElement(params.x, params.y) });

            const menu = Menu.buildFromTemplate(template);
            menu.popup({ window: win });
        });

        ipcMain.handle('get-process-memory', async () => {
            const { app, webContents } = require('electron');
            const metrics = app.getAppMetrics();
            const allWC = webContents.getAllWebContents();
            
            const pidMap = new Map();
            allWC.forEach(wc => {
                pidMap.set(wc.getOSProcessId(), { 
                    url: wc.getURL(), 
                    type: wc.getType() 
                });
            });

            const results = { total: 0, ui: 0, gpu: 0, tabs: [] };
            metrics.forEach(m => {
                const mem = (m.memory.privateBytes || m.memory.workingSetSize) / 1024;
                results.total += mem;
                
                const info = pidMap.get(m.pid);
                if (info) {
                    if (info.url.includes('index.html')) results.ui = mem;
                    else results.tabs.push({ pid: m.pid, memory: mem, url: info.url });
                } else if (m.type === 'Gpu') {
                    results.gpu = mem;
                }
            });
            return results;
        });

        ipcMain.on('renderer-log', (e, { level, content, source }) => {
            const WindowManager = require('./WindowManager');
            console.log(`[RENDERER][${level.toUpperCase()}][${source}] ${content}`);
            WindowManager.relayToDebug(level, content, source);
        });

        ipcMain.on('create-popup-window', (e, { url, partition }) => {
            const WindowManager = require('./WindowManager');
            WindowManager.createPopupWindow(url, partition);
        });

        ipcMain.on('force-gc', () => {
            if (global.gc) {
                global.gc();
            }
        });

        ipcMain.handle('set-default-browser', async () => {
            try {
                // Attempt to claim http/https handlers
                const claimedHttp = app.setAsDefaultProtocolClient('http');
                const claimedHttps = app.setAsDefaultProtocolClient('https');
                return { success: !!(claimedHttp || claimedHttps), claimedHttp, claimedHttps };
            } catch (e) {
                return { success: false, error: e.message };
            }
        });

        ipcMain.handle('get-image-hash', async (e, url) => {
            const HashUtils = require('./HashUtils');
            try {
                return await HashUtils.calculateHash(url);
            } catch (err) {
                console.error('[IPC] get-image-hash error:', err);
                return null;
            }
        });

        ipcMain.handle('get-hamming-distance', (e, h1, h2) => {
            const HashUtils = require('./HashUtils');
            return HashUtils.hammingDistance(h1, h2);
        });
    }
}

module.exports = new IpcHandler();
