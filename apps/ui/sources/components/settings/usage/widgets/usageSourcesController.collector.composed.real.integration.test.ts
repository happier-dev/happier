import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { createUsageSourceActionPort } from '@happier-dev/protocol/actions/executor/usageSourceActions';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { UsageSourcesInvalidationV1Schema } from '@happier-dev/protocol/usage/usageSources';
import { USAGE_SOURCE_DISCOVER_ACTION_ID, USAGE_SOURCE_GET_ACTION_ID } from '@happier-dev/protocol/usage/usageSourcesActionIdsV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { applyUsageSocketUpdate } from '@/sync/engine/socket/usageUpdates';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { ApiMachineClient } from '../../../../../../cli/src/api/apiMachine';
import { createExternalSessionObservationDaemonProjection } from '../../../../../../cli/src/api/session/external/leases/createExternalSessionObservationDaemonProjection';
import { registerMachineUsageSourceRpcHandlers } from '../../../../../../cli/src/api/machine/rpcHandlers.usageSources';
import type { RpcHandler, RpcHandlerContext } from '../../../../../../cli/src/api/rpc/types';
import { configuration, reloadConfiguration } from '../../../../../../cli/src/configuration';
import { readOrCreateDeviceLocalSecretStorage } from '../../../../../../cli/src/daemon/deviceLocalSecretStorage';
import { ExecutionBudgetRegistry } from '../../../../../../cli/src/daemon/executionBudget/ExecutionBudgetRegistry';
import { readOrCreateInstallationIdentity } from '../../../../../../cli/src/daemon/identity/store';
import { createResolvedContributionRegistry } from '../../../../../../cli/src/plugins/projection/registry/createResolvedContributionRegistry';
import { resolveBuiltInContributions } from '../../../../../../cli/src/plugins/projection/registry/resolveBuiltInContributions';
import { pluginReloadController } from '../../../../../../cli/src/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '../../../../../../cli/src/plugins/testkit/admittedRuntime';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '../../../../../../cli/src/settings/accountSettings/activeAccountSettingsSnapshot';
import { createApiSessionSocketStub } from '../../../../../../cli/src/testkit/backends/apiSessionSocketHarness';
import { createNativeUsageDaemonRuntime } from '../../../../../../cli/src/usage/collector/nativeUsageDaemonRuntime';
import { acquireUsageSourcesPlacement } from './usageSourcesController';

it.each(['stopWatching', 'dispose'] as const)('shares native collector wakes after one placement calls %s', async release => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-usage-source-controller-'));
    const previousHome = process.env.HAPPIER_HOME_DIR;
    process.env.HAPPIER_HOME_DIR = directory;
    reloadConfiguration();
    const agentDir = join(directory, 'pi');
    const sessionDir = join(agentDir, 'sessions', '--project--');
    const sessionFile = join(sessionDir, 'session.jsonl');
    const at = Date.UTC(2026, 0, 1);
    await mkdir(sessionDir, { recursive: true });
    await writeFile(sessionFile, JSON.stringify({ type: 'session', version: 3, id: 'native-session',
        timestamp: new Date(at).toISOString() }) + '\n');
    const admitted = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: {
        contributes: createResolvedContributionRegistry(resolveBuiltInContributions({
            agentIdentity: { pluginId: 'happier.agent.pi', localId: 'pi' },
        })), pluginIds: ['happier.agent.pi'],
    } });
    let change: ((file: string) => void) | undefined;
    const observation = createExternalSessionObservationDaemonProjection({
        publishField: async () => { throw new Error('Native accounting cannot fabricate Sessions'); },
        watchFile: (file, onChange) => {
            if (file === sessionFile) change = onChange;
            return () => { if (change === onChange) change = undefined; };
        },
        watchTopologyDirectory: () => () => {},
    });
    const rawSettings = { piAgentDir: agentDir };
    resetActiveAccountSettingsSnapshotForTests();
    setActiveAccountSettingsSnapshot({ source: 'network', scopeKey: 'usage-controller', settingsVersion: 1, loadedAtMs: 1,
        rawSettings, settings: accountSettingsParse(rawSettings), settingsSecretsReadKeys: [] });
    const owner = { serverId: configuration.activeServerId, accountId: 'source-account', machineId: 'source-machine' };
    const scope = { serverId: 'source-home', accountId: owner.accountId };
    const installation = await readOrCreateInstallationIdentity();
    const token = `header.${Buffer.from(JSON.stringify({ sub: owner.accountId })).toString('base64url')}.signature`;
    const machine = new ApiMachineClient(token, { id: owner.machineId, encryptionMode: 'plain',
        metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 });
    const socket = createApiSessionSocketStub({ connected: true });
    let wakeHome = scope.serverId;
    const emitter = socket.emit.mockImplementation((event, wire) => {
        if (event === 'usage-sources-invalidated') applyUsageSocketUpdate(UsageSourcesInvalidationV1Schema.parse(wire), wakeHome, scope.accountId);
        return socket;
    });
    Reflect.set(machine, 'socket', socket);
    const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (new URL(String(url)).pathname === '/v1/account/profile') return { status: 200, data: { id: owner.accountId } };
        throw new Error('Unexpected collector Home request');
    });
    // The test observes pending durable captures while Home is unavailable.
    const post = vi.spyOn(axios, 'post').mockRejectedValue(new Error('Fixture Home ingest unavailable'));
    const fetchBoundary = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({
        features: {}, capabilities: { server: { usageAnalytics: { version: 1, eventsIngest: { path: '/v2/usage-events' },
            query: { path: '/v2/usage/query' }, legacy: { usageReportsPath: '/v2/usage-reports', usageQueryPath: '/v1/usage/query' },
        } } },
    }));
    const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
    const runtime = createNativeUsageDaemonRuntime({ authority: owner, installationId: installation.installationId,
        activeServerDir: directory, serverHttpBaseUrl: 'https://sources.home.test', token, storage, observation,
        budgetRegistry: new ExecutionBudgetRegistry(), readCredentials: async () => ({ token, encryption: null }),
        invalidateSources: () => machine.emitUsageSourcesInvalidated(),
    });
    const handlers = new Map<string, RpcHandler>();
    registerMachineUsageSourceRpcHandlers({ ...runtime.owner,
        rpcHandlerManager: { registerHandler: (method, handler) => { handlers.set(method, handler); } },
    });
    const lifetimeController = new AbortController();
    const lifetime: ServerAccountScopeLifetime = { scope, isCurrent: () => !lifetimeController.signal.aborted,
        onRetire: callback => {
            lifetimeController.signal.addEventListener('abort', callback, { once: true });
            return { dispose: () => lifetimeController.signal.removeEventListener('abort', callback) };
        },
    };
    const reads: string[] = [];
    let completedReads = 0;
    const placements: string[] = [];
    const context: RpcHandlerContext = { signal: lifetimeController.signal,
        machineAdmission: { actorAccountId: owner.accountId, custodianAccountId: owner.accountId, machineId: owner.machineId,
            installationId: installation.installationId, role: 'manage', encryptionMode: 'plain' },
        verifyMachineAdmissionCurrent: async () => lifetime.isCurrent(),
    };
    const executor = createActionExecutor({
        usageSourceAction: createUsageSourceActionPort({ serverId: scope.serverId, assertCurrent: caller => caller.signal?.throwIfAborted(),
            rpc: async request => {
                if (request.actionId === USAGE_SOURCE_DISCOVER_ACTION_ID || request.actionId === USAGE_SOURCE_GET_ACTION_ID) reads.push(request.actionId);
                try { return await handlers.get(request.actionId)!(request.input, context); }
                finally { completedReads++; }
            },
        }),
    } as ActionExecutorDeps);
    const placement = (label: string) => {
        const execute: typeof executor.execute = (actionId, input, caller) => {
            placements.push(label);
            return executor.execute(actionId, input, caller);
        };
        return acquireUsageSourcesPlacement({ machineId: owner.machineId, lifetime, executor }, execute);
    };
    const first = placement('first');
    const second = placement('second');
    let publications = 0;
    const unsubscribe = second.controller.subscribe(() => publications++);
    let unwatch: (() => void) | undefined;
    const failIfMissing = () => { if (!change) throw new Error('Collector did not attach the native file observer'); return change; };
    const append = async (index: number) => {
        const timestamp = at + index * 1000;
        await appendFile(sessionFile, JSON.stringify({ type: 'message', id: `inference-${index}`, parentId: null,
            timestamp: new Date(timestamp).toISOString(), message: { role: 'assistant', model: 'model', timestamp,
                usage: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12 }, content: [] },
        }) + '\n');
        failIfMissing()(sessionFile);
        return timestamp;
    };
    try {
        await first.controller.discover();
        unwatch = second.watch();
        const source = second.controller.getSnapshot().sources[0];
        expect(source).toMatchObject({ agent: { pluginId: 'happier.agent.pi' }, consent: 'disabled' });
        await runtime.owner.service.setConsent(source!.sourceId, true);
        await vi.waitFor(() => expect(change).toBeDefined());
        const firstAt = await append(1);
        await vi.waitFor(() => expect(second.controller.getSnapshot().sources[0]?.asOfMs).toBe(firstAt));
        expect(placements.at(-1)).toBe('first');
        first.controller[release]();
        const secondAt = await append(2);
        await vi.waitFor(() => expect(second.controller.getSnapshot().sources[0]?.asOfMs).toBe(secondAt));
        expect(placements.at(-1)).toBe('second');
        expect(reads.filter(read => read === USAGE_SOURCE_DISCOVER_ACTION_ID)).toHaveLength(1);
        expect(emitter.mock.calls.filter(([event]) => event === 'usage-sources-invalidated').length).toBeGreaterThan(0);

        const known = second.controller.getSnapshot().sources;
        const beforeUnrelated = reads.length;
        wakeHome = 'foreign-home';
        machine.emitUsageSourcesInvalidated();
        publishHomeAccountChange(scope.serverId, ['unrelated-session'], { changeKinds: ['session'] });
        expect(reads).toHaveLength(beforeUnrelated);
        expect(second.controller.getSnapshot().sources).toBe(known);

        const beforeEqualReads = completedReads;
        const beforeEqualPublications = publications;
        wakeHome = scope.serverId;
        machine.emitUsageSourcesInvalidated();
        await vi.waitFor(() => expect(completedReads).toBe(beforeEqualReads + 1));
        expect(publications).toBe(beforeEqualPublications);
        expect(second.controller.getSnapshot().sources).toBe(known);

        for (const recovery of ['connected', 'snapshot'] as const) {
            const beforeRecovery = completedReads;
            publishHomeAccountChange(scope.serverId, undefined, { source: recovery });
            await vi.waitFor(() => expect(completedReads).toBe(beforeRecovery + 1));
            expect(second.controller.getSnapshot().sources).toBe(known);
        }
        lifetimeController.abort();
        machine.emitUsageSourcesInvalidated();
        expect(reads).toHaveLength(beforeUnrelated + 3);
        expect(second.controller.getSnapshot()).toMatchObject({ retired: true, sources: [] });
    } finally {
        unsubscribe();
        first.dispose();
        unwatch?.();
        second.dispose();
        await runtime.dispose();
        await observation.dispose();
        await machine.shutdown();
        await admitted.dispose();
        get.mockRestore();
        post.mockRestore();
        fetchBoundary.mockRestore();
        resetActiveAccountSettingsSnapshotForTests();
        if (previousHome === undefined) delete process.env.HAPPIER_HOME_DIR;
        else process.env.HAPPIER_HOME_DIR = previousHome;
        reloadConfiguration();
        await rm(directory, { recursive: true, force: true });
    }
});
