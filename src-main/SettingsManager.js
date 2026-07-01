const Store = require('electron-store');
const os = require('os');
const path = require('path');

// Define the default state of the browser
const store = new Store({
    defaults: {
        theme: 'default',
        showBookmarksBar: true,
        verticalTabs: false,
        adBlockEnabled: true,
        adBlockLevel: 'balanced',
        adBlockBlockAds: true,
        adBlockBlockTrackers: true,
        adBlockBlockResources: false,
        adBlockPausedSites: [],
        sleepTimeout: 10,
        sleepingTabs: true,
        startupBehavior: 'newtab',
        startupBoost: false,
        hardwareAccel: true,
        showHomeButton: true,
        askDownloadLocation: false,
        showDownloadsMenu: true,
        downloadLocation: path.join(os.homedir(), 'Downloads'),
        hasOnboarded: false,
        profileName: 'User 1',
            profiles: [{ id: 'default', name: 'User 1' }],
            payments: [],
        interceptionRules: [],
        fbBotHiding: {
            enabled: false,
            targetHashes: [],
            sensitivity: 5
        }
    }
});

class SettingsManager {
    static getAll() { 
        return store.store; 
    }
    
    static get(key) { 
        return store.get(key); 
    }
    
    static set(key, value) { 
        store.set(key, value); 
    }
}

module.exports = SettingsManager;
