import { BrowserDiagnosticsEvalResultV1Schema, type BrowserDiagnosticsEvalRequestV1 } from '@happier-dev/protocol/browser/diagnostics/v1';
import { describe, expect, it, vi } from 'vitest';

import { createDeferred, type Deferred } from '@/dev/testkit/hooks/createDeferred';

import { createPageEditorPreview } from './preview';
import type { PageEditorEntry } from './types';

const target = { kind: 'id', id: 'checkout', matchCount: 1 } as const;
const text = { id: 'text', hidden: false, device: 'both', partKind: 'button', partName: 'Private draft label',
    by: { kind: 'agent', sessionId: 'private-session-id', agentId: 'private-agent-id', turnId: 'private-turn-id' },
    payload: { kind: 'text', target, text: 'Ready to order' },
} as const satisfies PageEditorEntry;
const script = { ...text, id: 'script', payload: { kind: 'script', start: 'private draft script', cleanup: '' } } as const satisfies PageEditorEntry;

const view = { browserSessionId: 'browser-session', viewId: 'managed-view', navigationGeneration: 3,
    currentUrl: 'https://shop.example/checkout?private=value',
};

function completed(request: BrowserDiagnosticsEvalRequestV1, value: string) {
    return { ok: true as const, result: BrowserDiagnosticsEvalResultV1Schema.parse({
        v: 1, evalRequestId: request.evalRequestId, viewId: request.viewId,
        navigationGeneration: request.navigationGeneration, status: 'completed', tier: 'cdp', audited: true,
        result: { type: 'string', value },
    }) };
}

describe('managed page preview', () => {
    it('holds one rectangle evaluation, replaces it after a change, and ends it on clear', async () => {
        const rect = { x: 10, y: 20, width: 40, height: 30 };
        const part = { kind: 'button', tag: 'button', partName: 'Checkout',
            target: { kind: 'selector', selector: '#checkout', matchCount: 1 }, words: 'Checkout', styles: {},
            rect, fallback: null, matchCount: 1, parents: [], previous: null, next: null, pageColors: [],
            linkAddress: null, imageAddress: null, sameParts: 1 };
        const pending = new Map<string, (rect: typeof part.rect | null) => void>();
        let opened = 0;
        const execute = async (_id: string, raw: unknown) => {
            const request = raw as BrowserDiagnosticsEvalRequestV1;
            const encoded = /document, (\{[^\n]*\})/u.exec(request.expression)?.[1];
            const command: { kind: string; selectionId: string } = JSON.parse(encoded ?? '{}');
            if (command.kind === 'pick') return completed(request, JSON.stringify({ kind: 'picked', part }));
            if (command.kind === 'clearSelection') {
                pending.get(command.selectionId)?.(null);
                return completed(request, '{"kind":"applied"}');
            }
            if (command.kind !== 'follow') throw new Error('Unexpected page command');
            opened++;
            expect(pending.size).toBe(0);
            const nextRect = await new Promise<typeof part.rect | null>(resolve => pending.set(command.selectionId, resolve));
            pending.delete(command.selectionId);
            return completed(request, JSON.stringify({ kind: 'selectionRect', rect: nextRect }));
        };
        const preview = createPageEditorPreview({ view, execute, loaderSource: 'const createPreview = () => ({})' });

        const pressed = await preview.picker.pick({ x: 15, y: 25 });
        expect(pressed).toMatchObject({ kind: 'picked', part: { rect } });
        await vi.waitFor(() => expect(opened).toBe(1));
        const moved = { ...rect, y: 12 };
        Array.from(pending.values())[0]!(moved);
        await vi.waitFor(() => expect(pending.size).toBe(1));
        expect(opened).toBe(2);
        expect(preview.picker.selectedRect.getSnapshot()).toEqual(moved);
        expect(pressed).toMatchObject({ part: { rect } });

        preview.picker.clearSelection();
        await vi.waitFor(() => expect(pending.size).toBe(0));
        expect(preview.picker.selectedRect.getSnapshot()).toBeNull();
        expect(opened).toBe(2);
    });

    it('shows the part under the pointer again when the pointer comes back after the connection dropped', async () => {
        const part = { kind: 'button', tag: 'button', partName: 'Checkout',
            target: { kind: 'selector', selector: '#checkout', matchCount: 1 }, words: 'Checkout', styles: {},
            rect: { x: 10, y: 20, width: 40, height: 30 }, fallback: null, matchCount: 1, parents: [], previous: null, next: null,
            pageColors: [], linkAddress: null, imageAddress: null, sameParts: 1 };
        const waits: Deferred<string>[] = [];
        const execute = async (_id: string, raw: unknown) => {
            const wait = createDeferred<string>();
            waits.push(wait);
            return completed(raw as BrowserDiagnosticsEvalRequestV1, await wait.promise);
        };
        const { picker } = createPageEditorPreview({ view, execute, loaderSource: 'const createPreview = () => ({})' });
        const watch = picker.watchHover();
        await vi.waitFor(() => expect(waits).toHaveLength(1));
        waits[0]!.reject(new Error('The connection to the Home was lost'));
        await watch;
        expect(waits).toHaveLength(1);

        picker.pointer(false);
        picker.pointer(true);
        await vi.waitFor(() => expect(waits).toHaveLength(2));
        waits[1]!.resolve(JSON.stringify({ kind: 'picked', part }));
        await vi.waitFor(() => expect(picker.hoveredPart.getSnapshot()).toMatchObject({ partName: 'Checkout' }));
    });

    it('sends only ordered visual changes and names an unverified script without a CSP finding', async () => {
        const execute = vi.fn(async (_id: string, raw: unknown) => completed(raw as BrowserDiagnosticsEvalRequestV1, '{"kind":"applied"}'));
        const preview = createPageEditorPreview({ view, execute, loaderSource: 'const createPreview = () => ({})' });

        await preview.apply([text, script], 'computers');

        expect(preview.getSnapshot()).toEqual({ preview: { text: { kind: 'applied' } },
            blocked: { kind: 'exactDeliveryUnavailable', what: 'versionScript' } });
        const [actionId, request] = execute.mock.calls[0]!;
        expect(actionId).toBe('browser.diagnostics.eval');
        expect(request).toMatchObject({ browserSessionId: 'browser-session', viewId: 'managed-view', navigationGeneration: 3,
            tier: 'cdp', diagnosticsInteractionEnabled: true });
        const { expression } = request as BrowserDiagnosticsEvalRequestV1;
        expect(expression).toContain('Ready to order');
        expect(expression).not.toMatch(/Private draft label|private draft script|private-session-id|private-agent-id|private-turn-id|private=value/);
    });

    it('names styles as styles, and both when the page keeps both out', async () => {
        const execute = async (_id: string, raw: unknown) => completed(raw as BrowserDiagnosticsEvalRequestV1, '{"kind":"applied"}');
        const preview = createPageEditorPreview({ view, execute, loaderSource: 'const createPreview = () => ({})' });
        const css = { ...text, id: 'css', payload: { kind: 'css', text: 'h1 { color: blue }' } } as const satisfies PageEditorEntry;

        await preview.apply([text, css], 'computers');
        expect(preview.getSnapshot().blocked?.what).toBe('versionStyle');
        await preview.apply([css, script, css], 'computers');
        expect(preview.getSnapshot().blocked?.what).toBe('versionCode');
    });

    it('does not take a version picture when installed rules have no confirmed render in this document', async () => {
        const execute = async (_id: string, raw: unknown) => completed(raw as BrowserDiagnosticsEvalRequestV1, JSON.stringify([
            ['https://home.test/v1/deployments/environments/production/versions/answer', 'https://home.test/visitors.js'],
        ]));
        const setLiveRequestRules = vi.fn(async () => ({ ok: true, changed: false }));
        const preview = createPageEditorPreview({
            view, execute, loaderSource: 'unused', capture: async () => 'original-picture',
            delivery: { environmentId: 'production', pageAddress: view.currentUrl, setLiveRequestRules },
        });

        await preview.apply([text, script], 'computers');

        expect(setLiveRequestRules).toHaveBeenCalledWith(expect.objectContaining({
            services: [expect.objectContaining({ answers: expect.arrayContaining([expect.objectContaining({ method: 'POST' })]) })],
        }));
        expect(await preview.picture()).toBeNull();
    });

    it('keeps the previous preview result out when the managed Action refuses a new edit', async () => {
        const execute = vi.fn(async (_id: string, raw: unknown) => completed(raw as BrowserDiagnosticsEvalRequestV1, '{"kind":"applied"}'));
        const preview = createPageEditorPreview({ view, execute, loaderSource: 'const createPreview = () => ({})' });
        await preview.apply([text], 'computers');
        execute.mockResolvedValueOnce({ ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' } as never);

        const result = await preview.apply([{ ...text, payload: { ...text.payload, text: 'A new edit' } }], 'computers');

        expect(result).toEqual({ kind: 'refused', failure: { ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' } });
        expect(preview.getSnapshot().preview.text).toBeUndefined();
    });
});
