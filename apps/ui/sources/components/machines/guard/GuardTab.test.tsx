import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mergeMachineGuardPolicyV1 } from '@happier-dev/protocol/machines/guard/guardPolicyV1';
import { MachineResourcesPolicyPatchV1Schema, MachineResourcesPolicyV1Schema } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import { MachineGuardActivityRowV1Schema, type MachineGuardActivityRowV1 } from '@happier-dev/protocol/machines/guard/activityV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RPC_ERROR_CODES, RPC_ERROR_MESSAGES, createRpcCallError, readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';

import { createDeferred, renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { createMachineGuardViewFixture } from '@/sync/domains/machines/guard/guardViewFixtures';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

vi.mock('socket.io-client', async (importOriginal) => (
    await import('@/dev/testkit/harness/sessionOpsNetworkBoundary')
).createSessionOpsSocketIoClientBoundary(importOriginal));
// Only the Home's HTTP and socket are replaced; routing, credentials, Actions, the guard and policy stores and the tab run for real.
const network = await installSessionOpsNetworkBoundary();
// Resolve the real Action executor before timing UI writes on a cold transform cache.
await import('@/sync/ops/actions/defaultActionExecutor');
const { machineGuardStore } = await import('@/sync/domains/machines/guard/machineGuardStore');
const { storage } = await import('@/sync/domains/state/storageStore');
const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
const { resetScopedMachineTransportCacheForTests } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool');
const { GuardTab } = await import('./GuardTab');
const { Modal } = await import('@/modal');
const { GuardBarAccessory } = await import('./GuardBarAccessory');
const { MachineFreshnessChip } = await import('@/components/machines/page/MachineFreshnessChip');

const GiB = 1024 ** 3;

function MachinePagePresentation({ children }: React.PropsWithChildren) {
    return <ListPresentationProvider value="page">{children}</ListPresentationProvider>;
}

const savedIdlePolicy = MachineResourcesPolicyV1Schema.parse({
    v: 1, guard: { idleSessions: { enabled: false, afterMs: 7_200_000 } },
});
const VIEW = createMachineGuardViewFixture({
    policy: savedIdlePolicy.guard,
    ladder: {
        steps: [
            { rung: 'browsers', enabled: true, status: 'next', freesAboutBytes: 2.3 * GiB,
                candidates: [{ ref: 'browser-1', kind: 'browser', label: 'Browser sidecar', qualifier: '2 tabs · idle 41 min', footprintBytes: 2.3 * GiB }] },
            { rung: 'devServers', enabled: true, status: 'skip', freesAboutBytes: 0, candidates: [] },
            { rung: 'idleSessions', enabled: false, status: 'off', freesAboutBytes: 0, candidates: [] },
        ],
        excluded: [],
        summary: { candidatesBytes: 2.3 * GiB, inUseBytes: 57 * GiB, workingBytes: 9 * GiB, workingSessions: 3, notHappiersBytes: 47 * GiB, leftAloneSessions: 0 },
    },
    idle: [{ sessionRef: 's-1', title: 'Tidy fixtures', agentId: 'claude', status: 'not_yet', idleMs: 3 * 3_600_000 }],
    leftBehind: { count: 2, footprintBytes: 1.1 * GiB },
});

function machine(overrides: Partial<Machine> = {}): Machine {
    return createMachineFixture({ id: 'machine', activeAt: Date.now(), storageMode: 'plain', isShared: false,
        metadata: { host: 'studio-mac', platform: 'darwin', happyCliVersion: '0.3.0', happyHomeDir: '/Users/leeroy/.happier', homeDir: '/Users/leeroy', resourcesPolicyV1: savedIdlePolicy },
        access: { role: 'manage', custodian: { accountId: 'owner', displayName: 'Owner' }, resourceMode: 'plain', accessState: 'ready' },
        daemonState: { resources: { v: 1, vitals: { state: 'reporting' },
            host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 }, attention: { level: 'calm', reasons: [] } } },
        ...overrides });
}

async function mount(options: Readonly<{ params?: React.ComponentProps<typeof GuardTab>['params']; overrides?: Partial<Machine>; barAccessoryShown?: boolean;
    rpc?: (method: string, payload: Record<string, unknown>) => unknown }> = {}) {
    const { id: serverId } = await network.addHome(`https://guard-tab-${Math.random().toString(36).slice(2)}.test`, 'owner',
        { serverIdentityId: 'srv_guard_tab' });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine(options.overrides)]);
    const answer = async (method: string, payload: Record<string, unknown>): Promise<unknown> => {
        // A no-cursor watch supplies the finite baseline and its revision together.
        if (method === RPC_METHODS.DAEMON_GUARD_ACTIVITY_WATCH && payload.since === undefined) {
            const list = await options.rpc?.(RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST, payload)
                ?? { entries: [], counts: { stopped: 0, cleanedUp: 0, needsLook: 0, others: 0 }, asOf: Date.now() };
            return { changed: true, since: 0, list };
        }
        if (method === RPC_METHODS.DAEMON_GUARD_WATCH && payload.since === undefined) {
            const view = await options.rpc?.(RPC_METHODS.MACHINES_GUARD_GET, payload) ?? guardAnswer.current;
            return { changed: true, since: 0, view };
        }
        const answered = options.rpc?.(method, payload);
        if (answered !== undefined) return answered;
        if (method === RPC_METHODS.DAEMON_GUARD_WATCH || method === RPC_METHODS.DAEMON_GUARD_ACTIVITY_WATCH) return new Promise(() => {});
        if (method === RPC_METHODS.MACHINES_GUARD_GET) return guardAnswer.current;
        if (method === RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST) return { entries: [], counts: { stopped: 0, cleanedUp: 0, needsLook: 0, others: 0 }, asOf: Date.now() };
        throw new Error(`unexpected ${method}`);
    };
    network.setRpcAckResponder(async ({ method, payload }) => {
        try {
            return { ok: true, result: await answer(method, payload as Record<string, unknown>) };
        } catch (error) {
            const errorCode = readRpcErrorCode(error);
            return { ok: false, error: error instanceof Error ? error.message : String(error), ...(errorCode ? { errorCode } : {}) };
        }
    });
    const setParams = vi.fn();
    const screen = await renderScreen(<GuardTab serverId={serverId} machineId="machine" machineName="studio-mac" online
        params={options.params ?? { id: 'guard' }} setParams={setParams} barAccessoryShown={options.barAccessoryShown} />, { wrapper: MachinePagePresentation });
    return { screen, setParams, serverId };
}

function startAgainReceipt(id: string): MachineGuardActivityRowV1 {
    return { v: 1, id, at: Date.now() - 120_000, kind: 'stopped_service', rule: 'memory_guard', outcome: 'done',
        subject: { kind: 'service', label: 'vite' }, attribution: { kind: 'unknown' },
        wayBack: [{ label: 'start_again', actionId: 'localServices.launcher.start', input: {} }] } as MachineGuardActivityRowV1;
}

/** What the machine's Guard read answers by default; a test may change it before reading again. */
const guardAnswer: { current: typeof VIEW } = { current: VIEW };
const before = storage.getState();
function policyControl(screen: Awaited<ReturnType<typeof mount>>['screen'], testID: string) {
    const control = screen.root.findAll(node => node.props.testID === testID && Array.isArray(node.props.items)
        && typeof node.props.onSelect === 'function')[0];
    if (!control) throw new Error(`Policy select unavailable: ${testID}`);
    return control;
}
async function closeHome() {
    machineGuardStore.reset();
    await serverScopedRpcSocketPool.stopAll();
    serverScopedRpcSocketPool.resetForTests();
    resetScopedMachineTransportCacheForTests();
}
beforeEach(() => { network.resetRequests(); guardAnswer.current = VIEW; });
afterEach(async () => { standardCleanup(); await closeHome(); storage.setState(before); });
afterAll(() => network.dispose());

describe('GuardTab', () => {
    it('opens the managed machine’s retention controls from its Guard view', async () => {
        const { screen, setParams } = await mount({
            rpc: method => method === RPC_METHODS.MACHINES_GUARD_GET
                ? { ...VIEW, managed: { retentionRef: 'managed-machine' } } : undefined,
        });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-guard-managed-retention')).not.toBeNull()); });
        await act(async () => screen.pressByTestId('machine-guard-managed-retention'));
        expect(setParams).toHaveBeenCalledWith({ id: 'overview' });
    });

    it('shows only the system memory guards reported by the Machine', async () => {
        guardAnswer.current = createMachineGuardViewFixture({ ...VIEW, otherMemoryGuards: ['systemd-oomd'] });
        const { screen } = await mount({ overrides: { metadata: { ...machine().metadata!, platform: 'linux' } } });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-guard-candidate-browser-1')).not.toBeNull()); });
        expect(screen.getTextContent()).toContain('systemd-oomd');
        expect(screen.getTextContent()).not.toContain('earlyoom');
    });

    it('presents untitled Session ladder and idle rows using the canonical localized fallback', async () => {
        guardAnswer.current = createMachineGuardViewFixture({ ...VIEW,
            policy: { ...VIEW.policy, idleSessions: { ...VIEW.policy.idleSessions, enabled: true } },
            idle: [{ ...VIEW.idle[0]!, title: null }],
            ladder: { ...VIEW.ladder, steps: VIEW.ladder.steps.map(step => step.rung === 'idleSessions'
                ? { ...step, enabled: true, status: 'next' as const, freesAboutBytes: GiB,
                    candidates: [{ ref: 'untitled-session', kind: 'session' as const, label: null, qualifier: 'idle', footprintBytes: GiB }] }
                : step) },
        });
        const { screen } = await mount({ overrides: { metadata: { ...machine().metadata!,
            resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, guard: { idleSessions: { enabled: true } } }),
        } } });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-guard-candidate-untitled-session')).not.toBeNull()); });
        expect(screen.getTextContent().split(t('session.untitled')).length - 1).toBe(2);
        expect(screen.getTextContent()).not.toContain('3f9a0c21');
    });
    it('says once that nothing automatic has happened, without a zeroed summary or empty filters, and leads back to the rules', async () => {
        const { screen, setParams } = await mount({ params: { id: 'guard', page: 'activity' } });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-activity-nothing-yet')).not.toBeNull()); });
        expect(screen.getTextContent()).toContain(t('machineGuard.activity.emptyTitle.7d', { machine: 'studio-mac' }));
        expect(screen.findByTestId('machine-activity-summary')).toBeNull();
        expect(screen.findByTestId('machine-activity-filter:all')).toBeNull();
        expect(screen.findByTestId('machine-activity-earlier')).not.toBeNull();
        await act(async () => screen.pressByTestId('machine-activity-review-rules'));
        expect(setParams).toHaveBeenCalledWith({ id: 'guard' });
    });

    it('opens older Activity when the last seven days are empty', async () => {
        const receipt: MachineGuardActivityRowV1 = {
            v: 1, id: 'older-receipt', at: Date.now() - 8 * 86_400_000, kind: 'housekeeping',
            rule: 'housekeeping', outcome: 'done', attribution: { kind: 'unknown' },
        };
        const { screen, setParams, serverId } = await mount({ rpc: (method, payload) => {
            if (method !== RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST) return undefined;
            const earlier = payload.range === '30d';
            return { entries: earlier ? [receipt] : [],
                counts: { stopped: 0, cleanedUp: earlier ? 1 : 0, needsLook: 0, others: 0 }, asOf: Date.now() };
        } });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-guard-activity-empty')).not.toBeNull()); });
        expect(screen.findByTestId('machine-guard-all-activity')).not.toBeNull();
        expect(screen.getTextContent()).toContain(t('machineGuard.activity.emptyTitle.7d', { machine: 'studio-mac' }));
        await screen.pressByTestIdAsync('machine-guard-all-activity');
        expect(setParams).toHaveBeenCalledWith({ id: 'guard', page: 'activity' });
        await screen.update(<GuardTab serverId={serverId} machineId="machine" machineName="studio-mac" online
            params={{ id: 'guard', page: 'activity' }} setParams={setParams} />);
        await screen.pressByTestIdAsync('machine-activity-earlier');
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-activity-older-receipt')).not.toBeNull()); });
    });

    it('previews the same Activity receipts as the detail page when today has no entries', async () => {
        const yesterday = Date.now() - 86_400_000;
        const entries: MachineGuardActivityRowV1[] = Array.from({ length: 30 }, (_, index) => ({
            v: 1, id: `receipt-${index}`, at: yesterday - index * 1000,
            kind: index === 0 ? 'housekeeping' : index === 1 ? 'closed_terminal' : 'stop_failed',
            rule: index === 0 ? 'housekeeping' : index === 1 ? 'idle_terminals' : 'memory_guard',
            outcome: index < 2 ? 'done' : 'failed', attribution: { kind: 'unknown' },
        }));
        const { screen, setParams, serverId } = await mount({ rpc: (method, payload) => {
            if (method !== RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST) return undefined;
            const selected = payload.range === '7d' && payload.filter === 'all' ? entries : [];
            return { entries: selected, counts: { stopped: 1, cleanedUp: 1, needsLook: 28, others: 0 }, asOf: Date.now() };
        } });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-activity-receipt-0')).not.toBeNull()); });
        expect(screen.findByTestId('machine-guard-all-activity')).not.toBeNull();
        expect(screen.findByTestId('machine-guard-activity-empty')).toBeNull();
        for (const entry of entries.slice(0, 3)) expect(screen.findByTestId(`machine-activity-${entry.id}`)).not.toBeNull();
        expect(screen.findByTestId('machine-activity-receipt-3')).toBeNull();
        const key = { serverId: 'srv_guard_tab', expectedAccountId: 'owner', machineId: 'machine', range: '7d' as const, filter: 'all' as const };
        const preview = machineGuardStore.getActivity(key).list;
        expect(preview?.entries).toEqual(entries);
        await act(async () => screen.pressByTestId('machine-guard-all-activity'));
        expect(setParams).toHaveBeenCalledWith({ id: 'guard', page: 'activity' });
        await screen.update(<GuardTab serverId={serverId} machineId="machine" machineName="studio-mac" online
            params={{ id: 'guard', page: 'activity' }} setParams={setParams} />);
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-activity-receipt-29')).not.toBeNull()); });
        // Both surfaces read the same store query, including receipts outside the Guard view's today window.
        expect(machineGuardStore.getActivity(key).list?.entries).toEqual(preview?.entries);
    });

    it('uses the Activity read state even when the Guard view is ready, retaining receipts across a failed refresh', async () => {
        const first = createDeferred<unknown>();
        const entry: MachineGuardActivityRowV1 = { v: 1, id: 'held-preview', at: Date.now(), kind: 'housekeeping',
            rule: 'housekeeping', outcome: 'done', attribution: { kind: 'unknown' } };
        let reads = 0;
        const { screen } = await mount({ rpc: method => {
            if (method !== RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST) return undefined;
            if (++reads === 1) return first.promise;
            if (reads === 3) throw new Error('Activity unavailable');
            return { entries: [entry], counts: { stopped: 0, cleanedUp: 1, needsLook: 0, others: 0 }, asOf: Date.now() };
        } });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-guard-live')).not.toBeNull()); });
        expect(screen.findByTestId('machine-guard-activity-loading')).not.toBeNull();
        expect(screen.findByTestId('machine-guard-activity-empty')).toBeNull();
        await act(async () => first.reject(new Error('Activity unavailable')));
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-guard-activity-error')).not.toBeNull()); });
        const key = { serverId: 'srv_guard_tab', expectedAccountId: 'owner', machineId: 'machine', range: '7d' as const, filter: 'all' as const };
        await act(async () => machineGuardStore.retryActivity(key));
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-activity-held-preview')).not.toBeNull()); });
        await act(async () => machineGuardStore.retryActivity(key));
        await act(async () => { await vi.waitFor(() => expect(machineGuardStore.getActivity(key).status).toBe('error')); });
        expect(screen.findByTestId('machine-activity-held-preview')).not.toBeNull();
        expect(screen.findByTestId('machine-guard-all-activity')).not.toBeNull();
        expect(screen.findByTestId('machine-guard-activity-empty')).toBeNull();
    });

    it('accepts Custom values across the policy units and returns failed tool saves to their saved truth', async () => {
        const writes: unknown[] = [];
        const { screen } = await mount({ rpc: (method, payload) => {
            if (method !== RPC_METHODS.MACHINES_RESOURCES_POLICY_SET) return undefined;
            writes.push(payload.patch);
            return { status: 'conflict', policy: MachineResourcesPolicyV1Schema.parse({ v: 1 }), revision: writes.length + 1 };
        } });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-guard-tool-idle-select')).not.toBeNull()); });
        const prompt = vi.spyOn(Modal, 'prompt').mockResolvedValueOnce('5000').mockResolvedValueOnce('1.001 s').mockResolvedValueOnce('12');
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        try {
            await act(async () => { policyControl(screen, 'machine-guard-tool-idle-select').props.onSelect('custom'); });
            await act(async () => { await vi.waitFor(() => expect(alert).toHaveBeenCalled()); });
            expect(writes).toHaveLength(0);
            await act(async () => { policyControl(screen, 'machine-guard-tool-idle-select').props.onSelect('custom'); });
            await act(async () => { await vi.waitFor(() => expect(writes).toHaveLength(1)); });
            expect(writes[0]).toEqual({ processes: { toolIdleCloseMs: 1001 } });
            expect(policyControl(screen, 'machine-guard-tool-idle-select').props.selectedId).toBe('300000');
            expect(screen.getTextContent()).toContain(t('machineGuard.saveFailed', { machine: 'studio-mac' }));
            await act(async () => { policyControl(screen, 'machine-guard-browser-limit-select').props.onSelect('custom'); });
            await act(async () => { await vi.waitFor(() => expect(writes).toHaveLength(2)); });
            expect(writes[1]).toEqual({ processes: { browserMaxConcurrent: 12 } });
        } finally { prompt.mockRestore(); alert.mockRestore(); }
    });
    it('saves tool idle close and browser concurrency through the sole resources policy Action', async () => {
        const writes: unknown[] = [];
        const { screen } = await mount({ rpc: (method, payload) => {
            if (method !== RPC_METHODS.MACHINES_RESOURCES_POLICY_SET) return undefined;
            writes.push(payload.patch);
            return { status: 'applied', policy: MachineResourcesPolicyV1Schema.parse({ v: 1, ...payload.patch as object }), revision: writes.length + 1 };
        } });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-guard-tool-idle-select')).not.toBeNull()); });
        await act(async () => { policyControl(screen, 'machine-guard-tool-idle-select').props.onSelect('600000'); });
        await act(async () => { await vi.waitFor(() => expect(writes).toHaveLength(1)); });
        expect(writes[0]).toEqual({ processes: { toolIdleCloseMs: 600000 } });
        await act(async () => { policyControl(screen, 'machine-guard-browser-limit-select').props.onSelect('4'); });
        await act(async () => { await vi.waitFor(() => expect(writes).toHaveLength(2)); });
        expect(writes[1]).toEqual({ processes: { browserMaxConcurrent: 4 } });
        await act(async () => { policyControl(screen, 'machine-guard-browser-limit-select').props.onSelect('null'); });
        await act(async () => { await vi.waitFor(() => expect(writes).toHaveLength(3)); });
        expect(writes[2]).toEqual({ processes: { browserMaxConcurrent: null } });
    });
    it('configures warm Session hosts on the Machine through the resources Action', async () => {
        const writes: unknown[] = [];
        const { screen } = await mount({ rpc: (method, payload) => {
            if (method !== RPC_METHODS.MACHINES_RESOURCES_POLICY_SET) return undefined;
            writes.push(payload.patch);
            return { status: 'applied', policy: MachineResourcesPolicyV1Schema.parse({ v: 1, ...payload.patch as object }), revision: writes.length + 1 };
        } });
        const select = () => policyControl(screen, 'machine-guard-warm-session-host-select');
        await act(async () => { await vi.waitFor(() => expect(select().props.selectedId).toBe('null')); });
        expect(screen.getTextContent()).toContain('224');
        for (const [choice, saved] of [['true', true], ['false', false], ['null', null]] as const) {
            await act(async () => { select().props.onSelect(choice); });
            await act(async () => { await vi.waitFor(() => expect(select().props.selectedId).toBe(choice)); });
            expect(writes.at(-1)).toEqual({ processes: { warmSessionHost: saved } });
        }
    });
    it('keeps feedback on both rows when two queued local saves encounter genuine external conflicts', async () => {
        let writes = 0;
        const { screen } = await mount({ rpc: method => {
            if (method !== RPC_METHODS.MACHINES_RESOURCES_POLICY_SET) return undefined;
            writes += 1;
            return { status: 'conflict', policy: savedIdlePolicy, revision: writes + 1 };
        } });
        await act(async () => {
            screen.findByTestId('machine-guard-memory-switch')!.props.onValueChange(true);
            screen.findByTestId('machine-guard-idle-switch')!.props.onValueChange(true);
            await vi.waitFor(() => expect(writes).toBe(2));
        });
        const failure = t('machineGuard.saveFailed', { machine: 'studio-mac' });
        await act(async () => { await vi.waitFor(() => expect(screen.getTextContent().split(failure).length - 1).toBeGreaterThanOrEqual(2)); });
        expect(screen.findByTestId('machine-guard-memory-switch')?.props.value).toBe(false);
        expect(screen.findByTestId('machine-guard-idle-switch')?.props.value).toBe(false);
    });

    it.each([false, true])('uses the selected Activity query as freshness and keeps its receipts through failure and recovery (bar=%s)', async barAccessoryShown => {
        const entry: MachineGuardActivityRowV1 = { v: 1, id: 'activity-retained', at: 1000, kind: 'stopped_session', rule: 'idle_sessions',
            subject: { kind: 'session', sessionId: 's-1', title: 'Retained receipt' }, outcome: 'done', attribution: { kind: 'unknown' } };
        let fail = false;
        let asOf = 2000;
        const { screen } = await mount({ barAccessoryShown, params: { id: 'guard', page: 'activity' }, rpc: method => {
            if (method !== RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST) return undefined;
            if (fail) throw new Error('Activity read failed');
            return { entries: [entry], counts: { stopped: 1, cleanedUp: 0, needsLook: 0, others: 0 }, asOf };
        } });
        const freshness = () => screen.root.findAllByType(MachineFreshnessChip)[0]?.props.freshness;
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-activity-activity-retained')).not.toBeNull()); });
        expect(freshness()).toMatchObject({ kind: 'live' });
        for (const filter of ['all', 'stopped'] as const) {
            if (filter !== 'all') {
                await act(async () => screen.pressByTestId('machine-activity-filter:stopped'));
                await act(async () => { await vi.waitFor(() => expect(freshness()).toMatchObject({ kind: 'live' })); });
            }
            fail = true;
            // Every filter reads the page's one whole-range query.
            await act(async () => machineGuardStore.retryActivity({ serverId: 'srv_guard_tab', expectedAccountId: 'owner', machineId: 'machine', range: '7d', filter: 'all' }));
            await act(async () => { await vi.waitFor(() => expect(freshness()).toMatchObject({ kind: 'stale', at: asOf })); });
            expect(screen.findByTestId('machine-activity-activity-retained')).not.toBeNull();
            fail = false; asOf += 1000;
            await act(async () => screen.pressByTestId('machine-vitals-retry'));
            await act(async () => { await vi.waitFor(() => expect(freshness()).toMatchObject({ kind: 'live' })); });
        }
    });

    it('switches Activity filters while keeping one live query and the whole-range summary', async () => {
        const stopped: MachineGuardActivityRowV1 = { v: 1, id: 'filtered-stop', at: 1000, kind: 'stopped_session', rule: 'idle_sessions',
            subject: { kind: 'session', sessionId: 'stopped', title: 'Closed session' }, outcome: 'done', attribution: { kind: 'unknown' } };
        const cleaned: MachineGuardActivityRowV1 = { v: 1, id: 'filtered-cleanup', at: 1001, kind: 'trash_moved', rule: 'housekeeping',
            subject: { kind: 'trash', items: 1 }, inTrashBytes: GiB, outcome: 'done', attribution: { kind: 'unknown' } };
        const queries: unknown[] = [];
        const { screen } = await mount({ params: { id: 'guard', page: 'activity' }, rpc: (method, payload) => {
            if (method !== RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST) return undefined;
            queries.push(payload.filter);
            return { entries: payload.filter === 'stopped' ? [stopped] : [cleaned, stopped],
                counts: { stopped: 1, cleanedUp: 1, needsLook: 0, others: 0 }, asOf: 2000 };
        } });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-activity-filtered-cleanup')).not.toBeNull()); });
        const summary = screen.findByTestId('machine-activity-summary');
        expect(summary).not.toBeNull();
        await act(async () => screen.pressByTestId('machine-activity-filter:stopped'));
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-activity-filtered-cleanup')).toBeNull()); });
        expect(screen.findByTestId('machine-activity-filtered-stop')).not.toBeNull();
        expect(screen.findByTestId('machine-activity-summary')).not.toBeNull();
        expect(queries).toEqual(['all']);
    });

    it('shows a Kept running receipt when it is the only Activity in the range', async () => {
        const kept: MachineGuardActivityRowV1 = { v: 1, id: 'terminal-kept', at: 1000, kind: 'kept_running', rule: 'idle_terminals',
            subject: { kind: 'terminal', terminalKey: 'build', label: 'Build', idleMs: 120_000 }, outcome: 'done', attribution: { kind: 'unknown' } };
        const { screen } = await mount({ params: { id: 'guard', page: 'activity' }, rpc: method => {
            if (method !== RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST) return undefined;
            return { entries: [kept], counts: { stopped: 0, cleanedUp: 0, needsLook: 0, others: 0 }, asOf: 2000 };
        } });
        const key = { machineId: 'machine', serverId: 'srv_guard_tab', expectedAccountId: 'owner', range: '7d' as const, filter: 'all' as const };
        await act(async () => { await vi.waitFor(() => expect(machineGuardStore.getActivity(key).list?.entries).toEqual([kept])); });
        expect(screen.findByTestId('machine-activity-nothing-yet')).toBeNull();
        expect(screen.findByTestId('machine-activity-terminal-kept')).not.toBeNull();
    });

    it('does not label an Activity page Live from the unrelated Guard watch', async () => {
        const { serverId } = await mount({ barAccessoryShown: true });
        const screen = await renderScreen(<GuardBarAccessory serverId={serverId} machineId="machine" machineName="studio-mac" online params={{ id: 'guard', page: 'activity' }} />);
        expect(screen.root.findAllByType(MachineFreshnessChip)).toHaveLength(0);
        await screen.unmount();
    });

    it('previews what the off memory guard would do with real candidates, and says each rule’s present state', async () => {
        const { screen } = await mount();
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-guard-ladder')).not.toBeNull()); });
        const text = screen.getTextContent();
        expect(text).toContain('If this were on and studio-mac ran short on memory right now, Happier would:');
        expect(text).toContain('Close idle browsers');
        expect(text).toContain('frees about 2.3 GiB');
        expect(text).toContain('Browser sidecar');
        expect(text).toContain('nothing eligible');
        expect(text).toContain('That is up to 2.3 GiB of the 57 GiB in use. The rest is 3 sessions at work, which are never touched and 47 GiB that isn’t Happier’s.');
        expect(text).toContain('Off. Nothing is stopped for memory.');
        expect(text).toContain('Off. 1 session here has been idle for over 2 h.');
        expect(text).toContain('Off. 2 are running on studio-mac right now, holding 1.1 GiB.');
        expect(text).toContain('Linux only. macOS can’t cap what a session and its processes use together.');
        expect(text).toContain(t('machineGuard.activity.emptyTitle.7d', { machine: 'studio-mac' }));
        expect(screen.findByTestId('machine-guard-activity-empty')).not.toBeNull();
        // Off, the ladder is a preview: no step switches.
        expect(screen.findByTestId('machine-guard-step-browsers-switch')).toBeNull();
    });

    it('shows no advance warning after shortening the terminal delay and reopens with a saved sub-minute lead', async () => {
        let saved = MachineResourcesPolicyV1Schema.parse({
            ...savedIdlePolicy,
            guard: { ...savedIdlePolicy.guard, idleTerminals: { enabled: true, afterMs: 120_000, warnBeforeMs: 60_000 } },
        });
        let revision = 1;
        guardAnswer.current = createMachineGuardViewFixture({ ...VIEW, policy: saved.guard, policyRevision: revision });
        const { screen, serverId, setParams } = await mount({
            overrides: { metadata: { ...machine().metadata!, resourcesPolicyV1: saved } },
            rpc: (method, payload) => {
                if (method !== RPC_METHODS.MACHINES_RESOURCES_POLICY_SET) return undefined;
                const patch = MachineResourcesPolicyPatchV1Schema.parse(payload.patch);
                saved = MachineResourcesPolicyV1Schema.parse({ ...saved, guard: mergeMachineGuardPolicyV1(saved.guard, patch.guard) });
                guardAnswer.current = createMachineGuardViewFixture({ ...VIEW, policy: saved.guard, policyRevision: ++revision });
                return { status: 'applied', policy: saved, revision };
            },
        });
        const after = 'machine-guard-terminals-after-select';
        const lead = 'machine-guard-terminals-lead-select';
        const warningLabel = () => screen.findByTestId(`${lead}.trigger`)?.props.accessibilityLabel;
        const reopen = async () => {
            const props = { serverId, machineId: 'machine', machineName: 'studio-mac', online: true, setParams };
            await screen.update(<GuardTab {...props} params={{ id: 'guard', page: 'activity' }} />);
            await act(async () => {
                await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine({
                    metadata: { ...machine().metadata!, resourcesPolicyV1: saved },
                    metadataVersion: revision,
                })]);
            });
            await screen.update(<GuardTab {...props} params={{ id: 'guard' }} />);
            await act(async () => { await vi.waitFor(() => expect(warningLabel()).toBeDefined()); });
        };
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(`${after}.trigger`)).not.toBeNull()); });
        const prompt = vi.spyOn(Modal, 'prompt').mockResolvedValueOnce('1 min').mockResolvedValueOnce('30 s').mockResolvedValueOnce(null);
        try {
            await act(async () => { policyControl(screen, after).props.onSelect('custom'); });
            await act(async () => { await vi.waitFor(() => expect(saved.guard.idleTerminals).toMatchObject({ afterMs: 60_000, warnBeforeMs: 0 })); });
            await reopen();
            expect(screen.findByTestId(`${after}.trigger`)?.props.accessibilityLabel).toMatch(/: 1\s*min$/);
            expect(warningLabel()).toContain('No advance warning');
            expect(screen.getTextContent()).not.toContain('gets a warning 1 min before');

            await act(async () => { policyControl(screen, lead).props.onSelect('custom'); });
            await act(async () => { await vi.waitFor(() => expect(saved.guard.idleTerminals).toMatchObject({ afterMs: 60_000, warnBeforeMs: 30_000 })); });
            await reopen();
            expect(warningLabel()).toMatch(/: 30\s*s$/);
            await act(async () => { policyControl(screen, lead).props.onSelect('custom'); });
            expect(prompt).toHaveBeenLastCalledWith(expect.any(String), expect.any(String), expect.objectContaining({ defaultValue: '30 s' }));
        } finally {
            prompt.mockRestore();
        }
    });

    it('accepts the existing custom memory ceiling unchanged in the prompt', async () => {
        const bytes = 8 * GiB + 1;
        const policy = MachineResourcesPolicyV1Schema.parse({ v: 1, guard: { sessionMemoryCeiling: { bytes } } });
        const prompt = vi.spyOn(Modal, 'prompt').mockImplementation(async (_title, _message, options) => options?.defaultValue ?? null);
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        const writes: unknown[] = [];
        guardAnswer.current = createMachineGuardViewFixture({ ...VIEW, policy: policy.guard,
            state: { ...VIEW.state, capabilities: { ...VIEW.state.capabilities, ceiling: { status: 'available' } } },
        });
        const { screen } = await mount({
            overrides: { metadata: { ...machine().metadata!, platform: 'linux', resourcesPolicyV1: policy } },
            rpc: (method, payload) => {
                if (method === RPC_METHODS.MACHINES_RESOURCES_POLICY_SET) {
                    writes.push(payload.patch);
                    return { status: 'applied', policy, revision: 2 };
                }
            },
        });
        try {
            await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-guard-ceiling-select.trigger')).not.toBeNull()); });
            await act(async () => { policyControl(screen, 'machine-guard-ceiling-select').props.onSelect('custom'); });
            expect(prompt).toHaveBeenCalled();
            expect(alert).not.toHaveBeenCalled();
            await vi.waitFor(() => expect(writes).toEqual([{ guard: { sessionMemoryCeiling: { bytes } } }]));
        } finally { prompt.mockRestore(); alert.mockRestore(); await screen.unmount(); }
    });

    it('turns the memory guard on through the machine’s one resources policy', async () => {
        const writes: unknown[] = [];
        const { screen } = await mount({ rpc: (method, payload) => {
            if (method !== RPC_METHODS.MACHINES_RESOURCES_POLICY_SET) return undefined;
            writes.push(payload.patch);
            const policy = MachineResourcesPolicyV1Schema.parse({ v: 1, guard: { ...savedIdlePolicy.guard, memoryGuard: { enabled: true } } });
            return { status: 'applied', policy, revision: 2 };
        } });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-guard-memory-switch')).not.toBeNull()); });
        await act(async () => { screen.findByTestId('machine-guard-memory-switch')!.props.onValueChange(true); });
        await act(async () => { await vi.waitFor(() => expect(writes).toHaveLength(1)); });
        expect(writes[0]).toEqual({ guard: { memoryGuard: { enabled: true } } });
        await act(async () => { await vi.waitFor(() => expect(screen.getTextContent()).toContain('Act when memory pressure is')); });
        // Saved, but the machine's last answer still runs it off: the row says so until the machine answers with it on.
        expect(screen.getTextContent()).toContain('Saved. studio-mac hasn’t applied it yet.');
        guardAnswer.current = createMachineGuardViewFixture({ ...VIEW, policy: { ...VIEW.policy, memoryGuard: { ...VIEW.policy.memoryGuard, enabled: true } } });
        await act(async () => { machineGuardStore.retryView({ machineId: 'machine', serverId: 'srv_guard_tab', expectedAccountId: 'owner' }); });
        await act(async () => { await vi.waitFor(() => expect(screen.getTextContent()).toContain('Watching. Acts when pressure stays critical for 2 min.')); });
        expect(screen.getTextContent()).not.toContain('hasn’t applied it yet');
    });

    it('keeps Pause and Resume tied to the Machine’s reported policy', async () => {
        let saved = MachineResourcesPolicyV1Schema.parse({ ...savedIdlePolicy,
            guard: { ...savedIdlePolicy.guard, memoryGuard: { enabled: true } } });
        const acting = createMachineGuardViewFixture({ ...VIEW, policy: saved.guard,
            state: { ...VIEW.state, episode: { state: 'acting', step: 1, since: Date.now() - 120_000 } } });
        guardAnswer.current = acting;
        let revision = 1;
        const { screen } = await mount({ overrides: { metadata: { ...machine().metadata!, resourcesPolicyV1: saved } },
            rpc: (method, payload) => {
                if (method !== RPC_METHODS.MACHINES_RESOURCES_POLICY_SET) return undefined;
                const patch = payload.patch as { guard: { memoryGuard: { pausedUntil: number | null } } };
                saved = MachineResourcesPolicyV1Schema.parse({ ...saved, guard: { ...saved.guard,
                    memoryGuard: { ...saved.guard.memoryGuard, ...patch.guard.memoryGuard } } });
                return { status: 'applied', policy: saved, revision: ++revision };
            },
        });
        const pause = 'machine-guard-memory-pause';
        const resume = 'machine-guard-memory-resume';
        const awaiting = t('machineGuard.awaitingMachine', { machine: 'studio-mac' });
        const read = async () => { await act(async () => {
            machineGuardStore.retryView({ machineId: 'machine', serverId: 'srv_guard_tab', expectedAccountId: 'owner' });
        }); };
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(pause)).not.toBeNull()); });
        await screen.pressByTestIdAsync(pause);
        await act(async () => { await vi.waitFor(() => expect(revision).toBe(2)); });
        expect(screen.findByTestId(resume)).toBeNull();
        expect(screen.findByTestId(pause)).not.toBeNull();
        await act(async () => { await vi.waitFor(() => expect(screen.getTextContent()).toContain(awaiting)); });
        guardAnswer.current = createMachineGuardViewFixture({ ...VIEW, policy: saved.guard, policyRevision: revision });
        await read();
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(resume)).not.toBeNull()); });
        expect(screen.getTextContent()).not.toContain(awaiting);
        await screen.pressByTestIdAsync(resume);
        await act(async () => { await vi.waitFor(() => expect(revision).toBe(3)); });
        expect(screen.findByTestId(resume)).not.toBeNull();
        expect(screen.findByTestId(pause)).toBeNull();
        await act(async () => { await vi.waitFor(() => expect(screen.getTextContent()).toContain(awaiting)); });
        guardAnswer.current = createMachineGuardViewFixture({ ...acting, policy: saved.guard, policyRevision: revision });
        await read();
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(pause)).not.toBeNull()); });
        expect(screen.getTextContent()).not.toContain(awaiting);
    });

    it('keeps every rule\u2019s control in place while a change is saving, so nothing swaps to text and back', async () => {
        let finish: (answer: unknown) => void = () => {};
        const saved = new Promise(resolve => { finish = resolve; });
        const { screen } = await mount({ rpc: method => method === RPC_METHODS.MACHINES_RESOURCES_POLICY_SET ? saved : undefined });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-guard-memory-switch')).not.toBeNull()); });
        await act(async () => { screen.findByTestId('machine-guard-memory-switch')!.props.onValueChange(true); });
        expect(screen.findByTestId('machine-guard-memory-switch')!.props.value).toBe(true);
        expect(screen.findByTestId('machine-guard-idle-switch')).not.toBeNull();
        expect(screen.findByTestId('machine-guard-terminals-switch')).not.toBeNull();
        await act(async () => { finish({ status: 'applied', policy: MachineResourcesPolicyV1Schema.parse({ v: 1, guard: { memoryGuard: { enabled: true } } }), revision: 2 }); });
    });

    it('draws no \u201cup to 0 B of the 0 B in use\u201d line when no step has anything to stop', async () => {
        const { screen } = await mount({ rpc: method => method === RPC_METHODS.MACHINES_GUARD_GET ? createMachineGuardViewFixture() : undefined });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-guard-ladder')).not.toBeNull()); });
        expect(screen.findByTestId('machine-guard-ladder-summary')).toBeNull();
        expect(screen.getTextContent()).toContain('nothing eligible');
    });

    it('says \u201cUnavailable\u201d for keep awake on a machine with no way to stay awake, instead of a lone Off choice', async () => {
        const base = createMachineGuardViewFixture();
        const { screen } = await mount({ rpc: method => method === RPC_METHODS.MACHINES_GUARD_GET
            ? { ...base, state: { ...base.state, capabilities: { ...base.state.capabilities, keepAwake: { modes: ['off'], unavailableReason: 'no_inhibitor' } } } } : undefined });
        await act(async () => { await vi.waitFor(() => expect(screen.getTextContent()).toContain('This machine offers no way to stay awake.')); });
        expect(screen.findByTestId('machine-guard-awake:off')).toBeNull();
        expect(screen.findByTestId('machine-guard-awake')).not.toBeNull();
    });

    it('saves While working with one existing machine resources policy write', async () => {
        const writes: unknown[] = [];
        const { screen } = await mount({ rpc: (method, payload) => {
            if (method !== RPC_METHODS.MACHINES_RESOURCES_POLICY_SET) return undefined;
            writes.push(payload.patch);
            return { status: 'applied', policy: MachineResourcesPolicyV1Schema.parse({ v: 1, ...payload.patch as object }), revision: 2 };
        } });
        const choice = 'machine-guard-awake:while_working';
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(choice)).not.toBeNull()); });
        await act(async () => screen.pressByTestId(choice));
        await act(async () => { await vi.waitFor(() => expect(writes).toEqual([{ guard: { keepAwake: 'while_working' } }])); });
    });

    it('shows the machine is held awake with no working session, and withdraws that status when the holder exits', async () => {
        guardAnswer.current = createMachineGuardViewFixture({ state: { ...VIEW.state, keepAwakeHolding: true }, keepAwake: { holding: true, workingSessions: 0 } });
        const { screen } = await mount();
        await act(async () => { await vi.waitFor(() => expect(screen.getTextContent()).toContain('Awake now. Ready for your next session.')); });
        guardAnswer.current = createMachineGuardViewFixture({ keepAwake: { holding: false, workingSessions: 0 } });
        await act(async () => { machineGuardStore.retryView({ machineId: 'machine', serverId: 'srv_guard_tab', expectedAccountId: 'owner' }); });
        await act(async () => { await vi.waitFor(() => expect(screen.getTextContent()).not.toContain('Awake now. Ready for your next session.')); });
    });

    it('says Live through the page\u2019s one freshness chip, in the body only where the tab bar has no end for it', async () => {
        const phone = await mount();
        await act(async () => { await vi.waitFor(() => expect(phone.screen.findByTestId('machine-guard-live')).not.toBeNull()); });
        expect(phone.screen.getTextContent()).toContain('Live');
        await closeHome();
        const wide = await mount({ barAccessoryShown: true });
        await act(async () => { await vi.waitFor(() => expect(wide.screen.findByTestId('machine-guard-ladder')).not.toBeNull()); });
        expect(wide.screen.findByTestId('machine-guard-live')).toBeNull();
    });

    it('keeps the last Guard answer under an \u201cAs of\u201d chip with Retry when a later read fails', async () => {
        let reads = 0;
        const { screen } = await mount({ rpc: method => {
            if (method !== RPC_METHODS.MACHINES_GUARD_GET) return undefined;
            reads += 1;
            if (reads > 1) throw new Error('unreachable');
            return VIEW;
        } });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-guard-live')).not.toBeNull()); });
        await act(async () => { machineGuardStore.retryView({ machineId: 'machine', serverId: 'srv_guard_tab', expectedAccountId: 'owner' }); });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-guard-stale')).not.toBeNull()); });
        expect(screen.getTextContent()).toContain('Browser sidecar');
    });

    it('says it is still checking while the first Guard read is out, and claims no present fact until it answers', async () => {
        const { screen } = await mount({ rpc: method => method === RPC_METHODS.MACHINES_GUARD_GET || method === RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST ? new Promise(() => {}) : undefined });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-guard-checking')).not.toBeNull()); });
        const text = screen.getTextContent();
        expect(text).toContain('Checking…');
        expect(text).not.toContain('Live');
        // The rules read from the saved settings; what is idle or left behind right now is not known yet.
        expect(text).toContain('Off. Idle sessions keep running.');
        expect(text).not.toContain('No session here has been idle for long');
        expect(screen.findByTestId('machine-guard-ladder-reserved')).not.toBeNull();
        // "Nothing yet" claims an answered read; the first one is still out.
        expect(screen.findByTestId('machine-guard-activity-empty')).toBeNull();
        expect(screen.findByTestId('machine-guard-activity-loading')).not.toBeNull();
    });

    it('keeps the held answer under \u201cAs of \u2026 \u00b7 Checking\u2026\u201d while a later read is still out', async () => {
        let reads = 0;
        const { screen } = await mount({ rpc: method => {
            if (method !== RPC_METHODS.MACHINES_GUARD_GET) return undefined;
            reads += 1;
            return reads > 1 ? new Promise(() => {}) : VIEW;
        } });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-guard-live')).not.toBeNull()); });
        await act(async () => { machineGuardStore.retryView({ machineId: 'machine', serverId: 'srv_guard_tab', expectedAccountId: 'owner' }); });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-guard-checking')).not.toBeNull()); });
        const text = screen.getTextContent();
        expect(text).toMatch(/As of .+·.*Checking…/);
        expect(text).toContain('Browser sidecar');
    });

    it('offers the idle Session duration without a warning control', async () => {
        const { screen } = await mount({ overrides: { metadata: { ...machine().metadata!,
            resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({
                v: 1, guard: { memoryGuard: { enabled: true }, idleSessions: { enabled: true, afterMs: 900_000, warnBeforeMs: 60_000 }, idleTerminals: { enabled: true } },
            }),
        } } });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-guard-idle-after-select')).not.toBeNull()); });
        expect(screen.findByTestId('machine-guard-idle-lead-select')).toBeNull();
        expect(policyControl(screen, 'machine-guard-memory-session-lead-select').props.selectedId).toBe('60000');
        expect(screen.findByTestId('machine-guard-terminals-lead-select')).not.toBeNull();
        expect(policyControl(screen, 'machine-guard-idle-after-select').props.selectedId).toBe('900000');
    });

    it('shows the saved cleanup delay and lets a manager edit it in Ask mode', async () => {
        const baseMetadata = machine().metadata;
        if (!baseMetadata) throw new Error('Expected machine metadata fixture');
        const policy = MachineResourcesPolicyV1Schema.parse({ v: 1, guard: { leftBehind: { mode: 'ask', graceMs: 3_600_000 } } });
        const answer = createDeferred<unknown>();
        const { screen } = await mount({ overrides: { metadata: { ...baseMetadata, resourcesPolicyV1: policy } }, rpc: method => {
            if (method === RPC_METHODS.MACHINES_GUARD_GET) return createMachineGuardViewFixture({ ...VIEW, policy: policy.guard });
            return method === RPC_METHODS.MACHINES_RESOURCES_POLICY_SET ? answer.promise : undefined;
        } });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-guard-live')).not.toBeNull()); });
        expect(screen.findByTestId('machine-guard-grace-select')).not.toBeNull();
        expect(screen.getTextContent()).toContain(t('machineVitals.alerts.durations.hours', { hours: 1 }));
        await act(async () => { policyControl(screen, 'machine-guard-grace-select').props.onSelect('600000'); });
        expect(policyControl(screen, 'machine-guard-grace-select').props.selectedId).toBe('600000');
    });

    it('says a saved rule the machine has not applied yet, instead of passing the setting off as what runs', async () => {
        const running = createMachineGuardViewFixture({ ...VIEW, policy: { ...VIEW.policy, idleSessions: { ...VIEW.policy.idleSessions, enabled: true } } });
        const { screen } = await mount({ rpc: method => method === RPC_METHODS.MACHINES_GUARD_GET ? running : undefined });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-guard-ladder')).not.toBeNull()); });
        expect(screen.getTextContent()).toContain('Saved. studio-mac hasn’t applied it yet.');
    });

    it('doesn’t call a change saved while the machine hasn’t answered, and shows the old value and why once it drops away', async () => {
        const policy = MachineResourcesPolicyV1Schema.parse({ v: 1, guard: { idleSessions: { enabled: true, afterMs: 900_000 } } });
        const answer = createDeferred<unknown>();
        const { screen } = await mount({ overrides: { metadata: { ...machine().metadata!, resourcesPolicyV1: policy } }, rpc: method => {
            if (method === RPC_METHODS.MACHINES_GUARD_GET) return createMachineGuardViewFixture({ ...VIEW, policy: policy.guard });
            return method === RPC_METHODS.MACHINES_RESOURCES_POLICY_SET ? answer.promise : undefined;
        } });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-guard-candidate-browser-1')).not.toBeNull()); });
        await act(async () => { policyControl(screen, 'machine-guard-idle-after-select').props.onSelect('1800000'); });
        expect(policyControl(screen, 'machine-guard-idle-after-select').props.selectedId).toBe('1800000');
        expect(screen.getTextContent()).not.toContain('Saved.');
        expect(screen.getTextContent()).toContain(t('files.editing.statusSaving'));
        await act(async () => {
            answer.reject(createRpcCallError({ error: 'RPC target disconnected after request submission', errorCode: RPC_ERROR_CODES.OUTCOME_UNKNOWN }));
        });
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(screen.getTextContent()).toContain(t('machineGuard.saveFailed', { machine: 'studio-mac' }));
        });
        expect(policyControl(screen, 'machine-guard-idle-after-select').props.selectedId).toBe('900000');
        expect(screen.getTextContent()).not.toContain(t('files.editing.statusSaving'));
    });

    it.each([0, Date.UTC(2026, 9, 24, 12)])('reads offline rules with the last-known timestamp (%s)', async activeAt => {
        const { screen } = await mount({ overrides: { active: false, activeAt }, barAccessoryShown: true });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-guard-offline')).not.toBeNull()); });
        expect(screen.getTextContent()).toContain(t('machineGuard.states.offlineBody', {
            time: activeAt > 0 ? formatAsOfTime(activeAt) : t('machineGuard.states.lastKnown'),
        }));
        expect(screen.findByTestId('machine-guard-left-behind:off')).toBeNull();
        expect(screen.findByTestId('machine-guard-left-behind')).not.toBeNull();
        expect(screen.findByTestId('machine-guard-activity-empty')).toBeNull();
        expect(screen.findByTestId('machine-guard-activity-offline')).not.toBeNull();
        // The page header already says it is offline: the tab says what that means in the page's one offline notice.
        const { MachineOfflineNotice } = await import('@/components/machines/page/MachineOfflineNotice');
        expect(screen.findAllByType(MachineOfflineNotice)).toHaveLength(1);
        expect(screen.getTextContent()).not.toContain(t('machineGuard.states.offlineTitle', { machine: 'studio-mac' }));
    });

    it('says an asleep machine is asleep, gives the as-of time once and offers no retry', async () => {
        const activeAt = Date.UTC(2026, 10, 18, 12, 18);
        const { screen } = await mount({ overrides: { active: false, activeAt,
            managedInputRuntime: { nativeReady: false, wakeState: null, state: 'asleep', asleepWake: 'off' } } });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-guard-asleep')).not.toBeNull()); });
        const text = screen.getTextContent();
        expect(text).toContain(t('managedPower.asleepAsOf', { time: formatAsOfTime(activeAt) }));
        expect(text.split(formatAsOfTime(activeAt))).toHaveLength(2);
        expect(screen.findByTestId('machine-guard-offline-retry')).toBeNull();
        expect(screen.findByTestId('machine-guard-offline')).toBeNull();
    });

    it('keeps the saved rules under one line saying the first read failed, instead of emptying the tab', async () => {
        const { screen } = await mount({ rpc: method => { if (method === RPC_METHODS.MACHINES_GUARD_GET || method === RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST) throw new Error('unreachable'); return undefined; } });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-guard-error')).not.toBeNull()); });
        expect(screen.findByTestId('machine-guard-idle-switch')).not.toBeNull();
        expect(screen.findByTestId('machine-guard-ladder-reserved')).toBeNull();
        // A failed read is not an empty Activity, and the ladder does not stay on its reserved Checking skeleton.
        expect(screen.findByTestId('machine-guard-activity-empty')).toBeNull();
        expect(screen.findByTestId('machine-guard-activity-error')).not.toBeNull();
    });

    it('says what is missing when the machine runs an older Happier', async () => {
        const { screen } = await mount({ rpc: method => {
            // An older daemon has no such method: the scoped transport rejects with the RPC not-found error.
            if (method === RPC_METHODS.MACHINES_GUARD_GET) throw createRpcCallError({ error: RPC_ERROR_MESSAGES.METHOD_NOT_FOUND, errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND });
            return undefined;
        } });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-guard-older')).not.toBeNull()); });
        expect(screen.getTextContent()).toContain('Let studio-mac look after itself');
    });

    it('lists Activity receipts with their reason and way back; an undone one is struck and offers none', async () => {
        const entry = (overrides: Partial<MachineGuardActivityRowV1>): MachineGuardActivityRowV1 => ({
            v: 1, id: 'e1', at: Date.now() - 60_000, kind: 'stopped_session', rule: 'idle_sessions',
            subject: { kind: 'session', sessionId: 's-1', title: 'Review #2481' }, freedBytes: 540 * 1024 ** 2, outcome: 'done',
            wayBack: [{ label: 'resume', actionId: 'session.open', input: { sessionId: 's-1', intent: 'resume' } }], attribution: { kind: 'unknown' }, ...overrides,
        } as MachineGuardActivityRowV1);
        const list = { entries: [entry({}), entry({ id: 'e2', undoneAt: Date.now() }), startAgainReceipt('e3')],
            counts: { stopped: 3, cleanedUp: 0, needsLook: 0, others: 0 }, asOf: Date.now() };
        const undo: unknown[] = [];
        const { screen } = await mount({ params: { id: 'guard', page: 'activity' }, rpc: (method, payload) => {
            if (method === RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST) return list;
            if (method === RPC_METHODS.MACHINES_GUARD_ACTIVITY_UNDO) { undo.push(payload.entryId); return { ok: true }; }
            return undefined;
        } });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-activity-e1')).not.toBeNull()); });
        const text = screen.getTextContent();
        expect(text).toContain('Stopped “Review #2481”');
        expect(text).toContain('540 MiB freed');
        expect(text).toContain('It wakes on your next message');
        expect(screen.findByTestId('machine-activity-e1-resume')).not.toBeNull();
        expect(screen.findByTestId('machine-activity-e2-resume')).toBeNull();
        await act(async () => { screen.pressByTestId('machine-activity-e3-start_again'); });
        await act(async () => { await vi.waitFor(() => expect(undo).toEqual(['e3'])); });
    });

    it.each([
        {
            name: 'Trash', kind: 'trash_moved', rule: 'approved_proposal', subject: { kind: 'trash', items: 1 },
            wayBack: { label: 'undo', actionId: 'machines.storage.trash.restore', input: { machineId: 'machine', entryIds: ['trashed-cache'] } },
            refusal: { ok: false, errorCode: 'destination_occupied', error: 'destination_occupied',
                details: { entryId: 'trashed-cache', status: 'refused', reason: { code: 'destination_occupied' } } },
            reason: t('machineStorage.reasons.destination_occupied'),
            success: { outcomes: [{ entryId: 'trashed-cache', status: 'restored' }] },
        },
        {
            name: 'process', kind: 'stopped_left_behind', rule: 'left_behind', subject: { kind: 'processes', count: 1 },
            wayBack: { label: 'start_again', actionId: 'machines.processes.startAgain', input: { machineId: 'machine', ref: 'browser-process' } },
            refusal: { ok: false, errorCode: 'adapter_unavailable', error: 'adapter_unavailable',
                details: { status: 'refused', reasonCode: 'adapter_unavailable' } },
            reason: t('browserShell.unavailable.sidecarRuntimeUnavailable'),
            success: { status: 'started' },
        },
        {
            name: 'process whose browser is gone', kind: 'stopped_left_behind', rule: 'left_behind', subject: { kind: 'processes', count: 1 },
            wayBack: { label: 'start_again', actionId: 'machines.processes.startAgain', input: { machineId: 'machine', ref: 'browser-process' } },
            refusal: { ok: false, errorCode: 'browser_adapter_unavailable', error: 'browser_adapter_unavailable',
                details: { status: 'refused', reasonCode: 'browser_adapter_unavailable' } },
            reason: t('browserShell.unavailable.sidecarRuntimeUnavailable'),
            success: { status: 'started' },
        },
    ] satisfies Array<Readonly<{
        name: string;
        kind: MachineGuardActivityRowV1['kind'];
        rule: MachineGuardActivityRowV1['rule'];
        subject: MachineGuardActivityRowV1['subject'];
        wayBack: NonNullable<MachineGuardActivityRowV1['wayBack']>[number];
        refusal: object;
        reason: string;
        success: object;
    }>>)('shows the $name refusal and leaves the control available until restoration completes', async fixture => {
        const receipt = MachineGuardActivityRowV1Schema.parse({
            v: 1, id: 'restore-retry', at: Date.now() - 60_000, kind: fixture.kind, rule: fixture.rule, outcome: 'done',
            subject: fixture.subject, attribution: { kind: 'unknown' },
            wayBack: [fixture.wayBack],
        });
        let undoneAt: number | undefined;
        let refused = true;
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        const { screen } = await mount({ params: { id: 'guard', page: 'activity' }, rpc: method => {
            if (method === RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST) return {
                entries: [{ ...receipt, ...(undoneAt ? { undoneAt } : {}) }],
                counts: { stopped: 0, cleanedUp: 1, needsLook: 0, others: 0 }, asOf: Date.now(),
            };
            if (method === RPC_METHODS.MACHINES_GUARD_ACTIVITY_UNDO) {
                if (refused) return fixture.refusal;
                undoneAt = Date.now();
                return fixture.success;
            }
            return undefined;
        } });
        const undo = `machine-activity-${receipt.id}-${fixture.wayBack.label}`;
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(undo)).not.toBeNull()); });
        await act(async () => { screen.pressByTestId(undo); });
        await act(async () => { await vi.waitFor(() => expect(alert).toHaveBeenLastCalledWith(
            t('machineGuard.activity.title'), fixture.reason,
        )); });
        expect(screen.findByTestId(undo)).not.toBeNull();

        refused = false;
        await act(async () => { screen.pressByTestId(undo); });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(undo)).toBeNull()); });
    });

    it('lets somebody who only uses the computer resume their own Session, and offers nothing the computer would refuse', async () => {
        const resume = { v: 1, id: 'e1', at: Date.now() - 60_000, kind: 'stopped_session', rule: 'idle_sessions',
            subject: { kind: 'session', sessionId: 's-1', title: 'Review #2481' }, outcome: 'done',
            wayBack: [{ label: 'resume', actionId: 'session.open', input: { sessionId: 's-1', intent: 'resume' } }],
            attribution: { kind: 'unknown' } } as MachineGuardActivityRowV1;
        const undo: unknown[] = [];
        const sessionReads: string[] = [];
        network.setHttpResponder(async input => {
            const { pathname } = new URL(String(input));
            if (pathname.includes('/s-1')) sessionReads.push(pathname);
            return null;
        });
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        const { screen } = await mount({ params: { id: 'guard', page: 'activity' },
            overrides: { access: { role: 'use', custodian: { accountId: 'other-person', displayName: 'Other' }, resourceMode: 'plain', accessState: 'ready' } },
            rpc: (method, payload) => {
                if (method === RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST) return { entries: [resume, startAgainReceipt('e3')],
                    counts: { stopped: 2, cleanedUp: 0, needsLook: 0, others: 0 }, asOf: Date.now() };
                if (method === RPC_METHODS.MACHINES_GUARD_ACTIVITY_UNDO) { undo.push(payload.entryId); return { ok: true }; }
                return undefined;
            } });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-activity-e1-resume')).not.toBeNull()); });
        expect(screen.findByTestId('machine-activity-e3')).not.toBeNull();
        expect(screen.findByTestId('machine-activity-e3-start_again')).toBeNull();
        await act(async () => { screen.pressByTestId('machine-activity-e1-resume'); });
        // Their own Session goes through its own Home, not through the computer's Undo, which only its manager may use.
        await act(async () => { await vi.waitFor(() => expect(sessionReads.length).toBeGreaterThan(0)); });
        await act(async () => { await vi.waitFor(() => expect(alert).toHaveBeenCalled()); });
        expect(undo).toEqual([]);
    });
});
