import { existsSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { registerVoiceVisualFeature } from './registerVoiceVisualFeature';

const confirm = vi.hoisted(() => vi.fn());
vi.mock('@/modal', () => ({ Modal: { confirm } }));

const machineRefusal = { ok: false, errorCode: 'permission_denied', error: 'permission_denied' } as const;
const scope = { serverId: 'home', accountId: 'requester' };

async function mountedBrowser(access: 'see' | 'use') {
    const attempt = new AbortController();
    const surface = new AbortController();
    const feature = await registerVoiceVisualFeature({
        attemptId: 'attempt', signal: attempt.signal, readAccountScope: () => scope,
    });
    if (!feature.available) throw new Error('Expected the installed visual feature');
    const rows = ['other', 'draft'].map(viewId => ({
        key: viewId, browserSessionId: 'browser', viewId, navigationGeneration: 3, url: null, title: viewId, platform: 'web' as const,
    }));
    const picker = feature.mountVoiceBrowserPicker({
        machineId: 'remote', accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
        processingDestination: 'Local conversation', listViews: () => rows, readView: key => rows.find(row => row.key === key) ?? null,
    }, surface.signal);
    expect(picker?.disclose({ key: 'draft', access })?.share()).toBe(true);
    const selection = feature.readVoiceVisualSelection('attempt')!;
    return { feature, attempt, surface, selection };
}

describe.runIf(existsSync(new URL('../../../../../packages/voice-visual', import.meta.url)))('mounted Browser Voice', () => {
    it('binds view commands to the managed share and keeps sibling tabs out of tool results', async () => {
        const see = await mountedBrowser('see');
        const use = await mountedBrowser('use');
        const views = ['draft', 'other'].map(viewId => ({
            browserSessionId: 'browser', viewId, sourceId: viewId, platform: 'web',
            target: { kind: 'externalUrl', targetId: viewId, url: 'https://example.test/' }, adapterKind: 'streamedBrowserSurface', events: [],
        }));
        const dispatch = vi.fn<Parameters<typeof use.feature.bindMountedBrowserTools>[1]>()
            .mockResolvedValueOnce({ ok: true, result: { protocolVersion: 1, views } })
            .mockResolvedValue(machineRefusal);
        const read = see.feature.bindMountedBrowserTools(see.selection, dispatch);
        const control = use.feature.bindMountedBrowserTools(use.selection, dispatch);
        try {
            await expect(read('browser.view.list', {}, 'list')).resolves.toMatchObject({
                ok: true, result: { views: [expect.objectContaining({ viewId: 'draft' })] },
            });
            await expect(read('browser.view.focus', {}, 'focus')).resolves.toMatchObject({ errorCode: 'access_denied' });
            await expect(control('browser.view.focus', { viewId: 'other' }, 'inject')).resolves.toMatchObject({ errorCode: 'invalid_parameters' });
            await expect(control('browser.view.focus', {}, 'focus')).resolves.toBe(machineRefusal);
            await expect(control('browser.view.open', { url: 'https://example.test/' }, 'other')).resolves.toBe(machineRefusal);
            const openRequest = dispatch.mock.calls[2]?.[1];
            expect(openRequest).toHaveProperty('viewId', expect.any(String));
            const newViewId = openRequest && 'viewId' in openRequest ? openRequest.viewId : undefined;
            expect(['draft', 'other']).not.toContain(newViewId);
            expect(dispatch.mock.calls.map(([id, input, context]) => [id, input, context.externalActionTarget])).toEqual([
                ['browser.view.list', { browserSessionId: 'browser' }, { kind: 'machine', machineId: 'remote' }],
                ['browser.view.focus', { kind: 'focusView', commandId: 'focus', browserSessionId: 'browser', viewId: 'draft' }, { kind: 'machine', machineId: 'remote' }],
                ['browser.view.open', expect.objectContaining({ kind: 'openView', engineOverride: 'managed',
                    browserSessionId: 'browser', commandId: 'other', openerViewId: 'draft',
                    target: { kind: 'externalUrl', targetId: newViewId, url: 'https://example.test/' } }),
                    { kind: 'machine', machineId: 'remote' }],
            ]);
        } finally {
            see.attempt.abort();
            use.attempt.abort();
        }
    });

    it('sends See reads to the shared tab as automation and refuses a write', async () => {
        const { feature, selection, attempt } = await mountedBrowser('see');
        const dispatch = vi.fn(async () => machineRefusal);
        expect(feature.bindMountedBrowserTools).toBeTypeOf('function');
        const execute = feature.bindMountedBrowserTools(selection, dispatch);
        await expect(execute('browser.automation.setValue', { payload: { locator: '#field', value: 'draft' }, timeoutMs: 1000 }, 'edit'))
            .resolves.toMatchObject({ errorCode: 'access_denied' });
        await expect(execute('browser.automation.snapshot', { timeoutMs: 1000 }, 'read')).resolves.toBe(machineRefusal);
        expect(dispatch).toHaveBeenCalledExactlyOnceWith('browser.automation.snapshot', expect.objectContaining({
            viewId: 'draft', requesterRef: { kind: 'account', id: 'requester' },
        }), expect.objectContaining({ authority: 'account_automation', defaultSessionId: null,
            externalActionTarget: { kind: 'machine', machineId: 'remote' } }));
        attempt.abort();
    });

    it('only dispatches a guarded click after explicit review and preserves the Machine refusal', async () => {
        const { feature, selection, surface } = await mountedBrowser('use');
        expect(feature.bindMountedBrowserTools).toBeTypeOf('function');
        confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        try {
            const dispatch = vi.fn(async () => machineRefusal);
            const execute = feature.bindMountedBrowserTools(selection, dispatch);
            const payload = { reviewedClick: { locator: '#send', field: { locator: '#to', value: 'draft@example.test' } } };
            await expect(execute('browser.automation.click', { payload, timeoutMs: 1000 }, 'denied', surface.signal))
                .resolves.toMatchObject({ errorCode: 'tool_cancelled' });
            expect(dispatch).not.toHaveBeenCalled();
            await expect(execute('browser.automation.click', { payload, timeoutMs: 1000 }, 'approved', surface.signal))
                .resolves.toBe(machineRefusal);
            expect(dispatch).toHaveBeenCalledExactlyOnceWith('browser.automation.click',
                expect.objectContaining({ payload, automationRequestId: 'approved' }), expect.anything());
        } finally {
            confirm.mockReset();
            surface.abort();
        }
    });

    it('retains the Browser Watch across Glance mounts and cancels on Watch Stop, source retirement or End', async () => {
        const { feature, selection, attempt, surface } = await mountedBrowser('see');
        const watch = feature.browserWatch;
        expect(watch).toBeDefined();
        const signalList: AbortSignal[] = [];
        const dispatch = vi.fn<Parameters<typeof feature.bindMountedBrowserTools>[1]>()
            .mockResolvedValueOnce(machineRefusal)
            .mockImplementation(async (_id, _request, context) => {
                signalList.push(context.signal);
                return new Promise<ActionExecuteResult>(() => {});
            });
        const start = () => watch.start(selection, { payload: { locator: '#ready' }, timeoutMs: 1000 }, 'watch', dispatch);

        start();
        await vi.waitFor(() => expect(watch.read(selection)).toEqual({
            kind: 'browser', status: 'unavailable', code: 'permission_denied', cause: machineRefusal,
        }));
        const popover = vi.fn();
        const unsubscribe = watch.subscribe(popover);
        start();
        unsubscribe();
        surface.abort();
        expect(watch.read(selection)).toMatchObject({ status: 'watching' });
        expect(signalList[0]?.aborted).toBe(false);
        watch.stop(selection);
        expect(signalList[0]?.aborted).toBe(true);
        expect(watch.read(selection)).toMatchObject({ status: 'stopped' });

        start();
        feature.clearVoiceVisualTarget(selection);
        expect(signalList[1]?.aborted).toBe(true);
        expect(watch.read(selection)).toMatchObject({ status: 'unavailable', code: 'target_unavailable' });

        const next = await mountedBrowser('see');
        next.feature.browserWatch.start(next.selection, { payload: { locator: '#ready' }, timeoutMs: 1000 }, 'end', dispatch);
        next.attempt.abort();
        expect(signalList[2]?.aborted).toBe(true);
        attempt.abort();
    });
});
