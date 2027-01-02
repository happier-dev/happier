import { AsyncLocalStorage } from 'node:async_hooks';
import { DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND } from '@happier-dev/protocol/automations/automationApiV3';
import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { randomUUID } from 'node:crypto';
import { decodePlainArtifactStoredContent, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import {
    EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, EXTERNAL_ACTION_RESOLVED_TARGET_HEADER, EXTERNAL_ACTION_WORKFLOW_RUN_HEADER_V1,
} from '@happier-dev/protocol/actions/externalActionApi';
import { encodeExternalActionResolvedTargetV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1, AccountNoticeArtifactHeaderV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createAccountServerActionDeps } from '../../../../cli/src/api/accountServerActionDeps';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAccountSignInRoutes } from '@/app/api/routes/auth/registerAccountSignInRoutes';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { makeOtherComputerSignIn } from '@/testkit/otherComputerSignIn.testkit';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import {
    DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1,
    DEPLOYMENT_VERSION_LIST_ACTION_ID_V1,
    DEPLOYMENT_VERSION_MOVE_STEP_ACTION_ID_V1,
    DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1,
    DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1,
    DEPLOYMENT_VERSION_START_ACTION_ID_V1,
    DEPLOYMENT_VERSION_STOP_ACTION_ID_V1,
    type DeploymentVersionWriteActionIdV1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import {
    DeploymentVersionAnswerV1Schema,
    type DeploymentVersionAnswerInputV1,
    DeploymentVersionListResultV1Schema,
    DeploymentVersionStopInputV1Schema,
    DeploymentVersionWriteResultV1Schema,
} from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import {
    openWorkflowProgressStoredEnvelopeV1,
    parseWorkflowStoredContentEnvelopeV1,
    planWorkflowVisitorTimingV1,
    prepareWorkflowVisitorStartV1,
    prepareWorkflowVisitorVersionSaveV1,
    sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
    sealWorkflowCheckpointStoredEnvelopeV1,
    sealWorkflowProgressStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1,
} from '@happier-dev/protocol/workflows';
import { executeWorkflowVisitorPhaseV1, WorkflowVisitorDecisionInputV1Schema, type VisitorPhase } from '@happier-dev/protocol/workflows/workflowVisitorReleaseV1';
import { WorkflowRunCancelResultV1Schema, WorkflowRunControlResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WORKFLOW_RUN_FILM_CAPABILITY_HTTP_PATH, WORKFLOW_RUN_ON_STOP_HTTP_PROJECTION_V1, WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { registerWorkflowRunStorageRoutes } from '@/app/api/routes/automations/registerWorkflowRunStorageRoutes';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { createAuthenticatedTestApp, withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { commitWorkflowInvocationFact, transitionWorkflowRun } from '@/app/workflows/workflowRunService';
import { claimNextCloudAutomationRun, startCloudAutomationRun } from '@/app/automations/automationCloudClaimService';
import { runAutomationScheduleWorkerPass } from '@/app/automations/automationScheduleWorker';
import { createHostedDeploymentVersionCloser } from '@/app/deployments/deploymentVersionCloseService';
import { claimAutomationRun } from '@/app/automations/automationClaimService';
import { automationAccountCurrentnessSelect, deriveAutomationAccountCurrentnessWitness } from '@/app/automations/automationAccountCurrentness';
import { observeSqliteRequests, pauseSqliteRequest } from '@/testkit/observeSqliteRequests';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { revokeMachineInTx } from '@/app/machines/machineMutations';
import { auth } from '@/app/auth/auth';
import { db, prismaRuntime } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { materializeWorkflowAcceptedSnapshotFixture } from '@/testkit/workflowAcceptedSnapshot';
import { createAccountTokenForTests } from '@/testkit/lightSqliteHarness';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';

const serverId = `srv_${'c'.repeat(32)}`;
const day = 86_400_000;

describe('visitor round Actions at the Home', () => {
    const postgres = process.env.HAPPIER_DB_PROVIDER === 'postgres' && !!process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID;
    let database: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    beforeAll(async () => {
        database = await createDatabaseIntegrationHarness({
            tempDirPrefix: 'workflow-visitor-versions-', initEncrypt: true, initAuth: true,
            env: {
                HAPPIER_SERVER_IDENTITY_ID: serverId,
                AUTH_REQUIRED_LOGIN_PROVIDERS: '',
                HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
                HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
                HAPPIER_FEATURE_DEPLOYMENTS__ENABLED: '1',
                HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL: 'http://clickhouse.test:8123',
                HAPPIER_PLANS__CONFIG: JSON.stringify({
                    v: 1, graceDays: 30, supporter: null, plans: [{
                        id: 'pro', name: 'Pro', limits: {
                            sessionRetentionDays: 365, subagentRetentionDays: 30, toolOutputRetentionDays: null,
                            pinnedSessions: 500, artifactStorageBytes: 60_000, voiceMinutesPerMonth: 60,
                            voiceConcurrentSessions: 2, hostedAnalyticsEventsPerMonth: 3,
                        }, prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }],
                    }],
                    teams: { freeSeats: 0, limitsFromPlanId: 'pro', seatPrices: [] },
                }),
            },
        });
    }, 180_000);
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });
    afterAll(async () => { await database?.close(); });

    const automaticCases = ['automatic_keep', 'automatic_stop', 'automatic_keep_before_stop'] as const;
    const sqliteCases = ['stop', 'legacy_cancel', 'newer_split', 'before_switch', 'switch_before_stop', 'native_guest', 'native_guest_step', 'keep', 'retry_stop', 'write_failed_after_update', 'team_sign_in', 'machine_loss', 'paused_keep', 'own_machine', 'foreign_machine', 'before_deadline', 'after_deadline', 'go_back', 'failed', 'reclaimed_failure'] as const;
    it.each(postgres ? automaticCases : [...sqliteCases, ...automaticCases])(
        'keeps live serving consistent across the exact allocation (%s)', async scenario => {
        let holdEffect: Readonly<{ actionId: string; hold: () => Promise<void> }> | undefined;
        let stopEntered: (() => void) | undefined;
        const openHome = async () => {
            const app = createAuthenticatedTestApp({ authentication: 'real' });
            app.addHook('onRequest', async request => {
                if (request.url === WORKFLOW_RUN_STORAGE_HTTP_PATH) stopEntered?.();
            });
            app.addHook('onRoute', route => {
                const actionId = route.config?.allowAdmittedRemoteMcpAction;
                if (actionId !== DEPLOYMENT_VERSION_START_ACTION_ID_V1 && actionId !== DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1) return;
                route.preHandler = [app.authenticate, async () => {
                    if (holdEffect?.actionId !== actionId) return;
                    const { hold } = holdEffect;
                    holdEffect = undefined;
                    await hold();
                }];
            });
            if (scenario === 'native_guest' || scenario === 'native_guest_step') {
                registerAccountSignInRoutes(app);
                registerAccountEncryptionRoutes(app);
                registerExternalActionRoutes(app);
            }
            await registerDeploymentRoutes(app);
            if (scenario === 'native_guest_step') await artifactsRoutes(app);
            registerWorkflowRunStorageRoutes(app);
            await app.ready();
            return app;
        };
        let app = await openHome();
        try {
            const owner = await db.account.create({ data: {
                encryptionMode: 'plain', plan: 'pro',
                ...(scenario === 'team_sign_in' ? { publicKey: randomUUID() } : {}),
            } });
            const other = await db.account.create({ data: { encryptionMode: 'plain' } });
            const team = scenario === 'team_sign_in'
                ? await db.team.create({ data: { name: 'Visitor experiment Team' } }) : undefined;
            if (team) await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
            const source = await inTx(tx => createProjectSourceInTx(tx, owner.id,
                { serverId, requestKey: randomUUID(), name: 'Visitor Workflow',
                    ...(team ? { owner: { kind: 'team', teamId: team.id }, audience: [] } : {}) }));
            if (!source.ok) throw new Error(source.error);
            const projectSourceId = source.source.id;
            const environment = await db.deploymentEnvironment.create({ data: {
                projectSourceId, createdByAccountId: owner.id, protection: 'nonProduction', purpose: 'standard',
                deployerMode: 'managers', contentHeaderVersion: 1, contentBodyVersion: 1, telemetryEventsEnabled: true,
            } });
            const scope = { serverId, environmentId: environment.id, key: 'pricing' };
            const address = { kind: 'visitors', ...scope } as const;
            const person = (id: string) => createAccountTokenForTests(id, { kind: 'account', authority: 'present_user' });
            let ownerToken = await person(owner.id);
            const otherToken = await person(other.id);
            const action = (actionId: DeploymentVersionWriteActionIdV1 | typeof DEPLOYMENT_VERSION_LIST_ACTION_ID_V1,
                input: object, bearer = ownerToken) => {
                const bound = bindHomeDomainActionHttpRequestV1(actionId, { ...scope, ...input });
                return app.inject({ method: 'POST', url: bound.path, headers: { authorization: `Bearer ${bearer}` },
                    payload: bound.body as object });
            };
            const list = async () => {
                const input = { serverId, projectSourceId, includeCountedDetails: true };
                const { path, body } = bindHomeDomainActionHttpRequestV1(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, input);
                const result = await app.inject({ method: 'POST', url: path,
                    headers: { authorization: `Bearer ${ownerToken}` }, payload: body as object });
                expect(result.statusCode, result.body).toBe(200);
                const item = DeploymentVersionListResultV1Schema.parse(result.json()).items.find(row =>
                    row.mayChange && row.environmentId === scope.environmentId && row.key === scope.key);
                if (!item?.mayChange) throw new Error('Expected the site version row');
                return item;
            };
            const visit = async (visitorId: string, pins: DeploymentVersionAnswerInputV1['pins'] = []) => {
                const result = await app.inject({ method: 'POST',
                    url: `/v1/deployments/environments/${environment.id}/versions/answer`,
                    payload: { path: '/', consent: 'allowed', visitorId, pins } });
                expect(result.statusCode, result.body).toBe(200);
                return DeploymentVersionAnswerV1Schema.parse(result.json()).versions[0];
            };
            const original = { id: 'original', value: { kind: 'branch', name: 'main' } };
            const seed = await action(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { expectedRevision: null, serving: {
                originalVersionId: original.id, versions: [original], allowedOrigins: [],
                rules: [{ id: 'everyone', kind: 'everyone', off: false, versionId: original.id }],
            } });
            expect(seed.statusCode, seed.body).toBe(200);

            const branches = [{ id: 'round-a', branch: 'experiments/a' }, { id: 'round-b', branch: 'experiments/b' }];
            const save = prepareWorkflowVisitorVersionSaveV1(address, await list(), branches);
            if (!save.ok) throw new Error(save.reason);
            const saved = await action(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, save.input);
            expect(saved.statusCode, saved.body).toBe(200);
            expect(await visit('before-start')).toMatchObject({ versionId: original.id, value: original.value });

            const now = Date.now();
            const timing = planWorkflowVisitorTimingV1({ roundDays: 1, readingAfterDays: 1, endsAtMs: now + 5 * day }, now);
            if (!timing.ok) throw new Error(timing.reason);
            const comparison = {
                goal: { id: 'goal', kind: 'rate', unit: 'rate', direction: 'higher', windowMs: day, step: { event: 'signup' } },
                furtherGoals: [], limits: [],
            } satisfies Extract<VisitorPhase, { phase: 'visitor_start' }>['comparison'];
            const automatic = automaticCases.some(candidate => candidate === scenario);
            const start = {
                address, winner: automatic ? 'results' as const : 'person' as const, saved: DeploymentVersionWriteResultV1Schema.parse(saved.json()),
                ruleId: save.ruleId, baselineVersionId: save.baselineVersionId, comparison,
                shares: [50, 25, 25],
            };
            const round = scenario === 'before_deadline'
                ? await executeWorkflowVisitorPhaseV1({
                    ...start, phase: 'visitor_start', versions: branches.map(branch => ({ ...branch, share: 25 })),
                    timing: { roundDays: 1, readingAfterDays: 1, endsAtMs: null, durationMs: 5 * day }, maxRounds: 1,
                }, { nowMs: now, runId: 'one-visitor-round' })
                : prepareWorkflowVisitorStartV1({ ...start, timing, versions: branches.map(branch => branch.id) });
            if (!('start' in round) || !round.stop) throw new Error('Expected to prepare the visitor switch and its Stop instruction');
            const pausedRun = async (input: typeof round.stop, machine?: { id: string; installationId?: string | null }, running = false, accountId = owner.id) => db.automationRun.create({ data: {
                originKind: 'direct', causeKind: null, accountId, linkedAccountId: accountId,
                workflowAcceptedSnapshotEnvelope: 'unopened private content',
                state: running ? 'running' : 'paused', scheduledAt: new Date(), dueAt: new Date(), workflowCustodyState: 'pending',
                ...(machine ? { claimedByMachineId: machine.id, assignments: { create: { machineId: machine.id, admittedMachineInstallationId: machine.installationId } } } : {}),
                ...(running ? { leaseExpiresAt: new Date(Date.now() + 60_000) } : {}),
                workflowOnStop: { actionId: DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, input },
            } });
            const requestStop = (run: Awaited<ReturnType<typeof pausedRun>>, bearer = ownerToken, includeOnStop = true) => app.inject({
                method: 'POST', url: WORKFLOW_RUN_STORAGE_HTTP_PATH, headers: {
                    authorization: `Bearer ${bearer}`,
                    ...(includeOnStop ? { accept: WORKFLOW_RUN_ON_STOP_HTTP_PROJECTION_V1 } : {}),
                },
                payload: { operation: 'cancel', runId: run.id, expectedRevision: run.revision },
            });
            const stopRun = async (run: Awaited<ReturnType<typeof pausedRun>>) => {
                const stopped = await requestStop(run);
                expect(stopped.statusCode, stopped.body).toBe(200);
                return WorkflowRunCancelResultV1Schema.parse(stopped.json());
            };
            const createMachine = () => db.machine.create({ data: {
                id: randomUUID(), accountId: owner.id, metadata: '{}',
            } });
            const createRoot = (runId: string) => {
                const id = randomUUID();
                return db.workflowRunInvocation.create({ data: {
                    id, runId, sequence: 0n, memberOrdinal: 0n, lifecycle: 'running',
                    contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                        mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: owner.id, runId,
                            recordId: id, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
                        progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'visitor-result', scope: [] },
                            blockKind: 'action', attempt: '0', logicalInvocationRecordId: id, result: 'visitor result' },
                    })),
                } });
            };
            const prepareStartFact = async (run: Pick<Awaited<ReturnType<typeof pausedRun>>, 'id' | 'attempt'>, machine: { id: string }) => {
                const account = await db.account.findUniqueOrThrow({ where: { id: owner.id }, select: automationAccountCurrentnessSelect });
                const accountCurrentness = deriveAutomationAccountCurrentnessWitness(account);
                if (!accountCurrentness) throw new Error('Expected the Run owner’s currentness witness');
                const rootId = (await createRoot(run.id)).id;
                const invocationId = randomUUID();
                const content = (result?: string) => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                    mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: owner.id, runId: run.id,
                        recordId: invocationId, sequence: '1', parentRecordId: rootId, memberOrdinal: '0', attempt: '0' },
                    progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'start-versions', scope: [] },
                        blockKind: 'action', attempt: '0', logicalInvocationRecordId: invocationId, ...(result ? { result } : {}) },
                }));
                await db.workflowRunInvocation.create({ data: { id: invocationId, runId: run.id, sequence: 1n,
                    parentRecordId: rootId, memberOrdinal: 0n, contentEnvelope: content() } });
                const fact = { accountId: owner.id, runId: run.id, machineId: machine.id, parentAttempt: run.attempt,
                    invocationId, invocationAttempt: 0n, expectedContentRevision: 0n, expectedLifecycle: 'pending',
                    lifecycle: 'admitting', contentEnvelope: content('ready'), accountCurrentness } as const;
                const onStop = { actionId: DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, input: round.stop } as const;
                return { fact, content, onStop, rootId };
            };
            const storedVersion = () => db.deploymentVersion.findUniqueOrThrow({ where: { environmentId_key: { environmentId: environment.id, key: scope.key } } });
            const expectRunStopping = async (runId: string) => {
                const readable = await app.inject({ method: 'POST', url: WORKFLOW_RUN_STORAGE_HTTP_PATH,
                    headers: { authorization: `Bearer ${ownerToken}` }, payload: { operation: 'get', runId, projection: 'control' } });
                expect(readable.statusCode, readable.body).toBe(200);
                expect(readable.json()).toMatchObject({ run: { state: 'running' },
                    rootProgress: { index: { lifecycle: 'cancel_requested' } } });
                const root = await db.workflowRunInvocation.findFirstOrThrow({ where: { runId, parentRecordId: null } });
                const envelope = parseWorkflowStoredContentEnvelopeV1(readable.json().rootProgress.contentEnvelope);
                expect(openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', binding: { v: 1, purpose: 'invocation_progress',
                    accountId: owner.id, runId, recordId: root.id, sequence: '0', parentRecordId: null,
                    memberOrdinal: '0', attempt: '0' }, envelope })).toMatchObject({ kind: 'available', content: { result: 'visitor result' } });
            };
            const holdAfterAuthentication = (actionId: string) => {
                const reached = Promise.withResolvers<void>();
                const release = Promise.withResolvers<void>();
                holdEffect = { actionId, hold: () => { reached.resolve(); return release.promise; } };
                return { reached: reached.promise, release: release.resolve };
            };
            if (scenario === 'before_switch' || scenario === 'switch_before_stop') {
                const keys = installationKeyPairFixture();
                const installationId = randomUUID();
                const machine = await db.machine.create({ data: {
                    id: randomUUID(), accountId: owner.id, metadata: '{}',
                    installationId, installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
                } });
                const run = await pausedRun(round.stop, machine, true);
                await createRoot(run.id);
                const target = { kind: 'machine', machineId: machine.id } as const;
                const root = await auth.mintExternalActionExecutionAuthorization({
                    accountId: owner.id, serverIdentityId: serverId, actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
                    authentication: { kind: 'account', tokenEpoch: owner.tokenEpoch }, machineId: machine.id, target,
                    requestId: randomUUID(), requestEnvelopeDigest: 'a'.repeat(43),
                }, { input: {} });
                const { path, body } = bindHomeDomainActionHttpRequestV1(DEPLOYMENT_VERSION_START_ACTION_ID_V1, round.start);
                const sendStart = (runId: string) => app.inject({ method: 'POST', url: path, payload: body as object, headers: {
                    [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token,
                    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: DEPLOYMENT_VERSION_START_ACTION_ID_V1,
                    [EXTERNAL_ACTION_WORKFLOW_RUN_HEADER_V1]: runId,
                    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                        authorizationToken: root.token, effectActionId: DEPLOYMENT_VERSION_START_ACTION_ID_V1, target,
                        installationId, requestId: root.binding.requestId, method: 'POST', path, body, privateKey: keys.secretKey,
                    }),
                } });
                const before = await storedVersion();
                if (scenario === 'switch_before_stop') {
                    const write = pauseSqliteRequest(request => request.model === 'DeploymentVersion'
                        && request.action === 'findUnique' && request.transactionId !== undefined);
                    const started = sendStart(run.id).then(response => response);
                    try {
                        const early = await Promise.race([write.reached, started]);
                        expect(early?.body).toBeUndefined();
                        const entered = Promise.withResolvers<void>();
                        stopEntered = entered.resolve;
                        const stopping = stopRun(run);
                        await entered.promise;
                        write.release();
                        const result = await started;
                        expect(result.statusCode, result.body).toBe(200);
                        expect(result.json()).toMatchObject({ revision: before.revision + 1 });
                        await expect(stopping).resolves.toMatchObject({ intent: 'cancel_requested', onStop: { status: 'confirmed' } });
                        expect((await storedVersion()).revision).toBe(before.revision + 2);
                        expect(await visit('after-concurrent-stop')).toMatchObject({ versionId: original.id });
                        await expectRunStopping(run.id);
                    } finally {
                        stopEntered = undefined;
                        write.restore();
                    }
                    return;
                }
                const foreign = await pausedRun(round.stop, machine, true, other.id);
                for (const runId of [randomUUID(), foreign.id]) {
                    const refused = await sendStart(runId);
                    expect(refused.statusCode, refused.body).toBe(403);
                    expect(refused.json()).toMatchObject({ error: 'credential_scope_denied', authorizationRefusal: 'effect_family' });
                }
                const held = holdAfterAuthentication(DEPLOYMENT_VERSION_START_ACTION_ID_V1);
                const started = sendStart(run.id).then(response => response);
                try {
                    const early = await Promise.race([held.reached, started]);
                    expect(early?.body).toBeUndefined();
                    await expect(stopRun(run)).resolves.toMatchObject({ intent: 'cancel_requested', onStop: {
                        status: 'refused', result: { error: 'deployment_conflict' },
                    } });
                } finally {
                    held.release();
                }
                const refused = await started;
                expect(refused.statusCode, refused.body).toBe(403);
                expect(refused.json()).toMatchObject({ error: 'credential_scope_denied', authorizationRefusal: 'effect_family' });
                expect(await storedVersion()).toEqual(before);
                expect(await visit('after-late-start')).toMatchObject({ versionId: original.id });
                await expectRunStopping(run.id);
                return;
            }
            if (scenario === 'native_guest' || scenario === 'native_guest_step') {
                const keys = installationKeyPairFixture();
                const installationId = randomUUID();
                const machine = await db.machine.create({ data: {
                    id: randomUUID(), accountId: other.id, active: true, lastActiveAt: new Date(),
                    metadata: encodePlainMachineStoredContent({ host: 'shared', platform: 'linux', happyCliVersion: 'test',
                        homeDir: '/home/shared', happyHomeDir: '/home/shared/.happier' }),
                    dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
                    installationId, installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
                    operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] },
                        requesterExecutionIsolation: { protocolVersions: [1] } }, operationProtocolCapabilitiesRevision: 1,
                } });
                expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: other.id, machineId: machine.id,
                    principal: { kind: 'account', accountId: owner.id }, level: 'view', accessClass: 'full' }))).toMatchObject({ kind: 'saved' });
                const present = await auth.createToken(owner.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
                const token = await makeOtherComputerSignIn(app, present, machine.id);
                const run = await pausedRun(round.stop, machine, true);
                await createRoot(run.id);
                const serverHttpBaseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
                const deps = createAccountServerActionDeps({ token, credentials: { token, encryption: null }, machineId: machine.id,
                    serverId, serverIdentityId: serverId, serverHttpBaseUrl, externalActionMachineInstallationId: installationId,
                    externalActionMachineRequestPrivateKey: keys.secretKey });
                const send = (actionId: DeploymentVersionWriteActionIdV1, input: unknown, runId = run.id) =>
                    deps.homeDomainAction!({ actionId, input, context: { surface: 'agent', authority: 'account_automation',
                        runtimeAccountId: owner.id, actionRequestId: randomUUID(), executionRunWorkflowRunId: runId,
                        actionCaller: { kind: 'workflowRun', runId, authorization: {
                            principal: { kind: 'host' }, admittedPermissionCeiling: 'default',
                        } },
                    } });
                const otherSource = await inTx(tx => createProjectSourceInTx(tx, other.id,
                    { serverId, requestKey: randomUUID(), name: 'Installed Account only' }));
                if (!otherSource.ok) throw new Error(otherSource.error);
                const otherEnvironment = await db.deploymentEnvironment.create({ data: {
                    projectSourceId: otherSource.source.id, createdByAccountId: other.id, protection: 'nonProduction', purpose: 'standard',
                    deployerMode: 'managers', contentHeaderVersion: 1, contentBodyVersion: 1, telemetryEventsEnabled: true,
                } });
                const before = await storedVersion();
                if (scenario === 'native_guest_step') {
                    const rule = { id: 'release-share', kind: 'share', off: false, versionId: branches[0]!.id, percent: 10 };
                    const steps = { ruleId: rule.id, versionId: rule.versionId, percents: [10, 50, 100] };
                    const first = await action(DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1, {
                        expectedRevision: before.revision, rules: [rule], steps,
                    });
                    expect(first.statusCode, first.body).toBe(200);
                    const second = await action(DEPLOYMENT_VERSION_MOVE_STEP_ACTION_ID_V1, {
                        expectedRevision: before.revision + 1, direction: 'on',
                    });
                    expect(second.statusCode, second.body).toBe(200);
                    const input = { ...scope, expectedRevision: before.revision + 2, direction: 'back' };
                    expect(await send(DEPLOYMENT_VERSION_MOVE_STEP_ACTION_ID_V1, { ...input, environmentId: otherEnvironment.id }))
                        .toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
                    expect(await send(DEPLOYMENT_VERSION_MOVE_STEP_ACTION_ID_V1, input))
                        .toMatchObject({ revision: input.expectedRevision + 1 });
                    const restored = await storedVersion();
                    expect(restored.serving).toMatchObject({ rules: [rule] });
                    const retry = await pausedRun(round.stop, machine, true);
                    await createRoot(retry.id);
                    for (const expectedRevision of [input.expectedRevision, restored.revision]) {
                        expect(await send(DEPLOYMENT_VERSION_MOVE_STEP_ACTION_ID_V1, { ...input, expectedRevision }, retry.id))
                            .toMatchObject({ ok: false, errorCode: 'deployment_conflict' });
                    }
                    expect(await storedVersion()).toEqual(restored);
                    const notices = await db.artifact.findMany({
                        where: { accountId: { in: [owner.id, other.id] }, kind: deriveArtifactStoredKindV1({ kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1 }) },
                    });
                    const headers = await Promise.all(notices.map(async notice => {
                        const response = await app.inject({ method: 'GET', url: `/v1/artifacts/${notice.id}`, headers: {
                            authorization: `Bearer ${notice.accountId === owner.id ? ownerToken : otherToken}`,
                        } });
                        expect(response.statusCode, response.body).toBe(200);
                        const header = AccountNoticeArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(response.json().header));
                        return { accountId: notice.accountId, header };
                    }));
                    expect(headers.filter(({ header }) => header.source.kind === 'host' && header.source.topic === 'deployment_version_result' && header.source.warning === 'stepGuardRestored')).toMatchObject([{
                        accountId: owner.id,
                        header: { title: 'A step went back because a number got worse' },
                    }]);
                    return;
                }
                const started = await send(DEPLOYMENT_VERSION_START_ACTION_ID_V1, round.start);
                expect(started, JSON.stringify(started)).toMatchObject({ revision: before.revision + 1 });
                const active = await storedVersion();
                expect(active.revision).toBe(before.revision + 1);
                expect(active.serving).toMatchObject({ test: { state: 'running' } });
                const denied = await send(DEPLOYMENT_VERSION_START_ACTION_ID_V1, { ...round.start, environmentId: otherEnvironment.id });
                expect(denied, JSON.stringify(denied)).toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
                expect(await db.deploymentVersion.count({ where: { environmentId: otherEnvironment.id } })).toBe(0);
                const held = holdAfterAuthentication(DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1);
                const keeping = send(DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, { ...scope, expectedRevision: active.revision + 1, versionId: branches[0]!.id });
                let stoppedRow: Awaited<ReturnType<typeof storedVersion>>;
                try {
                    const early = await Promise.race([held.reached, keeping]);
                    expect(early, JSON.stringify(early)).toBeUndefined();
                    await expect(stopRun(run)).resolves.toMatchObject({ intent: 'cancel_requested', onStop: { status: 'confirmed' } });
                    stoppedRow = await storedVersion();
                    expect(stoppedRow.revision).toBe(active.revision + 1);
                } finally {
                    held.release();
                }
                await expect(keeping).resolves.toMatchObject({ ok: false, errorCode: 'credential_scope_denied',
                    details: { authorizationRefusal: 'effect_family' },
                    failureCause: { phase: 'home.authorization.effect_family', errorCode: 'credential_scope_denied', httpStatus: 403 } });
                expect(await storedVersion()).toEqual(stoppedRow);
                expect(await visit('after-guest-stop')).toMatchObject({ versionId: original.id });
                await expectRunStopping(run.id);
                return;
            }
            if (scenario === 'own_machine' || scenario === 'foreign_machine' || scenario === 'paused_keep') {
                const machine = await db.machine.create({ data: {
                    id: randomUUID(), accountId: scenario === 'foreign_machine' ? other.id : owner.id, metadata: '{}',
                } });
                const run = await db.automationRun.create({ data: {
                    originKind: 'direct', causeKind: null, accountId: owner.id, linkedAccountId: owner.id,
                    workflowAcceptedSnapshotEnvelope: 'unopened private content', claimedByMachineId: machine.id,
                    state: 'running', scheduledAt: new Date(), dueAt: new Date(), workflowCustodyState: 'pending',
                    leaseExpiresAt: new Date(Date.now() + 60_000),
                    assignments: { create: { machineId: machine.id } },
                } });
                const { fact, content, onStop } = await prepareStartFact(run, machine);
                if (scenario === 'foreign_machine') {
                    await expect(commitWorkflowInvocationFact({ ...fact, onStop }))
                        .rejects.toMatchObject({ code: 'run_access_denied' });
                    await commitWorkflowInvocationFact(fact);
                } else {
                    const admitted = await commitWorkflowInvocationFact({ ...fact, onStop });
                    expect(admitted.parentRevision).toBe(run.revision + 1);
                }
                const retained = await db.automationRun.findUniqueOrThrow({ where: { id: run.id }, select: { workflowOnStop: true } });
                expect(retained.workflowOnStop).toEqual(scenario === 'foreign_machine' ? null : onStop);
                const started = await action(DEPLOYMENT_VERSION_START_ACTION_ID_V1, round.start);
                expect(started.statusCode, started.body).toBe(200);
                expect((await list()).serving?.test).toMatchObject({ state: 'running', allocationRevision: round.stop.allocationRevision });
                if (scenario === 'paused_keep') {
                    const active = DeploymentVersionWriteResultV1Schema.parse(started.json());
                    const keep = await action(DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1,
                        { expectedRevision: active.revision, versionId: branches[0]!.id });
                    expect(keep.statusCode, keep.body).toBe(200);
                    const beforePause = await db.automationRun.findUniqueOrThrow({ where: { id: run.id } });
                    const paused = await app.inject({ method: 'POST', url: WORKFLOW_RUN_STORAGE_HTTP_PATH,
                        headers: { authorization: `Bearer ${ownerToken}` }, payload: {
                            operation: 'pause', runId: run.id, expectedRevision: beforePause.revision,
                        } });
                    expect(paused.statusCode, paused.body).toBe(200);
                    expect(paused.json()).toMatchObject({ run: { state: 'pause_requested' } });
                    await expect(commitWorkflowInvocationFact({ ...fact, expectedContentRevision: 1n, expectedLifecycle: 'admitting',
                        lifecycle: 'completed', contentEnvelope: content('kept'), onStop: null,
                    })).resolves.toMatchObject({ lifecycle: 'completed' });
                    expect((await db.automationRun.findUniqueOrThrow({ where: { id: run.id } })).workflowOnStop).toBeNull();
                    expect(await visit('after-paused-keep')).toMatchObject({ versionId: branches[0]!.id });
                }
                return;
            }
            const terminalRun = await (async () => {
                if (scenario !== 'failed' && scenario !== 'reclaimed_failure') return;
                const machine = await createMachine();
                const runId = randomUUID();
                const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
                    definition: { version: 1, inputs: [], defaults: {}, blocks: [
                        { kind: 'wait', id: 'answer', document: { text: 'Which version?', references: [], attachments: [] },
                            result: { kind: 'text' } },
                    ] },
                    context: { source: { kind: 'inline' }, inputs: {}, machineId: machine.id, executionTarget: { kind: 'session' },
                        workspaceTarget: { project: { machineId: machine.id, directory: '/repo', checkoutRootPath: '/repo' } },
                        authorization: { principal: { kind: 'host' } } },
                });
                const run = await db.automationRun.create({ data: {
                    id: runId, originKind: 'direct', causeKind: null, accountId: owner.id, linkedAccountId: owner.id,
                    workflowAcceptedSnapshotEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                        mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: owner.id, runId }, acceptedSnapshot,
                    })),
                    claimedByMachineId: machine.id, assignments: { create: { machineId: machine.id } },
                    state: 'running', scheduledAt: new Date(), dueAt: new Date(), workflowCustodyState: 'pending',
                    leaseExpiresAt: new Date(Date.now() + 60_000),
                } });
                const { fact, onStop, rootId } = await prepareStartFact(run, machine);
                await commitWorkflowInvocationFact({ ...fact, onStop });
                const active = await db.automationRun.findUniqueOrThrow({ where: { id: run.id } });
                expect(active.workflowOnStop).toEqual(onStop);
                return { active, machine, rootId, accountCurrentness: fact.accountCurrentness };
            })();
            const neverStarted = await action(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, round.stop);
            expect(neverStarted.json()).toMatchObject({ error: 'deployment_conflict' });
            expect((await list()).revision).toBe(round.start.expectedRevision);

            // Team authentication is the subject of this case; it needs no Analytics entitlement.
            const { counted, ...uncountedStart } = round.start;
            const started = await action(DEPLOYMENT_VERSION_START_ACTION_ID_V1,
                team ? uncountedStart : { ...uncountedStart, counted });
            expect(started.statusCode, started.body).toBe(200);
            const running = DeploymentVersionWriteResultV1Schema.parse(started.json());
            expect(running).toMatchObject({ round: 1, allocationRevision: round.stop.allocationRevision });
            const { endsAtMs, readingAt } = running;
            if (endsAtMs === undefined || readingAt === undefined) throw new Error('Expected the dates from the first switch');
            expect((await list()).serving?.test).toMatchObject({ endsAtMs });
            const people = await Promise.all(Array.from({ length: 20 }, async (_, index) => {
                const id = `enrolled-${index}`;
                const selected = await visit(id);
                return { id, versionId: selected?.versionId, assignment: selected?.assignment };
            }));
            const returning = people.find(person => person.versionId && person.versionId !== original.id);
            if (!returning) throw new Error('Expected a returning visitor assigned to a branch');
            const refused = await action(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, round.stop, otherToken);
            expect(refused.json()).toMatchObject({ error: 'deployment_access_denied' });
            expect((await list()).revision).toBe(running.revision);

            if (automatic) {
                // Use the real Workflow admission record on a computer that is now offline.
                const machine = await createMachine();
                const run = await db.automationRun.create({ data: {
                    originKind: 'direct', causeKind: null, accountId: owner.id, linkedAccountId: owner.id,
                    workflowAcceptedSnapshotEnvelope: 'unopened private content',
                    claimedByMachineId: machine.id, assignments: { create: { machineId: machine.id } },
                    state: 'running', scheduledAt: new Date(), dueAt: new Date(), workflowCustodyState: 'pending',
                    workflowHasCleanup: true, leaseExpiresAt: new Date(now + 60_000),
                } });
                const { fact, onStop } = await prepareStartFact(run, machine);
                await commitWorkflowInvocationFact({ ...fact, onStop });
                const active = await db.automationRun.findUniqueOrThrow({ where: { id: run.id } });
                expect(active.workflowOnStop).toEqual(onStop);

                const pins = returning.assignment ? [returning.assignment] : [];
                expect(await visit(returning.id, pins)).toMatchObject({ versionId: returning.versionId });
                vi.useFakeTimers({ toFake: ['Date'] });
                vi.setSystemTime(timing.resultOnMs);
                expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
                const workerId = randomUUID();
                const claim = await claimNextCloudAutomationRun({ workerId });
                if (claim?.jobKind !== DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND) throw new Error('Expected the automatic close');
                expect(claim).toMatchObject({ requesterAccountId: owner.id, target: { environmentId: environment.id, key: scope.key,
                    allocationRevision: round.stop.allocationRevision, intent: { kind: 'close' } } });
                expect(await startCloudAutomationRun({ workerId, runId: claim.runId, attempt: claim.attempt })).toBe(true);
                await db.machine.update({ where: { id: machine.id }, data: { active: false, lastActiveAt: new Date(now - day) } });

                const order = new AsyncLocalStorage<'close' | 'stop'>();
                const closeReady = Promise.withResolvers<void>();
                const releaseClose = Promise.withResolvers<void>();
                let stopReading = false;
                const releaseReading = Promise.withResolvers<void>();
                // ClickHouse is outside Home. Supply strong evidence for B and hold both readers independently.
                vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
                    expect(url.host).toBe('clickhouse.test:8123');
                    const sql = String(url.searchParams.get('query') ?? init.body);
                    if (/^(CREATE|ALTER) TABLE/.test(sql)) return new Response('');
                    if (!sql.includes('ARRAY JOIN JSONExtractArrayRaw(version_context)')) throw new Error('Unexpected Analytics query');
                    const body = [original.id, ...branches.map(branch => branch.id)].map((version, index) => {
                        const assigned = index === 0 ? 20_000 : 10_000;
                        const conversions = index === 2 ? 9_000 : assigned / 10;
                        return JSON.stringify({ at: Math.floor(now / day) * day, version, assigned, displayed: assigned,
                            couldntShow: 0, waiting: 0, n0: assigned, sum0: conversions, sq0: conversions, missing0: 0 });
                    }).join('\n');
                    if (order.getStore() === 'close') {
                        closeReady.resolve();
                        await releaseClose.promise;
                    } else {
                        stopReading = true;
                        await releaseReading.promise;
                    }
                    return new Response(body);
                });
                let serializationFailure = false;
                const restore = observeSqliteRequests({ before: request => {
                    if (scenario !== 'automatic_stop' || order.getStore() !== 'stop' || serializationFailure
                        || request.model !== 'DeploymentVersion' || request.action !== 'updateMany') return;
                    serializationFailure = true;
                    // Reject the first serving write at Prisma's external database boundary.
                    throw new prismaRuntime.PrismaClientKnownRequestError('Transaction write conflict', {
                        code: 'P2034', clientVersion: 'fixture',
                    });
                } });
                const closing = order.run('close', () => createHostedDeploymentVersionCloser(process.env)(claim, {
                    workerId, signal: new AbortController().signal,
                }));
                let stopping: ReturnType<typeof stopRun> | undefined;
                try {
                    await Promise.race([closeReady.promise, closing.then(() => { throw new Error('Close did not reach Analytics'); })]);
                    if (scenario === 'automatic_stop') {
                        stopping = order.run('stop', () => stopRun(active));
                        await expect(stopping).resolves.toMatchObject({
                            run: { state: 'cancelled', availability: { cancel: false } }, onStop: { status: 'confirmed' },
                        });
                        expect(serializationFailure).toBe(true);
                        expect(await storedVersion()).toMatchObject({ serving: { test: { state: 'stopped' } }, countedResults: null });
                    }
                    releaseClose.resolve();
                    await closing;
                    if (scenario === 'automatic_keep_before_stop') {
                        await expect(stopRun(active)).resolves.toMatchObject({
                            run: { state: 'cancelled', availability: { cancel: false } },
                            onStop: { status: 'refused', result: { ok: false, error: 'deployment_invalid' } },
                        });
                    }
                    const expected = scenario === 'automatic_stop' ? original.id : branches[1]!.id;
                    expect(await visit('after-automatic-close')).toMatchObject({ versionId: expected });
                    expect(await visit(returning.id, pins)).toMatchObject({ versionId: expected });
                    if (scenario === 'automatic_stop') {
                        await vi.waitFor(() => expect(stopReading).toBe(true));
                        // A second allocation can record an empty round while the first is still reading Analytics.
                        const nextTiming = planWorkflowVisitorTimingV1({ roundDays: 1, readingAfterDays: 1, endsAtMs: timing.endsAtMs }, Date.now());
                        if (!nextTiming.ok) throw new Error(nextTiming.reason);
                        const next = await action(DEPLOYMENT_VERSION_START_ACTION_ID_V1, {
                            ...round.start, expectedRevision: (await list()).revision,
                            newVisitorsUntilMs: nextTiming.newVisitorsUntilMs, resultOnMs: nextTiming.resultOnMs,
                        });
                        expect(next.statusCode, next.body).toBe(200);
                        const second = DeploymentVersionWriteResultV1Schema.parse(next.json());
                        const endSecond = await action(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, {
                            ...round.stop, expectedRevision: second.revision, allocationRevision: second.allocationRevision,
                        });
                        expect(endSecond.statusCode, endSecond.body).toBe(200);
                        const secondResult = { choice: { kind: 'record' }, result: {
                            allocationRevision: second.allocationRevision, round: 2,
                        } };
                        expect((await list()).countedResults).toMatchObject([secondResult]);
                        releaseReading.resolve();
                        const result = { choice: { kind: 'record' }, result: {
                            testId: running.testId, allocationRevision: round.stop.allocationRevision, round: 1,
                            versions: expect.arrayContaining([expect.objectContaining({ version: original.id, assigned: 20_000 })]),
                        } };
                        await vi.waitFor(async () => expect((await list()).countedResults).toMatchObject([result, secondResult]));
                        const terminal = await db.automationRun.findUniqueOrThrow({ where: { id: run.id } });
                        expect((await requestStop(terminal, ownerToken, true)).statusCode).toBe(409);
                        expect((await list()).countedResults).toMatchObject([result, secondResult]);
                    }
                } finally {
                    releaseReading.resolve();
                    releaseClose.resolve();
                    restore();
                    await Promise.allSettled([closing, stopping]);
                }
                return;
            }

            // The Analytics store is outside Home. No visits produced events in this fixture.
            vi.stubGlobal('fetch', async (url: URL) => {
                expect(url.host).toBe('clickhouse.test:8123');
                return new Response('');
            });
            if (terminalRun) {
                const { active, machine, rootId, accountCurrentness } = terminalRun;
                let current = active;
                if (scenario === 'reclaimed_failure') {
                    vi.useFakeTimers({ toFake: ['Date'] });
                    vi.setSystemTime(new Date(active.leaseExpiresAt!.getTime() + 1));
                    const reclaimed = await claimAutomationRun({ accountId: owner.id, machineId: machine.id,
                        leaseDurationMs: 60_000, scope: 'workflow' });
                    expect(reclaimed.run).toMatchObject({ id: active.id, attempt: active.attempt + 1 });
                    current = await db.automationRun.findUniqueOrThrow({ where: { id: active.id } });
                    expect(current.workflowOnStop).toMatchObject({ input: round.stop });
                }
                const cookies = returning.assignment ? [returning.assignment] : [];
                expect(await visit(returning.id, cookies)).toMatchObject({ versionId: returning.versionId });
                const fail = () => transitionWorkflowRun({ accountId: owner.id, accountCurrentness,
                    runId: current.id, machineId: machine.id, parentAttempt: current.attempt,
                    expectedRevision: current.revision, state: 'failed', errorCode: 'measurement_failed',
                    checkpointEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
                        mode: 'plain', binding: { v: 1, purpose: 'checkpoint', accountId: owner.id, runId: current.id },
                        checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: rootId, nextSequence: '2',
                            frontier: { nextBlockOrdinal: 1, paused: false } },
                    })),
                });
                if (scenario === 'failed') {
                    await expect(fail()).resolves.toMatchObject({ state: 'failed', availability: { cancel: false } });
                } else {
                    const unavailable = observeSqliteRequests({ before: request => {
                        if (request.model === 'DeploymentVersion' && request.action === 'updateMany') throw new Error('Deployment write unavailable');
                    } });
                    try {
                        await expect(fail()).resolves.toMatchObject({ state: 'failed', availability: { cancel: true } });
                    } finally {
                        unavailable();
                    }
                    const failed = await db.automationRun.findUniqueOrThrow({ where: { id: active.id } });
                    expect(failed.workflowOnStop).toMatchObject({ input: round.stop });
                    expect(await visit(returning.id, cookies)).toMatchObject({ versionId: returning.versionId });
                    await expect(stopRun(failed)).resolves.toMatchObject({
                        run: { state: 'failed', availability: { cancel: false } }, onStop: { status: 'confirmed' },
                    });
                }
                expect(await visit(returning.id, cookies)).toMatchObject({ versionId: original.id });
                expect((await db.automationRun.findUniqueOrThrow({ where: { id: active.id } })).workflowOnStop).toBeNull();
                return;
            }
            const run = await pausedRun(round.stop);
            if (scenario === 'legacy_cancel') {
                const capability = await app.inject({ method: 'GET', url: WORKFLOW_RUN_FILM_CAPABILITY_HTTP_PATH });
                expect(capability.json()).toMatchObject({ workflowRunFilm: 1, workflowRunOnStop: 1 });
                const stopped = await requestStop(run, ownerToken, false);
                expect(stopped.statusCode, stopped.body).toBe(200);
                expect(WorkflowRunControlResultV1Schema.parse(stopped.json())).toMatchObject({ intent: 'cancelled' });
                expect(await visit(returning.id)).toMatchObject({ versionId: original.id });
                return;
            }
            if (team) {
                await db.team.update({ where: { id: team.id }, data: {
                    authenticationPolicy: { v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }] },
                } });
                await expect(stopRun(run)).resolves.toMatchObject({
                    run: { state: 'cancelled', availability: { cancel: true } }, onStop: { status: 'unconfirmed', result: { ok: false, error: 'deployment_access_denied' } },
                });
                const signIn = await db.accountSignIn.create({ data: { accountId: owner.id, kind: 'account', method: 'qr' } });
                ownerToken = await auth.createToken(owner.id, undefined, {
                    kind: 'account', authority: 'present_user', signIn: { existing: signIn.id },
                    authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }],
                });
                expect((await list()).serving?.test).toMatchObject({ state: 'running', allocationRevision: round.stop.allocationRevision });
                const latest = await db.automationRun.findUniqueOrThrow({ where: { id: run.id } });
                await expect(stopRun(latest)).resolves.toMatchObject({
                    run: { availability: { cancel: false } }, onStop: { status: 'confirmed' },
                });
                expect(await visit('after-team-stop')).toMatchObject({ versionId: original.id });
                return;
            }
            if (scenario === 'machine_loss') {
                const machine = await createMachine();
                const waiting = await pausedRun(round.stop, machine);
                await expect(inTx(tx => revokeMachineInTx(tx, { accountId: owner.id, machineId: machine.id })))
                    .resolves.toMatchObject({ ok: true });
                const latest = await db.automationRun.findUniqueOrThrow({ where: { id: waiting.id } });
                expect(latest).toMatchObject({ state: 'cancelled', workflowOnStop: { input: round.stop } });
                expect((await list()).revision).toBe(running.revision);
                await expect(stopRun(latest)).resolves.toMatchObject({ onStop: { status: 'confirmed' } });
                expect(await visit('after-machine-loss-stop')).toMatchObject({ versionId: original.id });
                return;
            }
            if (scenario === 'write_failed_after_update') {
                // A failed history insert must roll back the preceding serving write and leave Stop available.
                await db.$executeRawUnsafe(`CREATE TRIGGER fixture_history_unavailable BEFORE INSERT ON "DeploymentVersionHistory"
                    BEGIN SELECT RAISE(ABORT, 'fixture history unavailable'); END`);
                try {
                    await expect(stopRun(run)).resolves.toMatchObject({
                        run: { state: 'cancelled', availability: { cancel: true } }, onStop: { status: 'unconfirmed' },
                    });
                    expect((await list()).revision).toBe(running.revision);
                    expect(await visit(returning.id)).toMatchObject({ versionId: returning.versionId });
                } finally {
                    await db.$executeRawUnsafe('DROP TRIGGER fixture_history_unavailable');
                }
                await expect(stopRun(run)).resolves.toMatchObject({ onStop: { status: 'confirmed' } });
                expect(await visit(returning.id)).toMatchObject({ versionId: original.id });
                return;
            }
            if (scenario === 'retry_stop') {
                const unavailable = observeSqliteRequests({ before: request => {
                    if (request.model === 'DeploymentVersion' && request.action === 'updateMany') {
                        throw new Error('Fixture deployment write unavailable');
                    }
                } });
                try {
                    await expect(stopRun(run)).resolves.toMatchObject({
                        run: { state: 'cancelled', availability: { cancel: true } }, onStop: { status: 'unconfirmed' },
                    });
                    expect((await list()).revision).toBe(running.revision);
                } finally {
                    unavailable();
                }
                await app.close();
                app = await openHome();
                const reopened = await app.inject({ method: 'POST', url: WORKFLOW_RUN_STORAGE_HTTP_PATH,
                    headers: { authorization: `Bearer ${ownerToken}` }, payload: { operation: 'wait', runId: run.id } });
                expect(reopened.statusCode, reopened.body).toBe(200);
                expect(reopened.json()).toMatchObject({ run: { state: 'cancelled', availability: { cancel: true } } });
                // An App that already holds the ended Run takes this answer only when it is newer.
                const held = reopened.json().run.revision;
                const confirmed = await stopRun(run);
                expect(confirmed).toMatchObject({
                    run: { state: 'cancelled', availability: { cancel: false } }, onStop: { status: 'confirmed' },
                });
                if (!('run' in confirmed)) throw new Error('Expected the owner’s answer with the Run');
                expect(confirmed.run.revision).toBeGreaterThan(held);
                expect((await list()).revision).toBe(running.revision + 1);
                const retained = await db.automationRun.findUniqueOrThrow({ where: { id: run.id }, select: { workflowOnStop: true } });
                expect(retained.workflowOnStop).toBeNull();
                expect((await requestStop(run)).json()).toMatchObject({ error: 'currentness_conflict' });
                const replay = await action(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, round.stop);
                expect(replay.statusCode, replay.body).toBe(200);
                expect((await list()).revision).toBe(running.revision + 1);
                return;
            }
            if (scenario === 'keep') {
                const keep = await action(DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1,
                    { expectedRevision: running.revision, versionId: branches[0]!.id });
                expect(keep.statusCode, keep.body).toBe(200);
                expect((await list()).revision).toBe(running.revision + 1);
                const duplicate = await action(DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1,
                    { expectedRevision: running.revision, versionId: branches[0]!.id });
                expect(duplicate.json()).toMatchObject({ error: 'deployment_conflict' });
                await expect(stopRun(run)).resolves.toMatchObject({ onStop: {
                    status: 'refused', result: { error: 'deployment_invalid' },
                } });
                expect((await list()).revision).toBe(running.revision + 1);
                expect(await visit('after-keep')).toMatchObject({ versionId: branches[0]!.id });
                return;
            }
            const closeReading = async () => {
                const { runAutomationScheduleWorkerPass } = await import('../automations/automationScheduleWorker');
                const { claimNextCloudAutomationRun, startCloudAutomationRun } = await import('../automations/automationCloudClaimService');
                const { createHostedDeploymentVersionCloser } = await import('../deployments/deploymentVersionCloseService');
                const workerId = 'visitor-counted-reading';
                expect((await runAutomationScheduleWorkerPass({ now: new Date() })).failed).toBe(false);
                let closed = false;
                for (let claim = await claimNextCloudAutomationRun({ workerId }); claim; claim = await claimNextCloudAutomationRun({ workerId })) {
                    if (claim.jobKind !== 'deployment_version_effect') throw new Error('Expected the counted test occurrence');
                    expect(await startCloudAutomationRun({ runId: claim.runId, attempt: claim.attempt, workerId })).toBe(true);
                    await createHostedDeploymentVersionCloser(process.env)(claim, { workerId, signal: new AbortController().signal });
                    closed = true;
                }
                expect(closed).toBe(true);
                const row = await list();
                expect(row.countedResults).toEqual(expect.arrayContaining([expect.objectContaining({
                    result: expect.objectContaining({ round: 1 }),
                })]));
                return row;
            };
            if (scenario === 'before_deadline' || scenario === 'after_deadline' || scenario === 'go_back') {
                const timely = scenario !== 'after_deadline';
                vi.useFakeTimers({ toFake: ['Date'] });
                vi.setSystemTime(Date.parse(readingAt) + 1);
                const row = await closeReading();
                const context = { nowMs: Date.now(), runId: run.id };
                const reading = await executeWorkflowVisitorPhaseV1({
                    phase: 'visitor_read', address, list: { items: [row] },
                    started: { ...running, testId: running.testId!, round: running.round!, allocationRevision: running.allocationRevision! },
                    baselineVersionId: original.id, endsAtMs, comparison,
                }, context);
                if (!('state' in reading) || reading.state !== 'settled' || !('split' in reading)) throw new Error('Expected the closed visitor reading');
                const versions = branches.map(branch => ({ ...branch, share: 25 }));
                const question = await executeWorkflowVisitorPhaseV1({
                    phase: 'visitor_question', address, winner: 'person', nextRound: 'ask',
                    endsAtMs, versions, baselineVersionId: original.id, revision: reading.revision,
                }, context);
                expect(question).toMatchObject({ askWinner: true, askNext: false,
                    eligibleVersions: [original.id, ...branches.map(branch => branch.id)] });
                if (!('eligibleVersions' in question)) throw new Error('Expected the issued visitor question');

                const invocationId = randomUUID();
                const rootId = randomUUID();
                const binding = { v: 1, purpose: 'invocation_progress', accountId: owner.id, runId: run.id,
                    recordId: invocationId, sequence: '1', parentRecordId: rootId, memberOrdinal: '0', attempt: '0' } as const;
                const answer: { choice: 'go_back' } | { choice: 'keep'; versionId: string } = scenario === 'go_back'
                    ? { choice: 'go_back' } : { choice: 'keep', versionId: branches[0]!.id };
                const progress = (result?: typeof answer) => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                    mode: 'plain', binding,
                    progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'visitor-answer', scope: [] },
                        blockKind: 'wait', attempt: '0', logicalInvocationRecordId: invocationId,
                        ...(result ? { result, review: { decision: { kind: 'use_result', requestedFromContentRevision: '1' } } } : {}) },
                }));
                await db.automationRun.update({ where: { id: run.id }, data: { state: 'waiting_for_review' } });
                await db.workflowRunInvocation.create({ data: { id: invocationId, runId: run.id, sequence: 1n,
                    parentRecordId: rootId, memberOrdinal: 0n, contentRevision: 1n, lifecycle: 'waiting_for_review',
                    waitEndsAt: new Date(endsAtMs), contentEnvelope: progress() } });
                const account = await db.account.findUniqueOrThrow({ where: { id: owner.id }, select: automationAccountCurrentnessSelect });
                const accountCurrentness = deriveAutomationAccountCurrentnessWitness(account);
                if (!accountCurrentness) throw new Error('Expected the Run owner’s currentness witness');
                const storage = (payload: object) => app.inject({ method: 'POST', url: WORKFLOW_RUN_STORAGE_HTTP_PATH,
                    headers: { authorization: `Bearer ${ownerToken}` }, payload: { runId: run.id, invocationId, ...payload } });
                const publishAnswer = () => storage({ operation: 'invocations.complete_review', mode: 'use_result',
                    invocationAttempt: '0', expectedContentRevision: '1', accountCurrentness, contentEnvelope: progress(answer) });

                await app.close();
                app = await openHome();
                vi.setSystemTime(endsAtMs + (timely ? -1 : 1));
                const answered = await publishAnswer();
                if (timely) expect(answered.statusCode, answered.body).toBe(200);
                else expect(answered.json()).toMatchObject({ error: 'ineligible_state' });
                expect((await publishAnswer()).json()).toMatchObject({ error: 'currentness_conflict' });
                if (scenario !== 'go_back') vi.setSystemTime(endsAtMs + 2);
                const read = await storage({ operation: 'invocations.get' });
                expect(read.statusCode, read.body).toBe(200);
                expect(read.json().invocation.index.lifecycle).toBe(timely ? 'completed' : 'skipped');
                const retained = openWorkflowProgressStoredEnvelopeV1({
                    mode: 'plain', binding, envelope: parseWorkflowStoredContentEnvelopeV1(read.json().invocation.contentEnvelope),
                });
                if (retained.kind !== 'available') throw new Error('Expected the retained visitor answer');
                expect(retained.content.result).toEqual(timely ? answer : undefined);
                const decision = await executeWorkflowVisitorPhaseV1(WorkflowVisitorDecisionInputV1Schema.parse({
                    phase: 'visitor_decision', address, revision: row.revision,
                    question: { askWinner: question.askWinner, askNext: question.askNext, eligibleVersions: question.eligibleVersions },
                    explicitAnswer: retained.content.result, split: reading.split,
                }), { ...context, nowMs: Date.now() });
                if (answer.choice === 'go_back') {
                    expect(decision).toMatchObject({ show: false });
                    const stop = 'stop' in decision ? decision.stop : undefined;
                    expect(stop).toBeDefined();
                    const restored = await action(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, DeploymentVersionStopInputV1Schema.parse(stop));
                    expect(restored.statusCode, restored.body).toBe(200);
                    expect((await list()).revision).toBe(row.revision + 1);
                    expect(await visit(returning.id, returning.assignment ? [returning.assignment] : [])).toMatchObject({ versionId: original.id });
                    await app.close();
                    app = await openHome();
                    const replay = await action(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, DeploymentVersionStopInputV1Schema.parse(stop));
                    expect(replay.statusCode, replay.body).toBe(200);
                    expect((await list()).revision).toBe(row.revision + 1);
                    return;
                }
                if ('keep' in decision && decision.keep && 'environmentId' in decision.keep) {
                    const kept = await action(DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, decision.keep);
                    expect(kept.statusCode, kept.body).toBe(200);
                }
                expect((await list()).revision).toBe(row.revision + (timely ? 1 : 0));
                expect(await visit('after-deadline')).toMatchObject({ versionId: timely ? answer.versionId : original.id });
                return;
            }
            if (scenario === 'newer_split') {
                await app.close();
                app = await openHome();
                expect((await list()).revision).toBe(running.revision);
                expect(await visit(returning.id, returning.assignment ? [returning.assignment] : [])).toMatchObject({ versionId: returning.versionId });
                vi.useFakeTimers({ toFake: ['Date'] });
                vi.setSystemTime(timing.resultOnMs + 1);
                const row = await closeReading();
                expect(await visit(returning.id, returning.assignment ? [returning.assignment] : [])).toMatchObject({ versionId: returning.versionId });
                expect(await visit('new-between-rounds')).toMatchObject({ versionId: original.id });
                const nextTiming = planWorkflowVisitorTimingV1({ roundDays: 1, readingAfterDays: 1, endsAtMs: timing.endsAtMs }, Date.now());
                if (!nextTiming.ok) throw new Error(nextTiming.reason);
                const nextInput = { ...round.start, expectedRevision: row.revision, newVisitorsUntilMs: nextTiming.newVisitorsUntilMs,
                    resultOnMs: nextTiming.resultOnMs };
                const next = await action(DEPLOYMENT_VERSION_START_ACTION_ID_V1, nextInput);
                expect(next.statusCode, next.body).toBe(200);
                const acknowledgement = DeploymentVersionWriteResultV1Schema.parse(next.json());
                expect(acknowledgement).toMatchObject({ testId: running.testId, round: 2 });
                await expect(stopRun(run)).resolves.toMatchObject({ onStop: {
                    status: 'refused', result: { error: 'deployment_conflict',
                        details: { reason: 'deployment_version_allocation_changed' } },
                } });
                expect((await list()).revision).toBe(acknowledgement.revision);
                expect((await list()).serving?.test).toMatchObject({ round: 2, state: 'running' });
                return;
            }
            const unowned = await requestStop(run, otherToken);
            expect(unowned.statusCode, unowned.body).toBe(404);
            expect(unowned.json()).toMatchObject({ error: 'run_not_found' });
            expect((await list()).revision).toBe(running.revision);
            await expect(stopRun(run))
                .resolves.toMatchObject({ onStop: { actionId: DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, status: 'confirmed' } });
            expect(await visit(returning.id, returning.assignment ? [returning.assignment] : [])).toMatchObject({ versionId: original.id });
            expect(await visit('new-after-stop')).toMatchObject({ versionId: original.id });
            const stoppedRevision = (await list()).revision;
            const again = await action(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, round.stop);
            expect(again.statusCode, again.body).toBe(200);
            expect(DeploymentVersionWriteResultV1Schema.parse(again.json()).revision).toBe(stoppedRevision);
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(timing.resultOnMs + 1);
            await withAuthenticatedTestApp(registerDeploymentRoutes, async reopened => {
                const bound = bindHomeDomainActionHttpRequestV1(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1,
                    { serverId, projectSourceId, includeCountedDetails: true });
                const read = await reopened.inject({ method: 'POST', url: bound.path,
                    headers: { authorization: `Bearer ${ownerToken}` }, payload: bound.body as object });
                expect(read.statusCode, read.body).toBe(200);
                const row = DeploymentVersionListResultV1Schema.parse(read.json()).items.find(entry =>
                    entry.mayChange && entry.environmentId === scope.environmentId && entry.key === scope.key);
                if (!row?.mayChange || running.testId === undefined || running.round === undefined
                    || running.allocationRevision === undefined) throw new Error('Missing allocation');
                expect(row.countedClosePending ?? false).toBe(false);
                expect(row.revision).toBe(stoppedRevision);
                expect(row.serving?.rules[0]?.versionId).toBe(original.id);
            }, { authentication: 'real' });
        } finally {
            await app.close();
        }
    });
});
