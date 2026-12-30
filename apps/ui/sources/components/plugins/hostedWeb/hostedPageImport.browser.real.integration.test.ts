import { existsSync } from 'node:fs';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { chromium, webkit } from 'playwright';
import { describe, expect, it } from 'vitest';

import { buildHostedHtmlDocument } from './buildHostedHtmlDocument';

const script = (source: string) => ({ mime: 'text/javascript', contentBase64: encodeBase64(new TextEncoder().encode(source)) });

/**
 * A plugin's page is one script, given to the browser as a base64 data URL: 18 MB for the Word page. At its first import
 * Chromium hung on the many slashes in that address and then ended the page. `???` is `Pz8/` in base64.
 */
describe.each([{ name: 'Chromium', engine: chromium }, { name: 'WebKit', engine: webkit }])('a plugin page with a script of 18 MB, in $name', ({ engine }) => {
    it.skipIf(!existsSync(engine.executablePath()))('loads another of its files and goes on when an optional package is absent', { timeout: 120_000 }, async () => {
        const bundle = artifactHtmlBundleFromBodyV1('<p>Waiting</p><script type="module" src="app.js"></script>');
        bundle.files['parts/one.js'] = script('export default "one";');
        bundle.files['parts/two.js'] = script('export default new URL("two.js", import.meta.url).pathname;');
        bundle.files['app.js'] = script(`
            const part = name => import(new URL('./parts/' + name, import.meta.url).href);
            const absent = await import('@absent/package').catch(() => ({ default: 'absent' }));
            const loaded = [await import('./parts/one.js'), await part('two.js'), absent];
            document.querySelector('p').textContent = loaded.map(module => module.default).join(' ');
            /*${'???'.repeat(4_500_000)}*/`);
        const html = await buildHostedHtmlDocument(bundle, undefined, { generatedArtifactNonce: 'mount-nonce', pluginAuthored: true });
        const browser = await engine.launch({ headless: true });
        try {
            const page = await browser.newPage();
            const crashed = new Promise<never>((_resolve, reject) => { page.on('crash', () => reject(new Error('The page crashed'))); });
            await page.evaluate(source => {
                const frame = document.createElement('iframe');
                frame.sandbox.add('allow-scripts');
                frame.srcdoc = source;
                document.body.append(frame);
            }, html);
            const text = page.frameLocator('iframe').locator('p');
            await Promise.race([crashed, expect.poll(() => text.textContent(), { timeout: 60_000 }).toBe('one /parts/two.js absent')]);
        } finally { await browser.close(); }
    });
});

// Chromium keeps a script's name in every call stack it records, once per function: an 18 MB data URL grew a page by gigabytes.
it.skipIf(!existsSync(chromium.executablePath()))('a plugin page\'s script goes by a short name in what Chromium records about it', { timeout: 120_000 }, async () => {
    const bundle = artifactHtmlBundleFromBodyV1('<p>Page</p><script type="module" src="app.js"></script>');
    bundle.files['parts/one two.js'] = script('export const say = () => console.log("said", new Error().stack);');
    bundle.files['app.js'] = script('import { say } from "./parts/one two.js"; say();');
    const html = await buildHostedHtmlDocument(bundle, undefined, { generatedArtifactNonce: 'mount-nonce', pluginAuthored: true });
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage();
        const said = page.waitForEvent('console', message => message.text().startsWith('said'));
        await page.setContent(html);
        const stack = (await said).text();
        expect(stack).toContain('app.js');
        expect(stack).not.toContain('base64');
    } finally { await browser.close(); }
});
