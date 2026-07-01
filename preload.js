const { contextBridge, ipcRenderer } = require('electron');

const debounce = (fn, delay) => {
    let timeout;
    return (...args) => {
        clearTimeout(timeout);
        timeout = setTimeout(() => fn(...args), delay);
    };
};

contextBridge.exposeInMainWorld('browserAPI', {
    saveState: debounce((data) => ipcRenderer.send('save-state', data), 1000),
    getState: () => ipcRenderer.invoke('get-state'),

    quit: () => ipcRenderer.send('app-quit'),
    onNewTab: (callback) => ipcRenderer.on('create-tab-request', (e, url) => callback(url)),
    toggleAdBlock: () => ipcRenderer.invoke('toggle-adblock'),
    
    // Persistence
    addHistory: debounce((data) => ipcRenderer.send('add-history', data), 100),
    getHistory: (limit) => ipcRenderer.invoke('get-history', limit),
    seedHistory: (count) => ipcRenderer.invoke('seed-history', count),
    getBookmarks: () => ipcRenderer.invoke('get-bookmarks'),
    toggleBookmark: (data) => ipcRenderer.invoke('toggle-bookmark', data),
    removeBookmark: (url) => ipcRenderer.invoke('remove-bookmark', url),
    updateBookmark: (url, title) => ipcRenderer.invoke('update-bookmark', { url, title }),
    isBookmarked: (url) => ipcRenderer.invoke('is-bookmarked', url),
    getSettings: () => ipcRenderer.invoke('get-settings'),
    saveSetting: debounce((key, value) => ipcRenderer.send('save-setting', { key, value }), 100),

    // Downloads
    getDownloads: () => ipcRenderer.invoke('get-downloads'),
    openDownloadFolder: (path) => ipcRenderer.send('open-download-folder', path),

    onDownloadStarted: (callback) => ipcRenderer.on('download-started', (_, data) => callback(data)),
    onDownloadProgress: (callback) => ipcRenderer.on('download-progress', (_, data) => callback(data)),
    onDownloadDone: (callback) => ipcRenderer.on('download-done', (_, data) => callback(data)),

    // Userscripts (Replacement for Extensions)
    getUserscripts: () => ipcRenderer.invoke('get-userscripts'),
    addUserscript: (script) => ipcRenderer.invoke('add-userscript', script),
    updateUserscript: (id, updates) => ipcRenderer.invoke('update-userscript', { id, updates }),
    removeUserscript: (id) => ipcRenderer.invoke('remove-userscript', id),
    getMatchingScripts: (url) => ipcRenderer.invoke('get-matching-scripts', url),

    // Vault
    savePassword: (domain, user, pass) => ipcRenderer.invoke('vault-save', domain, user, pass),
    getPasswords: (domain) => ipcRenderer.invoke('vault-get', domain),

    onMediaCommand: (callback) => ipcRenderer.on('media-command', (_, cmd) => callback(cmd)),
    onCreateTabRequest: (callback) => ipcRenderer.on('create-tab-request', (_, url) => callback(url)),

    onSettingsUpdated: (callback) => ipcRenderer.on('settings-updated', (_, data) => callback(data)),
    onAddNobotHash: (callback) => ipcRenderer.on('add-nobot-hash', (_, hash) => callback(hash)),
    relayToDebug: (level, msg, source) => ipcRenderer.send('relay-to-debug', level, msg, source),

    createWindow: (url = null, isIncognito = false) => ipcRenderer.send('create-window', url, isIncognito),
    createPopupWindow: (url, partition) => ipcRenderer.send('create-popup-window', { url, partition }),
    showTabContextMenu: (tabId) => ipcRenderer.send('show-tab-context-menu', tabId),
    onTabClose: (callback) => ipcRenderer.on('tab-close', (_, id) => callback(id)),
    onTabCloseOthers: (callback) => ipcRenderer.on('tab-close-others', (_, id) => callback(id)),
    onTabCloseRight: (callback) => ipcRenderer.on('tab-close-right', (_, id) => callback(id)),
    onTabReload: (callback) => ipcRenderer.on('tab-reload', (_, id) => callback(id)),
    onTabReloadActive: (callback) => ipcRenderer.on('tab-reload-active', () => callback()),
    onTabDuplicate: (callback) => ipcRenderer.on('tab-duplicate', (_, id) => callback(id)),
    onTabPin: (callback) => ipcRenderer.on('tab-pin', (_, id) => callback(id)),
    onTabCloseActive: (callback) => ipcRenderer.on('tab-close-active', () => callback()),
    onFocusAddressBar: (callback) => ipcRenderer.on('focus-address-bar', () => callback()),
    showWebviewContextMenu: (params, webContentsId) => ipcRenderer.send('show-webview-context-menu', params, webContentsId),

    selectDownloadFolder: () => ipcRenderer.invoke('select-download-folder'),
    clearData: () => ipcRenderer.invoke('clear-browsing-data'),
    getPreloadPath: (filename) => ipcRenderer.sendSync('get-preload-path', filename),

    // Execute JS inside a webview by tab id (looks up DOM webview element)
    executeScript: (tabId, script) => ipcRenderer.invoke('execute-script', tabId, script),
    registerTabWebContents: (tabId, wcId) => ipcRenderer.send('register-tab-wc', tabId, wcId),
    heartbeat: (msg) => ipcRenderer.send('ui-heartbeat', msg),
    setDefaultBrowser: () => ipcRenderer.invoke('set-default-browser'),

    getProcessMemory: () => ipcRenderer.invoke('get-process-memory'),
    getSettings: () => ipcRenderer.invoke('get-settings'),
    saveSetting: (key, value) => ipcRenderer.send('save-setting', { key, value }),
    getHistory: (limit) => ipcRenderer.invoke('get-history', limit),
    seedHistory: (count) => ipcRenderer.invoke('seed-history', count),
    getBookmarks: () => ipcRenderer.invoke('get-bookmarks'),
    toggleBookmark: (data) => ipcRenderer.invoke('toggle-bookmark', data),
    isBookmarked: (url) => ipcRenderer.invoke('is-bookmarked', url),
    toggleAdBlock: () => ipcRenderer.invoke('toggle-adblock'),
    
    // Tab operations
    onCreateTabRequest: (callback) => ipcRenderer.on('create-tab-request', (e, url) => callback(url)),
    onTabClose: (callback) => ipcRenderer.on('tab-close-active', () => callback()),
    onSettingsUpdated: (callback) => ipcRenderer.on('settings-updated', (e, data) => callback(data)),
    
    // Downloads
    onDownloadStarted: (callback) => ipcRenderer.on('download-started', (e, info) => callback(info)),
    onDownloadProgress: (callback) => ipcRenderer.on('download-progress', (e, info) => callback(info)),
    onDownloadDone: (callback) => ipcRenderer.on('download-done', (e, info) => callback(info)),
    openDownloadFolder: (path) => ipcRenderer.send('open-download-folder', path),
    selectDownloadFolder: () => ipcRenderer.invoke('select-download-folder'),

    // Context Menu
    showTabContextMenu: (tabId) => ipcRenderer.send('show-tab-context-menu', tabId),
    
    // Auth & Popups
    createPopupWindow: (url, partition) => ipcRenderer.send('create-popup-window', { url, partition }),
    captureCredential: (username, password) => ipcRenderer.send('capture-credential', { username, password }),

    // Window controls
    minimize: () => ipcRenderer.invoke('window-minimize'),
    maximize: () => ipcRenderer.invoke('window-maximize'),
    closeWindow: () => ipcRenderer.invoke('window-close'),
    
    // Navigation
    navigateNativeTab: (tabId, action) => ipcRenderer.send('navigate-native-tab', { tabId, action }),
    sendLog: debounce((level, content, source) => ipcRenderer.send('renderer-log', { level, content, source }), 100),
    forceGC: () => ipcRenderer.send('force-gc'),

    // Vault helpers
    vaultList: () => ipcRenderer.invoke('vault-list'),
    vaultDelete: (domain, username) => ipcRenderer.invoke('vault-delete', domain, username),
    onClearDataRequest: (callback) => ipcRenderer.on('clear-data-request', () => callback()),
    onCreateWindowRequest: (callback) => ipcRenderer.on('create-window-request', (_, url, incognito) => callback(url, incognito))
});
