let tabs = [];
let activeTabId = null;
let tabCounter = 0;
let settings = { 
    theme: 'default', 
    showBookmarksBar: true, 
    verticalTabs: false, 
    interceptionRules: [], 
    sleepingTabs: true, 
    sleepTimeout: 5, 
    ntBgCycle: true, 
    ntBgIndex: 0,
    searchEngine: 'https://duckduckgo.com/?q=',
    startupBehavior: 'newtab',
    startupURL: '',
    fbBotHiding: { enabled: false, targetHashes: [], sensitivity: 5 }
};
let closedTabsStack = [];
let suggestionIndex = -1;
let currentSuggestions = [];
let userScripts = []; // { id, domain, code }
let profiles = [
    { id: 'default', name: 'Personal', icon: 'ph-user' },
    { id: 'work', name: 'Work', icon: 'ph-briefcase' },
    { id: 'guest', name: 'Guest', icon: 'ph-detective' }
];
let currentProfile = 'default';
let loadingIntervals = {};

// A small curated set of wallpapers; includes pixel-art style images which will be cycled on the New Tab page
const pixelWallpapers = [
    'https://images.unsplash.com/photo-1550745165-9bc0b252726f?auto=format&fit=crop&q=80&w=2070',
    'https://images.unsplash.com/photo-1550751827-4bd374c3f58b?auto=format&fit=crop&q=80&w=2070',
    'https://images.unsplash.com/photo-1542831371-29b0f74f9713?auto=format&fit=crop&q=80&w=2070',
    'https://images.unsplash.com/photo-1614850523296-d8c1af93d400?auto=format&fit=crop&q=80&w=2070',
    // Pixel-art / 8-bit style backgrounds (open-source / free sources)
    'https://images.unsplash.com/photo-1545235617-9465a6d1bf3d?auto=format&fit=crop&q=80&w=2070',
    'https://images.unsplash.com/photo-1501594907352-04cda38ebc29?auto=format&fit=crop&q=80&w=2070'
];
let currentWallpaperIdx = 0;

const themes = [
    { id: 'default', name: 'Default', icon: '🎨' },
    { id: 'matcha', name: 'Matcha', icon: '🍵' },
    { id: 'midnight', name: 'Midnight', icon: '🌙' },
    { id: 'latte', name: 'Latte', icon: '☕' },
    { id: 'oceanic', name: 'Oceanic', icon: '🌊' },
    { id: 'solarized', name: 'Solarized', icon: '☀️' },
    { id: 'retro', name: 'Retro', icon: '📻' },
    { id: 'rose', name: 'Rose', icon: '🌹' }
];

const internalConfigs = {
    history: { title: 'HISTORY', categories: ['All history', 'Recently closed'], items: () => window.browserAPI.getHistory(100) },
    downloads: { title: 'DOWNLOADS', categories: ['All files', 'PDFs', 'Documents'], items: () => window.browserAPI.getDownloads() },
    settings: { 
        title: 'SETTINGS', 
        categories: [
            'Profiles', 
            'Privacy, search, and services', 
            'Appearance', 
            'Start, home, and new tabs', 
            'Downloads', 
            'System and performance',
            'Nobot'
        ], 
        items: () => Promise.resolve([]) 
    },
    bookmarks: { title: 'BOOKMARKS', categories: ['All bookmarks', 'Mobile bookmarks'], items: () => window.browserAPI.getBookmarks() },
    userscripts: { title: 'USERSCRIPTS', categories: ['All scripts', 'Themes'], items: () => window.browserAPI.getUserscripts() }
};

const getEl = (id) => document.getElementById(id);

// Safe element getter that will throw if the element is missing, helping us catch UI bugs early.
const getElSafe = (id) => {
    const el = document.getElementById(id);
    if (!el) throw new Error(`CRITICAL: Element #${id} not found.`);
    return el;
};

// Execute JS on a webview element with fallbacks for environments
function execOnWebviewElement(wv, script) {
    return new Promise((resolve, reject) => {
        if (!wv) return reject(new Error('no-webview-element'));
        try {
            if (typeof wv.executeJavaScript === 'function') {
                const res = wv.executeJavaScript(script);
                if (res && typeof res.then === 'function') return res.then(resolve).catch(reject);
                return resolve(res);
            }

            // Fallback: use ipc messaging to webview preload which will eval the script
            const requestId = 'r_' + Date.now() + '_' + Math.random().toString(36).slice(2);
            const onIpc = (e) => {
                try {
                    if (!e || !e.channel) return;
                    if (e.channel === 'run-script-result' && e.args && e.args[0] && e.args[0].requestId === requestId) {
                        wv.removeEventListener('ipc-message', onIpc);
                        resolve(e.args[0].result);
                    } else if (e.channel === 'run-script-error' && e.args && e.args[0] && e.args[0].requestId === requestId) {
                        wv.removeEventListener('ipc-message', onIpc);
                        reject(new Error(e.args[0].error));
                    }
                } catch (err) {}
            };
            wv.addEventListener('ipc-message', onIpc);
            try { wv.send('run-script', script, requestId); } catch (e) { wv.removeEventListener('ipc-message', onIpc); return reject(e); }
            setTimeout(() => { try { wv.removeEventListener('ipc-message', onIpc); } catch(e){}; reject(new Error('run-script-timeout')); }, 3000);
        } catch (err) { reject(err); }
    });
}

// These will be populated in init()
let container, addressBar, suggestionsBox, globalOverlay;

// Resilient save helper: attempts to call exposed `browserAPI.saveSetting`, retries briefly if not yet available
function safeSaveSetting(key, value, attempt = 0) {
    try {
        if (window && window.browserAPI && typeof window.browserAPI.saveSetting === 'function') {
            try { window.browserAPI.saveSetting(key, value); } catch (e) { console.error('safeSaveSetting send failed', e); }
            return;
        }
    } catch (e) {}

    if (attempt < 5) {
        setTimeout(() => safeSaveSetting(key, value, attempt + 1), 150);
    } else {
        console.warn('safeSaveSetting: browserAPI unavailable for', key);
    }
}

// Global runtime error & promise handlers to surface silent failures
function _showRuntimeErrorBanner(msg) {
    try {
        let banner = document.getElementById('__runtime_error_banner');
        if (!banner) {
            banner = document.createElement('div');
            banner.id = '__runtime_error_banner';
            banner.style.position = 'fixed';
            banner.style.left = '12px';
            banner.style.right = '12px';
            banner.style.top = '12px';
            banner.style.zIndex = '99999';
            banner.style.background = 'rgba(220,38,38,0.95)';
            banner.style.color = 'white';
            banner.style.padding = '10px 14px';
            banner.style.borderRadius = '8px';
            banner.style.fontWeight = '700';
            banner.style.fontSize = '13px';
            banner.style.boxShadow = '0 4px 18px rgba(0,0,0,0.4)';
            document.body.appendChild(banner);
        }
        banner.innerText = 'Runtime error: ' + (msg || 'see console');
        setTimeout(() => { try { banner.remove(); } catch (e) {} }, 10000);
    } catch (e) { console.error('failed to show runtime banner', e); }
}

window.addEventListener('error', (ev) => {
    const msg = ev.message || String(ev.error);
    // Ignore the common "WebView must be attached" error as it's handled by our polling logic
    if (msg.includes('WebView must be attached') || msg.includes('dom-ready event emitted')) {
        console.warn('[RECOVERY] Suppressing attachment error (already polling):', msg);
        return;
    }
    _showRuntimeErrorBanner(msg);
});

window.addEventListener('unhandledrejection', (ev) => {
    const msg = ev.reason && ev.reason.message ? ev.reason.message : String(ev.reason);
    if (msg.includes('WebView must be attached') || msg.includes('dom-ready event emitted')) {
        console.warn('[RECOVERY] Suppressing attachment rejection (already polling):', msg);
        return;
    }
    _showRuntimeErrorBanner(msg);
});

async function init() {
    setupDebugConsole();
    // Initialize core elements (SYNC first to avoid race conditions)
    container = getElSafe('webview-container');
    addressBar = getElSafe('address-bar');
    suggestionsBox = getElSafe('omnibox-suggestions');
    globalOverlay = getElSafe('global-overlay');

    // 🛡️ BULLETPROOF SETTINGS LOAD
    try {
        const fetchedSettings = await window.browserAPI.getSettings();
        if (fetchedSettings) settings = { ...settings, ...fetchedSettings };
        if (fetchedSettings && fetchedSettings.profiles) {
            // Use persisted profiles if present
            profiles = fetchedSettings.profiles;
            if (Array.isArray(profiles) && profiles.length > 0) currentProfile = profiles[0].id || currentProfile;
        }
    } catch (err) {
        console.error("Backend settings failed to load. Using defaults.", err);
    }

    // Check URL for Incognito flag
    window.isIncognitoWindow = new URLSearchParams(window.location.search).get('incognito') === 'true';

    // Generate the ephemeral ID exactly ONCE for the entire window
    if (window.isIncognitoWindow) {
        window.incognitoSessionId = 'incognito_session_' + Date.now();
    }

    // Trigger Onboarding if not done and not in incognito
    if (!settings.hasOnboarded && !window.isIncognitoWindow) {
        const overlay = getEl('onboarding-overlay');
        const input = getEl('onboard-name');
        const btn = getEl('btn-finish-onboard');
        
        if (overlay && input && btn) {
            overlay.classList.remove('hidden');
            input.oninput = () => {
                btn.innerText = input.value.trim() ? `Continue as ${input.value.trim()}` : 'Continue as User 1';
            };
            btn.onclick = () => {
                const finalName = input.value.trim() || 'User 1';
                updateSetting('profileName', finalName);
                updateSetting('hasOnboarded', true);
                overlay.classList.add('hidden');
                showDownloadToast(`Welcome to Shampan, ${finalName}!`);
                renderProfiles(); 
            };
        }
    }

    // 🛡️ BULLETPROOF UI WIRING (If one fails, the others still run)
    try { applySettings(); } catch(e) { console.error("Settings error:", e); }
    try { setupListeners(); } catch(e) { console.error("Listeners error:", e); }
    try { setupShortcuts(); } catch(e) { console.error("Shortcuts error:", e); }
    try { setupDownloadListeners(); } catch(e) { console.error("Downloads error:", e); }
    try { renderThemes(); } catch(e) { console.error("Themes error:", e); }
    try { renderProfiles(); } catch(e) { console.error("Profiles error:", e); }
    try { renderBookmarksBar(); } catch(e) { console.error("Bookmarks error:", e); }
    try { setupFindListeners(); } catch(e) { console.error("Find error:", e); }
    try { setupSuspender(); } catch(e) { console.error("Suspender error:", e); }
    try { setupVaultListeners(); } catch(e) { console.error("Vault error:", e); }
    try { setupMediaListeners(); } catch(e) { console.error("Media error:", e); }
    try { normalizeInlineHandlers(document); } catch(e) { console.error('normalizeInlineHandlers init error', e); }
    try { attachSettingsSearch(); } catch(e) { console.error('attachSettingsSearch init error', e); }
    
    const params = new URLSearchParams(window.location.search);
    const shouldRestoreParam = params.get('restore') === 'true';
    const urlParam = params.get('url');
    const isDefaultUrl = !urlParam || urlParam === 'shampan://newtab';

    // OBEY STARTUP SETTINGS
    if (shouldRestoreParam && settings.startupBehavior === 'restore' && !window.isIncognitoWindow) {
        try {
            const savedState = await window.browserAPI.getState();
            if (savedState && savedState.tabs && savedState.tabs.length > 0) {
                for (const tabData of savedState.tabs) {
                    await createTab(tabData.url, tabData.persistentId);
                }
                return; // Stop here, tabs are loaded
            }
        } catch (e) {
            console.error("Failed to restore state", e);
        }
    }
    
    // If we are supposed to open a specific page and no explicit URL was passed to the window
    if (isDefaultUrl && settings.startupBehavior === 'specific' && settings.startupURL && !window.isIncognitoWindow) {
        await createTab(settings.startupURL);
        return;
    }

    // Default to URL param, or New Tab if none
    await createTab(urlParam || 'shampan://newtab');

    // Start Memory Profiler (Logs to DevTools Console)
    startProfiling();

    // Ensure global overlay is hidden after init (avoid accidental click blocking)
    try { if (globalOverlay) { globalOverlay.style.display = 'none'; globalOverlay.style.pointerEvents = 'none'; } } catch (e) {}

    // One-time UI click logger for debugging unresponsive UI (only logs clicks inside internal-page)
    try {
        document.addEventListener('click', (e) => {
            try {
                if (e.target && e.target.closest && e.target.closest('#internal-page')) {
                    console.log('[UI CLICK]', e.target.tagName, e.target.id || '', e.target.className || '', e.target);
                }
            } catch (err) {}
        }, true);
    } catch (e) {}

    // TEMP: Broad click logger to forward all clicks to main for debugging
    try {
        document.addEventListener('click', (e) => {
            try {
                if (window && window.browserAPI && typeof window.browserAPI.sendLog === 'function') {
                    const target = e.target || {};
                    const info = `${(target.tagName||'').toLowerCase()} id=${target.id||''} cls=${(target.className||'').toString().replace(/\s+/g,' ')} txt=${(target.innerText||'').toString().slice(0,40)}`;
                    window.browserAPI.sendLog('info', `[CLICK] ${info}`, 'renderer');
                }
            } catch (err) {}
        }, true);
    } catch (e) {}

    // UI heartbeat indicator to show JS is alive
    try {
        let hb = document.getElementById('__ui_heartbeat');
        if (!hb) {
            hb = document.createElement('div');
            hb.id = '__ui_heartbeat';
            hb.style.position = 'fixed';
            hb.style.right = '12px';
            hb.style.bottom = '12px';
            hb.style.zIndex = '99999';
            hb.style.background = 'rgba(0,0,0,0.6)';
            hb.style.color = 'white';
            hb.style.padding = '6px 10px';
            hb.style.borderRadius = '6px';
            hb.style.fontSize = '12px';
            document.body.appendChild(hb);
        }
        setInterval(() => { try { hb.innerText = 'UI OK — ' + new Date().toLocaleTimeString(); } catch (e) {} }, 1000);
    } catch (e) {}
}

// --- Safe wrapper helpers for UI bindings (avoid inline eval) ---
function viewDownloads() {
    try { createTab('shampan://downloads'); } catch (e) { console.error('viewDownloads createTab failed', e); }
    try { hideMenus(); } catch (e) {}
}

function createGuestWindow() {
    try { window.browserAPI.createWindow('shampan://newtab', true); } catch (e) { console.error('createGuestWindow failed', e); }
}

function saveProfileName() {
    try {
        const el = document.getElementById('profile-name-input');
        const v = (el && el.value) ? el.value.trim() : 'User 1';
        updateSetting('profileName', v);
        showDownloadToast('Profile renamed!');
    } catch (e) { console.error('saveProfileName failed', e); }
}

function clearBrowsingDataNow() {
    try { window.browserAPI.clearData().then(() => showDownloadToast('Browsing data cleared!')); } catch (e) { console.error('clearBrowsingDataNow failed', e); }
}

function applyThemeById(id, name) {
    try { document.body.setAttribute('data-theme', id); updateSetting('theme', id); showDownloadToast('Theme applied: ' + (name || id)); } catch (e) { console.error('applyThemeById failed', e); }
}

function deletePayment(idx) {
    try {
        if (!Array.isArray(payments)) payments = settings.payments || [];
        payments.splice(idx, 1);
        updateSetting('payments', payments);
        showPayments();
    } catch (e) { console.error('deletePayment failed', e); }
}

function addPayment() {
    try {
        const name = prompt('Card name');
        const last4 = prompt('Last 4 digits');
        if (name && last4) {
            const p = { name, last4 };
            const arr = settings.payments || [];
            arr.push(p);
            updateSetting('payments', arr);
            showPayments();
        }
    } catch (e) { console.error('addPayment failed', e); }
}

async function deleteVaultPassword(domain, username) {
    try {
        await window.browserAPI.vaultDelete(domain, username);
        showPasswords();
    } catch (e) { console.error('deleteVaultPassword failed', e); }
}

function toggleSetting(key) {
    try { updateSetting(key, !settings[key]); } catch (e) { console.error('toggleSetting failed', e); }
}

function minimizeWindow() { try { window.browserAPI.minimize(); } catch (e) {} }
function maximizeWindow() { try { window.browserAPI.maximize(); } catch (e) {} }
function closeWindow() { try { window.browserAPI.closeWindow(); } catch (e) {} }

// Show saved passwords UI
async function showPasswords() {
    const content = getEl('internal-page-content');
    content.innerHTML = '<div class="p-6">Loading passwords...</div>';
    try {
        const list = await window.browserAPI.vaultList();
        let html = `<div class="p-4"><button onclick="renderSettingsSection('Profiles')" class="chunky-btn px-3 py-1 mb-4">BACK</button><h3 class=\"font-bold text-lg mb-4\">Saved Passwords</h3>`;
        if (!list || Object.keys(list).length === 0) html += '<div class="text-sm opacity-70">No saved passwords.</div>';
        Object.keys(list).forEach(domain => {
            html += `<div class=\"chunky-border p-3 mb-3 rounded\"><div class=\"flex justify-between items-center\"><div><strong>${domain}</strong></div></div>`;
                list[domain].forEach(cred => {
                    html += `<div class=\"mt-2 flex items-center justify-between\"><div class=\"text-sm opacity-80\">${cred.username} — ${cred.password ? '••••••' : 'encrypted'}</div><div><button class=\"chunky-btn px-3 py-1 text-xs mr-2\" onclick=\"navigator.clipboard.writeText('${cred.username}')\">COPY USER</button><button class=\"chunky-btn px-3 py-1 text-xs\" onclick=\"deleteVaultPassword('${domain}','${cred.username}')\">DELETE</button></div></div>`;
            });
            html += `</div>`;
        });
        html += '</div>';
        content.innerHTML = html;
    } catch (err) {
        content.innerHTML = '<div class="p-6 text-red-500">Failed to load passwords.</div>';
        console.error(err);
    }
}

// Simple payments manager (local)
function showPayments() {
    const content = getEl('internal-page-content');
    const payments = settings.payments || [];
        let html = `<div class="p-4"><button onclick="renderSettingsSection('Profiles')" class="chunky-btn px-3 py-1 mb-4">BACK</button><h3 class="font-bold text-lg mb-4">Payment Methods</h3>`;
    if (payments.length === 0) html += '<div class="text-sm opacity-70 mb-4">No saved payment methods.</div>';
    payments.forEach((p, idx) => {
        html += `<div class=\"chunky-border p-3 mb-3 rounded flex items-center justify-between\"><div><div class=\"font-bold\">${p.name || 'Card'}</div><div class=\"text-xs opacity-70\">**** **** **** ${p.last4 || '----'}</div></div><div><button class=\"chunky-btn px-3 py-1 text-xs\" onclick=\"deletePayment(${idx})\">DELETE</button></div></div>`;
    });
        html += `<div class="mt-4"><button class="chunky-btn px-3 py-1" onclick="addPayment()">ADD PAYMENT</button></div>`;
    html += '</div>';
    content.innerHTML = html;
}

// Create a new profile locally and persist
function addProfile() {
    const name = prompt('Profile name');
    if (!name) return;
    const id = `p-${Date.now()}`;
    const newProfile = { id, name, icon: 'ph-user' };
    profiles.push(newProfile);
    updateSetting('profiles', profiles);
    currentProfile = id;
    showDownloadToast('Profile created');
    renderSettingsSection('Profiles');
}

function applyNewTabBackground() {
    try {
        const page = getEl('newtab-page');
        if (!page) return;
        if (settings.ntBgCycle) {
            const hour = new Date().getHours();
            const idx = Math.floor((hour / 24) * pixelWallpapers.length) % pixelWallpapers.length;
            currentWallpaperIdx = idx;
        } else {
            currentWallpaperIdx = settings.ntBgIndex || 0;
        }
        const url = pixelWallpapers[currentWallpaperIdx];
        page.style.backgroundImage = url ? `url(${url})` : '';
        page.style.backgroundSize = 'cover';
        page.style.backgroundPosition = 'center';
    } catch (e) { console.error('applyNewTabBackground', e); }
}

function nextBg() {
    settings.ntBgIndex = ((settings.ntBgIndex || 0) + 1) % pixelWallpapers.length;
    updateSetting('ntBgIndex', settings.ntBgIndex);
    settings.ntBgCycle = false;
    updateSetting('ntBgCycle', false);
}

function prevBg() {
    settings.ntBgIndex = ((settings.ntBgIndex || 0) - 1 + pixelWallpapers.length) % pixelWallpapers.length;
    updateSetting('ntBgIndex', settings.ntBgIndex);
    settings.ntBgCycle = false;
    updateSetting('ntBgCycle', false);
}

function setupDebugConsole() {
    // Prevent multiple interceptions
    if (window.__console_intercepted) return;
    window.__console_intercepted = true;

    const originalLog = console.log;
    const originalError = console.error;
    const originalWarn = console.warn;

    const safeStringify = (obj) => {
        try {
            const cache = new Set();
            return JSON.stringify(obj, (key, value) => {
                if (typeof value === 'object' && value !== null) {
                    if (cache.has(value)) return '[Circular]';
                    cache.add(value);
                }
                return value;
            });
        } catch (e) {
            return String(obj);
        }
    };

    const getCallerInfo = () => {
        try {
            const error = new Error();
            const stack = (error.stack || '').split('\n');
            // Adjust index based on environment
            const callerLine = stack[3] || stack[2] || '';
            const match = callerLine.match(/at\s+(.*)\s+\((.*):(\d+):(\d+)\)/) || callerLine.match(/at\s+(.*):(\d+):(\d+)/);
            if (match) {
                const file = (match[2] || match[1] || '').split('/').pop().split('\\').pop();
                const line = match[3] || match[2] || '0';
                return `${file}:${line}`;
            }
        } catch (e) {}
        return 'renderer';
    };

    const relay = (level, args) => {
        try {
            const content = args.map(a => typeof a === 'object' ? safeStringify(a) : String(a)).join(' ');
            if (window.browserAPI && typeof window.browserAPI.sendLog === 'function') {
                window.browserAPI.sendLog(level, content, getCallerInfo());
            }
        } catch (e) {
            originalError("[DEBUG CONSOLE ERROR]", e);
        }
    };

    console.log = (...args) => { originalLog(...args); relay('info', args); };
    console.error = (...args) => { originalError(...args); relay('error', args); };
    console.warn = (...args) => { originalWarn(...args); relay('warn', args); };

    console.log("%c[SYSTEM] Renderer Console Intercepted", "color: #00ff9d; font-weight: bold;");
}

// Expose selected functions to the global window so inline handlers and older HTML can call them.
(function exposeGlobals() {
    const names = [
        'viewDownloads','createGuestWindow','saveProfileName','clearBrowsingDataNow','applyThemeById',
        'deletePayment','addPayment','deleteVaultPassword','toggleSetting',
        'minimizeWindow','maximizeWindow','closeWindow',
        'renderSettingsSection','renderThemesPage','renderInterceptionsUI','createTab','hideMenus',
        'updateSetting','showDownloadToast','showPasswords','showPayments','addProfile','renderProfiles','renderThemes','renderBookmarksBar','renderInternalContent',
        'editBookmark','deleteBookmark',
        'toggleFBSetting','updateFBSetting','addFBHash','removeFBHash'
    ];
    names.forEach(n => {
        try {
            if (typeof window[n] === 'undefined' && typeof eval(n) === 'function') {
                window[n] = eval(n);
            }
        } catch (e) {
            // ignore missing functions
        }
    });
})();

async function startProfiling() {
    setInterval(async () => {
        try {
            const stats = await window.browserAPI.getProcessMemory();
            // Memory logs removed by user request

        } catch (e) {
            console.error("Profiling error:", e);
        }
    }, 5000);
}

function applySettings() {
    // 1. Apply Theme
    document.body.setAttribute('data-theme', settings.theme || 'default');
    
    // 2. Apply Bookmarks Bar visibility
    const bar = getEl('bookmarks-bar');
    if (bar) bar.classList.toggle('hidden', !settings.showBookmarksBar);
    
    // 3. Update the layout if vertical tabs are on
    renderTabs();

    // 4. Show/hide home button
    const homeBtn = getEl('btn-home');
    if (homeBtn) {
        if (settings.showHomeButton === false) homeBtn.classList.add('hidden');
        else homeBtn.classList.remove('hidden');
    }
    // 5. AdBlock icon state
    try {
        const adBtn = getEl('btn-adblock');
        if (adBtn) {
            const icon = adBtn.querySelector('i');
            if (icon) icon.className = settings.adBlockEnabled ? 'ph-bold ph-shield-check' : 'ph-bold ph-shield-slash opacity-50';
        }
    } catch (e) {}
    // 6. Nobot icon state
    try {
        const nbBtn = getEl('btn-nobot');
        if (nbBtn) {
            const icon = nbBtn.querySelector('i');
            const enabled = settings.fbBotHiding ? settings.fbBotHiding.enabled : false;
            if (icon) icon.className = enabled ? 'ph-bold ph-robot' : 'ph-bold ph-robot opacity-30';
        }
    } catch (e) {}
}

function setupListeners() {
    const wire = (id, event, fn) => {
        const el = getEl(id);
        if (el) {
            console.log(`[WIRE] Wiring ${id} ${event}`);
            // Use addEventListener instead of el[event] for better reliability
            const eventName = event.startsWith('on') ? event.substring(2) : event;
            el.addEventListener(eventName, async (e) => {
                // Visual debug flash to prove the event fired
                const originalShadow = el.style.boxShadow;
                el.style.boxShadow = '0 0 10px red';
                setTimeout(() => { if(el) el.style.boxShadow = originalShadow; }, 200);
                
                try {
                    await fn(e);
                } catch (err) {
                    console.error(`[WIRE][ERROR] ${id} ${event} failed:`, err);
                }
            });
        }
        else console.warn(`[WIRE][FAIL] Could not find element: ${id}`);
    };

    wire('win-min', 'onclick', () => { console.log("Minimize clicked"); window.browserAPI.minimize(); });
    wire('win-max', 'onclick', () => { console.log("Maximize clicked"); window.browserAPI.maximize(); });
    wire('win-close', 'onclick', () => { console.log("Close clicked"); window.browserAPI.closeWindow(); });

    wire('btn-back', 'onclick', () => { const wv = getEl(`wv-${activeTabId}`); if (wv && wv.canGoBack()) wv.goBack(); });
    wire('btn-forward', 'onclick', () => { const wv = getEl(`wv-${activeTabId}`); if (wv && wv.canGoForward()) wv.goForward(); });
    wire('btn-reload', 'onclick', () => {
        const wv = getEl(`wv-${activeTabId}`); if (wv) wv.reload();
        const icon = getEl('reload-icon');
        if (icon) {
            icon.classList.add('animate-spin');
            setTimeout(() => icon.classList.remove('animate-spin'), 500);
        }
    });
    
    wire('btn-adblock', 'onclick', async () => {
        try {
            const isEnabled = await window.browserAPI.toggleAdBlock();
            const icon = getEl('btn-adblock').querySelector('i');
            if (icon) {
                icon.className = isEnabled ? 'ph-bold ph-shield-check' : 'ph-bold ph-shield-slash opacity-50';
            }
        } catch (e) {
            console.error('[ADBLOCK] UI Toggle failed:', e);
        }
    });

    const adBtn = getEl('btn-adblock');
    const adMenu = getEl('adblock-context');
    if (adBtn && adMenu) {
        adBtn.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            adMenu.style.left = `${e.pageX}px`;
            adMenu.style.top = `${e.pageY}px`;
            adMenu.style.display = 'block';
            if (globalOverlay) globalOverlay.style.display = 'block';
        });
        wire('adblock-pause-site', 'onclick', () => {
            const host = (new URL(tabs.find(t=>t.id===activeTabId)?.url || '')).hostname || null;
            if (host) {
                const paused = settings.adBlockPausedSites || [];
                if (!paused.includes(host)) paused.push(host);
                updateSetting('adBlockPausedSites', paused);
            }
            adMenu.style.display = 'none'; if (globalOverlay) globalOverlay.style.display = 'none';
        });
        wire('adblock-open-settings', 'onclick', () => { createTab('shampan://settings'); adMenu.style.display = 'none'; if (globalOverlay) globalOverlay.style.display = 'none'; });
    }

    wire('btn-bookmark', 'onclick', async () => {
        const tab = tabs.find(t => t.id === activeTabId);
        if (tab && !tab.url.startsWith('shampan://')) {
            const isBookmarked = await window.browserAPI.toggleBookmark({ url: tab.url, title: tab.title });
            updateBookmarkIcon(isBookmarked);
            renderBookmarksBar();
        }
    });
    
    if (addressBar) {
        addressBar.onkeydown = (e) => {
            if (e.key === 'Enter') { 
                const selected = suggestionsBox.querySelector('.suggestion-selected');
                const target = selected ? selected.getAttribute('data-url') : addressBar.value;
                hideSuggestions(); 
                navigate(target); 
            }
            else if (e.key === 'Escape') { hideSuggestions(); addressBar.blur(); }
            else if (e.key === 'ArrowDown') { e.preventDefault(); navigateSuggestions(1); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); navigateSuggestions(-1); }
        };
        addressBar.onblur = () => setTimeout(hideSuggestions, 200);
        addressBar.oninput = (e) => handleOmniboxInput(e.target.value);
    }

    wire('add-tab-btn', 'onclick', () => createTab());
    wire('btn-main-menu', 'onclick', () => toggleMenu('main-menu'));
    wire('btn-profile', 'onclick', () => toggleMenu('profile-menu'));
    wire('btn-nobot', 'onclick', () => { createTab('shampan://settings'); setTimeout(() => renderSettingsSection('Nobot'), 100); });
    wire('btn-install-ext', 'onclick', handleInstallExtension);
    wire('btn-toggle-tabs', 'onclick', toggleLayout);
    wire('btn-reader', 'onclick', toggleReaderMode);
    wire('reader-close', 'onclick', () => getEl('reader-overlay').classList.add('hidden'));
    wire('add-tab-v', 'onclick', () => createTab('shampan://newtab'));

    const ntSearch = getEl('nt-search');
    if (ntSearch) ntSearch.onkeydown = (e) => { if (e.key === 'Enter') navigate(e.target.value); };

    wire('nt-bg-settings-btn', 'onclick', () => { getEl('nt-bg-settings').classList.remove('hidden'); });
    wire('nt-bg-close', 'onclick', () => getEl('nt-bg-settings').classList.add('hidden'));
    wire('nt-bg-next', 'onclick', () => { nextBg(); applyNewTabBackground(); });
    wire('nt-bg-prev', 'onclick', () => { prevBg(); applyNewTabBackground(); });

    wire('menu-new-tab', 'onclick', () => { hideMenus(); createTab(); });
    wire('menu-new-window', 'onclick', () => { hideMenus(); window.browserAPI.createWindow('shampan://newtab'); });
    wire('menu-new-incognito', 'onclick', () => { hideMenus(); window.browserAPI.createWindow('shampan://newtab', true); });
    wire('menu-settings', 'onclick', () => { hideMenus(); createTab('shampan://settings'); });
    wire('menu-favorites', 'onclick', () => { hideMenus(); createTab('shampan://bookmarks'); });
    wire('menu-history', 'onclick', () => { hideMenus(); createTab('shampan://history'); });
    wire('menu-downloads', 'onclick', () => { hideMenus(); createTab('shampan://downloads'); });
    wire('menu-userscripts', 'onclick', () => { hideMenus(); createTab('shampan://userscripts'); });
    wire('menu-print', 'onclick', () => { hideMenus(); const wv = getEl(`wv-${activeTabId}`); if (wv) wv.print(); });
    wire('menu-screenshot', 'onclick', () => { hideMenus(); takeScreenshot(); });
    wire('menu-find', 'onclick', () => { hideMenus(); toggleFind(); });
    wire('zoom-in', 'onclick', () => { changeZoom(0.1); });
    wire('zoom-out', 'onclick', () => { changeZoom(-0.1); });
    wire('menu-quit', 'onclick', () => window.electron.quit());

    window.browserAPI.onCreateTabRequest((url) => createTab(url));
    window.browserAPI.onTabClose((id) => closeTab(id));
    window.browserAPI.onSettingsUpdated((data) => {
        try {
            if (!data || !data.key) return;
            if (data.key === 'nobot-toast') {
                showDownloadToast(data.value);
                return;
            }
            settings[data.key] = data.value;
            applySettings();
        } catch (e) {}
    });

    window.browserAPI.onAddNobotHash((hash) => {
        const input = getEl('new-fb-hash');
        if (input) input.value = hash;
        
        const fb = settings.fbBotHiding || { enabled: false, targetHashes: [], sensitivity: 5 };
        if (!fb.targetHashes.includes(hash)) {
            fb.targetHashes.push(hash);
            updateSetting('fbBotHiding', fb);
            showDownloadToast('Profile picture blocked!');
            
            // Relay to main console
            window.browserAPI.relayToDebug('info', `[Nobot] Successfully added new fingerprint: ${hash}`, 'main.js');

            // Re-render the section if we are on the Nobot settings page
            const internalTitle = getEl('internal-page-title');
            if (internalTitle && internalTitle.innerText === 'SETTINGS') {
                const activeItem = document.querySelector('.sidebar-item.active');
                if (activeItem && activeItem.innerText === 'Nobot') {
                    renderSettingsSection('Nobot');
                }
            }
        } else {
            showDownloadToast('Profile picture already blocked');
        }
    });

    console.log("Listeners setup complete.");
}

let activeDownloads = {};

function setupDownloadListeners() {
    // Toggle Flyout
    getEl('btn-downloads-flyout').onclick = (e) => {
        e.stopPropagation();
        toggleMenu('downloads-menu');
    };

    window.browserAPI.onDownloadStarted((info) => {
        getEl('btn-downloads-flyout').classList.remove('hidden');
        getEl('download-badge').classList.remove('hidden');
        
        activeDownloads[info.id] = { ...info, percent: 0 };
        renderDownloadsFlyout();
        
        // Auto-open flyout on new download like Edge
        hideMenus();
        getEl('downloads-menu').classList.remove('hidden-menu');
        globalOverlay.style.display = 'block';
    });

    window.browserAPI.onDownloadProgress((info) => {
        activeDownloads[info.id] = info;
        updateDownloadItemUI(info);
        updateDownloadsPage();
    });

    window.browserAPI.onDownloadDone((info) => {
        activeDownloads[info.id] = { ...info, percent: 100, done: true };
        updateDownloadItemUI(activeDownloads[info.id]);
        getEl('download-badge').classList.add('hidden');
        showDownloadToast(`Completed: ${info.name}`);
        updateDownloadsPage();
    });

}

function renderDownloadsFlyout() {
    const list = getEl('downloads-flyout-list');
    list.innerHTML = '';
    Object.values(activeDownloads).reverse().forEach(dl => {
        const el = document.createElement('div');
        el.id = `dl-item-${dl.id}`;
        el.className = 'chunky-border p-2 bg-[var(--bg-window)] rounded flex flex-col gap-1 hover:bg-[var(--btn-hover)] transition-colors cursor-pointer';
        el.onclick = () => { if(dl.done && dl.path) window.browserAPI.openDownloadFolder(dl.path); };
        
        el.innerHTML = `
            <div class="flex justify-between items-center w-full overflow-hidden">
                <span class="truncate text-xs">${dl.name}</span>
                <span id="dl-text-${dl.id}" class="text-[9px] ${dl.done ? 'text-green-600' : 'text-[var(--primary)]'} shrink-0 ml-2">
                    ${dl.done ? 'DONE' : Math.round(dl.percent) + '%'}
                </span>
            </div>
            <div class="h-1.5 w-full bg-[var(--bg-main)] chunky-border overflow-hidden rounded-full mt-1">
                <div id="dl-bar-${dl.id}" class="h-full bg-[var(--primary)] transition-all duration-200" style="width: ${dl.percent}%"></div>
            </div>
        `;
        list.appendChild(el);
    });
}

function updateDownloadItemUI(dl) {
    const bar = getEl(`dl-bar-${dl.id}`);
    const text = getEl(`dl-text-${dl.id}`);
    if (bar && text) {
        bar.style.width = `${dl.percent}%`;
        if (dl.done) {
            text.innerText = 'DONE';
            text.className = 'text-[9px] text-green-600 shrink-0 ml-2';
            bar.classList.add('!bg-green-500');
        } else {
            text.innerText = `${Math.round(dl.percent)}%`;
        }
    } else {
        renderDownloadsFlyout(); // Fallback if element doesn't exist yet
    }
}

function showDownloadToast(msg) {
    const toast = document.createElement('div');
    toast.className = 'fixed bottom-4 right-4 chunky-menu p-4 z-[200] animate-bounce';
    toast.innerHTML = `<div class="flex items-center gap-3"><i class="ph-bold ph-download-simple text-xl text-[var(--primary)]"></i><span class="font-bold text-sm">${msg}</span></div>`;
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), 3000);
}

async function updateDownloadsPage() {
    const activeTab = tabs.find(t => t.id === activeTabId);
    if (activeTab && activeTab.url === 'shampan://downloads') {
        renderInternalContent('downloads');
    }
}

function toggleMenu(id) {
    const el = getEl(id);
    if (!el) return;
    const isHidden = el.classList.contains('hidden') || el.classList.contains('hidden-menu');
    hideMenus();
    if (isHidden) {
        el.classList.remove('hidden');
        el.classList.remove('hidden-menu');
        if (globalOverlay) {
            globalOverlay.style.display = 'block';
            globalOverlay.style.pointerEvents = 'auto';
        }
        hideWebviews();
    }
}

function hideMenus() {
    document.querySelectorAll('.root-menu').forEach(m => m.classList.add('hidden'));
    document.querySelectorAll('.root-menu').forEach(m => m.classList.add('hidden-menu'));
    if (globalOverlay) {
        globalOverlay.style.display = 'none';
        globalOverlay.style.pointerEvents = 'none';
    }
    showWebviews();
}

function checkOverlay() {
    const menus = ['main-menu', 'themes-menu', 'profile-menu', 'tab-context-menu', 'downloads-menu'];
    const anyMenuOpen = menus.some(id => {
        const el = getEl(id);
        return el && !el.classList.contains('hidden-menu');
    });
    if (globalOverlay) globalOverlay.style.display = anyMenuOpen ? 'block' : 'none';
}

window.hideMenus = hideMenus;

function setupShortcuts() {
    document.addEventListener('keydown', (e) => {
        // Catch Ctrl+R, Cmd+R, and F5 to prevent app reload
        if (((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'r')) || e.key === 'F5') {
            e.preventDefault();
            window.browserAPI.navigateNativeTab(activeTabId, 'reload');
            return;
        }

        if (e.ctrlKey) {
            switch(e.key.toLowerCase()) {
                case 't': e.preventDefault(); createTab(); break;
                case 'h': e.preventDefault(); createTab('shampan://history'); break;
                case 'n': e.preventDefault(); window.browserAPI.createWindow(); break;
                case 'j': e.preventDefault(); createTab('shampan://downloads'); break;
                case 'w': e.preventDefault(); if(activeTabId) closeTab(activeTabId); break;
                case 'l': e.preventDefault(); addressBar.focus(); addressBar.select(); break;
                case 'f': e.preventDefault(); toggleFind(); break;
            }
        }

        if ((e.ctrlKey || e.metaKey) && e.key === 'Tab') {
            e.preventDefault();
            const currentIndex = tabs.findIndex(t => t.id === activeTabId);
            if (currentIndex === -1) return;
            
            let nextIndex;
            if (e.shiftKey) { // Ctrl+Shift+Tab (Go Left)
                nextIndex = currentIndex === 0 ? tabs.length - 1 : currentIndex - 1;
            } else { // Ctrl+Tab (Go Right)
                nextIndex = currentIndex === tabs.length - 1 ? 0 : currentIndex + 1;
            }
            switchTab(tabs[nextIndex].id);
        }
    });
}

function toggleFind() {
    const box = getEl('find-in-page');
    if (box.classList.contains('hidden')) {
        box.classList.remove('hidden');
        getEl('find-input').focus();
    } else {
        closeFind();
    }
}

function closeFind() {
    const box = getEl('find-in-page');
    box.classList.add('hidden');
    const wv = getEl(`wv-${activeTabId}`);
    if (wv) wv.stopFindInPage('clearSelection');
}

function setupFindListeners() {
    const input = getEl('find-input');
    input.oninput = () => {
        const wv = getEl(`wv-${activeTabId}`);
        if (!wv) return;
        if (input.value) wv.findInPage(input.value);
        else wv.stopFindInPage('clearSelection');
    };

    getEl('find-next').onclick = () => {
        const wv = getEl(`wv-${activeTabId}`);
        if (wv && input.value) wv.findInPage(input.value, { findNext: true });
    };

    getEl('find-prev').onclick = () => {
        const wv = getEl(`wv-${activeTabId}`);
        if (wv && input.value) wv.findInPage(input.value, { forward: false, findNext: true });
    };

    getEl('find-close').onclick = closeFind;

    input.onkeydown = (e) => {
        if (e.key === 'Enter') {
            const wv = getEl(`wv-${activeTabId}`);
            if (wv && input.value) wv.findInPage(input.value, { findNext: true });
        } else if (e.key === 'Escape') {
            closeFind();
        }
    };
}


function updateUrlBar(url) {
    if (url.startsWith('shampan://newtab')) addressBar.value = '';
    else addressBar.value = url;
}

async function createTab(url = 'shampan://newtab', persistentId = null) {
    const id = ++tabCounter;
    const pId = persistentId || Date.now() + Math.random().toString(36).substr(2, 9);
    const isInternal = url.startsWith('shampan://');
    const title = isInternal ? url.replace('shampan://', '') : 'Loading...';
    
    const tab = { id, url, title, isInternal, persistentId: pId, zoom: 1, lastActive: Date.now(), isNew: true };
    tabs.push(tab);
    persistState();

    if (!isInternal) {
        injectWebview(tab, url);
    }
    switchTab(id);
}

async function switchTab(id) {
    const tab = tabs.find(t => t.id === id);
    if (!tab) return;

    // CAPTURE THE CURRENT ACTIVE TAB BEFORE SWITCHING
    if (activeTabId && activeTabId !== id) {
        const oldId = activeTabId;
        const activeWv = getEl(`wv-${oldId}`);
        if (activeWv && activeWv.style.display !== 'none') {
            activeWv.capturePage().then(img => {
                const oldTab = tabs.find(t => t.id === oldId);
                if (oldTab) oldTab.screenshot = img.toDataURL();
            }).catch(e => {});
        }
    }

    // Hide overlays
    getEl('newtab-page').classList.add('hidden');
    getEl('incognito-page').classList.add('hidden');
    getEl('internal-page').classList.add('hidden');
    getEl('sleep-overlay').classList.add('hidden');

    activeTabId = id;
    tab.lastActive = Date.now();
    
    document.querySelectorAll('.tab-element').forEach(el => el.classList.remove('tab-active'));

    // Sync global loading bar with tab state
    const bar = getEl('loading-bar');
    const tabLoading = getEl(`loading-${id}`);
    if (bar && tabLoading) {
        bar.style.width = tabLoading.style.width || '0%';
        bar.style.opacity = tabLoading.classList.contains('loading') ? '1' : '0';
        bar.classList.toggle('loading', tabLoading.classList.contains('loading'));
    }

    const isInternal = tab.url.startsWith('shampan://');
    const isNewTab = tab.url === 'shampan://newtab';

    if (tab.isSleeping) {
        wakeTab(id);
        return; // wakeTab will call switchTab again
    } else if (isInternal) {
        // Defer rendering internal content until we determine if this is the New Tab view.
        // New Tab has its own UI (`newtab-page`) and should not render via `internal-page`.
        document.querySelectorAll('webview').forEach(w => w.style.display = 'none');
    } else {
        document.querySelectorAll('webview').forEach(w => {
            w.style.display = 'none';
            w.style.visibility = 'hidden';
        });
        const wv = getEl(`wv-${id}`);
        if (wv && !isInternal) {
            wv.style.display = 'flex';
            wv.style.visibility = 'visible';
            wv.style.height = '100%';
            checkBookmarkStatus(tab.url);
        }
    }
    
    const activeEl = document.querySelector(`.tab-element[data-id="${id}"]`);
    if (activeEl) activeEl.classList.add('tab-active');

    if (isNewTab) {
        if (window.isIncognitoWindow) {
            getEl('incognito-page').classList.remove('hidden');
            getEl('incognito-search').onkeydown = (e) => { if (e.key === 'Enter') navigate(e.target.value); };
            getEl('address-bar').parentElement.style.backgroundColor = '#333';
            getEl('address-bar').style.color = '#fff';
        } else {
            getEl('newtab-page').classList.remove('hidden');
            renderNewTabPage();
            getEl('address-bar').parentElement.style.backgroundColor = '';
            getEl('address-bar').style.color = '';
        }
    } else {
        getEl('address-bar').parentElement.style.backgroundColor = '';
        getEl('address-bar').style.color = '';
    }

    if (isInternal && !isNewTab) {
        getEl('internal-page').classList.remove('hidden');
        renderInternalContent(tab.url.replace('shampan://', ''));
    }

    if (!isInternal) {
        checkBookmarkStatus(tab.url);
    }

    if (addressBar) addressBar.value = isNewTab ? '' : tab.url;
    renderTabs();
    hideMenus();
    getEl('zoom-level').innerText = `${Math.round((tab.zoom || 1) * 100)}%`;
}

function showTabMenu(e, tabId) {
    const tab = tabs.find(t => t.id === tabId);
    if (!tab) return;

    const menu = getEl('tab-context-menu');
    hideMenus();
    
    menu.style.left = `${e.pageX}px`;
    menu.style.top = `${e.pageY}px`;
    menu.classList.remove('hidden-menu');
    globalOverlay.style.display = 'block';

    getEl('tab-menu-right').onclick = () => { hideMenus(); createTab(); };
    getEl('tab-menu-group').onclick = () => { hideMenus(); groupTab(tab.id); };
    getEl('tab-menu-reload').onclick = () => { window.browserAPI.navigateNativeTab(tabId, 'reload'); hideMenus(); };
    getEl('tab-menu-duplicate').onclick = () => { createTab(tab.url); hideMenus(); };
    getEl('tab-menu-pin').onclick = () => { tab.pinned = !tab.pinned; renderTabs(); hideMenus(); };
    getEl('tab-menu-mute').onclick = () => { 
        try {
            const wv = getEl(`wv-${tab.id}`);
            tab.muted = !tab.muted;
            if (wv && typeof wv.setAudioMuted === 'function') wv.setAudioMuted(tab.muted);
            showDownloadToast(tab.muted ? 'Tab muted' : 'Tab unmuted');
            renderTabs();
        } catch (e) { console.error(e); }
        hideMenus(); 
    };
    getEl('tab-menu-pip').onclick = () => { togglePiP(); hideMenus(); };
    getEl('tab-menu-close').onclick = () => { closeTab(tabId); hideMenus(); };
    getEl('tab-menu-close-others').onclick = () => { closeOtherTabs(tabId); hideMenus(); };
    getEl('tab-menu-close-right').onclick = () => { closeTabsToRight(tabId); hideMenus(); };
    getEl('tab-menu-reopen').onclick = () => { reopenClosedTab(); hideMenus(); };
    getEl('tab-menu-vertical').onclick = () => { toggleLayout(); hideMenus(); };
}

function closeOtherTabs(id) {
    tabs.filter(t => t.id !== id).forEach(t => closeTab(t.id));
}

function groupTab(tabId) {
    const tab = tabs.find(t => t.id === tabId);
    if (!tab) return;
    const name = prompt('Group name (leave blank to clear group)');
    if (name === null) return; // cancelled
    if (name === '') {
        delete tab.group;
        showDownloadToast('Tab ungrouped');
    } else {
        tab.group = name;
        showDownloadToast(`Grouped under "${name}"`);
    }
    renderTabs();
}

function closeTabsToRight(id) {
    const idx = tabs.findIndex(t => t.id === id);
    if (idx === -1) return;
    const toClose = tabs.slice(idx + 1);
    toClose.forEach(t => closeTab(t.id));
}

function reopenClosedTab() {
    if (closedTabsStack.length > 0) {
        const last = closedTabsStack.pop();
        createTab(last.url);
    }
}

function closeTab(id, e) {
    if(e) e.stopPropagation();
    const idx = tabs.findIndex(t => t.id === id);
    if(idx === -1) return;
    const tab = tabs[idx];
    
    if (!tab.url.startsWith('shampan://')) {
        closedTabsStack.push({ url: tab.url, title: tab.title });
    }
    
    tabs.splice(idx, 1);
    const wv = getEl(`wv-${id}`);
    if (wv) wv.remove();
    if(activeTabId === id) {
        if(tabs.length > 0) switchTab(tabs[Math.max(0, idx - 1)].id);
        else createTab();
    } else renderTabs();
    persistState();
}

function persistState() {
    const state = {
        tabs: tabs.filter(t => !t.isInternal).map(t => ({ url: t.url, persistentId: t.persistentId }))
    };
    try { safeSaveSetting('browser-state', state); } catch (e) { try { window.browserAPI && window.browserAPI.saveState && window.browserAPI.saveState(state); } catch(e){} }
}

function renderTabs() {
    const horizontalBar = getEl('tab-bar');
    const verticalBar = getEl('vertical-tabs-sidebar');
    const vList = getEl('v-tab-list');
    
    if (settings.verticalTabs) {
        horizontalBar.parentElement.classList.add('hidden');
        verticalBar.classList.remove('hidden');
    } else {
        horizontalBar.parentElement.classList.remove('hidden');
        verticalBar.classList.add('hidden');
    }

    document.querySelectorAll('.tab-element').forEach(el => el.remove());

    tabs.forEach(tab => {
        const active = tab.id === activeTabId;
        const el = document.createElement('div');
        el.setAttribute('data-id', tab.id);
        el.draggable = true;
        el.className = `tab-element flex items-center justify-between px-3 cursor-pointer ${active ? 'tab-active' : 'tab-inactive'} ${tab.isSleeping ? 'opacity-50' : ''} ${tab.isNew ? 'tab-element-new' : ''}`;
        if (tab.isNew) tab.isNew = false;
        if (tab.pinned) {
            el.classList.add('w-12', 'justify-center');
            el.style.flex = '0 0 48px';
        } else if (!settings.verticalTabs) {
            // Make tabs flexible so they squeeze to fit instead of creating a scroll
            // Reduced base width to make the tab bar narrower
            el.style.flex = '1 1 110px';
            el.style.minWidth = '48px';
            el.style.maxWidth = '220px';
        } else {
            el.classList.add('w-full', 'h-10', 'mb-1', 'rounded-lg');
        }

        setupTabDragEvents(el, tab.id);

        el.onclick = () => switchTab(tab.id);
        el.oncontextmenu = (e) => {
            e.preventDefault();
            window.browserAPI.showTabContextMenu(tab.id);
        };
        
        if (tab.pinned) {
            const fallback = `https://www.google.com/s2/favicons?domain=${tab.url.startsWith('http') ? new URL(tab.url).hostname : 'shampan'}&sz=32`;
            el.innerHTML = (tab.favicon ? `<img src="${tab.favicon}" class="w-4 h-4 object-contain" onerror="this.src='${fallback}'">` : `<i class="ph-bold ph-push-pin text-xs"></i>`) + `<div class="tab-loading-bar" id="loading-${tab.id}"></div>`;
        } else {
            const fallback = tab.url.startsWith('http') ? `https://www.google.com/s2/favicons?domain=${new URL(tab.url).hostname}&sz=32` : null;
            const iconHtml = tab.favicon 
                ? `<img src="${tab.favicon}" class="w-3 h-3 object-contain" onerror="this.src='${fallback}'">`
                : (fallback ? `<img src="${fallback}" class="w-3 h-3 object-contain">` : `<i class="ph-bold ${tab.isSleeping ? 'ph-moon' : 'ph-globe'} text-xs"></i>`);
            el.innerHTML = `
                <div class="flex items-center gap-2 overflow-hidden flex-1">
                    ${iconHtml}
                    <span class="truncate text-[11px] font-bold">${tab.title}</span>
                    ${tab.group ? `<span class="ml-2 text-[10px] px-2 py-0.5 rounded bg-[var(--bg-header)] opacity-80">${tab.group}</span>` : ''}
                    ${tab.isAudioPlaying ? `<button class="tab-audio-toggle ml-2 text-[10px] text-[var(--accent)]" title="${tab.muted ? 'Unmute' : 'Mute'}"><i class="ph-bold ${tab.muted ? 'ph-speaker-slash' : 'ph-speaker-hifi'}"></i></button>` : ''}
                </div>
                <div class="tab-loading-bar" id="loading-${tab.id}"></div>
                <button class="hover:text-red-500 text-xs px-1">✕</button>
            `;

            // Close button
            el.querySelector('button').onclick = (e) => { e.stopPropagation(); closeTab(tab.id); };

            // Audio toggle button handler
            const audioBtn = el.querySelector('.tab-audio-toggle');
            if (audioBtn) {
                audioBtn.onclick = (e) => {
                    e.stopPropagation();
                    const wvEl = getEl(`wv-${tab.id}`);
                    if (!wvEl) return;
                    tab.muted = !tab.muted;
                    try { wvEl.setAudioMuted(tab.muted); } catch (err) { console.error('setAudioMuted failed', err); }
                    renderTabs();
                };
            }
        }

        if (settings.verticalTabs) {
            vList.appendChild(el);
        } else {
            horizontalBar.insertBefore(el, getEl('add-tab-btn'));
        }
    });
}


function navigate(input) {
    const query = input.trim();
    if (!query) return;
    // Internal Shampan pages
    if (query.startsWith('shampan://')) {
        const tab = tabs.find(t => t.id === activeTabId);
        if (tab) {
            tab.url = query;
            tab.title = query.replace('shampan://', '').toUpperCase();
            tab.isInternal = true;
            // Hide the webview if it exists
            const wv = getEl(`wv-${tab.id}`);
            if (wv) wv.style.display = 'none';
            renderInternalContent(query.replace('shampan://', ''));
            renderTabs();
            persistState();
            updateUrlBar(query);
            return;
        }
    }

    let url = query;
    const urlRegex = /^(https?:\/\/)?([\da-z\.-]+)\.([a-z\.]{2,6})([\/\w \.-]*)*\/?$/;
    const ipRegex = /^(?:[0-9]{1,3}\.){3}[0-9]{1,3}(:[0-9]+)?$/;
    const localhostRegex = /^localhost(:[0-9]+)?$/;

    if (urlRegex.test(query) || ipRegex.test(query) || localhostRegex.test(query)) {
        if (!query.startsWith('http')) url = 'https://' + query;
    } else {
        const engine = settings.searchEngine || 'https://duckduckgo.com/?q=';
        url = `${engine}${encodeURIComponent(query)}`;
    }

    const tab = tabs.find(t => t.id === activeTabId);
    if (tab) {
        const wasInternal = tab.url.startsWith('shampan://');
        tab.url = url;
        tab.isInternal = false;

        if (wasInternal) {
            injectWebview(tab, url);
        } else {
            const wv = getEl(`wv-${activeTabId}`);
            if (wv) wv.src = url;
        }
        switchTab(activeTabId); // Force UI update
    }
}

async function checkBookmarkStatus(url) {
    const isBookmarked = await window.browserAPI.isBookmarked(url);
    updateBookmarkIcon(isBookmarked);
}

function updateBookmarkIcon(isBookmarked) {
    const icon = getEl('btn-bookmark').querySelector('i');
    icon.className = isBookmarked ? 'ph-fill ph-star' : 'ph-bold ph-star';
    getEl('btn-bookmark').style.color = isBookmarked ? 'var(--accent)' : 'var(--text-muted)';
}

async function renderBookmarksBar() {
    const bar = getEl('bookmarks-bar');
    try {
        const bookmarks = await window.browserAPI.getBookmarks();
        if (bookmarks && bookmarks.length > 0) {
            bar.classList.remove('hidden'); // Only show if we have data
            bar.innerHTML = '';
            bookmarks.slice(0, 10).forEach(b => {
                const el = document.createElement('button');
                el.className = 'hover:text-[var(--primary)] truncate max-w-[150px]';
                el.innerText = b.title || b.url;
                el.onclick = () => navigate(b.url);
                bar.appendChild(el);
            });
        } else {
            bar.classList.add('hidden');
        }
    } catch (error) {
        bar.classList.add('hidden'); // Hide if the backend crashes
    }
}

async function renderInternalContent(type) {
    const config = internalConfigs[type] || internalConfigs.history;
    const sidebar = getEl('internal-sidebar');
    const content = getEl('internal-page-content');
    
    getEl('internal-page-title').innerText = config.title;
    sidebar.innerHTML = '';
    config.categories.forEach((cat, i) => {
        const el = document.createElement('div');
        el.className = `sidebar-item ${i === 0 ? 'active' : ''}`;
        el.innerText = cat;
        el.onclick = () => {
            document.querySelectorAll('.sidebar-item').forEach(s => s.classList.remove('active'));
            el.classList.add('active');
            getEl('internal-content-title').innerText = cat;

            if (cat === 'Extensions' || cat === 'All scripts') {
                renderUserscriptsUI();
            }
            if (cat === 'Interceptions') {
                renderInterceptionsUI();
            }
        };
        sidebar.appendChild(el);
    });

    content.innerHTML = '';
    content.classList.remove('internal-page-transition');
    void content.offsetWidth; // Force reflow
    content.classList.add('internal-page-transition');

    // Show persistent settings search only for settings internal page
    const internalSearchWrapper = getEl('internal-search');
    if (internalSearchWrapper) {
        if (type === 'settings') internalSearchWrapper.classList.remove('hidden');
        else internalSearchWrapper.classList.add('hidden');
    }

    if (type === 'settings') {
        // Override the sidebar click handlers specifically for settings
        sidebar.querySelectorAll('.sidebar-item').forEach((el, i) => {
            el.onclick = () => {
                document.querySelectorAll('.sidebar-item').forEach(s => s.classList.remove('active'));
                el.classList.add('active');
                getEl('internal-content-title').innerText = config.categories[i];
                renderSettingsSection(config.categories[i]);
            };
        });
        // Render default tab
        renderSettingsSection(config.categories[0]);
        return;
    }
    
    const items = await config.items();
    if (items.length === 0) {
        content.innerHTML = `<div class="p-12 text-center opacity-30 font-bold text-xl">EMPTY</div>`;
    } else {
        // Phase 4: Frontend DOM Virtualization
        const itemHeight = type === 'downloads' ? 100 : 85;
        const container = content.parentElement.parentElement; // The scrollable wrapper (line 462 in index.html)
        
        // Add a seed button for history stress test
        if (type === 'history') {
            const seedBtn = document.createElement('button');
            seedBtn.className = 'chunky-btn px-4 py-2 text-xs mb-4';
            seedBtn.innerText = 'SEED 10,000 HISTORY ITEMS';
            seedBtn.onclick = async () => {
                seedBtn.innerText = 'SEEDING...';
                seedBtn.disabled = true;
                await window.browserAPI.seedHistory(10000);
                renderInternalContent('history');
            };
            content.appendChild(seedBtn);
        }

        const listContainer = document.createElement('div');
        listContainer.style.position = 'relative';
        listContainer.style.height = `${items.length * itemHeight}px`;
        content.appendChild(listContainer);

        const renderVisible = () => {
            const scrollTop = container.scrollTop;
            const viewHeight = container.clientHeight;
            
            const start = Math.max(0, Math.floor((scrollTop - 100) / itemHeight));
            const end = Math.min(items.length, Math.ceil((scrollTop + viewHeight + 100) / itemHeight));

            listContainer.innerHTML = '';
            // If it's history, keep the seed button if it was there (actually just re-add it)
            if (type === 'history') {
                const seedBtn = document.createElement('button');
                seedBtn.className = 'chunky-btn px-4 py-2 text-xs mb-4 absolute -top-12 left-0';
                seedBtn.innerText = 'SEED 10,000 HISTORY ITEMS';
                seedBtn.onclick = async () => {
                    await window.browserAPI.seedHistory(10000);
                    renderInternalContent('history');
                };
                listContainer.appendChild(seedBtn);
            }

            for (let i = start; i < end; i++) {
                const item = items[i];
                const el = document.createElement('div');
                el.className = 'chunky-border p-5 rounded-lg bg-[var(--bg-header)] hover:bg-[var(--accent)] cursor-pointer flex justify-between items-center transition-all absolute w-full';
                el.style.top = `${i * itemHeight}px`;
                el.style.height = `${itemHeight - 10}px`; // Account for gap

                if (type === 'downloads') {
                    const progress = item.percent || 0;
                    const isDone = item.state === 'completed';
                    el.onclick = () => window.browserAPI.openDownloadFolder(item.path);
                    el.innerHTML = `
                        <div class="flex-1 flex flex-col gap-2">
                            <div class="flex justify-between items-center pr-4">
                                <span class="font-bold text-lg">${item.name}</span>
                                <span class="text-xs font-bold ${isDone ? 'text-green-600' : 'text-[var(--primary)]'}">${isDone ? 'COMPLETED' : progress.toFixed(0) + '%'}</span>
                            </div>
                            <div class="h-2 w-full bg-[var(--bg-window)] chunky-border overflow-hidden rounded-full">
                                <div class="h-full bg-[var(--primary)] transition-all duration-300" style="width: ${progress}%"></div>
                            </div>
                            <span class="text-[10px] opacity-60 truncate">${item.url}</span>
                        </div>
                    `;
                } else if (type === 'bookmarks') {
                    el.onclick = () => navigate(item.url);
                    el.innerHTML = `
                        <div class="flex flex-col gap-1">
                            <span class="font-bold text-lg truncate max-w-md">${item.title || 'UNTITLED'}</span>
                            <span class="text-xs opacity-60 truncate max-w-md">${item.url}</span>
                        </div>
                        <div class="flex gap-2">
                            <button onclick="event.stopPropagation(); editBookmark('${item.url}')" class="chunky-btn h-8 w-8 flex items-center justify-center" title="Edit title"><i class="ph-bold ph-pencil"></i></button>
                            <button onclick="event.stopPropagation(); deleteBookmark('${item.url}')" class="chunky-btn h-8 w-8 flex items-center justify-center text-red-500" title="Delete bookmark"><i class="ph-bold ph-trash"></i></button>
                        </div>
                    `;
                } else {
                    el.onclick = () => navigate(item.url);
                    el.innerHTML = `
                        <div class="flex flex-col gap-1">
                            <span class="font-bold text-lg truncate max-w-md">${item.title || 'UNTITLED'}</span>
                            <span class="text-xs opacity-60 truncate max-w-md">${item.url}</span>
                        </div>
                        <i class="ph-bold ph-arrow-right"></i>
                    `;
                }
                listContainer.appendChild(el);
            }
        };

        container.onscroll = renderVisible;
        renderVisible();
    }
}

function loadInternalPage(url) {
    try {
        const type = (url || '').replace('shampan://', '');
        renderInternalContent(type);
    } catch (e) {
        console.error('loadInternalPage error:', e);
    }
}

async function renderUserscriptsUI() {
    const content = getEl('internal-page-content');
    const scripts = await window.browserAPI.getUserscripts();
    
    content.innerHTML = `
        <div class="flex items-center justify-between mb-8">
            <div>
                <h2 class="text-2xl font-bold mb-2">USERSCRIPTS & THEMES</h2>
                <p class="text-xs opacity-60">Inject custom JS and CSS into websites to bend them to your will.</p>
            </div>
            <button id="btn-new-script" class="chunky-btn px-6 py-2.5 text-xs font-bold bg-[var(--accent)] text-[var(--text-on-accent)]">NEW SCRIPT</button>
        </div>
        <div id="scripts-list" class="flex flex-col gap-4">
            ${scripts.length === 0 ? '<div class="p-8 opacity-30 text-center font-bold chunky-border rounded-xl">NO SCRIPTS INSTALLED</div>' : ''}
        </div>
    `;

    const list = getEl('scripts-list');
    scripts.forEach(s => {
        const el = document.createElement('div');
        el.className = 'chunky-border p-5 rounded-xl bg-[var(--bg-window)] flex items-center justify-between shadow-sm hover:shadow-md transition-all';
        el.innerHTML = `
            <div class="flex items-center gap-4">
                <div class="h-10 w-10 rounded-lg bg-[var(--bg-main)] flex items-center justify-center text-[var(--primary)] chunky-border">
                    <i class="ph-bold ph-code"></i>
                </div>
                <div class="flex flex-col gap-0.5">
                    <span class="font-bold text-sm">${s.name}</span>
                    <span class="text-[10px] opacity-60 tracking-widest font-black">${s.matchUrl}</span>
                </div>
            </div>
            <div class="flex items-center gap-2">
                <button class="chunky-btn px-3 py-1.5 text-[10px] font-black ${s.enabled ? 'text-green-500' : 'opacity-50'}" id="toggle-script-${s.id}">${s.enabled ? 'ENABLED' : 'DISABLED'}</button>
                <button class="chunky-btn px-3 py-1.5 text-[10px] font-black" id="edit-script-${s.id}">EDIT</button>
                <button class="chunky-btn px-3 py-1.5 text-[10px] font-black text-red-500" id="delete-script-${s.id}">DELETE</button>
            </div>
        `;
        list.appendChild(el);

        getEl(`toggle-script-${s.id}`).onclick = async () => {
            await window.browserAPI.updateUserscript(s.id, { enabled: !s.enabled });
            renderUserscriptsUI();
        };
        getEl(`edit-script-${s.id}`).onclick = () => renderScriptEditor(s);
        getEl(`delete-script-${s.id}`).onclick = async () => {
            if (confirm(`Delete script "${s.name}"?`)) {
                await window.browserAPI.removeUserscript(s.id);
                renderUserscriptsUI();
            }
        };
    });

    getEl('btn-new-script').onclick = () => renderScriptEditor();
}

function renderScriptEditor(script = null) {
    const content = getEl('internal-page-content');
    content.innerHTML = `
        <div class="flex items-center justify-between mb-8">
            <h2 class="text-2xl font-bold">${script ? 'EDIT SCRIPT' : 'NEW USERSCRIPT'}</h2>
            <button id="btn-back-to-list" class="chunky-btn px-4 py-2 text-xs font-bold">BACK TO LIST</button>
        </div>
        <div class="flex flex-col gap-6 max-w-3xl">
            <div class="flex flex-col gap-2">
                <label class="text-xs font-black opacity-60">SCRIPT NAME</label>
                <input type="text" id="script-name" value="${script ? script.name : 'My Custom Script'}" class="chunky-border px-4 py-3 bg-[var(--bg-window)] font-bold text-sm outline-none">
            </div>
            <div class="flex flex-col gap-2">
                <label class="text-xs font-black opacity-60">MATCH URL (WILDCARDS ALLOWED, e.g. *google.com*)</label>
                <input type="text" id="script-match" value="${script ? script.matchUrl : '*'}" class="chunky-border px-4 py-3 bg-[var(--bg-window)] font-bold text-sm outline-none">
            </div>
            <div class="flex flex-col gap-2">
                <label class="text-xs font-black opacity-60">JAVASCRIPT CODE</label>
                <textarea id="script-js" class="chunky-border p-4 bg-[#1e1e1e] text-green-400 font-mono text-xs h-48 outline-none" placeholder="// Your JS here...">${script ? script.jsCode || '' : ''}</textarea>
            </div>
            <div class="flex flex-col gap-2">
                <label class="text-xs font-black opacity-60">CUSTOM CSS (THEME)</label>
                <textarea id="script-css" class="chunky-border p-4 bg-[#1e1e1e] text-blue-400 font-mono text-xs h-32 outline-none" placeholder="/* Your CSS here... */">${script ? script.cssCode || '' : ''}</textarea>
            </div>
            <div class="flex gap-4 mt-4">
                <button id="btn-save-script" class="chunky-btn px-8 py-3 font-black bg-[var(--accent)] text-[var(--text-on-accent)]">SAVE SCRIPT</button>
            </div>
        </div>
    `;

    getEl('btn-back-to-list').onclick = () => renderUserscriptsUI();
    getEl('btn-save-script').onclick = async () => {
        const data = {
            name: getEl('script-name').value,
            matchUrl: getEl('script-match').value,
            jsCode: getEl('script-js').value,
            cssCode: getEl('script-css').value
        };

        if (script) {
            await window.browserAPI.updateUserscript(script.id, data);
        } else {
            await window.browserAPI.addUserscript(data);
        }
        renderUserscriptsUI();
        showDownloadToast('Script saved successfully!');
    };
}

function renderThemes() {
    const list = getEl('themes-list');
    list.innerHTML = '';
    themes.forEach(t => {
        const el = document.createElement('div');
        el.className = 'px-4 py-2 chunky-menu-item cursor-pointer flex items-center gap-3';
        el.onclick = () => {
            document.body.setAttribute('data-theme', t.id);
            safeSaveSetting('theme', t.id);
            hideMenus();
        };
        el.innerHTML = `<span>${t.icon}</span><span>${t.name}</span>`;
        list.appendChild(el);
    });
}

function renderProfiles() {
    const list = getEl('profiles-list');
    list.innerHTML = '';
    profiles.forEach(p => {
        const active = p.id === currentProfile;
        const el = document.createElement('div');
        el.className = `px-4 py-2 chunky-menu-item cursor-pointer flex items-center justify-between ${active ? 'bg-[var(--accent)]' : ''}`;
        el.onclick = () => switchProfile(p.id);
        el.innerHTML = `
            <div class="flex items-center gap-3">
                <i class="ph-bold ${p.icon} text-lg"></i>
                <span>${p.name}</span>
            </div>
            ${active ? '<i class="ph-bold ph-check text-xs"></i>' : ''}
        `;
        list.appendChild(el);
    });

    // Update toolbar icon
    const activeProfile = profiles.find(p => p.id === currentProfile);
    if (activeProfile) {
        getEl('btn-profile').querySelector('i').className = `ph-bold ${activeProfile.icon}`;
    }
}

function switchProfile(profileId) {
    currentProfile = profileId;
    renderProfiles();
    hideMenus();
    showDownloadToast(`Switched to ${profiles.find(p => p.id === profileId).name} profile`);
}

function checkExtensionPage(url) {
    const btn = getEl('btn-install-ext');
    if (url.includes('chromewebstore.google.com/detail/') || url.includes('chrome.google.com/webstore/detail/')) {
        btn.classList.remove('hidden');
    } else {
        btn.classList.add('hidden');
    }
}

async function handleInstallExtension() {
    const url = addressBar.value;
    // Improved regex to handle both new and old store URLs
    const match = url.match(/\/detail\/[^/]+\/([a-z]{32})/) || url.match(/\/detail\/([a-z]{32})/);
    if (!match) {
        alert("Could not detect Extension ID. Please make sure you are on a detail page.");
        return;
    }
    
    const extensionId = match[1];
    const btn = getEl('btn-install-ext');
    btn.innerHTML = '<i class="ph-bold ph-circle-notch animate-spin"></i> INSTALLING...';
    btn.disabled = true;

    try {
        const result = await window.browserAPI.installFromStore(extensionId);
        if (result.success) {
            showDownloadToast(`Successfully installed ${result.name}!`);
        } else {
            alert(`Failed to install extension: ${result.error}`);
        }
    } catch (err) {
        alert(`Error: ${err.message}`);
    } finally {
        btn.innerHTML = '<i class="ph-bold ph-plus-circle"></i> INSTALL';
        btn.disabled = false;
    }
}

function setupSuspender() {
    setInterval(async () => {
        if (!settings.sleepingTabs) return;
        const now = Date.now();
        const timeoutMs = (settings.sleepTimeout || 5) * 60 * 1000;

        for (const tab of tabs) {
            if (tab.id === activeTabId) continue;
            if (tab.isSleeping) continue;
            if (tab.isInternal) continue;

            if (now - tab.lastActive > timeoutMs) {
                await sleepTab(tab.id);
            }
        }
    }, 30000); // Check every 30 seconds in production
}

async function sleepTab(id) {
    const tab = tabs.find(t => t.id === id);
    if (!tab) return;
    
    const wv = getEl(`wv-${id}`);
    if (!wv) return;

    try {
        console.log(`[PHASE 2] Sleeping tab ${id}`);
        
        // 1. Trigger State Capture
        wv.send('shampan-feature-command', 'capture-tab-state');
        
        // 2. Wait briefly for IPC response (captured in the ipc-message listener)
        await new Promise(r => setTimeout(r, 300));

        // 3. Attempt to capture a screenshot
        try {
            const nativeImage = await wv.capturePage();
            tab.screenshot = nativeImage.toDataURL();
        } catch (e) {
            console.warn(`Could not capture screenshot for ${id}:`, e.message);
        }
        
        tab.isSleeping = true;
        
        // Remove the webview completely to free process memory
        wv.remove();
        
        // Force garbage collection in main process
        if (window.browserAPI.forceGC) window.browserAPI.forceGC();
        
        renderTabs();
    } catch (e) {
        console.error(`Failed to sleep tab ${id}:`, e);
    }
}

function wakeTab(id) {
    const tab = tabs.find(t => t.id === id);
    if (!tab) return;

    console.log(`[PHASE 2] Waking tab ${id}`);
    tab.isSleeping = false;
    tab.screenshot = null;
    
    // Re-inject the webview
    injectWebview(tab, tab.url);
    
    // Switch to it to show the webview
    switchTab(id);
}

function showSleepOverlay(screenshot) {
    const overlay = getEl('sleep-overlay');
    const img = getEl('sleep-screenshot');
    if (screenshot) img.src = screenshot;
    overlay.classList.remove('hidden');
}

function hideSleepOverlay() {
    getEl('sleep-overlay').classList.add('hidden');
}

async function wakeActiveTab() {
    if (activeTabId) wakeTab(activeTabId);
}
window.wakeActiveTab = wakeActiveTab;

function setupVaultListeners() {
    getEl('btn-vault-close').onclick = () => getEl('password-bubble').classList.add('hidden');
    getEl('btn-vault-never').onclick = () => getEl('password-bubble').classList.add('hidden');
    getEl('btn-vault-save').onclick = async () => {
        const user = getEl('vault-user').value;
        const pass = getEl('vault-pass').value;
        const url = addressBar.value;
        try {
            const domain = new URL(url).hostname;
            await window.browserAPI.savePassword(domain, user, pass);
            showDownloadToast('Password saved to vault');
            getEl('password-bubble').classList.add('hidden');
        } catch (err) {
            console.error(err);
        }
    };
}

async function injectAutofill(tabId, url) {
    try {
        const domain = new URL(url).hostname;
        const credentials = await window.browserAPI.getPasswords(domain);
        if (credentials.length === 0) return;

        const { username, password } = credentials[0];
        const script = `
            (function() {
                const userField = document.querySelector('input[type="text"], input[type="email"], input[name*="user"], input[name*="login"]');
                const passField = document.querySelector('input[type="password"]');
                if (userField && passField) {
                    userField.value = "${username}";
                    passField.value = "${password}";
                    userField.dispatchEvent(new Event('input', { bubbles: true }));
                    passField.dispatchEvent(new Event('input', { bubbles: true }));
                }
            })();
        `;
        window.browserAPI.executeScript(tabId, script);
    } catch (err) {}
}

function setupPasswordCapture(tabId) {
    const script = `
        (function() {
            const forms = document.querySelectorAll('form');
            forms.forEach(form => {
                form.addEventListener('submit', () => {
                    const userField = form.querySelector('input[type="text"], input[type="email"], input[name*="user"], input[name*="login"]');
                    const passField = form.querySelector('input[type="password"]');
                    if (userField && passField && passField.value) {
                        window.browserAPI.captureCredential(userField.value, passField.value);
                    }
                });
            });
        })();
    `;
    window.browserAPI.executeScript(tabId, script);
}

function toggleReaderMode() {
    const wv = getEl(`wv-${activeTabId}`);
    if (!wv) return;
    
    // Send the command to the CSP-safe preload script
    wv.send('shampan-feature-command', 'trigger-reader');
}

async function injectUserScripts(wv) {
    const url = wv.src;
    if (!url || url.startsWith('shampan://')) return;
    
    try {
        const scripts = await window.browserAPI.getMatchingScripts(url);
        scripts.forEach(s => {
            if (s.jsCode) wv.executeJavaScript(s.jsCode).catch(e => console.error('JS Injection Error', e));
            if (s.cssCode) wv.insertCSS(s.cssCode).catch(e => console.error('CSS Injection Error', e));
        });
    } catch (e) {
        console.error('UserScript Injection Error', e);
    }
}

function setupMediaListeners() {
    window.browserAPI.onMediaCommand((cmd) => {
        const wv = getEl(`wv-${activeTabId}`);
        if (!wv) return;
        
        if (cmd === 'playPause') wv.send('shampan-feature-command', 'media-playpause');
        if (cmd === 'next') wv.send('shampan-feature-command', 'media-next');
        if (cmd === 'previous') wv.send('shampan-feature-command', 'media-prev');
    });
}

async function togglePiP() {
    const wv = getEl(`wv-${activeTabId}`);
    if (wv) wv.send('shampan-feature-command', 'toggle-pip');
}

function injectInterceptions(wv) {
    const url = wv.src;
    if (!url) return;
    settings.interceptionRules.forEach(rule => {
        if (url.includes(rule.domain)) {
            const css = `${rule.selector} { display: none !important; }`;
            wv.insertCSS(css);
        }
    });
}

function renderInterceptionsUI() {
    const content = getEl('internal-page-content');
    content.innerHTML = `
        <div class="chunky-border p-8 rounded-xl bg-[var(--bg-header)] flex flex-col items-center gap-6">
            <i class="ph-bold ph-eye-slash text-6xl opacity-30"></i>
            <div class="text-center">
                <h2 class="text-2xl font-bold mb-2">INTERCEPTIONS</h2>
                <p class="text-xs opacity-60 max-w-xs">Hide specific elements on websites using CSS selectors.</p>
            </div>
            <div class="w-full max-w-md flex flex-col gap-3">
                <input type="text" id="intercept-domain" class="chunky-border px-4 py-2 bg-[var(--bg-window)] text-sm font-bold" placeholder="DOMAIN (e.g. instagram.com)">
                <input type="text" id="intercept-selector" class="chunky-border px-4 py-2 bg-[var(--bg-window)] text-sm font-bold" placeholder="CSS SELECTOR (e.g. .specific-chat)">
                <button id="btn-add-intercept" class="chunky-btn py-3 text-sm font-bold mt-2">ADD RULE</button>
            </div>
        </div>
        <div id="interception-list" class="mt-8 flex flex-col gap-2"></div>
    `;

    const renderList = () => {
        const list = getEl('interception-list');
        list.innerHTML = settings.interceptionRules.length === 0 ? '<div class="p-4 opacity-30 text-center font-bold">NO RULES DEFINED</div>' : '';
        settings.interceptionRules.forEach((rule, idx) => {
            const el = document.createElement('div');
            el.className = 'chunky-border p-4 bg-[var(--bg-main)] flex items-center justify-between';
            el.innerHTML = `
                <div class="flex flex-col">
                    <span class="text-xs font-black text-[var(--accent)]">${rule.domain}</span>
                    <span class="text-[10px] opacity-60 font-mono">${rule.selector}</span>
                </div>
                <button class="chunky-btn h-8 w-8 text-red-500"><i class="ph-bold ph-trash"></i></button>
            `;
            el.querySelector('button').onclick = () => {
                settings.interceptionRules.splice(idx, 1);
                // Persist changes to backend
                safeSaveSetting('interceptionRules', settings.interceptionRules);
                renderList();
            };
            list.appendChild(el);
        });
    };

    getEl('btn-add-intercept').onclick = () => {
        const domain = getEl('intercept-domain').value.trim();
        const selector = getEl('intercept-selector').value.trim();
        if (domain && selector) {
            settings.interceptionRules.push({ domain, selector });
            getEl('intercept-domain').value = '';
            getEl('intercept-selector').value = '';
            // Persist new rule to backend
            safeSaveSetting('interceptionRules', settings.interceptionRules);
            renderList();
        }
    };

    renderList();
}

function setupTabDragEvents(el, id) {
    // Use HTML5 drag-and-drop for stable reordering, with vertical detach check
    let startScreenY = 0;
    const detachThreshold = 140;

    el.addEventListener('dragstart', (e) => {
        try {
            e.dataTransfer.setData('tab-id', id);
            e.dataTransfer.effectAllowed = 'move';
            startScreenY = e.screenY || 0;
            el.style.opacity = '0.4';
        } catch (err) {}
    });

    el.addEventListener('dragend', (e) => {
        el.style.opacity = '1';
        const endY = e.screenY || 0;
        if (Math.abs(endY - startScreenY) > detachThreshold) {
            const tab = tabs.find(t => t.id === id);
            if (tab && !tab.isInternal && tabs.length > 1) {
                window.browserAPI.createWindow(tab.url);
                closeTab(id);
            }
        }
    });

    el.addEventListener('dragover', (e) => {
        e.preventDefault();
        el.classList.add('drag-over');
    });

    el.addEventListener('dragleave', () => {
        el.classList.remove('drag-over');
    });

    el.addEventListener('drop', (e) => {
        e.preventDefault();
        el.classList.remove('drag-over');
        try {
            const draggedId = parseInt(e.dataTransfer.getData('tab-id'));
            if (draggedId === id) return;
            const fromIdx = tabs.findIndex(t => t.id === draggedId);
            const toIdx = tabs.findIndex(t => t.id === id);
            if (fromIdx === -1 || toIdx === -1) return;
            const [movedTab] = tabs.splice(fromIdx, 1);
            tabs.splice(toIdx, 0, movedTab);
            renderTabs();
        } catch (err) {}
    });
}

function changeZoom(delta) {
    const tab = tabs.find(t => t.id === activeTabId);
    if (!tab) return;
    tab.zoom = (tab.zoom || 1) + delta;
    tab.zoom = Math.min(Math.max(0.5, tab.zoom), 3);
    const wv = getEl(`wv-${activeTabId}`);
    if (wv) wv.setZoomFactor(tab.zoom);
    getEl('zoom-level').innerText = `${Math.round(tab.zoom * 100)}%`;
}

async function takeScreenshot() {
    try {
        const wv = getEl(`wv-${activeTabId}`);
        if (!wv) return;
        const webContentsId = wv.getWebContentsId();
        const dataUrl = await window.browserAPI.capturePage(webContentsId); // Handled by updated IPC if provided, otherwise just mock it.
        if (!dataUrl) { showDownloadToast('Screenshot not available natively yet.'); return; }
        const link = document.createElement('a');
        link.href = dataUrl;
        link.download = `shampan-screenshot-${Date.now()}.png`;
        link.click();
        showDownloadToast('Screenshot saved to downloads!');
    } catch (e) {
        showDownloadToast('Screenshot failed');
    }
}

async function handleOmniboxInput(val) {
    if (!val.trim()) { hideSuggestions(); return; }
    
    let combinedSuggestions = [];
    
    // 1. Search Local History First
    const history = await window.browserAPI.getHistory(100);
    const localMatches = history
        .filter(h => h.url.toLowerCase().includes(val.toLowerCase()) || (h.title && h.title.toLowerCase().includes(val.toLowerCase())))
        .map(h => h.url)
        .slice(0, 3); // Top 3 local matches
        
    combinedSuggestions.push(...localMatches);

    // 2. Fetch Web Suggestions
    try {
        const res = await fetch(`https://duckduckgo.com/ac/?q=${encodeURIComponent(val)}&type=list`);
        const data = await res.json();
        const webMatches = data[1] || [];
        
        // Combine and remove duplicates
        combinedSuggestions = [...new Set([...combinedSuggestions, ...webMatches])].slice(0, 8);
        showSuggestions(combinedSuggestions);
    } catch (e) {
        showSuggestions(combinedSuggestions);
    }
}

function showSuggestions(suggestions) {
    suggestionsBox.innerHTML = '';
    suggestionIndex = -1;
    if (suggestions.length === 0) { hideSuggestions(); return; }
    
    suggestions.forEach((s, i) => {
        const el = document.createElement('div');
        el.className = 'px-4 py-2 hover:bg-[var(--accent)] cursor-pointer text-xs font-bold transition-all suggestion-item';
        el.innerText = s;
        el.setAttribute('data-url', s);
        el.onclick = () => { navigate(s); hideSuggestions(); };
        suggestionsBox.appendChild(el);
    });
    
    suggestionsBox.classList.remove('hidden');
}

function navigateSuggestions(delta) {
    const items = suggestionsBox.querySelectorAll('.suggestion-item');
    if (items.length === 0) return;
    
    suggestionIndex += delta;
    if (suggestionIndex < 0) suggestionIndex = items.length - 1;
    if (suggestionIndex >= items.length) suggestionIndex = 0;
    
    items.forEach((item, i) => {
        if (i === suggestionIndex) {
            item.classList.add('suggestion-selected', 'bg-[var(--accent)]');
            addressBar.value = item.getAttribute('data-url');
        } else {
            item.classList.remove('suggestion-selected', 'bg-[var(--accent)]');
        }
    });
}

function hideSuggestions() {
    suggestionsBox.classList.add('hidden');
    suggestionIndex = -1;
}

function cycleWallpaper() {
    currentWallpaperIdx = (currentWallpaperIdx + 1) % pixelWallpapers.length;
    getEl('newtab-page').style.backgroundImage = `url(${pixelWallpapers[currentWallpaperIdx]})`;
}



function renderSettingsSection(category) {
    const content = getEl('internal-page-content');
    content.innerHTML = '';
    content.classList.remove('internal-page-transition');
    void content.offsetWidth; // Force reflow
    content.classList.add('internal-page-transition');

    // 🧱 UI Helper: Generates Edge-style setting rows
    const createSettingRow = (title, desc, controlHTML) => `
        <div class="setting-row flex items-center justify-between p-4 chunky-border-b border-[var(--border)] bg-[var(--bg-window)] hover:bg-[var(--bg-main)] transition-colors" data-title="${(title||'').toLowerCase()}" data-desc="${(desc||'').toLowerCase()}">
            <div class="flex flex-col pr-8 max-w-xl">
                <span class="text-sm font-bold text-[var(--text-main)] setting-title">${title}</span>
                ${desc ? `<span class="text-xs font-bold opacity-60 mt-1 text-[var(--text-main)] setting-desc">${desc}</span>` : ''}
            </div>
            <div class="shrink-0 flex items-center gap-4">${controlHTML}</div>
        </div>
    `;

    // 🧱 UI Helper: Generates Edge-style section blocks
    const createSection = (title, rowsHTML) => `
        <div class="mb-8 chunky-border rounded-xl overflow-hidden shadow-sm max-w-4xl">
            <div class="bg-[var(--bg-header)] px-5 py-3 border-b-[3px] border-[var(--border)] font-black text-lg text-[var(--text-on-header)] tracking-tight">${title}</div>
            <div class="flex flex-col">${rowsHTML}</div>
        </div>
    `;

    // ---------------------------------------------------------
    // 👤 CATEGORY 1: PROFILES
    // ---------------------------------------------------------
    if (category === 'Profiles') {
        const profObj = profiles.find(p => p.id === currentProfile);
    content.innerHTML = createSection(`${profObj.name} Profile`, `
            <div class="flex items-center justify-between p-6 chunky-border-b border-[var(--border)] bg-[var(--bg-window)]">
                <div class="flex items-center gap-6 w-full">
                    <div class="h-16 w-16 rounded-full chunky-border bg-[var(--accent)] flex items-center justify-center text-3xl shrink-0">
                        <i class="ph-bold ph-user text-[var(--text-on-accent)]"></i>
                    </div>
                    <div class="flex flex-col w-full">
                        <div class="flex items-center gap-2 mb-1 w-full max-w-sm">
                            <input type="text" id="profile-name-input" value="${settings.profileName || 'User 1'}" class="font-bold text-xl bg-transparent border-b-2 border-transparent hover:border-[var(--border)] focus:border-[var(--border)] outline-none w-full px-1">
                            <button onclick="saveProfileName()" class="chunky-btn px-3 py-1 text-[10px]">SAVE</button>
                        </div>
                        <p class="text-xs font-bold opacity-60 px-1">Not syncing • Local partition only</p>
                    </div>
                </div>
                <button class="chunky-btn px-6 py-2 text-xs">SIGN IN TO SYNC</button>
            </div>
            ${createSettingRow('Passwords', 'Manage saved passwords and autofill settings', '<button onclick="showPasswords()" class="chunky-btn px-4 py-1 text-xs">MANAGE</button>')}
            ${createSettingRow('Payment info', 'Save and fill payment methods', '<button onclick="showPayments()" class="chunky-btn px-4 py-1 text-xs">MANAGE</button>')}
        `) + createSection('More profiles', `
            ${createSettingRow('Add profile', 'Create a new isolated browsing profile', '<button onclick="addProfile()" class="chunky-btn px-4 py-1 text-xs">ADD</button>')}
            ${createSettingRow('Browse as guest', 'Open a temporary window without saving history', '<button onclick="createGuestWindow()" class="chunky-btn px-4 py-1 text-xs">OPEN GUEST</button>')}
        `);
        normalizeInlineHandlers(content);
    } 
    // ---------------------------------------------------------
    // 🛡️ CATEGORY 2: PRIVACY & SECURITY
    // ---------------------------------------------------------
    else if (category === 'Privacy, search, and services') {
        content.innerHTML = createSection('Tracking prevention', `
            ${createSettingRow('Ad blocking', 'Enable or disable ad blocking across all profiles and windows', `<button onclick="toggleSetting('adBlockEnabled')" class="chunky-btn px-4 py-1.5 text-xs w-28">${settings.adBlockEnabled ? 'TURN OFF' : 'TURN ON'}</button>`) }
            ${createSettingRow('Block ads', 'Block typical advertising resources', `<input type="checkbox" ${settings.adBlockBlockAds ? 'checked' : ''} onchange="updateSetting('adBlockBlockAds', this.checked)" class="w-5 h-5 accent-[var(--primary)] cursor-pointer">`)}
            ${createSettingRow('Block trackers', 'Block common tracking networks', `<input type="checkbox" ${settings.adBlockBlockTrackers ? 'checked' : ''} onchange="updateSetting('adBlockBlockTrackers', this.checked)" class="w-5 h-5 accent-[var(--primary)] cursor-pointer">`)}
            ${createSettingRow('Block resource abuse', 'Block heavy/resource abusive domains (may break sites)', `<input type="checkbox" ${settings.adBlockBlockResources ? 'checked' : ''} onchange="updateSetting('adBlockBlockResources', this.checked)" class="w-5 h-5 accent-[var(--primary)] cursor-pointer">`)}
            <div class="p-5 bg-[var(--bg-window)] chunky-border-b border-[var(--border)]">
                <p class="text-xs font-bold opacity-80 mb-5">Websites use trackers to collect info about your browsing. Tracking prevention blocks many of these trackers natively.</p>
                <div class="flex gap-4">
                    <div class="flex-1 chunky-border p-4 rounded-lg bg-[var(--bg-main)] opacity-50 cursor-not-allowed">
                        <i class="ph-bold ph-shield text-3xl mb-2"></i>
                        <h4 class="font-bold text-sm">Basic</h4>
                        <p class="text-[10px] mt-2 font-bold">Allows most trackers across sites. Content and ads will likely be personalized.</p>
                    </div>
                    <div onclick="updateSetting('adBlockLevel', 'balanced')" 
                         class="flex-1 chunky-border p-4 rounded-lg cursor-pointer transition-all ${settings.adBlockLevel === 'balanced' ? 'bg-[var(--accent)] border-[3px]' : 'bg-[var(--bg-main)] hover:bg-[var(--btn-hover)]'}">
                        <i class="ph-bold ph-shield-check text-3xl mb-2 ${settings.adBlockLevel === 'balanced' ? 'text-[var(--text-on-accent)]' : ''}"></i>
                        <h4 class="font-bold text-sm ${settings.adBlockLevel === 'balanced' ? 'text-[var(--text-on-accent)]' : ''}">Balanced</h4>
                        <p class="text-[10px] mt-2 font-bold ${settings.adBlockLevel === 'balanced' ? 'text-[var(--text-on-accent)]' : ''}">Blocks trackers from sites you haven't visited. Content and ads will likely be less personalized.</p>
                        ${settings.adBlockLevel === 'balanced' ? '<div class="mt-4 text-[10px] font-black text-[var(--text-on-accent)] flex items-center gap-1"><i class="ph-bold ph-check-circle text-sm"></i> Active</div>' : ''}
                    </div>
                    <div onclick="updateSetting('adBlockLevel', 'strict')" 
                         class="flex-1 chunky-border p-4 rounded-lg cursor-pointer transition-all ${settings.adBlockLevel === 'strict' ? 'bg-[var(--accent)] border-[3px]' : 'bg-[var(--bg-main)] hover:bg-[var(--btn-hover)]'}">
                        <i class="ph-bold ph-shield-warning text-3xl mb-2 ${settings.adBlockLevel === 'strict' ? 'text-[var(--text-on-accent)]' : ''}"></i>
                        <h4 class="font-bold text-sm ${settings.adBlockLevel === 'strict' ? 'text-[var(--text-on-accent)]' : ''}">Strict</h4>
                        <p class="text-[10px] mt-2 font-bold ${settings.adBlockLevel === 'strict' ? 'text-[var(--text-on-accent)]' : ''}">Blocks a majority of trackers from all sites. Parts of sites might not work.</p>
                        ${settings.adBlockLevel === 'strict' ? '<div class="mt-4 text-[10px] font-black text-[var(--text-on-accent)] flex items-center gap-1"><i class="ph-bold ph-check-circle text-sm"></i> Active</div>' : ''}
                    </div>
                </div>
            </div>
            ${createSettingRow('Always use "Strict" tracking prevention when browsing InPrivate', '', `<input type="checkbox" ${settings.strictInPrivate ? 'checked' : ''} onchange="updateSetting('strictInPrivate', this.checked)" class="w-5 h-5 accent-[var(--primary)] cursor-pointer">`)}
        `) + createSection('Search Engine', `
            ${createSettingRow('Default search engine', 'Select which search engine to use for address bar searches', `
                <select onchange="updateSetting('searchEngine', this.value)" class="chunky-border px-3 py-1.5 bg-[var(--bg-window)] font-bold text-xs outline-none cursor-pointer">
                    <option value="https://www.google.com/search?q=" ${settings.searchEngine === 'https://www.google.com/search?q=' ? 'selected' : ''}>Google</option>
                    <option value="https://duckduckgo.com/?q=" ${settings.searchEngine === 'https://duckduckgo.com/?q=' ? 'selected' : ''}>DuckDuckGo</option>
                    <option value="https://www.bing.com/search?q=" ${settings.searchEngine === 'https://www.bing.com/search?q=' ? 'selected' : ''}>Bing</option>
                </select>`) }
        `) + createSection('Clear browsing data', 
            createSettingRow('Clear browsing data now', 'Choose what to clear every time you close the browser', '<button onclick="clearBrowsingDataNow()" class="chunky-btn px-4 py-1 text-xs">CLEAR NOW</button>')
        ) + createSection('Security', 
            createSettingRow('DOM Interceptions', 'Manage custom CSS rules to hide specific UI elements (like chats)', '<button onclick="renderInterceptionsUI()" class="chunky-btn px-4 py-1 text-xs">MANAGE RULES</button>')
        );
        normalizeInlineHandlers(content);
    }
    // ---------------------------------------------------------
    // 🎨 CATEGORY 3: APPEARANCE
    // ---------------------------------------------------------
    else if (category === 'Appearance') {
        // Replace simple select with a dedicated Themes manager page
        content.innerHTML = createSection('Customize browser', 
            createSettingRow('Overall appearance', 'Choose the primary theme for Shampan', `
                <button class="chunky-btn px-4 py-1.5 text-xs" onclick="renderThemesPage()">MANAGE THEMES</button>`) +
            createSettingRow('Show bookmarks bar', 'Choose whether to display your bookmarks under the address bar', `
                <button onclick="updateSetting('showBookmarksBar', !${settings.showBookmarksBar})" 
                        class="chunky-btn px-4 py-1.5 text-xs w-28">${settings.showBookmarksBar ? 'TURN OFF' : 'TURN ON'}</button>`) +
            createSettingRow('Use vertical tabs', 'Move tabs to the left side of the screen', `
                <button onclick="toggleLayout()" 
                        class="chunky-btn px-4 py-1.5 text-xs w-28">${settings.verticalTabs ? 'TURN OFF' : 'TURN ON'}</button>`) 
        ) + createSection('Zoom', 
            createSettingRow('Page zoom', 'Set the default zoom level for all websites', `
                <select onchange="updateSetting('defaultZoom', parseFloat(this.value)); const wv = getEl('wv-' + activeTabId); if (wv) wv.setZoomFactor(parseFloat(this.value));" 
                        class="chunky-border px-3 py-1.5 bg-[var(--bg-window)] font-bold text-xs outline-none cursor-pointer">
                    <option value="0.75" ${settings.defaultZoom === 0.75 ? 'selected' : ''}>75%</option>
                    <option value="1.0" ${!settings.defaultZoom || settings.defaultZoom === 1.0 ? 'selected' : ''}>100%</option>
                    <option value="1.25" ${settings.defaultZoom === 1.25 ? 'selected' : ''}>125%</option>
                    <option value="1.5" ${settings.defaultZoom === 1.5 ? 'selected' : ''}>150%</option>
                </select>`)
        );
        normalizeInlineHandlers(content);
    }
    // ---------------------------------------------------------
    // 🏠 CATEGORY 4: START, HOME, AND NEW TABS
    // ---------------------------------------------------------
    else if (category === 'Start, home, and new tabs') {
        content.innerHTML = createSection('When Shampan starts', `
            <div class="p-5 bg-[var(--bg-window)] flex flex-col gap-4">
                <label class="flex items-center gap-3 cursor-pointer font-bold text-sm">
                    <input type="radio" name="startup" ${settings.startupBehavior === 'newtab' ? 'checked' : ''} onchange="updateSetting('startupBehavior', 'newtab')" class="w-4 h-4 accent-[var(--primary)]"> Open the new tab page
                </label>
                <label class="flex items-center gap-3 cursor-pointer font-bold text-sm">
                    <input type="radio" name="startup" ${settings.startupBehavior === 'restore' ? 'checked' : ''} onchange="updateSetting('startupBehavior', 'restore')" class="w-4 h-4 accent-[var(--primary)]"> Open tabs from the previous session
                </label>
                <label class="flex items-center gap-3 cursor-pointer font-bold text-sm opacity-50">
                    <input type="radio" name="startup" disabled class="w-4 h-4 accent(--primary)"> Open a specific page or pages
                </label>
                <div class="mt-2 flex flex-col gap-2">
                    <label class="flex items-center gap-3 cursor-pointer font-bold text-sm">
                        <input type="radio" name="startup" ${settings.startupBehavior === 'specific' ? 'checked' : ''} onchange="updateSetting('startupBehavior', 'specific')" class="w-4 h-4 accent-[var(--primary)]"> Open a specific page
                    </label>
                    <div class="ml-7 flex gap-2">
                        <input type="text" id="startup-url-input" value="${settings.startupURL || ''}" class="chunky-border px-3 py-1.5 bg-[var(--bg-window)] text-xs font-bold flex-1" placeholder="https://example.com">
                        <button onclick="updateSetting('startupURL', document.getElementById('startup-url-input').value)" class="chunky-btn px-4 py-1.5 text-xs">SAVE</button>
                    </div>
                </div>
            </div>`
        ) + createSection('Home button', 
            createSettingRow('Show home button on the toolbar', '', `<button onclick="updateSetting('showHomeButton', !${settings.showHomeButton})" class="chunky-btn px-4 py-1.5 text-xs w-28">${settings.showHomeButton ? 'TURN OFF' : 'TURN ON'}</button>`)
        );
        normalizeInlineHandlers(content);
    }
    // ---------------------------------------------------------
    // 📥 CATEGORY 5: DOWNLOADS
    // ---------------------------------------------------------
    else if (category === 'Downloads') {
        content.innerHTML = createSection('Downloads', 
            createSettingRow('Location', settings.downloadLocation || 'Default OS Downloads', `<button onclick="changeDownloadLocation()" class="chunky-btn px-4 py-1.5 text-xs">CHANGE</button>`) +
            createSettingRow('Ask where to save each file before downloading', '', `<button onclick="updateSetting('askDownloadLocation', !${settings.askDownloadLocation})" class="chunky-btn px-4 py-1.5 text-xs w-28">${settings.askDownloadLocation ? 'TURN OFF' : 'TURN ON'}</button>`) +
            createSettingRow('Show downloads menu when a download starts', '', `<button onclick="updateSetting('showDownloadsMenu', !${settings.showDownloadsMenu})" class="chunky-btn px-4 py-1.5 text-xs w-28">${settings.showDownloadsMenu ? 'TURN OFF' : 'TURN ON'}</button>`)
        );
        normalizeInlineHandlers(content);
    }
    // ---------------------------------------------------------
    // ⚡ CATEGORY 6: SYSTEM AND PERFORMANCE
    // ---------------------------------------------------------
    else if (category === 'System and performance') {
        content.innerHTML = createSection('System', 
            createSettingRow('Startup boost', 'Keep the browser running in the background to open faster', `<button onclick="updateSetting('startupBoost', !${settings.startupBoost})" class="chunky-btn px-4 py-1.5 text-xs w-28">${settings.startupBoost ? 'TURN OFF' : 'TURN ON'}</button>`) +
            createSettingRow('Use hardware acceleration when available', '', `<button onclick="updateSetting('hardwareAccel', !${settings.hardwareAccel})" class="chunky-btn px-4 py-1.5 text-xs w-28">${settings.hardwareAccel ? 'TURN OFF' : 'TURN ON'}</button>`) +
            createSettingRow('Set as Default Browser', 'Make Shampan your primary browser on this device', `<button onclick="window.browserAPI.setDefaultBrowser().then(res => showDownloadToast(res.success ? 'Success!' : 'Failed: ' + res.error))" class="chunky-btn px-4 py-1.5 text-xs">SET AS DEFAULT</button>`)
        ) + createSection('Optimize Performance', 
            createSettingRow('Save resources with sleeping tabs', 'Put inactive tabs to sleep after a specified amount of time to save memory and CPU', `<button onclick="updateSetting('sleepingTabs', !${settings.sleepingTabs})" class="chunky-btn px-4 py-1.5 text-xs w-28">${settings.sleepingTabs ? 'TURN OFF' : 'TURN ON'}</button>`) +
            createSettingRow('Put inactive tabs to sleep after the specified amount of time', '', `
                <select onchange="updateSetting('sleepTimeout', parseInt(this.value))" class="chunky-border px-3 py-1.5 bg-[var(--bg-window)] font-bold text-xs outline-none cursor-pointer">
                    <option value="5" ${settings.sleepTimeout === 5 ? 'selected' : ''}>5 minutes</option>
                    <option value="10" ${settings.sleepTimeout === 10 ? 'selected' : ''}>10 minutes</option>
                    <option value="30" ${settings.sleepTimeout === 30 ? 'selected' : ''}>30 minutes</option>
                    <option value="60" ${settings.sleepTimeout === 60 ? 'selected' : ''}>1 hour</option>
                </select>`)
        );
    }
    // ---------------------------------------------------------
    // 🤖 CATEGORY 7: NOBOT
    // ---------------------------------------------------------
    else if (category === 'Nobot') {
        const fb = settings.fbBotHiding || { enabled: false, targetHashes: [], sensitivity: 5 };
        
        let hashesHTML = fb.targetHashes.length === 0 
            ? '<div class="p-6 text-center opacity-30 font-bold">NO BLOCKED FINGERPRINTS</div>'
            : '';
            
        fb.targetHashes.forEach((hash, idx) => {
            hashesHTML += `
                <div class="setting-row flex items-center justify-between p-4 chunky-border-b border-[var(--border)] bg-[var(--bg-window)]">
                    <div class="flex flex-col">
                        <span class="text-xs font-mono font-bold text-[var(--accent)]">${hash}</span>
                    </div>
                    <button onclick="removeFBHash(${idx})" class="chunky-btn h-8 w-8 text-red-500"><i class="ph-bold ph-trash"></i></button>
                </div>
            `;
        });

        content.innerHTML = createSection('Nobot Fingerprinting', `
            ${createSettingRow('Enable Nobot', 'Automatically hide content from accounts with blocked profile pictures', `<button onclick="toggleFBSetting('enabled')" class="chunky-btn px-4 py-1.5 text-xs w-28">${fb.enabled ? 'TURN OFF' : 'TURN ON'}</button>`) }
            ${createSettingRow('Match Sensitivity', 'Lower values are more strict (less difference allowed)', `
                <select onchange="updateFBSetting('sensitivity', parseInt(this.value))" class="chunky-border px-3 py-1.5 bg-[var(--bg-window)] font-bold text-xs outline-none cursor-pointer">
                    <option value="0" ${fb.sensitivity === 0 ? 'selected' : ''}>Exact Match (0)</option>
                    <option value="5" ${fb.sensitivity === 5 ? 'selected' : ''}>Balanced (5)</option>
                    <option value="10" ${fb.sensitivity === 10 ? 'selected' : ''}>Relaxed (10)</option>
                    <option value="16" ${fb.sensitivity === 16 ? 'selected' : ''}>Shithil / 75% Match (16)</option>
                    <option value="24" ${fb.sensitivity === 24 ? 'selected' : ''}>Very Loose (24)</option>
                    <option value="32" ${fb.sensitivity === 32 ? 'selected' : ''}>Maximum / 50% Match (32)</option>
                </select>`) }
        `) + createSection('Blocked Fingerprints', `
            <div class="p-5 bg-[var(--bg-window)] chunky-border-b border-[var(--border)] flex gap-2">
                <input type="text" id="new-fb-hash" class="chunky-border px-4 py-2 bg-[var(--bg-main)] text-xs font-bold flex-1" placeholder="Enter pHash fingerprint...">
                <button onclick="addFBHash()" class="chunky-btn px-4 py-2 text-xs">ADD HASH</button>
            </div>
            <div id="fb-hashes-list">${hashesHTML}</div>
        `);
        
        normalizeInlineHandlers(content);
    }
}

function applyTheme(themeId) {
    document.body.setAttribute('data-theme', themeId);
    safeSaveSetting('theme', themeId);
}

// 1. Generic toggle helper for boolean settings (Bookmarks bar, etc)
function toggleSetting(key) {
    settings[key] = !settings[key];
    safeSaveSetting(key, settings[key]);
    
    // Re-render UI immediately
    if (key === 'showBookmarksBar') {
        getEl('bookmarks-bar').classList.toggle('hidden', !settings[key]);
    }
    
    // If we are currently looking at the settings page, refresh the active tab to update the buttons
    const internalTitle = getEl('internal-page-title');
    if (internalTitle && internalTitle.innerText === 'SETTINGS') {
        const activeItem = document.querySelector('.sidebar-item.active');
        if (activeItem) renderSettingsSection(activeItem.innerText);
    }
}

function updateSetting(key, value) {
    settings[key] = value;
    safeSaveSetting(key, value);
    
    // LIVE APPLY THE CHANGES TO THE UI
    switch (key) {
        case 'theme':
            document.body.setAttribute('data-theme', value);
            break;
        case 'showBookmarksBar':
            const bar = getEl('bookmarks-bar');
            if (bar) bar.classList.toggle('hidden', !value);
            break;
        case 'verticalTabs':
            renderTabs(); // Redraws the tabs in the correct layout
            break;
        case 'adBlockLevel':
            showDownloadToast(`Tracking prevention set to ${value.toUpperCase()}`);
            break;
        case 'adBlockEnabled':
            showDownloadToast(value ? 'Ad blocking enabled' : 'Ad blocking disabled');
            try {
                const adBtn = getEl('btn-adblock');
                if (adBtn) {
                    const icon = adBtn.querySelector('i');
                    if (icon) icon.className = value ? 'ph-bold ph-shield-check' : 'ph-bold ph-shield-slash opacity-50';
                }
            } catch (e) {}
            break;
        case 'fbBotHiding':
            try {
                const nbBtn = getEl('btn-nobot');
                if (nbBtn) {
                    const icon = nbBtn.querySelector('i');
                    if (icon) icon.className = value.enabled ? 'ph-bold ph-robot' : 'ph-bold ph-robot opacity-30';
                }
            } catch (e) {}
            break;
        case 'sleepTimeout':
            showDownloadToast(`Tabs will sleep after ${value} minutes`);
            break;
        case 'defaultZoom':
            showDownloadToast(`Default zoom set to ${Math.round(value * 100)}%`);
            break;
        case 'profileName':
            const defaultProf = profiles.find(p => p.id === 'default');
            if (defaultProf) defaultProf.name = value;
            renderProfiles(); // Instantly update the dropdown UI
            break;
        case 'showHomeButton':
            const homeBtn = getEl('btn-home');
            if (homeBtn) {
                if (value === false) homeBtn.classList.add('hidden');
                else homeBtn.classList.remove('hidden');
            }
            break;
    }

    // Refresh settings UI if open
    const internalTitle = getEl('internal-page-title');
    if (internalTitle && internalTitle.innerText === 'SETTINGS') {
        const activeItem = document.querySelector('.sidebar-item.active');
        if (activeItem) renderSettingsSection(activeItem.innerText);
    }
}

// 2. Update toggleLayout to actually save the vertical tabs preference
function toggleLayout() {
    settings.verticalTabs = !settings.verticalTabs;
    updateSetting('verticalTabs', settings.verticalTabs);
    renderTabs();
    applySettings();
}

// 3. Logic to change the download folder
async function changeDownloadLocation() {
    const newPath = await window.browserAPI.selectDownloadFolder();
    if (newPath) {
        settings.downloadLocation = newPath;
        renderSettingsSection('Downloads'); // Refresh UI to show new path
        showDownloadToast('Download location updated!');
    }
}

document.addEventListener('DOMContentLoaded', async () => {
    // Initialize UI after DOM is ready so element lookups succeed
    try { await init(); } catch (e) { console.error('init failed after DOMContentLoaded', e); }

    // Safety check: if after 1 second of initialization we still have no tabs, force one.
    setTimeout(() => {
        if (tabs.length === 0) {
            createTab('shampan://newtab');
        }
    }, 1000);
});



function injectWebview(tab, url) {
    const wv = document.createElement('webview');
    wv.id = `wv-${tab.id}`;
    // USE ABSOLUTE INSET TO PREVENT RESIZE TEARING
    wv.className = 'absolute inset-0 w-full h-full bg-[var(--bg-window)]';
    wv.style.display = 'none';
    
    // Sandboxed Partition logic
    const partition = window.isIncognitoWindow ? window.incognitoSessionId : (currentProfile === 'guest' ? 'guest' : `persist:${currentProfile}`);
    wv.setAttribute('partition', partition);
    wv.setAttribute('webpreferences', 'contextIsolation=true, nodeIntegration=false, sandbox=true, spellcheck=true');
    wv.style.width = '100%';
    wv.style.height = '100%';
    wv.style.display = (tab.id === activeTabId) ? 'flex' : 'none';
    wv.style.visibility = (tab.id === activeTabId) ? 'visible' : 'hidden';
    
    // Append to the relative root
    getEl('wv-root').appendChild(wv);
    const desktopUA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.6367.61 Safari/537.36";
    wv.setAttribute('useragent', desktopUA);
    
    // 🛡️ ATTACH THE SCANNER (PHASE 4)
    if (window.browserAPI && window.browserAPI.getPreloadPath) {
        let pPath = window.browserAPI.getPreloadPath('webview-preload.js');
        // Ensure valid file:// protocol for webview attribute
        if (pPath && !pPath.startsWith('file://')) {
            pPath = 'file:///' + pPath.replace(/\\/g, '/');
        }
        wv.setAttribute('preload', pPath);
    }
    
    wv.setAttribute('allowpopups', 'true');
    wv.src = url;
    
    wv.addEventListener('ipc-message', (e) => {
        const levelMap = { 0: 'info', 1: 'warn', 2: 'error' };
        if (e.channel === 'renderer-log') {
            console.log(`[WV-TAB-${tab.id}][${levelMap[e.level] || 'info'}] ${e.args[0].content}`);
        }

        if (e.channel === 'reader-mode-result') {
            const data = e.args[0];
            if (data && data.success && data.article) {
                const article = data.article;
                getEl('reader-title').innerText = article.title;
                getEl('reader-meta').innerText = `${article.byline || 'Unknown Author'} • ${Math.round(article.length / 1500)} MIN READ`;
                getEl('reader-content').innerHTML = article.content;
                getEl('reader-overlay').classList.remove('hidden');
            } else {
                showDownloadToast('Reader Mode: ' + (data.error || 'Failed to parse article.'));
            }
        }

        if (e.channel === 'tab-state-captured') {
            tab.savedState = e.args[0];
        }
    });

    wv.addEventListener('render-process-gone', (e) => {
        console.error(`[CRASH] Tab ${tab.id} process gone: ${e.reason}`);
        if (tab.id === activeTabId) {
            showDownloadToast(`Tab crashed: ${e.reason}. Reloading...`);
            setTimeout(() => wv.reload(), 1000);
        }
    });

    wv.addEventListener('did-fail-load', (e) => {
        console.error(`[LOAD ERROR] ${e.validatedURL}: ${e.errorDescription} (${e.errorCode})`);
        if (tab.id === activeTabId && e.errorCode !== -3) { // Ignore -3 (ABORTED)
            showDownloadToast(`Load Failed: ${e.errorDescription}`);
        }
    });
    
    wv.addEventListener('dom-ready', () => {
        // mark element as dom-ready so other code can safely call webview methods
        try { wv.__domReady = true; wv.setAttribute && wv.setAttribute('data-dom-ready', '1'); } catch(e){}
        wv.setZoomFactor(settings.defaultZoom || 1.0);
        
        // Register WC ID for robust IPC-based executeScript
        // We use a polling mechanism because dom-ready can sometimes fire 
        // while the internal native guestView is still in an 'attaching' state.
        const pollForWcId = (attempt = 0) => {
            try {
                if (!wv || !wv.parentElement) return; // Tab closed or detached
                
                // Only proceed if the method exists on the element
                if (typeof wv.getWebContentsId === 'function') {
                    const wcId = wv.getWebContentsId();
                    if (wcId) {
                        if (window.browserAPI.registerTabWebContents) {
                            window.browserAPI.registerTabWebContents(tab.id, wcId);
                        }
                        return; // Success!
                    }
                }
            } catch (e) {
                // If it's the "not attached" error, we just wait and retry.
                if (attempt < 30) {
                    setTimeout(() => pollForWcId(attempt + 1), 100);
                    return;
                }
                console.warn('Final WC ID registration failure:', e.message);
            }
            
            // If we didn't return early, retry if we haven't exhausted attempts
            if (attempt < 30) {
                setTimeout(() => pollForWcId(attempt + 1), 100);
            }
        };
        pollForWcId();

        if (typeof injectAutofill === 'function') injectAutofill(tab.id, url);
        if (typeof setupPasswordCapture === 'function') setupPasswordCapture(tab.id);
        if (typeof injectUserScripts === 'function') injectUserScripts(wv);
        if (typeof injectInterceptions === 'function') injectInterceptions(wv);

        // 🛡️ RESTORE STATE (PHASE 2)
        if (tab.savedState) {
            console.log(`[PHASE 2] Restoring state for tab ${tab.id}`);
            wv.send('shampan-feature-command', 'restore-tab-state', tab.savedState);
            // We keep the state until the next sleep cycle to handle reloads/crashes
        }
    });

    // Handle OAuth Popups (PHASE 3)
    wv.addEventListener('new-window', (e) => {
        const url = e.url;
        // Check if it's likely an OAuth or auth-related popup
        // Or just handle all window.open requests as native popups
        e.preventDefault();
        const partition = wv.getAttribute('partition');
        if (window.browserAPI.createPopupWindow) {
            window.browserAPI.createPopupWindow(url, partition);
        }
    });
    
    // Navigation & UI updates
    wv.addEventListener('did-start-loading', () => { 
        if (loadingIntervals[tab.id]) clearInterval(loadingIntervals[tab.id]);
        
        let progress = 15;
        const tabLoading = getEl(`loading-${tab.id}`);
        const globalBar = getEl('loading-bar');

        const updateProgress = (p) => {
            if (tabLoading) {
                tabLoading.classList.add('loading');
                tabLoading.style.width = p + '%';
            }
            if (tab.id === activeTabId && globalBar) {
                globalBar.classList.add('loading');
                globalBar.style.opacity = '1';
                globalBar.style.width = p + '%';
            }
        };

        updateProgress(progress);

        loadingIntervals[tab.id] = setInterval(() => {
            if (progress < 90) {
                // Realistic progress creep
                const inc = Math.random() * (progress < 50 ? 2 : 0.5);
                progress += inc;
                updateProgress(progress);
            }
        }, 400);

        if(tab.id === activeTabId) {
            const icon = getEl('reload-icon');
            if (icon) icon.classList.add('animate-spin');
        }
    });
    wv.addEventListener('load-commit', () => {
        // Boost progress on commit
        // We don't clear the interval here, just jump the progress
    });
    wv.addEventListener('did-stop-loading', () => { 
        if (loadingIntervals[tab.id]) {
            clearInterval(loadingIntervals[tab.id]);
            delete loadingIntervals[tab.id];
        }

        const tabLoading = getEl(`loading-${tab.id}`);
        if (tabLoading) {
            tabLoading.style.width = '100%';
            setTimeout(() => { 
                tabLoading.classList.remove('loading');
                tabLoading.style.opacity = '0'; 
                setTimeout(() => tabLoading.style.width = '0', 300); 
            }, 400);
        }

        if(tab.id === activeTabId) {
            const icon = getEl('reload-icon');
            if (icon) icon.classList.remove('animate-spin');
            const bar = getEl('loading-bar');
            if (bar) {
                bar.style.width = '100%';
                setTimeout(() => { 
                    bar.classList.remove('loading');
                    bar.style.opacity = '0'; 
                    setTimeout(() => bar.style.width = '0', 300); 
                }, 400);
            }
        }
    });
    
    wv.addEventListener('did-navigate', (e) => {
        tab.url = e.url; 
        tab.favicon = null; 
        if(tab.id === activeTabId) { updateUrlBar(e.url); checkExtensionPage(e.url); checkBookmarkStatus(e.url); }
        if (!window.isIncognitoWindow) {
            try { window.browserAPI.addHistory({ url: e.url, title: tab.title }); } catch(err){}
        }
        renderTabs();
        persistState();
    });
    // Single-page app navigation (pushState / hash changes)
    wv.addEventListener('did-navigate-in-page', (e) => {
        if (e && e.url) {
            tab.url = e.url;
            if (tab.id === activeTabId) updateUrlBar(e.url);
            renderTabs();
            persistState();
        }
    });
    // Track media playback on the webview so tabs can show audio indicators
    wv.addEventListener('media-started-playing', () => {
        tab.isAudioPlaying = true;
        const w = getEl(`wv-${tab.id}`);
        try { tab.muted = !!(w && w.isAudioMuted && w.isAudioMuted()); } catch (e) { /* ignore */ }
        renderTabs();
    });
    wv.addEventListener('media-paused', () => {
        tab.isAudioPlaying = false;
        renderTabs();
    });
    
    wv.addEventListener('page-title-updated', (e) => { tab.title = e.title; renderTabs(); });
    wv.addEventListener('page-favicon-updated', (e) => { 
        if (e.favicons && e.favicons.length > 0) { tab.favicon = e.favicons[0]; renderTabs(); }
    });
    
    wv.addEventListener('ipc-message', (e) => {

        if (e.channel === 'capture-credential') {
            try {
                const data = e.args && e.args[0] ? e.args[0] : {};
                const username = data.username || data.user || '';
                const password = data.password || data.pass || '';
                const domain = (new URL(wv.getURL())).hostname || '';
                if (password) {
                    window.browserAPI.savePassword(domain, username, password).then(() => {
                        showDownloadToast('Password saved to vault');
                    }).catch(err => console.error('Vault save failed', err));
                }
            } catch (err) { console.error('capture-credential handler failed', err); }
        }
    });

}

let newTabClockInterval = null;

async function renderNewTabPage() {
    // Apply background according to settings (cycle or manual index)
    applyNewTabBackground();

    // 1. Setup Clock and Date
    if (newTabClockInterval) clearInterval(newTabClockInterval);
    
    const updateTime = () => {
        const now = new Date();
        getEl('nt-clock').innerText = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        getEl('nt-date').innerText = now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
    };
    updateTime();
    newTabClockInterval = setInterval(updateTime, 10000);

    // 2. Fetch Weather
    try {
        const locRes = await fetch('https://ipapi.co/json/');
        const locData = await locRes.json();
        if (locData.latitude && locData.longitude) {
            const weatherRes = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${locData.latitude}&longitude=${locData.longitude}&current_weather=true`);
            const weatherData = await weatherRes.json();
            if (weatherData.current_weather) {
                const temp = Math.round(weatherData.current_weather.temperature);
                getEl('weather-temp').innerText = `${temp}°C`;
                
                const code = weatherData.current_weather.weathercode;
                let desc = "Clear";
                let icon = "ph-sun";
                if (code > 0 && code <= 3) { desc = "Partly Cloudy"; icon = "ph-cloud-sun"; }
                else if (code > 3 && code <= 49) { desc = "Foggy"; icon = "ph-cloud-fog"; }
                else if (code >= 50 && code <= 69) { desc = "Rain"; icon = "ph-cloud-rain"; }
                else if (code >= 70 && code <= 79) { desc = "Snow"; icon = "ph-snowball"; }
                else if (code >= 80) { desc = "Storm"; icon = "ph-cloud-lightning"; }
                
                getEl('weather-desc').innerText = desc;
                getEl('nt-weather').querySelector('i').className = `ph-bold ${icon}`;
            }
        }
    } catch (e) {
        console.warn("Could not fetch weather data");
    }

    // 3. Search Bar
    const searchInput = getEl('nt-search');
    searchInput.onkeydown = (e) => {
        if (e.key === 'Enter' && searchInput.value.trim()) {
            navigate(searchInput.value);
            searchInput.value = '';
        }
    };

    // 4. Most Visited Sites
    renderMostVisitedSites();
}

async function renderMostVisitedSites() {
    const container = getEl('most-visited');
    container.innerHTML = '';
    try {
        const history = await window.browserAPI.getHistory(500); 
        
        const frequency = {};
        history.forEach(h => {
            try {
                const origin = new URL(h.url).origin;
                if (!origin.startsWith('shampan://')) {
                    frequency[origin] = (frequency[origin] || 0) + 1;
                }
            } catch(e){}
        });

        const removedSites = settings.removedFrequentSites || [];

        const sortedSites = Object.keys(frequency)
            .filter(origin => !removedSites.includes(origin))
            .sort((a, b) => frequency[b] - frequency[a])
            .slice(0, 8);

        if (sortedSites.length === 0) {
            container.innerHTML = '<div class="opacity-50 font-bold text-sm">No frequent sites yet</div>';
            return;
        }

        sortedSites.forEach(origin => {
            const el = document.createElement('div');
            el.className = "mv-item relative flex flex-col items-center gap-1 cursor-pointer p-2 bg-transparent rounded-md";
            const hostname = new URL(origin).hostname.replace('www.', '');

            el.onclick = (e) => {
                if (e.target.classList.contains('mv-remove') || e.target.classList.contains('mv-edit')) return;
                navigate(origin);
            };

            el.innerHTML = `
                <div class="mv-fav w-12 h-12 flex items-center justify-center rounded-md bg-[var(--bg-window)]">
                    <img src="https://www.google.com/s2/favicons?domain=${hostname}&sz=64" class="w-8 h-8 object-contain">
                </div>
                <span class="text-[11px] opacity-80 truncate mt-1 max-w-[80px] text-center">${hostname}</span>
                <div class="mv-controls absolute -top-1 -right-1 hidden">
                    <button class="mv-edit text-xs opacity-60 mr-1">✎</button>
                    <button class="mv-remove text-xs opacity-60">✕</button>
                </div>
            `;

            // Show controls on hover (using JS in case CSS utilities differ)
            el.addEventListener('mouseenter', () => {
                const ctr = el.querySelector('.mv-controls'); if (ctr) ctr.style.display = 'flex';
            });
            el.addEventListener('mouseleave', () => {
                const ctr = el.querySelector('.mv-controls'); if (ctr) ctr.style.display = 'none';
            });

            el.querySelector('.mv-remove').onclick = (e) => {
                e.stopPropagation();
                if (!settings.removedFrequentSites) settings.removedFrequentSites = [];
                settings.removedFrequentSites.push(origin);
                safeSaveSetting('removedFrequentSites', settings.removedFrequentSites);
                renderMostVisitedSites();
            };

            el.querySelector('.mv-edit').onclick = (e) => {
                e.stopPropagation();
                const newUrl = prompt('Edit site URL or title', origin);
                if (newUrl && newUrl.trim()) {
                    // For simplicity, save as a manual bookmark override
                    try { if (window && window.browserAPI && typeof window.browserAPI.toggleBookmark === 'function') window.browserAPI.toggleBookmark({ url: newUrl, title: newUrl }); } catch(e) {}
                    renderMostVisitedSites();
                }
            };

            container.appendChild(el);
        });
    } catch (error) {
        console.error("Failed to load most visited sites", error);
    }
}

// Attach behavior to the settings search box (filters .setting-row elements)
function attachSettingsSearch() {
    try {
        const input = document.getElementById('settings-search');
        if (!input) return;
        input.oninput = () => {
            const q = input.value.trim().toLowerCase();
            const rows = document.querySelectorAll('.setting-row');
            rows.forEach(r => {
                const title = r.getAttribute('data-title') || '';
                const desc = r.getAttribute('data-desc') || '';
                const match = q === '' || title.includes(q) || desc.includes(q);
                r.style.display = match ? '' : 'none';
            });
        };
    } catch (e) { console.error('attachSettingsSearch error', e); }
}

// Render a dedicated themes manager page with miniature previews
function renderThemesPage() {
    const content = getEl('internal-page-content');
    content.innerHTML = '';
    const back = `<div class="p-4"><button onclick="renderSettingsSection('Appearance')" class="chunky-btn px-3 py-1 mb-4">BACK</button><h3 class=\"font-bold text-lg mb-4\">Themes</h3></div>`;
    let grid = '<div class="p-4" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px">';
    themes.forEach(t => {
        const preview = `
            <div class=\"chunky-border rounded-lg p-3 cursor-pointer\" onclick=\"(function(){ document.body.setAttribute('data-theme', '${t.id}'); updateSetting('theme','${t.id}'); showDownloadToast('Theme applied: ${t.name}'); })()\">
                <div class=\"h-20 rounded mb-3\" data-theme-preview=\"${t.id}\" style=\"border-radius:8px; overflow:hidden; display:flex; flex-direction:column; border:1px solid rgba(0,0,0,0.06);\">
                    <div style=\"flex:1;background:var(--bg-header);\"></div>
                    <div style=\"flex:1;background:var(--bg-window);\"></div>
                </div>
                <div class=\"font-bold text-sm\">${t.name}</div>
            </div>`;
        grid += preview;
    });
    grid += '</div>';
    content.innerHTML = back + grid;
    // Apply theme attribute to preview boxes so CSS vars cascade
    document.querySelectorAll('[data-theme-preview]').forEach(el => {
        const id = el.getAttribute('data-theme-preview');
        try { el.setAttribute('data-theme', id); } catch (e) {}
        try {
            const wrapper = el.closest('.chunky-border');
            if (wrapper) {
                wrapper.addEventListener('click', () => {
                    const themeObj = (themes || []).find(t => t.id === id);
                    applyThemeById(id, themeObj && themeObj.name);
                });
            }
        } catch (e) {}
    });
    normalizeInlineHandlers(content);
}

// Move inline onclick attributes into data-action-js and remove them (helps when inline handlers are blocked)
function normalizeInlineHandlers(rootEl) {
    try {
        const container = rootEl || document;
        const attrNames = ['onclick', 'onchange'];
        attrNames.forEach(attrName => {
            const nodes = container.querySelectorAll('[' + attrName + ']');
            nodes.forEach(n => {
                try {
                    const js = n.getAttribute(attrName) || '';
                    if (!js) return;

                    // Detect simple function call patterns like: fnName('a', true) or fnName(this.checked)
                    const m = js.trim().match(/^\s*([A-Za-z_$][\w$]*)\s*\(([\s\S]*)\)\s*;?\s*$/);
                    if (m) {
                        const fnName = m[1];
                        const rawArgs = m[2].trim();

                        // Handle no-arg function calls
                        if (rawArgs === '') {
                            n.addEventListener(attrName === 'onclick' ? 'click' : 'change', (ev) => {
                                try { if (typeof window[fnName] === 'function') window[fnName].call(window, ev); } catch (e) { console.error('handler call failed', e); }
                            });
                            n.removeAttribute(attrName);
                            return;
                        }

                        // Handle this.checked or this.value patterns
                        if (/this\.(checked|value)/.test(rawArgs)) {
                            const prop = rawArgs.includes('this.checked') ? 'checked' : 'value';
                            n.addEventListener(attrName === 'onclick' ? 'click' : 'change', (ev) => {
                                try {
                                    const val = n[prop];
                                    if (typeof window[fnName] === 'function') window[fnName].call(window, val, ev);
                                } catch (e) { console.error('handler call failed', e); }
                            });
                            n.removeAttribute(attrName);
                            return;
                        }

                        // Attempt to transform simple literal args into JSON (handles quoted strings, numbers, booleans)
                        try {
                            const argJson = '[' + rawArgs.replace(/'([^']*)'/g, '"$1"') + ']';
                            const args = JSON.parse(argJson);
                            n.addEventListener(attrName === 'onclick' ? 'click' : 'change', (ev) => {
                                try { if (typeof window[fnName] === 'function') window[fnName].apply(window, args); } catch (e) { console.error('handler call failed', e); }
                            });
                            n.removeAttribute(attrName);
                            return;
                        } catch (e) {
                            // Fall back to preserving raw JS for dispatcher below
                        }
                    }

                    // Fallback: preserve original JS in data-action-js for the dispatcher
                    n.setAttribute('data-action-js', js);
                    n.removeAttribute(attrName);
                } catch (e) {}
            });
        });
    } catch (e) { console.error('normalizeInlineHandlers error', e); }
}

// Global click dispatcher for elements with data-action-js
document.addEventListener('click', (e) => {
    try {
        let el = e.target;
        while (el && el !== document) {
            if (el.getAttribute && el.getAttribute('data-action-js')) {
                const code = el.getAttribute('data-action-js');
                // Execute in page scope
                try { new Function(code).call(window); } catch (err) { console.error('action-js execute failed', err); }
                e.stopPropagation();
                e.preventDefault();
                break;
            }
            el = el.parentElement;
        }
    } catch (err) { console.error('global dispatcher error', err); }
}, true);

function hideWebviews() {
    document.querySelectorAll('webview').forEach(wv => {
        wv.style.pointerEvents = 'none';
        wv.style.opacity = '0.5';
    });
}

function showWebviews() {
    document.querySelectorAll('webview').forEach(wv => {
        wv.style.pointerEvents = 'auto';
        wv.style.opacity = '1';
    });
}

setupDebugConsole();
console.log("main.js: Script fully loaded, triggering heartbeat...");
if (window.browserAPI && window.browserAPI.heartbeat) {
    window.browserAPI.heartbeat('main.js fully loaded');
}

async function editBookmark(url) {
    try {
        const bookmarks = await window.browserAPI.getBookmarks();
        const b = bookmarks.find(x => x.url === url);
        if (!b) return;
        
        const newTitle = prompt('Edit bookmark title:', b.title || '');
        if (newTitle !== null) {
            const success = await window.browserAPI.updateBookmark(url, newTitle);
            if (success) {
                showDownloadToast('Bookmark updated');
                renderInternalContent('bookmarks');
                renderBookmarksBar();
            }
        }
    } catch (e) { console.error('editBookmark error', e); }
}

async function deleteBookmark(url) {
    try {
        if (confirm('Are you sure you want to delete this bookmark?')) {
            await window.browserAPI.removeBookmark(url);
            showDownloadToast('Bookmark deleted');
            renderInternalContent('bookmarks');
            renderBookmarksBar();
            
            // Also update bookmark icon if we are on that page
            const tab = tabs.find(t => t.id === activeTabId);
            if (tab && tab.url === url) {
                checkBookmarkStatus(url);
            }
        }
    } catch (e) { console.error('deleteBookmark error', e); }
}

// --- FACEBOOK BOT HIDER HELPERS ---
function toggleFBSetting(prop) {
    const fb = settings.fbBotHiding || { enabled: false, targetHashes: [], sensitivity: 5 };
    fb[prop] = !fb[prop];
    updateSetting('fbBotHiding', fb);
}

function updateFBSetting(prop, value) {
    const fb = settings.fbBotHiding || { enabled: false, targetHashes: [], sensitivity: 5 };
    fb[prop] = value;
    updateSetting('fbBotHiding', fb);
}

function addFBHash() {
    const input = getEl('new-fb-hash');
    const hash = input ? input.value.trim() : '';
    if (!hash) return;
    
    const fb = settings.fbBotHiding || { enabled: false, targetHashes: [], sensitivity: 5 };
    if (!fb.targetHashes.includes(hash)) {
        fb.targetHashes.push(hash);
        updateSetting('fbBotHiding', fb);
        showDownloadToast('Fingerprint added');
        
        // Re-render to show updated list
        renderSettingsSection('Nobot');
    }
}

function removeFBHash(idx) {
    const fb = settings.fbBotHiding || { enabled: false, targetHashes: [], sensitivity: 5 };
    fb.targetHashes.splice(idx, 1);
    updateSetting('fbBotHiding', fb);
    showDownloadToast('Fingerprint removed');
    
    // Re-render to show updated list
    renderSettingsSection('Nobot');
}

// =========================================================
// GLOBAL CRASH REPORTING UI
// =========================================================
window.addEventListener('error', (event) => {
    console.error("Global UI Error:", event.error);
    const msg = event.error ? event.error.message : event.message;
    
    // Relay to debug console
    if (window.browserAPI && window.browserAPI.relayToDebug) {
        window.browserAPI.relayToDebug('error', `UI CRASH: ${msg}`, 'main.js');
    }
    
    // Highlight in deep red so it is unmistakably an error
    const toast = document.createElement('div');
    toast.className = 'fixed top-4 left-1/2 -translate-x-1/2 bg-red-600 text-white px-6 py-3 rounded-md shadow-2xl z-[9999] text-sm font-bold font-mono border-2 border-red-800 break-words max-w-xl text-center';
    toast.style.pointerEvents = 'none';
    toast.innerText = `UI CRASH: ${msg}`;
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), 10000);
});

window.addEventListener('unhandledrejection', (event) => {
    console.error("Unhandled UI Rejection:", event.reason);
    const msg = event.reason ? event.reason.message || event.reason : 'Unknown';
    
    // Relay to debug console
    if (window.browserAPI && window.browserAPI.relayToDebug) {
        window.browserAPI.relayToDebug('error', `UI PROMISE FAIL: ${msg}`, 'main.js');
    }
    
    const toast = document.createElement('div');
    toast.className = 'fixed top-4 left-1/2 -translate-x-1/2 bg-red-600 text-white px-6 py-3 rounded-md shadow-2xl z-[9999] text-sm font-bold font-mono border-2 border-red-800 break-words max-w-xl text-center';
    toast.style.pointerEvents = 'none';
    toast.innerText = `UI PROMISE FAIL: ${msg}`;
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), 10000);
});
