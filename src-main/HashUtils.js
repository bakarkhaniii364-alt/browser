const { nativeImage } = require('electron');
const https = require('https');
const http = require('http');

class HashUtils {
    static async calculateHash(url) {
        return new Promise((resolve, reject) => {
            const fetchImage = (targetUrl, depth = 0) => {
                if (depth > 5) return reject(new Error('Too many redirects'));

                const protocol = targetUrl.startsWith('https') ? https : http;
                protocol.get(targetUrl, (res) => {
                    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                        return fetchImage(res.headers.location, depth + 1);
                    }

                    if (res.statusCode !== 200) {
                        return reject(new Error(`Failed to fetch image: ${res.statusCode}`));
                    }

                    let chunks = [];
                    res.on('data', (chunk) => chunks.push(chunk));
                    res.on('end', () => {
                        try {
                            const buffer = Buffer.concat(chunks);
                            const img = nativeImage.createFromBuffer(buffer);
                            if (img.isEmpty()) return reject(new Error('Invalid image data'));

                            const smallImg = img.resize({ width: 8, height: 8, quality: 'better' });
                            const bitmap = smallImg.getBitmap(); // RGBA buffer
                            
                            if (!bitmap || bitmap.length === 0) return reject(new Error('Empty bitmap'));

                            let gray = [];
                            for (let i = 0; i < bitmap.length; i += 4) {
                                gray.push(Math.floor((bitmap[i] + bitmap[i+1] + bitmap[i+2]) / 3));
                            }

                            const avg = gray.reduce((a, b) => a + b, 0) / gray.length;
                            const hashBits = gray.map(g => g >= avg ? '1' : '0').join('');
                            
                            let hex = "";
                            for (let i = 0; i < hashBits.length; i += 4) {
                                hex += parseInt(hashBits.substring(i, i + 4), 2).toString(16);
                            }

                            resolve(hex);
                        } catch (e) {
                            reject(e);
                        }
                    });
                }).on('error', (err) => reject(err));
            };

            fetchImage(url);
        });
    }

    static hammingDistance(h1, h2) {
        let dist = 0;
        if (!h1 || !h2 || h1.length !== h2.length) return 999;
        for (let i = 0; i < h1.length; i++) {
            const v1 = parseInt(h1[i], 16);
            const v2 = parseInt(h2[i], 16);
            let xor = v1 ^ v2;
            while (xor > 0) {
                if (xor & 1) dist++;
                xor >>= 1;
            }
        }
        return dist;
    }
}

module.exports = HashUtils;
