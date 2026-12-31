import '../../../../../cli/src/daemon/agentIsolation/agentIsolationTailscaleOs.testkit';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Server, Socket } from 'socket.io';
import tweetnacl from 'tweetnacl';
import { afterAll, beforeAll, describe, expect, it, vi, beforeEach } from 'vitest';
import { AutomationTriggerIdSchema, encodePlainMachineStoredContent, SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1 } from '@happier-dev/protocol';
import { MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { prepareManagedOpaquePresetReportV1 } from '@happier-dev/cli-common/machines/managed/presetAcquire';
import { ACTION_OPERATION_RPC_METHODS_V2 } from '@happier-dev/protocol/actions/operations/v1';
import { MANAGED_SERVER_ENROLLMENT_IDENTITY_V1 } from '@happier-dev/protocol/machines/managed/enrollmentIdentityV1';
import { bindManagedRunStartV1, ManagedAcquireRunStartV1Schema } from '@happier-dev/protocol/machines/managed/agentStartV1';
import { ManagedAdmissionOutputV1Schema, managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { materializeActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { bindExternalActionExecutionAuthorizationHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { createExternalActionDaemonDispatchResponse, ExternalActionDaemonDispatchRequestSchema } from '@happier-dev/protocol/actions';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpc/errors';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { auth } from '@/app/auth/auth';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableErrorHandlers } from '@/app/api/utils/enableErrorHandlers';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { WorkflowRunStartResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { registerAuthPingRoute } from '@/app/api/routes/auth/registerAuthPingRoute';
import { changesRoutes } from '@/app/api/routes/changes/changesRoutes';
import { accountRoutes } from '@/app/api/routes/account/accountRoutes';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { automationRoutes } from '@/app/api/routes/automations/automationRoutes';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { sessionRoutes } from '@/app/api/routes/session/sessionRoutes';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { accessKeysRoutes } from '@/app/api/routes/accessKeys/accessKeysRoutes';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { startSocket } from '@/app/api/socket';
import { machineUpdateHandler } from '@/app/api/socket/machineUpdateHandler';
import { VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY } from '@/app/api/socket/machineSocketInstallationProof';
import { createFakeSocket, createSocketRoomDiscoveryHarness, getSocketHandler } from '@/app/api/testkit/socketHarness';
import { createExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { plainPrivateLabel } from '@/testkit/privateLabelFixture';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { createAutomation } from '@/app/automations/automationCrudService';
import { cancelAutomationRun } from '@/app/automations/automationRunService';
import { runAutomationScheduleWorkerPass } from '@/app/automations/automationScheduleWorker';
import { freezeAutomationRunInput } from '@/app/automations/automationRunAdmissionService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { ApiMachineClient, CURRENT_MACHINE_OPERATION_PROTOCOL_CAPABILITIES_V1 } from '../../../../../cli/src/api/apiMachine';
import { registerMachineSessionRpcHandlers } from '../../../../../cli/src/api/machine/rpcHandlers.sessions';
import { RpcHandlerManager } from '../../../../../cli/src/api/rpc/RpcHandlerManager';
import { admitCliReportedAccountMode } from '../../../../../cli/src/api/client/accountModeAdmission';
import { runWithServerHttpBaseUrl } from '../../../../../cli/src/api/client/serverHttpBaseUrl';
import { dispatchOriginalAccountAction, verifyExternalActionExecutionAuthorizationCurrent } from '../../../../../cli/src/api/externalActionExecutionAuthorization';
import { createAgentIsolationEffectsBoundary } from '../../../../../cli/src/daemon/agentIsolation/agentIsolationEffects.testkit';
import { createAutomationClaimClient } from '../../../../../cli/src/daemon/automation/automationClaimClient';
import { signPluginInstallationPublisherHeader } from '../../../../../cli/src/plugins/installations/publisherProof';
import { executeClaimedRun } from '../../../../../cli/src/daemon/automation/automationRunExecutor';
import { configuration } from '../../../../../cli/src/configuration';
import { createDaemonApprovalExecutionOriginCurrentnessFromCredentials, createDaemonExternalActionTargetResolver } from '../../../../../cli/src/daemon/externalActions/daemonExternalActionTargetResolver';
import { executeExternalAction } from '../../../../../cli/src/daemon/externalActions/executeExternalAction';
import { createMachineNativeEffectAdmission, machineNativeEffectAdmission } from '../../../../../cli/src/daemon/local/services/launch/machineNativeEffectAdmission';
import * as installationStore from '../../../../../cli/src/daemon/identity/store';
import { ensureLocalMachineId } from '../../../../../cli/src/daemon/machineIdentity/machineRegistrationStore';
import { prepareInstalledRequesterAccountActionContext } from '../../../../../cli/src/daemon/sessionEncryption/requesterAccountActionProjection';
import { withConfiguredDaemonTestHome } from '../../../../../cli/src/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createMachineSetupAction, createMachineSetupPlanAction } from '../../../../../cli/src/machines/setup/machineSetupAction';
import { finishHomeCreation } from '../../../../../cli/src/machines/setup/finishHomeCreation';
import { fetchServerFeaturesSnapshot } from '../../../../../cli/src/features/serverFeaturesClient';
import { pluginReloadController } from '../../../../../cli/src/plugins/runtime/reload/singleton';
import { resolveExecutablePluginRuntimeRegistry } from '../../../../../cli/src/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { SPAWN_SESSION_ERROR_CODES, type SpawnSessionOptions, type SpawnSessionResult } from '../../../../../cli/src/session/shared/spawnSessionContract';
import { applyLocalManagedCreationSetup, finishOwnCreationSetup } from '../../../../../cli/src/machines/setup/managedCreationSetup';
import { openManagedMachineRead, readManagedMachineReads } from '../../../../../cli/src/machines/managed/readManagedMachine';
import { writeStoredCredentialsForServerId } from '../../../../../cli/src/persistence';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createCliActionExecutorHarness } from '../../../../../cli/src/session/actions/createCliActionExecutorHarness';
import { postSessionCreationRequest } from '../../../../../cli/src/session/transport/http/sessionCreation';
import { ensureSessionMachineAccessKeyBinding } from '../../../../../cli/src/api/session/ensureSessionMachineAccessKeyBinding';
import { buildSessionMetadataEnvelopeFields } from '../../../../../cli/src/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createApiSessionSocketStub, resolveApiSessionSocketDefaultAck } from '../../../../../cli/src/testkit/backends/apiSessionSocketHarness';
import { admitHostedPresetSandbox, bindHostedPresetSandboxToAutomationRunInTx, enrollHostedPresetSandboxInTx, issueHostedPresetControllerJobCapabilityInTx } from './hostedPresetController';
import { projectManagedMachine } from './managedMachineProjection';
import { readManagedAdmissionState } from './managedRows';
import { connectJourneyApp } from '@/app/sandboxes/homeComputeJourney.composed.testkit';

import { reportManagedAcquire, submitManagedAcquire } from './managedMutations';
import { createCloudRunPreset } from '@/app/workers/hostedServerProviders.testkit';
import { installationRecipientFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { readMachineSecretGrantTestSeedForIdentity } from '../../../../../cli/src/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '../../../../../cli/src/rpc/handlers/externalAction.testkit';

vi.mock('expo-updates', async () => (await import('../../../../../ui/sources/dev/testkit/mocks/expoUpdates')).createExpoUpdatesMock());
vi.mock('react-native-unistyles', async () => (await import('../../../../../ui/sources/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@shopify/react-native-skia', async () => (await import('../../../../../ui/sources/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaMock());
// The server runner has no native App storage. Keep TokenStorage real over these platform boundaries.
vi.mock('expo-secure-store', () => {
    const stored = new Map<string, string>();
    return {
        getItemAsync: async (key: string) => stored.get(key) ?? null,
        setItemAsync: async (key: string, value: string) => { stored.set(key, value); },
        deleteItemAsync: async (key: string) => { stored.delete(key); },
    };
});
vi.mock('@react-native-async-storage/async-storage', () => {
    const stored = new Map<string, string>();
    return { default: {
        getItem: async (key: string) => stored.get(key) ?? null,
        setItem: async (key: string, value: string) => { stored.set(key, value); },
        removeItem: async (key: string) => { stored.delete(key); },
        clear: async () => { stored.clear(); },
        getAllKeys: async () => Array.from(stored.keys()),
    } };
});

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

/** What this computer answers when its own daemon asks it over the Home's live connection. */
const overHome = vi.hoisted(() => ({ answers: {} as Partial<Record<string, unknown>> }));
vi.mock('@happier-dev/sync-client/rpc/callSocketRpc', async original => {
    const real = await original<typeof import('@happier-dev/sync-client/rpc/callSocketRpc')>();
    return { ...real, callSocketRpc: async (call: Parameters<typeof real.callSocketRpc>[0]) => overHome.answers[call.method] ?? await real.callSocketRpc(call) };
});

/**
 * A computer its Home created sets itself up against its real Home record: admission, enrollment, sign-in, signed Actions,
 * the setup record and the approval request are real, and so is the guest's setup owner. Only the cloud provider's creation
 * of the sandbox, Socket.IO delivery to it and a server's root commands are substituted.
 */
describe.skipIf(process.platform === 'win32')('a Home-created computer\'s own setup against its Home record', () => {
    const homeId = `srv_${'c'.repeat(32)}`;
    const witness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
    const initialEnv = snapshotEnv();
    let harness: LightSqliteHarness | undefined;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-own-creation-setup-', initAuth: true, initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId, AUTH_REQUIRED_LOGIN_PROVIDERS: '',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true' } });
    }, 120_000);
    afterAll(async () => {
        await pluginReloadController.shutdown();
        try { await harness?.close(); } finally { restoreEnv(initialEnv); }
    });

    async function onEnrolledGuest(script: (marker: string) => string, exercise: (guest: Readonly<{
        /** The daemon's claimed Run: what its Agent found, or how the Run failed. Aborting the signal is the daemon stopping. */
        run(signal?: AbortSignal): Promise<Readonly<{ worked?: string; failed?: string }>>;
        runNextScheduled(): Promise<string>;
        restart(): Promise<void>;
        /** The ordinary setup Action from the same sign-in, without naming its creation. */
        applyWithoutCreation(): ReturnType<typeof applyLocalManagedCreationSetup>;
        /** What Home answers this creation's setup from another caller, computer or content. */
        authorize(actionId: 'machines.setup.plan' | 'machines.setup.apply' | 'machines.agentIsolation.preview', changes?: Readonly<{
            token?: string; machineId?: string; presetId?: string; managedContinuation?: undefined }>): Promise<number>;
        accountId: string; managedId: string; machineId: string;
        setupRecord(): Promise<unknown>;
        readMarker(): Promise<string>;
        dispatched: string[];
        asked: string[];
        requestStatus(artifactId: string): Promise<unknown>;
        requests(): Promise<Array<{ id: string }>>;
        /** Whether this computer kept its credentials from the Agent when the Run started it. */
        isolationAtWork(): unknown;
        rootEffects: readonly string[];
        /** What a daemon does with a computer a person pressed for, each time it connects. */
        finishPress(signal?: AbortSignal): Promise<void>;
        /** The Start as the Home shows it to nobody but this computer. */
        homeCreation(): Promise<unknown>;
        /** Another Session on this computer, that names no creation. */
        startAnother(): Promise<string>;
        /** The same press from a device that makes the computer itself, as it sends its own policy along. */
        pressFromDevice(): Promise<unknown>;
        started: readonly SpawnSessionOptions[];
        requestId: string;
        /** The App that pressed is still open and sends the Run's start itself, as soon as the computer is there. */
        startRunFromApp(): ReturnType<typeof dispatchOriginalAccountAction>;
        startControllerRunFromApp(run: ReturnType<typeof pressedRun>): Promise<unknown>;
        stopWaitingRun(runId: string): Promise<number>;
        beforeRunAdmission(stop: () => Promise<void>): void;
        /** It reported while it ran; then nothing ran on it for a while, so the Home turned it off. */
        sleep(): Promise<void>;
        /** What the Home wants of it. */
        desired(): Promise<unknown>;
        /** It was deleted. */
        remove(): Promise<void>;
        /** The person answers what is in their Inbox, in the App. */
        answer(artifactId: string, decision: 'approve' | 'reject'): ReturnType<typeof dispatchOriginalAccountAction>;
        /** The same press with another sign-in than the person's App. */
        pressWith(token: string): Promise<number>;
        /** The computer names its creation for this start. */
        authorizeRun(start: unknown, changes?: Readonly<{ token?: string }>): Promise<number>;
        /** The computer as its creator's list shows it. */
        listed(): Promise<unknown>;
        /** Saves a Workflow for this person, or a newer version of it. */
        saveWorkflow(definitionId: string, definition: object, edited?: true): Promise<void>;
        /** The Agent of this Run asks for an Action of its own. */
        askAsAgentOf(runId: string, actionId: ActionId, input: unknown): Promise<unknown>;
    }>) => Promise<void>, options: Readonly<{ server?: true; scheduledPool?: true;
        /** The person pressed in their App, with this Start; without, a Run needs the computer. */
        press?: object;
        /** The person signed in on the computer again, with their password or recovery key. */
        accountSignIn?: true;
        /** The computer has no Claude yet: called when its installer runs. */
        install?: () => void;
        /** Stands in for the Agent process, with what setup left behind. */
        spawn?: (birth: () => Promise<string>, setUp: string) => Promise<SpawnSessionResult>;
    }> = {}) {
        await withConfiguredDaemonTestHome({ prefix: 'happier-own-creation-setup-guest-' }, async ({ homeDir }) => {
            const marker = join(homeDir, 'setup-marker');
            const pressed = options.press && await createCloudRunPreset(homeId, 'hetzner', { token: 'provider-key', retention: { kind: 'until-delete' },
                // Somebody who signs in again does it on a computer that is long set up.
                ...(options.accountSignIn ? {} : { setup: { scripts: [{ body: script(marker), affects: 'none' }] } }) });
            const cloud = options.scheduledPool && await createCloudRunPreset(homeId, 'hetzner', { token: 'provider-key',
                retention: { kind: 'unused', afterMs: 60_000, effect: 'stop' },
                setup: { scripts: [{ body: script(marker), affects: 'none' }] } });
            const account = pressed?.account ?? (cloud ? cloud.account : await db.account.create({ data: { encryptionMode: 'plain' } }));
            const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
            enableSchemaValidation(app);
            enableErrorHandlers(app);
            enableAuthentication(app);
            let beforeRunAdmission: (() => Promise<void>) | undefined;
            app.addHook('preHandler', async request => {
                if (beforeRunAdmission && request.url === WORKFLOW_RUN_STORAGE_HTTP_PATH
                    && (request.body as { operation?: string } | null)?.operation === 'admit') {
                    const stop = beforeRunAdmission;
                    beforeRunAdmission = undefined;
                    await stop();
                }
            });
            const dispatched: string[] = [];
            const started: SpawnSessionOptions[] = [];
            const asked: string[] = [];
            let receive: (request: ReturnType<typeof ExternalActionDaemonDispatchRequestSchema.parse>) => ReturnType<typeof executeExternalAction>
                = async () => { throw new Error('The guest is not enrolled yet'); };
            /** The managed computer that is off. */
            let asleep: string | undefined;
            registerExternalActionRoutes(app, { dispatch: createExternalActionDaemonDispatcher({ io: {} as Server, forwardRpc: async ({ callParams }) => {
                const request = ExternalActionDaemonDispatchRequestSchema.parse(callParams);
                if (asleep) {
                    // The provider turns it on only for a Start that the Home wants.
                    const guest = await db.managedMachine.findUniqueOrThrow({ where: { id: asleep } });
                    if (guest.desired !== 'start') return { ok: false, error: 'The computer is off', errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE };
                    asleep = undefined;
                }
                dispatched.push(request.actionId);
                const result = await receive(request);
                if (result.kind !== 'response') throw new Error(`The guest refused its own setup: ${JSON.stringify(result)}`);
                return { ok: true, result: createExternalActionDaemonDispatchResponse(result.prepared) };
            } }) });
            machinesRoutes(app);
            sessionRoutes(app);
            accessKeysRoutes(app);
            sessionPendingRoutes(app);
            accountRoutes(app);
            registerAuthPingRoute(app);
            changesRoutes(app);
            automationRoutes(app);
            artifactsRoutes(app);
            featuresRoutes(app);
            // The computer watches its Account's encryption over its Home's live connection.
            startSocket(app);
            const serverHttpBaseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
            try {
                const presetId = pressed?.presetId ?? (cloud ? cloud.presetId : randomUUID());
                const saved = pressed || cloud ? undefined : await app.inject({ method: 'POST', url: '/v1/machines/presets/create',
                    headers: { authorization: `Bearer ${await auth.createToken(account.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' })}` },
                    payload: { homeId, id: presetId, owner: { kind: 'account', accountId: account.id }, contentEncryptionMode: 'plain',
                        retention: { kind: 'unused', afterMs: 60_000, effect: 'delete' }, wakeOnAcceptedMessage: true, recipients: [],
                        content: { t: 'plain', v: { v: 1, name: 'Cloud', setup: { scripts: [{ body: script(marker), affects: 'none' }] },
                            hostedProviderSecretRef: { resourceId: randomUUID(), resourceRevision: 1 },
                            launch: { provider: { pluginId: 'happier.machine.hosted', localId: 'sandbox' }, schemaVersion: 1, name: 'Cloud', choices: {} } } } } });
                if (saved) expect(saved.statusCode, saved.body).toBe(200);
                const schedule = async () => {
                    const poolId = randomUUID();
                    const ownerToken = await auth.createToken(account.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
                    const response = await app.inject({ method: 'POST', url: '/v1/machines/pools/create',
                        headers: { authorization: 'Bearer ' + ownerToken },
                        payload: { poolId, name: plainPrivateLabel('Builders'),
                            members: [{ presetId, priorityTier: 0, enabled: true, sessionsPerMachine: 2, maximumMachines: 1 }] } });
                    expect(response.statusCode, response.body).toBe(200);
                    const automation = await createAutomation({ accountId: account.id, input: {
                        automationId: randomUUID(), name: 'Nightly', enabled: true, assignments: [],
                        executionRecipe: { ...createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: homeDir, prompt: 'Check the build' }),
                            poolTarget: { homeId, poolId } },
                        triggers: [{ triggerId: AutomationTriggerIdSchema.parse(randomUUID()), trigger: { kind: 'schedule', enabled: true,
                            schedule: { kind: 'interval', scheduleExpr: null, everyMs: 60_000, timezone: null } } }],
                    } });
                    const fire = async (onlineMachineId?: string) => {
                        const { nextRunAt } = await db.automationTrigger.findFirstOrThrow({ where: { automationId: automation.id } });
                        if (!nextRunAt) throw new Error('Expected the next occurrence');
                        vi.setSystemTime(nextRunAt);
                        await runAutomationScheduleWorkerPass({ now: nextRunAt,
                            readMachinePresence: async () => ({ state: 'known', machineIds: new Set(onlineMachineId ? [onlineMachineId] : []) }) });
                        return await db.automationRun.findFirstOrThrow({ where: { automationId: automation.id, causeScheduledFor: nextRunAt },
                            include: { assignments: true } });
                    };
                    const first = await fire();
                    expect(first).toMatchObject({ state: 'queued', assignments: [], admittedPresetPlacement: { kind: 'hosted', poolId, presetId } });
                    return { poolId, first, fire };
                };
                const scheduled = options.scheduledPool ? await schedule() : undefined;
                const requestId = scheduled?.first.id ?? randomUUID();
                const requestPress = async (requestId: string, token: string, presetPolicy?: object) => {
                    const { revision } = await db.managedMachinePreset.findUniqueOrThrow({ where: { id: presetId }, select: { revision: true } });
                    const input = { selection: { kind: 'preset', homeId, id: presetId, revision } };
                    const originalActionEnvelope = { v: 1 as const, requestId, input: { ...input, agentStart: options.press } };
                    return await app.inject({ method: 'POST', url: '/v1/machines/managed/controller/admit',
                        headers: { authorization: `Bearer ${token}` },
                        payload: { input, requestId, continuationPresent: true, originalActionEnvelope, ...(presetPolicy ? { presetPolicy } : {}),
                            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(originalActionEnvelope) } });
                };
                const press = async (requestId: string, presetPolicy?: object) => {
                    const response = await requestPress(requestId, await auth.createToken(account.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' }), presetPolicy);
                    expect(response.statusCode, response.body).toBe(200);
                    return ManagedAdmissionOutputV1Schema.parse(response.json());
                };
                const pressedAdmission = pressed && await press(requestId);
                const job = await inTx(tx => issueHostedPresetControllerJobCapabilityInTx(tx, { homeId, presetId,
                    requesterAccountId: account.id, requestId, ...(scheduled ? { poolId: scheduled.poolId, workflowRun: true } : {}) }));
                const admitted = pressedAdmission ?? await admitHostedPresetSandbox({ job });
                if (!('presetContent' in admitted) || 'launch' in admitted.machine || admitted.presetContent.content.t !== 'plain')
                    throw new Error('Expected the plain hosted admission');
                // The hosted worker's own report of what the provider created, sealed beside the Preset.
                const nativeResource = { vmId: 'vm-1' };
                const correlation = { homeId, requestId: job.requestId, managedId: admitted.machine.id,
                    expectedIntentRevision: admitted.machine.intentRevision };
                await submitManagedAcquire(correlation);
                const created = { ...admitted.presetContent.content.v, ...(options.server ? { enrollmentIdentity: MANAGED_SERVER_ENROLLMENT_IDENTITY_V1 } : {}) };
                const report = prepareManagedOpaquePresetReportV1({ machine: admitted.machine, content: { t: 'plain', v: created },
                    recipients: admitted.presetContent.recipients, opened: created, accountId: account.id,
                    randomBytes: tweetnacl.randomBytes, nativeResult: { kind: 'bound', resource: {
                        contributionRef: admitted.presetContent.content.v.launch!.provider, schemaVersion: 1, value: nativeResource } } });
                if (!report) throw new Error('Expected the hosted acquisition report');
                await reportManagedAcquire({ ...correlation, result: { kind: 'bound' }, presetContent: report.content });
                const keys = tweetnacl.sign.keyPair();
                const enrolled = await inTx(tx => enrollHostedPresetSandboxInTx(tx, { job, managedId: admitted.machine.id, nativeResource,
                    installationPublicKey: keys.publicKey, hostedInstallation: { installationId: randomUUID(),
                        installationEd25519Pk: Buffer.from(keys.publicKey).toString('base64url'),
                        installationXWingPk: Buffer.alloc(1216, 7).toString('base64url') } }));
                if (enrolled.nativeRegistration?.kind !== 'hosted-plain') throw new Error('Expected the plain guest sign-in');
                // The sign-in its Home gave this computer, as the daemon reads it back from its store.
                const token = options.accountSignIn ? await signInAgain(account.id, enrolled.enrolledMachineId) : enrolled.nativeRegistration.token;
                const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
                const metadata = { host: 'guest', platform: 'linux' as const, happyCliVersion: 'test', homeDir, happyHomeDir: homeDir };
                // The guest daemon's first connection publishes these.
                const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: enrolled.enrolledMachineId }, select: { installationId: true } });
                const recipient = installationRecipientFixture(keys, installationId!);
                const stored = await db.machine.update({ where: { id: enrolled.enrolledMachineId }, data: { active: true, lastActiveAt: new Date(),
                    installationXWingPublicKey: Uint8Array.from(recipient.installationXWing.publicKey),
                    installationXWingKeySignature: Uint8Array.from(Buffer.from(recipient.installationXWingKeySignature!, 'base64url')),
                    metadata: encodePlainMachineStoredContent(metadata), operationProtocolCapabilitiesRevision: 1,
                    operationProtocolCapabilities: CURRENT_MACHINE_OPERATION_PROTOCOL_CAPABILITIES_V1 } });
                const machineId = stored.id;
                const installation = { installationId: stored.installationId!, privateKey: keys.secretKey };
                if (scheduled) {
                    expect(await inTx(tx => bindHostedPresetSandboxToAutomationRunInTx(tx, { job, managedId: admitted.machine.id,
                        enrolledMachineId: machineId, expectedInstallationId: installation.installationId }))).toMatchObject({ bound: true });
                }
                const identity = { version: 1 as const, createdAt: 1,
                    installationId: installation.installationId, publicKey: Buffer.from(keys.publicKey).toString('base64url'),
                    privateKey: Buffer.from(keys.secretKey).toString('base64url') };
                vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue(identity);
                vi.spyOn(installationStore, 'readOrCreateInstallationIdentity').mockResolvedValue(identity);
                await ensureLocalMachineId({ accountId: account.id, initialMachineId: machineId });
                await writeStoredCredentialsForServerId(configuration.activeServerId, credentials);
                await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
                    // The Home's own end of this computer's connection, for the prompt it hands to its Session.
                    const homeSocket = createFakeSocket({ connected: true, nsp: { server: createSocketRoomDiscoveryHarness(async () => []) }, data: {
                        clientType: 'machine-scoped', machineId, authAuthority: 'account_automation',
                        [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: installation.installationId } });
                    machineUpdateHandler(account.id, homeSocket as unknown as Socket, { operationSocketBatchLimits: { ok: true,
                        limits: { maxItems: 200, maxSerializedBytes: 524_288 } } });
                    // Which Agent programs are installed is the computer's own fact; this one has Claude, ready to run,
                    // unless the test brings an installer.
                    let installed = !options.install;
                    const installedAgent: Partial<Record<string, unknown>> = {
                        [RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE]: { protocolVersion: 1, projection: { v: 2, generation: 1,
                            familiesById: {}, agentsById: { claude: { id: 'claude', identity: { pluginId: 'happier.agent.claude', localId: 'claude' }, title: 'Claude', capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } } } } },
                        get [RPC_METHODS.CAPABILITIES_DETECT]() { return { protocolVersion: 1, results: { 'cli.claude': { ok: true, checkedAt: 1, data: { installed, version: installed ? '9.9.9' : null,
                            latestVersion: '9.9.9', update: { supported: false, command: null }, signIn: { status: 'signedIn', loginSupport: 'unsupported' }, platform: { supported: true },
                            install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [] } } } }; },
                        get [RPC_METHODS.DAEMON_AGENTS_INSTALL_START]() { if (!options.install) return undefined; options.install(); return { ok: true, jobId: 'install-claude' }; },
                        get [RPC_METHODS.DAEMON_AGENTS_INSTALL_READ]() { if (!options.install) return undefined; installed = true; return { ok: true, steps: [], progress: [], events: [],
                            nextCursor: 0, done: true, outcome: { kind: 'succeeded', version: '9.9.9' } }; } };
                    overHome.answers = installedAgent;
                    /** The Session's row as this computer's daemon gives birth to it; one that names no creation is any other Session there. */
                    const bear = async (spawn: Pick<SpawnSessionOptions, 'sessionCreationTag' | 'sessionCreationCorrespondence'>) => {
                        const { ownerMetadataValue: _value, ...metadataFields } = buildSessionMetadataEnvelopeFields({ credentials, accountEncryptionMode: 'plain',
                            writePolicy: admitAccountWritePolicy({ mode: 'plain' }), storedContentMode: 'plain', agentState: null, metadata: { path: tmpdir(), host: 'guest', machineId,
                                homeDir, happyHomeDir: homeDir, happyLibDir: homeDir, happyToolsDir: homeDir, sessionCreationCorrespondenceV1: spawn.sessionCreationCorrespondence } });
                        const born = await postSessionCreationRequest<{ session: { id: string } }>({ serverUrl: serverHttpBaseUrl, token,
                            localBirthMachineId: machineId, launchMachineId: machineId, launchInstallationId: installation.installationId,
                            body: { tag: spawn.sessionCreationTag, ...metadataFields, encryptionMode: 'plain', dataEncryptionKey: null,
                                managedCreation: spawn.sessionCreationCorrespondence?.recipe.managedCreation } });
                        await ensureSessionMachineAccessKeyBinding({ serverUrl: serverHttpBaseUrl, token, machineId, sessionId: born.data.session.id, sessionCreatedByCaller: true });
                        return born.data.session.id;
                    };
                    let ownExecutor: ReturnType<typeof createCliActionExecutorHarness>['executor'];
                    const startDaemon = () => {
                        const client = new ApiMachineClient(token, { id: machineId, encryptionMode: 'plain', metadata, metadataVersion: 0,
                            daemonState: { status: 'running' }, daemonStateVersion: 0 }, undefined, { resolveCurrentServerIdentityId: () => homeId });
                        Reflect.set(client, 'socket', createApiSessionSocketStub({ connected: true, emitWithAck: (event, payload) => {
                            if (event === SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1)
                                return new Promise(resolve => { void getSocketHandler(homeSocket, event)(payload, resolve); });
                            if (event === MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1)
                                return { v: 1, result: 'success', revision: stored.operationProtocolCapabilitiesRevision ?? 0 };
                            const field = event === 'machine-update-metadata' ? 'metadata' : event === 'machine-update-state' ? 'daemonState' : null;
                            if (!field) return resolveApiSessionSocketDefaultAck(event, payload);
                            if (!payload || typeof payload !== 'object') throw new Error('Invalid Machine write');
                            return { result: 'success', version: Number(Reflect.get(payload, 'expectedVersion')) + 1, [field]: Reflect.get(payload, field) };
                        } }));
                        const { sessionsRoleFamily } = client.setRPCHandlers({ spawnSession: async spawn => {
                            started.push(spawn);
                            if (!options.spawn) throw new Error('Setup starts no Session');
                            // The Agent process is the boundary; the Session it runs in is a real row at the Home.
                            const setUp = await readFile(marker, 'utf8').catch(() => 'nothing set up');
                            return await options.spawn(() => bear(spawn), setUp);
                        },
                            stopSession: async () => true, requestShutdown() {} });
                        // The installed daemon provides its Sessions role family (spawn and resume) the same way.
                        const rpcHandlerManager: unknown = Reflect.get(client, 'rpcHandlerManager');
                        if (!(rpcHandlerManager instanceof RpcHandlerManager)) throw new Error('Missing Machine RPC manager');
                        const { sessionSpawnDirectTargetTransport } = registerMachineSessionRpcHandlers({ rpcHandlerManager, ...sessionsRoleFamily,
                            deps: { ...sessionsRoleFamily.deps, awaitAgentSessionOpen: async ({ sessionId }) => ({ status: 'opened', request: { kind: 'create', sessionId, cwd: tmpdir() } }), sessionServerStart: { machineId, token, readCredentials: async () => credentials,
                                resolveAccountId: async () => account.id, resolveInstallationId: async () => installation.installationId,
                                resolveAccountEncryptionCurrentness: async () => witness } } });
                        const setup = { apiMachine: client, machineId, homeId, installation };
                        const executor = createCliActionExecutorHarness({ token, credentials, sessionId: '', mode: 'plain', ctx: null,
                            serverId: configuration.activeServerId, serverIdentityId: homeId, serverHttpBaseUrl,
                            resolveServerFeaturesSnapshot: () => fetchServerFeaturesSnapshot({ serverUrl: serverHttpBaseUrl, token, projection: 'authenticated' }),
                            externalActionMachineRequestPrivateKey: keys.secretKey, externalActionMachineInstallationId: installation.installationId,
                            ...(sessionSpawnDirectTargetTransport ? { sessionSpawnDirectTargetTransport } : {}),
                            machineAdmissionTransport: (request, options) => client.enqueueSessionPendingByMachine(request, options),
                            machineActionDirectTargetTransport: { machineId,
                                invoke: async (method, request, options) => installedAgent[method] ?? await client.invokeLocalMachineAction(method, request, options),
                                machineSetupApply: request => createMachineSetupAction(setup)({ ...request, input: request.input.targets[0]! }) },
                            receivingMachineSetupPlan: { machineId, plan: createMachineSetupPlanAction(setup) },
                        }, { runActionOperation: request => client.runActionOperation(request),
                            // As the installed daemon does before it carries out an answered request.
                            isApprovalExecutionOriginCurrent: createDaemonApprovalExecutionOriginCurrentnessFromCredentials({ credentials, machineId,
                                serverId: configuration.activeServerId, serverApiUrl: serverHttpBaseUrl,
                                resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId: homeId }),
                                resolveServerFeaturesSnapshot: () => fetchServerFeaturesSnapshot({ serverUrl: serverHttpBaseUrl, token, projection: 'authenticated' }) }) }).executor;
                        ownExecutor = executor;
                        receive = request => executeExternalAction({ ...request, currentMachineId: machineId, currentAccountId: account.id,
                            currentServerId: configuration.activeServerId, currentServerHttpBaseUrl: serverHttpBaseUrl,
                            currentInstallationId: installation.installationId, externalActionMachineRequestPrivateKey: keys.secretKey,
                            verifyExecutionAuthorization: verification => verifyExternalActionExecutionAuthorizationCurrent({ ...verification,
                                privateKey: keys.secretKey, installationId: installation.installationId, serverHttpBaseUrl }),
                            resolveTarget: createDaemonExternalActionTargetResolver({ credentials }), executor,
                            prepareRequesterAccountContext: ({ authorization, signal }) => prepareInstalledRequesterAccountActionContext({
                                authorization, purpose: { kind: 'external_action' }, machineId, serverId: configuration.activeServerId, serverHttpBaseUrl,
                                ownCredentials: credentials, resolveAuthenticatedOwnAccountId: async () => account.id,
                                resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId: homeId }),
                                createExecutor: () => executor, ...(signal ? { signal } : {}) }),
                            receivingCustody: { ...testAccountActionCustody, admitPlainOwnAccount: async () => { await admitCliReportedAccountMode('plain', credentials); } },
                            signal: new AbortController().signal,
                            machineAdmission: { actorAccountId: account.id, custodianAccountId: account.id, machineId,
                                installationId: installation.installationId, role: 'manage', encryptionMode: 'plain' } });
                        return client;
                    };
                    let client = startDaemon();
                    let isolationAtWork: unknown;
                    // Root commands are the system boundary; a sandbox's daemon has none to offer.
                    const native = createAgentIsolationEffectsBoundary({ installationId: installation.installationId,
                        installedCli: '/opt/happier/cli/current/happier', readRoots: () => [], readSessionsToReplace: () => 0,
                        publishStatus: status => client.publishAgentIsolationStatus(status) });
                    if (options.server) client.registerMachineAgentIsolationRoutes(native.effects);
                    const host = { credentials, serverHttpBaseUrl, isCurrent: async () => true };
                    const finishSetup = (creationRequestId: string, signal: AbortSignal) => finishOwnCreationSetup({ ...host, homeId, machineId, requestId: creationRequestId, signal,
                        observeOperation: request => client.invokeLocalMachineAction(ACTION_OPERATION_RPC_METHODS_V2.get, request, { signal }) });
                    // What Home hands the computer for a Run on this Preset.
                    const input = freezeAutomationRunInput({ cause: { kind: 'manual', invokedAt: 100 }, assignmentMachineIds: [machineId],
                        triggerEvidenceEnvelope: null,
                        definition: { targetType: null, templateVersion: 1, templateCiphertext: JSON.stringify({ v: 2, templateVersion: 1,
                            workflow: { t: 'plain', v: { workspace: { directory: homeDir }, executionTarget: { kind: 'session' },
                                inlineDefinition: { version: 1, inputs: [], defaults: { agentTarget: { kind: 'agent',
                                    identity: { pluginId: 'happier.agent.test', localId: 'test' } } }, blocks: [{ kind: 'step', id: 'work',
                                    document: { text: 'Do the work', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] } } },
                            presetTarget: { homeId, presetId }, triggerEvidence: null }) } });
                    if (input.kind !== 'available') throw new Error(input.reason);
                    const run = async (stop = new AbortController().signal) => {
                        const ended: { worked?: string; failed?: string } = {};
                        await executeClaimedRun({ machineId, heartbeatMs: 60_000, leaseDurationMs: 120_000, signal: stop,
                            claimed: { protocol: 'v3', accountCurrentness: witness, automation: { id: 'automation-1', name: 'Nightly', enabled: true },
                                run: { id: job.requestId, automationId: 'automation-1', attempt: 1, revision: 1, recipeKind: 'workflow-v2',
                                    leaseExpiresAt: Date.now() + 120_000, triggerId: null, cause: { kind: 'manual', invokedAt: 100 },
                                    resultDelivery: { kind: 'none' }, executionInputEnvelope: input.executionInputEnvelope } },
                            claimClient: { heartbeatRun: async () => { throw new Error('The lease outlives this Run'); },
                                failRun: async failure => { ended.failed = failure.errorCode; } },
                            resolveAutomationAccountEncryption: async () => ({ kind: 'available', witness }),
                            // Reaching the coordinator is the Run starting its Agent; it sees what setup left behind.
                            coordinateWorkflowRun: async () => {
                                isolationAtWork = client.getAgentIsolationSnapshot();
                                ended.worked = await readFile(marker, 'utf8').catch(() => 'nothing set up');
                                return { state: 'succeeded' };
                            },
                            finishOwnCreationSetup: (requestId, signal) => finishSetup(requestId, signal).then(({ failure }) => failure) });
                        return ended;
                    };
                    const runNextScheduled = async () => {
                        if (!scheduled) throw new Error('Expected a Pool schedule');
                        const firstPending = (await db.automationRun.findUniqueOrThrow({ where: { id: scheduled.first.id } })).state === 'queued';
                        const due = firstPending ? scheduled.first : await scheduled.fire(machineId);
                        const claimClient = createAutomationClaimClient({ token,
                            createPublisherHeader: request => signPluginInstallationPublisherHeader({ ...request, identity: installation, machineId }) });
                        const claimed = await claimClient.claimRun({ machineId, leaseDurationMs: 120_000, scope: 'execution' });
                        expect(claimed.run?.id).toBe(due.id);
                        if (!claimed.run) throw new Error('Expected a claimed Run');
                        let sessionId: string | undefined;
                        await executeClaimedRun({ machineId, heartbeatMs: 60_000, leaseDurationMs: 120_000, signal: new AbortController().signal,
                            claimed, claimClient, resolveAutomationAccountEncryption: async () => ({ kind: 'available', witness }),
                            finishOwnCreationSetup: (requestId, signal) => finishSetup(requestId, signal).then(({ failure }) => failure),
                            // The Agent process is the boundary. Its Session is created through the real Home route.
                            coordinateWorkflowRun: async () => {
                                expect(await readFile(marker, 'utf8')).toBe('setup\n');
                                sessionId = await bear({ sessionCreationTag: due.id });
                                return { state: 'succeeded' };
                            } });
                        expect(await db.automationRun.findUniqueOrThrow({ where: { id: due.id }, select: { errorCode: true } })).toEqual({ errorCode: null });
                        expect(sessionId).toBeDefined();
                        if (!sessionId) throw new Error('Expected the Run to reach its Session');
                        // Stop the test's Agent stand-in so the next occurrence can be admitted.
                        await cancelAutomationRun({ accountId: account.id, runId: due.id });
                        return sessionId;
                    };
                    const continuation = { managedId: admitted.machine.id, creationRequestId: job.requestId,
                        expectedIntentRevision: (await db.managedMachine.findUniqueOrThrow({ where: { id: admitted.machine.id } })).intentRevision };
                    try {
                        await exercise({ dispatched, asked, run, runNextScheduled, started, requestId,
                            finishPress: async (signal = new AbortController().signal) => {
                                await finishHomeCreation({ ...host, homeId, machineId, signal, finishSetup: id => finishSetup(id, signal) });
                            },
                            pressFromDevice: async () => {
                                const { machine } = await press(randomUUID(), { retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true });
                                return projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: machine.id } })).homeCreation;
                            },
                            startRunFromApp: async () => {
                                const { input, project } = bindManagedRunStartV1(ManagedAcquireRunStartV1Schema.parse(options.press),
                                    { homeId, managedId: admitted.machine.id, machineId });
                                const appToken = await auth.createToken(account.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
                                return await dispatchOriginalAccountAction({ actionId: 'workflow.run.start', requestId: randomUUID(), input,
                                    target: { kind: 'machine', machineId, project }, serverHttpBaseUrl, serverIdentityId: homeId, authority: 'present_user',
                                    ...(options.press && 'originSessionId' in options.press ? { invocation: { caller: { kind: 'host' }, surface: 'ui',
                                        authority: 'present_user', defaultSessionId: String(options.press.originSessionId) } } : {}),
                                    credentials: { token: appToken, encryption: null, credentialProvenance: 'stored_session' } });
                            },
                            startControllerRunFromApp: async run => {
                                // The hosted fixture provisions the guest. Record the separate controller's completed allocation.
                                const controllerAccount = await db.account.create({ data: { encryptionMode: 'plain' } });
                                const installedController = await db.machine.create({ data: {
                                    id: randomUUID(), accountId: controllerAccount.id, installationId: randomUUID(), metadata: '{}',
                                } });
                                const row = await db.managedMachine.findUniqueOrThrow({ where: { id: admitted.machine.id } });
                                const { homeCreation: _held, ...admission } = readManagedAdmissionState(row.admittedInput);
                                await db.managedMachine.update({ where: { id: row.id }, data: {
                                    controllerMachineId: installedController.id, controllerInstallationId: installedController.installationId,
                                    admittedInput: { ...admission, workflowRunId: run.workflowRun.runId },
                                } });
                                const token = await auth.createToken(account.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
                                const device = await connectJourneyApp({ url: serverHttpBaseUrl, homeId, token });
                                try {
                                    const [{ resolveWorkflowRunPresetMachine }, { captureActiveServerAccountScopeLifetime }, { callWorkflowAction }] = await Promise.all([
                                        import('../../../../../ui/sources/components/workflows/run/resolveWorkflowRunPresetMachine'),
                                        import('../../../../../ui/sources/sync/domains/scope/activeServerAccountScope'),
                                        import('../../../../../ui/sources/sync/domains/workflows/callWorkflowAction'),
                                    ]);
                                    const lifetime = captureActiveServerAccountScopeLifetime();
                                    if (!lifetime) throw new Error('The App did not connect to its Account');
                                    const place = { kind: 'preset' as const, homeId, presetId };
                                    const runId = run.workflowRun.runId;
                                    const start = ManagedAcquireRunStartV1Schema.parse(run);
                                    const placed = await resolveWorkflowRunPresetMachine({ directory: WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1, sessionPlacement: place }, {
                                        runId, start, onRequest: () => {},
                                        computers: new Map([[JSON.stringify(['preset', homeId, presetId]), { requestId, managedId: row.id }]]),
                                    }, lifetime);
                                    return await callWorkflowAction({
                                        actionId: 'workflow.run.start', input: placed.input, accountLifetime: lifetime,
                                        parseResult: value => WorkflowRunStartResultV1Schema.parse(value),
                                        context: { acquiredWorkflowComputer: placed.acquiredWorkflowComputer, externalActionTarget: {
                                            kind: 'machine', machineId: placed.project.machineId, project: placed.project,
                                        } },
                                    });
                                } finally { await device.close(); }
                            },
                            stopWaitingRun: async runId => {
                                const appToken = await auth.createToken(account.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
                                const response = await app.inject({ method: 'POST', url: managedMachineActionEndpointPathV1('machines.managed.cancel'),
                                    headers: { authorization: `Bearer ${appToken}` }, payload: { homeId, managedId: admitted.machine.id,
                                        expectedIntentRevision: continuation.expectedIntentRevision, runId } });
                                return response.statusCode;
                            },
                            beforeRunAdmission: stop => { beforeRunAdmission = stop; },
                            requestStatus: async artifactId => (await db.artifact.findUniqueOrThrow({ where: { id: artifactId }, select: { approvalState: true } })).approvalState,
                            sleep: async () => {
                                asleep = admitted.machine.id;
                                await db.machine.update({ where: { id: machineId }, data: { active: false, daemonStateVersion: 1, lastActiveAt: new Date(Date.now() - 3_600_000) } });
                                await db.managedMachine.update({ where: { id: admitted.machine.id }, data: { desired: 'stop', desiredWhen: 'now',
                                    observation: { observedAt: Date.now(), availability: 'present', power: 'stopped', storage: 'retained' } } });
                            },
                            desired: async () => (await db.managedMachine.findUniqueOrThrow({ where: { id: admitted.machine.id }, select: { desired: true } })).desired,
                            remove: async () => {
                                asleep = admitted.machine.id;
                                await db.managedMachine.update({ where: { id: admitted.machine.id }, data: { desired: 'delete', desiredWhen: 'now', allocation: 'confirmed-absent', archivedAt: new Date() } });
                                await db.machine.update({ where: { id: machineId }, data: { active: false, revokedAt: new Date() } });
                            },
                            answer: async (artifactId, decision) => await dispatchOriginalAccountAction({ actionId: 'approval.request.decide', requestId: randomUUID(),
                                input: { artifactId, decision, serverIdentityId: homeId, originServerId: configuration.activeServerId },
                                target: { kind: 'machine', machineId }, serverHttpBaseUrl, serverIdentityId: homeId, authority: 'present_user',
                                credentials: { token: await auth.createToken(account.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' }),
                                    encryption: null, credentialProvenance: 'stored_session' } }),
                            listed: async () => {
                                const read = await app.inject({ method: 'POST', url: managedMachineActionEndpointPathV1('machines.managed.list'), payload: { homeId },
                                    headers: { authorization: `Bearer ${token}` } });
                                return read.json().machines[0].machine;
                            },
                            saveWorkflow: async (definitionId, definition, edited) => {
                                expect(await ownExecutor.execute(edited ? 'workflow.definition.update' : 'workflow.definition.create', { definitionId, definition, metadata: { title: 'Nightly tidy' },
                                    ...(edited ? { expectedRevision: { headerVersion: 1, bodyVersion: 1 } } : {}) }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                                    serverId: configuration.activeServerId, serverIdentityId: homeId, runtimeAccountId: account.id })).toMatchObject({ ok: true });
                            },
                            askAsAgentOf: async (runId, actionId, input) => {
                                // What the Run saved about who pressed goes with its prompt into its Agent's Session.
                                const { workflowAcceptedSnapshotEnvelope } = await db.automationRun.findUniqueOrThrow({ where: { id: runId } });
                                const starter = JSON.parse(String(workflowAcceptedSnapshotEnvelope)).v.content.origin.authenticatedStarterV1;
                                const sessionId = await bear({ sessionCreationTag: randomUUID() });
                                return await ownExecutor.execute(actionId, input, { surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
                                    actionRequestAttributionV1: materializeActionRequestAttributionV1({ ...starter, persona: { serverId: homeId, sessionId }, origin: null }),
                                    defaultSessionId: sessionId, defaultSessionMachineId: machineId, serverId: configuration.activeServerId, serverIdentityId: homeId,
                                    runtimeAccountId: account.id, actionRequestId: randomUUID() });
                            },
                            startAnother: () => bear({ sessionCreationTag: randomUUID() }),
                            homeCreation: async () => projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: admitted.machine.id } })).homeCreation,
                             isolationAtWork: () => isolationAtWork, rootEffects: native.mutations, accountId: account.id, managedId: admitted.machine.id, machineId,
                            restart: async () => {
                                await client.shutdown();
                                // This process-wide state ends with the old process; the new daemon starts without it.
                                Object.assign(machineNativeEffectAdmission, createMachineNativeEffectAdmission());
                                client = startDaemon();
                            },
                            applyWithoutCreation: async () => {
                                const read = (await readManagedMachineReads({ ...host, homeId, enrolledMachineId: machineId }))[0]!;
                                return await applyLocalManagedCreationSetup({ ...host, machine: await openManagedMachineRead({ ...host, read }),
                                    context: { surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' },
                                        actionRequestId: randomUUID(), serverIdentityId: homeId, signal: new AbortController().signal },
                                    observeRecordedApprovalExecution: async ({ artifactId }) => {
                                        asked.push(artifactId);
                                        return { ok: false, errorCode: 'approval_rejected', error: 'approval_rejected' };
                                    } });
                            },
                            authorize: async (actionId, changes = {}) => {
                                const target = { homeId, machineId: changes.machineId ?? machineId };
                                const sources = [{ kind: 'accountPresetOpaque', presetId: changes.presetId ?? presetId, presetRevision: 0, setupRevision: 0,
                                    contentEncryptionMode: 'plain' }, { kind: 'direct', setup: {} }];
                                const response = await app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
                                    headers: { authorization: `Bearer ${changes.token ?? token}` },
                                    payload: { v: 1, machineId: target.machineId,
                                        ...('managedContinuation' in changes ? {} : { managedContinuation: continuation }),
                                        envelope: { v: 1, requestId: actionId === 'machines.agentIsolation.preview' ? job.requestId : randomUUID(), target: { kind: 'machine', machineId: target.machineId },
                                            input: actionId === 'machines.agentIsolation.preview'
                                                ? { serverId: homeId, machineId: target.machineId, enabled: true, memberProvisioning: 'linuxUsersV1' }
                                                : actionId === 'machines.setup.plan' ? { ...target, sources, mode: 'effects' }
                                                : { ...target, targets: [{ ...target, sources, desiredRevision: 0, recipePlans: [], exclusions: [] }] } } } });
                                return response.statusCode;
                            },
                            pressWith: async token => (await requestPress(randomUUID(), token)).statusCode,
                            authorizeRun: async (start, changes = {}) => {
                                const { input, project } = bindManagedRunStartV1(ManagedAcquireRunStartV1Schema.parse(start), { homeId, managedId: admitted.machine.id, machineId });
                                const response = await app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1('workflow.run.start'),
                                    headers: { authorization: `Bearer ${changes.token ?? token}` },
                                    payload: { v: 1, machineId, managedContinuation: continuation,
                                        envelope: { v: 1, requestId, target: { kind: 'machine', machineId, project }, input } } });
                                return response.statusCode;
                            },
                            readMarker: () => readFile(marker, 'utf8'),
                            // The person's Inbox also gets the ordinary notice of the computer's sign-in.
                            requests: () => db.artifact.findMany({ where: { accountId: account.id, kind: { not: { endsWith: ':account_notice.v1' } } }, select: { id: true } }),
                            setupRecord: async () => (await db.managedMachine.findUniqueOrThrow({ where: { id: admitted.machine.id } })).machineSetup });
                    } finally { await client.shutdown(); }
                });
            } finally {
                vi.restoreAllMocks();
                await app.close();
            }
        });
    }

    const signInAgain = async (accountId: string, machineId: string) => {
        const { id } = await db.accountSignIn.create({ data: { accountId, kind: 'account' } });
        await db.machine.update({ where: { id: machineId }, data: { signInId: id } });
        return await auth.createToken(accountId, { session: id }, { signIn: { existing: id }, kind: 'account', authority: 'present_user' });
    };
    /** Another computer of a person, with its own sign-in. */
    const signIn = async (accountId: string) => {
        const { session } = await db.accountSignIn.create({ data: { accountId, kind: 'terminal' } }).then(row => ({ session: row.id }));
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId, metadata: '{}', signInId: session } });
        return { machineId: machine.id, token: await auth.createToken(accountId, { session }, {
            signIn: { existing: session }, kind: 'terminal', authority: 'account_automation' }) };
    };

    it('runs setup once without asking, before the first Agent, and never again', async () => {
        await onEnrolledGuest(marker => `printf 'setup\\n' >> ${JSON.stringify(marker)}`, async guest => {
            expect(await guest.setupRecord()).toBeNull();
            expect(await guest.run()).toEqual({ worked: 'setup\n' });
            expect(await guest.setupRecord()).toMatchObject({ state: 'succeeded' });
            expect(await guest.run()).toEqual({ worked: 'setup\n' });
            expect(guest.dispatched.filter(action => action === 'machines.setup.apply')).toHaveLength(1);
            expect(await guest.requests()).toEqual([]);
        });
    }, 120_000);

    it('starts a Session on the same Pool computer at the next scheduled occurrence', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            await onEnrolledGuest(marker => `printf 'setup\\n' >> ${JSON.stringify(marker)}`, async guest => {
                const first = await guest.runNextScheduled();
                const repeat = await guest.runNextScheduled();
                expect(first).not.toBe(repeat);
                const runs = await db.automationRun.findMany({ where: { accountId: guest.accountId, causeScheduledFor: { not: null } },
                    orderBy: { causeScheduledFor: 'asc' }, select: { managedCreationId: true, assignments: { select: { machineId: true } } } });
                expect(runs).toEqual([
                    { managedCreationId: guest.managedId, assignments: [{ machineId: guest.machineId }] },
                    { managedCreationId: null, assignments: [{ machineId: guest.machineId }] },
                ]);
                expect(await guest.readMarker()).toBe('setup\n');
                expect(guest.dispatched.filter(action => action === 'machines.agentIsolation.preview')).toHaveLength(1);
            }, { server: true, scheduledPool: true });
        } finally {
            vi.useRealTimers();
        }
    }, 120_000);

    it('ends the Run with setup\'s own failure when the script fails, and starts no Agent', async () => {
        await onEnrolledGuest(marker => `printf 'setup\\n' >> ${JSON.stringify(marker)}; exit 23`, async guest => {
            expect(await guest.run()).toEqual({ failed: 'machine_setup_setup_failed' });
            expect(await guest.setupRecord()).toMatchObject({ state: 'failed', errorCode: 'machine_setup_setup_failed' });
            expect(await guest.readMarker()).toBe('setup\n');
            expect(await guest.requests()).toEqual([]);
        });
    }, 120_000);

    it('finishes setup before the Agent when the daemon restarts in the middle of it', async () => {
        await onEnrolledGuest(marker => `printf 'setup\\n' >> ${JSON.stringify(marker)}; [ "$(wc -l < ${JSON.stringify(marker)})" -gt 1 ] || sleep 60`, async guest => {
            const daemon = new AbortController();
            const interrupted = guest.run(daemon.signal);
            await vi.waitFor(async () => expect(await guest.readMarker()).toBe('setup\n'), { timeout: 30_000 });
            expect(await guest.setupRecord()).toMatchObject({ state: 'running' });
            daemon.abort();
            await guest.restart();
            expect((await interrupted).worked).toBeUndefined();
            expect(await guest.run()).toEqual({ worked: 'setup\nsetup\n' });
            expect(await guest.setupRecord()).toMatchObject({ state: 'succeeded' });
            expect(await guest.requests()).toEqual([]);
        });
    }, 120_000);

    it('keeps a server\'s credentials from its first Agent, before its own setup and without asking', async () => {
        await onEnrolledGuest(marker => `printf 'setup\\n' >> ${JSON.stringify(marker)}`, async guest => {
            expect(await guest.run()).toEqual({ worked: 'setup\n' });
            expect(guest.isolationAtWork()).toMatchObject({ enabled: true, memberProvisioning: 'linuxUsersV1' });
            expect(guest.rootEffects.length).toBeGreaterThan(0);
            const applied = guest.dispatched.indexOf('machines.agentIsolation.set');
            expect(applied).toBeGreaterThanOrEqual(0);
            expect(applied).toBeLessThan(guest.dispatched.indexOf('machines.setup.apply'));
            expect(await guest.run()).toEqual({ worked: 'setup\n' });
            expect(guest.dispatched.filter(action => action === 'machines.agentIsolation.set')).toHaveLength(1);
            expect(await guest.requests()).toEqual([]);
            // Only this computer may name its creation for it, not another computer of the same person or anyone else.
            const isolation = 'machines.agentIsolation.preview';
            const sibling = await signIn(guest.accountId);
            const stranger = await signIn((await db.account.create({ data: { encryptionMode: 'plain' } })).id);
            expect(await guest.authorize(isolation)).toBe(200);
            expect(await guest.authorize(isolation, { token: sibling.token })).toBe(409);
            expect(await guest.authorize(isolation, sibling)).toBe(409);
            expect(await guest.authorize(isolation, { token: stranger.token })).toBe(409);
        }, { server: true });
    }, 120_000);

    const press = { directory: { kind: 'path', path: tmpdir() }, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        // The App always names the Session's folder, also when it has none.
        organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { text: 'Tidy the README' } };
    const birthOf = async (managedId: string) => await db.session.findMany({ where: { managedCreationId: managedId }, select: { accountId: true, id: true } });

    it('sets itself up and starts the Session a person pressed for, once, with every other device off', async () => {
        const order: string[] = [];
        await onEnrolledGuest(marker => `printf 'setup\\n' >> ${JSON.stringify(marker)}`, async guest => {
            expect(await guest.homeCreation()).toEqual({ pending: true });
            // Any other Session on this computer leaves the press as it is.
            await guest.startAnother();
            expect(await guest.homeCreation()).toEqual({ pending: true });
            await guest.finishPress();
            expect(guest.started).toHaveLength(1);
            expect(guest.started[0]?.sessionCreationCorrespondence?.recipe.managedCreation).toEqual({ homeId, managedId: guest.managedId });
            expect(order).toEqual(['setup\n']);
            expect((await birthOf(guest.managedId)).map(session => session.accountId)).toEqual([guest.accountId]);
            expect(await db.sessionPendingMessage.findMany({ select: { content: true }, where: { session: { managedCreationId: guest.managedId } } }))
                .toEqual([{ content: expect.objectContaining({ v: expect.objectContaining({ content: expect.objectContaining({ text: press.initialInput.text }) }) }) }]);
            expect(await guest.homeCreation()).toEqual({});
            expect(await guest.requests()).toEqual([]);
            // The daemon starts again: nothing is owed any more.
            await guest.restart();
            await guest.finishPress();
            expect(guest.started).toHaveLength(1);
            expect(await birthOf(guest.managedId)).toHaveLength(1);
        }, { press, spawn: async (birth, setUp) => {
            order.push(setUp);
            return { type: 'success', sessionId: await birth(), sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } } };
        } });
    }, 120_000);

    it('installs the Agent a person pressed for between setup and the first Session, without another question', async () => {
        const order: string[] = [];
        await onEnrolledGuest(marker => `printf 'setup\\n' >> ${JSON.stringify(marker)}`, async guest => {
            await guest.finishPress();
            expect(order).toEqual(['install', 'start after setup']);
            expect(guest.started).toHaveLength(1);
            expect(await birthOf(guest.managedId)).toHaveLength(1);
            expect(await guest.homeCreation()).toEqual({});
            expect(await guest.requests()).toEqual([]);
        }, { press, install: () => { order.push('install'); }, spawn: async (birth, setUp) => {
            order.push(`start after ${setUp.trim()}`);
            return { type: 'success', sessionId: await birth(), sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } } };
        } });
    }, 120_000);

    it('sends the same Start again when the computer stops before the Home heard of the Session, and hands a refusal back', async () => {
        const daemon = new AbortController();
        await onEnrolledGuest(() => 'true', async guest => {
            await expect(guest.finishPress(daemon.signal)).rejects.toThrow();
            expect(await guest.homeCreation()).toEqual({ pending: true });
            expect(await birthOf(guest.managedId)).toHaveLength(0);
            await guest.restart();
            await guest.finishPress();
            expect(await birthOf(guest.managedId)).toHaveLength(0);
            expect(await guest.homeCreation()).toEqual({ errorCode: expect.any(String) });
            await guest.finishPress();
            expect(guest.started).toHaveLength(2);
        }, { press, spawn: async () => {
            if (daemon.signal.aborted) return { type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED, errorMessage: 'refused' };
            daemon.abort();
            // Nobody hears this one: the computer is off before it can say it.
            return { type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.CANCELLED, errorMessage: 'stopped' };
        } });
    }, 120_000);

    const pressedRun = () => ({ directory: tmpdir(), workflowRun: { runId: randomUUID(), metadata: { title: 'Nightly tidy' },
        source: { kind: 'inline', definition: { version: 1, inputs: [], defaults: { agentTarget: press.agentTarget }, blocks: [{ kind: 'step', id: 'work',
            document: { text: 'Tidy the README', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] } } } });
    // The Run's own Agent is a bundled plugin of this computer's daemon.
    const withClaude = async () => {
        const lease = await pluginReloadController.acquireRuntimeRegistry({ resolveRuntimeRegistry: () =>
            resolveExecutablePluginRuntimeRegistry({ pluginIds: ['happier.agent.claude'] }) });
        await lease.release();
    };
    const runsOf = async (accountId: string) => await db.automationRun.findMany({ where: { accountId }, select: { id: true, originKind: true } });

    it('sends Stop through the ordinary Run when admission beat the waiting row', async () => {
        const run = pressedRun();
        const { runId } = run.workflowRun;
        await withClaude();
        await onEnrolledGuest(() => 'true', async guest => {
            expect(await guest.startRunFromApp()).toMatchObject({ ok: true, result: { admission: 'created', run: { id: runId } } });
            const desired = await guest.desired();
            expect(await guest.stopWaitingRun(runId)).toBe(200);
            expect(await guest.stopWaitingRun(runId)).toBe(200);
            expect(await db.automationRun.findUnique({ where: { id: runId }, select: { state: true } })).toEqual({ state: 'cancelled' });
            expect(await guest.desired()).toBe(desired);
        }, { press: run });
    }, 120_000);

    it('refuses a guest already carrying its Start when Stop beats Run admission', async () => {
        const run = pressedRun();
        const { runId } = run.workflowRun;
        await withClaude();
        await onEnrolledGuest(() => 'true', async guest => {
            const stop = vi.fn(async () => { expect(await guest.stopWaitingRun(runId)).toBe(200); });
            guest.beforeRunAdmission(stop);
            await guest.finishPress();
            expect(stop).toHaveBeenCalledOnce();
            expect(await db.automationRun.findUnique({ where: { id: runId } })).toBeNull();
            expect(await guest.homeCreation()).toEqual({ errorCode: 'creation_canceled' });
        }, { press: run });
    }, 120_000);

    it('starts the Run a person pressed for, once, with their page gone, back again and the daemon restarted', async () => {
        const run = pressedRun();
        await withClaude();
        await onEnrolledGuest(marker => `printf 'setup\n' >> ${JSON.stringify(marker)}`, async guest => {
            expect(await runsOf(guest.accountId)).toEqual([]);
            await guest.finishPress();
            const once = [{ id: run.workflowRun.runId, originKind: 'direct' }];
            expect(await guest.homeCreation()).toEqual({});
            expect(await runsOf(guest.accountId)).toEqual(once);
            expect(await guest.requests()).toEqual([]);
            expect(await guest.startRunFromApp()).toMatchObject({ ok: true, result: { admission: 'existing', run: { id: run.workflowRun.runId } } });
            await guest.restart();
            await guest.finishPress();
            expect(await runsOf(guest.accountId)).toEqual(once);
        }, { press: run });
    }, 120_000);

    it('starts on the enrolled guest of a different Account’s controller', async () => {
        const run = pressedRun();
        const runId = run.workflowRun.runId;
        await withClaude();
        await onEnrolledGuest(() => 'true', async guest => {
            expect(await runsOf(guest.accountId)).toEqual([]);
            await expect(guest.startControllerRunFromApp(run)).resolves.toMatchObject({ admission: 'created', run: { id: runId } });
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: runId }, select: {
                accountId: true, managedCreationId: true, assignments: { select: { machineId: true } },
            } })).toEqual({ accountId: guest.accountId, managedCreationId: guest.managedId, assignments: [{ machineId: guest.machineId }] });
        }, { press: run, accountSignIn: true });
    }, 120_000);

    const commandRun = (command = 'echo tidy') => {
        const run = pressedRun();
        return { ...run, workflowRun: { ...run.workflowRun, source: { kind: 'inline', definition: { version: 1, inputs: [], defaults: {},
            blocks: [{ kind: 'action', id: 'tidy', actionId: 'machines.command.run', input: { command: { kind: 'literal', value: command } } }] } } } };
    };
    const askFor = async (accountId: string, actionId: string) => await db.account.update({ where: { id: accountId }, data: { settings: JSON.stringify({ t: 'plain',
        v: { actionsSettingsV1: { v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['cli', 'mcp', 'api', 'ui', 'session_agent', 'voice'] } } } } }) } });

    it.each(['the App', 'a Session', 'the App for a computer that slept', 'the App for a computer they signed in on again'])('starts a pressed Run with a command step from %s without asking about that step again', async from => {
        const originSessionId = from === 'a Session' ? randomUUID() : undefined;
        const run = { ...commandRun(), ...(originSessionId ? { originSessionId } : {}) };
        await withClaude();
        await onEnrolledGuest(() => 'true', async guest => {
            if (originSessionId) await db.session.create({ data: { id: originSessionId, accountId: guest.accountId, tag: randomUUID(), encryptionMode: 'plain',
                metadata: JSON.stringify({ path: tmpdir(), host: 'cloud', machineId: guest.machineId }) } });
            // Its sleep and its wake each changed what is wanted of it.
            if (from.endsWith('slept')) await db.managedMachine.update({ where: { id: guest.managedId }, data: { intentRevision: { increment: 2 } } });
            await guest.finishPress();
            expect(await guest.requests()).toEqual([]);
            expect(await guest.homeCreation()).toEqual({});
            const started = await db.automationRun.findMany({ where: { accountId: guest.accountId }, select: { id: true, workflowAcceptedSnapshotEnvelope: true } });
            expect(started.map(({ id }) => id)).toEqual([run.workflowRun.runId]);
            // The Run knows whose press it was, so its own step doesn't ask later either.
            expect(JSON.parse(String(started[0]!.workflowAcceptedSnapshotEnvelope))).toMatchObject({ v: { content: { origin: {
                authenticatedStarterV1: { requester: { accountId: guest.accountId } }, actionPolicy: { surface: 'ui' } } } } });
        }, { press: run, ...(from.endsWith('again') ? { accountSignIn: true } : {}) });
    }, 120_000);

    it.each(['their page', 'the list of Workflows'])('never runs a version saved after the person pressed on %s', async from => {
        const definitionId = randomUUID();
        const run = commandRun('echo pressed');
        const definition = run.workflowRun.source.definition;
        const source = from === 'their page' ? { ...run.workflowRun.source, sourceArtifactId: definitionId }
            : { kind: 'saved', definitionId, revision: { headerVersion: 1, bodyVersion: 1 } };
        await withClaude();
        await onEnrolledGuest(() => 'true', async guest => {
            await guest.saveWorkflow(definitionId, definition);
            await guest.saveWorkflow(definitionId, commandRun('echo edited').workflowRun.source.definition, true);
            await guest.finishPress();
            // The list sends only which version it was; the person reads that it is no longer the saved one.
            expect(await guest.homeCreation()).toEqual(from === 'their page' ? {} : { errorCode: 'currentness_conflict' });
            const started = await db.automationRun.findMany({ where: { accountId: guest.accountId }, select: { workflowAcceptedSnapshotEnvelope: true } });
            expect(started.map(row => /echo (pressed|edited)/u.exec(String(row.workflowAcceptedSnapshotEnvelope))?.[1])).toEqual(from === 'their page' ? ['pressed'] : []);
            expect(await guest.requests()).toEqual([{ id: definitionId }]);
        }, { press: { ...run, workflowRun: { ...run.workflowRun, source } } });
    }, 120_000);

    it('still asks when the Agent of the kept Run wants a dangerous Action of its own', async () => {
        const run = pressedRun();
        await withClaude();
        await onEnrolledGuest(() => 'true', async guest => {
            await guest.finishPress();
            expect(await runsOf(guest.accountId)).toHaveLength(1);
            expect(await guest.requests()).toEqual([]);
            expect(await guest.askAsAgentOf(run.workflowRun.runId, 'machines.command.run', { command: 'echo tidy' }))
                .toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
            expect(await guest.requests()).toHaveLength(1);
        }, { press: run });
    }, 120_000);

    it('still asks about a step the person set to Ask first', async () => {
        await withClaude();
        await onEnrolledGuest(() => 'true', async guest => {
            await askFor(guest.accountId, 'machines.command.run');
            await guest.finishPress();
            expect(await runsOf(guest.accountId)).toEqual([]);
            expect(await guest.requests()).toHaveLength(1);
            expect(await guest.homeCreation()).toMatchObject({ errorCode: 'approval_required' });
        }, { press: commandRun() });
    }, 120_000);

    it('takes the press only for exactly what was pressed, on its own computer and while it is owed', async () => {
        const run = commandRun();
        await withClaude();
        await onEnrolledGuest(() => 'true', async guest => {
            const sibling = await signIn(guest.accountId);
            // A Start is only kept for a person in their App, never for a sign-in without one.
            expect(await guest.pressWith(sibling.token)).toBe(403);
            const changed = { ...run, workflowRun: { ...run.workflowRun, source: commandRun('echo something else').workflowRun.source } };
            expect(await guest.authorizeRun(run, { token: sibling.token })).toBe(403);
            // Nor with the person's password or recovery key on that other computer.
            expect(await guest.authorizeRun(run, { token: await signInAgain(guest.accountId, sibling.machineId) })).toBe(403);
            expect(await guest.authorizeRun(changed)).toBe(409);
            expect(await guest.authorizeRun({ ...run, directory: '/' })).toBe(409);
            expect(await guest.authorizeRun(run)).toBe(200);
            await guest.finishPress();
            expect(await guest.homeCreation()).toEqual({});
            expect(await guest.authorizeRun(run)).toBe(409);
        }, { press: run });
    }, 120_000);

    it('joins the Run its App started first from a Session', async () => {
        const originSessionId = randomUUID();
        const run = { ...pressedRun(), originSessionId };
        await withClaude();
        await onEnrolledGuest(() => 'true', async guest => {
            await db.session.create({ data: { id: originSessionId, accountId: guest.accountId, tag: randomUUID(), encryptionMode: 'plain',
                metadata: JSON.stringify({ path: tmpdir(), host: 'cloud', machineId: guest.machineId }) } });
            expect(await guest.startRunFromApp()).toMatchObject({ ok: true, result: { admission: 'created', run: { origin: { originSessionId } } } });
            await guest.finishPress();
            expect(await guest.homeCreation()).toEqual({});
            expect(await runsOf(guest.accountId)).toEqual([{ id: run.workflowRun.runId, originKind: 'direct' }]);
        }, { press: run });
    }, 120_000);

    // The editor's Run now sends what is on the page, together with the Workflow it is saved as.
    it('names the Workflow of a Run that was pressed on its own page', async () => {
        const run = pressedRun();
        const definitionId = randomUUID();
        await withClaude();
        await onEnrolledGuest(() => 'exit 0', async guest => {
            expect(await guest.listed()).toMatchObject({ homeCreation: { pending: true, run: { runId: run.workflowRun.runId, workflow: definitionId } } });
        }, { press: { ...run, workflowRun: { ...run.workflowRun, source: { ...run.workflowRun.source, sourceArtifactId: definitionId } } } });
    }, 120_000);

    it('keeps which Run it was beside the reason it could not start', async () => {
        const run = pressedRun();
        await withClaude();
        await onEnrolledGuest(() => 'exit 23', async guest => {
            const named = { runId: run.workflowRun.runId, title: 'Nightly tidy' };
            expect(await guest.listed()).toMatchObject({ creationRequestId: guest.requestId, homeCreation: { pending: true, run: named } });
            await guest.finishPress();
            expect(await guest.listed()).toMatchObject({ homeCreation: { errorCode: 'machine_setup_setup_failed', run: named } });
            await guest.finishPress();
            expect(await runsOf(guest.accountId)).toEqual([]);
            // The person goes on in the App, which starts the same Run after all: nothing is left to call failed.
            expect(await guest.startRunFromApp()).toMatchObject({ ok: true, result: { admission: 'created' } });
            expect((await guest.listed() as { homeCreation?: unknown }).homeCreation).toEqual({});
        }, { press: run });
    }, 120_000);

    it('keeps a Run that must first be approved, instead of calling it started', async () => {
        const run = pressedRun();
        await withClaude();
        await onEnrolledGuest(() => 'true', async guest => {
            await db.account.update({ where: { id: guest.accountId }, data: { settings: JSON.stringify({ t: 'plain', v: { actionsSettingsV1: {
                v: 1, actions: { 'workflow.run.start': { approvalRequiredSurfaces: ['cli', 'mcp', 'api', 'ui', 'session_agent', 'voice'] } } } } }) } });
            await guest.finishPress();
            expect(await runsOf(guest.accountId)).toEqual([]);
            expect(await guest.listed()).toMatchObject({ homeCreation: { errorCode: 'approval_required', run: { runId: run.workflowRun.runId } } });
        }, { press: run });
    }, 120_000);

    it.each([
        { way: 'the Run itself', answer: 'yes' }, { way: 'one of its steps', answer: 'yes' },
        { way: 'the Run itself', answer: 'no' }, { way: 'one of its steps', answer: 'no' },
    ])('starts the Run once after a yes and never after a no: asked about $way, $answer', async ({ way, answer }) => {
        const run = way === 'the Run itself' ? pressedRun() : commandRun();
        await withClaude();
        await onEnrolledGuest(() => 'true', async guest => {
            await askFor(guest.accountId, way === 'the Run itself' ? 'workflow.run.start' : 'machines.command.run');
            await guest.finishPress();
            const [request] = await guest.requests();
            expect(await guest.answer(request!.id, answer === 'yes' ? 'approve' : 'reject')).toMatchObject({ ok: true });
            expect(await guest.requestStatus(request!.id)).toBe(answer === 'yes' ? 'executed' : 'rejected');
            expect(await runsOf(guest.accountId)).toEqual(answer === 'yes' ? [{ id: run.workflowRun.runId, originKind: 'direct' }] : []);
            if (answer === 'yes') expect(await guest.homeCreation()).toEqual({});
        }, { press: run });
    }, 120_000);

    it.each(['the Run itself', 'one of its steps'])('starts the sleeping computer and the Run once after a late yes, also when pressed twice: asked about %s', async way => {
        const run = way === 'the Run itself' ? pressedRun() : commandRun();
        await withClaude();
        await onEnrolledGuest(() => 'true', async guest => {
            await askFor(guest.accountId, way === 'the Run itself' ? 'workflow.run.start' : 'machines.command.run');
            await guest.finishPress();
            const [request] = await guest.requests();
            await guest.sleep();
            const answers = await Promise.all([guest.answer(request!.id, 'approve'), guest.answer(request!.id, 'approve')]);
            expect(answers).toContainEqual(expect.objectContaining({ ok: true, result: expect.objectContaining({ status: 'executed' }) }));
            expect(await runsOf(guest.accountId)).toEqual([{ id: run.workflowRun.runId, originKind: 'direct' }]);
            expect(await guest.homeCreation()).toEqual({});
            // Answered once more from a page that is out of date, it starts nothing.
            await guest.sleep();
            expect(await guest.answer(request!.id, 'approve')).toMatchObject({ ok: false });
            expect(await guest.desired()).toBe('stop');
        }, { press: run });
    }, 120_000);

    it('starts nothing and leaves the question open when the computer was deleted before the yes', async () => {
        await withClaude();
        await onEnrolledGuest(() => 'true', async guest => {
            await askFor(guest.accountId, 'workflow.run.start');
            await guest.finishPress();
            const [request] = await guest.requests();
            await guest.remove();
            expect(await guest.answer(request!.id, 'approve')).toMatchObject({ ok: false, errorCode: 'machine_unavailable' });
            expect(await guest.requestStatus(request!.id)).toBe('open');
            expect(await runsOf(guest.accountId)).toEqual([]);
        }, { press: pressedRun() });
    }, 120_000);

    it('leaves a computer to the device that makes it itself', async () => {
        await onEnrolledGuest(() => 'true', async guest => {
            expect(await guest.pressFromDevice()).toBeUndefined();
        }, { press });
    }, 120_000);

    it('still asks when the same sign-in applies setup without its creation', async () => {
        await onEnrolledGuest(marker => `printf 'setup\\n' >> ${JSON.stringify(marker)}`, async guest => {
            expect(await guest.applyWithoutCreation()).toMatchObject({ ok: false, errorCode: 'approval_rejected' });
            expect(guest.asked).toHaveLength(1);
            expect(await guest.requests()).toEqual([{ id: guest.asked[0] }]);
            expect(await guest.setupRecord()).toBeNull();
            await expect(guest.readMarker()).rejects.toMatchObject({ code: 'ENOENT' });
        });
    }, 120_000);

    it('gives the creation\'s setup only to its own enrolled computer, with its exact content and no controller', async () => {
        await onEnrolledGuest(() => 'true', async guest => {
            const sibling = await signIn(guest.accountId);
            const stranger = await signIn((await db.account.create({ data: { encryptionMode: 'plain' } })).id);
            for (const actionId of ['machines.setup.plan', 'machines.setup.apply'] as const) {
                expect(await guest.authorize(actionId)).toBe(200);
                expect(await guest.authorize(actionId, { token: sibling.token })).toBe(403);
                expect(await guest.authorize(actionId, sibling)).toBe(409);
                expect(await guest.authorize(actionId, { token: stranger.token })).toBe(403);
                expect(await guest.authorize(actionId, { presetId: randomUUID() })).toBe(409);
            }
            // This computer is a sandbox, which its creation gives no such policy.
            expect(await guest.authorize('machines.agentIsolation.preview')).toBe(409);
            await db.managedMachine.update({ where: { id: guest.managedId }, data: { controllerMachineId: sibling.machineId, controllerInstallationId: randomUUID() } });
            for (const actionId of ['machines.setup.plan', 'machines.setup.apply'] as const)
                expect(await guest.authorize(actionId)).toBe(409);
        });
    }, 120_000);
});
