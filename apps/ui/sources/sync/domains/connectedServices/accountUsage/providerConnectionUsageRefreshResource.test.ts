import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildProviderAccountUsageRecordId, ProviderAccountUsageSnapshotV1Schema } from '@happier-dev/protocol/connect/account-usage-primitives';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { DaemonProviderUsageRefreshResponseV1Schema, RPC_METHODS, type DaemonProviderUsageRefreshResponseV1 } from '@happier-dev/protocol/rpc';
import { createProviderSettingsAccountHarness, createProviderSettingsHarness,
    installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { renderMountedCurrentUiContext } from '@/dev/testkit/harness/mountedCurrentUiContext';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';

const account = createProviderSettingsAccountHarness();
const rpc = createProviderSettingsHarness();
installProviderSettingsRpcBoundary(rpc);
await loadSyncSingletonForTests();
const { createProviderConnectionUsageRefreshResource, acquireProviderConnectionUsageRefreshResource,
    invalidateProviderConnectionUsage } = await import('./providerConnectionUsageRefreshResource');
const { refreshProviderConnectionUsage } = await import('@/providers/actions/client');
const { handleEphemeralSocketUpdate } = await import('@/sync/engine/socket/socket');

const method = RPC_METHODS.DAEMON_PROVIDERS_USAGE_REFRESH;
const requests = () => rpc.state.requests.filter(request => request.method === method);
const recordKey = { providerId: 'provider', accountSubjectId: 'credential-fingerprint', subjectKind: 'account', quotaScope: 'account' } as const;
const snapshot = ProviderAccountUsageSnapshotV1Schema.parse({
    v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId: 'provider',
    accountSubject: { kind: 'providerSubject', id: 'credential-fingerprint' },
    observedAtMs: 1000, fetchedAtMs: 1000, staleAfterMs: 60_000,
    source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', meters: [],
});
const good = DaemonProviderUsageRefreshResponseV1Schema.parse({
    status: 'success', sources: [{ sourceId: 'credits', status: 'ok', snapshot }],
});

beforeEach(async () => { standardCleanup(); await account.reset(); rpc.reset(); installProviderSettingsRpcBoundary(rpc); });
afterEach(() => { standardCleanup(); vi.useRealTimers(); });

async function setup() {
    const { serverId } = await account.restore({ waivedActions: ['providers.usage.refresh'] });
    let presented = true;
    let current = true;
    const controller = new AbortController();
    const resource = createProviderConnectionUsageRefreshResource({ serverId, accountId: 'account-a', machineId: 'machine-a', connectionId: 'pc_a',
        // The raw client without approval options: a queued approval surfaces as its typed error.
        invoke: request => refreshProviderConnectionUsage(request),
        lifetime: { signal: controller.signal, isCurrent: () => current }, isPresented: () => presented });
    return { serverId, resource, hide: () => { presented = false; }, retire: () => { current = false; } };
}

describe('Provider connection usage data resource', () => {
    it('advances the selected signed-in source date on manual refresh and reuses unchanged meters', async () => {
        const { serverId } = await account.restore({ waivedActions: ['providers.usage.refresh'] });
        const connectedAccountSource = {
            account: { service: { pluginId: 'test.machine', localId: 'identity' }, accountId: 'chosen' },
            purpose: { consumer: { pluginId: 'test.provider', localId: 'gateway' }, purpose: 'models' },
            endpointTemplateId: 'gateway',
            usageSourceId: 'credits',
        } as const;
        const resource = createProviderConnectionUsageRefreshResource({
            serverId, accountId: 'account-a', machineId: 'machine-a', connectionId: 'selected-source', connectedAccountSource,
            invoke: request => refreshProviderConnectionUsage(request), lifetime: { isCurrent: () => true }, isPresented: () => true,
        });
        const now = Date.now();
        const spend = { meterId: 'spend', label: 'Spend', used: 1, limit: null,
            unit: 'usd', utilizationPct: null, resetsAt: null, status: 'ok', confidence: 'exact', details: {} } as const;
        const observation = { ...snapshot, observedAtMs: now, fetchedAtMs: now, meters: [spend] };
        rpc.setResponse(method, { status: 'success', sources: [{ sourceId: 'credits', status: 'ok', snapshot: observation }] });
        const first = await resource.refresh();
        expect(requests()[0]?.payload).toEqual({ machineId: 'machine-a', connectedAccountSource });
        expect(first?.stateBySourceId.credits).toBe('loaded_data');
        const refreshedObservation = { ...observation, observedAtMs: now + 1, fetchedAtMs: now + 1 };
        rpc.setResponse(method, { status: 'success', sources: [{ sourceId: 'credits', status: 'ok', snapshot: refreshedObservation }] });
        resource.invalidate();
        expect(await resource.refresh(true)).toBe(first);
        expect(requests()).toHaveLength(2);

        const refreshed = await resource.refresh();
        expect(refreshed?.snapshotsBySourceId.credits).toMatchObject({ observedAtMs: now + 1, fetchedAtMs: now + 1 });
        expect(refreshed?.snapshotsBySourceId.credits?.meters).toBe(first?.snapshotsBySourceId.credits?.meters);
        expect(resource.getSnapshot().view).toBe(refreshed);
        expect(requests()).toHaveLength(3);

        rpc.setResponse(method, { status: 'success', sources: [{ sourceId: 'credits', status: 'error',
            error: createProviderErrorV1('provider_endpoint_rate_limited') }] });
        const failed = await resource.refresh();
        expect(failed?.snapshotsBySourceId.credits).toBe(refreshed?.snapshotsBySourceId.credits);
        expect(failed?.stateBySourceId.credits).toBe('error_last_known_good');
        expect(requests()).toHaveLength(4);

        rpc.setResponse(method, { status: 'success', sources: [{ sourceId: 'credits', status: 'ok',
            snapshot: { ...refreshedObservation, observedAtMs: now + 2, fetchedAtMs: now + 2, meters: [{ ...spend, used: 2 }] } }] });
        expect((await resource.refresh())?.snapshotsBySourceId.credits?.meters[0]?.used).toBe(2);
        expect(requests()).toHaveLength(5);
        resource.dispose();
    });

    it('retains equal refreshed usage and publishes a real source change once', async () => {
        const { resource } = await setup();
        rpc.setResponse(method, good);
        await resource.refresh();
        const before = resource.getCurrent();
        let publishedView = before;
        let dataPublications = 0;
        const refreshActivity: boolean[] = [];
        const unsubscribe = resource.subscribe(() => {
            refreshActivity.push(resource.getSnapshot().refreshing);
            const next = resource.getCurrent();
            if (next !== publishedView) dataPublications++;
            publishedView = next;
        });

        // The real Action transport opens a new response object on each read.
        rpc.setResponse(method, structuredClone(good));
        await resource.refresh();
        expect(requests()).toHaveLength(2);
        expect(resource.getCurrent()).toBe(before);
        expect(resource.getCurrent()?.snapshotsBySourceId).toBe(before?.snapshotsBySourceId);
        expect(resource.getCurrent()?.stateBySourceId).toBe(before?.stateBySourceId);
        expect(resource.getCurrent()?.snapshotsBySourceId.credits).toBe(before?.snapshotsBySourceId.credits);
        expect(dataPublications).toBe(0);
        expect(refreshActivity).toEqual([true, false]);

        const changed = { ...snapshot, meters: [{ meterId: 'credits', label: 'Credits', used: 1, limit: 10,
            unit: 'count', utilizationPct: 10, remainingPct: 90, resetsAt: null, status: 'ok', confidence: 'exact' }] };
        rpc.setResponse(method, DaemonProviderUsageRefreshResponseV1Schema.parse({
            status: 'success', sources: [{ sourceId: 'credits', status: 'ok', snapshot: changed }],
        }));
        await resource.refresh();
        expect(requests()).toHaveLength(3);
        expect(resource.getCurrent()?.snapshotsBySourceId.credits?.meters[0]?.used).toBe(1);
        expect(resource.getCurrent()?.stateBySourceId.credits).toBe('stale_data');
        expect(dataPublications).toBe(1);
        expect(refreshActivity).toEqual([true, false, true, false]);
        unsubscribe();
        resource.dispose();
    });

    it('shares one read across settings, picker and remounts, and refreshes only an invalidated connection', async () => {
        const { serverId } = await account.restore({ waivedActions: ['providers.usage.refresh'] });
        const controller = new AbortController();
        const input = { serverId, accountId: 'account-a', machineId: 'machine-a', connectionId: 'pc_a', identity: 'declaration/key',
            invoke: (request: Parameters<typeof refreshProviderConnectionUsage>[0]) => refreshProviderConnectionUsage(request),
            lifetime: { signal: controller.signal, isCurrent: () => !controller.signal.aborted } };
        let finish!: (response: DaemonProviderUsageRefreshResponseV1) => void;
        rpc.intercept(method, () => new Promise(resolve => { finish = resolve; }));
        const settings = acquireProviderConnectionUsageRefreshResource(input);
        const picker = acquireProviderConnectionUsageRefreshResource(input);
        expect(picker.resource).toBe(settings.resource);
        await waitForHomeGovernance(() => expect(requests()).toHaveLength(1));
        settings.release();
        finish(good);
        await waitForHomeGovernance(() => expect(picker.resource.getCurrent()?.snapshotsBySourceId.credits).toEqual(snapshot));
        invalidateProviderConnectionUsage({ serverId, accountId: 'account-a', connectionId: 'pc_other', machineId: 'machine-a' });
        expect(requests()).toHaveLength(1);
        const push = (sourceServerId: string, providerConnectionId: string, machineId = 'machine-a', shouldContinue = () => true,
            sourceAccountId = 'account-a') => handleEphemeralSocketUpdate({
            sourceServerId, sourceAccountId, shouldContinue, update: { type: 'usage', id: 'session-a', key: 'agent:model', tokens: {}, cost: {}, timestamp: 1000,
                providerConnectionId, machineId }, addActivityUpdate() {}, addMachineActivityUpdate() {}, getSessionEncryption: () => null,
            getSession: () => undefined, applyMessages() {},
        });
        await push(serverId, 'pc_other');
        await push(serverId, 'pc_a', 'other-machine');
        await push('other-home', 'pc_a');
        await push(serverId, 'pc_a', 'machine-a', () => false);
        await push(serverId, 'pc_a', 'machine-a', () => true, 'retired-account');
        expect(requests()).toHaveLength(1);
        await push(serverId, 'pc_a');
        await waitForHomeGovernance(() => expect(requests()).toHaveLength(2));
        const updated = { ...snapshot, observedAtMs: 2000, fetchedAtMs: 2000 };
        finish({ status: 'success', sources: [{ sourceId: 'credits', status: 'ok', snapshot: updated }] });
        await waitForHomeGovernance(() => expect(picker.resource.getSnapshot().refreshing).toBe(false));
        expect(picker.resource.getCurrent()?.snapshotsBySourceId.credits).toEqual(updated);
        const settled = picker.resource.getSnapshot();
        const onUpdate = vi.fn();
        const unsubscribe = picker.resource.subscribe(onUpdate);
        picker.release();
        expect(picker.resource.getCurrent()?.snapshotsBySourceId.credits).toEqual(updated);
        expect(picker.resource.getSnapshot()).toBe(settled);
        expect(onUpdate).not.toHaveBeenCalled();
        unsubscribe();
        const reopened = acquireProviderConnectionUsageRefreshResource(input);
        expect(reopened.resource).toBe(picker.resource);
        expect(requests()).toHaveLength(2);
        reopened.release();
        invalidateProviderConnectionUsage({ serverId, accountId: 'account-a', connectionId: 'pc_a', machineId: 'machine-a' });
        expect(requests()).toHaveLength(2);
        const changed = acquireProviderConnectionUsageRefreshResource(input);
        await waitForHomeGovernance(() => expect(requests()).toHaveLength(3));
        finish(good);
        await waitForHomeGovernance(() => expect(changed.resource.getSnapshot().refreshing).toBe(false));
        changed.release();
        controller.abort();
        expect(changed.resource.getCurrent()).toBeNull();
    });

    it('refreshes the Account balance and the spending Machine on a matching usage push', async () => {
        const { serverId } = await account.restore();
        const controller = new AbortController();
        const spent = { ...snapshot, observedAtMs: 2000, fetchedAtMs: 2000 };
        let response = good;
        const invoke = vi.fn(async (_request: Parameters<typeof refreshProviderConnectionUsage>[0]) => response);
        const input = {
            serverId, accountId: 'account-a', connectionId: 'pc_a', identity: 'declaration/key', invoke,
            lifetime: { signal: controller.signal, isCurrent: () => !controller.signal.aborted },
        };
        const balances = [null, 'machine-a', 'machine-b'].map(machineId =>
            acquireProviderConnectionUsageRefreshResource({ ...input, machineId }));
        const push = (providerConnectionId: string) => handleEphemeralSocketUpdate({
            sourceServerId: serverId, sourceAccountId: 'account-a', shouldContinue: () => true,
            update: { type: 'usage', id: 'session-a', key: 'agent:model', tokens: {}, cost: {}, timestamp: 2000,
                providerConnectionId, machineId: 'machine-a' }, addActivityUpdate() {}, addMachineActivityUpdate() {},
            getSessionEncryption: () => null, getSession: () => undefined, applyMessages() {},
        });
        try {
            await waitForHomeGovernance(() => {
                for (const balance of balances) {
                    expect(balance.resource.getCurrent()?.snapshotsBySourceId.credits).toEqual(snapshot);
                }
            });
            invoke.mockClear();
            response = { status: 'success', sources: [{ sourceId: 'credits', status: 'ok', snapshot: spent }] };

            await push('pc_other');
            expect(invoke).not.toHaveBeenCalled();
            await push('pc_a');
            await waitForHomeGovernance(() => {
                expect(balances.map(balance => balance.resource.getCurrent()?.snapshotsBySourceId.credits))
                    .toEqual([spent, spent, snapshot]);
            });
            expect(invoke.mock.calls.map(([request]) => 'machineId' in request ? request.machineId : request.scope))
                .toEqual(['account', 'machine-a']);
        } finally {
            for (const balance of balances) balance.release();
            controller.abort();
        }
    });

    it('retires shared protected facts and pending results when the credential authority changes', async () => {
        const { serverId } = await account.restore({ waivedActions: ['providers.usage.refresh'] });
        const controller = new AbortController();
        const input = { serverId, accountId: 'account-a', machineId: 'machine-a', connectionId: 'pc_a', identity: 'old-key',
            invoke: (request: Parameters<typeof refreshProviderConnectionUsage>[0]) => refreshProviderConnectionUsage(request),
            lifetime: { signal: controller.signal, isCurrent: () => true } };
        rpc.setResponse(method, good);
        const old = acquireProviderConnectionUsageRefreshResource(input);
        await waitForHomeGovernance(() => expect(old.resource.getCurrent()?.snapshotsBySourceId.credits).toEqual(snapshot));
        const finishes: ((response: DaemonProviderUsageRefreshResponseV1) => void)[] = [];
        rpc.intercept(method, () => new Promise(resolve => { finishes.push(resolve); }));
        const oldPending = old.resource.refresh();
        await waitForHomeGovernance(() => expect(finishes).toHaveLength(1));
        const next = acquireProviderConnectionUsageRefreshResource({ ...input, identity: 'new-key' });
        expect(old.resource.getCurrent()).toBeNull();
        expect(next.resource.getCurrent()).toBeNull();
        finishes[0]!(good);
        await expect(oldPending).resolves.toBeNull();
        await waitForHomeGovernance(() => expect(finishes).toHaveLength(2));
        old.release(); next.release();
        finishes[1]!(good);
    });
    it('keeps admitted last-good facts while the canonical Action awaits user approval', async () => {
        const { resource, serverId } = await setup();
        rpc.setResponse(method, good);
        await resource.refresh();
        const before = resource.getCurrent();
        await account.home.requireUiApproval(serverId, 'providers.usage.refresh');
        const screen = await renderMountedCurrentUiContext(null, { withModalProvider: true });
        try {
            const pending = resource.refresh();
            void pending.catch(() => {});
            const control = await waitForHomeGovernance(() => {
                const button = screen.findByTestId('actions.confirmation-review.decision-approve')
                    ?? screen.findByTestId('web-modal-confirm');
                expect(button).toBeTruthy();
                return button!;
            });
            expect(resource.getCurrent()).toBe(before);
            expect(requests()).toHaveLength(1);
            await screen.pressByTestIdAsync(control.props.testID);
            await expect(pending).resolves.toBe(before);
            expect(resource.getCurrent()).toBe(before);
            expect(requests()).toHaveLength(2);
        } finally {
            resource.dispose();
            await screen.unmount();
        }
    });
    it('does no hidden work, shares concurrent explicit refreshes through the Action and stays idle after settlement', async () => {
        const hidden = await setup();
        hidden.hide();
        await expect(hidden.resource.refresh()).resolves.toBeNull();
        expect(requests()).toHaveLength(0);
        hidden.resource.dispose();
        const shown = await setup();
        let finish!: (response: DaemonProviderUsageRefreshResponseV1) => void;
        rpc.intercept(method, () => new Promise(resolve => { finish = resolve; }));
        const first = shown.resource.refresh();
        expect(shown.resource.refresh()).toBe(first);
        await waitForHomeGovernance(() => expect(requests()).toHaveLength(1));
        finish(good);
        const view = await first;
        expect(view?.snapshotsBySourceId.credits).toEqual(snapshot);
        expect(view?.result).toEqual(good);
        vi.useFakeTimers();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(requests()).toHaveLength(1);
        expect(vi.getTimerCount()).toBe(0);
        shown.resource.dispose();
    });

    it('retains only admitted last-good source facts for upstream failures and removes missing or unauthorized sources', async () => {
        const { resource } = await setup();
        rpc.setResponse(method, good);
        await resource.refresh();
        const error = createProviderErrorV1('provider_endpoint_rate_limited');
        rpc.setResponse(method, { status: 'success', sources: [{ sourceId: 'credits', status: 'error', error }] });
        expect(await resource.refresh()).toMatchObject({ result: { sources: [{ status: 'error', error }] },
            snapshotsBySourceId: { credits: snapshot }, stateBySourceId: { credits: 'error_last_known_good' } });
        rpc.setResponse(method, { status: 'error', error: createProviderErrorV1('provider_endpoint_unreachable') });
        expect(await resource.refresh()).toMatchObject({ result: { status: 'error' },
            snapshotsBySourceId: { credits: snapshot }, stateBySourceId: { credits: 'error_last_known_good' } });
        rpc.setResponse(method, { status: 'success', sources: [{ sourceId: 'credits', status: 'not_configured' }] });
        expect((await resource.refresh())?.snapshotsBySourceId).toEqual({});
        rpc.setResponse(method, good);
        await resource.refresh();
        rpc.setResponse(method, { status: 'success', sources: [{ sourceId: 'credits', status: 'error',
            error: createProviderErrorV1('provider_secret_missing') }] });
        expect((await resource.refresh())?.snapshotsBySourceId).toEqual({});
        rpc.setResponse(method, good);
        await resource.refresh();
        rpc.setResponse(method, { status: 'error', error: createProviderErrorV1('provider_authorization_changed') });
        expect((await resource.refresh())?.snapshotsBySourceId).toEqual({});
        resource.dispose();
    });

    it.each(['dispose', 'retire'] as const)('drops completed and pending protected facts after %s', async ending => {
        const { resource, retire } = await setup();
        rpc.setResponse(method, good);
        await resource.refresh();
        let finish!: (response: DaemonProviderUsageRefreshResponseV1) => void;
        rpc.intercept(method, () => new Promise(resolve => { finish = resolve; }));
        const pending = resource.refresh();
        await waitForHomeGovernance(() => expect(requests()).toHaveLength(2));
        if (ending === 'dispose') resource.dispose();
        else retire();
        expect(resource.getCurrent()).toBeNull();
        finish(good);
        await expect(pending).resolves.toBeNull();
        await expect(resource.refresh()).resolves.toBeNull();
        expect(requests()).toHaveLength(2);
        resource.dispose();
    });
});
