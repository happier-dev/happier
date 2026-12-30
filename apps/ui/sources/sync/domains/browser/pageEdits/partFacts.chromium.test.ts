import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { BrowserDiagnosticsEvalRequestV1Schema } from '@happier-dev/protocol/browser/diagnostics/v1';
import { chromium } from 'playwright';
import { expect, it, vi } from 'vitest';

import { buildPageEditPreviewBundle } from '../../../../../scripts/buildPageEditPreviewBundle.mjs';

import { createPageEditorPreview } from './preview';
import { createPageEditorVersions } from './versions';

it('reads the pressed part from Today, previews its edit, and keeps the original through navigation', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'page-editor-facts-'));
    const outputFile = join(scratch, 'page.js');
    try {
        await buildPageEditPreviewBundle({ uiPackageDir: process.cwd(), outputFile });
        const built = await readFile(outputFile, 'utf8');
        const loaderSource: string = JSON.parse(built.slice(built.indexOf(' = ') + 3, -2));
        const browser = await chromium.launch({
            chromiumSandbox: true, executablePath: process.env.HAPPIER_TEST_CHROMIUM_EXECUTABLE,
        });
        try {
            console.info(`Chromium ${browser.version()}`);
            const page = await browser.newPage();
            const origin = 'http://editor-facts.test';
            await page.route(origin + '/**', route => route.fulfill({ contentType: 'text/html', body: `
                <style>
                    body { color: rgb(20, 40, 60) }
                    .scroller { height: 360px; overflow: auto }
                    main { min-height: 700px; padding-top: 40px }
                    button { font-size: 24px; color: rgb(20, 40, 60); background: rgb(240, 230, 220) }
                    #buy { width: 180px }
                </style>
                <div class="scroller"><main id="shop" aria-label="Shop">
                    <button id="buy">${route.request().url().endsWith('/other') ? 'Other page' : 'Buy today'}</button>
                    <button id="buy-again">Buy today</button>
                    <input id="email" placeholder="Your email"><a id="link" href="/checkout">Checkout</a>
                    <img id="image" alt="Product" src="/picture.svg" width="32" height="32">
                    <button id="nested"><span>Nested label</span></button>
                </main></div>
            ` }));
            const cdp = await page.context().newCDPSession(page);
            let generation = 1;
            const execute: Parameters<typeof createPageEditorPreview>[0]['execute'] = async (id, raw) => {
                if (id !== 'browser.diagnostics.eval') return { ok: true, result: {} };
                const { browserSessionId: _, ...input } = raw as { browserSessionId: string };
                const request = BrowserDiagnosticsEvalRequestV1Schema.parse(input);
                const result = await cdp.send('Runtime.evaluate', { expression: request.expression, awaitPromise: true });
                if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
                return { ok: true, result: { v: 1, evalRequestId: request.evalRequestId, viewId: request.viewId,
                    navigationGeneration: request.navigationGeneration, status: 'completed', tier: 'cdp', audited: true,
                    result: { type: result.result.type, value: result.result.value } } };
            };
            const imageScale = 2;
            const openBinding = () => createPageEditorPreview({ view: { browserSessionId: 'session', viewId: 'page',
                navigationGeneration: generation++, currentUrl: page.url() }, execute, loaderSource, imageScale });
            const press = async (binding: ReturnType<typeof openBinding>, selector: string, inset?: number) => {
                const locator = page.locator(selector);
                const box = await locator.boundingBox();
                if (!box) throw new Error('Part has no browser box');
                return binding.picker.pick({
                    x: (box.x + (inset ?? box.width / 2)) * imageScale, y: (box.y + box.height / 2) * imageScale,
                });
            };
            await page.goto(origin + '/shop');
            const preview = openBinding();
            const pressed = await press(preview, '#buy');
            expect(pressed).toMatchObject({ kind: 'picked', part: { words: 'Buy today', tag: 'button',
                matchCount: 1, sameParts: 2, fallback: { ordinal: 1, within: '#shop' },
                styles: { 'font-size': '24px', color: 'rgb(20, 40, 60)' },
                parents: [{ partName: 'Shop', target: { selector: '#shop' } }],
                next: { target: { selector: '#buy-again' } }, linkAddress: null, imageAddress: null,
            } });
            if (pressed.kind !== 'picked') throw new Error('Press did not bind');
            const box = await page.locator('#buy').boundingBox();
            expect(pressed.part.rect).toEqual({ x: box!.x * imageScale, y: box!.y * imageScale,
                width: box!.width * imageScale, height: box!.height * imageScale });
            expect(pressed.part.pageColors).toContain('rgb(20, 40, 60)');
            void preview.picker.watchHover();
            await page.locator('#link').hover();
            await vi.waitFor(() => expect(preview.picker.hoveredPart.getSnapshot()).toMatchObject({ kind: 'link', words: 'Checkout' }));
            preview.picker.pointer(false);
            expect(preview.picker.hoveredPart.getSnapshot()).toBeNull();
            preview.picker.pointer(true);
            await page.locator('#buy').hover();
            await vi.waitFor(() => expect(preview.picker.hoveredPart.getSnapshot()).toMatchObject({ words: 'Buy today' }));
            const parts = await preview.picker.list();
            expect(parts).toEqual([
                { kind: 'button', name: 'Buy today', under: 'Shop' }, { kind: 'button', name: 'Buy today', under: 'Shop' },
                { kind: 'link', name: 'Checkout', under: 'Shop' }, { kind: 'image', name: 'Product', under: 'Shop' }, { kind: 'button', name: 'Nested label', under: 'Shop' },
            ]);
            // Its place in the list picks it, also from below the fold.
            await page.locator('#nested').evaluate(element => { element.style.marginTop = '2000px'; });
            const nested = await preview.picker.pick({ listed: 4 });
            expect(nested).toMatchObject({ kind: 'picked', part: { kind: 'button', target: { selector: '#nested' } } });
            expect(await page.locator('#nested').evaluate(element => { const { top, bottom } = element.getBoundingClientRect(); return top >= 0 && bottom <= innerHeight; })).toBe(true);
            await page.locator('#nested').evaluate(element => { element.style.marginTop = ''; });
            // The page drew the part anew since it was listed.
            await page.locator('#nested').evaluate(element => { element.replaceWith(element.cloneNode(true)); });
            await expect(preview.picker.pick({ listed: 4 })).resolves.toEqual({ kind: 'noElement' });
            await page.locator('.scroller').evaluate(element => { element.scrollTop = 0; });
            await page.locator('#email').fill('typed-private-value');
            await page.locator('#email').evaluate(element => Object.defineProperty(element, 'value', {
                get() { throw new Error('Part facts read a live field value'); },
            }));
            const email = await press(preview, '#email');
            expect(email).toMatchObject({ kind: 'picked', part: { words: 'Your email' } });
            expect(JSON.stringify(email)).not.toContain('typed-private-value');
            expect(await press(preview, '#link')).toMatchObject({ kind: 'picked', part: { linkAddress: origin + '/checkout' } });
            expect(await press(preview, '#image')).toMatchObject({ kind: 'picked', part: { imageAddress: origin + '/picture.svg' } });

            expect(await press(preview, '#nested', 3)).toMatchObject({ kind: 'picked', part: { words: null } });

            const draft = createPageEditorVersions([{ id: 'a', entries: [] }]);
            draft.change({ kind: 'put', entry: { id: 'text', hidden: false, device: 'both',
                partKind: pressed.part.kind, partName: pressed.part.partName,
                payload: { kind: 'text', target: pressed.part.target, text: 'Buy tomorrow' },
            } }, { kind: 'person' });
            draft.change({ kind: 'put', entry: { id: 'style', hidden: false, device: 'both',
                partKind: pressed.part.kind, partName: pressed.part.partName,
                payload: { kind: 'style', target: pressed.part.target, property: 'font-size', value: '38px' },
            } }, { kind: 'person' });
            const display = () => preview.apply(draft.getSnapshot().previewEntries, 'computers');
            await expect(display()).resolves.toEqual({ kind: 'ok' });
            expect(await page.locator('#buy').textContent()).toBe('Buy tomorrow');
            expect(await page.locator('#buy-again').textContent()).toBe('Buy today');
            draft.change({ kind: 'setAllMatches', partTarget: pressed.part.target, all: true, allTarget: pressed.part.allTarget }, { kind: 'person' });
            await display();
            expect(await page.locator('#buy-again').textContent()).toBe('Buy tomorrow');
            expect(await page.locator('#buy').evaluate(button => getComputedStyle(button).fontSize)).toBe('38px');
            expect(await press(preview, '#buy')).toMatchObject({
                kind: 'picked', part: { words: 'Buy today', styles: { 'font-size': '24px' }, sameParts: 2 },
            });
            expect(await page.locator('#buy').evaluate(button => getComputedStyle(button).fontSize)).toBe('38px');
            expect(await page.locator('#buy').textContent()).toBe('Buy tomorrow');
            draft.change({ kind: 'setAllMatches', partTarget: pressed.part.target, all: false }, { kind: 'person' });
            await display();
            expect(await page.locator('#buy-again').textContent()).toBe('Buy today');

            draft.showToday(true);
            await display();
            expect(await page.locator('#buy').textContent()).toBe('Buy today');
            draft.showToday(false);
            await display();
            expect(await page.locator('#buy').textContent()).toBe('Buy tomorrow');

            const buy = page.locator('#buy');
            const writePoint = async () => {
                const { x, y, width, height } = (await buy.boundingBox())!;
                return { x: (x + width / 2) * imageScale, y: (y + height / 2) * imageScale };
            };
            await page.evaluate(() => { Reflect.deleteProperty(Promise, 'withResolvers'); });
            await press(preview, '#buy');
            const cancelled = preview.picker.write(await writePoint());
            await expect.poll(() => buy.getAttribute('contenteditable')).toBe('plaintext-only');
            await page.keyboard.press('Control+a');
            await page.keyboard.insertText('Cancel these words');
            await page.keyboard.press('Escape');
            await expect(cancelled).resolves.toEqual({ kind: 'ok' });
            expect(await buy.textContent()).toBe('Buy tomorrow');
            expect(await buy.getAttribute('contenteditable')).toBeNull();

            const committed = preview.picker.write(await writePoint());
            await expect.poll(() => buy.getAttribute('contenteditable')).toBe('plaintext-only');
            await page.keyboard.press('Control+a');
            await buy.evaluate(element => {
                const clipboardData = new DataTransfer();
                clipboardData.setData('text/plain', '<b>Plain</b>');
                clipboardData.setData('text/html', '<b>Rich</b>');
                element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
            });
            expect(await buy.textContent()).toBe('<b>Plain</b>');
            expect(await buy.locator('b').count()).toBe(0);
            await page.keyboard.press('Enter');
            await expect(committed).resolves.toEqual({ kind: 'written', text: '<b>Plain</b>' });
            expect(await buy.textContent()).toBe('Buy tomorrow');
            expect(await page.locator('#buy-again').textContent()).toBe('Buy today');

            const endedByPress = preview.picker.write(await writePoint());
            await expect.poll(() => buy.getAttribute('contenteditable')).toBe('plaintext-only');
            await page.keyboard.press('Control+a');
            await page.keyboard.insertText('Outside press');
            await preview.picker.pressWhileWriting({ x: 0, y: 0 });
            await expect(endedByPress).resolves.toEqual({ kind: 'written', text: 'Outside press' });
            expect(await buy.getAttribute('contenteditable')).toBeNull();

            const imageRect = async () => {
                const { x, y, width, height } = (await buy.boundingBox())!;
                return { x: x * imageScale, y: y * imageScale, width: width * imageScale, height: height * imageScale };
            };
            const beforeScroll = await imageRect();
            await page.locator('.scroller').evaluate(element => { element.scrollTop = 24; });
            const afterScroll = await imageRect();
            expect(afterScroll.y).toBeLessThan(beforeScroll.y);
            await expect.poll(() => preview.picker.selectedRect?.getSnapshot()).toEqual(afterScroll);

            const longText = 'Buy tomorrow, and come back the following day to shop with us again';
            const changeText = (text: string) => draft.change({ kind: 'put', entry: { id: 'text', hidden: false, device: 'both',
                partKind: pressed.part.kind, partName: pressed.part.partName,
                payload: { kind: 'text', target: pressed.part.target, text },
            } }, { kind: 'person' });
            changeText(longText);
            await display();
            expect(await buy.textContent()).toBe(longText);
            const afterEdit = await imageRect();
            expect(afterEdit.height).toBeGreaterThan(afterScroll.height);
            await expect.poll(() => preview.picker.selectedRect?.getSnapshot()).toEqual(afterEdit);
            changeText('Buy tomorrow');
            await display();

            await buy.evaluate(element => element.remove());
            await expect.poll(() => preview.picker.selectedRect?.getSnapshot()).toBeNull();

            await page.goto(origin + '/other');
            expect(await press(preview, '#buy')).toEqual({ kind: 'unavailable' });
            expect(await press(openBinding(), '#buy')).toMatchObject({ kind: 'picked', part: { words: 'Other page' } });
            await page.goBack();
            const reopened = openBinding();
            expect(await press(reopened, '#buy')).toMatchObject({ kind: 'picked', part: { words: 'Buy today' } });
            await reopened.apply(draft.getSnapshot().previewEntries, 'computers');
            expect(await page.locator('#buy').textContent()).toBe('Buy tomorrow');
        } finally {
            await browser.close();
        }
    } finally {
        await rm(scratch, { recursive: true, force: true });
    }
}, 60_000);
