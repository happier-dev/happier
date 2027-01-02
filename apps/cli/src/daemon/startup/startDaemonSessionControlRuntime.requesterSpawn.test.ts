import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { randomBytes } from 'node:crypto';
import { ExternalActionSignedAuthenticationV1Schema, ExternalActionExecutionAuthorizationV1Schema,
    ExternalActionAccountServerPrincipalV1Schema, ExternalActionTerminalServerPrincipalV1Schema,
    ExternalActionRequestEnvelopeV1Schema, ExternalActionRequestEnvelopeSchema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { executeExternalAction } from '../externalActions/executeExternalAction';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { SessionCreationKeyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createRequesterSessionControlRuntimeFixture } from '../testkit/requesterSessionControlRuntimeFixture';
import { ConnectedServiceRuntimeRegistry } from '../connectedServices/runtimeRegistry/registry';
import { createMachineSessionDirectTargetTransport } from '@/rpc/handlers/sessionServerStartLifecycleAdapter';
import { createSpawnNewSessionLifecycleActionHandler } from '@/session/actions/lifecycle/createSpawnNewSessionLifecycleActionHandler';
import { registerSessionCreationDirectoryPreflightRpc } from '@/session/creation/registerSessionCreationTargetPreparationRpc';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { QualifiedConnectedAccountCredentialSnapshotV4Schema,
    QualifiedConnectedAccountListResponseV4Schema, QualifiedConnectedAccountRefSchema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { parseQualifiedConnectedAccountV4StructuredQueryValue } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec';
import { SessionMetadataTuplePatchV1Schema, SessionMetadataTuplePatchSuccessV1Schema } from '@happier-dev/protocol';
import { buildSessionMetadataEnvelopeCreateFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createPlainSessionFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { registerMachineRpcHandlers } from '@/api/machine/rpcHandlers';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { commitDaemonLaunchSession } from '../spawn/commitDaemonLaunchSession';
import { persistAcceptedSpawnMarker } from '../spawn/persistAcceptedSpawnMarker';
import { readOrCreateDeviceLocalSecretStorage } from '../deviceLocalSecretStorage';
import type { TrackedSession } from '../types';
import { startDaemonControlServer } from '@/daemon/controlServer';
import * as sessionRpc from '@/session/transport/rpc/sessionRpc';
import { createSessionRunnerRestartAdmission } from '@/agent/runtime/session/input/sessionProviderInputAdmissionRpc';
import { prepareDaemonConnectedServices } from '../spawn/prepareDaemonConnectedServices';
import { resolveInactiveConnectedServiceSessionContext } from '../connectedServices/sessionAuthSwitch/persistedState';
import { legacyPidSessionTrackingKey, type TrackedSessionMap } from '../sessions/sessionTrackingKey';
import { createRequesterSessionRuntimeContext } from '../sessionEncryption/createRequesterSessionRuntimeContext';
import { createProviderAccountUsageStore } from '../connectedServices/accountUsage/store';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, ActionAutomationIndexV1Schema } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { ConnectedAccountCatalogRowReadResponseV1Schema } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { bindRequesterSessionRuntimeMachineAdmissionCurrentness, createRequesterSessionRuntimeContextResolver,
    resolveRequesterSessionBootstrapFromCustody, type RequesterSessionMachineAdmissionBoundary,
    type AdmittedRequesterSessionBootstrap, type RequesterSessionRuntimeContext } from '../sessionEncryption/requesterSessionCredentials';
import { logger } from '@/ui/logger';
import { createAvailableSessionSpawnMachineSnapshot } from '@/testkit/backends/apiSessionSocketHarness';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { readRequesterAccountActionContext } from '../sessionEncryption/requesterAccountActionContext';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';
import { createDaemonDeploymentActionDeps } from '@/deployments/createDaemonDeploymentActionDeps';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

// The Home HTTP and physical process/listener are system boundaries. The installed
// ingress, private Account admission, bootstrap and Session Action owners stay real.
vi.mock('@/daemon/controlServer', () => ({
    startDaemonControlServer: vi.fn(async () => ({ port: 44322, stop: async () => {} })),
}));
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

it.each([
    { authenticationKind: 'account', scenario: 'session start' },
    { authenticationKind: 'account', scenario: 'session start after an additive Home currentness answer' },
    { authenticationKind: 'terminal', scenario: 'session start' },
    { authenticationKind: 'account', scenario: 'retained startup' },
    { authenticationKind: 'terminal', scenario: 'retained startup' },
    { authenticationKind: 'account', scenario: 'deploy while the daemon stops' },
    { authenticationKind: 'account', scenario: 'deploy after a real refusal' },
    { authenticationKind: 'account', scenario: 'switch the account of the accepted Session' },
    { authenticationKind: 'account', scenario: 'keep a pick made while the accepted Session is answering' },
] as const)('admits $authenticationKind custody through real daemon ingress for $scenario', async ({ authenticationKind, scenario }) => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-r35-requester-birth-'));
    const additiveCurrentness = scenario === 'session start after an additive Home currentness answer';
    const currentness = {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
    } as const;
    const inFlightPick = scenario === 'keep a pick made while the accepted Session is answering';
    const switching = inFlightPick || scenario === 'switch the account of the accepted Session';
    const homeId = switching ? 'srv_requester_account_pick_birth' : 'srv_requester_birth';
    const endpoint = switching ? 'https://requester-account-pick-birth.test' : 'https://requester-birth.test';
    const authority = authenticationKind === 'terminal' ? 'account_automation' : 'present_user';
    const requesterToken = `e30.${Buffer.from(JSON.stringify({ sub: 'bob', tokenEpoch: 0,
        ...(authenticationKind === 'terminal' ? { session: 'bob-terminal-session' } : {}),
        provenance: { v: 1, kind: authenticationKind, authority } })).toString('base64url')}.signature`;
    const custodianToken = `e30.${Buffer.from(JSON.stringify({ sub: 'alice' })).toString('base64url')}.signature`;
    const sessionId = 'guest-born-session';
    const vendorResumeId = 'f7bb4130-61a7-414f-8184-50555d3516fc';
    const service = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
    const serviceId = `${service.pluginId}/${service.localId}`;
    const bindingsFor = (profileId: string) => ({ v: 2, bindingsByServiceId: {
        [serviceId]: { source: 'connected', selection: 'profile', profileId },
    } } as const);
    const guestBindings = bindingsFor('guest-pick');
    const credentialRevision = 'csr_aaaaaaaaaaaaaaaaaaaaaa';
    let homeSession: (ReturnType<typeof createSessionRecordFixture> & { agentStateVersion: number }) | undefined;
    let failedBirth: unknown;
    const trackedSessions: TrackedSessionMap = new Map();
    const registry = new ConnectedServiceRuntimeRegistry();
    const happyHomeDir = join(directory, 'daemon');
    const activeServerDir = join(happyHomeDir, 'servers', homeId);
    const materialized = join(directory, 'connected-services');
    const processEnv = { HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED: '0', HAPPIER_CONNECTED_SERVICES_QUOTAS_ENABLED: '0' };
    const accountListReads: unknown[] = [];
    const guestCredentialReads: string[] = [];
    const conversation = 'Keep my conversation after changing accounts';
    const providerRequest = 'https://requester-pick-provider.test/v1/messages';
    let assertRequesterReads = false;
    let requester: RequesterSessionRuntimeContext | null = null;
    let admissionCurrent = true;
    const phaseDiagnostics = vi.spyOn(logger, 'warnLocalFile');
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, init) => {
        if (url === providerRequest) {
            const key = new Headers(init?.headers).get('x-api-key');
            return new Response(null, { status: key === 'fixture-guest-backup' ? 200 : 401 });
        }
        const path = new URL(String(url)).pathname;
        if (path === '/v1/account/profile') return Response.json({ id: 'bob' });
        throw new Error(`Unexpected Home fetch: ${path}`);
    }));
    vi.spyOn(axios, 'get').mockImplementation(async (url: string, config) => {
        const requestUrl = new URL(url);
        if (switching && requestUrl.pathname === '/v2/sessions/' + sessionId) {
            expect(config?.headers?.Authorization).toBe('Bearer ' + requesterToken);
            return { status: 200, data: { session: homeSession } };
        }
        if (switching && url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        if (switching && requestUrl.pathname === '/v4/connect/qualified/accounts') {
            accountListReads.push(config?.headers?.Authorization);
            return { status: 200, data: QualifiedConnectedAccountListResponseV4Schema.parse({ service,
                accounts: config?.headers?.Authorization === `Bearer ${requesterToken}`
                    ? ['guest-pick', 'guest-backup'].map(accountId => ({ ref: { service, accountId }, status: 'connected', authenticationModeId: 'api-key',
                        revisionSemantics: 'revisioned', credentialRevision, configurationReady: true, configurationRevision: null, scopes: [] })) : [],
            }) };
        }
        if (switching && requestUrl.pathname === '/v4/connect/qualified/credential') {
            expect(config?.headers?.Authorization).toBe(`Bearer ${requesterToken}`);
            const { accountId } = parseQualifiedConnectedAccountV4StructuredQueryValue(
                QualifiedConnectedAccountRefSchema, requestUrl.searchParams.get('ref'));
            guestCredentialReads.push(accountId);
            return { status: 200, data: QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
                ref: { service, accountId }, authenticationModeId: 'api-key', revisionSemantics: 'revisioned', credentialRevision,
                configurationRevision: null, metadata: { scopes: [] }, content: { t: 'plain', v: { v: 1, values: { token: `fixture-${accountId}` } } },
            }) };
        }
        if (switching && requestUrl.pathname === '/v4/connect/qualified/configuration') {
            expect(config?.headers?.Authorization).toBe(`Bearer ${requesterToken}`);
            return { status: 404, data: null };
        }
        if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
        if (url.endsWith('/v1/account/encryption/currentness')) {
            if (additiveCurrentness) expect(config?.headers?.Authorization).toBe(`Bearer ${requesterToken}`);
            return { status: 200, data: { ...currentness, ...(additiveCurrentness ? { laterCurrentnessHint: true } : {}) } };
        }
        if (url.endsWith('/v2/account/settings')) {
            if (assertRequesterReads) expect(config?.headers?.Authorization).toBe(`Bearer ${requesterToken}`);
            return { status: 200, data: { content: { t: 'plain', v: {} }, version: 0 } };
        }
        if (url.includes('/v2/sessions')) return { status: 200, data: { sessions: [], hasNext: false } };
        // The requester keeps no Connected Account defaults.
        if (url.endsWith('/v1/account/entity-rows/connected-accounts/purposes')) {
            if (assertRequesterReads) expect(config?.headers?.Authorization).toBe(`Bearer ${requesterToken}`);
            return { status: 200, data: ConnectedAccountCatalogRowReadResponseV1Schema.parse({ status: 'present', revision: 1,
                content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } }) };
        }
        if (switching && url.startsWith(`${endpoint}/v1/access-keys/`)) return { status: 200, data: { accessKey: 'bound' } };
        if (url.endsWith('/v1/machines/machine')) return { status: 200, data: { machine: {
            ...createAvailableSessionSpawnMachineSnapshot('machine'),
            metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
            installationId: install?.installationId,
            access: { custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'use', resourceMode: 'plain', accessState: 'ready' } } } };
        throw new Error(`Unexpected Home read: ${new URL(url).pathname}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url: string) => {
        if (switching && url.endsWith('/admission/verify')) return { status: 200, data: { v: 1, ok: true } };
        if (switching && url.includes('/access-keys/')) return { status: 200, data: {} };
        if (url.endsWith('/execution-authorization/verify')) return { status: admissionCurrent ? 200 : 401, data: { ok: admissionCurrent } };
        if (url.endsWith('/v2/sessions/query')) return { status: 200, data: { sessions: [], hasNext: false } };
        if (url.endsWith('/v2/sessions/lookup-by-tags')) return { status: 200, data: { sessions: [] } };
        throw new Error(`Unexpected Home write: ${new URL(url).pathname}`);
    });
    if (switching) vi.spyOn(axios, 'patch').mockImplementation(async (url, body, request) => {
        expect(new URL(url).pathname).toBe(`/v2/sessions/${sessionId}`);
        expect(new Headers(request?.headers as Record<string, string>).get('authorization')).toBe(`Bearer ${requesterToken}`);
        const patch = SessionMetadataTuplePatchV1Schema.parse(body);
        if (patch.mode !== 'owner' || !homeSession) throw new Error('Expected the requester-owned Home tuple');
        homeSession = { ...homeSession, ownerMetadata: patch.ownerMetadata, metadata: patch.sharedMetadata.ciphertext,
            metadataVersion: homeSession.metadataVersion + 1, agentState: patch.agentState.ciphertext,
            agentStateVersion: homeSession.agentStateVersion + 1 };
        return { status: 200, data: SessionMetadataTuplePatchSuccessV1Schema.parse({ success: true, metadataLayoutVersion: 1,
            sharedMetadata: { version: homeSession.metadataVersion }, agentState: { version: homeSession.agentStateVersion } }) };
    });
    // The requester keeps no Automations on Actions; an automation's start is refused while that answer is missing.
    vi.spyOn(axios, 'request').mockImplementation(async ({ url }) => {
        const path = new URL(String(url)).pathname;
        if (path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
        if (path === '/v1/home/governance/get') return { status: 200, data: { homeDefaults: null } };
        throw new Error(`Unexpected Home request: ${path}`);
    });
    // The Home socket is routed back to the real folder receiver on this Machine.
    const rpcHandlerManager = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain' });
    registerSessionCreationDirectoryPreflightRpc({ rpcHandlerManager });
    // What is installed on this Machine is its own fact, answered at the transport boundary.
    const invokeNative = async (request: Parameters<typeof machineRpc.callExactMachineRpc>[0]) => {
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            return { protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {}, agentsById: {
                claude: { id: 'claude', title: 'Claude', capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } } } } };
        }
        if (request.method === RPC_METHODS.CAPABILITIES_DETECT) {
            return { protocolVersion: 1, results: { 'cli.claude': { ok: true, checkedAt: 1, data: {
                installed: true, version: null, latestVersion: null, update: { supported: false, command: null },
                signIn: { status: 'signedIn', loginSupport: 'unsupported' }, platform: { supported: true },
                install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [] } } } };
        }
        return await rpcHandlerManager.invokeLocal(request.method, request.prepareRequest ? request.prepareRequest() : request.request,
            { signal: request.signal });
    };
    vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(invokeNative);
    vi.spyOn(machineRpc, 'callMachineRpc').mockImplementation(invokeNative);
    let received: AdmittedRequesterSessionBootstrap | undefined;
    let install: Awaited<ReturnType<typeof createRequesterSessionControlRuntimeFixture>>['installation'];
    const machineAdmissionBoundary: RequesterSessionMachineAdmissionBoundary = {
        machineId: 'machine', daemonToken: custodianToken, readInstallation: () => install ?? null,
        getObservedServerIdentityId: () => homeId, isHomeCurrent: () => true,
    };
    let physicalLaunches = 0;
    const lifecycle = createSpawnNewSessionLifecycleActionHandler({ serverId: homeId, spawnSession: async options => {
        physicalLaunches += 1;
        received = options.requesterSessionBootstrap;
        if (!switching) {
            expect(await received?.isCurrent()).toBe(true);
            return { type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'Physical child intentionally unavailable' };
        }
        if (!received || !install || !options.sessionCreationTag) {
            failedBirth = Object.keys(options);
            throw new Error('Missing admitted birth');
        }
        const bootstrap = received;
        bindRequesterSessionRuntimeMachineAdmissionCurrentness({ bootstrap, boundary: machineAdmissionBoundary });
        const api = { getOrCreateSession: async request => {
            const fields = buildSessionMetadataEnvelopeCreateFields({
                credentials: bootstrap.credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
                writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
                metadata: { ...request.metadata, claudeSessionId: vendorResumeId }, agentState: request.state,
            });
            homeSession = { ...createSessionRecordFixture({ id: sessionId, tag: request.tag, share: null, encryptionMode: 'plain',
                active: true, metadataLayoutVersion: fields.metadataLayoutVersion, metadata: fields.sharedMetadata.ciphertext,
                ownerMetadata: fields.ownerMetadata, agentState: fields.agentState }), agentStateVersion: 0 };
            return { ...createPlainSessionFixture({ id: sessionId }),
                sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } },
                launchWitness: { accountEncryptionMode: 'plain', rawSession: V2SessionByIdResponseSchema.parse({ session: homeSession }).session } };
        } } satisfies Parameters<typeof commitDaemonLaunchSession>[0]['api'];
        const birth = await runWithServerHttpBaseUrl(endpoint, async () => await commitDaemonLaunchSession({
            api, credentials: bootstrap.credentials, options,
            directory, agentId: 'claude', accountSettings: {}, startingMachineId: 'machine',
        })).catch((error: unknown) => { failedBirth = error; throw error; });
        if (!birth.ok) { failedBirth = birth.result; throw new Error(JSON.stringify(birth.result)); }
        expect(birth.session.sessionId).toBe(sessionId);
        const custody = await bootstrap.bindSession(sessionId, options.sessionCreationTag, undefined, {
            sessionCreatedByCaller: true, openedBirthMetadata: birth.session.openedBirthMetadata,
            machineAccessBindingCommittedFor: birth.session.machineAccessBindingCommittedFor,
        }).catch((error: unknown) => { failedBirth = error; throw error; });
        if (!custody) failedBirth = 'The accepted Session did not bind its Account custody';
        expect(custody?.path).toContain(configuration.happyHomeDir);
        const launchedRequester = await requesterRuntime(bootstrap);
        if (!launchedRequester) throw new Error('The bound custody did not open a runtime');
        requester = launchedRequester;
        // The physical child writes its conversation in the home chosen by launch preparation.
        await runWithServerHttpBaseUrl(endpoint, () => withPreparedProviderLaunch(launchedRequester, birth.session.options, undefined, async (nativeHome) => {
            const nativeProject = join(nativeHome, projectName);
            await mkdir(nativeProject, { recursive: true });
            await writeFile(join(nativeProject, `${vendorResumeId}.jsonl`), `${JSON.stringify({ sessionId: vendorResumeId, type: 'user',
                message: { role: 'user', content: conversation } })}\n`);
        }));
        // The successful child launch transfers ownership of the protected record to the daemon.
        bootstrap.transferLaunchCleanup();
        const trackingKey = legacyPidSessionTrackingKey(process.pid);
        const tracked: TrackedSession = {
            trackingKey, pid: process.pid, happySessionId: sessionId, startedBy: 'daemon', vendorResumeId,
            spawnOptions: birth.session.options, requesterWorkAttributionV1: bootstrap.attribution, requesterSessionRuntimeContext: requester,
        };
        if (inFlightPick) {
            const deviceLocalSecretStorage = await readOrCreateDeviceLocalSecretStorage({ path: join(happyHomeDir, 'runner-secret.key') });
            await persistAcceptedSpawnMarker({ trackedSession: tracked, deviceLocalSecretStorage });
        }
        trackedSessions.set(trackingKey, tracked);
        return { type: 'success', sessionId };
    } });
    const transport = createMachineSessionDirectTargetTransport({ machineId: 'machine', spawnLifecycleHandler: lifecycle,
        readMachineMetadataSnapshot: () => ({ status: 'ready', metadataVersion: 1, metadata: {} }) });
    const requesterRuntime = (bootstrap: AdmittedRequesterSessionBootstrap, signal?: AbortSignal): Promise<RequesterSessionRuntimeContext | null> => createRequesterSessionRuntimeContext({
        bootstrap, signal, providerAccountUsageStore: createProviderAccountUsageStore(), activeServerDir,
        connectedServicesMaterializationBaseDir: materialized, resolveQualifiedConnectedAccountV4Support: () => 'advertised',
        coordinatorInput: { machineId: 'machine', machineIdProvider: () => 'machine', runtimeId: 'guest-account-pick',
            happyHomeDir, logger, processEnv, trackedSessionsByKey: trackedSessions,
            connectedServiceRuntimeRegistry: registry,
            connectedServiceAuthGroupPreTurnSwitchCoordinator: fixture.runtime.connectedServiceAuthGroupPreTurnSwitchCoordinator },
    });
    const resolveRequester = createRequesterSessionRuntimeContextResolver({ trackedSessions,
        getCreateRuntime: () => requesterRuntime,
        recoverBootstrap: ({ sessionId, attribution, signal, observeAuthorizedSessionSnapshot }) => resolveRequesterSessionBootstrapFromCustody({
            happyHomeDir, serverId: homeId, sessionId, serverHttpBaseUrl: endpoint, signal,
            expectedAttribution: attribution, observeAuthorizedSessionSnapshot, machineAdmissionBoundary,
        }),
    });
    const startDaemon = () => createRequesterSessionControlRuntimeFixture({ happyHomeDir,
        activeServerDir, serverId: homeId, serverHttpBaseUrl: endpoint,
        machineId: 'machine', custodianAccountId: 'alice', credentials: { token: custodianToken, encryption: null },
        connectedServicesMaterializationBaseDir: materialized, registry, processEnv,
        trackedSessions, getRequester: () => requester, resolveQualifiedConnectedAccountV4Support: () => 'advertised',
        ...(switching ? { resolveRequesterSessionRuntimeContext: resolveRequester,
            releaseRequesterSessionRuntimeContext: async (context: RequesterSessionRuntimeContext) => {
                if (![...trackedSessions.values()].some(tracked => tracked.requesterSessionRuntimeContext === context)) await context.dispose();
            } } : {}),
        startup: { resolveSessionSpawnDirectTargetTransport: () => transport,
            resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: homeId }) } });
    let fixture = await startDaemon();
    let currentnessChannel: Awaited<ReturnType<typeof createRequesterCurrentnessSocketHarness>> | undefined;
    let pluginRuntime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
    const projectName = join('projects', directory.replace(/[^a-zA-Z0-9]/g, '-'));
    const withPreparedProviderLaunch = async <T>(context: RequesterSessionRuntimeContext,
        options: Parameters<typeof prepareDaemonConnectedServices>[0]['options'],
        resumeId: string | undefined, run: (nativeHome: string, key: string) => Promise<T>,
    ): Promise<T> => {
        const pluginRuntimeRegistry = pluginRuntime?.registry;
        if (!pluginRuntimeRegistry) throw new Error('Missing launch runtime');
        const prepared = await prepareDaemonConnectedServices({
            options: { ...options, requesterSessionBootstrap: context.bootstrap },
            normalizedExistingSessionId: resumeId ? sessionId : '', requestedSessionId: sessionId,
            catalogAgentId: 'claude', effectiveResume: resumeId ?? '',
            credentials: context.bootstrap.credentials, api: context.api,
            accountSettingsSnapshot: context.readAccountSettingsSnapshot(), activeServerDir: context.activeServerDir,
            qualifiedConnectedAccountApi: context.qualifiedConnectedAccountApi, connectedAccountsOwner: context.connectedAccountsOwner,
            activatePurposeBindings: context.activatePurposeBindings, isAccountRuntimeCurrent: () => context.isCurrent(),
            connectedServiceRefreshCoordinator: context.connectedServiceRefreshCoordinator,
            processEnv, connectedServicesMaterializationBaseDir: context.connectedServicesMaterializationBaseDir,
            pluginRuntimeRegistry,
        });
        if (!prepared.ok) throw new Error(`Launch preparation refused: ${JSON.stringify(prepared.result)}`);
        try {
            const nativeHome = prepared.auth?.env.CLAUDE_CONFIG_DIR;
            const key = prepared.auth?.env.ANTHROPIC_API_KEY;
            if (!nativeHome || !key) throw new Error('Missing native conversation home or provider account');
            return await run(nativeHome, key);
        } finally {
            await prepared.auth?.materializationPurposeLease?.dispose();
        }
    };

    try {
        if (switching) {
            pluginRuntime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
                runtimeOptions: { pluginIds: ['happier.agent.claude'] } });
        }
        currentnessChannel = await createRequesterCurrentnessSocketHarness();
        const installation = install = fixture.installation;
        const ingress = fixture.runtime.externalActionIngressOwner;
        if (!installation || !ingress?.prepareRequesterAccountContext) throw new Error('Missing actual daemon ingress');
        const input = SessionSpawnNewInputV2Schema.parse({ executionTarget: { serverId: homeId, machineId: 'machine' },
            directory: { kind: 'path', path: directory }, creationKey: SessionCreationKeyV1Schema.parse('manual:requester-birth'),
            connectedServices: switching ? guestBindings : { v: 1, bindingsByServiceId: {} },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } });
        const admittedInput = getActionSpec('session.spawn_new').inputSchema.safeParse(input);
        expect(admittedInput, JSON.stringify(admittedInput)).toMatchObject({ success: true });
        const target = { kind: 'machine' as const, machineId: 'machine' };
        // The HTTP boundary serializes optional Action fields before ingress.
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse(JSON.parse(JSON.stringify({
            v: 1, requestId: 'requester-birth', target, input,
        })));
        const acceptedEnvelope = ExternalActionRequestEnvelopeSchema.safeParse(envelope);
        expect(acceptedEnvelope, JSON.stringify(acceptedEnvelope)).toMatchObject({ success: true });
        const authentication = ExternalActionSignedAuthenticationV1Schema.parse({ kind: authenticationKind, tokenEpoch: 0 });
        const principal = (authenticationKind === 'terminal' ? ExternalActionTerminalServerPrincipalV1Schema
            : ExternalActionAccountServerPrincipalV1Schema).parse({ accountId: 'bob', authentication, authority });
        const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-root', binding: {
            accountId: 'bob', custodianAccountId: 'alice', authentication, accountEncryptionMode: 'plain',
            machineId: 'machine', installationId: installation.installationId, serverIdentityId: homeId,
            actionId: 'session.spawn_new', requestId: 'requester-birth', requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            target,
        } });
        const boxed = sealExternalActionRequesterAccountContextV1({ authorization: root, purpose: { kind: 'external_action' },
            ...await readOwnInstallationRecipient(installation), credentials: { token: requesterToken },
            randomBytes: length => new Uint8Array(randomBytes(length)) });
        if (scenario === 'retained startup') {
            // READY152 admitted this request before startup published apiMachineForSessions.
            // The fixture has the same null getter; transport publication is not custody retirement.
            const prepared = await ingress.prepareRequesterAccountContext({ authorization: boxed,
                purpose: { kind: 'external_action' } });
            if (!prepared) throw new Error('Missing admitted requester context');
            const operation = new AbortController();
            let releaseRetained: (() => Promise<void>) | undefined;
            try {
                const requester = readRequesterAccountActionContext(prepared.authorization);
                if (!requester?.retainForOperation) throw new Error('Missing real requester operation owner');
                const retained = await requester.retainForOperation(operation.signal);
                releaseRetained = retained.dispose;
                await prepared.dispose();
                const retainedRequester = readRequesterAccountActionContext(retained.authorization);
                expect(await retainedRequester?.isCurrent()).toBe(true);
                operation.abort();
                expect(await retainedRequester?.isCurrent()).toBe(false);
                const active = await requester.retainForOperation(new AbortController().signal);
                try {
                    const activeRequester = readRequesterAccountActionContext(active.authorization);
                    expect(await activeRequester?.isCurrent()).toBe(true);
                    await fixture.runtime.stopControlServer();
                    expect(await activeRequester?.isCurrent()).toBe(false);
                } finally { await active.dispose(); }
            } finally {
                await releaseRetained?.();
                await prepared.dispose();
            }
            return;
        }
        if (scenario === 'deploy while the daemon stops' || scenario === 'deploy after a real refusal') {
            const deployRoot = ExternalActionExecutionAuthorizationV1Schema.parse({ ...root,
                binding: { ...root.binding, actionId: 'deployments.rollback' } });
            const prepared = await ingress.prepareRequesterAccountContext({ purpose: { kind: 'external_action' },
                authorization: sealExternalActionRequesterAccountContextV1({ authorization: deployRoot, purpose: { kind: 'external_action' },
                    ...await readOwnInstallationRecipient(installation), credentials: { token: requesterToken },
                    randomBytes: length => new Uint8Array(randomBytes(length)) }) });
            const requester = readRequesterAccountActionContext(prepared?.authorization);
            if (!prepared || !requester?.retainForOperation) throw new Error('Missing admitted deploy requester');
            // As in production, the operation's own signal is its cancel control and says nothing about the daemon.
            const operation = new AbortController();
            const retained = await requester.retainForOperation(operation.signal);
            await prepared.dispose();
            const homeReads: string[] = [];
            vi.spyOn(axios, 'request').mockImplementation(async ({ url }) => {
                homeReads.push(new URL(String(url)).pathname);
                return { status: 404, data: { ok: false, errorCode: 'environment_not_found' } };
            });
            const deployments = createDaemonDeploymentActionDeps({ credentials: { token: custodianToken, encryption: null },
                machineId: 'machine', serverId: homeId, serverHttpBaseUrl: endpoint,
                resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
                runtime: { async acquire() { throw new Error('This read needs no deployment runtime'); } } });
            const readEnvironment = () => deployments.deploymentAction('deployments.environments.get',
                { serverId: homeId, environmentId: 'environment' },
                { surface: 'ui', signal: operation.signal, externalActionExecutionAuthorization: retained.authorization });
            try {
                await readEnvironment();
                // The admitted deploy reaches the Home before anything changes.
                expect(homeReads).toEqual(['/v1/deployments/environments/environment']);
                if (scenario === 'deploy while the daemon stops') await fixture.runtime.stopControlServer();
                else await currentnessChannel.push('bob', null);
                const answer = await readEnvironment();
                expect(answer).toMatchObject({ ok: false,
                    errorCode: scenario === 'deploy while the daemon stops' ? 'outcome_unknown' : 'action_forbidden' });
                expect(operation.signal.aborted).toBe(false);
                expect(homeReads).toHaveLength(1);
            } finally { await retained.dispose(); }
            return;
        }
        const { prepareRequesterAccountContext } = ingress;
        const startedAs: unknown[] = [];
        const preparedCurrentness: unknown[] = [];
        const invoke = (surface?: 'ui') => executeExternalAction({ receivingCustody: testAccountActionCustody, actionId: 'session.spawn_new', envelope,
            ...(surface ? { surface } : {}),
            principal,
            currentMachineId: 'machine', currentServerId: homeId, currentServerHttpBaseUrl: endpoint,
            currentInstallationId: installation.installationId, executionAuthorization: boxed,
            externalActionMachineRequestPrivateKey: decodeBase64(installation.privateKey, 'base64url'),
            verifyExecutionAuthorization: async () => admissionCurrent,
            prepareRequesterAccountContext: async (...args) => {
                const prepared = await prepareRequesterAccountContext(...args);
                if (additiveCurrentness && prepared) {
                    preparedCurrentness.push(readRequesterAccountActionContext(prepared.authorization)?.accountEncryptionCurrentness);
                }
                const executor = prepared?.executor;
                return prepared && executor ? { ...prepared, executor: { ...executor, execute: (actionId, actionInput, context) => {
                    startedAs.push({ surface: context?.surface, authority: context?.authority });
                    return executor.execute(actionId, actionInput, context);
                } } } : prepared;
            },
            resolveTarget: ingress.resolveTarget, resolveEncryption: ingress.resolveEncryption, executor: ingress.executor,
        });
        const outcome = await invoke();
        const refusedPhases = phaseDiagnostics.mock.calls.filter(([message]) => message === '[external-action-phase]')
            .map(([, diagnostic]) => diagnostic);
        expect(physicalLaunches, JSON.stringify({ outcome, refusedPhases })).toBe(1);
        if (additiveCurrentness) expect(preparedCurrentness).toEqual([currentness]);
        expect(received, JSON.stringify(outcome)).toBeDefined();
        expect(received?.attribution).toEqual({ serverId: homeId, accountId: 'bob', machineId: 'machine', installationId: installation.installationId });
        expect(received?.credentials.token).toBe(requesterToken);
        expect(received?.savedSecretOperationContext.machineAdmission).toEqual({ actorAccountId: 'bob', custodianAccountId: 'alice' });
        if (switching) {
            expect(failedBirth).toBeUndefined();
            if (!received) throw new Error('Requester custody was not created');
            expect(received.getBoundSessionId(), JSON.stringify({ outcome, refusedPhases })).toBe(sessionId);
            const tracked = [...trackedSessions.values()][0];
            if (!tracked) throw new Error('Missing tracked runner from the real birth');
            expect(tracked.scopedSessionRequester).toBeUndefined();
            requester = tracked.requesterSessionRuntimeContext ?? null;
            if (!requester) throw new Error('The bound custody did not open a runtime');
            assertRequesterReads = true;
            const switchRpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain',
                authorizeRequest: async () => ({ ok: true }) });
            registerMachineRpcHandlers({ rpcHandlerManager: switchRpc,
                handlers: { spawnSession: async () => { throw new Error('Switch must not birth another Session'); },
                    stopSession: async () => false, requestShutdown() {} },
                deps: { switchScopedSessionConnectedAccount: (input, context) => fixture.runtime.switchScopedSessionConnectedAccount(input, context) },
            });
            const callSwitch = (actorAccountId = 'bob', callerAuthority: 'present_user' | 'account_automation' = 'present_user', bindings = guestBindings) =>
                switchRpc.handleRequest({ method: `machine:${RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_SWITCH}`,
                    params: { sessionId, agentId: 'claude', bindings },
                    authorization: { kind: 'session.write', sessionId, authority: 'sessionOwner' },
                    machineAdmission: { machineId: 'machine', installationId: installation.installationId,
                        actorAccountId, custodianAccountId: 'alice', role: actorAccountId === 'alice' ? 'manage' : 'use', encryptionMode: 'plain' },
                    callerAuthority,
                }, undefined, 'authenticated_home_socket');
            for (const result of [await callSwitch('charlie'), await callSwitch('alice'), await callSwitch('bob', 'account_automation')]) {
                expect(result).toEqual({ ok: false, errorCode: 'profile_action_required' });
            }
            const expectOwnPick = async (stage: string) => {
                const result = await callSwitch();
                expect(result, `${stage}: ${JSON.stringify(result)}`).toMatchObject({ ok: true });
            };
            await expectOwnPick('idle');
            const endRunner = async () => {
                trackedSessions.clear();
                if (!homeSession || !requester) throw new Error('Missing Home record or custody from the real birth');
                homeSession = { ...homeSession, active: false };
                await requester.dispose();
                requester = null;
            };
            // Reopen uses the Home tuple and the retained custody. Only the Agent
            // process and its upstream HTTP response are substituted.
            const sendAfterReopen = async () => {
                const launchOptions = tracked.spawnOptions;
                if (!launchOptions) throw new Error('Missing launch options');
                const context = await resolveRequester(sessionId);
                if (!context) throw new Error('Missing retained requester custody');
                try {
                    return await runWithServerHttpBaseUrl(endpoint, async () => {
                        const session = await resolveInactiveConnectedServiceSessionContext({
                            credentials: context.bootstrap.credentials, token: context.bootstrap.credentials.token,
                            currentMachineId: 'machine', sessionId,
                        });
                        if (!session?.vendorResumeId || !session.connectedServiceMaterializationIdentityV1) {
                            throw new Error('Missing saved conversation at reopen');
                        }
                        return await withPreparedProviderLaunch(context, {
                            ...launchOptions, connectedServices: session.connectedServices,
                            connectedServiceMaterializationIdentityV1: session.connectedServiceMaterializationIdentityV1,
                        }, session.vendorResumeId, async (nativeHome, key) => {
                            const history = await readFile(join(nativeHome, projectName, `${session.vendorResumeId}.jsonl`), 'utf8');
                            const response = await fetch(providerRequest, { method: 'POST', headers: { 'x-api-key': key } });
                            return { status: response.status, history };
                        });
                    });
                } finally {
                    await context.dispose();
                }
            };
            if (inFlightPick) {
                const runnerRpc = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' });
                // The native runner stays in its current answer until this daemon retires.
                const admitRestart = createSessionRunnerRestartAdmission(() => runnerRpc, {
                    observeForegroundInputBoundary: signal => new Promise(resolve => {
                        if (signal.aborted) resolve(false);
                        else signal.addEventListener('abort', () => resolve(false), { once: true });
                    }),
                });
                const callSessionRpc = sessionRpc.callSessionRpc;
                vi.spyOn(sessionRpc, 'callSessionRpc').mockImplementation(async call => {
                    if (call.method !== `${sessionId}:${SESSION_RPC_METHODS.SESSION_PROVIDER_INPUT_ADMISSION}`) {
                        return await callSessionRpc(call);
                    }
                    expect(call.token).toBe(requesterToken);
                    return await admitRestart(call.request, call.signal);
                });
                const lifecycle = vi.mocked(startDaemonControlServer).mock.lastCall?.[0].handleConnectedServiceTurnLifecycle;
                if (!lifecycle) throw new Error('Missing runner lifecycle endpoint');
                await lifecycle({ sessionId, turnId: 'guest-answer', event: 'task_started' });
                expect(tracked.activeTurnId).toBe('guest-answer');
                const activeMetadata = homeSession?.ownerMetadata;
                const picked = await callSwitch('bob', 'present_user', bindingsFor('guest-backup'));
                expect(picked, JSON.stringify(picked)).toMatchObject({ ok: true, action: 'restart_requested' });
                expect(tracked.activeTurnId).toBe('guest-answer');
                expect(homeSession?.ownerMetadata).toEqual(activeMetadata);
                await fixture.runtime.keepAcknowledgedConnectedAccountSwitches();
                await endRunner();
                await fixture.dispose();
                fixture = await startDaemon();
                install = fixture.installation;
                expect(await sendAfterReopen()).toEqual({ status: 200, history: expect.stringContaining(conversation) });
                return;
            }
            await endRunner();
            expect(await sendAfterReopen()).toEqual({ status: 401, history: expect.stringContaining(conversation) });
            expect(await callSwitch('charlie', 'present_user', bindingsFor('guest-backup')))
                .toEqual({ ok: false, errorCode: 'profile_action_required' });
            const changed = await callSwitch('bob', 'present_user', bindingsFor('guest-backup'));
            expect(changed, `after Stop: ${JSON.stringify(changed)}`).toMatchObject({ ok: true, action: 'metadata_updated' });
            expect(guestCredentialReads).toContain('guest-backup');
            expect(await sendAfterReopen()).toEqual({ status: 200, history: expect.stringContaining(conversation) });
            await fixture.dispose();
            fixture = await startDaemon();
            install = fixture.installation;
            const reopened = await callSwitch('bob', 'present_user', bindingsFor('guest-backup'));
            expect(reopened, `after daemon restart: ${JSON.stringify(reopened)}`).toMatchObject({ ok: true, action: 'unchanged' });
            expect(await sendAfterReopen()).toEqual({ status: 200, history: expect.stringContaining(conversation) });
            const switchedAgain = await callSwitch();
            expect(switchedAgain, `switch after daemon restart: ${JSON.stringify(switchedAgain)}`).toMatchObject({ ok: true, action: 'metadata_updated' });
            expect(guestCredentialReads).toContain('guest-pick');
            expect(accountListReads).toContain(`Bearer ${requesterToken}`);
            expect(new Set(accountListReads)).toEqual(new Set([`Bearer ${requesterToken}`]));
            return;
        }
        expect(await received?.isCurrent()).toBe(false);
        if (authenticationKind === 'terminal') {
            // Owner decision 2026-11-07 N1: a terminal sign-in that names the UI starts as the CLI it is.
            startedAs.length = 0;
            const explicitUi = await invoke('ui');
            expect(explicitUi).toMatchObject({ kind: 'response', response: { execution: { ok: false } } });
            expect(startedAs).toEqual([{ surface: 'cli', authority: 'account_automation' }]);
            expect(received?.credentials.token).toBe(requesterToken);
            expect(received?.savedSecretOperationContext.machineAdmission).toEqual({ actorAccountId: 'bob', custodianAccountId: 'alice' });
        }
        admissionCurrent = false;
        expect(await received?.isCurrent()).toBe(false);
    } finally {
        try { await requester?.dispose(); await fixture.dispose(); }
        finally {
            try { await currentnessChannel?.close(); }
            finally {
                try { await pluginRuntime?.dispose(); }
                finally { await rm(directory, { recursive: true, force: true }); }
            }
        }
    }
});
