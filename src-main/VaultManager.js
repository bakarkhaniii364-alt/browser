const { app, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');

class VaultManager {
    constructor() {
        this.vaultPath = path.join(app.getPath('userData'), 'vault.json');
        this.data = this.load();
    }

    load() {
        if (!fs.existsSync(this.vaultPath)) return {};
        try {
            return JSON.parse(fs.readFileSync(this.vaultPath, 'utf8'));
        } catch (err) {
            console.error('Failed to load vault:', err);
            return {};
        }
    }

    save() {
        try {
            fs.writeFileSync(this.vaultPath, JSON.stringify(this.data, null, 2));
        } catch (err) {
            console.error('Failed to save vault:', err);
        }
    }

    isAvailable() {
        return safeStorage.isEncryptionAvailable();
    }

    savePassword(domain, username, password) {
        if (!this.isAvailable()) throw new Error('Encryption not available on this system');

        const encrypted = safeStorage.encryptString(password).toString('base64');
        
        if (!this.data[domain]) this.data[domain] = [];
        
        // Update if username exists, otherwise add
        const existing = this.data[domain].find(p => p.username === username);
        if (existing) {
            existing.password = encrypted;
        } else {
            this.data[domain].push({ username, password: encrypted });
        }

        this.save();
    }

    getPasswords(domain) {
        if (!this.isAvailable()) return [];
        const domainData = this.data[domain] || [];
        
        return domainData.map(p => {
            try {
                const decrypted = safeStorage.decryptString(Buffer.from(p.password, 'base64'));
                return { username: p.username, password: decrypted };
            } catch (err) {
                console.error(`Failed to decrypt password for ${domain}:`, err);
                return null;
            }
        }).filter(Boolean);
    }

    // Return all stored domains and decrypted credentials
    listPasswords() {
        if (!this.isAvailable()) return {};
        const out = {};
        Object.keys(this.data).forEach(domain => {
            const domainData = this.data[domain] || [];
            out[domain] = domainData.map(p => {
                try {
                    const decrypted = safeStorage.decryptString(Buffer.from(p.password, 'base64'));
                    return { username: p.username, password: decrypted };
                } catch (err) {
                    return { username: p.username, password: null };
                }
            });
        });
        return out;
    }

    deletePassword(domain, username) {
        if (!this.data[domain]) return false;
        this.data[domain] = this.data[domain].filter(p => p.username !== username);
        if (this.data[domain].length === 0) delete this.data[domain];
        this.save();
        return true;
    }
}

module.exports = new VaultManager();
