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
        key: viewId, browserSessionId: 'browser', viewId, navigationGeneration: 3, url: null, title: viewId,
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

    it('carries the Browser wait refusal and aborts pending waits when unmounted or ended', async () => {
        const { feature, selection, attempt, surface } = await mountedBrowser('see');
        expect(feature.mountBrowserConditionWatch).toBeTypeOf('function');
        const publish = vi.fn();
        const signalList: AbortSignal[] = [];
        const dispatch = vi.fn<Parameters<typeof feature.bindMountedBrowserTools>[1]>()
            .mockResolvedValueOnce(machineRefusal)
            .mockImplementation(async (_id, _request, context) => {
                signalList.push(context.signal);
                return new Promise<ActionExecuteResult>(() => {});
            });
        function start(signal: AbortSignal) {
            const watch = feature.mountBrowserConditionWatch(publish, error => { throw error; }, signal);
            watch.start(selection, { payload: { locator: '#ready' }, timeoutMs: 1000 }, 'watch', dispatch);
        }
        publish.mockImplementation(() => {});
        const settled = new Promise<void>(resolve => publish.mockImplementation(state => {
            if (state.status === 'unavailable') resolve();
        }));
        start(surface.signal);
        await settled;
        expect(publish).toHaveBeenLastCalledWith({
            kind: 'browser', status: 'unavailable', code: 'permission_denied', cause: machineRefusal,
        });
        start(surface.signal);
        surface.abort();
        expect(signalList[0]?.aborted).toBe(true);
        start(new AbortController().signal);
        attempt.abort();
        expect(signalList[1]?.aborted).toBe(true);
    });
});
