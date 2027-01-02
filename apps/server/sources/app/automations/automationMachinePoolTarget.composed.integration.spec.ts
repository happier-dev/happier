import { randomUUID } from 'node:crypto';
import { installationXWingPublicKeyFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import tweetnacl from 'tweetnacl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { readMachinePresetRecipientCensus } from '@/app/machines/managed/machinePresetService';
import { readStoredPresetLaunch, storeOpaquePresetLaunch } from '@/app/machines/managed/managedMachineProjection';
import { MANAGED_FINITE_WAKE_RPC_METHOD, ManagedFiniteWakeRequestV1Schema } from '@happier-dev/protocol/machines/managed/managedPolicyV1';
import { admitManagedControl, admitManagedPolicy, reportManagedIntent, submitManagedIntent } from '@/app/machines/managed/managedMutations';
import { ManagedMachineNativeRefusal } from '@happier-dev/cli-common/machines/managed/controllerErrors';
import { createExternalActionDaemonDispatchResponseV1, ExternalActionDaemonDispatchRequestSchema, prepareExternalActionResponseEnvelopeV1 } from '@happier-dev/protocol/actions';
import { createExternalActionDaemonDispatcher, EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1 } from '@/app/api/socket/externalActionDispatcher';
import { publishSocketRoomJoin } from '@/app/api/socket/socketRoomDiscovery';
import { forwardRpcCall } from '@/app/api/socket/rpc/forwardRpcCall';
import { ExternalActionExecutionAuthorizationV1Schema, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { auth } from '@/app/auth/auth';
import { currentAccountStoredContentCompatibilityHeaders, qualifyCurrentAccountStoredContentSocket } from '@/app/api/testkit/accountStoredContentCompatibility';
import { createSocketRoomDiscoveryHarness } from '@/app/api/testkit/socketHarness';
import { createSessionMachineAccessKeyInTx } from '@/app/accessKeys/sessionMachineAccessKeyMutations';
import { recordMachineDisconnect, stopLocalMachinePresenceTimeout } from '@/app/presence/timeout';
import { MANAGED_RETENTION_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { machinePoolActionEndpointPathV1, openMachinePoolActionOutputV1 } from '@happier-dev/protocol/machines/pools/actionsV1';
import { AutomationTriggerIdSchema, MACHINE_PLAIN_DATA_KEY_MARKER, decodeBase64, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { projectAutomationSessionLifecycleStructuralTrigger, type AutomationSessionLifecycleTrigger } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { UsageEventIngestRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { MachinePoolMemberInputV1 } from '@happier-dev/protocol/machines/pools/v1';
import { WORKFLOW_RUN_MACHINE_ENDED_V1, WORKFLOW_RUN_MACHINE_TIME_LIMIT_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { registerMachinePresetRoutes } from '@/app/api/routes/machines/managed/registerMachinePresetRoutes';
import { registerMachinePoolRoutes } from '@/app/api/routes/machines/pools/registerMachinePoolRoutes';
import { createAuthenticatedTestApp, withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { startHostedPresetWorker, type HostedPresetSandboxProvisioner } from '@/app/workers/hostedPresetWorker';
import { readHomeStartWakeTargetsInTx } from '@/app/machines/managed/managedWake';
import { applyMachineReplacement } from '@/app/machines/applyMachineReplacement';
import { revokeMachineInTx } from '@/app/machines/machineMutations';
import { admitVerifiedSep3415WebhookEndpointV1 } from '@/app/plugins/webhooks/sep3415WebhookIngress';
import { expireSessionPublisherCandidates } from '@/app/presence/sessionPublisherPresence';
import { ingestUsageEvent } from '@/app/usage/ingestUsageEvent';
import { setHomeMonitor } from '@/app/workers/homeMonitorPlacement';
import { startHomeMonitorWorker } from '@/app/workers/homeMonitorWorker';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { getWorkflowPublicationAudienceInTx } from '@/app/workflows/workflowPublicationAudience';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { plainPrivateLabel, storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { AutomationRunTargetUnavailableError, createAutomation, runAutomationNow } from './automationCrudService';
import { prepareMachineRunsEndPoolSelections } from './automationRunLifecycleAdmission';
import { claimAutomationRun } from './automationClaimService';
import { cancelAutomationRun } from './automationRunService';
import { encodeAutomationSessionLifecycleConfiguration } from './automationSessionLifecycleConfigurationCodec';
import { emitHostedPresetWake } from './automationScheduleWake';
import { ensureOtherComputerSignInInTx, readSchedulesWithoutKeptSignIn } from '@/app/auth/accountSignIns';
import { setMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { runAutomationScheduleWorkerPass } from './automationScheduleWorker';
import { resolveAutomationPresetPoolSelections } from './automationPresetPoolSelection';

const homeId = `srv_${'d'.repeat(32)}`;
const dueAt = new Date(Date.now() + 60_000);

/** Real storage, routes, schedule pass and Home worker. Socket presence and the cloud provider are the boundaries. */
describe('a schedule that runs on a Machine Pool', () => {
    let harness: LightSqliteHarness;
    let app: ReturnType<typeof createAuthenticatedTestApp>;
    let owner: string;
    const online = new Set<string>();
    const io = { in: () => ({ fetchSockets: async () => [...online].map(machineId =>
        ({ data: { clientType: 'machine-scoped', userId: owner, machineId } })) }) };

    beforeEach(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-pool-schedule-', initAuth: true, initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId, HAPPIER_CANONICAL_SERVER_URL: 'https://home.example.test',
                HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test' } });
        app = createAuthenticatedTestApp();
        registerMachinePresetRoutes(app);
        registerMachinePoolRoutes(app, { io });
        await app.ready();
        online.clear();
        owner = (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
    }, 120_000);
    afterEach(async () => { await app?.close(); await harness?.close(); });

    const post = async (path: string, payload: object, userId = owner) => {
        const reply = await app.inject({ method: 'POST', url: path, headers: { 'x-test-user-id': userId }, payload });
        expect(reply.statusCode, reply.body).toBe(200);
        return reply.json();
    };
    const savePreset = async (accountId = owner) => {
        const id = randomUUID();
        await post('/v1/machines/presets/create', { homeId, id, owner: { kind: 'account', accountId }, contentEncryptionMode: 'plain',
            retention: { kind: 'unused', afterMs: 60_000, effect: 'stop' }, wakeOnAcceptedMessage: true, recipients: [],
            content: { t: 'plain', v: { v: 1, name: 'Cloud', hostedProviderSecretRef: { resourceId: randomUUID(), resourceRevision: 1 }, launch: { provider: { pluginId: 'happier.machine.hosted', localId: 'sandbox' },
                schemaVersion: 1, name: 'Cloud', choices: {} } } } }, accountId);
        return id;
    };
    const savePool = async (members: MachinePoolMemberInputV1[], accountId = owner) => {
        const poolId = randomUUID();
        await post('/v1/machines/pools/create', { poolId, name: plainPrivateLabel('Builders'), members }, accountId);
        return poolId;
    };
    const presetMember = (presetId: string, maximumMachines = 1) =>
        ({ presetId, priorityTier: 0, enabled: true, sessionsPerMachine: 2, maximumMachines });
    const computer = async (extra: object = {}, accountId = owner) => {
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId, installationId: randomUUID(), active: true,
            installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey), metadata: encodePlainMachineStoredContent({}),
            dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')), ...extra } });
        online.add(machine.id);
        return machine.id;
    };
    /** A computer this Pool already made from its setup. */
    const poolComputer = async (poolId: string, presetId: string, accessClass: 'full' | 'restricted') => {
        const machineId = await computer({ accessClass });
        const preset = await db.managedMachinePreset.findUniqueOrThrow({ where: { id: presetId } });
        await db.managedMachine.create({ data: { homeId, custodianAccountId: owner, admittedActionRequestId: randomUUID(), admittedInput: {},
            presetId, presetRevision: preset.revision, presetConfigurationRevision: preset.configurationRevision, machinePoolId: poolId,
            launch: {}, retention: { kind: 'unused', afterMs: 60_000, effect: 'stop' }, wakeOnAcceptedMessage: true,
            enrolledMachineId: machineId, creationState: 'active', allocation: 'bound', desired: 'start',
            observation: { observedAt: 1, availability: 'present', power: 'running', storage: 'retained' } } });
        return machineId;
    };
    /** A saved Workflow on this Pool, without the trigger yet. */
    const poolSet = async (poolId: string, triggers: Parameters<typeof createAutomation>[0]['input']['triggers'] = []) =>
        (await createAutomation({ accountId: owner, input: {
            automationId: randomUUID(), name: 'On the Pool', enabled: true, assignments: [], triggers,
            executionRecipe: { ...createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '~', prompt: 'Check' }),
                poolTarget: { homeId, poolId } },
        } })).id;
    const schedule = async (poolId: string) => (await createAutomation({ accountId: owner, input: {
        automationId: randomUUID(), name: 'Nightly', enabled: true, assignments: [],
        executionRecipe: { ...createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '~', prompt: 'Check' }),
            poolTarget: { homeId, poolId } },
        triggers: [{ triggerId: AutomationTriggerIdSchema.parse(randomUUID()), trigger: { kind: 'schedule', enabled: true,
            schedule: { kind: 'interval', scheduleExpr: null, everyMs: 60_000, timezone: null } } }],
    } })).id;
    const fire = async (automationId: string, presence: Omit<Parameters<typeof runAutomationScheduleWorkerPass>[0], 'now'> = { io }) => {
        const { nextRunAt } = await db.automationTrigger.findFirstOrThrow({ where: { automationId } });
        await runAutomationScheduleWorkerPass({ ...presence, now: nextRunAt! });
        const run = await db.automationRun.findFirstOrThrow({ where: { automationId, causeScheduledFor: nextRunAt }, include: { assignments: true } });
        const after = await db.automationTrigger.findFirstOrThrow({ where: { automationId } });
        return { run, movedOn: after.nextRunAt === null || after.nextRunAt.getTime() > nextRunAt!.getTime() };
    };

    it.each([
        { count: 2, pairs: 1 }, { count: 20, pairs: 1 },
        { count: 2, pairs: 2 }, { count: 20, pairs: 2 },
    ])('reads placement and sign-in state by scope for $count aligned dates across $pairs pairs', async ({ count, pairs }) => {
        const custodian = (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
        await makeShareEligibleForTest(custodian, owner);
        const poolMachines = await Promise.all([computer(), computer()]);
        const pools = [await savePool(poolMachines.map(machineId => ({ machineId, priorityTier: 0, enabled: true })))];
        const mixedPoolMachine = pairs > 1 ? await computer() : undefined;
        if (mixedPoolMachine) pools.push(await savePool([{ machineId: mixedPoolMachine, priorityTier: 0, enabled: true }]));
        const signIns: { machineId: string; createdAt: Date }[] = [];
        for (let i = 0; i < pairs; i++) {
            const machineId = await computer({ accessClass: 'full', metadata: encodePlainMachineStoredContent({
                host: 'shared-computer', platform: 'linux', happyCliVersion: '0.3.0', homeDir: '/home/test', happyHomeDir: '/home/test/.happier',
            }) }, custodian);
            await expect(inTx(tx => setMachineAccessGrantInTx(tx, {
                machineId, actorAccountId: custodian, principal: { kind: 'account', accountId: owner },
                level: 'view', accessClass: 'full',
            }))).resolves.toMatchObject({ kind: 'saved' });
            const id = await inTx(tx => ensureOtherComputerSignInInTx(tx, owner, machineId));
            const { createdAt } = await db.accountSignIn.findUniqueOrThrow({ where: { id }, select: { createdAt: true } });
            signIns.push({ machineId, createdAt });
        }
        const poolSchedules: string[] = [];
        const directSchedules: string[] = [];
        for (let i = 0; i < count; i++) {
            poolSchedules.push(await schedule(pools[i % pairs]!));
            const signIn = signIns[i % pairs]!;
            const saved = await createAutomation({ accountId: owner, input: {
                automationId: randomUUID(), name: 'Shared computer schedule', enabled: true,
                assignments: [{ machineId: signIn.machineId }],
                workflowDefinitionId: 'repo:.happier/workflows/nightly.yaml',
                executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null, workflow: { t: 'plain', v: {
                    executionTarget: { kind: 'session' }, workspace: { directory: '/repo', workspaceRefId: 'nightly-checkout' },
                    workflowTarget: { workflowDefinitionId: 'repo:.happier/workflows/nightly.yaml', owner: null },
                } } },
                triggers: [{ triggerId: AutomationTriggerIdSchema.parse(randomUUID()), trigger: { kind: 'schedule', enabled: true,
                    schedule: { kind: 'interval', scheduleExpr: null, everyMs: 60_000, timezone: null } } }],
            } });
            if (i === 0) {
                await db.automation.update({ where: { id: saved.id }, data: { updatedAt: new Date(signIn.createdAt.getTime() - 1) } });
            }
            directSchedules.push(saved.id);
        }
        const now = new Date(Date.now() + 60_000);
        await db.automationTrigger.updateMany({ where: { automationId: { in: [...poolSchedules, ...directSchedules] } },
            data: { nextRunAt: now } });
        const reads = { signIn: 0, pool: 0, poolAccount: 0 };
        const stop = observeSqliteRequests({ before: ({ model, action, args }) => {
            if (model === 'AccountSignIn' && ['findFirst', 'groupBy'].includes(action)) reads.signIn++;
            if (model === 'MachinePool' && action === 'findFirst') reads.pool++;
            if (model === 'Account' && action === 'findUniqueOrThrow' && args && typeof args === 'object'
                && Reflect.get(args, 'select')?.encryptionMode === true) reads.poolAccount++;
        } });
        try {
            expect(await runAutomationScheduleWorkerPass({ now, io })).toMatchObject({ failed: false, progressed: true });
        } finally {
            stop();
        }
        const runs = await db.automationRun.findMany({ where: { causeScheduledFor: now }, include: { assignments: true } });
        for (const [index, id] of directSchedules.entries()) {
            const run = runs.find(row => row.automationId === id);
            if (index === 0) {
                expect(run?.assignments ?? []).toHaveLength(0);
            } else {
                expect(run).toMatchObject({ state: 'queued', assignments: [{ machineId: signIns[index % pairs]!.machineId }] });
            }
        }
        if (pairs > 1) {
            for (const id of poolSchedules.filter((_, index) => index % pairs === 1)) {
                expect(runs.find(run => run.automationId === id)).toMatchObject({
                    state: 'queued', assignments: [{ machineId: mixedPoolMachine }],
                });
            }
        }
        const firstPoolSchedules = poolSchedules.filter((_, index) => index % pairs === 0);
        const placements = firstPoolSchedules.map(id => runs.find(row => row.automationId === id)?.assignments[0]?.machineId);
        expect(placements.every(id => id !== undefined && poolMachines.includes(id))).toBe(true);
        const placedOnFirst = placements.filter(id => id === poolMachines[0]).length;
        expect({
            reads,
            placementImbalance: Math.abs(placements.length - 2 * placedOnFirst),
        }).toEqual({ reads: { signIn: 1, pool: pairs, poolAccount: pairs + 1 }, placementImbalance: placements.length % 2 });
    });

    it('checks kept sign-ins across the SQLite bind boundary without mixing saved dates', async () => {
        const custodianAccountId = (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
        // SQLite's legacy bound-variable ceiling is 999. Include real sign-ins on both sides.
        const scopes = Array.from({ length: 1_000 }, () => ({ machineId: randomUUID(), custodianAccountId }));
        const first = scopes[0]!;
        const last = scopes.at(-1)!;
        const signInIds = await inTx(async tx => [
            await ensureOtherComputerSignInInTx(tx, owner, first.machineId),
            await ensureOtherComputerSignInInTx(tx, owner, last.machineId),
        ]);
        const signIns = await db.accountSignIn.findMany({ where: { id: { in: signInIds } } });
        const firstSignIn = signIns.find(row => row.id === signInIds[0])!;
        const lastSignIn = signIns.find(row => row.id === signInIds[1])!;
        const newest = new Date(Math.max(firstSignIn.createdAt.getTime(), lastSignIn.createdAt.getTime()));
        const candidates = scopes.map(scope => ({ ...scope, schedule: { updatedAt: newest, armedWorkflowGrant: null } }));
        const savedTooEarly = { ...last, schedule: { updatedAt: new Date(lastSignIn.createdAt.getTime() - 1), armedWorkflowGrant: null } };
        let queries = 0;
        const stop = observeSqliteRequests({ before: ({ model, action }) => {
            if (model === 'AccountSignIn' && (action === 'groupBy' || action === 'findFirst')) queries++;
        } });
        try {
            expect(await inTx(tx => readSchedulesWithoutKeptSignIn(tx, owner, [...candidates, savedTooEarly])))
                .toEqual([...candidates.slice(1, -1), savedTooEarly]);
        } finally {
            stop();
        }
        expect(queries).toBe(2);
    });

    it('counts the earliest kept sign-in of a computer, and the later one once the earlier was withdrawn', async () => {
        const custodianAccountId = (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
        const machineId = randomUUID();
        const earlierId = await inTx(tx => ensureOtherComputerSignInInTx(tx, owner, machineId));
        const { id: _id, createdAt, refreshCredentialHistory: _history, ...signIn } = await db.accountSignIn.findUniqueOrThrow({ where: { id: earlierId } });
        const laterAt = new Date(createdAt.getTime() + 60_000);
        await db.accountSignIn.create({ data: { ...signIn, createdAt: laterAt } });
        const at = (updatedAt: Date) => ({ machineId, custodianAccountId, schedule: { updatedAt, armedWorkflowGrant: null } });
        const between = at(createdAt);
        const after = at(laterAt);
        const read = async () => await inTx(tx => readSchedulesWithoutKeptSignIn(tx, owner, [between, after]));

        expect(await read()).toEqual([]);
        await db.accountSignIn.delete({ where: { id: earlierId } });
        expect(await read()).toEqual([between]);
    });

    it('prefers the idle computer for App placement, scheduled starts, and Run now', async () => {
        const left = await computer();
        const right = await computer();
        const poolId = await savePool([left, right].map(machineId => ({ machineId, priorityTier: 0, enabled: true })));
        const resolve = () => post('/v1/machines/pools/resolve', { poolId, requestKey: 'same-request', purpose: 'session' });
        const { machineId: busy } = await resolve() as { machineId: string };
        expect([left, right]).toContain(busy);
        const idle = busy === left ? right : left;
        const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: busy } });
        const id = randomUUID();
        await db.session.create({ data: { id, tag: id, accountId: owner, metadata: '{}', active: true,
            runtimeMachineTarget: { homeId, accountId: owner, sessionId: id, machineId: busy, installationId } } });

        expect(await resolve()).toMatchObject({ kind: 'resolved', machineId: idle });
        const automationId = await schedule(poolId);
        expect((await fire(automationId)).run).toMatchObject({ state: 'queued', assignments: [{ machineId: idle }] });
        const manual = await runAutomationNow({ accountId: owner, automationId, io, idempotencyKey: randomUUID() });
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: manual?.id }, include: { assignments: true } }))
            .toMatchObject({ state: 'queued', assignments: [{ machineId: idle }] });
    });

    it('passes over a restricted computer the Pool already made and runs on the next one', async () => {
        const presetId = await savePreset();
        const poolId = await savePool([presetMember(presetId, 2)]);
        await poolComputer(poolId, presetId, 'restricted');
        const full = await poolComputer(poolId, presetId, 'full');
        const { run } = await fire(await schedule(poolId));
        expect(run).toMatchObject({ state: 'queued', assignments: [{ machineId: full }], admittedPresetPlacement: { kind: 'none' } });
    });

    it('reads the setups and occupancy once for a batch of due Schedules on a full Pool', async () => {
        const presetIds = [];
        for (let index = 0; index < 5; index++) presetIds.push(await savePreset());
        const poolId = await savePool(presetIds.map(id => presetMember(id)));
        for (const id of presetIds) await poolComputer(poolId, id, 'restricted');
        const requests = [];
        for (let index = 0; index < 5; index++) {
            const automationId = await schedule(poolId);
            requests.push({ automationId, requestKey: automationId });
        }
        const reads = { setups: 0, counts: 0 };
        const stop = observeSqliteRequests({ before: ({ model, action }) => {
            if (model === 'ManagedMachinePreset' && (action === 'findMany' || action === 'findFirst')) reads.setups++;
            if (model === 'ManagedMachine' && (action === 'groupBy' || action === 'aggregate')) reads.counts++;
        } });
        const choices = await resolveAutomationPresetPoolSelections({ accountId: owner, scheduled: true, io, requests }).finally(stop);
        expect([...choices.values()]).toEqual(requests.map(() => ({
            kind: 'pool_unavailable', homeId, poolId, code: 'maximum_reached',
        })));
        expect(reads).toEqual({ setups: 1, counts: 1 });
    });

    it('asks for one new computer for the Pool, and a retry finds the same one also when the Pool is full', async () => {
        const presetId = await savePreset();
        const poolId = await savePool([presetMember(presetId)]);
        // Free, from the same setup, but not this Pool's.
        const outside = await poolComputer(poolId, presetId, 'full');
        await db.managedMachine.updateMany({ where: { enrolledMachineId: outside }, data: { machinePoolId: null } });
        await db.machine.update({ where: { id: outside }, data: { managedActivityKind: 'idle', lastActiveAt: new Date() } });
        const [first, second] = [await schedule(poolId), await schedule(poolId)];
        // Both scheduled requests use the same Workflow and can independently
        // ask the Pool for a start_preset. Neither uses the direct-target read.
        const presetReads = { selection: 0, controller: 0 };
        const stop = observeSqliteRequests({ before: ({ model, action, args }) => {
            if (model !== 'ManagedMachinePreset' || !args || typeof args !== 'object') return;
            const where = Reflect.get(args, 'where');
            if (action === 'findMany' && where?.id?.in?.includes(presetId)) presetReads.selection++;
            if (action === 'findFirst' && where?.id === presetId) presetReads.controller++;
        } });
        const choices = await resolveAutomationPresetPoolSelections({ accountId: owner, io, scheduled: true,
            requests: [first, second].map(automationId => ({ automationId, requestKey: automationId })),
        }).finally(stop);
        expect([...choices.values()]).toEqual([
            { kind: 'pool_start', homeId, poolId, presetId },
            { kind: 'pool_start', homeId, poolId, presetId },
        ]);
        // The Pool reads eligibility together. Each Run still chooses its Preset's controller.
        expect(presetReads).toEqual({ selection: 1, controller: 2 });

        const { nextRunAt } = await db.automationTrigger.findFirstOrThrow({ where: { automationId: first } });
        await db.automationTrigger.updateMany({ where: { automationId: second }, data: { nextRunAt } });
        const { run } = await fire(first);
        expect(run).toMatchObject({ state: 'queued', assignments: [], admittedPresetPlacement: { kind: 'hosted', homeId, presetId, poolId } });
        // Due in the same moment: both were promised a place before either computer existed.
        const waiting = await db.automationRun.findFirstOrThrow({ where: { automationId: second, causeScheduledFor: nextRunAt } });

        const made: string[] = [];
        let broken = true;
        const provisionSandbox: HostedPresetSandboxProvisioner = async ({ managed }) => {
            made.push(managed.id);
            if (broken) throw new Error('The provider did not answer');
            return { nativeResource: { vmId: randomUUID() }, installationMlDsa65PublicKey: installationKeyPairFixture().publicKey };
        };
        const interrupted = startHostedPresetWorker({ redisEnabled: false, provisionSandbox, onError: () => undefined });
        await vi.waitFor(() => expect(made.length).toBeGreaterThan(0));
        await interrupted.stop();
        broken = false;
        const worker = startHostedPresetWorker({ redisEnabled: false, provisionSandbox, onError: () => undefined });
        try {
            await vi.waitFor(async () => {
                for (const { id } of await db.machine.findMany({ where: { active: false } })) {
                    await db.machine.update({ where: { id }, data: { active: true, lastActiveAt: new Date() } });
                    emitHostedPresetWake({ kind: 'machine', machineId: id });
                }
                expect(await db.automationRunAssignment.count({ where: { runId: { in: [run.id, waiting.id] } } })).toBe(1);
            }, { timeout: 15_000 });
            await worker.settled();
        } finally { await worker.stop(); }
        const own = await db.managedMachine.findMany({ where: { machinePoolId: poolId } });
        expect(own).toHaveLength(1);
        expect(new Set(made)).toEqual(new Set([own[0]!.id]));
        const settled = await db.automationRun.findMany({ where: { id: { in: [run.id, waiting.id] } }, include: { assignments: true } });
        expect(settled.map(row => row.assignments.map(assignment => assignment.machineId)).flat()).toEqual([own[0]!.enrolledMachineId]);
        expect(settled.find(row => row.assignments.length === 0)).toMatchObject({ state: 'queued', errorCode: 'preset_limit_reached' });
    }, 60_000);

    it('queues an unattended one-time Run while the Pool is offline and lets the first computer back claim it', async () => {
        const first = await computer({ active: false });
        const returning = await computer({ active: false });
        const disabled = await computer({ active: false });
        online.clear();
        const poolId = await savePool([
            { machineId: first, priorityTier: 0, enabled: true },
            { machineId: returning, priorityTier: 1, enabled: true },
            { machineId: disabled, priorityTier: 0, enabled: false },
        ]);
        const automationId = await poolSet(poolId, [{
            triggerId: AutomationTriggerIdSchema.parse(randomUUID()),
            trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt: Date.now() + 60_000 } },
        }]);
        const { run, movedOn } = await fire(automationId);
        expect(movedOn).toBe(true);
        expect(run).toMatchObject({ state: 'queued', errorCode: null });
        expect(run.assignments.map(({ machineId }) => machineId).sort()).toEqual([first, returning].sort());
        await expect(runAutomationNow({ accountId: owner, automationId, io, idempotencyKey: randomUUID() }))
            .rejects.toBeInstanceOf(AutomationRunTargetUnavailableError);

        const claim = async (machineId: string) => {
            const { installationId } = await db.machine.update({ where: { id: machineId }, data: { active: true } });
            online.add(machineId);
            return claimAutomationRun({ accountId: owner, machineId, leaseDurationMs: 30_000, scope: 'workflow',
                claimRequest: { machineInstallationId: installationId!, nonce: randomUUID(), expiresAt: new Date(Date.now() + 60_000) } });
        };
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            vi.setSystemTime(run.dueAt.getTime());
            await expect(claim(disabled)).resolves.toMatchObject({ run: null });
            await expect(claim(returning)).resolves.toMatchObject({ run: { id: run.id } });
            await expect(claim(first)).resolves.toMatchObject({ run: null });
        } finally {
            vi.useRealTimers();
        }
    });

    it('grants one simultaneous claim while keeping both computers eligible until snapshot resolution', async () => {
        const computers = [await computer({ active: false }), await computer({ active: false })];
        online.clear();
        const poolId = await savePool(computers.map(machineId => ({ machineId, priorityTier: 0, enabled: true })));
        const { run } = await fire(await schedule(poolId));
        expect(run.assignments).toHaveLength(2);

        await db.machine.updateMany({ where: { id: { in: computers } }, data: { active: true } });
        for (const computer of computers) online.add(computer);
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            vi.setSystemTime(run.dueAt.getTime());
            const requestClaim = async (machineId: string) => {
                const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: machineId } });
                if (!installationId) throw new Error('Expected the computer installation');
                const result = await claimAutomationRun({ accountId: owner, machineId, leaseDurationMs: 30_000, scope: 'workflow',
                    claimRequest: { machineInstallationId: installationId, nonce: randomUUID(), expiresAt: new Date(Date.now() + 60_000) } });
                return result.run === null ? [] : [{ machineId, run: result.run }];
            };
            const winners = (await Promise.all(computers.map(requestClaim))).flat();
            expect(winners).toHaveLength(1);
            const [winner] = winners;
            expect(winner?.run).toMatchObject({ id: run.id, attempt: 1 });
            const persisted = await db.automationRun.findUniqueOrThrow({ where: { id: run.id }, include: { assignments: true } });
            expect(persisted).toMatchObject({
                attempt: 1, claimedByMachineId: winner?.machineId, workflowAcceptedSnapshotEnvelope: null,
            });
            expect(persisted.assignments.map(assignment => assignment.machineId).sort()).toEqual([...computers].sort());
        } finally {
            vi.useRealTimers();
        }
    });

    it('says that the most computers are made when the Pool\'s only one takes no Run', async () => {
        const presetId = await savePreset();
        const poolId = await savePool([presetMember(presetId)]);
        await poolComputer(poolId, presetId, 'restricted');
        const automationId = await schedule(poolId);
        expect((await fire(automationId)).run).toMatchObject({ state: 'failed', errorCode: 'maximum_reached' });
        await expect(runAutomationNow({ accountId: owner, automationId, io, idempotencyKey: randomUUID() }))
            .rejects.toMatchObject({ code: 'maximum_reached' });
        expect(await db.managedMachine.count({ where: { machinePoolId: poolId } })).toBe(1);
    });

    it('never uses another person\'s Pool, also when a Team shares it', async () => {
        const other = (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
        const presetId = await savePreset(other);
        const foreign = await savePool([presetMember(presetId)], other);
        const team = await db.team.create({ data: { name: 'Builders' } });
        await db.teamMembership.createMany({ data: [{ teamId: team.id, accountId: other, role: 'owner' }, { teamId: team.id, accountId: owner, role: 'admin' }] });
        await db.machinePool.update({ where: { id: foreign }, data: { teamId: team.id } });
        expect((await fire(await schedule(foreign))).run).toMatchObject({ state: 'failed', errorCode: 'pool_not_found', assignments: [] });
        expect(await db.managedMachine.count()).toBe(0);
    });

    it('takes the stopped Pool computer for a schedule and Run now', async () => {
        const presetId = await savePreset();
        const poolId = await savePool([presetMember(presetId)]);
        const machineId = await poolComputer(poolId, presetId, 'full');
        const { id } = await db.managedMachine.findFirstOrThrow({ where: { enrolledMachineId: machineId } });
        const preset = await db.managedMachinePreset.findUniqueOrThrow({ where: { id: presetId } });
        online.delete(machineId);
        await db.machine.update({ where: { id: machineId }, data: { active: false } });
        await db.managedMachine.update({ where: { id }, data: { desired: 'stop',
            launch: preset.launch as NonNullable<typeof preset.launch>,
            bootstrapCredentialRef: { kind: 'shared_resource', resourceId: randomUUID(), resourceRevision: 1 },
            observation: { observedAt: 2, availability: 'present', power: 'stopped', storage: 'retained' } } });

        const wakeTargets = async () => (await inTx(tx => readHomeStartWakeTargetsInTx(tx, { homeId, machineIds: [machineId] })))
            .flatMap(entry => entry.targets);
        expect(await wakeTargets()).toEqual([]);
        const automationId = await schedule(poolId);
        const { run } = await fire(automationId);
        expect(run).toMatchObject({ state: 'queued', assignments: [{ machineId }] });
        expect(await wakeTargets()).toEqual(expect.arrayContaining([
            expect.objectContaining({ enrolledMachineId: machineId,
                origin: expect.objectContaining({ kind: 'workflow-assignment', runId: run.id }) }),
        ]));

        const manual = await runAutomationNow({ accountId: owner, automationId, io, idempotencyKey: randomUUID() });
        expect(manual?.state).toBe('queued');
        await expect(db.automationRunAssignment.findFirstOrThrow({ where: { runId: manual?.id } })).resolves.toMatchObject({ machineId });
        expect(await wakeTargets()).toEqual(expect.arrayContaining([
            expect.objectContaining({ enrolledMachineId: machineId,
                origin: expect.objectContaining({ kind: 'workflow-assignment', runId: manual?.id }) }),
        ]));
    });

    it('makes no computer for an encrypted Account and uses one that is there', async () => {
        const presetId = await savePreset();
        const poolId = await savePool([presetMember(presetId)]);
        const automationId = await schedule(poolId);
        await createRotatedE2eeAccount({ existingAccountId: owner });
        await db.automation.update({ where: { id: automationId }, data: { templateCiphertext: JSON.stringify({ v: 2, templateVersion: 1,
            workflow: { t: 'encrypted', c: 'sealed-fixture-workflow' }, triggerEvidence: null, visibleTeamId: null, poolTarget: { homeId, poolId } }) } });
        expect((await fire(automationId)).run).toMatchObject({ state: 'failed', errorCode: 'pool_no_available_machine' });
        const existing = await poolComputer(poolId, presetId, 'full');
        expect((await fire(automationId)).run).toMatchObject({ state: 'queued', assignments: [{ machineId: existing }] });
    });

    describe('on a Team Preset whose computers another member\'s computer creates', () => {
        const code = 'placement_preset_managed_by_other_member';
        /** The admin's own computer creates the Preset's computers; the member may use the Preset. */
        const teamPreset = async (choice?: 'unconfigured_retention' | 'home_funding' | 'controller_pool') => {
            const admin = (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
            const presetOwner = (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
            const team = await db.team.create({ data: { name: 'Builders' } });
            await db.teamMembership.createMany({ data: [
                { teamId: team.id, accountId: presetOwner, role: 'owner' },
                { teamId: team.id, accountId: admin, role: 'admin' },
                { teamId: team.id, accountId: owner, role: 'member' },
            ] });
            const machineId = await computer({}, admin);
            const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: machineId } });
            const controller = { machineId, installationId: installationId! };
            const pool = choice === 'controller_pool'
                ? await db.machinePool.create({ data: { id: randomUUID(), accountId: admin, teamId: team.id,
                    name: storedPlainPrivateLabel('Admin pool'),
                    members: { create: { machineId: controller.machineId, priorityTier: 0 } } } })
                : null;
            const id = randomUUID();
            await post('/v1/machines/presets/create', { homeId, id, owner: { kind: 'team', teamId: team.id }, contentEncryptionMode: 'plain',
                ...(pool ? { controllerPoolId: pool.id } : { controller }), teamAcquireDelegated: true, ...(choice === 'unconfigured_retention' ? {} : { retention: { kind: 'until-delete' } }),
                wakeOnAcceptedMessage: false, recipients: [],
                content: { t: 'plain', v: { v: 1, name: 'Cloud',
                    ...(choice === 'home_funding' ? { funding: { kind: 'home', size: 'small' } } : {}),
                    launch: { provider: { pluginId: 'fixture.machine', localId: 'sandbox' },
                        schemaVersion: 1, name: 'Cloud', choices: {} } } } }, admin);
            return { admin, presetOwner, controller, presetId: id, poolId: pool?.id };
        };
        const save = (presetId: string, accountId = owner, enabled = true) => createAutomation({ accountId, input: {
            automationId: randomUUID(), name: 'Nightly', enabled, assignments: [],
            executionRecipe: { ...createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '~', prompt: 'Check' }),
                presetTarget: { homeId, presetId } },
            triggers: [{ triggerId: AutomationTriggerIdSchema.parse(randomUUID()), trigger: { kind: 'schedule', enabled: true,
                schedule: { kind: 'interval', scheduleExpr: null, everyMs: 60_000, timezone: null } } }],
        } });

        it.each(['preset', 'pool'] as const)('runs the same delegated Team %s now and when due', async target => {
            const { presetId, admin, controller } = await teamPreset();
            const poolId = target === 'pool' ? await savePool([presetMember(presetId, 3)]) : undefined;
            const automationId = poolId ? await schedule(poolId) : (await save(presetId)).id;
            const { run: due } = await fire(automationId);
            expect(due).toMatchObject({ accountId: owner, state: 'queued', errorCode: null, managedCreationId: expect.any(String) });

            await withAuthenticatedTestApp(pressApp => {
                pressApp.decorate('machineDaemonPresence', io);
                registerAutomationV3Routes(pressApp);
            }, async pressApp => {
                const press = (key = randomUUID(), userId = owner, tokenKind = 'account') => pressApp.inject({
                    method: 'POST', url: `/v3/automations/${automationId}/run-now`,
                    headers: { 'x-test-user-id': userId, 'idempotency-key': key, 'x-test-auth-token-kind': tokenKind },
                });

                const outsider = (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
                const unauthorized = await press(randomUUID(), outsider);
                expect([unauthorized.statusCode, unauthorized.json()]).toEqual([404, { error: 'automation_not_found' }]);
                const token = await press(randomUUID(), owner, 'api_token');
                expect([token.statusCode, token.json()]).toEqual([403, { error: 'present_user_required' }]);

                const key = randomUUID();
                const first = await press(key);
                expect(first.statusCode, first.body).toBe(200);
                const pressed = await db.automationRun.findFirstOrThrow({ where: { automationId, causeKind: 'manual' } });
                expect(pressed).toMatchObject({ accountId: owner, state: 'queued', errorCode: null, managedCreationId: expect.any(String) });
                const placement = { kind: 'controller', homeId, presetId, controllerMachineId: controller.machineId,
                    controllerInstallationId: controller.installationId, ...(poolId ? { poolId } : {}) };
                expect(due.admittedPresetPlacement).toMatchObject(placement);
                expect(pressed.admittedPresetPlacement).toMatchObject(placement);
                const allocations = await db.managedMachine.findMany({ where: { presetId } });
                expect(allocations).toHaveLength(2);
                for (const run of [due, pressed]) {
                    expect(allocations.find(row => row.id === run.managedCreationId)).toMatchObject({
                        custodianAccountId: admin, admittedActionRequestId: run.id, admittedInput: { enrollmentAccountId: owner },
                        controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
                    });
                }

                await db.account.update({ where: { id: admin }, data: { cloudMachineDefaultAccess: 'restricted' } });
                const restricted = await press();
                expect([restricted.statusCode, restricted.json()]).toEqual([409, { error: 'full_access_required' }]);
                await db.account.update({ where: { id: admin }, data: { cloudMachineDefaultAccess: 'full' } });

                expect(await post('/v1/machines/presets/update', { homeId, id: presetId, expectedRevision: 0,
                    patch: { teamAcquireDelegated: false } }, admin)).toMatchObject({ kind: 'saved' });
                // A lost response can be replayed after the old placement ceases to be available.
                const replay = await press(key);
                expect(replay.statusCode, replay.body).toBe(200);
                expect(replay.json()).toMatchObject({ run: { id: pressed.id } });
                const withdrawn = await press();
                expect([withdrawn.statusCode, withdrawn.json()]).toEqual([409, { error: 'permission_denied' }]);
                expect(await db.automationRun.count({ where: { automationId } })).toBe(2);
                expect(await db.managedMachine.count({ where: { presetId } })).toBe(2);
            });
        });

        it('allocates exactly one computer for the plain starter of a saved Team Preset schedule', async () => {
            const { presetId, admin, controller } = await teamPreset();
            expect(await post('/v1/machines/presets/resolve-acquire', { homeId, id: presetId, revision: 0, controller }))
                .toMatchObject({ kind: 'resolved', controller });

            const { id } = await save(presetId);
            online.delete(controller.machineId);
            await db.machine.update({ where: { id: controller.machineId }, data: { active: false } });
            const { run, movedOn } = await fire(id);
            expect(movedOn).toBe(true);
            expect(run).toMatchObject({ state: 'queued', errorCode: null, assignments: [],
                managedCreationId: expect.any(String) });
            await runAutomationScheduleWorkerPass({ now: run.causeScheduledFor!, io });
            expect(await db.automationRun.count({ where: { automationId: id } })).toBe(1);
            const allocations = await db.managedMachine.findMany({ where: { presetId } });
            expect(allocations).toMatchObject([{ id: run.managedCreationId, custodianAccountId: admin,
                admittedActionRequestId: run.id, admittedInput: { enrollmentAccountId: owner },
                controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId }]);
        });

        it.each(['direct', 'pool'] as const)('locks the managed allocation audience before admitting a saved trigger for a %s controller', async placement => {
            const { presetId, admin, controller } = await teamPreset(placement === 'pool' ? 'controller_pool' : undefined);
            const observer = (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
            await db.machineGrant.create({ data: { machineId: controller.machineId, principalKind: 'account',
                accountId: observer, accessLevel: 'view', createdByAccountId: admin } });
            const { id } = await save(presetId);

            const audience = await inReadSnapshot(tx => getWorkflowPublicationAudienceInTx(tx, {
                accountId: owner, automationIds: [id], admitsRuns: true,
            }));
            expect(audience.accountIds).toContain(observer);
            const { run } = await fire(id, { readMachinePresence: async () => ({ state: 'known', machineIds: online }) });
            expect(run).toMatchObject({ state: 'queued', managedCreationId: expect.any(String) });
        });

        it('admits direct schedules in due order across two Presets and sees an edit on the next pass', async () => {
            const limited = await teamPreset('controller_pool');
            const other = await teamPreset('controller_pool');
            const [first, second, unrelated, future] = await Promise.all([
                save(limited.presetId), save(limited.presetId), save(other.presetId), save(limited.presetId),
            ]);
            expect(await post('/v1/machines/presets/update', { homeId, id: limited.presetId, expectedRevision: 0,
                patch: { simultaneousLimit: { maximum: 1 } } }, limited.admin)).toMatchObject({ kind: 'saved' });
            const triggers = await db.automationTrigger.findMany({ where: { automationId: { in: [first.id, second.id, unrelated.id] } },
                orderBy: { id: 'asc' }, select: { id: true, automationId: true, nextRunAt: true } });
            const now = new Date(Math.min(...triggers.map(trigger => trigger.nextRunAt!.getTime())));
            await db.automationTrigger.updateMany({ where: { id: { in: triggers.map(trigger => trigger.id) } }, data: { nextRunAt: now } });
            await db.automationTrigger.updateMany({ where: { automationId: future.id }, data: { nextRunAt: new Date(now.getTime() + 60_000) } });
            const presence = { readMachinePresence: async () => ({ state: 'known' as const, machineIds: online }) };
            expect(await runAutomationScheduleWorkerPass({ now, ...presence })).toMatchObject({ failed: false, progressed: true });
            const runs = await db.automationRun.findMany({ where: { causeScheduledFor: now } });
            const [earlier, later] = triggers.filter(trigger => trigger.automationId !== unrelated.id);
            expect(runs.find(run => run.automationId === earlier!.automationId)).toMatchObject({
                state: 'queued', errorCode: null, managedCreationId: expect.any(String),
            });
            expect(runs.find(run => run.automationId === later!.automationId)).toMatchObject({
                state: 'failed', errorCode: 'preset_limit_reached', managedCreationId: null,
            });
            expect(runs.find(run => run.automationId === unrelated.id)).toMatchObject({
                state: 'queued', errorCode: null, managedCreationId: expect.any(String),
            });
            expect(await db.managedMachine.findMany({ select: { presetId: true, controllerMachineId: true } }))
                .toEqual(expect.arrayContaining([
                    { presetId: limited.presetId, controllerMachineId: limited.controller.machineId },
                    { presetId: other.presetId, controllerMachineId: other.controller.machineId },
                ]));

            expect(await post('/v1/machines/presets/archive', { homeId, id: limited.presetId, expectedRevision: 1 },
                limited.presetOwner)).toMatchObject({ kind: 'saved' });
            expect(await fire(future.id, presence)).toMatchObject({
                run: { state: 'failed', errorCode: 'preset_archived', managedCreationId: null },
            });
        });

        it.each([
            { condition: 'no enabled controllers', code: 'pool_no_available_machine' },
            { condition: 'no controller online', code: 'controller_unavailable' },
            { condition: 'presence unavailable', code: 'controller_unavailable' },
        ])('keeps the typed refusal for two due schedules with $condition', async ({ condition, code }) => {
            const preset = await teamPreset('controller_pool');
            const first = await save(preset.presetId);
            const second = await save(preset.presetId);
            if (condition === 'no enabled controllers') {
                await db.machinePoolMember.updateMany({ where: { poolId: preset.poolId! }, data: { enabled: false } });
            }
            const { nextRunAt } = await db.automationTrigger.findFirstOrThrow({ where: { automationId: first.id } });
            await db.automationTrigger.updateMany({ where: { automationId: second.id }, data: { nextRunAt } });
            const readMachinePresence = async () => condition === 'presence unavailable'
                ? { state: 'unavailable' as const }
                : { state: 'known' as const, machineIds: new Set<string>() };
            const automationIds = [first.id, second.id];
            const choices = await resolveAutomationPresetPoolSelections({
                accountId: owner, scheduled: true, readMachinePresence,
                requests: automationIds.map(automationId => ({ automationId, requestKey: automationId })),
            });
            expect([...choices.values()]).toEqual(automationIds.map(() => ({
                kind: 'unavailable', homeId, presetId: preset.presetId, code,
            })));
            expect(await runAutomationScheduleWorkerPass({ now: nextRunAt!, readMachinePresence }))
                .toMatchObject({ failed: false, progressed: false });
            expect(await db.automationRun.count({ where: { automationId: { in: automationIds } } })).toBe(0);
        });

        it('ends a due Run with the reason after the Preset owner archives it', async () => {
            const { presetId, presetOwner } = await teamPreset();
            const { id } = await save(presetId);
            expect(await post('/v1/machines/presets/archive', { homeId, id: presetId, expectedRevision: 0 }, presetOwner))
                .toMatchObject({ kind: 'saved', preset: { archivedAt: expect.any(Number) } });

            expect(await fire(id)).toMatchObject({
                movedOn: true,
                run: { state: 'failed', errorCode: 'preset_archived', assignments: [], managedCreationId: null },
            });
            expect(await db.managedMachine.count()).toBe(0);
        });

        it.each(['direct', 'pool'] as const)('ends a previously saved Run when its Team Preset stops lending the %s controller', async placement => {
            const { presetId, admin } = await teamPreset(placement === 'pool' ? 'controller_pool' : undefined);
            const { id } = await save(presetId);
            expect(await post('/v1/machines/presets/update', { homeId, id: presetId, expectedRevision: 0,
                patch: { teamAcquireDelegated: false } }, admin)).toMatchObject({ kind: 'saved' });

            expect(await fire(id, { readMachinePresence: async () => ({ state: 'known', machineIds: online }) })).toMatchObject({
                movedOn: true, run: { state: 'failed', errorCode: 'permission_denied', assignments: [], managedCreationId: null } });
            expect(await db.managedMachine.count()).toBe(0);
        });

        it.each(['starter', 'controller owner'] as const)('requires the %s to allow full enrollment before saving', async (who) => {
            const { presetId, admin } = await teamPreset();
            const accountId = who === 'starter' ? owner : admin;
            await db.account.update({ where: { id: accountId }, data: { cloudMachineDefaultAccess: 'restricted' } });
            await expect(save(presetId)).rejects.toMatchObject({ message: 'full_access_required' });
            expect(await db.automation.count()).toBe(0);
        });

        it('ends a due Run if its new computer would now enroll restricted', async () => {
            const { presetId, admin } = await teamPreset();
            const { id } = await save(presetId);
            await db.account.update({ where: { id: admin }, data: { cloudMachineDefaultAccess: 'restricted' } });

            expect(await fire(id)).toMatchObject({ movedOn: true, run: { state: 'failed',
                errorCode: 'full_access_required', assignments: [], managedCreationId: null } });
            expect(await db.managedMachine.count()).toBe(0);
        });

        it.each([
            { choice: 'unconfigured_retention', code: 'permission_denied' },
            { choice: 'home_funding', code: 'acquisition_disabled' },
        ] as const)('refuses to save a controller Preset schedule with $choice', async ({ choice, code }) => {
            const { presetId } = await teamPreset(choice);
            await expect(save(presetId)).rejects.toMatchObject({ message: code });
            expect(await db.automation.count()).toBe(0);
        });

        it('starts a schedule of the person whose computer it is', async () => {
            const { presetId, admin, controller } = await teamPreset();
            const { run } = await fire((await save(presetId, admin)).id);
            expect(run).toMatchObject({ state: 'queued', admittedPresetPlacement: { kind: 'controller', controllerMachineId: controller.machineId } });
        });

        it('refuses a present-person press on a saved delegated Team Preset after encryption', async () => {
            const { presetId } = await teamPreset();
            const { id } = await save(presetId);
            await createRotatedE2eeAccount({ existingAccountId: owner });
            await db.automation.update({ where: { id }, data: { templateCiphertext: JSON.stringify({ v: 2, templateVersion: 1,
                workflow: { t: 'encrypted', c: 'sealed-fixture-workflow' }, triggerEvidence: null, visibleTeamId: null,
                presetTarget: { homeId, presetId } }) } });
            await withAuthenticatedTestApp(registerAutomationV3Routes, async pressApp => {
                const response = await pressApp.inject({ method: 'POST', url: `/v3/automations/${id}/run-now`,
                    headers: { 'x-test-user-id': owner } });
                expect([response.statusCode, response.json()]).toEqual([409, { error: code }]);
            });
            expect(await db.automationRun.count({ where: { automationId: id } })).toBe(0);
            expect(await db.managedMachine.count({ where: { presetId } })).toBe(0);
        });

        it('refuses to save this schedule for an encrypted starter', async () => {
            const { presetId } = await teamPreset();
            await createRotatedE2eeAccount({ existingAccountId: owner });
            // Legacy ciphertext stands in for a sealed workflow recipe in this setup-refusal test.
            await db.account.update({ where: { id: owner }, data: { accountScopedWriteV2At: null } });
            await expect(createAutomation({ accountId: owner, input: {
                automationId: randomUUID(), name: 'Nightly', enabled: true, assignments: [],
                executionRecipe: { v: 2, templateVersion: 1, workflow: { t: 'encrypted', c: 'sealed-fixture-workflow' },
                    triggerEvidence: null, visibleTeamId: null, presetTarget: { homeId, presetId } },
                triggers: [{ triggerId: AutomationTriggerIdSchema.parse(randomUUID()), trigger: { kind: 'schedule', enabled: true,
                    schedule: { kind: 'interval', scheduleExpr: null, everyMs: 60_000, timezone: null } } }],
            } })).rejects.toMatchObject({ message: code });
            expect(await db.automation.count()).toBe(0);
        });
    });

    describe('started by the Home itself', () => {
        const readMachinePresence = async () => ({ state: 'known' as const, machineIds: online });
        const ownPool = async () => {
            const machineId = await computer();
            return { machineId, poolId: await savePool([{ machineId, priorityTier: 0, enabled: true }]) };
        };
        const started = async (automationId: string) => await db.automationRun.findMany({ where: { automationId },
            select: { state: true, errorCode: true, assignments: { select: { machineId: true } } } });
        const onPool = (machineId: string) => [{ state: 'queued', errorCode: null, assignments: [{ machineId }] }];
        const session = async (extra: object = {}) => await db.session.create({ data: { accountId: owner, tag: randomUUID(),
            encryptionMode: 'plain', metadata: '{}', ...extra } });
        const watchSession = async (automationId: string, sessionId: string, event: 'costThresholdReached' | 'sessionIdle') => {
            const definition: AutomationSessionLifecycleTrigger = { kind: 'sessionLifecycle', subject: { kind: 'session', serverId: homeId, sessionId },
                events: [event], policy: { kind: 'everyMatch' } };
            const id = randomUUID();
            await db.automationTrigger.create({ data: { id, automationId, kind: 'sessionLifecycle', revision: 1, enabled: true,
                definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain', definition,
                    binding: { v: 1, automationId, triggerId: id, triggerRevision: 1, triggerKind: 'sessionLifecycle' } })),
                ...encodeAutomationSessionLifecycleConfiguration(projectAutomationSessionLifecycleStructuralTrigger(definition)) } });
        };
        /** Another Run on its own computer, whose end starts the Workflow on the Pool. */
        const watchRun = async (automationId: string) => {
            const machineId = await computer();
            const { id } = await fire(await schedule((await savePool([{ machineId, priorityTier: 0, enabled: true }])))).then(({ run }) => run);
            await db.automationTrigger.create({ data: { automationId, kind: 'runLifecycle', enabled: true, sourceRunId: id, remainingOccurrences: 1,
                runLifecycleConfigurationJson: JSON.stringify({ kind: 'runLifecycle', source: { kind: 'workflow_run', runId: id }, condition: 'terminal' }) } });
            return { runId: id, machineId };
        };

        it('a Home check that fails', async () => {
            const { machineId, poolId } = await ownPool();
            const automationId = await poolSet(poolId);
            let now = Date.now();
            expect(await setHomeMonitor({ accountId: owner, now: new Date(now), input: { placement: 'server', automationId,
                triggerId: AutomationTriggerIdSchema.parse(randomUUID()), expectedRevision: null, definition: { kind: 'http',
                    target: { endpoint: 'https://example.com/pool', expectStatus: 200 }, intervalSeconds: 60, timeoutMs: 30_000,
                    consecutiveFailuresBeforeAlerting: 2 } } })).toMatchObject({ ok: true });
            for (let look = 0; look < 2; look += 1) {
                const worker = startHomeMonitorWorker({ now: () => now, arm: () => () => {}, http: async () => 500, readMachinePresence });
                try { await worker.settled(); } finally { await worker.stop(); }
                now += 60_000;
            }
            expect(await started(automationId)).toEqual(onPool(machineId));
        });

        it('a Session that reached its cost', async () => {
            const { machineId, poolId } = await ownPool();
            const automationId = await poolSet(poolId);
            const { id: sessionId } = await session();
            await watchSession(automationId, sessionId, 'costThresholdReached');
            const saved = await ingestUsageEvent(owner, UsageEventIngestRequestSchema.parse({ sessionId, observedAt: Date.now(), agentId: 'claude', modelId: 'claude-sonnet-4',
                scope: 'session_cumulative', source: 'session_runtime', isCumulative: true, externalKey: randomUUID(),
                tokens: { total: 10, input: 7, output: 3, reasoning: null, cacheRead: null, cacheWrite: null },
                cost: { currency: 'USD', reportedUsd: 7, estimatedUsd: null } }), { io });
            expect(saved.status).toBe(200);
            await vi.waitFor(async () => expect(await started(automationId)).toEqual(onPool(machineId)), { timeout: 5_000 });
        });

        it('a Session that stalled', async () => {
            const { machineId, poolId } = await ownPool();
            const automationId = await poolSet(poolId);
            const lastActiveAt = new Date(Date.now() - 600_000);
            const { id } = await session({ active: true, lastActiveAt, latestTurnId: randomUUID(), latestTurnStatus: 'in_progress' });
            await watchSession(automationId, id, 'sessionIdle');
            await expireSessionPublisherCandidates({ candidates: [{ sessionId: id, observedFence: lastActiveAt }], poolTransport: { io } });
            expect(await started(automationId)).toEqual(onPool(machineId));
        });

        it('an MCP event the Home receives', async () => {
            const { machineId, poolId } = await ownPool();
            const automationId = await poolSet(poolId);
            const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
            const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(randomUUID());
            const eventRef = { pluginId: 'happier.mcp.events', localId: 'mcp-event' };
            const endpointId = `wh_ep_${randomUUID()}`;
            await db.automationTrigger.create({ data: { id: triggerId, automationId, kind: 'pluginEvent', enabled: true, revision: 1,
                eventPluginId: eventRef.pluginId, eventLocalId: eventRef.localId, sourceSelectorId, sourceContractVersion: 1,
                observationTransport: 'durablePush', webhookEndpointId: endpointId, observationStartsAt: new Date(0),
                definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
                    binding: { v: 1, automationId, triggerId, triggerRevision: 1, triggerKind: 'pluginEvent', eventRef, sourceSelectorId },
                    definition: { v: 1, sourceInstanceId: 'mcp:linear', sourceConfig: {}, displayLabel: 'MCP event', filter: null,
                        maximumObservationAgeMs: null } })) } });
            await admitVerifiedSep3415WebhookEndpointV1({ io, endpoint: { accountId: owner, endpointId, sourceInstanceId: 'mcp:linear',
                targetMaterialization: { machineId: null } } as never, rawBody: Buffer.from(JSON.stringify({ eventId: 'evt-1',
                name: 'issues.opened', timestamp: new Date().toISOString(), data: { issueId: 'ENG-1' } })) });
            expect(await started(automationId)).toEqual(onPool(machineId));
        });

        it.each(['is stopped by its owner', 'lost its computer for good'])('another Run that %s', async (how) => {
            const { machineId, poolId } = await ownPool();
            const automationId = await poolSet(poolId);
            const watched = await watchRun(automationId);
            if (how === 'is stopped by its owner') await cancelAutomationRun({ accountId: owner, runId: watched.runId, io });
            else {
                const lifecyclePoolSelections = await prepareMachineRunsEndPoolSelections({ machineId: watched.machineId, io });
                await inTx(tx => revokeMachineInTx(tx, { accountId: owner, machineId: watched.machineId, lifecyclePoolSelections }));
            }
            expect(await started(automationId)).toEqual(onPool(machineId));
        });

        it.each([
            { ending: 'expiry', available: true, reason: WORKFLOW_RUN_MACHINE_TIME_LIMIT_V1 },
            { ending: 'expiry', available: false, reason: WORKFLOW_RUN_MACHINE_TIME_LIMIT_V1 },
            { ending: 'stop', available: true, reason: WORKFLOW_RUN_MACHINE_ENDED_V1 },
        ])('a restricted hosted computer ends ($ending, available Pool member: $available)', async ({ ending, available, reason }) => {
            const target = available ? await ownPool() : { poolId: await savePool([]), machineId: null };
            const automationId = await poolSet(target.poolId);
            const watched = await watchRun(automationId);
            await db.machine.update({ where: { id: watched.machineId }, data: { accessClass: 'restricted' } });
            const scheduledFor = Date.now();
            const maxLeaseSeconds = 600;
            const expiresAt = scheduledFor + maxLeaseSeconds * 1_000;
            const managed = await db.managedMachine.create({ data: {
                homeId, custodianAccountId: owner, presetId: await savePreset(), enrolledMachineId: watched.machineId,
                admittedActionRequestId: watched.runId, allocation: 'bound', creationState: 'active',
                desired: ending === 'expiry' ? 'start' : 'stop', desiredWhen: 'now',
                retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false, launch: {},
                resource: { contributionRef: { pluginId: 'happier.machine.hosted', localId: 'sandbox' }, schemaVersion: 1,
                    value: { sandboxId: `sandbox-${watched.runId}` } },
                observation: { observedAt: scheduledFor, availability: 'present', power: 'running' },
                // Retain the deadline fields consumed by the sweep. Broker enrollment and cleanup have their own integration suite.
                admittedInput: ending === 'expiry' ? { privateProvisionBroker: {
                    scheduledFor, arm: { maxLeaseSeconds }, receipt: { expiresAt },
                } } : {},
            } });
            const stopHostedMachine = vi.fn(async () => {});
            const destroyHostedMachine = vi.fn(async () => false);
            const onError = vi.fn();
            const worker = startHostedPresetWorker({ readMachinePresence, stopHostedMachine, destroyHostedMachine, onError,
                now: () => new Date(expiresAt) });
            try { await worker.settled(); } finally { await worker.stop(); }

            expect(onError).not.toHaveBeenCalled();
            if (ending === 'expiry') expect(destroyHostedMachine).toHaveBeenCalledWith(expect.objectContaining({ id: managed.id }), expect.anything());
            else expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).toMatchObject({ observation: { power: 'stopped' } });
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: watched.runId } }))
                .toMatchObject({ state: 'cancelled', errorCode: reason });
            expect(await started(automationId)).toEqual(target.machineId ? onPool(target.machineId)
                : [{ state: 'failed', errorCode: 'pool_no_available_machine', assignments: [] }]);
        });
    });

    const stopPoolComputer = async (id: string, presetId: string) => {
        online.delete(id);
        const setup = await db.managedMachinePreset.findUniqueOrThrow({ where: { id: presetId } });
        await db.machine.update({ where: { id }, data: { active: false } });
        await db.managedMachine.updateMany({ where: { enrolledMachineId: id }, data: {
            desired: 'stop', launch: setup.launch as NonNullable<typeof setup.launch>,
            bootstrapCredentialRef: { kind: 'shared_resource', resourceId: randomUUID(), resourceRevision: 1 },
            observation: { observedAt: 2, availability: 'present', power: 'stopped', storage: 'retained' },
        } });
    };
    const poolActionTransport = (calls: string[]): NonNullable<ActionExecutorDeps['machinePoolAction']> => async ({ actionId, input }) => {
        calls.push(actionId);
        const response = await app.inject({ method: 'POST', url: machinePoolActionEndpointPathV1(actionId),
            headers: { 'x-test-user-id': owner }, payload: input });
        if (response.statusCode !== 200) {
            const { code, message } = response.json<{ code: string; message?: string }>();
            return { ok: false, errorCode: code, error: message ?? code };
        }
        return await openMachinePoolActionOutputV1(response.json(), view => ({
            ...view, pool: { ...view.pool, name: 'Builders', description: null },
        }));
    };
    const locateProjectJob = (executor: ReturnType<typeof createActionExecutor>, poolId: string, requestKey: string) =>
        executor.execute('machines.pools.resolve', {
            poolId, requestKey, purpose: 'finite', workspace: { serverId: homeId, refId: 'checkout' },
        }, { surface: 'ui', serverId: homeId });

    it('places a finite Project job on the same sleeping Pool computer as a schedule and Run now', async () => {
        const presetId = await savePreset();
        const lowerPresetId = await savePreset();
        const ownMachineId = await computer();
        const poolId = await savePool([
            { machineId: ownMachineId, priorityTier: 0, enabled: true },
            { ...presetMember(lowerPresetId), priorityTier: 2 },
            { ...presetMember(presetId), priorityTier: 1 },
        ]);
        const sleepingMachineId = await poolComputer(poolId, presetId, 'full');
        const lowerMachineId = await poolComputer(poolId, lowerPresetId, 'full');
        await stopPoolComputer(sleepingMachineId, presetId);
        await stopPoolComputer(lowerMachineId, lowerPresetId);
        const calls: string[] = [];
        const machinePoolAction = poolActionTransport(calls);
        const projectWorkerAction: NonNullable<ActionExecutorDeps['projectWorkerAction']> = async ({ actionId, input }) => {
            calls.push(actionId);
            expect(input).toMatchObject({ destination: { kind: 'machine', machineId: ownMachineId } });
            return { eligible: true, candidate: { serverId: homeId, machineId: ownMachineId },
                load: { kind: 'unknown' }, explanation: 'load_unknown' };
        };
        const executor = createActionExecutor({ machinePoolAction, projectWorkerAction } as ActionExecutorDeps);
        const locate = () => locateProjectJob(executor, poolId, 'project-job');

        expect(await locate()).toEqual({ ok: true, result: { kind: 'resolved', poolId, machineId: ownMachineId, priorityTier: 0 } });
        expect(calls.splice(0)).toEqual(['machines.pools.get', 'projects.worker.status']);
        await expect(db.managedMachine.count({ where: { machinePoolId: poolId, desired: 'start' } })).resolves.toBe(0);

        online.delete(ownMachineId);
        await db.machine.update({ where: { id: ownMachineId }, data: { active: false } });
        expect(await locate()).toEqual({ ok: true, result: { kind: 'resolved', poolId, machineId: sleepingMachineId, priorityTier: 1 } });
        expect(calls.splice(0)).toEqual(['machines.pools.get', 'machines.pools.resolve']);
        await expect(db.managedMachine.count({ where: { machinePoolId: poolId, desired: 'start' } })).resolves.toBe(0);

        const automationId = await schedule(poolId);
        expect((await fire(automationId)).run).toMatchObject({ state: 'queued', assignments: [{ machineId: sleepingMachineId }] });
        const manual = await runAutomationNow({ accountId: owner, automationId, io, idempotencyKey: randomUUID() });
        expect(manual?.state).toBe('queued');
        await expect(db.automationRunAssignment.findFirstOrThrow({ where: { runId: manual?.id } }))
            .resolves.toMatchObject({ machineId: sleepingMachineId });

        await createRotatedE2eeAccount({ existingAccountId: owner });
        const census = await readMachinePresetRecipientCensus({ accountId: owner,
            input: { homeId, owner: { kind: 'account', accountId: owner } } });
        if (census?.kind !== 'ready') throw new Error('Expected the encrypted Account recipient census');
        for (const id of [presetId, lowerPresetId]) {
            const preset = await db.managedMachinePreset.findUniqueOrThrow({ where: { id } });
            const { content } = readStoredPresetLaunch(preset);
            if (content.t !== 'plain') throw new Error('Expected the plain launch fixture');
            const sealed = await sealManagedMachinePresetContentV1({ presetId: id, homeId, mode: 'e2ee', actor: null,
                randomBytes: tweetnacl.randomBytes, content: content.v, recipientCensus: census.recipients });
            await db.managedMachine.updateMany({ where: { machinePoolId: poolId, presetId: id }, data: {
                launch: storeOpaquePresetLaunch({ contentEncryptionMode: 'e2ee', content: sealed.content, recipients: [...sealed.recipients] }),
            } });
        }
        await expect(locate()).resolves.toMatchObject({ ok: true, result: { kind: 'unavailable', reason: 'no_available_machine' } });
        expect(calls).toEqual(['machines.pools.get', 'machines.pools.resolve']);
    });

    it.each(['ready', 'refused', 'refused without receipt', 'disconnect and reconnect', 'silent', 'policy edit', 'second person', 'revoked', 'guest revoked', 'ready guest replaced', 'quiet waiter'] as const)('joins a Pool Project job to the installed controller’s submitted Start (%s)', async outcome => {
        const presetId = await savePreset();
        const poolId = await savePool([presetMember(presetId)]);
        const controllerId = await computer({ lastActiveAt: new Date() });
        const installed = await db.machine.findUniqueOrThrow({ where: { id: controllerId } });
        const controller = { machineId: installed.id, installationId: installed.installationId! };
        const machineId = await poolComputer(poolId, presetId, 'full');
        await stopPoolComputer(machineId, presetId);
        const row = await db.managedMachine.update({ where: { enrolledMachineId: machineId }, data: {
            controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
        } });
        const machine = await db.machine.update({ where: { id: machineId }, data: {
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: {
                externalActionExecutionAuthorization: { protocolVersions: [1] },
                projectFiniteExecution: { protocolVersions: [1] },
                requesterExecutionIsolation: { protocolVersions: [1] },
                sessionInputAdmission: { protocolVersions: [1, 2] },
            },
        } });
        const account = await db.account.findUniqueOrThrow({ where: { id: owner } });
        const other = outcome === 'second person' && await db.account.create({ data: { encryptionMode: 'plain' } });
        const otherWorkspaceMachineId = other ? await computer({}, other.id) : undefined;
        if (other) {
            await db.machine.update({ where: { id: machineId }, data: {
                installationXWingPublicKey: installationXWingPublicKeyFixture(machine.installationMlDsa65PublicKey!),
                metadata: encodePlainMachineStoredContent({ host: 'pool-guest', platform: 'linux', happyCliVersion: 'test',
                    homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            } });
            await db.machineGrant.create({ data: { machineId, principalKind: 'account', accountId: other.id,
                accessLevel: 'admin', createdByAccountId: owner } });
        }
        const firstId = randomUUID();
        const secondId = randomUUID();
        const sendId = randomUUID();
        const providerStarted = Promise.withResolvers<'starting'>();
        const secondWaiting = Promise.withResolvers<'waiting'>();
        const sendWaiting = Promise.withResolvers<'waiting'>();
        const finishStart = Promise.withResolvers<void>();
        const observing = Promise.withResolvers<void>();
        const refusalPublished = Promise.withResolvers<void>();
        const disconnected = Promise.withResolvers<void>();
        const quietDiscovery = Promise.withResolvers<void>();
        const operationId = randomUUID();
        const refused = outcome === 'refused' || outcome === 'refused without receipt';
        const reconnecting = outcome === 'disconnect and reconnect' || outcome === 'silent';
        const successful = outcome === 'ready' || outcome === 'policy edit' || outcome === 'second person' || outcome === 'disconnect and reconnect';
        const registerGuest = Promise.withResolvers<void>();
        const stopped = new AbortController();
        const received: Array<{ requestId: string; accountId: string | undefined }> = [];
        const method = `${machineId}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`;
        const guest = { id: 'guest', data: { clientType: 'machine-scoped', userId: owner,
            machineId, verifiedMachineInstallationId: machine.installationId }, timeout: () => ({
            emitWithAck: async (_event: string, request: { params: unknown }) => {
                const { envelope, executionAuthorization } = ExternalActionDaemonDispatchRequestSchema.parse(request.params);
                if (!envelope.requestId) throw new Error('Missing Action request id');
                received.push({ requestId: envelope.requestId, accountId: executionAuthorization?.binding.accountId });
                return createExternalActionDaemonDispatchResponseV1(prepareExternalActionResponseEnvelopeV1({
                    v: 1, actionId: 'projects.script.run', requestId: envelope.requestId, execution: { ok: true, result: { ran: true } },
                }));
            },
        }) };
        qualifyCurrentAccountStoredContentSocket(guest);
        let starts = 0;
        const controllerMethod = `${controllerId}:${MANAGED_FINITE_WAKE_RPC_METHOD}`;
        let settleStart: (() => Promise<unknown>) | undefined;
        const controllerSocket = { id: 'controller', data: { clientType: 'machine-scoped', userId: owner,
            machineId: controllerId, verifiedMachineInstallationId: controller.installationId }, timeout: (_ms: number, options?: { signal?: AbortSignal }) => ({
            emitWithAck: async (_event: string, request: { params: unknown }) => {
                const { target, actionOrigin, observation } = ManagedFiniteWakeRequestV1Schema.parse(request.params);
                if (observation) {
                    expect(observation.operationId).toBe(operationId);
                    observing.resolve();
                    const connection = controllerSocket.id;
                    if (reconnecting && connection === 'controller') {
                        await disconnected.promise;
                        throw Object.assign(new Error('Controller disconnected'), { code: 'SOCKET_DISCONNECTED' });
                    }
                    const signal = options?.signal;
                    const abort = Promise.withResolvers<void>();
                    const cancel = () => abort.resolve();
                    signal?.addEventListener('abort', cancel, { once: true });
                    if (signal?.aborted) cancel();
                    try {
                        await Promise.race([finishStart.promise, abort.promise]);
                        if (signal?.aborted) throw new Error('RPC observation cancelled');
                        return await settleStart?.();
                    } finally {
                        signal?.removeEventListener('abort', cancel);
                    }
                }
                const admission = { homeId, managedId: target.managedId, controller,
                    expectedIntentRevision: target.expectedIntentRevision, requestId: randomUUID() };
                const admitted = await admitManagedPolicy({ custodianAccountId: owner, actionOrigin,
                    input: { ...admission, purpose: { kind: 'accepted-input-start', target } } });
                if (!('presetContent' in admitted) || !admitted.presetContent) throw new Error('Expected the retained preset content');
                const { machine, presetContent } = admitted;
                const current = { ...admission, expectedIntentRevision: machine.intentRevision };
                expect((await submitManagedIntent(current)).submitted).toBe(true);
                starts++;
                providerStarted.resolve('starting');
                settleStart = async () => {
                    if (stopped.signal.aborted) return;
                    if (refused) {
                        await reportManagedIntent({ ...current, presetContent: presetContent.content, result: { kind: 'refused' } });
                        // The Home has ended the joining wait before the controller receives its report ACK.
                        await refusalPublished.promise;
                        if (outcome === 'refused without receipt') return { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
                        return { ok: false, errorCode: 'credential_unavailable', error: 'credential_unavailable' };
                    }
                    await reportManagedIntent({ ...current, presetContent: presetContent.content, result: { kind: 'confirmed' },
                        observation: { observedAt: Date.now(), availability: 'present', power: 'running', storage: 'retained' } });
                    return { ok: true, result: { kind: 'accepted', managedId: row.id, intentRevision: machine.intentRevision } };
                };
                return { ok: true, result: { status: 'accepted', operationId, machineId: controllerId } };
            },
        }) };
        qualifyCurrentAccountStoredContentSocket(controllerSocket);
        const sockets = createSocketRoomDiscoveryHarness(async room => {
            if (online.has(controllerId) && (room === `rpc:${owner}:${controllerMethod}` || room === controllerSocket.id)) return [controllerSocket];
            if (room === `rpc:${owner}:${method}`) quietDiscovery.resolve();
            if (online.has(machineId) && (room === `rpc:${owner}:${method}` || room === guest.id)) return [guest];
            return [];
        });
        const dispatch = createExternalActionDaemonDispatcher({ io: sockets, forwardRpc: request => {
            if (request.method === method) {
                const { requestId } = ExternalActionDaemonDispatchRequestSchema.parse(request.callParams).envelope;
                if (requestId === firstId) registerGuest.resolve();
                if (requestId === secondId) secondWaiting.resolve('waiting');
                if (requestId === sendId) sendWaiting.resolve('waiting');
            }
            return forwardRpcCall(request);
        } });
        const executor = createActionExecutor({ machinePoolAction: poolActionTransport([]) } as ActionExecutorDeps);
        const run = async (requestId: string) => {
            const placement = await locateProjectJob(executor, poolId, requestId);
            expect(placement).toMatchObject({ ok: true, result: { kind: 'resolved', machineId } });
            if (!placement.ok) throw new Error('Expected the Pool to choose a computer');
            const requester = requestId === secondId && other ? other : account;
            const envelope = { v: 1 as const, requestId,
                target: { kind: 'machine' as const, machineId: (placement.result as { machineId: string }).machineId },
                input: { workspace: { serverId: homeId, machineId: requester.id === owner ? controllerId : otherWorkspaceMachineId!,
                    workspaceId: 'checkout', rootPath: '/workspace' },
                    selection: { kind: 'named', name: 'test' },
                    choice: { kind: 'workers', destination: { kind: 'pool', poolId, selection: 'automatic' } } } };
            const actionId = 'projects.script.run';
            const principal = { accountId: requester.id, authority: 'present_user',
                authentication: { kind: 'account', tokenEpoch: requester.tokenEpoch } } as const;
            if (requester.id === owner) return dispatch({ actionId, principal, envelope }, { signal: stopped.signal });
            let executionAuthorization: ExternalActionExecutionAuthorizationV1 | undefined;
            await withAuthenticatedTestApp(routes => registerExternalActionRoutes(routes), async routes => {
                const token = await auth.createToken(requester.id, undefined,
                    { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
                const minted = await routes.inject({ method: 'POST', url: '/v1/actions/projects.script.run/execution-authorization',
                    headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${token}` },
                    payload: { v: 1, machineId, envelope } });
                expect(minted.statusCode, minted.statusCode === 200 ? undefined : minted.body).toBe(200);
                const root = ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
                executionAuthorization = {
                    ...root, requesterAccountContext: { kind: 'installation_sealed_v1',
                        installationId: root.binding.installationId, ciphertext: 'second-requester-box' },
                };
            }, { authentication: 'real' });
            if (!executionAuthorization) throw new Error('Expected the second requester’s minted authorization');
            return dispatch({ actionId, principal, envelope, executionAuthorization }, { signal: stopped.signal });
        };

        if (outcome === 'silent') {
            vi.stubEnv('HAPPIER_PRESENCE_MACHINE_TIMEOUT_MS', '1500');
            await db.machine.update({ where: { id: controllerId }, data: { lastActiveAt: new Date() } });
        }
        const first = run(firstId);
        let second: ReturnType<typeof run> | undefined;
        let send: ReturnType<typeof run> | undefined;
        try {
            expect(await Promise.race([providerStarted.promise, first])).toBe('starting');
            await Promise.race([observing.promise, first.then(() => { throw new Error('Start settled before its observation'); })]);
            if (outcome !== 'quiet waiter') {
                second = run(secondId);
                expect(await Promise.race([secondWaiting.promise, second])).toBe('waiting');
            }
            if (!successful) {
                const session = await db.session.create({ data: { accountId: owner, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
                expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: owner, sessionId: session.id,
                    machineId, data: 'session-key' }))).toMatchObject({ ok: true });
                send = dispatch({ actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, principal: { accountId: owner, authority: 'present_user',
                    authentication: { kind: 'account', tokenEpoch: account.tokenEpoch } },
                    envelope: { v: 1, requestId: sendId, target: { kind: 'machine', machineId },
                        input: { sessionId: session.id, message: 'Send while the controller starts the computer', localId: randomUUID(),
                            requestedAction: { v: 1, kind: 'send_now' }, reply: 'none' } },
                }, { signal: stopped.signal });
                expect(await Promise.race([sendWaiting.promise, send])).toBe('waiting');
            }
            expect(starts).toBe(1);
            expect(received).toEqual([]);
            if (outcome === 'quiet waiter') {
                await Promise.race([quietDiscovery.promise, send!.then(() => { throw new Error('Send settled before discovery'); })]);
                let reads = 0;
                const unobserve = observeSqliteRequests({ before: request => {
                    if (/^(find|count|aggregate|groupBy|queryRaw)/.test(request.action)) reads++;
                } });
                try {
                    const alive = await Promise.race([new Promise(resolve => setTimeout(resolve, 1_000, 'waiting')), send!]);
                    expect(alive).toBe('waiting');
                } finally { unobserve(); }
                console.info(`Quiet waiter DB reads per second: ${reads}`);
                expect(reads).toBe(0);
                return;
            }
            if (reconnecting) {
                online.delete(controllerId);
                await recordMachineDisconnect({ accountId: owner, machineId: controllerId }, async () => true, async () => {});
                disconnected.resolve();
                // Give an erroneous immediate-disconnect refusal time to settle on either invocation.
                expect(await Promise.race([new Promise(resolve => setTimeout(resolve, 125, 'waiting')), first, second!])).toBe('waiting');
                if (outcome === 'disconnect and reconnect') {
                    controllerSocket.id = 'controller-reconnected';
                    await db.machine.update({ where: { id: controllerId }, data: { active: true, lastActiveAt: new Date() } });
                    online.add(controllerId);
                    publishSocketRoomJoin(sockets, `rpc:${owner}:${controllerMethod}`);
                }
            }
            if (outcome === 'policy edit') {
                await admitManagedControl({ actorAccountId: owner, custodianAccountId: owner, input: {
                    action: MANAGED_RETENTION_UPDATE_ACTION_ID_V1, requestId: randomUUID(), input: { homeId,
                        managedId: row.id, expectedIntentRevision: row.intentRevision + 1,
                        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true } } });
                expect(await Promise.race([new Promise(resolve => setTimeout(resolve, 125, 'waiting')), second!])).toBe('waiting');
            }
            if (outcome === 'revoked') {
                expect(await inTx(tx => revokeMachineInTx(tx, { accountId: owner, machineId: controllerId }))).toMatchObject({ ok: true });
                online.delete(controllerId);
            }
            if (outcome === 'guest revoked') {
                expect(await inTx(tx => revokeMachineInTx(tx, { accountId: owner, machineId }))).toMatchObject({ ok: true });
            }
            if (successful || refused || outcome === 'ready guest replaced') finishStart.resolve();
            if (outcome === 'ready guest replaced') {
                await Promise.race([registerGuest.promise, first.then(() => { throw new Error('Start settled before guest registration'); })]);
                const replacementMachineId = await computer();
                expect(await inTx(tx => applyMachineReplacement({ tx, accountId: owner, oldMachineId: machineId,
                    replacementMachineId, reason: 'replacement', source: 'manual', actorUserId: owner }))).toMatchObject({ status: 'applied' });
            }
            if (refused) {
                expect(await second).toMatchObject({ failureCause: { nativeErrorReason: 'managed_start_failed' } });
                refusalPublished.resolve();
            }
            if (successful) {
                await Promise.race([registerGuest.promise, first.then(() => { throw new Error('Start failed before guest registration'); })]);
                await db.machine.update({ where: { id: machineId }, data: { active: true, lastActiveAt: new Date() } });
                online.add(machineId);
                publishSocketRoomJoin(sockets, `rpc:${owner}:${method}`);
                expect(await Promise.all([first, second])).toMatchObject([firstId, secondId].map(requestId => ({
                    kind: 'response', prepared: { response: { requestId } },
                })));
                expect(received.sort((a, b) => a.requestId.localeCompare(b.requestId))).toEqual([
                    { requestId: firstId, accountId: owner }, { requestId: secondId, accountId: other ? other.id : owner },
                ].sort((a, b) => a.requestId.localeCompare(b.requestId)));
            } else {
                const settled = new Map<string, Awaited<ReturnType<typeof run>>>();
                const outcomes = Promise.all([first, second!, send!].map(async (pending, index) => {
                    settled.set(['first', 'second', 'send'][index]!, await pending);
                }));
                await vi.waitFor(() => expect([...settled.keys()].sort()).toEqual(['first', 'second', 'send']), { timeout: 3_000 });
                await outcomes;
                const joinedReason = outcome === 'revoked' || outcome === 'silent' ? 'controller_unavailable' : 'managed_start_failed';
                expect(settled.get('first')).toMatchObject({ kind: 'placement_error',
                    failureCause: { nativeErrorReason: outcome === 'refused' ? 'credential_unavailable' : joinedReason } });
                for (const role of ['second', 'send']) expect(settled.get(role)).toMatchObject({
                    kind: 'placement_error', code: 'target_unavailable',
                    failureCause: { phase: 'machines.managed.wake',
                        nativeErrorReason: joinedReason },
                });
                expect(received).toEqual([]);
            }
            expect(starts).toBe(1);
            await expect(db.managedMachine.findUniqueOrThrow({ where: { id: row.id } }))
                .resolves.toMatchObject({ intentRevision: row.intentRevision + (outcome === 'policy edit' ? 2 : 1) });
        } finally {
            stopped.abort();
            disconnected.resolve();
            finishStart.resolve();
            refusalPublished.resolve();
            await Promise.allSettled([first, second, send]);
            await stopLocalMachinePresenceTimeout();
            vi.unstubAllEnvs();
        }
    });

    it.each(['ready', 'refused', 'guest revoked'] as const)('joins an admitted Home wake for concurrent Pool Project jobs (%s)', async outcome => {
        const presetId = await savePreset();
        const poolId = await savePool([presetMember(presetId)]);
        const sourceMachineId = await computer();
        const machineId = await poolComputer(poolId, presetId, 'full');
        await stopPoolComputer(machineId, presetId);
        const machine = await db.machine.update({ where: { id: machineId }, data: {
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: {
                externalActionExecutionAuthorization: { protocolVersions: [1] },
                projectFiniteExecution: { protocolVersions: [1] },
                requesterExecutionIsolation: { protocolVersions: [1] },
            },
        } });
        const account = await db.account.findUniqueOrThrow({ where: { id: owner } });
        const calls: string[] = [];
        const executor = createActionExecutor({ machinePoolAction: poolActionTransport(calls) } as ActionExecutorDeps);
        const requestIds = [randomUUID(), randomUUID()];
        const placements = await Promise.all(requestIds.map(id => locateProjectJob(executor, poolId, id)));
        expect(calls.sort()).toEqual(['machines.pools.get', 'machines.pools.get', 'machines.pools.resolve', 'machines.pools.resolve']);
        const method = `${machineId}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`;
        const guestRequests: string[] = [];
        const guest = { id: 'guest', data: { clientType: 'machine-scoped', userId: owner,
            machineId, verifiedMachineInstallationId: machine.installationId }, timeout: () => ({
            emitWithAck: async (_event: string, request: { method: string; params: unknown }) => {
                expect(request.method).toBe(method);
                const { envelope } = ExternalActionDaemonDispatchRequestSchema.parse(request.params);
                if (!envelope.requestId) throw new Error('Missing Action request id');
                guestRequests.push(envelope.requestId);
                return createExternalActionDaemonDispatchResponseV1(prepareExternalActionResponseEnvelopeV1({
                    v: 1, actionId: 'projects.script.run', requestId: envelope.requestId, execution: { ok: true, result: { ran: true } },
                }));
            },
        }) };
        qualifyCurrentAccountStoredContentSocket(guest);
        const sockets = createSocketRoomDiscoveryHarness(async room =>
            online.has(machineId) && (room === `rpc:${owner}:${method}` || room === guest.id) ? [guest] : []);
        let callsWaiting = 0;
        const firstWaiting = Promise.withResolvers<void>();
        const bothWaiting = Promise.withResolvers<void>();
        const cancellation = new AbortController();
        const powerStarts: string[] = [];
        const workerErrors: unknown[] = [];
        const guestDiscovery = Promise.withResolvers<void>();
        const dispatch = createExternalActionDaemonDispatcher({ io: sockets, forwardRpc: async request => {
            if (++callsWaiting === 1) firstWaiting.resolve();
            if (callsWaiting === requestIds.length) {
                const worker = startHostedPresetWorker({
                    readMachinePresence: async () => ({ state: 'known', machineIds: online }),
                    wakeStoppedMachine: async ({ enrolledMachineId }) => {
                        powerStarts.push(enrolledMachineId);
                        if (outcome === 'refused') throw new ManagedMachineNativeRefusal('credential_unavailable');
                        if (outcome === 'guest revoked') {
                            expect(await inTx(tx => revokeMachineInTx(tx, { accountId: owner, machineId }))).toMatchObject({ ok: true });
                            guestDiscovery.resolve();
                            return;
                        }
                        await db.machine.update({ where: { id: machineId }, data: { active: true, lastActiveAt: new Date() } });
                        online.add(machineId);
                    },
                    onError: error => workerErrors.push(error),
                });
                try { await worker.settled(); bothWaiting.resolve(); }
                catch (error) { bothWaiting.reject(error); }
                finally { await worker.stop(); }
            }
            await bothWaiting.promise;
            return forwardRpcCall(request);
        } });
        const pending = Promise.all(placements.map(async (placement, i) => {
            if (i !== 0) await firstWaiting.promise;
            expect(placement).toMatchObject({ ok: true, result: { kind: 'resolved', machineId } });
            if (!placement.ok) throw new Error('Expected the Pool to choose a computer');
            const selected = placement.result as { machineId: string };
            return dispatch({ actionId: 'projects.script.run', principal: { accountId: owner, authority: 'present_user',
                authentication: { kind: 'account', tokenEpoch: account.tokenEpoch } },
                envelope: { v: 1, requestId: requestIds[i]!, target: { kind: 'machine', machineId: selected.machineId },
                    input: { workspace: { serverId: homeId, machineId: sourceMachineId, workspaceId: 'checkout', rootPath: '/workspace' },
                        selection: { kind: 'named', name: 'test' },
                        choice: { kind: 'workers', destination: { kind: 'pool', poolId, selection: 'automatic' } } } },
            }, { signal: cancellation.signal }).then(result => {
                if (callsWaiting < requestIds.length) {
                    cancellation.abort();
                    firstWaiting.resolve();
                    bothWaiting.resolve();
                }
                return result;
            });
        }));
        let results: Awaited<typeof pending>;
        try {
            if (outcome === 'guest revoked') {
                await Promise.race([guestDiscovery.promise, pending]);
                let done = false;
                void pending.then(() => { done = true; }, () => { done = true; });
                await vi.waitFor(() => expect(done).toBe(true), { timeout: 3_000 });
            }
            results = await pending;
        } finally {
            cancellation.abort();
            await Promise.allSettled([pending]);
        }
        expect(powerStarts, JSON.stringify({ results, workerErrors })).toEqual([machineId]);
        if (outcome === 'ready') {
            expect(workerErrors).toEqual([]);
            expect(guestRequests.sort()).toEqual([...requestIds].sort());
            expect(results).toMatchObject([{ kind: 'response' }, { kind: 'response' }]);
        } else {
            expect(guestRequests).toEqual([]);
            for (const result of results) expect(result).toMatchObject({
                kind: 'placement_error', code: 'target_unavailable',
                failureCause: { phase: 'machines.managed.wake',
                    nativeErrorReason: outcome === 'refused' ? 'credential_unavailable' : 'managed_start_failed' },
            });
        }
    }, 20_000);
});
