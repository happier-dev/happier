import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { expect, it } from 'vitest';

import { resolveChromiumExecutable } from '@/dev/testkit/render/measureWebLayout';

import { PDF_WEBVIEW_CSP, type PdfWebViewMessage } from './pdfNativeBridge';
import { buildPdfPageCss } from './pdfPageCss';

type Message = PdfWebViewMessage & { documentId: string };
declare global {
    interface Window {
        __pdfTestMessages?: Message[];
    }
}

it('unlocks the bundled PDF renderer on its locked, opaque origin without requesting new bytes', async () => {
    const [bytes, pdfjsWebViewBundleJs] = await Promise.all([
        readFile(new URL('./fixtures/password-protected.pdf', import.meta.url)),
        readFile(new URL('./pdfjsWebViewBundle.generated.bundle', import.meta.url), 'utf8'),
    ]);
    const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
    try {
        const context = await browser.newContext();
        const outgoing: string[] = [];
        context.on('request', request => {
            if (/^https?:/.test(request.url())) outgoing.push(request.url());
        });
        const styles = buildPdfPageCss('#pdf-pages', {
            well: '#eee', paper: '#fff', hairline: '#aaa', matchAll: '#ff0', matchCurrent: '#f80',
        }, { gap: 16 });
        const open = async (documentId: string) => {
            const page = await context.newPage();
            await page.setContent(
                `<meta http-equiv="Content-Security-Policy" content="${PDF_WEBVIEW_CSP}">` +
                `<style>${styles}</style><div id="pdf-pages" style="position:absolute;inset:0"></div>`,
            );
            await page.evaluate(() => {
                const messages: Message[] = [];
                window.__pdfTestMessages = messages;
                window.ReactNativeWebView = { postMessage: raw => messages.push(JSON.parse(raw)) };
            });
            await page.evaluate(pdfjsWebViewBundleJs);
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
        await first.evaluate(() => window.__pdfFind('unlock'));
        const mark = first.locator('[data-pdf-find-current]');
        await mark.waitFor({ state: 'visible' });
        const geometry = () => mark.evaluate(element => ({
            width: element.getBoundingClientRect().width,
            fontSize: Number.parseFloat(getComputedStyle(element).fontSize),
            selectable: getComputedStyle(element.parentElement!).userSelect,
            scale: Number.parseFloat(getComputedStyle(element).getPropertyValue('--total-scale-factor')),
        }));
        const fit = await geometry();
        expect(fit.scale).toBeGreaterThan(0);
        expect(fit.selectable).toBe('text');
        await first.evaluate(() => window.__pdfZoom(2));
        await expect.poll(async () => (await geometry()).scale).toBe(2);
        const zoomed = await geometry();
        expect(zoomed.width / fit.width).toBeCloseTo(2 / fit.scale, 1);
        expect(zoomed.fontSize / fit.fontSize).toBeCloseTo(2 / fit.scale, 3);
        await first.evaluate(() => window.__pdfStepZoom(-1));
        await expect.poll(async () => (await geometry()).scale).toBe(1.5);
        expect(await first.evaluate(() => window.__pdfTestMessages?.filter(message => message.type === 'zoom').at(-1))).toEqual({ type: 'zoom', zoom: 1.5, documentId: 'initial' });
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
