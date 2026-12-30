import { definePlugin, deploymentTargetRoleWithNativeSelectorV1, DeploymentTargetRoleInputProtocolSchemasV1 } from '@happier-dev/plugin-sdk';
import { defineProtocolArray, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { ExternalActionRequestEnvelopeV1Schema, ExternalActionResponseEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ProjectDefinitionInspectOutputSchema } from '@happier-dev/protocol/actions/projectDefinitionActionFamily';
import { LocalServiceLauncherSnapshotV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { DeploymentDataPreviewParentV1ProtocolSchema } from '@happier-dev/protocol/plugins/contributions/deploymentTargets';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { WorkspaceRefV1WriteSchema } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { loadVitestModuleForNodeRequire } from '@/dev/vitestRnShim';

const rpc = vi.hoisted(() => ({ machine: vi.fn() }));
// Only the computer's transport and the Home's HTTP are replaced; the stores, Actions and readers stay real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => (
    (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(rpc.machine)));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
installDisconnectedServerSocketBoundary();
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await loadSyncSingletonForTests();
const executorBridge = await loadVitestModuleForNodeRequire(
    new URL('../../../sync/ops/actions/defaultActionExecutor.ts', import.meta.url), () => import('@/sync/ops/actions/defaultActionExecutor'));
afterAll(() => executorBridge.dispose());
const { storage } = await import('@/sync/domains/state/storage');
const { resetLocalServiceLauncherStoreForTests } = await import('@/sync/domains/local/services/launch/sharedStore');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
const { useSuiteStartingStateSources } = await import('./useSuiteStartingStateSources');

const PLACE = { machineId: 'machine-a', directory: '/repo' };
let homeId: string;
let serverId: string;
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;

beforeEach(async () => {
    await homes.reset();
    rpc.machine.mockReset();
    homeId = await homes.addHome({ name: 'Home', serverUrl: 'https://suite-start.test', accountId: 'account-a', serverIdentityId: 'srv_suite_start', currentAccount: true });
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    serverId = resolveServerProfileScopeIdForIdentifier(homeId);
    const machine = createPlainMachineRowFixture({ id: PLACE.machineId, accountId: 'account-a' });
    homes.answer(homeId, 'GET /v1/machines', { body: [machine] });
    homes.answer(homeId, `GET /v1/machines/${machine.id}`, { body: { machine } });
    connection = await restoreServerAccountForTest({ serverUrl: 'https://suite-start.test', accountId: 'account-a', serverIdentityId: 'srv_suite_start',
        credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) }, request: homes.request });
    applyProjectAccountRowsFixture(storage, { workspaceRefs: [
        WorkspaceRefV1WriteSchema.parse({ id: 'other', serverId, machineId: PLACE.machineId, rootPath: '/other', createdAtMs: 1 }),
        WorkspaceRefV1WriteSchema.parse({ id: 'checkout-a', serverId, machineId: PLACE.machineId, rootPath: PLACE.directory, createdAtMs: 1 }),
    ] });
});
afterEach(async () => {
    resetLocalServiceLauncherStoreForTests();
    await standardCleanup();
    if (connection) { await connection.dispose(); connection = null; installHomeGovernanceBoundaries(homes); }
});

const signal = () => new AbortController().signal;
async function openSources(databases = false) {
    const hook = await renderHook(() => useSuiteStartingStateSources({ serverId, ...PLACE }, null, databases));
    await vi.waitFor(() => expect(hook.getCurrent()).not.toBeNull());
    return hook.getCurrent()!;
}

it('offers the scripts of the Project whose folder the suite runs in', async () => {
    const asked: unknown[] = [];
    const manifest = { version: 1, scripts: { 'db:reset': { execution: 'portable', source: { kind: 'command', command: 'pnpm db:reset' } } } };
    homes.answer(homeId, 'POST /v1/actions/projects.inspect', { select: body => {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
        asked.push(envelope.input);
        return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'projects.inspect', requestId: envelope.requestId, execution: { ok: true,
            result: ProjectDefinitionInspectOutputSchema.parse({ revision: 'one', importCandidates: [],
                detection: { entries: [], toolchains: [], devcontainers: [], coverage: 'complete', diagnostics: [] },
                definition: { basis: { kind: 'present', hash: 'a'.repeat(64) }, document: { status: 'valid', diagnostics: [], manifest } },
                effectiveDefinition: { effectiveManifest: manifest, origins: [] } }) } }) };
    } });
    const sources = await openSources();
    const workspace = { serverId, workspaceId: 'checkout-a', machineId: PLACE.machineId, rootPath: PLACE.directory };

    expect(await sources.readScripts(signal())).toEqual([expect.objectContaining({ name: 'db:reset', command: 'pnpm db:reset' })]);
    expect(asked).toEqual([expect.objectContaining({ workspace })]);
    expect(sources.context).toEqual({ workspace: { kind: 'literal', value: workspace } });
});

it('offers the services the computer can start in that folder', async () => {
    const requests: unknown[] = [];
    rpc.machine.mockImplementation(async (request: Readonly<{ method: string; payload: unknown; signal?: AbortSignal }>) => {
        if (request.method !== RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT) {
            return new Promise(resolve => request.signal?.addEventListener('abort', () => resolve({ protocolVersion: 1, changed: false }), { once: true }));
        }
        requests.push(request.payload);
        return { protocolVersion: 1, snapshot: LocalServiceLauncherSnapshotV1Schema.parse({ v: 1, machineId: PLACE.machineId, updatedAt: 1, targets: [{
            id: 'project-service:shop', source: 'managed_service', sourceClass: { kind: 'managed_service', managedServiceId: 'shop' }, commandPreview: 'pnpm dev', machineId: PLACE.machineId, title: 'shop-web', confidence: 'high', state: 'available', actions: ['start'],
        }] }) };
    });
    const services = await (await openSources()).readServices(signal());

    expect(requests).toEqual([expect.objectContaining({ workspaceRoot: PLACE.directory })]);
    expect(services).toEqual([expect.objectContaining({ id: 'project-service:shop', name: 'shop-web', command: 'pnpm dev',
        input: expect.objectContaining({ targetId: { kind: 'literal', value: 'project-service:shop' }, machineId: { kind: 'literal', value: PLACE.machineId } }) })]);
});

it('reads a recording of the folder as text', async () => {
    const paths: unknown[] = [];
    rpc.machine.mockImplementation(async (request: Readonly<{ method: string }>) => request.method === RPC_METHODS.STAT_FILE
        ? { success: true, exists: true, kind: 'file', sizeBytes: 10, modifiedMs: 1 } : undefined);
    await answerExternalActionAccountForHome(homes, homeId, { machineId: PLACE.machineId, actionId: 'daemon.filesystem.readFile', tokenEpoch: 0,
        execute: async input => { paths.push(input); return { success: true, content: Buffer.from('{"log":{}}').toString('base64') }; } });

    expect(await (await openSources()).readFile('.happier/recordings/checkout.har', signal())).toBe('{"log":{}}');
    expect(paths).toEqual([expect.objectContaining({ path: '/repo/.happier/recordings/checkout.har' })]);
});

it('preserves the typed Home refusal when reading saved answers', async () => {
    rpc.machine.mockImplementation(async (request: Readonly<{ method: string }>) => request.method === RPC_METHODS.STAT_FILE
        ? { success: true, exists: true, kind: 'file', sizeBytes: 10, modifiedMs: 1 } : undefined);
    const refusal = { ok: false as const, error: 'Request failed.', errorCode: 'server_unreachable' };
    await answerExternalActionAccountForHome(homes, homeId, { machineId: PLACE.machineId, actionId: 'daemon.filesystem.readFile', tokenEpoch: 0,
        execute: async () => refusal, failure: () => refusal });

    const sources = await openSources();
    await expect(sources.readFile('.happier/recordings/checkout.har', signal())).rejects.toMatchObject({ code: refusal.errorCode });
});

it('offers the databases of the saved Environments under the names people gave them', async () => {
    const pluginId = 'com.example.preview-database';
    const execution = { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activate' } } as const;
    const closed = { type: 'object', properties: {}, additionalProperties: false } as const;
    const nativeSelectorSchema = { ...closed, properties: { branchId: { type: 'string', minLength: 1 } } } as const;
    const roleSchema = (role: 'branches.list' | 'branches.create' | 'branches.delete') =>
        deploymentTargetRoleWithNativeSelectorV1(DeploymentTargetRoleInputProtocolSchemasV1[role].jsonSchema, nativeSelectorSchema);
    const name = defineProtocolString();
    const read = { title: 'List branches', execution, surfaces: ['ui'], dangerLevel: 'safe', readOnly: true, inputSchema: roleSchema('branches.list'),
        resultSchema: defineProtocolObject({ branches: defineProtocolArray(defineProtocolObject({ name }, { policy: 'closed' })),
            previewParent: DeploymentDataPreviewParentV1ProtocolSchema.optional() }, { policy: 'closed' }),
        run: async () => ({ branches: [] }) } as const;
    const write = { ...read, readOnly: false, dangerLevel: 'writesRemote', confirmation: { title: 'Change database?' } } as const;
    const plugin = definePlugin({ id: pluginId, version: '1.0.0', displayName: 'Preview database',
        actions: { parents: read, create: { ...write, inputSchema: roleSchema('branches.create') },
            remove: { ...write, inputSchema: roleSchema('branches.delete'), dangerLevel: 'destructive' } },
        deploymentTargets: { database: { role: 'data', title: 'Example Postgres', targetKind: 'database', icon: 'server-outline', targetSchema: closed, linkSchema: closed, nativeSelectorSchema,
            dataV1: { branches: { listAction: 'parents', create: 'create', delete: 'remove', previewChoices: true } } } } });
    const account = await captureLazyActionAccountContext(serverId);
    try {
        await installPortableAccountPluginReleaseForTest({ manifest: plugin.manifest, activate: api => plugin.activateAccount(api, execution.account),
            accountLifetime: account.accountLifetime, publishProjection: true });
        const { runtimeTargetLinkId: _runtime, ...environment } = createDeploymentEnvironmentHeaderV1({ serverId, owner: { kind: 'account', accountId: 'account-a' } });
        const link = createDeploymentTargetLinkHeaderV1({ id: 'data-link', environmentId: environment.id, role: 'data', targetKind: 'database', machines: [], members: [],
            source: { kind: 'plugin', contribution: { pluginId, localId: 'database' } } });
        const { content } = createDeploymentEnvironmentDetailV1({ environment, targetLinks: [] });
        await account.createArtifactDocument({ artifactId: environment.contentArtifactId,
            header: { kind: 'deployment-environment.v1', title: environment.id }, body: JSON.stringify(content) });
        await account.createArtifactDocument({ artifactId: link.contentArtifactId, header: { kind: 'deployment-target-link.v1', title: 'Customer database' }, body: JSON.stringify({
            providerIdentity: { providerAccountId: 'organization', providerResourceId: 'internal-project-id', providerEnvironment: 'main' },
            providerEnvironment: { kind: 'native', selection: { branchId: 'main' } },
            credentialPrincipal: { kind: 'account', accountId: 'account-a', purpose: { consumer: { pluginId, localId: 'link' }, purpose: 'database.manage' },
                target: { kind: 'account', account: { service: { pluginId, localId: 'database' }, accountId: 'token' } } } }) });
        const path = '/v1/deployments/environments';
        homes.answer(homeId, path, { body: { ok: true, items: [environment], nextCursor: null } });
        homes.answer(homeId, `${path}/${environment.id}`, { body: { ok: true, environment, targetLinks: [link] } });

        expect(await (await openSources(true)).readDatabases(signal())).toEqual([
            { environmentId: environment.id, targetLinkId: 'data-link', name: 'Customer database', platform: 'Example Postgres' }]);
    } finally { account.dispose(); }
});
