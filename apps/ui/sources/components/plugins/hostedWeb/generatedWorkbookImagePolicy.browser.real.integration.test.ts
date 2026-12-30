import { buildArtifactHtmlDocumentV1 } from '@happier-dev/protocol/artifacts/artifactHtmlDocumentV1';
import { chromium } from 'playwright';
import { expect, it } from 'vitest';

const imageUrl = 'https://images.example.test/workbook.png';
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0yQAAAAASUVORK5CYII=';

it('shows a decoded workbook picture in an opaque generated page and blocks the same picture over HTTPS', async () => {
    const script = `
        const report = (name, value) => document.body.dataset[name] = value;
        const show = (name, src) => {
            const image = new Image();
            image.onload = () => report(name, String(image.naturalWidth));
            image.onerror = () => report(name, 'blocked');
            image.src = src;
            document.body.append(image);
        };
        addEventListener('securitypolicyviolation', event => {
            if (event.effectiveDirective === 'img-src' && event.blockedURI.startsWith('https://')) {
                report('blockedBy', event.effectiveDirective);
            }
        });
        const bytes = Uint8Array.from(atob(${JSON.stringify(png)}), byte => byte.charCodeAt(0));
        show('blobPicture', URL.createObjectURL(new Blob([bytes], { type: 'image/png' })));
        show('remotePicture', ${JSON.stringify(imageUrl)});
    `;
    const source = '<!doctype html><body><script type="module" src="./app.js"></script></body>';
    const html = buildArtifactHtmlDocumentV1({
        v: 1,
        entrypoint: 'index.html',
        files: {
            'index.html': { mime: 'text/html', contentBase64: Buffer.from(source).toString('base64') },
            'app.js': { mime: 'text/javascript', contentBase64: Buffer.from(script).toString('base64') },
        },
    }, { generatedArtifactNonce: 'workbook-image-test', pluginAuthored: true, networkOff: true });

    const browser = await chromium.launch();
    try {
        const page = await browser.newPage();
        let imageRequests = 0;
        await page.route(imageUrl, async route => {
            imageRequests += 1;
            await route.fulfill({ contentType: 'image/png', body: Buffer.from(png, 'base64') });
        });
        await page.evaluate(documentHtml => {
            const frame = document.createElement('iframe');
            frame.sandbox.add('allow-scripts');
            frame.srcdoc = documentHtml;
            document.body.append(frame);
        }, html);
        const body = page.frameLocator('iframe').locator('body');
        await expect.poll(() => body.getAttribute('data-blob-picture')).toBe('1');
        await expect.poll(() => body.getAttribute('data-remote-picture')).toBe('blocked');
        await expect.poll(() => body.getAttribute('data-blocked-by')).toBe('img-src');
        expect(imageRequests).toBe(0);
    } finally {
        await browser.close();
    }
});
