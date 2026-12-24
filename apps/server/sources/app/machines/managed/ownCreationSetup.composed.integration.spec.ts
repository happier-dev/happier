import '../../../../../cli/src/daemon/agentIsolation/agentIsolationTailscaleOs.testkit';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import Fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Server } from 'socket.io';
import tweetnacl from 'tweetnacl';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { encodePlainMachineStoredContent, MachineOperationProtocolCapabilitiesV1Schema } from '@happier-dev/protocol';
import { prepareManagedOpaquePresetReportV1 } from '@happier-dev/cli-common/machines/managed/presetAcquire';
import { ACTION_OPERATION_RPC_METHODS_V2 } from '@happier-dev/protocol/actions/operations/v1';
import { MANAGED_SERVER_ENROLLMENT_IDENTITY_V1 } from '@happier-dev/protocol/machines/managed/enrollmentIdentityV1';
import { bindExternalActionExecutionAuthorizationHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { createExternalActionDaemonDispatchResponse, ExternalActionDaemonDispatchRequestSchema } from '@happier-dev/protocol/actions';
import { auth } from '@/app/auth/auth';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableErrorHandlers } from '@/app/api/utils/enableErrorHandlers';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAccountProfileRoute } from '@/app/api/routes/account/registerAccountProfileRoute';
import { registerAccountSettingsRoutes } from '@/app/api/routes/account/registerAccountSettingsRoutes';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { automationRoutes } from '@/app/api/routes/automations/automationRoutes';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { startSocket } from '@/app/api/socket';
import { createExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { freezeAutomationRunInput } from '@/app/automations/automationRunAdmissionService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { ApiMachineClient } from '../../../../../cli/src/api/apiMachine';
import { runWithServerHttpBaseUrl } from '../../../../../cli/src/api/client/serverHttpBaseUrl';
import { verifyExternalActionExecutionAuthorizationCurrent } from '../../../../../cli/src/api/externalActionExecutionAuthorization';
import { createAgentIsolationEffectsBoundary } from '../../../../../cli/src/daemon/agentIsolation/agentIsolationEffects.testkit';
import { executeClaimedRun } from '../../../../../cli/src/daemon/automation/automationRunExecutor';
import { configuration } from '../../../../../cli/src/configuration';
import { createDaemonExternalActionTargetResolver } from '../../../../../cli/src/daemon/externalActions/daemonExternalActionTargetResolver';
import { executeExternalAction } from '../../../../../cli/src/daemon/externalActions/executeExternalAction';
import { createMachineNativeEffectAdmission, machineNativeEffectAdmission } from '../../../../../cli/src/daemon/local/services/launch/machineNativeEffectAdmission';
import * as installationStore from '../../../../../cli/src/daemon/identity/store';
import { prepareInstalledRequesterAccountActionContext } from '../../../../../cli/src/daemon/sessionEncryption/requesterAccountActionProjection';
import { withConfiguredDaemonTestHome } from '../../../../../cli/src/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createMachineSetupAction, createMachineSetupPlanAction } from '../../../../../cli/src/machines/setup/machineSetupAction';
import { applyLocalManagedCreationSetup, finishOwnCreationSetup } from '../../../../../cli/src/machines/setup/managedCreationSetup';
import { openManagedMachineRead, readManagedMachineReads } from '../../../../../cli/src/machines/managed/readManagedMachine';
import { writeStoredCredentialsForServerId } from '../../../../../cli/src/persistence';
import { createCliActionExecutorHarness } from '../../../../../cli/src/session/actions/createCliActionExecutorHarness';
import { createApiSessionSocketStub, resolveApiSessionSocketDefaultAck } from '../../../../../cli/src/testkit/backends/apiSessionSocketHarness';
import { admitHostedPresetSandbox, enrollHostedPresetSandboxInTx, issueHostedPresetControllerJobCapabilityInTx } from './hostedPresetController';
import { reportManagedAcquire, submitManagedAcquire } from './managedMutations';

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
        try { await harness?.close(); } finally { restoreEnv(initialEnv); }
    });

    async function onEnrolledGuest(script: (marker: string) => string, exercise: (guest: Readonly<{
        /** The daemon's claimed Run: what its Agent found, or how the Run failed. Aborting the signal is the daemon stopping. */
        run(signal?: AbortSignal): Promise<Readonly<{ worked?: string; failed?: string }>>;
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
        requests(): Promise<Array<{ id: string }>>;
        /** Whether this computer kept its credentials from the Agent when the Run started it. */
        isolationAtWork(): unknown;
        rootEffects: readonly string[];
    }>) => Promise<void>, options: Readonly<{ server?: true }> = {}) {
        await withConfiguredDaemonTestHome({ prefix: 'happier-own-creation-setup-guest-' }, async ({ homeDir }) => {
            const account = await db.account.create({ data: { encryptionMode: 'plain' } });
            const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
            enableSchemaValidation(app);
            enableErrorHandlers(app);
            enableAuthentication(app);
            const dispatched: string[] = [];
            const asked: string[] = [];
            let receive: (request: ReturnType<typeof ExternalActionDaemonDispatchRequestSchema.parse>) => ReturnType<typeof executeExternalAction>
                = async () => { throw new Error('The guest is not enrolled yet'); };
            registerExternalActionRoutes(app, { dispatch: createExternalActionDaemonDispatcher({ io: {} as Server, forwardRpc: async ({ callParams }) => {
                const request = ExternalActionDaemonDispatchRequestSchema.parse(callParams);
                dispatched.push(request.actionId);
                const result = await receive(request);
                if (result.kind !== 'response') throw new Error(`The guest refused its own setup: ${JSON.stringify(result)}`);
                return { ok: true, result: createExternalActionDaemonDispatchResponse(result.prepared) };
            } }) });
            machinesRoutes(app);
            registerAccountEncryptionRoutes(app);
            registerAccountSettingsRoutes(app);
            registerAccountProfileRoute(app);
            automationRoutes(app);
            artifactsRoutes(app);
            featuresRoutes(app);
            // The computer watches its Account's encryption over its Home's live connection.
            startSocket(app);
            const serverHttpBaseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
            const marker = join(homeDir, 'setup-marker');
            try {
                const presetId = randomUUID();
                const saved = await app.inject({ method: 'POST', url: '/v1/machines/presets/create',
                    headers: { authorization: `Bearer ${await auth.createToken(account.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' })}` },
                    payload: { homeId, id: presetId, owner: { kind: 'account', accountId: account.id }, contentEncryptionMode: 'plain',
                        retention: { kind: 'unused', afterMs: 60_000, effect: 'delete' }, wakeOnAcceptedMessage: true, recipients: [],
                        content: { t: 'plain', v: { v: 1, name: 'Cloud', setup: { scripts: [{ body: script(marker), affects: 'none' }] },
                            launch: { provider: { pluginId: 'happier.machine.hosted', localId: 'sandbox' }, schemaVersion: 1, name: 'Cloud', choices: {} } } } } });
                expect(saved.statusCode, saved.body).toBe(200);
                const job = await inTx(tx => issueHostedPresetControllerJobCapabilityInTx(tx, { homeId, presetId,
                    requesterAccountId: account.id, requestId: randomUUID() }));
                const admitted = await admitHostedPresetSandbox({ job });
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
                const { token } = enrolled.nativeRegistration;
                const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
                const metadata = { host: 'guest', platform: 'linux' as const, happyCliVersion: 'test', homeDir, happyHomeDir: homeDir };
                // The guest daemon's first connection publishes these.
                const stored = await db.machine.update({ where: { id: enrolled.enrolledMachineId }, data: { active: true, lastActiveAt: new Date(),
                    metadata: encodePlainMachineStoredContent(metadata), operationProtocolCapabilitiesRevision: 1,
                    operationProtocolCapabilities: MachineOperationProtocolCapabilitiesV1Schema.parse({ externalActionExecutionAuthorization: { protocolVersions: [1] } }) } });
                const machineId = stored.id;
                const installation = { installationId: stored.installationId!, privateKey: keys.secretKey };
                vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1, createdAt: 1,
                    installationId: installation.installationId, publicKey: Buffer.from(keys.publicKey).toString('base64url'),
                    privateKey: Buffer.from(keys.secretKey).toString('base64url') });
                await writeStoredCredentialsForServerId(configuration.activeServerId, credentials);
                await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
                    const startDaemon = () => {
                        const client = new ApiMachineClient(token, { id: machineId, encryptionMode: 'plain', metadata, metadataVersion: 0,
                            daemonState: { status: 'running' }, daemonStateVersion: 0 }, undefined, { resolveCurrentServerIdentityId: () => homeId });
                        Reflect.set(client, 'socket', createApiSessionSocketStub({ connected: true, emitWithAck: (event, payload) => {
                            const field = event === 'machine-update-metadata' ? 'metadata' : event === 'machine-update-state' ? 'daemonState' : null;
                            if (!field) return resolveApiSessionSocketDefaultAck(event, payload);
                            if (!payload || typeof payload !== 'object') throw new Error('Invalid Machine write');
                            return { result: 'success', version: Number(Reflect.get(payload, 'expectedVersion')) + 1, [field]: Reflect.get(payload, field) };
                        } }));
                        client.setRPCHandlers({ spawnSession: async () => { throw new Error('Setup starts no Session'); },
                            stopSession: async () => true, requestShutdown() {} });
                        const setup = { apiMachine: client, machineId, homeId, installation };
                        const executor = createCliActionExecutorHarness({ token, credentials, sessionId: '', mode: 'plain', ctx: null,
                            serverId: configuration.activeServerId, serverIdentityId: homeId, serverHttpBaseUrl,
                            externalActionMachineRequestPrivateKey: keys.secretKey, externalActionMachineInstallationId: installation.installationId,
                            machineActionDirectTargetTransport: { machineId,
                                invoke: (method, request, options) => client.invokeLocalMachineAction(method, request, options),
                                machineSetupApply: request => createMachineSetupAction(setup)({ ...request, input: request.input.targets[0]! }) },
                            receivingMachineSetupPlan: { machineId, plan: createMachineSetupPlanAction(setup) },
                        }, { runActionOperation: request => client.runActionOperation(request) }).executor;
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
                    // What Home hands the computer for a Run on this Preset.
                    const input = freezeAutomationRunInput({ cause: { kind: 'manual', invokedAt: 100 }, assignmentMachineIds: [machineId],
                        triggerEvidenceEnvelope: null, recipeFeaturePolicy: { workflowsEnabled: true },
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
                            finishOwnCreationSetup: (requestId, signal) => finishOwnCreationSetup({ ...host, homeId, machineId, requestId, signal,
                                observeOperation: request => client.invokeLocalMachineAction(ACTION_OPERATION_RPC_METHODS_V2.get, request, { signal }) }) });
                        return ended;
                    };
                    const continuation = { managedId: admitted.machine.id, creationRequestId: job.requestId,
                        expectedIntentRevision: (await db.managedMachine.findUniqueOrThrow({ where: { id: admitted.machine.id } })).intentRevision };
                    try {
                        await exercise({ dispatched, asked, run, isolationAtWork: () => isolationAtWork, rootEffects: native.mutations, accountId: account.id, managedId: admitted.machine.id, machineId,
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
                            readMarker: () => readFile(marker, 'utf8'),
                            requests: () => db.artifact.findMany({ where: { accountId: account.id }, select: { id: true } }),
                            setupRecord: async () => (await db.managedMachine.findUniqueOrThrow({ where: { id: admitted.machine.id } })).machineSetup });
                    } finally { await client.shutdown(); }
                });
            } finally {
                vi.restoreAllMocks();
                await app.close();
            }
        });
    }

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
