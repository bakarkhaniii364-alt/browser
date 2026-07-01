const { Menu, MenuItem, clipboard, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');

class ContextMenuManager {
    async show(params, webContents, win) {
        if (!win) {
            const { BrowserWindow } = require('electron');
            win = BrowserWindow.getFocusedWindow();
        }

        let srcURL = params.srcURL;
        let isImage = params.mediaType === 'image';

        // Deep dive for edge case: Overlaid elements (common on Facebook)
        if (params.x !== undefined && params.y !== undefined) {
            try {
                const script = `
                    (function() {
                        try {
                            const startEl = document.elementFromPoint(${params.x}, ${params.y});
                            if (!startEl) return null;

                            const res = { srcURL: null, linkURL: null };
                            let el = startEl;
                            
                            while (el && el !== document.body) {
                                if (!res.srcURL) {
                                    if (el.tagName === 'IMG' && el.src) res.srcURL = el.src;
                                    else if (el.tagName === 'image' && el.href && el.href.baseVal) res.srcURL = el.href.baseVal;
                                    else {
                                        const bg = window.getComputedStyle(el).backgroundImage;
                                        if (bg && bg !== 'none' && bg.startsWith('url(')) {
                                            res.srcURL = bg.slice(4, -1).replace(/["']/g, "");
                                        }
                                    }
                                }
                                
                                if (!res.linkURL) {
                                    if (el.tagName === 'A' && el.href) res.linkURL = el.href;
                                    else if (el.getAttribute('role') === 'link') {
                                        res.linkURL = el.href || el.getAttribute('href') || el.dataset.href;
                                    }
                                }
                                el = el.parentElement;
                            }
                            return res;
                        } catch (e) { return null; }
                    })();
                `;
                const deepData = await webContents.executeJavaScript(script);
                if (deepData) {
                    if (deepData.srcURL && !isImage) {
                        srcURL = deepData.srcURL;
                        isImage = true;
                    }
                    if (deepData.linkURL && !params.linkURL) {
                        params.linkURL = deepData.linkURL;
                    }
                }
            } catch (e) {
                // Ignore
            }
        }

        const menu = new Menu();

        // 1. Link Options
        if (params.linkURL) {
            menu.append(new MenuItem({
                label: 'Open link in new tab',
                click: () => win.webContents.send('create-tab-request', params.linkURL)
            }));
            menu.append(new MenuItem({
                label: 'Copy link address',
                click: () => clipboard.writeText(params.linkURL)
            }));
            menu.append(new MenuItem({ type: 'separator' }));
        }

        // 2. Image Options
        if (isImage) {
            menu.append(new MenuItem({
                label: 'Save image as...',
                click: () => this.saveImage(srcURL)
            }));
            menu.append(new MenuItem({
                label: 'Copy image address',
                click: () => clipboard.writeText(srcURL)
            }));
            menu.append(new MenuItem({
                label: 'Nobot: Block Profile Picture',
                click: () => this.copyImageHash(webContents, { ...params, srcURL })
            }));
            menu.append(new MenuItem({ type: 'separator' }));
        }

        // 3. Selection / Standard Options
        if (params.selectionText) {
            menu.append(new MenuItem({ label: 'Copy', role: 'copy' }));
            menu.append(new MenuItem({
                label: `Search Google for "${this.truncate(params.selectionText)}"`,
                click: () => win.webContents.send('create-tab-request', `https://www.google.com/search?q=${encodeURIComponent(params.selectionText)}`)
            }));
            menu.append(new MenuItem({ type: 'separator' }));
        }

        if (params.isEditable) {
            menu.append(new MenuItem({ label: 'Paste', role: 'paste' }));
            menu.append(new MenuItem({ label: 'Cut', role: 'cut' }));
            menu.append(new MenuItem({ type: 'separator' }));
        }

        menu.append(new MenuItem({ label: 'Select all', role: 'selectAll' }));
        menu.append(new MenuItem({ type: 'separator' }));

        // 4. General Options
        menu.append(new MenuItem({
            label: 'Reload',
            click: () => webContents.reload()
        }));

        menu.append(new MenuItem({
            label: 'Inspect Element',
            click: () => webContents.inspectElement(params.x, params.y)
        }));

        menu.popup();
    }

    showTabMenu(webContents, tabId) {
        const menu = new Menu();
        menu.append(new MenuItem({ label: 'Reload', click: () => webContents.send('tab-reload', tabId) }));
        menu.append(new MenuItem({ label: 'Duplicate', click: () => webContents.send('tab-duplicate', tabId) }));
        menu.append(new MenuItem({ label: 'Pin Tab', click: () => webContents.send('tab-pin', tabId) }));
        menu.append(new MenuItem({ type: 'separator' }));
        menu.append(new MenuItem({ label: 'Close', click: () => webContents.send('tab-close', tabId) }));
        menu.append(new MenuItem({ label: 'Close Other Tabs', click: () => webContents.send('tab-close-others', tabId) }));
        menu.append(new MenuItem({ label: 'Close Tabs to the Right', click: () => webContents.send('tab-close-right', tabId) }));
        menu.popup();
    }

    truncate(str) {
        return str.length > 20 ? str.substring(0, 20) + '...' : str;
    }

    saveImage(url) {
        const fileName = path.basename(url).split('?')[0] || 'image.png';
        dialog.showSaveDialog({
            defaultPath: fileName,
            filters: [{ name: 'Images', extensions: ['jpg', 'png', 'gif', 'webp'] }]
        }).then(result => {
            if (!result.canceled && result.filePath) {
                const file = fs.createWriteStream(result.filePath);
                https.get(url, response => {
                    response.pipe(file);
                    file.on('finish', () => file.close());
                });
            }
        });
    }

    async copyImageHash(webContents, params) {
        const HashUtils = require('./HashUtils');
        try {
            const hex = await HashUtils.calculateHash(params.srcURL);
            
            // Send the hash to the main browser window to auto-add
            const WindowManager = require('./WindowManager');
            const mainWin = WindowManager.getMainWindow();
            if (mainWin && !mainWin.isDestroyed()) {
                mainWin.webContents.send('add-nobot-hash', hex);
            } else {
                const { clipboard } = require('electron');
                clipboard.writeText(hex);
                webContents.send('settings-updated', { key: 'nobot-toast', value: 'Fingerprint copied (Main window not found)' });
            }
        } catch (e) {
            console.error('[Nobot] Hashing error:', e);
            webContents.send('settings-updated', { key: 'nobot-toast', value: `Error: ${e.message}` });
        }
    }



    showMainMenu(win) {
        const menu = new Menu();
        menu.append(new MenuItem({ label: 'New Tab', accelerator: 'CmdOrCtrl+T', click: () => win.webContents.send('create-tab-request') }));
        menu.append(new MenuItem({ label: 'New Window', accelerator: 'CmdOrCtrl+N', click: () => win.webContents.send('create-window-request') }));
        menu.append(new MenuItem({ label: 'New InPrivate Window', accelerator: 'CmdOrCtrl+Shift+N', click: () => win.webContents.send('create-window-request', null, true) }));
        menu.append(new MenuItem({ type: 'separator' }));
        
        menu.append(new MenuItem({ label: 'History', accelerator: 'CmdOrCtrl+H', click: () => win.webContents.send('create-tab-request', 'shampan://history') }));
        menu.append(new MenuItem({ label: 'Downloads', accelerator: 'CmdOrCtrl+J', click: () => win.webContents.send('create-tab-request', 'shampan://downloads') }));
        menu.append(new MenuItem({ label: 'Favorites', accelerator: 'CmdOrCtrl+Shift+O', click: () => win.webContents.send('create-tab-request', 'shampan://bookmarks') }));
        menu.append(new MenuItem({ type: 'separator' }));
        
        menu.append(new MenuItem({ label: 'Settings', click: () => win.webContents.send('create-tab-request', 'shampan://settings') }));
        menu.append(new MenuItem({ label: 'Clear Browsing Data', click: () => win.webContents.send('clear-data-request') }));
        menu.append(new MenuItem({ type: 'separator' }));
        
        menu.append(new MenuItem({ label: 'Quit', role: 'quit' }));
        
        menu.popup({ window: win });
    }
}

module.exports = new ContextMenuManager();
