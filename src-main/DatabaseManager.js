const fs = require('fs');
const fsPromises = require('fs').promises;
const path = require('path');
const { app } = require('electron');

class DatabaseManager {
    constructor() {
        this.userDataPath = app.getPath('userData');
        this.historyLegacyPath = path.join(this.userDataPath, 'history.json');
        this.historyPath = path.join(this.userDataPath, 'history.jsonl');
        this.bookmarksPath = path.join(this.userDataPath, 'bookmarks.json');
        
        this.bookmarks = this.loadJSON(this.bookmarksPath, []);
        this.history = [];
        this.saveTimeout = null;

        this.initHistory();
    }

    loadJSON(filePath, defaultValue) {
        try {
            if (fs.existsSync(filePath)) {
                return JSON.parse(fs.readFileSync(filePath, 'utf8'));
            }
        } catch (err) {
            console.error(`[DB] Failed to load ${filePath}`, err);
        }
        return defaultValue;
    }

    async initHistory() {
        // Migration: Old JSON -> New JSONL
        if (fs.existsSync(this.historyLegacyPath)) {
            console.log('[DB] Migrating legacy history.json to history.jsonl...');
            try {
                const legacyData = JSON.parse(fs.readFileSync(this.historyLegacyPath, 'utf8'));
                if (Array.isArray(legacyData)) {
                    const lines = legacyData.map(item => JSON.stringify(item)).join('\n') + '\n';
                    fs.writeFileSync(this.historyPath, lines);
                }
                fs.renameSync(this.historyLegacyPath, this.historyLegacyPath + '.backup');
                console.log('[DB] Migration complete.');
            } catch (e) {
                console.error('[DB] Migration failed:', e);
            }
        }

        // Load JSONL into memory
        if (fs.existsSync(this.historyPath)) {
            try {
                const fileContent = fs.readFileSync(this.historyPath, 'utf8');
                const lines = fileContent.split('\n').filter(line => line.trim() !== '');
                this.history = lines.map(line => {
                    try { return JSON.parse(line); } catch (e) { return null; }
                }).filter(Boolean);
                
                // Ensure recent items are at the start of the array
                this.history.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
                
                // Initial trim if it's getting too big
                if (this.history.length > 10000) {
                    this.trimHistory();
                }
            } catch (e) {
                console.error('[DB] Failed to parse history.jsonl:', e);
            }
        }
    }

    // 🔥 O(1) Append-only write. Non-blocking.
    async addHistory(url, title) {
        const item = { url, title, timestamp: Date.now() };
        this.history.unshift(item); // Keep memory fast

        try {
            await fsPromises.appendFile(this.historyPath, JSON.stringify(item) + '\n');
        } catch (err) {
            console.error('[DB] Failed to append history:', err);
        }

        // Debounced trim to prevent blocking
        if (this.history.length > 10500) {
            if (this.saveTimeout) clearTimeout(this.saveTimeout);
            this.saveTimeout = setTimeout(() => this.trimHistory(), 5000);
        }
    }

    // Rebuilds the JSONL file if it exceeds the cap
    async trimHistory() {
        console.log('[DB] Trimming history database...');
        this.history = this.history.slice(0, 10000);
        const lines = this.history.map(item => JSON.stringify(item)).join('\n') + '\n';
        try {
            await fsPromises.writeFile(this.historyPath, lines); // Overwrite with trimmed version
        } catch (err) {
            console.error('[DB] Failed to trim history file:', err);
        }
    }

    getHistory(limit = 100) {
        return this.history.slice(0, limit);
    }

    async clearHistory() {
        this.history = [];
        try {
            await fsPromises.writeFile(this.historyPath, ''); // Empty file
        } catch (e) {
            console.error('[DB] Failed to clear history:', e);
        }
    }

    // ... Keep existing Bookmark methods exactly as they are ...
    addBookmark(url, title) {
        if (this.isBookmarked(url)) return;
        this.bookmarks.unshift({ url, title, timestamp: Date.now() });
        this.saveJSON(this.bookmarksPath, this.bookmarks);
    }

    removeBookmark(url) {
        this.bookmarks = this.bookmarks.filter(b => b.url !== url);
        this.saveJSON(this.bookmarksPath, this.bookmarks);
    }

    updateBookmark(url, newTitle) {
        const bookmark = this.bookmarks.find(b => b.url === url);
        if (bookmark) {
            bookmark.title = newTitle;
            this.saveJSON(this.bookmarksPath, this.bookmarks);
            return true;
        }
        return false;
    }

    getBookmarks() { return this.bookmarks; }
    isBookmarked(url) { return this.bookmarks.some(b => b.url === url); }

    saveJSON(filePath, data) {
        try { fs.writeFileSync(filePath, JSON.stringify(data)); } 
        catch (err) { console.error(`Failed to save ${filePath}`, err); }
    }

    async seedHistory(count = 10000) {
        const now = Date.now();
        let lines = '';
        for (let i = 0; i < count; i++) {
            const item = { url: `https://example.com/page-${i}`, title: `Stress Test Page ${i}`, timestamp: now - (i * 1000) };
            this.history.unshift(item);
            lines += JSON.stringify(item) + '\n';
        }
        await fsPromises.appendFile(this.historyPath, lines);
        console.log(`[DB] Successfully seeded ${count} history items.`);
    }
}

module.exports = new DatabaseManager();
