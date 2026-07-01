const { app, shell } = require('electron');
const path = require('path');

class DownloadManager {
    constructor() {
        this.downloads = [];
    }

    handleDownload(event, item, webContents) {
        // Respect user-configured download location if set and user isn't prompted
        const SettingsManager = require('./SettingsManager');
        let basePath = app.getPath('downloads');
        try {
            const configured = SettingsManager.get('downloadLocation');
            const ask = SettingsManager.get('askDownloadLocation');
            if (configured && !ask) basePath = configured;
        } catch (e) { /* ignore and use default */ }
        const filePath = path.join(basePath, item.getFilename());
        item.setSavePath(filePath);

        const id = Date.now().toString();
        const downloadInfo = {
            id,
            name: item.getFilename(),
            url: item.getURL(),
            path: filePath,
            state: 'progressing',
            received: 0,
            total: item.getTotalBytes(),
            percent: 0,
            startTime: Date.now()
        };

        this.downloads.unshift(downloadInfo);
        
        // Notify renderer
        webContents.send('download-started', downloadInfo);

        item.on('updated', (event, state) => {
            if (state === 'interrupted') {
                downloadInfo.state = 'interrupted';
            } else if (state === 'progressing') {
                if (item.isPaused()) {
                    downloadInfo.state = 'paused';
                } else {
                    downloadInfo.received = item.getReceivedBytes();
                    downloadInfo.percent = (downloadInfo.received / downloadInfo.total) * 100;
                    downloadInfo.state = 'progressing';
                }
            }
            webContents.send('download-progress', downloadInfo);
        });

        item.once('done', (event, state) => {
            downloadInfo.state = state;
            if (state === 'completed') {
                downloadInfo.percent = 100;
            }
            webContents.send('download-done', downloadInfo);
        });
    }

    getDownloads() {
        return this.downloads;
    }

    openFolder(filePath) {
        shell.showItemInFolder(filePath);
    }
}

module.exports = new DownloadManager();
