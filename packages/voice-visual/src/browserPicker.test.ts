import { expect, it, vi } from 'vitest';

import { mountVoiceBrowserPicker } from './browserPicker.js';
import { createVoiceVisualFeature } from './index.js';

function setup() {
    const scope = { accountId: 'requester', serverId: 'home' };
    const attempt = new AbortController();
    const feature = createVoiceVisualFeature({
        attemptId: 'voice', signal: attempt.signal, readAccountScope: () => scope,
        createBrowserViewId: () => 'new-view',
        accountScopesEqual: (a, b) => a?.accountId === b.accountId && a.serverId === b.serverId,
        readBrowserAction: id => id === 'browser.automation.snapshot' ? { id, kind: 'snapshot' } : null,
        mergeSignals: ([first, second]) => ({ signal: second ? AbortSignal.any([first, second]) : first, dispose() {} }),
    });
    const first = { key: 'first', browserSessionId: 'browser', viewId: 'first', navigationGeneration: 1, title: 'First', url: null };
    const second = { ...first, key: 'second', viewId: 'second', title: 'Second' };
    const mount = new AbortController();
    const picker = mountVoiceBrowserPicker(feature, {
        accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
        machineId: 'remote', processingDestination: 'Selected provider',
        listViews: () => [first, second], readView: key => key === first.key ? first : second,
    }, mount.signal)!;
    return { feature, picker, mount };
}

it('only accepts the current mounted disclosure, and unmounting preserves an accepted share', () => {
    const { feature, picker, mount } = setup();
    expect(picker.rows.map(row => row.key)).toEqual(['first', 'second']);
    const first = picker.disclose({ key: 'first', access: 'use' })!;
    const second = picker.disclose({ key: 'second', access: 'see' })!;
    expect(second.disclosure).toMatchObject({ access: 'see', processingDestination: 'Selected provider' });
    expect(first.share()).toBe(false);
    expect(second.share()).toBe(true);
    const cancelled = picker.disclose({ key: 'first', access: 'use' })!;
    picker.cancelDisclosure();
    expect(cancelled.share()).toBe(false);
    const pending = picker.disclose({ key: 'first', access: 'use' })!;
    mount.abort();
    expect(pending.share()).toBe(false);
    expect(feature.readVoiceVisualSelection('voice')).toMatchObject({ target: { viewId: 'second' }, access: 'see' });
});

it('dispatches sessionlessly as the requester and never picks up a later share for the same turn', async () => {
    const { feature, picker } = setup();
    picker.disclose({ key: 'first', access: 'see' })!.share();
    const execute = vi.fn(async () => ({ ok: true as const }));
    const call = { actionId: 'browser.automation.snapshot', actionRequestId: 'request', operands: {},
        selection: feature.readVoiceVisualSelection('voice') };
    const dispatch = (input: typeof call) => feature.executeBrowserAction(input, execute);
    await expect(dispatch(call)).resolves.toEqual({ ok: true });
    expect(execute).toHaveBeenLastCalledWith(call.actionId, expect.objectContaining({ viewId: 'first' }),
        expect.objectContaining({ expectedAccountId: 'requester', defaultSessionId: null }));
    picker.disclose({ key: 'second', access: 'use' })!.share();
    await expect(dispatch(call)).resolves.toMatchObject({ errorCode: 'tool_cancelled' });
    expect(execute).toHaveBeenCalledTimes(1);
});
