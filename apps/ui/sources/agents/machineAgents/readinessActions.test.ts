import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentInstallJobSchema, DaemonAgentInstallStartRequestSchema, DaemonAgentInstallReadRequestSchema, DaemonAgentInstallCancelRequestSchema } from '@happier-dev/protocol/daemon/agent-install-jobs';
import { MachineAgentInventoryItemSchema } from '@happier-dev/protocol/capabilities';
import { flushHookEffects, renderHook, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';

const boundary = vi.hoisted(() => ({ rpc: vi.fn(), confirm: vi.fn(), alert: vi.fn() }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: { confirm: boundary.confirm, alert: boundary.alert } }).module;
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
vi.doUnmock('@/sync/runtime/connectivity/serverReachabilityRuntimeFetch');
const network = await installSessionOpsNetworkBoundary();
const { useAgentInstallJob } = await import('./installJobs/useAgentInstallJob');
const { useAgentSignIn } = await import('./signIn/useAgentSignIn');
const { useMachineAgentRowActions } = await import('@/components/machines/agents/useMachineAgentRowActions');
const { machineAgentInventoryStore } = await import('./machineAgentInventoryStore');
const { serverAccountScopedResourceKey } = await import('@/sync/domains/scope/serverAccountScope');
const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
const { router } = await import('expo-router');
const { storage } = await import('@/sync/domains/state/storageStore');
const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
const { resolveServerScopedMachine } = await import('@/sync/domains/machines/resolveServerScopedMachine');
const { AccessibleMachineAccessV1Schema } = await import('@happier-dev/protocol/machines/machineAccessV1');
const { createExternalActionAccountHttpBoundary, createReceivingExecutorMachineActionBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
const { createActionExecutor } = await import('@happier-dev/protocol/actions/actionExecutor');
const { createActionExecutorBoundaryFixture } = await import('@/dev/testkit/fixtures/actionExecutorBoundary');
const { fetchAndApplyMachines } = await import('@/sync/engine/machines/syncMachines');

const served: Awaited<ReturnType<typeof createExternalActionAccountHttpBoundary>>[] = [];

describe('readiness user intents through mounted Actions', () => {
    beforeEach(async () => {
        await home.reset(); network.resetRequests();
        served.length = 0;
        network.setHttpResponder(async (input, init) => {
            const url = new URL(String(input));
            for (const machine of served) {
                const response = await machine.handle(url, init);
                if (response) return response;
            }
            return url.pathname.startsWith('/v1/machines/') ? null : home.request(input, init);
        });
        network.setRpcResponder(request => boundary.rpc(request));
        boundary.rpc.mockReset(); boundary.alert.mockReset(); boundary.confirm.mockReset(); boundary.confirm.mockResolvedValue(false);
        vi.mocked(router.push).mockClear();
    });
    afterEach(async () => {
        const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
        await serverScopedRpcSocketPool.stopAll();
        standardCleanup(); vi.useRealTimers();
    });
    afterAll(async () => { await network.dispose(); });

    // The Machine arrives as Home publishes it: its row carries the Account's role and the installation key the status
    // and cancel Actions seal to, and Sync's fetch is what puts it in the store the row's Manage decision reads.
    async function target(machineId: string, agentId = 'codex', role: 'manage' | 'use' = 'manage') {
        const serverIdentityId = 'srv_readiness';
        const serverUrl = 'https://readiness.test';
        const serverId = await home.addHome({ name: 'Readiness', serverUrl, accountId: 'alice', serverIdentityId, currentAccount: true });
        await network.addHome(serverUrl, 'alice', { serverIdentityId });
        const scopeId = resolveServerProfileScopeIdForIdentifier(serverId);
        const installJobs = [
            ['machines.agents.install.status', 'daemon.agents.install.read', DaemonAgentInstallReadRequestSchema],
            ['machines.agents.install.cancel', 'daemon.agents.install.cancel', DaemonAgentInstallCancelRequestSchema],
        ] as const;
        const relays = await Promise.all(installJobs.map(([actionId, method, schema]) => createExternalActionAccountHttpBoundary({
            serverUrl, serverIdentityId, accountId: 'alice', machineId, installationId: 'test-installation', actionId, tokenEpoch: 0,
            requesterInvocation: 'optional',
            // The Home/daemon HTTP boundary forwards the real Action envelope to the daemon.
            execute: input => {
                const { machineId: _machineId, ...operands } = input as { machineId: string };
                return boundary.rpc({ method, payload: schema.parse(operands) });
            },
        })));
        // The daemon hosts the real Protocol executor: an unconfirmed press comes back as its own carried review,
        // and only the confirmed replay reaches the daemon's native install start.
        const receiver = createActionExecutor(createActionExecutorBoundaryFixture({
            machineAgentInstallStart: ({ agentId, intent, consent, definitionId, force }) => boundary.rpc({ method: 'daemon.agents.install.start',
                payload: DaemonAgentInstallStartRequestSchema.parse({ agentId, intent, consent,
                    ...(definitionId === undefined ? {} : { definitionId }), ...(force === undefined ? {} : { force }) }) }),
        }));
        const installers = await Promise.all((['machines.agents.install', 'machines.agents.uninstall'] as const).map(actionId =>
            createReceivingExecutorMachineActionBoundary({ serverId, serverUrl, serverIdentityId, accountId: 'alice', machineId,
                installationId: 'test-installation', actionId, receiver })));
        served.push(...relays, ...installers);
        const published = { ...relays[0].machine, access: AccessibleMachineAccessV1Schema.parse({ ...relays[0].machine.access, role }) };
        home.answer(serverId, '/v1/machines', { body: [published] });
        const homeRecord = home.findByServerUrl(serverUrl);
        if (!homeRecord?.token) throw new Error('Expected a credentialed Home');
        let publication: Promise<void> | undefined;
        await fetchAndApplyMachines({ credentials: { token: homeRecord.token }, expectedAccountMode: 'plain', encryption: null,
            machineDataKeys: new Map(), sourceServerId: serverId, throwOnError: true, replace: true,
            request: (path, init) => home.request(new URL(path, homeRecord.serverUrl), init),
            applyMachines: rows => {
                publication = publishMachineInventoryForTest({ serverId, accountId: 'alice' }, rows);
            } });
        await publication;
        expect(resolveServerScopedMachine(storage.getState(), scopeId, machineId)).toMatchObject({
            access: { role }, installationId: 'test-installation',
        });
        return { serverId: scopeId, machineId, agentId };
    }

    function installation(agentId: string, executionScope?: 'machine' | 'member') {
        let started = false;
        let cancelled = false;
        const job = AgentInstallJobSchema.parse({ jobId: 'readiness-job', agentId, intent: 'install', startedAt: 1,
            steps: [{ stepId: 'cli', label: 'Agent CLI', state: 'running' }], progress: [{ stepId: 'cli', bytesDone: 3, bytesTotal: 10 }],
            done: false, outcome: null, ...(executionScope ? { executionScope } : {}) });
        boundary.rpc.mockImplementation(async ({ method, payload }) => {
            if (method === 'daemon.agents.install.start') { DaemonAgentInstallStartRequestSchema.parse(payload); started = true; return { ok: true, jobId: job.jobId }; }
            if (method === 'daemon.agents.install.list') return { ok: true, jobs: started ? [job] : [] };
            if (method === 'daemon.agents.install.cancel') { cancelled = true; return { ok: true }; }
            if (method === 'daemon.agents.install.read') return { ok: true, steps: job.steps, progress: job.progress, events: [], nextCursor: 1,
                done: cancelled, outcome: cancelled ? { kind: 'failed', code: 'cancelled', stepId: 'cli', message: 'Cancelled' } : null };
            throw new Error(method);
        });
    }

    it.each(['install', 'update', 'uninstall'] as const)('the reviewed form admits %s without a second confirmation', async (intent) => {
        const addressed = await target(`reviewed-form-${intent}`);
        installation(addressed.agentId);
        const hook = await renderHook(() => useAgentInstallJob(addressed));
        await act(async () => { await hook.getCurrent().start(intent); });
        expect(boundary.confirm).not.toHaveBeenCalled();
        expect(boundary.rpc).toHaveBeenCalledWith(expect.objectContaining({ method: 'daemon.agents.install.start',
            payload: expect.objectContaining({ intent, consent: { vendorRecipe: intent !== 'uninstall' } }) }));
        expect(hook.getCurrent().job?.jobId).toBe('readiness-job');
        expect(boundary.alert).not.toHaveBeenCalled();
    });

    it('admitted install progress and cancellation remain in the same subscribed owner', async () => {
        const addressed = await target('admitted-install');
        installation(addressed.agentId); boundary.confirm.mockResolvedValue(true);
        const first = await renderHook(() => useAgentInstallJob(addressed));
        const second = await renderHook(() => useAgentInstallJob(addressed));
        await act(async () => { await first.getCurrent().start('install'); });
        expect(second.getCurrent().job?.jobId).toBe('readiness-job');
        await waitForHomeGovernance(() => expect(second.getCurrent().job).toMatchObject({ jobId: 'readiness-job', steps: [{ bytesDone: 3 }] }));
        await act(async () => { await second.getCurrent().cancel(); });
        expect(boundary.alert).not.toHaveBeenCalled();
        expect(boundary.rpc).toHaveBeenCalledWith(expect.objectContaining({ method: 'daemon.agents.install.cancel' }));
        await waitForHomeGovernance(() => expect(first.getCurrent().job?.outcome).toMatchObject({ code: 'cancelled' }));
    });

    it.each(['install', 'update', 'retry'] as const)('row %s cannot bypass the confirmation owner', async (kind) => {
        const addressed = await target(`row-${kind}`); installation(addressed.agentId);
        const key = serverAccountScopedResourceKey({ serverId: addressed.serverId, accountId: 'alice' }, 'machine-agents', addressed.machineId);
        machineAgentInventoryStore.publish(key, { status: 'ready', lastCheckedAt: 1, items: [MachineAgentInventoryItemSchema.parse({
            agentId: addressed.agentId, title: 'Codex', installed: false, version: null, latestVersion: null,
            update: { supported: true, command: null }, signIn: { status: 'signedOut', loginSupport: 'login_terminal' },
            platform: { supported: true }, install: { available: true, mode: 'vendor_recipe', sizeBytes: null, guideUrl: null }, dependencies: [],
        })] });
        const hook = await renderHook(() => useMachineAgentRowActions({ ...addressed, machineName: 'Dev box', onOpenForm: () => {} }));
        await act(async () => { hook.getCurrent()(machineAgentInventoryStore.read(key).agents[0], { kind }); });
        await waitForHomeGovernance(() => expect(boundary.confirm).toHaveBeenCalledOnce());
        expect(boundary.rpc.mock.calls.some(([request]) => request.method === 'daemon.agents.install.start')).toBe(false);
    });

    it.each(['install', 'update', 'retry'] as const)('a member-scoped row %s reaches the same Action admission', async (kind) => {
        const addressed = await target(`member-row-${kind}`, 'codex', 'use'); installation(addressed.agentId, 'member');
        boundary.confirm.mockResolvedValue(true);
        const key = serverAccountScopedResourceKey({ serverId: addressed.serverId, accountId: 'alice' }, 'machine-agents', addressed.machineId);
        const facts = MachineAgentInventoryItemSchema.parse({
            agentId: addressed.agentId, title: 'Codex', installed: false, version: null, latestVersion: null,
            update: { supported: true, command: null }, signIn: { status: 'signedOut', loginSupport: 'login_terminal' },
            platform: { supported: true }, install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null, executionScope: 'member' }, dependencies: [],
        });
        machineAgentInventoryStore.publish(key, { status: 'ready', lastCheckedAt: 1, items: [facts] });
        const hook = await renderHook(() => useMachineAgentRowActions({ ...addressed, machineName: 'Dev box', onOpenForm: () => {} }));
        await act(async () => { hook.getCurrent()(machineAgentInventoryStore.read(key).agents[0], { kind }); });
        await waitForHomeGovernance(() => expect(boundary.rpc).toHaveBeenCalledWith(expect.objectContaining({
            method: 'daemon.agents.install.start', payload: expect.objectContaining({ intent: kind === 'retry' ? 'install' : kind }),
        })));
        await waitForHomeGovernance(() => expect(machineAgentInventoryStore.read(key).agents[0]?.job).toMatchObject({ executionScope: 'member' }));
        await act(async () => { hook.getCurrent()(machineAgentInventoryStore.read(key).agents[0], { kind: 'cancel' }); });
        await waitForHomeGovernance(() => expect(boundary.rpc).toHaveBeenCalledWith(expect.objectContaining({ method: 'daemon.agents.install.cancel' })));
        expect(boundary.alert).not.toHaveBeenCalled();
        await waitForHomeGovernance(() => expect(machineAgentInventoryStore.read(key).agents[0]?.job?.outcome).toMatchObject({ code: 'cancelled' }));
        await act(async () => { hook.getCurrent()(machineAgentInventoryStore.read(key).agents[0], { kind: 'remove' }); });
        expect(boundary.confirm).toHaveBeenCalledOnce();
    });

    it.each(['row', 'form'] as const)('surfaces a confirmed %s install refusal without inventing an installer job', async surface => {
        const addressed = await target(`refused-${surface}-install`);
        installation(addressed.agentId);
        const serve = boundary.rpc.getMockImplementation()!;
        boundary.rpc.mockImplementation(async request => request.method === 'daemon.agents.install.start'
            ? { ok: false, errorCode: 'install_unavailable', error: 'Installer is unavailable' } : serve(request));
        boundary.confirm.mockResolvedValue(true);
        const key = serverAccountScopedResourceKey({ serverId: addressed.serverId, accountId: 'alice' }, 'machine-agents', addressed.machineId);
        machineAgentInventoryStore.publish(key, { status: 'ready', lastCheckedAt: 1, items: [MachineAgentInventoryItemSchema.parse({
            agentId: addressed.agentId, title: 'Codex', installed: false, version: null, latestVersion: null,
            update: { supported: true, command: null }, signIn: { status: 'signedOut', loginSupport: 'login_terminal' },
            platform: { supported: true }, install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [],
        })] });
        const hook = await renderHook(() => ({
            row: useMachineAgentRowActions({ ...addressed, machineName: 'Dev box', onOpenForm: () => {} }),
            form: useAgentInstallJob(addressed),
        }));
        await act(async () => {
            if (surface === 'row') hook.getCurrent().row(machineAgentInventoryStore.read(key).agents[0], { kind: 'install' });
            else await hook.getCurrent().form.start('install');
        });
        await waitForHomeGovernance(() => expect(boundary.rpc).toHaveBeenCalledWith(expect.objectContaining({ method: 'daemon.agents.install.start' })));
        await flushHookEffects();
        expect(boundary.alert).toHaveBeenCalled();
        expect(machineAgentInventoryStore.read(key).agents[0].job).toBeNull();
        expect(boundary.confirm).toHaveBeenCalledTimes(surface === 'row' ? 1 : 0);
    });

    it.each(['row', 'form'] as const)('uses the present-user %s install confirmation instead of an inbox approval', async surface => {
        const addressed = await target(`approval-${surface}`);
        installation(addressed.agentId);
        await home.requireUiApproval(addressed.serverId, 'machines.agents.install');
        boundary.confirm.mockResolvedValue(true);
        const key = serverAccountScopedResourceKey({ serverId: addressed.serverId, accountId: 'alice' }, 'machine-agents', addressed.machineId);
        machineAgentInventoryStore.publish(key, { status: 'ready', lastCheckedAt: 1, items: [MachineAgentInventoryItemSchema.parse({
            agentId: addressed.agentId, title: 'Codex', installed: false, version: null, latestVersion: null,
            update: { supported: true, command: null }, signIn: { status: 'signedOut', loginSupport: 'login_terminal' },
            platform: { supported: true }, install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [],
        })] });
        const hook = await renderHook(() => ({
            row: useMachineAgentRowActions({ ...addressed, machineName: 'Dev box', onOpenForm: () => {} }),
            form: useAgentInstallJob(addressed),
        }));
        let pending: Promise<unknown> | undefined;
        await act(async () => {
            if (surface === 'row') hook.getCurrent().row(machineAgentInventoryStore.read(key).agents[0], { kind: 'install' });
            else pending = hook.getCurrent().form.start('install');
        });
        await waitForHomeGovernance(() => expect(boundary.rpc).toHaveBeenCalledWith(expect.objectContaining({ method: 'daemon.agents.install.start',
            payload: expect.objectContaining({ consent: { vendorRecipe: true } }) })));
        await flushHookEffects();
        expect(home.artifacts(addressed.serverId).list()).toHaveLength(0);
        expect(router.push).not.toHaveBeenCalled();
        expect(boundary.confirm).toHaveBeenCalledTimes(surface === 'row' ? 1 : 0);
        await hook.unmount();
        await pending;
    });

    it('native start/check/restart/cancel honor admission and share the mounted sign-in custody', async () => {
        boundary.confirm.mockResolvedValue(true);
        const addressed = await target('admitted-sign-in');
        let terminalId: string | null = null;
        let nextTerminalId = 'first-login';
        let signedIn = false;
        boundary.rpc.mockImplementation(async ({ method }) => {
            if (method === 'daemon.agents.signIn.prepare') return { method: 'native', launch: { kind: 'agent_login', agentId: addressed.agentId } };
            if (method === 'daemon.terminal.ensure') {
                const reused = terminalId !== null;
                terminalId ??= nextTerminalId;
                return { ok: true, terminalId, reused };
            }
            if (method === 'daemon.terminal.list') return { ok: true, terminals: [{ terminalId,
                terminalKey: `provider-login:${addressed.machineId}:${addressed.agentId}`, cwd: '/fixture', ended: false, exit: null }] };
            if (method === 'daemon.terminal.close') { terminalId = null; nextTerminalId = 'second-login'; return { ok: true }; }
            if (method === 'daemon.agents.signIn.status') return { status: signedIn ? 'signedIn' : 'signedOut', accountLabel: null, checkedAt: 1, nativeLogin: 'login_terminal', connectedServices: [] };
            throw new Error(method);
        });
        home.answer(addressed.serverId, '/v2/account/settings', { body: { version: 1, content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, actions: { 'machines.agents.signIn.start': { enabled: false } } },
        } } } });
        // An admitted start records the sign-in scope with one status read (c6baacbaee1; ruled part of the admitted start,
        // not a second admission). A refused operation and a disabled status Action cause none.
        const statusReads = () => boundary.rpc.mock.calls.filter(([request]) => request.method === 'daemon.agents.signIn.status').length;
        const first = await renderHook(() => useAgentSignIn(addressed));
        const second = await renderHook(() => useAgentSignIn(addressed));
        await act(async () => { await first.getCurrent().start(); });
        expect(boundary.rpc).not.toHaveBeenCalled();
        expect(second.getCurrent()).toMatchObject({ phase: 'failed', failure: 'action_disabled', terminalId: null });
        home.answer(addressed.serverId, '/v2/account/settings', { body: { version: 2, content: { t: 'plain', v: {} } } });
        await act(async () => { await first.getCurrent().checkAgain(); });
        expect(second.getCurrent()).toMatchObject({ phase: 'waiting', terminalId: 'first-login' });
        await waitForHomeGovernance(() => expect(statusReads()).toBe(1));
        home.answer(addressed.serverId, '/v2/account/settings', { body: { version: 3, content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, actions: { 'machines.agents.signIn.cancel': { enabled: false },
                'machines.agents.signIn.restart': { enabled: false }, 'machines.agents.signIn.status': { enabled: false } } },
        } } } });
        const readsBeforeRefused = statusReads();
        await act(async () => { await second.getCurrent().checkAgain(); await second.getCurrent().restart(); await first.getCurrent().cancel(); });
        expect(second.getCurrent()).toMatchObject({ phase: 'waiting', terminalId: 'first-login' });
        expect(boundary.rpc.mock.calls.some(([request]) => request.method === 'daemon.terminal.close')).toBe(false);
        await flushHookEffects();
        expect(statusReads()).toBe(readsBeforeRefused);
        home.answer(addressed.serverId, '/v2/account/settings', { body: { version: 4, content: { t: 'plain', v: {} } } });
        signedIn = true;
        await act(async () => { await second.getCurrent().checkAgain(); });
        expect(first.getCurrent()).toMatchObject({ phase: 'signedIn', terminalId: 'first-login' });
        const readsBeforeRestart = statusReads();
        await act(async () => { await second.getCurrent().restart(); });
        expect(first.getCurrent()).toMatchObject({ phase: 'waiting', terminalId: 'second-login' });
        await waitForHomeGovernance(() => expect(statusReads()).toBe(readsBeforeRestart + 1));
        await act(async () => { await first.getCurrent().cancel(); });
        expect(second.getCurrent()).toMatchObject({ phase: 'idle', terminalId: null });
    });
});
