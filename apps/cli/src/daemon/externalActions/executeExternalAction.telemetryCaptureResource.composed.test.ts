import { installationRecipientFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createHash } from 'node:crypto';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { createPostgresqlObservationNormalizer } from '@happier-dev/databases/postgresql';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { beforeEach, afterEach, expect, it, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import nacl from 'tweetnacl';
import { createPluginTestkit, createTestResourceInvocationContext } from '@happier-dev/plugin-sdk/testing';
import { localCaptureBackground } from '../../../../../packages/plugins/telemetry/src/background.js';
import { createCaptureResourceRuntime } from '../../../../../packages/plugins/telemetry/src/resources.js';
import { createCaptureRuntime } from '../../../../../packages/plugins/telemetry/src/runtime.js';
import { captureMigrations } from '../../../../../packages/plugins/telemetry/src/store/capture.js';
import { startTelemetryCollector } from '../../../../../packages/plugins/telemetry/src/telemetry/collector.js';
import { createCaptureSqliteFixture } from '../../../../../packages/plugins/telemetry/src/testing/sqlite.js';
import { plugin as workbench } from '../../../../../packages/plugins/database-workbench/src/manifest.js';
import { definePlugin, type JsonValue } from '@happier-dev/plugin-sdk';
import type { DatabaseWorktreeTargetV1 } from '@happier-dev/plugin-sdk/database';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import {
    computeExternalActionRequestEnvelopeDigestV1,
    createActionExecutor,
    openExternalActionResponseV2,
    sealExternalActionRequestV2,
} from '@happier-dev/protocol/actions';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DATABASE_ACCESS_READ_ACTION_ID_V1, DATABASE_ACCESS_SET_ACTION_ID_V1, DATABASE_CAPTURE_LIST_ACTION_BY_VIEW_V1, DATABASE_CAPTURE_STATUS_ACTION_ID_V1, TELEMETRY_EVENTS_LIVE_ACTION_ID_V1, TELEMETRY_EVENTS_TREND_ACTION_ID_V1, TELEMETRY_METRICS_READ_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { ActionExecuteResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { DATABASE_CAPTURE_RESOURCE_ID_V1, TELEMETRY_REQUESTS_WINDOW_MS_V1 } from '@happier-dev/database-protocol';
import { projectDeploymentReadAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentReadAdmissionV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { computeMachineInstallationKeyFingerprintV1 } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import { sealExternalActionRequesterAccountContextV1, sealManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { DaemonPluginUiResourceReadResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { createStablePluginStorageService } from '@/plugins/runtime/context/storage';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { encodeStoredCredentials } from '@/persistence';
import type { RpcHandler } from '@/api/rpc/types';
import * as installationIdentity from '@/daemon/identity/store';
import { prepareRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { registerDaemonContributionRegistryProjectionHandler } from '@/rpc/handlers/daemonContributionRegistryProjection';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createDaemonExternalActionTargetResolver } from './daemonExternalActionTargetResolver';
import { executeExternalAction } from './executeExternalAction';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationIdentity, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const credentials = vi.hoisted(() => ({ token: `e30.${Buffer.from(JSON.stringify({ sub: 'capture-owner' })).toString('base64url')}.signature`, encryption: null }));
// Stored credentials are an OS boundary. Action transport, registry and Resource custody run in process.
vi.mock('@/persistence', async original => ({ ...await original<typeof import('@/persistence')>(), readStoredCredentials: async () => credentials }));
afterEach(() => resetActiveAccountSettingsSnapshotForTests());

it.each([['worktree', 'endpoints', 'retained producer'], ['environment', 'endpoints', 'retained producer'],
    ['environment', 'costs', 'retained producer'], ['environment', 'metrics', 'retained producer'],
    ['environment', 'status', 'retained producer'], ['environment', 'live', 'real collector'], ['environment', 'trend', 'real collector'], ['environment', 'services', 'retained producer'],
    ['worktree', 'queries', 'distinct Account with access'], ['worktree', 'queries', 'distinct Account without its own launch'],
    ['worktree', 'queries', 'Agent Session ceiling'], ['worktree', 'queries', 'cross-person target']] as const)(
    'reads selected %s %s through signed Resource custody (%s)', async (kind, view, scenario) => {
    const action = parseQualifiedPluginActionId(view === 'live' ? TELEMETRY_EVENTS_LIVE_ACTION_ID_V1
        : view === 'trend' ? TELEMETRY_EVENTS_TREND_ACTION_ID_V1
        : view === 'status' ? DATABASE_CAPTURE_STATUS_ACTION_ID_V1
        : view === 'services' ? TELEMETRY_METRICS_READ_ACTION_ID_V1 : DATABASE_CAPTURE_LIST_ACTION_BY_VIEW_V1[view])!;
    const pluginId = action.pluginId;
    const localId = DATABASE_CAPTURE_RESOURCE_ID_V1;
    const serverIdentityId = 'srv_capture';
    const machineId = 'capture-machine';
    const installationId = 'fixture-installation';
    const environmentId = 'chosen-environment';
    const environmentIds = view === 'services' ? [environmentId, 'mounted-neighbor'] : [environmentId];
    const accountId = kind === 'worktree' ? 'capture-owner' : 'team-reader';
    const requesterId = scenario === 'distinct Account without its own launch' ? 'ungranted-reader' : view === 'queries' ? 'worktree-reader' : accountId;
    const foreignCredentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: requesterId })).toString('base64url')}.signature`, encryption: null };
    const readAccess = parseQualifiedPluginActionId(DATABASE_ACCESS_READ_ACTION_ID_V1)!;
    const setAccess = parseQualifiedPluginActionId(DATABASE_ACCESS_SET_ACTION_ID_V1)!;
    const databaseTarget = { kind: 'worktree', accountId: requesterId, installationId, projectKey: 'billing-api',
        workspace: { serverId: serverIdentityId, machineId, workspaceId: 'selected-folder', rootPath: '/project' },
        source: { kind: 'service', serviceId: 'postgres', variable: 'DATABASE_URL' } } satisfies DatabaseWorktreeTargetV1;
    const installation = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(17));
    if (view === 'queries') {
        const identity = vi.spyOn(installationIdentity, 'readInstallationIdentityIfExistsSync').mockReturnValue({
            version: 1, installationId, createdAt: 1, publicKey: Buffer.from(installation.publicKey).toString('base64url'),
            privateKey: Buffer.from(installation.secretKey).toString('base64url'),
        });
        onTestFinished(() => { identity.mockRestore(); });
    }
    const encryptionMode = kind === 'worktree' ? 'plain' : 'e2ee';
    const channel = await createRequesterCurrentnessSocketHarness();
    onTestFinished(() => channel.close());
    const http = vi.spyOn(axios, 'get').mockImplementation(async (url: string, config) => {
        if (url.endsWith('/v1/account/profile')) return { status: 200, data: {
            id: config?.headers?.Authorization === `Bearer ${foreignCredentials.token}` ? requesterId : 'capture-owner',
        } };
        if (url.includes('/v2/changes?')) return { status: 200, data: { changes: [], nextCursor: 0 } };
        if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
            mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
        if (url.endsWith('/v2/account/settings')) return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
        throw new Error(`Unexpected Home read: ${new URL(url).pathname}`);
    });
    onTestFinished(() => { http.mockRestore(); });
    setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), settingsVersion: 1,
        loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKeyForToken(credentials.token) });

    const lifetime = new AbortController();
    const productEvents = view === 'live' || view === 'trend';
    const analyticsDb = productEvents ? createCaptureSqliteFixture() : undefined;
    const captureDb = productEvents ? createCaptureSqliteFixture() : undefined;
    const daemonStorage = analyticsDb ? { database: async () => analyticsDb.db } : undefined;
    const liveResource = createCaptureResourceRuntime({ subscribe: localCaptureBackground.subscribe });
    onTestFinished(() => { lifetime.abort(); analyticsDb?.close(); captureDb?.close(); });
    let opened = 0;
    let captureRevision = 0;
    let disposed = 0;
    let producerInvalidate: (() => void) | undefined;
    let producerSignal: AbortSignal | undefined;
    const capture = definePlugin({ id: pluginId, version: '0.0.0', entrypoints: { daemon: './daemon.mjs' },
        resources: {
            [localId]: { source: 'dynamic', kind: 'config', contentType: 'application/json', scope: 'surface', execution: { target: 'daemon' },
                runtime: { read() { throw new Error('Expected the capture producer'); }, observe() { throw new Error('Expected the capture producer'); },
                    async createProducer(context) {
                        if (productEvents && daemonStorage) {
                            if (!context.daemonStorage || !liveResource.createProducer) throw new Error('Missing Live Resource producer');
                            return liveResource.createProducer({ ...context, daemonStorage: { ...context.daemonStorage, ...daemonStorage } });
                        }
                        if (view === 'queries') {
                            const launch = context.context.kind === 'surface' ? context.context.launchInput : null;
                            expect(launch).toEqual({ view: 'queries', input: expect.objectContaining({ databaseTarget: expect.any(Object) }) });
                            const demand = launch as { input: { databaseTarget: JsonValue } };
                            const access = await context.readAction(readAccess, { target: demand.input.databaseTarget });
                            return { read: () => JSON.stringify(access), observe: () => ({ dispose() {} }), dispose() {} };
                        }
                        if (!context.daemonStorage) throw new Error('Missing retained storage');
                        const admission = kind === 'worktree'
                            ? { accountId: context.requesterAccount?.accountId }
                            : await Promise.all(environmentIds.map(environmentId => context.deploymentDatabases?.admitTelemetryRead?.({
                                serverId: serverIdentityId, environmentId,
                            })));
                        opened++;
                        producerSignal = context.signal;
                        return { read: () => JSON.stringify({ admission, scope: context.context, captureRevision }),
                            observe(invalidate) { producerInvalidate = invalidate; return { dispose() { producerInvalidate = undefined; } }; },
                            dispose() { disposed++; } };
                    } },
            },
        },
    });
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{ manifest: capture.manifest,
        files: { 'daemon.mjs': 'export function activate() {}' }, instantiateCommittedModule: () => ({ activate: capture.activate }) },
        ...(view === 'queries' ? [{ manifest: workbench.manifest,
            files: { ...Object.fromEntries(workbench.manifest.contributes.resources.flatMap(resource =>
                resource.source === 'dynamic' || !resource.path ? [] : [[resource.path, '{}']])),
                '.happier-plugin-build/daemon.js': 'export function activate() {}' },
            instantiateCommittedModule: () => ({ activate: workbench.activate }) }] : [])],
        async resolveContributes(happyHomeDir) { return createResolvedContributionRegistry(projectLoadedPluginContributes({
            loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external' })); },
        runtimeOptions: { resolveCurrentMachineId: () => machineId,
            resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId, machineId }) } });
    const handlers = new Map<string, RpcHandler>();
    registerDaemonContributionRegistryProjectionHandler({ registerHandler(method, handler) { handlers.set(method, handler); } }, {
        resolveRuntimeRegistry: async () => fixture.registry, resolveInstalledPackages: async () => [],
        readHostResourceAccountId: () => 'capture-owner',
        resolvePluginProjectionExecutionOriginContext: () => ({ serverIdentityId, machineId }),
    });
    const target = { kind: 'machine' as const, machineId };
    const source = kind === 'worktree'
        ? { kind, serverId: serverIdentityId, machineId, projectId: 'billing-api', workspaceId: 'selected-folder' }
        : { kind, serverId: serverIdentityId, environmentId };
    const input = { action, input: view === 'services' ? { entity: 'service', serverId: serverIdentityId, environmentIds, includeTrend: false }
        : view === 'trend' ? { serverId: serverIdentityId, environmentId, bucketMs: 3_600_000, event: '$pageview' }
        : view === 'live' ? { serverId: serverIdentityId, environmentId }
        : view === 'metrics'
        ? { view: 'overview', serverId: serverIdentityId, environmentId, serviceName: 'billing-api', serviceVersion: 'v42' }
        : view === 'costs'
            ? { source, serviceName: 'billing-api', serviceVersion: 'v42', granularity: 'day', groupByRoute: true }
            : view === 'status' ? { source } : { source, page: { limit: 6 }, ...(view === 'queries' ? { databaseTarget } : {}) } };
    const resource = { hostRead: 'telemetry.capture' as const, input, ...(view === 'status' || view === 'queries' || view === 'live' ? {}
        : { windowMs: view === 'services' ? TELEMETRY_REQUESTS_WINDOW_MS_V1 : 60_000 }) };
    const material = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(18) };
    const executor = createActionExecutor(createUnavailableActionTransportDeps());

    type Method = typeof RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ | typeof RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN
        | typeof RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_CLOSE;
    async function run(method: Method, signal: AbortSignal, selected = resource,
        onFrame?: (frame: unknown) => void, session = false) {
        const sessionOrigin = session ? { v: 1 as const, caller: { kind: 'session' as const, sessionId: 'requester-session',
            starterDepth: 0, turnDepth: 0 }, sourceTurnId: 'requester-turn', callerPermissionMode: 'default' as const,
            requestId: `${kind}-${method}` } : undefined;
        const binding = { serverIdentityId, accountId: requesterId, authentication: { kind: 'account' as const, tokenEpoch: 0 },
            actionId: ACTION_INVOKE_ACTION_ID_V1, requestId: `${kind}-${method}`, target };
        const operand = selected.input;
        const resourceContinuation = method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ
            ? { method, params: { machineId, resource: selected } }
            : { method, params: { machineId, resource: selected, subscriptionId: 'selected-capture' } };
        const envelope = encryptionMode === 'e2ee'
            ? { ...sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), binding, input, material, resourceContinuation,
                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, randomBytes: nacl.randomBytes }),
                telemetryCollectorCodec: true as const }
            : { v: 1 as const, requestId: binding.requestId, target, input: view === 'queries' ? operand : input, resourceContinuation };
        const admitted = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-signed-home-proof', binding: {
            ...binding, custodianAccountId: 'capture-owner', machineId, installationId, accountEncryptionMode: encryptionMode,
            ...(sessionOrigin ? { sessionActionOrigin: sessionOrigin, sessionActionSource: { machineId, installationId } } : {}),
            ...(kind === 'worktree' ? { admittedMachineRole: view === 'queries' ? 'use' : 'manage' } : { telemetryCollectorCodec: true,
                deploymentReadAdmission: projectDeploymentReadAdmissionV1(binding.actionId, input),
                deploymentTelemetryRead: environmentIds.map(environmentId => ({ environmentId, revision: 7, capabilities: productEvents ? { events: true } : {} })) }),
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } });
        const authorization = view === 'queries' ? sealExternalActionRequesterAccountContextV1({
            authorization: admitted, credentials: { token: foreignCredentials.token }, accountProofKeys: resolveAccountProofKeys(foreignCredentials), purpose: { kind: 'external_action' },
            ...installationRecipientFixture(installation, installationId), randomBytes: nacl.randomBytes,
        }) : kind === 'worktree' ? admitted : sealManagedControllerActionCodecV1({ authorization: admitted, material,
            ...installationRecipientFixture(installation, installationId), randomBytes: nacl.randomBytes,
            collectorKeyPins: environmentIds.map(environmentId => ({ environmentId, collector: { machineId,
                installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(installation.publicKey) } })) });
        const openExecution = (response: Extract<Awaited<ReturnType<typeof executeExternalAction>>, { kind: 'response' }>['response']) =>
            envelope.v === 2 ? openExternalActionResponseV2({ envelope: response, binding, material, request: envelope })
                : response.v === 1 ? response.execution : null;
        const prepareRequester = (authorization: typeof admitted) => prepareRequesterAccountActionContext({
            authorization, purpose: { kind: 'external_action' }, machineId, installationId,
            installationPrivateKey: installation.secretKey, serverId: serverIdentityId, serverIdentityId,
            serverHttpBaseUrl: channel.serverUrl, ownCredentials: credentials,
            isCurrent: async () => true, isCustodyCurrent: async () => true, isRetainedCustodyCurrent: async () => true,
            createExecutor: () => executor });
        const machineAdmission = { kind: 'admitted' as const, actorAccountId: requesterId, custodianAccountId: 'capture-owner',
            machineId, installationId, role: 'use' as const, encryptionMode: 'plain' as const };
        if (sessionOrigin) {
            // The mounted Home entry is person-only. Exercise the installed Resource
            // handler with the private continuation a Session ingress has admitted.
            const prepared = await prepareRequester(authorization);
            if (!prepared) throw new Error('The Agent Session requester was not admitted');
            try {
                return { ok: true as const, result: await handlers.get(method)!(resourceContinuation.params, {
                    signal, callerInputAuthorization: prepared.authorization, originalActionEnvelope: envelope, machineAdmission,
                    localActionContext: { surface: 'agent', authority: 'account_automation', actionCaller: sessionOrigin.caller,
                        externalActionExecutionAuthorization: prepared.authorization, runtimeAccountId: requesterId, machineAdmission },
                }) };
            } finally { await prepared.dispose(); }
        }
        const result = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId: binding.actionId, envelope, executionAuthorization: authorization,
            principal: { accountId: requesterId, authentication: binding.authentication, authority: 'present_user' },
            currentMachineId: machineId, currentAccountId: 'capture-owner', currentInstallationId: installationId,
            currentServerId: serverIdentityId, surface: 'ui', signal,
            externalActionMachineRequestPrivateKey: installation.secretKey, verifyExecutionAuthorization: async () => true,
            resolveTarget: createDaemonExternalActionTargetResolver({ credentials }), executor,
            prepareRequesterAccountContext: preparation => prepareRequester(preparation.authorization),
            ...(view === 'queries' ? { machineAdmission } : {}),
            invokeResource: async (resourceMethod, params, context) => handlers.get(resourceMethod)!(params, context),
            ...(onFrame ? { sendHostResourceWatchFrame: async response => { onFrame(openExecution(response)); } } : {}),
        });
        if (result.kind !== 'response') return result;
        return openExecution(result.response);
    }

    try {
        if (productEvents && daemonStorage && analyticsDb && captureDb) {
            for (const migration of localCaptureBackground.analyticsDatabaseDefinition.migrations) await migration.up(analyticsDb.db);
            for (const migration of captureMigrations) await migration.up(captureDb.db);
            const runtime = await createCaptureRuntime({ database: captureDb.db,
                normalizeStatement: createPostgresqlObservationNormalizer(), publish() {} });
            const bearer = 'fixture-selected-collector-bearer';
            const tokenHash = createHash('sha256').update(bearer).digest('hex');
            const otherBearer = 'fixture-other-collector-bearer';
            const otherTokenHash = createHash('sha256').update(otherBearer).digest('hex');
            const collector = await startTelemetryCollector({ port: 0, runtime,
                analytics: localCaptureBackground.analyticsStore({ signal: lifetime.signal, services: { storage: { daemon: daemonStorage } } }),
                async readAssignments() { return [
                    { environmentId, tokenHash, capabilities: { events: true } },
                    { environmentId: 'other-environment', tokenHash: otherTokenHash, capabilities: { events: true } },
                ]; },
                subscribeAssignmentsChanged: () => () => {} });
            const watch = new AbortController();
            try {
                if (view === 'trend') {
                    const initial = Promise.withResolvers<unknown>();
                    const ready = Promise.withResolvers<unknown>();
                    const changed = Promise.withResolvers<unknown>();
                    const nextFrames = [initial, ready, changed];
                    let frames = 0;
                    const stream = run(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN, watch.signal, resource,
                        frame => nextFrames[frames++]?.resolve(frame));
                    const next = (frame: Promise<unknown>) => Promise.race([frame, stream]);
                    const readTrend = (frame: unknown, totalEvents: number) => {
                        expect(frame).toMatchObject({ ok: true, result: { status: 'event', event: { kind: 'pages' } } });
                        const page = (frame as { result: { event: { pages: [{ bytesBase64: string }] } } }).result.event.pages[0];
                        expect(JSON.parse(Buffer.from(page.bytesBase64, 'base64').toString('utf8')))
                            .toMatchObject({ view: 'analytics-trend', result: { totalEvents } });
                    };
                    try {
                        readTrend(await next(initial.promise), 0);
                        expect(await next(ready.promise)).toMatchObject({ ok: true, result: { ok: true, subscriptionId: 'selected-capture' } });
                        const endpoint = collector.endpoint();
                        if (!endpoint) throw new Error('Missing collector HTTP listener');
                        async function ingest(token: string, ids: string[]) {
                            const response = await fetch(`${endpoint}/v1/analytics/events`, {
                                method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
                                body: JSON.stringify({ events: ids.map(id => ({ id, name: '$pageview', path: '/signed-live-trend' })) }),
                            });
                            expect(response.status).toBe(200);
                            expect(await response.json()).toEqual({ accepted: ids.length });
                        }
                        await ingest(otherBearer, ['other-first', 'other-second']);
                        await ingest(bearer, ['selected-pageview']);
                        readTrend(await next(changed.promise), 1);
                        expect(frames).toBe(3);
                    } finally {
                        watch.abort();
                        await stream;
                    }
                    return;
                }
                const read = async () => {
                    const readRequest = run(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ, watch.signal);
                    await expect(readRequest).resolves.toMatchObject({ ok: true, result: { ok: true } });
                    const reply = await readRequest;
                    if (!reply || !('ok' in reply) || !reply.ok) throw new Error('Missing Live Resource read');
                    const selected = DaemonPluginUiResourceReadResponseSchema.parse(reply.result);
                    if (!selected.ok) throw new Error(selected.code);
                    return JSON.parse(Buffer.from(selected.bytesBase64, 'base64').toString('utf8'));
                };
                expect(await read()).toMatchObject({ view: 'analytics-live', result: { recentEvents: [] } });
                const baseline = Promise.withResolvers<unknown>();
                const change = Promise.withResolvers<unknown>();
                let frames = 0;
                const stream = run(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN, watch.signal, resource,
                    frame => (++frames === 1 ? baseline : change).resolve(frame));
                try {
                    const ended = stream.then(() => { throw new Error('Live watch closed before its next frame'); });
                    expect(await Promise.race([baseline.promise, ended]))
                        .toMatchObject({ ok: true, result: { ok: true, subscriptionId: 'selected-capture' } });
                    const endpoint = collector.endpoint();
                    if (!endpoint) throw new Error('Missing collector HTTP listener');
                    const path = '/signed-live-product';
                    const response = await fetch(`${endpoint}/v1/analytics/events`, {
                        method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
                        body: JSON.stringify({ events: [{ id: 'signed-live-event', name: '$pageview', path }] }),
                    });
                    expect(response.status).toBe(200);
                    expect(await response.json()).toEqual({ accepted: 1 });
                    expect(await Promise.race([change.promise, ended]))
                        .toMatchObject({ ok: true, result: { status: 'event', event: { kind: 'invalidated' } } });
                    expect(await read()).toMatchObject({ view: 'analytics-live', result: {
                        recentEvents: [{ id: 'signed-live-event', path }], activePages: [{ key: path, events: 1 }],
                    } });
                    expect(frames).toBe(2);
                } finally {
                    watch.abort();
                    await stream;
                }
            } finally { await collector.stop(); }
            return;
        }
        if (view === 'queries') {
            const signal = new AbortController().signal;
            const storage = createStablePluginStorageService({ pluginId: readAccess.pluginId,
                paths: resolvePluginStorePaths({ happyHomeDir: fixture.happyHomeDir }), occurrenceId: 'seed-access',
                signal, isOccurrenceCurrent: () => true });
            const resources = {
                ...createTestResourceInvocationContext().resources,
                // Access is seeded before the signed reader opens any Resource demand.
                async notifyDemands() {},
            };
            const kit = await createPluginTestkit({ manifest: workbench.manifest, module: workbench, services: { storage, resources } });
            try {
                const discovery = kit.registration('serviceLaunchEnvironments', 'database-discovery');
                if (!discovery) throw new Error('Missing Workbench service discovery');
                const retainTarget = async (target: DatabaseWorktreeTargetV1, agentAccess: 'read' | 'readWriteNoApproval') => {
                    const { workspace, projectKey, accountId } = target;
                    if (workspace.kind === 'managed') throw new Error('Expected a Machine workspace');
                    const retained = await discovery.prepare({
                        workspace: { id: workspace.workspaceId, serverId: serverIdentityId, machineId, rootPath: workspace.rootPath, projectKey },
                        project: { serverId: serverIdentityId, projectId: projectKey }, requester: { accountId, installationId },
                        serviceId: databaseTarget.source.serviceId, physicalRootIdentity: workspace.rootPath,
                        executionPlacement: { mode: 'spawn', machineId }, assignedPorts: {},
                        async readEnvironment() { return { projectedEnvironment: { DATABASE_URL: 'postgresql://localhost/selected' }, provenance: {} }; },
                    });
                    if (retained.kind !== 'unchanged' || !retained.release) throw new Error('Expected a retained Workbench target');
                    onTestFinished(() => retained.release?.());
                    expect(await kit.invokeAction(setAccess.localId, { target, agentAccess },
                        { requesterAccount: { accountId }, chosenMachine: { machineId, installationId } }))
                        .toEqual({ ok: true, agentAccess });
                };
                await retainTarget({ ...databaseTarget, accountId }, 'readWriteNoApproval');
                if (scenario !== 'distinct Account without its own launch') await retainTarget(databaseTarget, 'read');
            } finally { await kit.dispose(); }
            const selectedTarget = scenario === 'cross-person target' ? { ...databaseTarget, accountId } : databaseTarget;
            const selected = { ...resource, input: { ...input, input: { source, page: { limit: 6 }, databaseTarget: selectedTarget } } };
            const result = await run(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ, signal, selected, undefined, scenario === 'Agent Session ceiling');
            expect(result).toMatchObject({ ok: true });
            if (!result || !('ok' in result) || !result.ok) throw new Error('Missing selected Resource read');
            const read = DaemonPluginUiResourceReadResponseSchema.parse(result.result);
            expect(read).toMatchObject({ ok: true });
            if (!read.ok) throw new Error('Missing selected Resource bytes');
            const access = ActionExecuteResultSchema.parse(JSON.parse(Buffer.from(read.bytesBase64, 'base64').toString('utf8')));
            if (scenario === 'distinct Account with access') {
                expect(access).toEqual({ ok: true, result: { setBy: 'machine', agentAccess: 'read', access: { canRead: true, canWrite: true } } });
            } else if (scenario === 'Agent Session ceiling') {
                expect(access).toEqual({ ok: true, result: { setBy: 'machine', agentAccess: 'read',
                    access: { canRead: true, canWrite: false, reason: 'database_agent_access_read_only' } } });
            } else if (scenario === 'distinct Account without its own launch') {
                expect(access).toMatchObject({ ok: false, errorCode: 'database_service_stopped' });
            } else {
                expect(access).toMatchObject({ ok: false, errorCode: 'database_target_unavailable' });
            }
            return;
        }
        const watch = new AbortController();
        const baseline = Promise.withResolvers<unknown>();
        const change = Promise.withResolvers<unknown>();
        let frames = 0;
        const stream = run(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN, watch.signal, resource,
            frame => (++frames === 1 ? baseline : change).resolve(frame));
        try {
            const ended = stream.then(() => { throw new Error('Capture watch ended before delivering the selected frame'); });
            expect(await Promise.race([baseline.promise, ended]))
                .toMatchObject({ ok: true, result: { ok: true, subscriptionId: 'selected-capture' } });
            expect(frames).toBe(1);
            captureRevision++;
            producerInvalidate!();
            expect(await Promise.race([change.promise, ended]))
                .toMatchObject({ ok: true, result: { status: 'event', event: { kind: 'invalidated' } } });
            expect(frames).toBe(2);
        } finally {
            watch.abort();
            await stream;
        }
        expect(disposed).toBe(1);
        const ingress = new AbortController();
        expect(await run(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN, ingress.signal))
            .toMatchObject({ ok: true, result: { ok: true, subscriptionId: 'selected-capture' } });
        ingress.abort();
        expect(producerSignal?.aborted).toBe(false);
        const current = await run(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ, new AbortController().signal);
        expect(current).toMatchObject({ ok: true, result: { ok: true } });
        if (!current || !('ok' in current) || !current.ok) throw new Error('Missing selected Resource read');
        expect(current.result).toHaveProperty('bytesBase64');
        const bytes = (current.result as { bytesBase64: string }).bytesBase64;
        expect(JSON.parse(Buffer.from(bytes, 'base64').toString('utf8'))).toMatchObject({
            admission: kind === 'worktree' ? { accountId }
                : environmentIds.map(environmentId => ({ collectorMachineId: machineId, environment: { environmentId, revision: 7 } })),
            scope: { launchInput: view === 'services' ? input.input : { view, input: input.input } },
        });
        expect(opened).toBe(2);
        const foreignSource = kind === 'worktree' ? { ...source, workspaceId: 'neighbor' } : { ...source, environmentId: 'neighbor' };
        const foreignInput = view === 'services' ? { ...input.input, environmentIds: [...environmentIds, 'unmounted-environment'] }
            : view === 'metrics' ? { ...input.input, environmentId: 'neighbor' } : { ...input.input, source: foreignSource };
        expect(await run(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ, new AbortController().signal,
            { ...resource, input: { ...input, input: foreignInput } })).toMatchObject({ kind: 'invalid_request' });
        expect(await run(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_CLOSE, new AbortController().signal))
            .toMatchObject({ ok: true, result: { ok: true, closed: true } });
        expect(producerSignal?.aborted).toBe(true);
        expect(disposed).toBe(2);
    } finally {
        await fixture.dispose();
    }
});
