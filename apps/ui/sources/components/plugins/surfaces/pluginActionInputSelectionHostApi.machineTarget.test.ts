import { afterEach, expect, it, vi } from 'vitest';
import type { PluginUiHostApiRequestEnvelopeV1 } from '@happier-dev/protocol/plugins/ui';
import { Modal } from '@/modal';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createPluginActionInputSelectionHostApiHandler } from './pluginActionInputSelectionHostApi';

// Native modal presentation is the system boundary; the host and picker presenter stay real.
vi.mock('@/modal', () => ({ Modal: { show: vi.fn(), hide: vi.fn() } }));
const request: PluginUiHostApiRequestEnvelopeV1 = { version: 1, requestId: 'machine-target', surface: {
    pluginId: 'acme.caller', contributionId: 'action', surfaceId: 'action', placement: 'appSurface',
    platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [],
}, method: 'selectActionInput', payload: { hostAction: { action: 'externalActionTarget', projection: 'machineTarget' } } };
function mount() {
    const controller = new AbortController();
    const lifetime = { scope: { serverId: 'server-a', accountId: 'account-a' },
        isCurrent: () => !controller.signal.aborted, onRetire: () => ({ dispose() {} }) };
    return { controller, handler: createPluginActionInputSelectionHostApiHandler({ host: {
        serverId: 'server-a', machineId: 'mounted-machine', targetPluginId: 'acme.caller',
        accountLifetime: lifetime, signal: controller.signal,
    }, isCurrent: lifetime.isCurrent }) };
}
afterEach(() => vi.restoreAllMocks());

it('returns the canonical picker choice rather than the mounted Machine, without a checkout', async () => {
    const shown = createDeferred<{ serverId: string; onSelect: (choice: {
        serverId: string; machineId: string; machineDisplayName: string | null;
    }) => void }>();
    vi.spyOn(Modal, 'show').mockImplementation(config => { shown.resolve(config.props as Awaited<typeof shown.promise>); return 'machine-picker'; });
    const pending = Promise.resolve(mount().handler(request));
    const props = await Promise.race([shown.promise, pending.then(result => { throw new Error(`Picker did not open: ${JSON.stringify(result)}`); })]);
    expect(props.serverId).toBe('server-a');
    props.onSelect({ serverId: 'server-a', machineId: 'chosen-machine', machineDisplayName: 'Build computer' });
    await expect(pending).resolves.toEqual({ kind: 'machineTarget',
        target: { serverId: 'server-a', machineId: 'chosen-machine' }, machineDisplayName: 'Build computer' });
    expect(Modal.hide).toHaveBeenCalledWith('machine-picker');
});

it('settles picker dismissal as cancellation', async () => {
    const shown = createDeferred<() => void>();
    vi.spyOn(Modal, 'show').mockImplementation(config => { shown.resolve(() => config.onRequestClose?.()); return 'machine-picker'; });
    const pending = Promise.resolve(mount().handler(request));
    (await Promise.race([shown.promise, pending.then(result => { throw new Error(`Picker did not open: ${JSON.stringify(result)}`); })]))();
    await expect(pending).resolves.toEqual({ kind: 'cancelled' });
});

it('closes the picker when the mounted Account retires', async () => {
    const shown = createDeferred<void>();
    vi.spyOn(Modal, 'show').mockImplementation(() => { shown.resolve(); return 'machine-picker'; });
    const mounted = mount();
    const pending = Promise.resolve(mounted.handler(request));
    await Promise.race([shown.promise, pending.then(result => { throw new Error(`Picker did not open: ${JSON.stringify(result)}`); })]);
    mounted.controller.abort();
    await expect(pending).resolves.toMatchObject({ code: 'stale_surface' });
    expect(Modal.hide).toHaveBeenCalledWith('machine-picker');
});
