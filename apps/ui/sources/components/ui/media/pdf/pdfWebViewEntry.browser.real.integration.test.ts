import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { expect, it } from 'vitest';

import { resolveChromiumExecutable } from '@/dev/testkit/render/measureWebLayout';

import { PDF_WEBVIEW_CSP, type PdfWebViewMessage } from './pdfNativeBridge';
import { PDFJS_WEBVIEW_BUNDLE_JS } from './pdfjsWebViewBundle.generated';

type Message = PdfWebViewMessage & { documentId: string };
declare global {
    interface Window {
        __pdfTestMessages?: Message[];
    }
}

it('unlocks the bundled PDF renderer on its locked, opaque origin without requesting new bytes', async () => {
    const bytes = await readFile(new URL('./fixtures/password-protected.pdf', import.meta.url));
    const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
    try {
        const context = await browser.newContext();
        const outgoing: string[] = [];
        context.on('request', request => {
            if (/^https?:/.test(request.url())) outgoing.push(request.url());
        });
        const open = async (documentId: string) => {
            const page = await context.newPage();
            await page.setContent(
                `<meta http-equiv="Content-Security-Policy" content="${PDF_WEBVIEW_CSP}">` +
                '<div id="pdf-pages" style="position:absolute;inset:0;overflow:auto"></div>',
            );
            await page.evaluate(() => {
                const messages: Message[] = [];
                window.__pdfTestMessages = messages;
                window.ReactNativeWebView = { postMessage: raw => messages.push(JSON.parse(raw)) };
            });
            await page.evaluate(PDFJS_WEBVIEW_BUNDLE_JS);
            await page.evaluate(({ documentId, size, base64 }) => {
                window.__pdfBind(documentId);
                window.__pdfBegin(size);
                window.__pdfAppend(base64);
                void window.__pdfOpen();
            }, { documentId, size: bytes.length, base64: bytes.toString('base64') });
            return page;
        };
        const snapshot = (page: Awaited<ReturnType<typeof open>>) => page.evaluate(() => {
            const messages = window.__pdfTestMessages;
            if (!messages) throw new Error('Expected the PDF test message collector');
            return messages.filter(message => message.type === 'password' || message.type === 'state' || message.type === 'ready');
        });

        const first = await open('initial');
        const loading: Message = { type: 'state', state: 'loading', documentId: 'initial' };
        const required: Message = { type: 'password', reason: 'required', documentId: 'initial' };
        const incorrect: Message = { type: 'password', reason: 'incorrect', documentId: 'initial' };
        await expect.poll(() => snapshot(first)).toEqual([loading, required]);
        await first.evaluate(() => window.__pdfUnlock('initial', 'wrong'));
        await expect.poll(() => snapshot(first)).toEqual([loading, required, incorrect]);
        expect(await first.locator('[data-pdf-page="1"]').count()).toBe(0);
        await first.evaluate(() => window.__pdfUnlock('initial', 'read-page-one'));
        await expect.poll(() => snapshot(first)).toEqual([loading, required, incorrect, { type: 'ready', pages: 1, documentId: 'initial' }]);
        await first.locator('[data-pdf-page="1"] canvas').waitFor({ state: 'visible' });
        await first.evaluate(() => window.__pdfDispose('initial'));
        await first.close();

        const reopened = await open('replacement');
        await expect.poll(() => snapshot(reopened)).toEqual([
            { ...loading, documentId: 'replacement' },
            { ...required, documentId: 'replacement' },
        ]);
        expect(await reopened.locator('[data-pdf-page="1"]').count()).toBe(0);
        await reopened.evaluate(() => window.__pdfDispose('replacement'));
        expect(outgoing).toEqual([]);
    } finally {
        await browser.close();
    }
});
