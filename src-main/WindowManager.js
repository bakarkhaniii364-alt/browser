const { BrowserWindow, ipcMain } = require('electron');
const path = require('path');

class WindowManager {
    constructor() {
        this.windows = new Set();
        this.debugWindow = null;
        this.startMemoryProfiler();
    }

    createDebugWindow() {
        if (this.debugWindow) {
            this.debugWindow.focus();
            return;
        }

        this.debugWindow = new BrowserWindow({
            width: 800,
            height: 600,
            title: 'Shampan Debug Console',
            backgroundColor: '#0d0d0d',
            webPreferences: {
                nodeIntegration: true,
                contextIsolation: false
            }
        });

        this.debugWindow.loadFile(path.join(__dirname, '../debug.html'));

        this.debugWindow.on('closed', () => {
            this.debugWindow = null;
        });

        return this.debugWindow;
    }

    async startMemoryProfiler() {
        const { app, webContents } = require('electron');
        setInterval(() => {
            const metrics = app.getAppMetrics();
            const allWC = webContents.getAllWebContents();
            let totalMemory = 0;
            const tabStats = [];
            
            const pidMap = new Map();
            allWC.forEach(wc => {
                const pid = wc.getOSProcessId();
                const url = wc.getURL();
                const type = wc.getType();
                pidMap.set(pid, { url, type });
            });

            metrics.forEach(m => {
                const mem = (m.memory.privateBytes || m.memory.workingSetSize) / 1024;
                totalMemory += mem;
                
                const info = pidMap.get(m.pid);
                if (info) {
                    const label = info.url.includes('index.html') ? 'UI' : (info.url || 'Guest');
                    tabStats.push(`${info.type.toUpperCase()}[${m.pid}]: ${mem.toFixed(1)}MB (${label.substring(0, 20)})`);
                }
            });
            
            const logMsg = `Total: ${totalMemory.toFixed(1)}MB | ${tabStats.join(' | ')}`;
            // Memory logging stripped per user request
        }, 5000);
    }

    relayToDebug(level, content, source = '') {
        if (this.debugWindow && !this.debugWindow.isDestroyed()) {
            this.debugWindow.webContents.executeJavaScript(`if(window.appendLog) window.appendLog(${JSON.stringify(level)}, ${JSON.stringify(content)}, ${JSON.stringify(source)})`);
        }
    }

    // Main process log helper with source tracking
    log(msg, level = 'info') {
        const error = new Error();
        const stack = error.stack.split('\n');
        const callerLine = stack[2] || '';
        const match = callerLine.match(/at\s+(.*)\s+\((.*):(\d+):(\d+)\)/) || callerLine.match(/at\s+(.*):(\d+):(\d+)/);
        let source = 'main';
        if (match) {
            const file = match[2] || match[1];
            const line = match[3] || match[2];
            source = `${file.split('/').pop().split('\\').pop()}:${line}`;
        }
        
        console.log(`[${source}] ${msg}`);
        this.relayToDebug(level, msg, source);
    }

    createWindow(url = null, isIncognito = false) {
        let win = new BrowserWindow({
            width: 1200,
            height: 800,
            frame: false,
            titleBarStyle: 'hidden',
            backgroundColor: isIncognito ? '#1a1a1a' : '#f9e2cf',
            icon: path.join(__dirname, '../assets/app-icon.png'),
            webPreferences: {
                nodeIntegration: false,
                contextIsolation: true,
                webviewTag: true,
                preload: path.join(__dirname, '../preload.js')
            }
        });

        // Use the default session for standard windows
        const sess = win.webContents.session;

        win.webContents.openDevTools({ mode: 'detach' });

        const isPrimary = this.windows.size === 0;
        const indexPath = path.join(__dirname, '../index.html');
        win.loadURL(`file://${indexPath}?restore=${isPrimary}&url=${encodeURIComponent(url || 'shampan://newtab')}&incognito=${isIncognito}`);
        
        win.webContents.on('before-input-event', (event, input) => {
            if (input.type === 'keyUp') return;
            
            const cmdOrCtrl = process.platform === 'darwin' ? input.meta : input.control;

            if (cmdOrCtrl) {
                switch (input.key.toLowerCase()) {
                    case 'r':
                        event.preventDefault();
                        win.webContents.send('tab-reload-active');
                        break;
                    case 't':
                        event.preventDefault();
                        win.webContents.send('create-tab-request', 'shampan://newtab');
                        break;
                    case 'w':
                        event.preventDefault();
                        win.webContents.send('tab-close-active');
                        break;
                    case 'l':
                        event.preventDefault();
                        win.webContents.send('focus-address-bar');
                        break;
                }
            }
        });

        const initialUrl = url || 'shampan://newtab';
        // Removed redundant create-tab-request on did-finish-load. 
        // index.html now handles the initial URL from query parameters.

        this.windows.add(win);
        
        win.on('close', (e) => {
            const SettingsManager = require('./SettingsManager');
            const startupBoost = SettingsManager.get('startupBoost');
            
            const { app } = require('electron');
            if (startupBoost && !app.isQuitting) {
                e.preventDefault();
                win.hide();
            }
        });

        win.on('closed', () => {
            this.windows.delete(win);
        });
        
        return win;
    }

    createPopupWindow(url, partition) {
        const { session } = require('electron');
        let popupWin = new BrowserWindow({
            width: 600,
            height: 700,
            title: 'Shampan Popup',
            webPreferences: {
                nodeIntegration: false,
                contextIsolation: true,
                partition: partition || 'default',
                sandbox: true
            }
        });

        // Ensure the popup can play DRM if needed
        popupWin.webContents.session.setPermissionCheckHandler(() => true);
        popupWin.webContents.session.setDevicePermissionHandler(() => true);

        popupWin.loadURL(url);

        popupWin.on('closed', () => {
            popupWin = null;
        });

        return popupWin;
    }

    getMainWindow() {
        return Array.from(this.windows)[0];
    }
}

module.exports = new WindowManager();
