import { definePlugin, deploymentTargetRoleWithNativeSelectorV1, DeploymentTargetRoleInputProtocolSchemasV1 } from '@happier-dev/plugin-sdk';
import { defineProtocolArray, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { ExternalActionRequestEnvelopeV1Schema, ExternalActionResponseEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ProjectDefinitionInspectOutputSchema } from '@happier-dev/protocol/actions/projectDefinitionActionFamily';
import { LocalServiceLauncherSnapshotV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { DeploymentDataPreviewParentV1ProtocolSchema } from '@happier-dev/protocol/plugins/contributions/deploymentTargets';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { SharedSavedSecretListOutputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { SavedSecretReferenceV1Schema } from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/protocol/scm';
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
const { resolveActionExecutionErrorMessage } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
const { t } = await import('@/text');
const { SUITE_BRANCH_PLUGIN_ID } = await import('@/sync/domains/workflows/workflowSuiteStartingState');

const MAILBOX = `project-service:${'a'.repeat(64)}`;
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
    const machine = { ...createPlainMachineRowFixture({ id: PLACE.machineId, accountId: 'account-a' }), presenceProtocolVersion: 1 as const };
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

it('offers only named scripts of the Project whose folder the suite runs in', async () => {
    const asked: unknown[] = [];
    const manifest = { version: 1, scripts: { 'db:reset': { execution: 'portable', source: { kind: 'command', command: 'pnpm db:reset' } } } };
    homes.answer(homeId, 'POST /v1/actions/projects.inspect', { select: body => {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
        asked.push(envelope.input);
        return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'projects.inspect', requestId: envelope.requestId, execution: { ok: true,
            result: ProjectDefinitionInspectOutputSchema.parse({ revision: 'one', importCandidates: [],
                detection: { entries: [{ usage: 'script', source: { kind: 'native', tool: 'package_script', file: 'package.json', target: 'test' } }],
                    toolchains: [], devcontainers: [], coverage: 'complete', diagnostics: [] },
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
        }, {
            id: 'managed:ready', source: 'managed_service', sourceClass: { kind: 'managed_service', managedServiceId: 'ready' },
            machineId: PLACE.machineId, title: 'Ready web', confidence: 'high', state: 'available', actions: ['manage'],
            readiness: 'ready', endpointUrl: 'http://127.0.0.1:5173',
        }, {
            id: MAILBOX, source: 'managed_service', sourceClass: { kind: 'managed_service', managedServiceId: 'mailbox' },
            machineId: PLACE.machineId, title: 'mailpit', confidence: 'high', state: 'available', serviceState: 'running', actions: ['manage'],
        }, {
            id: 'managed:waiting', source: 'managed_service', sourceClass: { kind: 'managed_service', managedServiceId: 'waiting' },
            machineId: PLACE.machineId, title: 'Waiting web', confidence: 'high', state: 'available', actions: ['manage'],
            readiness: 'not_ready', endpointUrl: 'http://127.0.0.1:5174',
        }] }) };
    });
    const sources = await openSources();
    const services = await sources.readServices(signal());

    expect(requests).toEqual([expect.objectContaining({ workspaceRoot: PLACE.directory })]);
    expect(services).toEqual([expect.objectContaining({ id: 'project-service:shop', name: 'shop-web', command: 'pnpm dev',
        input: expect.objectContaining({ targetId: { kind: 'literal', value: 'project-service:shop' }, machineId: { kind: 'literal', value: PLACE.machineId } }) })]);
    // A mailbox that runs already can't be started, but the suite can still name it.
    expect(await sources.readProjectServices(signal())).toEqual([{ id: MAILBOX, name: 'mailpit', command: null }]);
    expect(await sources.readServiceReadyUrl('managed:ready', signal())).toBe('http://127.0.0.1:5173');
    expect(await sources.readServiceReadyUrl('managed:waiting', signal())).toBeNull();
    expect(await sources.readServiceReadyUrl('managed:absent', signal())).toBeNull();
});

it('reads a recording of the folder as text', async () => {
    const paths: unknown[] = [];
    rpc.machine.mockImplementation(async (request: Readonly<{ method: string }>) => request.method === RPC_METHODS.STAT_FILE
        ? { success: true, exists: true, kind: 'file', sizeBytes: 10, modifiedMs: 1 } : undefined);
    await answerExternalActionAccountForHome(homes, homeId, { machineId: PLACE.machineId, actionId: 'daemon.filesystem.readFile', tokenEpoch: 0,
        execute: async input => { paths.push(input); return { success: true, content: Buffer.from('{"log":{}}').toString('base64') }; } });

    const { createHash } = await import('node:crypto');
    expect(await (await openSources()).readFile('.happier/recordings/checkout.har', signal())).toMatchObject({
        text: '{"log":{}}', hash: createHash('sha256').update('{"log":{}}').digest('hex'),
    });
    expect(paths).toEqual([expect.objectContaining({ path: '/repo/.happier/recordings/checkout.har' })]);
});

it('takes a local database only from a service of a Compose file', async () => {
    const compose = { kind: 'native', tool: 'compose', file: 'compose.yml', target: 'cache' } as const;
    const manifest = { version: 1, services: {
        postgres: { source: { ...compose, target: 'postgres' } }, web: { source: { kind: 'command', command: 'pnpm dev' } },
    } };
    homes.answer(homeId, 'POST /v1/actions/projects.inspect', { select: body => {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
        return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'projects.inspect', requestId: envelope.requestId, execution: { ok: true,
            result: ProjectDefinitionInspectOutputSchema.parse({ revision: 'one', importCandidates: [],
                detection: { entries: [], toolchains: [], devcontainers: [], coverage: 'complete', diagnostics: [] },
                definition: { basis: { kind: 'present', hash: 'a'.repeat(64) }, document: { status: 'valid', diagnostics: [], manifest } },
                effectiveDefinition: { effectiveManifest: manifest, origins: [] } }) } }) };
    } });
    const target = (id: string, title: string, selection: unknown) => ({ id, source: 'managed_service', sourceClass: { kind: 'managed_service', managedServiceId: id }, machineId: PLACE.machineId, title,
        confidence: 'high', state: 'available', actions: ['start'], declaration: { workspaceRefId: 'checkout-a', selection } });
    rpc.machine.mockImplementation(async (request: Readonly<{ method: string; signal?: AbortSignal }>) => request.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT
        ? { protocolVersion: 1, snapshot: LocalServiceLauncherSnapshotV1Schema.parse({ v: 1, machineId: PLACE.machineId, updatedAt: 1, targets: [
            target('one', 'postgres', { kind: 'manifest', name: 'postgres' }), target('two', 'web', { kind: 'manifest', name: 'web' }), target('three', 'cache', { kind: 'native', source: compose }),
        ] }) }
        : new Promise(resolve => request.signal?.addEventListener('abort', () => resolve({ protocolVersion: 1, changed: false }), { once: true })));

    expect((await (await openSources()).readDatabaseServices(signal())).map(({ name, service }) => ({ name, service }))).toEqual([
        { name: 'postgres', service: { kind: 'manifest', name: 'postgres' } }, { name: 'cache', service: { kind: 'native', source: compose } },
    ]);
});

it('lets the person choose a file inside the folder the suite runs in', async () => {
    const { Modal } = await import('@/modal');
    let path: string | null = '/repo/tests/Maps answers.har';
    const show = vi.spyOn(Modal, 'show').mockImplementation(({ props }) => {
        (props as Readonly<{ onResolve: (path: string | null) => void }>).onResolve(path);
        return 'picker';
    });
    try {
        const sources = await openSources();
        expect(await sources.chooseFile()).toBe('tests/Maps answers.har');
        expect(show.mock.calls[0]?.[0].props).toMatchObject({ machineId: PLACE.machineId, serverId, rootDirectoryPath: PLACE.directory, selectionMode: 'file' });
        path = '/elsewhere/maps.har';
        expect(await sources.chooseFile()).toBeNull();
        path = null;
        expect(await sources.chooseFile()).toBeNull();
    } finally { show.mockRestore(); }
});

it('tells which contents a recording has at this moment, or that there is none yet', async () => {
    const asked: unknown[] = [];
    let answer: unknown = { success: true, exists: true, kind: 'file', sizeBytes: 10, modifiedMs: 1, contentHash: 'b'.repeat(64) };
    rpc.machine.mockImplementation(async ({ method, payload }: Readonly<{ method: string; payload: unknown }>) => {
        if (method !== RPC_METHODS.STAT_FILE) return undefined;
        asked.push(payload);
        return answer;
    });
    const sources = await openSources();
    const path = '.happier/recordings/google-maps.har';

    expect(await sources.readRecordingHash(path, signal())).toBe('b'.repeat(64));
    expect(asked).toEqual([expect.objectContaining({ includeContentHash: true })]);
    answer = { success: true, exists: false };
    expect(await sources.readRecordingHash(path, signal())).toBe('absent');
    // A file that can't be looked at is never taken for one that isn't there.
    answer = { success: false, error: 'Not allowed', errorCode: 'permission_denied' };
    await expect(sources.readRecordingHash(path, signal())).rejects.toMatchObject({ code: 'permission_denied' });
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

it.each(['target_unavailable', RPC_ERROR_CODES.METHOD_NOT_AVAILABLE])('names the computer that is off when saved answers cannot be read (%s)', async errorCode => {
    const refusal = { ok: false as const, error: 'Request failed.', errorCode };
    rpc.machine.mockImplementation(async (request: Readonly<{ method: string }>) => request.method === RPC_METHODS.STAT_FILE
        ? { success: true, exists: true, kind: 'file', sizeBytes: 10, modifiedMs: 1 } : undefined);
    await answerExternalActionAccountForHome(homes, homeId, { machineId: PLACE.machineId, actionId: 'daemon.filesystem.readFile', tokenEpoch: 0,
        execute: async () => refusal, failure: () => refusal });
    const sources = await openSources();
    const read = () => sources.readFile('.happier/recordings/checkout.har', signal()).then(() => null, (error: unknown) => resolveActionExecutionErrorMessage(error, ''));
    const setActive = (active: boolean) => storage.getState().applyMachineActivityUpdates([{ id: PLACE.machineId, active, activeAt: Date.now() }], { sourceServerId: serverId });

    setActive(true);
    expect(await read()).toBe(t('errors.actionTargetUnavailable'));
    setActive(false);
    expect(await read()).toBe(t('errors.machineNotAnsweringNamed', { machine: sources.machineName! }));
});

it('compares the current recording to its exact committed file', async () => {
    const path = '.happier/recordings/checkout.har';
    const text = '{"log":{"entries":[]}}';
    const bytes = Buffer.from(text);
    const { createHash } = await import('node:crypto');
    const version = (file: Buffer) => ({ success: true, contentBase64: file.toString('base64'), sizeBytes: file.length,
        sha256: createHash('sha256').update(file).digest('hex') });
    let workingReadable = true;
    let repository = true;
    let committed: ReturnType<typeof version> | { success: false; errorCode: string } = version(bytes);
    rpc.machine.mockImplementation(async ({ method, payload }: Readonly<{ method: string; payload: unknown }>) => {
        if (method === RPC_METHODS.STAT_FILE) return { success: true, exists: true, kind: 'file', sizeBytes: bytes.length, modifiedMs: 1 };
        if (method === RPC_METHODS.SCM_STATUS_SNAPSHOT) return repository ? { success: true, snapshot: { repo: { rootPath: '/' } } }
            : { success: false, error: 'Not a repository', errorCode: SCM_OPERATION_ERROR_CODES.NOT_REPOSITORY };
        if (method === RPC_METHODS.SCM_FILE_READ) {
            expect(payload).toMatchObject({ cwd: PLACE.directory, path: `repo/${path}`, selector: { side: 'before', area: 'included' } });
            return committed;
        }
        return undefined;
    });
    await answerExternalActionAccountForHome(homes, homeId, { machineId: PLACE.machineId, actionId: 'daemon.filesystem.readFile', tokenEpoch: 0,
        execute: async input => {
            expect(input).toMatchObject({ path: `${PLACE.directory}/${path}` });
            return workingReadable
                ? { success: true, content: bytes.toString('base64') }
                : { success: false, error: 'Recording unavailable', errorCode: 'permission_denied' };
        } });
    const sources = await openSources();
    expect(await sources.readRecordingCommit(path, signal())).toBe(true);
    committed = version(Buffer.from('{"log":{"entries":[{}]}}'));
    expect(await sources.readRecordingCommit(path, signal())).toBe(false);
    committed = { success: false, errorCode: 'not_found' };
    expect(await sources.readRecordingCommit(path, signal())).toBe(false);
    committed = { success: false, errorCode: 'blob_unavailable' };
    await expect(sources.readRecordingCommit(path, signal())).rejects.toMatchObject({ code: 'blob_unavailable' });
    repository = false;
    expect(await sources.readRecordingCommit(path, signal())).toBeNull();
    repository = true;
    committed = version(bytes);
    workingReadable = false;
    await expect(sources.readRecordingCommit(path, signal())).rejects.toMatchObject({ code: 'permission_denied' });
});

it('offers the databases of the saved Environments under the names people gave them', async () => {
    const pluginId = SUITE_BRANCH_PLUGIN_ID;
    const execution = { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activate' } } as const;
    const closed = { type: 'object', properties: {}, additionalProperties: false } as const;
    const nativeSelectorSchema = { ...closed, properties: { branchId: { type: 'string', minLength: 1 } } } as const;
    const roleSchema = (role: 'branches.list' | 'branches.create' | 'branches.delete') =>
        deploymentTargetRoleWithNativeSelectorV1(DeploymentTargetRoleInputProtocolSchemasV1[role].jsonSchema, nativeSelectorSchema);
    const name = defineProtocolString();
    const read = { title: 'List branches', execution, surfaces: ['ui'], dangerLevel: 'safe', readOnly: true, inputSchema: roleSchema('branches.list'),
        resultSchema: defineProtocolObject({ branches: defineProtocolArray(defineProtocolObject({ branchId: name, name }, { policy: 'closed' })),
            previewParent: DeploymentDataPreviewParentV1ProtocolSchema.optional(), nextCursor: name.optional() }, { policy: 'closed' }),
        run: async (input: unknown) => typeof input === 'object' && input !== null && 'cursor' in input && input.cursor === 'next'
            ? { branches: [{ branchId: 'snapshot', name: 'Snapshot' }] }
            : { branches: [{ branchId: 'main', name: 'Main' }], nextCursor: 'next' } } as const;
    const write = { ...read, readOnly: false, dangerLevel: 'writesRemote', confirmation: { title: 'Change database?' } } as const;
    const databasePlugin = (id: string) => definePlugin({ id, version: '1.0.0', displayName: 'Preview database',
        actions: { parents: read, create: { ...write, inputSchema: roleSchema('branches.create') },
            remove: { ...write, inputSchema: roleSchema('branches.delete'), dangerLevel: 'destructive' } },
        deploymentTargets: { database: { role: 'data', title: 'Example Postgres', targetKind: 'database', icon: 'server-outline', targetSchema: closed, linkSchema: closed, nativeSelectorSchema,
            dataV1: { branches: { listAction: 'parents', create: 'create', delete: 'remove', previewChoices: true } } } } });
    const plugin = databasePlugin(pluginId);
    const otherPluginId = 'com.example.preview-database';
    const otherPlugin = databasePlugin(otherPluginId);
    const account = await captureLazyActionAccountContext(serverId);
    try {
        await installPortableAccountPluginReleaseForTest({ manifest: plugin.manifest, activate: api => plugin.activateAccount(api, execution.account),
            additionalPlugins: [{ manifest: otherPlugin.manifest, activate: api => otherPlugin.activateAccount(api, execution.account) }],
            accountLifetime: account.accountLifetime, publishProjection: true });
        const { runtimeTargetLinkId: _runtime, ...environment } = createDeploymentEnvironmentHeaderV1({ serverId, owner: { kind: 'account', accountId: 'account-a' } });
        const link = createDeploymentTargetLinkHeaderV1({ id: 'data-link', environmentId: environment.id, role: 'data', targetKind: 'database', machines: [], members: [],
            source: { kind: 'plugin', contribution: { pluginId, localId: 'database' } } });
        const otherLink = createDeploymentTargetLinkHeaderV1({ id: 'other-link', environmentId: environment.id, role: 'data', targetKind: 'database', machines: [], members: [],
            source: { kind: 'plugin', contribution: { pluginId: otherPluginId, localId: 'database' } } });
        const { content } = createDeploymentEnvironmentDetailV1({ environment, targetLinks: [] });
        if (!environment.controllerMachineId) throw new Error('Expected the Deployment controller');
        await answerExternalActionAccountForHome(homes, homeId, {
            machineId: environment.controllerMachineId, actionId: 'action.invoke', tokenEpoch: 0,
            requesterInvocation: 'required', execute: async raw => {
                const { getActionSpec } = await import('@happier-dev/protocol/actions/actionSpecs');
                const invocation = getActionSpec('action.invoke').inputSchema.parse(raw);
                expect(invocation.action).toEqual({ pluginId, localId: 'parents' });
                expect(invocation.input).toMatchObject({
                    targetLinkId: link.id, providerIdentity: { providerResourceId: 'internal-project-id' },
                });
                return read.resultSchema.parse(await read.run(invocation.input));
            },
        });
        await account.createArtifactDocument({ artifactId: environment.contentArtifactId,
            header: { kind: 'deployment-environment.v1', title: environment.id }, body: JSON.stringify(content) });
        await account.createArtifactDocument({ artifactId: link.contentArtifactId, header: { kind: 'deployment-target-link.v1', title: 'Customer database' }, body: JSON.stringify({
            providerIdentity: { providerAccountId: 'organization', providerResourceId: 'internal-project-id', providerEnvironment: 'main' },
            providerEnvironment: { kind: 'native', selection: { branchId: 'main' } },
            credentialPrincipal: { kind: 'account', accountId: 'account-a', purpose: { consumer: { pluginId, localId: 'link' }, purpose: 'database.manage' },
                target: { kind: 'account', account: { service: { pluginId, localId: 'database' }, accountId: 'token' } } } }) });
        const path = '/v1/deployments/environments';
        homes.answer(homeId, path, { body: { ok: true, items: [environment], nextCursor: null } });
        homes.answer(homeId, `${path}/${environment.id}`, { body: { ok: true, environment, targetLinks: [otherLink, link] } });

        const sources = await openSources(true);
        expect(await sources.readDatabases(signal())).toEqual([
            { environmentId: environment.id, targetLinkId: 'data-link', name: 'Customer database', platform: 'Example Postgres' }]);
        const linkChoice = { environmentId: environment.id, targetLinkId: 'data-link' };
        expect(await sources.readDatabaseParents(linkChoice, signal())).toEqual({
            linkedParentId: 'main', branches: [{ branchId: 'main', name: 'Main' }], nextCursor: 'next',
        });
        expect(await sources.readDatabaseParents({ ...linkChoice, cursor: 'next' }, signal())).toEqual({
            linkedParentId: 'main', branches: [{ branchId: 'snapshot', name: 'Snapshot' }], nextCursor: null,
        });

        homes.answer(homeId, `${path}/${environment.id}`, { body: { ok: true, environment, targetLinks: [otherLink] } });
        expect(await sources.readDatabases(signal())).toEqual([]);
        // An Environment that can't be read isn't one without a database.
        homes.answer(homeId, `${path}/${environment.id}`, { status: 403, body: { ok: false, error: 'deployment_access_denied' } });
        await expect(sources.readDatabases(signal())).rejects.toMatchObject({ code: 'deployment_access_denied' });
    } finally { account.dispose(); }
});

it('reads matching database variable names for the project launcher targets', async () => {
    rpc.machine.mockResolvedValue({ protocolVersion: 1, snapshot: {
        v: 1, machineId: PLACE.machineId, updatedAt: 1, targets: [{
            id: 'database', source: 'managed_service', machineId: PLACE.machineId, title: 'Postgres',
            confidence: 'high', state: 'available', actions: ['start'], runDatabaseVariables: ['DATABASE_URL'],
        }, {
            id: 'app', source: 'managed_service', machineId: PLACE.machineId, title: 'App',
            confidence: 'high', state: 'available', actions: ['start'],
        }],
    } });
    expect(await (await openSources()).readRunDatabaseVariables(signal())).toEqual({ database: ['DATABASE_URL'] });
    expect(rpc.machine).toHaveBeenCalledWith(expect.objectContaining({
        method: RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT,
        payload: expect.objectContaining({ scope: 'workspace', workspaceRoot: PLACE.directory, projection: 'run_database_sources' }),
    }));
});

it('names the Saved Secrets a run may use, each with the reference a suite can save', async () => {
    const entry = (over: Readonly<Record<string, unknown>>) => ({ source: 'personal', relationship: 'owner', kind: 'apiKey', encryptionMode: 'plain', revision: 7, materialStatus: 'ready',
        capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true }, ...over });
    homes.answer(homeId, 'GET /v1/account/saved-secrets/resources', { body: SharedSavedSecretListOutputV1Schema.parse({ resources: [
        entry({ ref: 'own-key', name: 'Pay sandbox' }),
        entry({ ref: formatSharedSavedSecretRefV1('00000000-0000-4000-8000-000000000009'), name: 'Team sandbox', source: 'shared_resource' }),
        entry({ ref: 'not-mine-to-use', name: 'Locked', capabilities: { use: false, rename: false, rotate: false, manageAccess: false, delete: false } }),
    ] }) });
    const secrets = await (await openSources()).readSavedSecrets(signal());
    expect(secrets.map(({ name }) => name)).toEqual(['Pay sandbox', 'Team sandbox']);
    for (const { secret } of secrets) expect(SavedSecretReferenceV1Schema.safeParse(secret).success).toBe(true);
});
