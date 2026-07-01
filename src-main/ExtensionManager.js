const { app } = require('electron');
const path = require('path');
const fs = require('fs');

class ExtensionManager {
    constructor() {
        this.userDataPath = app.getPath('userData');
        this.scriptsPath = path.join(this.userDataPath, 'userscripts.json');
        this.scripts = this.loadScripts();
    }

    loadScripts() {
        try {
            if (fs.existsSync(this.scriptsPath)) {
                return JSON.parse(fs.readFileSync(this.scriptsPath, 'utf8'));
            }
        } catch (err) {
            console.error('[ExtensionManager] Failed to load userscripts', err);
        }
        return [];
    }

    saveScripts() {
        try {
            fs.writeFileSync(this.scriptsPath, JSON.stringify(this.scripts, null, 2));
        } catch (err) {
            console.error('[ExtensionManager] Failed to save userscripts', err);
        }
    }

    addScript(script) {
        // script: { name, matchUrl, jsCode, cssCode, enabled }
        const id = Date.now().toString(36) + Math.random().toString(36).substr(2, 5);
        const newScript = { id, enabled: true, ...script };
        this.scripts.push(newScript);
        this.saveScripts();
        return newScript;
    }

    updateScript(id, updates) {
        const index = this.scripts.findIndex(s => s.id === id);
        if (index !== -1) {
            this.scripts[index] = { ...this.scripts[index], ...updates };
            this.saveScripts();
            return true;
        }
        return false;
    }

    removeScript(id) {
        this.scripts = this.scripts.filter(s => s.id !== id);
        this.saveScripts();
    }

    getScripts() {
        return this.scripts;
    }

    getScriptsForUrl(url) {
        return this.scripts.filter(s => {
            if (!s.enabled) return false;
            try {
                // Support simple wildcard matching (e.g., *reddit.com*)
                const pattern = s.matchUrl.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
                const regex = new RegExp(`^${pattern}$`, 'i');
                return regex.test(url);
            } catch (e) {
                // Fallback to simple inclusion if regex fails
                return url.includes(s.matchUrl);
            }
        });
    }
}

module.exports = new ExtensionManager();
