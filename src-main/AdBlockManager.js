const { ElectronBlocker } = require('@cliqz/adblocker-electron');
const fetch = require('cross-fetch');
const { session, app, webContents } = require('electron');
const fs = require('fs');
const path = require('path');
const SettingsManager = require('./SettingsManager');

class AdBlockManager {
    constructor() {
        this.blocker = null;
        this.isEnabled = true;
        this.level = 'balanced';
        this.cachePath = path.join(app.getPath('userData'), 'adblock.cache');
        
        // Properly bind the listener to the instance
        this._onWebContentsCreated = this._onWebContentsCreated.bind(this);
    }

    async init() {
        this.level = SettingsManager.get('adBlockLevel') || 'balanced';
        const enabledSetting = SettingsManager.get('adBlockEnabled');
        if (typeof enabledSetting === 'boolean') this.isEnabled = enabledSetting;
        
        // Whitelist facebook.com to prevent "White Screen" issues
        if (!this.pausedSites) this.pausedSites = [];
        if (!this.pausedSites.includes('facebook.com')) {
            this.pausedSites.push('facebook.com');
        }

        await this.loadBlocker();
    }

    async loadBlocker() {
        // Assemble lists based on granular settings
        const blockAds = SettingsManager.get('adBlockBlockAds') !== false;
        const blockTrackers = SettingsManager.get('adBlockBlockTrackers') !== false;
        const blockResources = SettingsManager.get('adBlockBlockResources') === true;

        const lists = [];
        if (blockAds) lists.push('https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/filters.txt');
        if (blockTrackers) lists.push('https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/tracking.txt');
        if (blockResources) lists.push('https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/resource-abuse.txt');

        // Phase 4: Ad-Blocker Engine Cache
        try {
            if (fs.existsSync(this.cachePath)) {
                console.log('[AdBlock] Loading engine from cache...');
                const buffer = fs.readFileSync(this.cachePath);
                this.blocker = ElectronBlocker.deserialize(buffer);
            } else {
                console.log('[AdBlock] Parsing filter lists (first run)...');
                this.blocker = await ElectronBlocker.fromLists(fetch, lists);
                const buffer = this.blocker.serialize();
                fs.writeFileSync(this.cachePath, buffer);
            }
        } catch (err) {
            console.warn('[AdBlock] Cache failed, falling back to network:', err);
            this.blocker = await ElectronBlocker.fromLists(fetch, lists);
        }
        
        // Enable blocker for existing sessions and future webcontents
        if (this.isEnabled) {
            this.enable();
        } else {
            this.disable(); // Ensure listener is removed if disabled
        }

        // Fallback simple webRequest-based blocking for well-known ad hosts
        try {
            const simpleBlockHosts = [
                'adroll.com', 'adnxs.com', 'adserver'
            ];
            const blockIfMatched = (url) => {
                try {
                    const u = url.toLowerCase();
                    return simpleBlockHosts.some(h => u.includes(h));
                } catch (e) { return false; }
            };

            // Register on default session as a safety net
            session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
                if (!this.isEnabled) return callback({});
                try {
                    if (blockIfMatched(details.url)) return callback({ cancel: true });
                } catch (e) {}
                return callback({});
            });
        } catch (e) {
            console.warn('[AdBlock] simple webRequest fallback failed', e);
        }
    }

    async updateLevel(newLevel) {
        if (this.level === newLevel) return;
        this.level = newLevel;
        // Invalidate cache on level change
        if (fs.existsSync(this.cachePath)) fs.unlinkSync(this.cachePath);
        await this.loadBlocker();
    }

    async updateFromSettings() {
        // Rebuild blocker based on granular adblock settings
        if (fs.existsSync(this.cachePath)) fs.unlinkSync(this.cachePath);
        await this.loadBlocker();
    }

    updatePausedSites(list) {
        this.pausedSites = Array.isArray(list) ? list : [];
    }

    enable() {
        if (this.blocker) {
            try {
                // enable on default session
                this.blocker.enableBlockingInSession(session.defaultSession);
            } catch (e) {}
            try {
                // enable on all existing webContents' sessions (covers partitions)
                webContents.getAllWebContents().forEach(wc => {
                    try { if (wc && wc.session) this.blocker.enableBlockingInSession(wc.session); } catch (e) {}
                });
            } catch (e) {}
            
            // Ensure listener is attached
            try {
                app.removeListener('web-contents-created', this._onWebContentsCreated);
                app.on('web-contents-created', this._onWebContentsCreated);
            } catch (e) {}

            this.isEnabled = true;
            SettingsManager.set('adBlockEnabled', true);
        }
    }

    disable() {
        if (this.blocker) {
            try { this.blocker.disableBlockingInSession(session.defaultSession); } catch (e) {}
            try {
                webContents.getAllWebContents().forEach(wc => {
                    try { if (wc && wc.session) this.blocker.disableBlockingInSession(wc.session); } catch (e) {}
                });
            } catch (e) {}
            this.isEnabled = false;
            SettingsManager.set('adBlockEnabled', false);
            // remove listener so newly created webcontents won't get blocking
            try { app.removeListener('web-contents-created', this._onWebContentsCreated); } catch (e) {}
        }
    }

    toggle() {
        if (this.isEnabled) this.disable();
        else this.enable();
        return this.isEnabled;
    }

    _onWebContentsCreated(event, contents) {
        try {
            contents.on('did-start-navigation', (e, url) => {
                if (this.blocker && this.isEnabled && contents && contents.session) {
                    const isFacebook = url.includes('facebook.com') || url.includes('fbcdn.net') || url.includes('facebook.net');
                    if (isFacebook) {
                        // console.log(`[AdBlock] Whitelisting session for: ${url}`);
                        this.blocker.disableBlockingInSession(contents.session);
                    } else {
                        this.blocker.enableBlockingInSession(contents.session);
                    }
                }
            });

            // 🔐 AUTOMATIC PERMISSION HANDLING
            if (contents && contents.session) {
                contents.session.setPermissionRequestHandler((wc, permission, callback) => {
                    const allowed = ['media', 'mediaKeySystem', 'geolocation', 'notifications', 'midi', 'fullscreen'];
                    if (allowed.includes(permission)) {
                        return callback(true);
                    }
                    callback(false);
                });
            }
        } catch (e) {}
    }
}

module.exports = new AdBlockManager();
