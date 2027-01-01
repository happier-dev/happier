import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { installationKeysAnswerFixture, installationRecipientAnswerFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import '../../../../ui/sources/dev/vitestSetup';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import nacl from 'tweetnacl';
import { beforeEach, afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { createMachineProvisionerSpecializedPreparationAuthorFixture } from '../../../../../packages/plugin-sdk/fixtures/authoring-inference/machineProvisioners';
import { PluginError } from '@happier-dev/plugin-sdk';
import { AccountProfileSchema, AccountSettingsSchema, createActionExecutor, normalizeActionsSettingsV1, type ActionExecutorContext } from '@happier-dev/protocol';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { encodePlainArtifactStoredContent, ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { ApprovalRequestV2Schema, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalExecutionOriginV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { ACCOUNT_SECURITY_PATH_V1, AccountSecurityGetResponseV1Schema } from '@happier-dev/protocol/auth/accountSecurity';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema,
    ExternalActionRequestEnvelopeV1Schema, projectExternalActionPresetPreparationEnvelopeAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { ConnectedPurposeCatalogV1Schema } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { ManagedControllerReportV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { openManagedMachinePresetContentV1, replaceManagedMachinePresetLaunchNameV1, sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { ManagedMachinePresetUpdateInputV1Schema, ManagedMachinePresetV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { MACHINE_PRESET_PREPARE_ACTION_ID_V1, MachinePresetActionOutputSchemasV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import { AcquireResultV1Schema } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { PluginAvailabilityIntentReadActionOutputV1Schema } from '@happier-dev/protocol/plugins/availability/actions';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { ApiMachineClient } from '@/api/apiMachine';
import { ManagedMachineControllerError } from '@/machines/managed/controllerErrors';
import { prepareExternalActionRequesterAccountAuthorization, verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import { fetchAccountProfile } from '@/api/accountProfile';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { configuration } from '@/configuration';
import { encodeStoredCredentials, writeStoredCredentialsForServerId } from '@/persistence';
import { logger } from '@/ui/logger';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { fixture as nativeFixture, roleResult } from '@/plugins/runtime/invocation/actions/managedCustody.testkit';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { addServerProfile, adoptServerProfileHomeConnectionDescriptor } from '@/server/serverProfiles';
import { createCliActionDeps, type SessionSpawnDirectTargetTransport } from '@/session/actions/createCliActionDeps';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createConnectedAccountPurposeBindingOwner } from '../connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createManagedProviderOperationAuthority } from '../connectedServices/purposeBindings/managedProviderOperationAuthority';
import { ConnectedServiceRuntimeRegistry } from '../connectedServices/runtimeRegistry/registry';
import { prepareInstalledRequesterAccountActionContext, prepareRequesterAccountActionContext } from '../sessionEncryption/requesterAccountActionProjection';
import { createDaemonApprovalExecutionAuthorizationPreparer } from '../externalActions/approvalExecutionAuthorization';
import { createDaemonApprovalExecutionOriginCurrentness, createDaemonExternalActionTargetResolver } from '../externalActions/daemonExternalActionTargetResolver';
import { executeExternalAction } from '../externalActions/executeExternalAction';
import { createRequesterSessionControlRuntimeFixture } from '../testkit/requesterSessionControlRuntimeFixture';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness';
import * as installationStore from '@/daemon/identity/store';
import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

// Only the physical listener is substituted; the primary startup constructor remains real.
vi.mock('@/daemon/controlServer', () => ({ startDaemonControlServer: async () => ({ port: 44322, stop: async () => {} }) }));
// The live Account observation consumes the authenticated Home socket boundary.
vi.mock('socket.io-client', async importOriginal => (
    await import('../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary(configureConnectedServerSocketBoundary);
afterEach(() => { vi.restoreAllMocks(); resetActiveAccountSettingsSnapshotForTests(); });
const serverUrl = 'https://primary-isolation.invalid';
const unavailable = async (): Promise<never> => { throw new Error('Unexpected credential transport'); };
const authority = createManagedProviderOperationAuthority({ purposeBindingOwner: createConnectedAccountPurposeBindingOwner({
    store: { read: async () => ({ v: 1, bindings: [] }), update: unavailable, subscribe: () => ({ dispose() {} }) },
    selectTarget: unavailable, resolveTarget: unavailable, materializeAccount: unavailable,
    projectTargetAccounts: unavailable, assertTargetAccountMaterializable: unavailable,
}) });

    it.each(['supported', 'deferred-clone', 'failed', 'approved-own-account', 'approved-admitted-own-account',
        'shared-busy', 'enrolled-on', 'enrolled-off', 'enrolled-unsupported', 'lima-background', 'lima-approved-prepare'] as const)(
      'joins primary daemon Session isolation acquisition before Session birth (%s)', async nativeSandbox => {
        const enrolled = nativeSandbox.startsWith('enrolled-');
        const sharedBusy = nativeSandbox === 'shared-busy';
        const lima = nativeSandbox === 'lima-background' || nativeSandbox === 'lima-approved-prepare';
        const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'account', tokenEpoch: 0,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
        const accountCredentials = { token, encryption: null };
        const settings = AccountSettingsSchema.parse({ actionsSettingsV1: { v: 1,
            approvalWaivedSurfaces: { 'session.spawn_new': ['cli'], 'machines.managed.acquire': ['cli'], 'projects.open': ['cli'] } } });
        const actionsSettingsProvider = createActionSettingsProvider({ accountSettings: settings });
        setActiveAccountSettingsSnapshot({ source: 'network', settings, rawSettings: {}, settingsVersion: 1,
            loadedAtMs: Date.now(), settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(accountCredentials) });
        const directory = await mkdtemp(join(tmpdir(), 'happier-primary-isolation-'));
        const happyHomeDir = join(directory, 'home');
        let active: ApiMachineClient | null = null;
        const controller = { machineId: 'controller', installationId: 'installation-pending' };
        const serverId = 'primary-isolation';
        const launch = { provider: lima ? { pluginId: 'happier.machine.lima', localId: 'lima' } : { pluginId: 'acme.compute', localId: 'vm' },
            schemaVersion: 1, name: 'Local sandbox', choices: lima ? { name: 'local' } : {} };
        const content = sealManagedMachinePresetContentV1({ presetId: 'isolation-preset', mode: 'plain',
            content: { v: 1, name: launch.name, launch, ...(nativeSandbox === 'deferred-clone' ? { projectFiles: { kind: 'git_clone' as const } } : {}) } });
        let preset = ManagedMachinePresetV1Schema.parse({ id: 'isolation-preset', homeId: 'srv_home', revision: 1, owner: { kind: 'account', accountId: 'account' },
            controller, contentEncryptionMode: 'plain', ...content });
        let machine = ManagedMachineV1Schema.parse({ id: 'isolation-resource', homeId: 'srv_home', custodianAccountId: 'account',
            controller, preset: { id: preset.id, revision: 1, contentEncryptionMode: 'plain' }, acquisitionMode: 'resource-bound',
            allocation: 'unsubmitted', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 0,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
        const roles: string[] = [];
        const nativeInputs: unknown[] = [];
        let releaseAcquire!: () => void;
        const acquireReleased = new Promise<void>(resolve => { releaseAcquire = resolve; });
        let notifyAcquireStarted!: () => void;
        const acquireStarted = new Promise<void>(resolve => { notifyAcquireStarted = resolve; });
        let notifyAcquireAccepted!: () => void;
        const acquireAccepted = new Promise<void>(resolve => { notifyAcquireAccepted = resolve; });
        onTestFinished(() => releaseAcquire());
        const base = lima ? createMachineProvisionerSpecializedPreparationAuthorFixture().manifest
            : nativeFixture({ privateNative: true, credentialPurposes: [] }).manifest;
        const manifest = normalizePluginManifestV2({ ...base, id: launch.provider.pluginId,
            ...(lima ? { entrypoints: { daemon: 'daemon.mjs' } } : {}), contributes: { ...base.contributes,
            ...(lima ? { resources: [] } : {}),
            machineProvisioners: base.contributes.machineProvisioners.map(entry => ({ ...entry, id: launch.provider.localId,
                ...(lima ? { preparation: { ...entry.preparation!, cliPayloadDelivery: 'guest-download', defaultOnFirstUse: 'background' as const } } : {}),
                sessionPlacement: { kind: 'controller-local', supportsAgentNativeSandbox: true } })) } });
        const guest = { target: { os: 'linux', arch: 'x64' }, remoteHomeDir: '/opt/happier' } as const;
        const nativeReference = { contributionRef: launch.provider, schemaVersion: 1 };
        const warnings = lima ? vi.spyOn(logger, 'warnLocalFile') : undefined;
        const homeCalls: string[] = [];
        const prepareResponses: unknown[] = [];
        const supplier = Promise.withResolvers<void>();
        if (lima) {
            const fetch = globalThis.fetch;
            vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
                if (!String(args[0]).endsWith('/v1/features')) return await fetch(...args);
                if (roles.includes('bootstrap') && args[1]?.redirect === 'error') await supplier.promise;
                return Response.json({
                    features: {},
                    homeConnectionDescriptor: { v: 1, revision: 1, homeServerIdentityId: 'srv_home',
                        canonicalServerUrl: serverUrl, endpoints: [{ kind: 'https', url: serverUrl }] },
                    capabilities: { guestCli: { source: 'home-payload', line: '0.3', channel: 'stable',
                        payloads: [{ target: guest.target, sha256: 'a'.repeat(64), url: '/v1/runtime/guest-cli/payloads/linux/x64' }] } },
                });
            });
            onTestFinished(() => { supplier.resolve(); vi.unstubAllGlobals(); });
        }
        const admitted = await createAuthoredAdmittedPluginRuntimeFixture({ happyHomeDir,
            ...(lima ? { controller: pluginReloadController } : {}),
            runtimeOptions: { ...(lima ? { pluginIds: [launch.provider.pluginId, 'happier.agent.codex'] } : {}),
                scopedActionRuntime: { credentials: accountCredentials,
                    actionsSettingsProvider: createActionSettingsProvider({ accountSettings: settings }) } },
            plugins: [{ manifest, files: { 'daemon.mjs': `let run;
                export function configure(callback) { run = callback; }
                export function activate(api) { for (const id of ${JSON.stringify(manifest.contributes.actions.map(action => action.id))}) {
                    api.actions.register(id, input => run(id, input));
                } }` }, instantiateCommittedModule(module) {
                if (typeof module.configure !== 'function') throw new Error('Missing native module configuration');
                module.configure(async (role: string, input: unknown) => {
                    roles.push(role); nativeInputs.push({ role, input });
                    if (role === 'acquire') {
                        notifyAcquireStarted(); await acquireReleased;
                        if (nativeSandbox === 'failed') throw new PluginError({ code: 'native_acquire_failed', message: 'Native acquisition failed' });
                    }
                    if (lima) {
                        if (role === 'options') return { base: { launch: launch.choices, nativeFacts: { preparationGuest: guest } },
                            dimensions: { size: [], image: [], location: [], network: [], duration: [] } };
                        if (role === 'acquire') return { kind: 'bound', resource: { ...nativeReference, value: { name: 'guest' } } };
                        if (role === 'bootstrap') return { kind: 'native', transport: nativeReference };
                        if (role === 'prepare-build') return { kind: 'ready',
                            artifact: { ...nativeReference, value: { launch: { name: 'prepared-image' } } } };
                    }
                    return roleResult(role);
                });
                return module;
            } }],
        });
        onTestFinished(() => admitted.dispose());
        // Home persistence, installed-machine RPC and native plugin effects are
        // system boundaries. Session defaults, admission, preset opening,
        // controller custody and native role qualification remain real.
        vi.spyOn(axios, 'request').mockImplementation(async request => {
            if (new URL(String(request.url)).pathname === '/v1/home/governance/get') return { status: 200, data: { homeDefaults: null } };
            if ((request.method ?? 'GET').toUpperCase() === 'GET') return axios.get(String(request.url));
            if (lima && (request.method ?? 'GET').toUpperCase() === 'POST') return axios.post(String(request.url), request.data, request);
            throw new Error(`Unexpected isolation Home request ${String(request.url)}`);
        });
        let replayArtifact: Record<string, unknown> | undefined;
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            if (new URL(String(url)).pathname === '/v1/artifacts/approved-prepare' && replayArtifact) return { status: 200, data: replayArtifact };
            if (lima) homeCalls.push(`GET ${new URL(String(url)).pathname}`);
            if (new URL(String(url)).pathname.endsWith('/connected-accounts/purposes')) return { status: 200,
                data: { status: 'present', revision: 1, content: { t: 'plain', v: { key: 'purposes',
                    value: ConnectedPurposeCatalogV1Schema.parse({ v: 1, bindings: [] }) } } } };
            if (new URL(String(url)).pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
            if (new URL(String(url)).pathname === '/v1/account/profile') return { status: 200, data: AccountProfileSchema.parse({ id: 'account' }) };
            if (new URL(String(url)).pathname === '/v2/account/settings') return { status: 200,
                data: { content: { t: 'plain', v: settings }, version: 1 } };
            if (new URL(String(url)).pathname === ACCOUNT_SECURITY_PATH_V1) return { status: 200,
                data: AccountSecurityGetResponseV1Schema.parse({ v: 1, encryptionMode: 'plain', nativeEmail: null,
                    password: { status: 'not_enrolled', revision: null } }) };
            if (new URL(String(url)).pathname === '/v1/account/encryption/currentness') return { status: 200,
                data: createAccountEncryptionCurrentnessFixture({ settingsVersion: 1 }) };
            if (lima && new URL(String(url)).pathname === '/v2/changes') return { status: 200, data: { changes: [], nextCursor: 0 } };
            if (lima && new URL(String(url)).pathname === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1)
                return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
            if (new URL(String(url)).pathname === '/v1/machines/controller') return { status: 200, data: { machine: {
                id: 'controller', storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
                ...(lima ? { kind: 'persistent', active: true, revokedAt: null, replacedByMachineId: null,
                    installationId: controller.installationId, ...installationKeysAnswerFixture(fixture.installation!, controller.installationId),
                    installationPublicKey: Buffer.from(fixture.installation!.publicKey, 'base64url').toString('base64'),
                    access: { custodian: { accountId: 'account', displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } } : {}),
            } } };
            throw new Error(`Unexpected isolation GET ${String(url)}`);
        });
        const isolationAdmissions: unknown[] = [];
        const isolationReports: unknown[] = [];
        let presetReads = 0;
        const prepareReceipts: { operationId: string }[] = [];
        vi.spyOn(axios, 'post').mockImplementation(async (url, body, requestConfig) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/artifacts/approved-prepare' && replayArtifact) {
                const mutation = body as { header: string; body: string };
                replayArtifact = { ...replayArtifact, ...mutation, headerVersion: Number(replayArtifact.headerVersion) + 1,
                    bodyVersion: Number(replayArtifact.bodyVersion) + 1 };
                return { status: 200, data: { success: true, headerVersion: replayArtifact.headerVersion, bodyVersion: replayArtifact.bodyVersion } };
            }
            if (lima) homeCalls.push(`POST ${path}`);
            if (lima && path === '/v1/plugins/availability/intents/read') return { status: 200,
                data: PluginAvailabilityIntentReadActionOutputV1Schema.parse({ availabilityCursor: 0,
                    hostingCapability: { enabled: false }, intent: null, release: null,
                    uiArtifacts: [], packageAssets: [], managedResources: [], managedResourcesReviewed: true }) };
            if (path.endsWith('/execution-authorization')) {
                const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                const preparing = path.includes(MACHINE_PRESET_PREPARE_ACTION_ID_V1);
                const actionId = preparing ? MACHINE_PRESET_PREPARE_ACTION_ID_V1 : 'session.spawn_new';
                return { status: 200, data: { v: 1, token: preparing ? 'prepare-child-proof' : 'isolation-root-proof',
                    installationRecipient: installationRecipientAnswerFixture(fixture.installation!, controller.installationId), binding: { accountId: 'account', custodianAccountId: 'account',
                    authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain', serverIdentityId: 'srv_home',
                    ...controller, actionId, requestId: request.envelope.requestId, target: request.envelope.target,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
                    ...(preparing ? { admittedMachineRole: 'manage',
                        presetPreparationAdmission: projectExternalActionPresetPreparationEnvelopeAdmissionV1({ actionId, envelope: request.envelope }) } : {}),
                } } };
            }
            if (path === `/v1/actions/${MACHINE_PRESET_PREPARE_ACTION_ID_V1}`) {
                const request = body as { envelope: unknown; executionAuthorization: unknown };
                const response = await executeInstalledAction(MACHINE_PRESET_PREPARE_ACTION_ID_V1,
                    ExternalActionRequestEnvelopeV1Schema.parse(request.envelope),
                    ExternalActionExecutionAuthorizationV1Schema.parse(request.executionAuthorization), requestConfig?.signal as AbortSignal | undefined)
                    .catch((error: unknown) => { prepareResponses.push(String(error)); throw error; });
                prepareResponses.push(response.execution);
                if (response.execution.ok) {
                    const receipt = MachinePresetActionOutputSchemasV1[MACHINE_PRESET_PREPARE_ACTION_ID_V1].safeParse(response.execution.result);
                    if (receipt.success) prepareReceipts.push(receipt.data);
                }
                return { status: 200, data: response };
            }
            if (path.endsWith('/verify')) return { status: 200, data: { ok: true } };
            if (path === '/v1/sessions' && sharedBusy) return { status: 409, data: { error: 'session-managed-target-busy' } };
            if (path.endsWith('/presets/get')) {
                presetReads += 1;
                return { status: 200, data: { kind: 'found', preset } };
            }
            if (lima && path.endsWith('/presets/update')) {
                const mutation = ManagedMachinePresetUpdateInputV1Schema.parse(body);
                if (mutation.expectedRevision !== preset.revision) return { status: 409,
                    data: { kind: 'conflict', currentRevision: preset.revision } };
                preset = ManagedMachinePresetV1Schema.parse({ ...preset, ...mutation.patch, revision: preset.revision + 1 });
                return { status: 200, data: { kind: 'saved', preset } };
            }
            if (path.endsWith('/lookup-by-tags')) return { status: 200, data: { sessions: [] } };
            if (path.endsWith('/admit')) {
                isolationAdmissions.push(body);
                if (sharedBusy) {
                    const { requestId } = body as { requestId: string };
                    const prior = isolationAdmissions.slice(0, -1).some(value => (value as { requestId: string }).requestId === requestId);
                    const incumbent = isolationAdmissions.length === 1 || prior;
                    machine = ManagedMachineV1Schema.parse({ ...machine, id: incumbent ? 'incumbent' : 'replacement',
                        allocation: incumbent ? 'bound' : 'unsubmitted' });
                    const snapshot = incumbent ? replaceManagedMachinePresetLaunchNameV1({
                        presetId: preset.id, mode: 'plain', content: content.content, launchName: launch.name,
                        nativeResult: AcquireResultV1Schema.parse(roleResult('acquire')),
                    }) : content.content;
                    expect(snapshot).not.toBeNull();
                    return { status: 200, data: { machine, presetContent: { content: snapshot, recipients: content.recipients }, replayed: incumbent } };
                }
                return { status: 200, data: { machine, presetContent: content, replayed: false } };
            }
            if (path.endsWith('/current')) return { status: 200, data: { machine, current: true } };
            if (path.endsWith('/submit')) {
                machine = ManagedMachineV1Schema.parse({ ...machine, allocation: 'may-exist' });
                return { status: 200, data: { machine, submitted: true } };
            }
            if (path.endsWith('/report')) {
                isolationReports.push(body);
                const report = ManagedControllerReportV1Schema.parse(body);
                machine = ManagedMachineV1Schema.parse({ ...machine,
                    allocation: report.result.kind === 'bound' ? 'bound' : machine.allocation });
                return { status: 200, data: { machine } };
            }
            throw new Error(`Unexpected isolation POST ${path}`);
        });
        const nativeRpc = async (method: string) => {
            if (method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT || method === RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE)
                return { ok: true, directory: '/tmp', directoryKind: 'path', directoryCreationRequired: false, checkout: null };
            if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return { protocolVersion: 1, projection: {
                v: 2, generation: 1, familiesById: {}, agentsById: { codex: { id: 'codex', title: 'Codex',
                    capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true }, nativeSandbox: { off: true } } } } } };
            if (method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1, results: { 'cli.codex': { ok: true, checkedAt: 1, data: {
                installed: true, version: '1.0', latestVersion: null, update: { supported: false, command: null },
                signIn: { status: 'signedIn', loginSupport: 'unsupported' }, platform: { supported: true },
                install: { available: false, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [] } } } };
            throw new Error(`Unexpected isolation native RPC ${method}`);
        };
        vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(request => nativeRpc(request.method));
        vi.spyOn(machineRpc, 'callMachineRpc').mockImplementation(request => nativeRpc(request.method));
        const launched: Parameters<SessionSpawnDirectTargetTransport['spawnedSession']['spawn']>[0][] = [];
        const isolationChildResults: unknown[] = [];
        const isolationQualifications: boolean[] = [];
        let isolationFailure: unknown;
        const fixture = await createRequesterSessionControlRuntimeFixture({ happyHomeDir,
            activeServerDir: join(happyHomeDir, 'servers', serverId), serverId, serverHttpBaseUrl: serverUrl,
            machineId: 'controller', custodianAccountId: 'account', credentials: accountCredentials,
            connectedServicesMaterializationBaseDir: join(directory, 'connected-services'),
            registry: new ConnectedServiceRuntimeRegistry(), trackedSessions: new Map(), getRequester: () => null,
            getApiMachineForSessions: () => active, resolveQualifiedConnectedAccountV4Support: () => 'advertised',
            beforeStartup: async () => {
                await writeStoredCredentialsForServerId(serverId, accountCredentials);
                const profile = await addServerProfile({ name: serverId, serverUrl, webappUrl: serverUrl });
                await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: profile.id, observation: 'exact', descriptor: {
                    v: 1, homeServerIdentityId: 'srv_home', canonicalServerUrl: serverUrl, revision: 1,
                    endpoints: [{ kind: 'https', url: serverUrl }],
                } });
            },
            startup: { pluginRuntimeController: admitted.controller, managedProviderOperationAuthority: authority,
                resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'controller', serverIdentityId: 'srv_home' }) },
        });
        if (!fixture.installation) throw new Error('Missing installed primary daemon identity');
        controller.installationId = fixture.installation.installationId;
        preset.controller = controller;
        machine = ManagedMachineV1Schema.parse({ ...machine, controller });
        active = new ApiMachineClient(token, { id: 'controller', encryptionMode: 'plain', metadata: {
            host: 'worker', platform: 'linux', happyCliVersion: 'dev', homeDir: directory, happyHomeDir,
        }, metadataVersion: 1, daemonState: null, daemonStateVersion: 0 });
        const operations = active;
        const managed = fixture.runtime.managedMachinePolicyAdapter;
        async function executeInstalledAction(actionId: typeof MACHINE_PRESET_PREPARE_ACTION_ID_V1,
            envelope: ReturnType<typeof ExternalActionRequestEnvelopeV1Schema.parse>,
            executionAuthorization: ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse>, signal?: AbortSignal) {
            const owner = fixture.runtime.externalActionIngressOwner;
            const installation = fixture.installation;
            if (!owner || !installation) throw new Error('Missing installed Action ingress');
            const result = await executeExternalAction({ ...owner, actionId, envelope, executionAuthorization,
                principal: { accountId: 'account', authority: 'present_user', authentication: { kind: 'account', tokenEpoch: 0 } },
                currentMachineId: 'controller', currentAccountId: 'account', currentInstallationId: controller.installationId,
                verifyExecutionAuthorization: request => verifyExternalActionExecutionAuthorizationCurrent({ ...request,
                    privateKey: installation.privateKey, installationId: controller.installationId, serverHttpBaseUrl: serverUrl }),
                signal });
            if (result.kind !== 'response' || result.response.v !== 1) throw new Error(`Installed Action ingress refused ${actionId}: ${result.kind}`);
            return result.response;
        }
        onTestFinished(async () => { await active?.shutdown(); await fixture.dispose(); await rm(directory, { recursive: true, force: true }); });
        const deps = createCliActionDeps({ credentials: accountCredentials, token, sessionId: '', mode: 'plain', ctx: null,
            serverId: configuration.activeServerId, serverIdentityId: 'srv_home', serverHttpBaseUrl: serverUrl,
            externalActionMachineRequestPrivateKey: fixture.installation.privateKey, externalActionMachineInstallationId: controller.installationId,
            actionsSettingsProvider,
            savedSecretOperationContext: createInvocationSavedSecretOperationContextV1({ credentials: accountCredentials,
                serverHttpBaseUrl: serverUrl, isCurrent: async () => true, snapshot: { settings, settingsVersion: 1,
                    loadedAtMs: 1, settingsSecretsReadKeys: [], source: 'network', scopeKey: resolveAccountSettingsScopeKey(accountCredentials),
                    whenRefreshed: null, connectedPurposeCatalog: { status: 'ready', revision: 1, record: { key: 'purposes',
                        value: ConnectedPurposeCatalogV1Schema.parse({ v: 1, bindings: [] }) } } } }),
            acquireSessionIsolationSandbox: async request => {
                try {
                    const resolveNativeSandbox = request.resolveNativeSandbox;
                    return await managed.acquireSessionIsolationSandbox({ ...request,
                        ...(resolveNativeSandbox ? { resolveNativeSandbox: supports => {
                            isolationQualifications.push(supports);
                            return resolveNativeSandbox(supports);
                        } } : {}),
                        executeSessionIsolationAcquire: async (input, context) => {
                            const result = await request.executeSessionIsolationAcquire(input, context);
                            isolationChildResults.push(result);
                            notifyAcquireAccepted();
                            return result;
                        },
                    });
                } catch (error) {
                    isolationFailure = error instanceof Error ? { name: error.name, message: error.message, stack: error.stack,
                        ...(error instanceof ManagedMachineControllerError ? { failureCause: error.failureCause, details: error.details } : {}) } : error;
                    throw error;
                }
            },
            sessionSpawnDirectTargetTransport: { machineId: 'controller', readMachineMetadataSnapshot: () => ({ status: 'ready', metadataVersion: 1,
                metadata: enrolled ? {
                    isolationV1: { environment: 'managed-guest', provisionerId: 'acme.compute/vm',
                        ...(nativeSandbox !== 'enrolled-unsupported' ? { supportsAgentNativeSandbox: true } : {}) },
                } : { isolationPolicyV1: { agentNativeSandboxEnabled: true,
                    configuredSandboxes: { local: { provisioner: launch.provider, presetId: preset.id } },
                    workKinds: { sessions: { kind: 'sandbox', configuredSandboxId: 'local', lifecycle: sharedBusy ? 'shared-kept' : 'fresh' },
                        botsChannels: { kind: 'directly' }, automationsWorkflows: { kind: 'directly' } } } } }),
                prepare: async () => ({ ok: true, directory: '/tmp', directoryKind: 'path', directoryCreationRequired: false, checkout: null }),
                spawnedSession: { spawn: async request => { launched.push(request);
                    // The real Home refuses Session birth until its managed resource is bound.
                    if (!enrolled && machine.allocation !== 'bound') return { type: 'error', errorMessage: 'session-origin-forbidden' };
                    if (sharedBusy && machine.id === 'incumbent') {
                        const { postSessionCreationRequest } = await import('@/session/transport/http/sessionCreation');
                        const { readSessionCreationTerminalSpawnErrorDetail } = await import('@/api/session/sessionCreationTerminalSpawnErrorDetail');
                        const { buildSessionCreationTerminalSpawnErrorResult } = await import('@/daemon/sessions/onHappySessionWebhook');
                        try {
                            await postSessionCreationRequest({ serverUrl, token, body: {} });
                        } catch (error) {
                            const detail = readSessionCreationTerminalSpawnErrorDetail(error);
                            if (detail) return buildSessionCreationTerminalSpawnErrorResult(detail);
                            throw error;
                        }
                        throw new Error('Incumbent guest must refuse a competing birth');
                    }
                    return { type: 'success', sessionId: 'created',
                    sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } } }; },
                    resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }) } },
            machineActionDirectTargetTransport: { machineId: 'controller', invoke: nativeRpc,
                // Installed Project service is the physical Source boundary; admission and lowering remain real.
                openProject: async input => {
                    expect(input).toMatchObject({ machineId: 'controller', source: { kind: 'folder', path: '/chosen/source' },
                        materialization: { kind: 'attach' }, cloneSource: true });
                    return { kind: 'opened', workspace: { serverId: 'srv_home', machineId: 'controller',
                        workspaceId: 'source-project', rootPath: '/chosen/source' }, directory: '/chosen/source', setup: 'notRequired',
                        cloneSource: { source: { provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                            repository: { nameWithOwner: 'owner/original' }, protocol: 'https' }, branch: 'feature/original' } };
                },
            },
        });
        let approval: ApprovalRequest | undefined;
        let executor: ReturnType<typeof createActionExecutor>;
        const replayLifetime = new AbortController();
        onTestFinished(() => replayLifetime.abort());
        const resolveOrigin = async () => ({ machineId: 'controller', serverIdentityId: 'srv_home' });
        const prepareApprovalExecutionAuthorization = createDaemonApprovalExecutionAuthorizationPreparer({
            receivingCustody: testAccountActionCustody,
            machineId: 'controller', serverId: configuration.activeServerId, serverBaseUrl: serverUrl,
            resolveCurrentMachineExecutionOriginContext: resolveOrigin, daemonWorkSignal: replayLifetime.signal,
            // Match the daemon's admitted requester policy provider: it reads
            // this own-Account Home through the real settings bootstrap owner.
            readAdmittedRequesterActionsSettings: async ({ signal }) => {
                const snapshot = await runWithServerHttpBaseUrl(serverUrl, () => bootstrapAccountSettingsContext({
                    credentials: accountCredentials, signal: signal ?? replayLifetime.signal,
                    mode: 'blocking', publication: 'invocation',
                }));
                return snapshot.settings.actionsSettingsV1;
            },
            prepareRequesterAccountContext: request => prepareInstalledRequesterAccountActionContext({ ...request,
                purpose: { kind: 'external_action' }, machineId: 'controller', serverId: configuration.activeServerId,
                serverHttpBaseUrl: serverUrl, ownCredentials: accountCredentials,
                resolveCurrentMachineExecutionOriginContext: resolveOrigin, createExecutor: () => executor,
            }),
        });
        const isApprovalExecutionOriginCurrent = createDaemonApprovalExecutionOriginCurrentness({
            accountId: 'account', machineId: 'controller', serverId: configuration.activeServerId,
            resolveCurrentMachineExecutionOriginContext: resolveOrigin,
            resolveTarget: createDaemonExternalActionTargetResolver({ credentials: accountCredentials }),
            isAccountCurrent: async signal => (await fetchAccountProfile({ token, projection: 'self', signal })).id === 'account',
            listAccountApiTokens: unavailable, externalActionMachinePublicKey: readInstallationMlDsa65PublicKey(fixture.installation),
            verifyExternalExecutionAuthorization: request => verifyExternalActionExecutionAuthorizationCurrent({ ...request,
                privateKey: fixture.installation!.privateKey, installationId: controller.installationId, serverHttpBaseUrl: serverUrl }),
        });
        executor = createActionExecutor({ ...deps, managedMachineAction: managed,
            approvalsGet: async () => approval ?? null,
            approvalsUpdate: async ({ request }) => { approval = request; return { ok: true }; },
            isApprovalExecutionOriginCurrent,
            prepareApprovalExecutionAuthorization,
            runActionOperation: request => operations.runActionOperation(request) });
        if (nativeSandbox === 'lima-approved-prepare') {
            const actionId = MACHINE_PRESET_PREPARE_ACTION_ID_V1;
            const input = { homeId: 'srv_home', machineId: 'controller', id: preset.id, expectedRevision: preset.revision };
            const authorization = await prepareExternalActionRequesterAccountAuthorization({ actionId, input,
                requestId: 'approved-prepare', target: { kind: 'machine', machineId: 'controller' }, machineId: 'controller',
                accountId: 'account', accountEncryptionMode: 'plain', tokenEpochHint: 0, token, serverId: configuration.activeServerId,
                serverIdentityId: 'srv_home', serverHttpBaseUrl: serverUrl, installationId: controller.installationId,
                privateKey: fixture.installation.privateKey });
            if (!authorization) throw new Error('Home did not admit preset preparation');
            const context: ActionExecutorContext = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
                runtimeAccountId: 'account', serverId: configuration.activeServerId, serverIdentityId: 'srv_home',
                actionRequestId: 'approved-prepare', externalActionExecutionAuthorization: authorization,
                externalActionTarget: authorization.binding.target,
                originalActionEnvelope: { v: 1, requestId: 'approved-prepare', target: authorization.binding.target, input },
                signExternalActionApprovalInput: request => signExternalActionApprovalInputV1({ ...request,
                    authorizationToken: authorization.token, privateKey: fixture.installation!.privateKey }) };
            approval = ApprovalRequestV2Schema.parse({ v: 2, status: 'approved', createdAtMs: 1, updatedAtMs: 2,
                createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId, actionArgs: input,
                summary: 'Prepare preset', decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user' },
                executionOriginV1: buildApprovalExecutionOriginV1({ actionId, input, context, targetSessionId: null }) });
            releaseAcquire();
            supplier.resolve();
            replayArtifact = { id: 'approved-prepare', ownerAccountId: 'account', access: 'owner', encryptionMode: 'plain',
                publicAudience: 'none', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                header: encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(approval)),
                body: encodePlainArtifactStoredContent({ body: JSON.stringify(approval) }),
                headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 2 };
            const replay = fixture.runtime.externalActionIngressOwner?.executor;
            if (!replay?.replayApprovedApprovalRequest) throw new Error('Missing installed approval replay');
            const result = await replay.replayApprovedApprovalRequest({ artifactId: 'approved-prepare', callerAuthority: 'present_user',
                currentAccount: { accountId: 'account', serverId: configuration.activeServerId, serverIdentityId: 'srv_home',
                    actionsSettings: actionsSettingsProvider.getActionsSettings() } });
            expect(result, JSON.stringify({ result, roles, homeCalls })).toMatchObject({ ok: true,
                result: { status: 'executed', execution: { ok: true } } });
            expect(presetReads).toBeGreaterThan(0);
            await vi.waitFor(() => expect(openManagedMachinePresetContentV1({ presetId: preset.id, mode: 'plain', content: preset.content })?.prepared)
                .toMatchObject({ status: 'ready' }));
            return;
        }
        const input = SessionSpawnNewInputV2Schema.parse({ creationKey: 'isolation-spawn',
            executionTarget: { serverId: configuration.activeServerId, machineId: 'controller' }, directory: { kind: 'path', path: '/tmp' },
            ...(nativeSandbox === 'supported' ? { managedTargetPlacement: { managedId: 'named-by-the-start', workspaceRoot: '/workspace' } } : {}),
            ...(nativeSandbox === 'deferred-clone' ? { sessionPlacement: { kind: 'machine',
                target: { serverId: configuration.activeServerId, machineId: 'controller' },
                projectFilesSource: { target: { serverId: configuration.activeServerId, machineId: 'controller' }, directory: '/chosen/source' } } } : {}),
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }, memoryEnabled: false,
            configuration: { mode: { value: null, updatedAtMs: 1 },
                model: { value: null, updatedAtMs: 1, selectionSource: 'inherited' },
                permissionIntent: { value: null, updatedAtMs: 1 }, options: {},
                ...(enrolled ? { nativeSandbox: nativeSandbox === 'enrolled-off' ? 'off' : 'on' } : {}) } });
        const authorization = await prepareExternalActionRequesterAccountAuthorization({ actionId: 'session.spawn_new', input,
            requestId: 'isolation-spawn', target: { kind: 'machine', machineId: 'controller' }, machineId: 'controller',
            accountId: 'account', accountEncryptionMode: 'plain', tokenEpochHint: 0, token, serverId: configuration.activeServerId,
            serverIdentityId: 'srv_home', serverHttpBaseUrl: serverUrl, installationId: controller.installationId, privateKey: fixture.installation.privateKey });
        if (!authorization) throw new Error('Home did not admit the Session isolation root');
        const creationDefaults = lima ? { context: {}, authoredChoices: {} } : undefined;
        const requesterAuthorization = creationDefaults ? sealExternalActionRequesterAccountContextV1({ authorization,
            credentials: encodeStoredCredentials(accountCredentials), purpose: { kind: 'external_action' },
            invocation: { surface: 'cli', authority: 'present_user', caller: { kind: 'host' }, sessionCreationDefaults: creationDefaults },
            ...await readOwnInstallationRecipient(fixture.installation), randomBytes: nacl.randomBytes }) : authorization;
        const approvedReplay = nativeSandbox.startsWith('approved-');
        const requester = approvedReplay ? null : await prepareRequesterAccountActionContext({ authorization: requesterAuthorization, purpose: { kind: 'external_action' },
            machineId: 'controller', installationId: controller.installationId, installationPrivateKey: Buffer.from(fixture.installation.privateKey, 'base64url'),
            serverId: configuration.activeServerId, serverIdentityId: 'srv_home', serverHttpBaseUrl: serverUrl,
            ownCredentials: accountCredentials, isCurrent: async () => true, createExecutor: () => executor });
        if (!requester && !approvedReplay) throw new Error('The receiving host must open its admitted requester custody');
        onTestFinished(() => requester?.dispose());
        const rootContext: ActionExecutorContext = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
            actionsSettings: normalizeActionsSettingsV1(settings.actionsSettingsV1), runtimeAccountId: 'account', actionRequestId: 'isolation-spawn',
            serverId: configuration.activeServerId, serverIdentityId: 'srv_home',
            ...(requester ? { externalActionExecutionAuthorization: requester.authorization }
                : nativeSandbox === 'approved-admitted-own-account' ? { externalActionExecutionAuthorization: authorization } : {}),
            signExternalActionApprovalInput: request => signExternalActionApprovalInputV1({ ...request,
                authorizationToken: authorization.token, privateKey: fixture.installation!.privateKey }),
            ...(creationDefaults ? { sessionCreationDefaults: creationDefaults } : {}),
            externalActionTarget: authorization.binding.target,
            originalActionEnvelope: { v: 1, requestId: 'isolation-spawn', target: authorization.binding.target, input } };
        if (approvedReplay) {
            // An unsigned historical root remains refused; new roots retain the
            // same Home admission and installation signature through approval.
            approval = ApprovalRequestV2Schema.parse({ v: 2, status: 'approved', createdAtMs: 1, updatedAtMs: 2,
                createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId: 'session.spawn_new', actionArgs: input,
                summary: 'Start Session', decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user' }, executionOriginV1:
                nativeSandbox === 'approved-admitted-own-account' ? buildApprovalExecutionOriginV1({
                    actionId: 'session.spawn_new', input, context: rootContext, targetSessionId: null,
                }) : {
                    v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
                    serverId: configuration.activeServerId, serverIdentityId: 'srv_home', accountId: 'account',
                    machineId: 'controller', target: { kind: 'machine', machineId: 'controller' },
                    actionId: 'session.spawn_new', requestId: 'isolation-spawn',
                } });
            releaseAcquire();
            // The production CLI replay wrapper supplies this current captured
            // Account/Home policy; stored Artifact provenance does not carry it.
            const result = await executor.replayApprovedApprovalRequest({ artifactId: 'own-account-spawn', callerAuthority: 'present_user',
                currentAccount: { accountId: (await fetchAccountProfile({ token, projection: 'self' })).id,
                    serverId: configuration.activeServerId, serverIdentityId: 'srv_home',
                    actionsSettings: actionsSettingsProvider.getActionsSettings() } });
            if (nativeSandbox === 'approved-own-account') {
                expect(result).toMatchObject({ ok: true, result: { status: 'failed', execution: {
                    ok: false,
                } } });
                expect(isolationAdmissions).toEqual([]);
                expect(roles).toEqual([]);
                expect(launched).toEqual([]);
                return;
            }
            expect(result, JSON.stringify({ result, isolationFailure, isolationChildResults,
                isolationAdmissions, isolationReports, roles, nativeInputs })).toMatchObject({
                ok: true, result: { status: 'executed', execution: { ok: true, result: { type: 'success' } } },
            });
            expect(isolationAdmissions).toHaveLength(1);
            expect(isolationAdmissions[0]).toMatchObject({ originalActionEnvelope: rootContext.originalActionEnvelope });
            expect(roles.filter(role => role === 'acquire')).toHaveLength(1);
            expect(launched).toHaveLength(1);
            return;
        }
        const start = () => operations.observeActionExecution({ actionId: 'session.spawn_new', input, actionRequestId: 'isolation-spawn',
            actionContext: rootContext,
            execute: operation => executor.execute('session.spawn_new', input, { ...rootContext, ...operation }) });
        if (lima) {
            const diagnostics = () => JSON.stringify({ roles, homeCalls, prepareResponses,
                warnings: warnings?.mock.calls.filter(([message]) => message === '[managed-preset.background-prepare] Failed'
                    || message === '[external-action-phase]') });
            releaseAcquire();
            const outcome = await start();
            expect(outcome, JSON.stringify({ outcome, trace: diagnostics() })).toMatchObject({ ok: true, result: { type: 'success' } });
            expect(isolationAdmissions, diagnostics()).toEqual([expect.objectContaining({ acquisitionMode: 'resource-bound' })]);
            expect(launched).toHaveLength(1);
            expect(roles).not.toContain('prepare-build');
            supplier.resolve();
            await vi.waitFor(() => expect(prepareReceipts, diagnostics()).toHaveLength(1));
            const completed = await operations.waitForActionOperationCompletion({ accountId: 'account', machineId: 'controller' },
                prepareReceipts[0]!.operationId);
            expect(completed, diagnostics()).toMatchObject({ actionId: MACHINE_PRESET_PREPARE_ACTION_ID_V1, state: 'succeeded' });
            expect(openManagedMachinePresetContentV1({ presetId: preset.id, mode: 'plain', content: preset.content })?.prepared)
                .toMatchObject({ status: 'ready', operationId: prepareReceipts[0]!.operationId });
            return;
        }
        if (enrolled) {
            const result = await start();
            expect(isolationAdmissions).toEqual([]);
            if (nativeSandbox === 'enrolled-unsupported') {
                expect(result).toMatchObject({ ok: false, errorCode: 'target_unavailable',
                    details: { failureCause: { nativeErrorReason: 'not_available_in_sandbox_type' } } });
                expect(launched).toEqual([]);
            } else {
                expect(result).toMatchObject({ ok: true, result: { type: 'success' } });
                expect(launched).toEqual([expect.objectContaining({ nativeSandbox: nativeSandbox === 'enrolled-off' ? 'off' : 'on' })]);
            }
            return;
        }
        if (sharedBusy) {
            releaseAcquire();
            const lost = await start();
            expect(lost, JSON.stringify({ lost, isolationFailure, isolationChildResults, isolationAdmissions, isolationReports, roles, launched }))
                .toMatchObject({ ok: false, errorCode: 'spawn_failed',
                details: { type: 'error', retryable: true, launchError: { code: 'session-managed-target-busy' } } });
            const retried = await start();
            expect(retried, JSON.stringify({ retried, isolationFailure, isolationChildResults, isolationAdmissions, isolationReports, roles, launched }))
                .toMatchObject({ ok: true, result: { type: 'success' } });
            expect(presetReads).toBe(2);
            expect(isolationAdmissions).toMatchObject([
                { originalActionEnvelope: rootContext.originalActionEnvelope },
                { originalActionEnvelope: rootContext.originalActionEnvelope },
            ]);
            expect(roles.filter(role => role === 'acquire')).toHaveLength(1);
            expect(launched).toMatchObject([
                { managedTargetPlacement: { managedId: 'incumbent' }, sessionCreationTag: expect.any(String) },
                { managedTargetPlacement: { managedId: 'replacement' }, sessionCreationTag: launched[0]?.sessionCreationTag },
            ]);
            return;
        }
        const pendingResult = start();
        let settledWhileAcquiring = false;
        void pendingResult.then(() => { settledWhileAcquiring = true; }, () => { settledWhileAcquiring = true; });
        await Promise.all([acquireAccepted, acquireStarted]);
        // Let the admitted operation reach its existing completion join while
        // the native plugin boundary remains held.
        await new Promise<void>(resolve => setImmediate(resolve));
        const launchedWhileAcquiring = [...launched];
        const settledBeforeNativeCompletion = settledWhileAcquiring;
        releaseAcquire();
        const result = await pendingResult;
        const diagnostic = JSON.stringify({ result, isolationChildResults, isolationQualifications, isolationFailure,
            isolationAdmissions, isolationReports, roles, launched });
        expect(settledBeforeNativeCompletion, diagnostic).toBe(false);
        expect(launchedWhileAcquiring, diagnostic).toEqual([]);
        if (nativeSandbox === 'failed') {
            expect(result, diagnostic).toMatchObject({ ok: false, errorCode: 'spawn_failed',
                details: { type: 'error', code: 'spawn_failed',
                    launchError: { kind: 'launch_error', code: 'native_acquire_failed' } } });
            expect(launched).toEqual([]);
            return;
        }
        expect(result, diagnostic).toMatchObject({ ok: true, result: { type: 'success' } });
        expect(isolationAdmissions, diagnostic).toEqual([expect.objectContaining({ acquisitionMode: 'resource-bound' })]);
        expect(machine.acquisitionMode).toBe('resource-bound');
        // Bootstrap opens a transport carrier; installing a CLI or daemon would
        // also require native exec/file effects or enrollment HTTP, which the
        // real boundary recorders expose or reject.
        // This newly selected preset has no saved configuration facts: the
        // capture owner qualifies it once before the two native effects.
        expect(roles, diagnostic).toEqual(['check', 'options', 'acquire', 'bootstrap']);
        expect(nativeInputs, diagnostic).toContainEqual({ role: 'bootstrap', input: { resource: {} } });
        expect(machine.enrolledMachineId).toBeUndefined();
        expect(launched).toHaveLength(1);
        expect(launched[0]).toMatchObject({ nativeSandbox: 'on' });
        // Machine policy decides the place, so its record never sends a reopened Session to the one the start named.
        expect(launched[0]).toHaveProperty('sessionCreationCorrespondence.recipe.managedCreation');
        expect(launched[0]).not.toHaveProperty('sessionCreationCorrespondence.recipe.managedTargetPlacement');
        if (nativeSandbox === 'deferred-clone') expect(launched[0]).toMatchObject({
            managedTargetPlacement: { projectFiles: { kind: 'git_clone', branch: 'feature/original', source: { repository: { nameWithOwner: 'owner/original' } } } },
            sessionCreationCorrespondence: { recipe: { projectFiles: { kind: 'git_clone', branch: 'feature/original', source: { repository: { nameWithOwner: 'owner/original' } } } } },
        });
    });
