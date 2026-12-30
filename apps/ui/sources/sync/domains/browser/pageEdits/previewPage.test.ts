import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';

import { BrowserDiagnosticsEvalResultV1Schema, type BrowserDiagnosticsEvalRequestV1 } from '@happier-dev/protocol/browser/diagnostics/v1';
import { JSDOM } from 'jsdom';
import { expect, it, vi } from 'vitest';

import { buildPageEditPreviewBundle } from '../../../../../scripts/buildPageEditPreviewBundle.mjs';
import { createPageEditorPreview } from './preview';
import type { PageEditorEntry, PageEditorPublishedPage } from './types';

it('shows a managed draft, tries its actual event privately, and returns to Today', async () => {
    const temporary = await mkdtemp(join(tmpdir(), 'happier-page-editor-preview-'));
    const currentUrl = 'https://shop.example/checkout?coupon=some-offer';
    const page = new JSDOM('<button id="order">Order</button>', { url: currentUrl, runScripts: 'outside-only' });
    try {
        const outputFile = join(temporary, 'preview.mjs');
        await buildPageEditPreviewBundle({ uiPackageDir: fileURLToPath(new URL('../../../../../', import.meta.url)), outputFile });
        const { PAGE_EDITOR_PREVIEW_BUNDLE: loaderSource } = await import(/* @vite-ignore */ pathToFileURL(outputFile).href);

        // A safe fixture ID needs no escaping. JSDOM lacks the browser's CSS API.
        Object.defineProperty(page.window, 'CSS', { value: { escape: (value: string) => value } });
        const document = page.window.document;
        const button = document.querySelector('button')!;
        let bound!: () => void;
        const eventReady = new Promise<void>(resolve => { bound = resolve; });
        const addListener = document.addEventListener.bind(document);
        vi.spyOn(document, 'addEventListener').mockImplementation((type, listener, options) => {
            addListener(type, listener, options);
            if (type === 'click') bound();
        });
        const preview = createPageEditorPreview({
            view: { browserSessionId: 'session', viewId: 'view', navigationGeneration: 4, currentUrl },
            loaderSource,
            execute: async (_action, input) => {
                const request = input as BrowserDiagnosticsEvalRequestV1;
                return { ok: true, result: BrowserDiagnosticsEvalResultV1Schema.parse({
                    v: 1, evalRequestId: request.evalRequestId, viewId: request.viewId,
                    navigationGeneration: request.navigationGeneration, status: 'completed', tier: 'cdp', audited: true,
                    result: { type: 'string', value: await page.window.eval(request.expression) },
                }) };
            },
        });
        const target = { kind: 'id', id: 'order', matchCount: 1 } as const;
        const entry = { id: 'edit', device: 'both', hidden: false, by: { kind: 'person' },
            partKind: 'button', partName: 'Order', payload: { kind: 'text', target, text: 'Place order' },
        } as const satisfies PageEditorEntry;

        expect(await preview.apply([entry], 'computers')).toEqual({ kind: 'ok' });
        expect(button.textContent).toBe('Place order');

        const publishedPage = {
            address: 'https://home.example/version-b',
            assetScope: { homeUrl: 'https://home.example', environmentId: 'environment' },
            revision: { v: 1, paths: ['/checkout'], edits: [
                { id: 'variant', kind: 'insert', target, position: 'after', part: { kind: 'button', text: 'Buy on B' } },
            ] },
        } satisfies PageEditorPublishedPage;
        const variantButton = () => document.querySelectorAll('button')[1]!;
        expect(await preview.apply([], 'computers', publishedPage)).toEqual({ kind: 'ok' });
        expect(variantButton().textContent).toBe('Buy on B');
        Object.defineProperty(document, 'elementFromPoint', { value: variantButton });
        const picked = await preview.picker.pick({ x: 1, y: 1 });
        expect(picked).toMatchObject({ kind: 'picked', part: { partName: 'Buy on B' } });
        if (picked.kind !== 'picked') throw new Error('Part not picked');
        const event = { ...entry, id: 'event',
            payload: { kind: 'event', rule: { kind: 'press', name: 'ordered', targets: [target, picked.part.target] } },
        } as const satisfies PageEditorEntry;
        preview.picker.clearSelection();
        expect(await preview.apply([event], 'computers', publishedPage)).toEqual({ kind: 'ok' });
        const result = preview.tryEvent('event');
        await eventReady;
        expect(preview.getSnapshot().preview.event).toBeUndefined();
        variantButton().click();
        expect(await result).toEqual({ kind: 'ok' });
        expect(preview.getSnapshot().preview.event).toEqual({ kind: 'eventCount', count: 1 });
        expect(variantButton().textContent).toBe('Buy on B');

        expect(await preview.apply([], 'computers')).toEqual({ kind: 'ok' });
        expect(button.textContent).toBe('Order');
        expect(variantButton()).toBeUndefined();
        expect(preview.getSnapshot()).toEqual({ preview: {}, blocked: null });
    } finally {
        page.window.close();
        await rm(temporary, { recursive: true, force: true });
    }
});
