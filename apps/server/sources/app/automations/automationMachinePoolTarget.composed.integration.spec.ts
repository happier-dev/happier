import { randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { readMachinePresetRecipientCensus } from '@/app/machines/managed/machinePresetService';
import { readStoredPresetLaunch, storeOpaquePresetLaunch } from '@/app/machines/managed/managedMachineProjection';
import { ManagedMachineNativeRefusal } from '@happier-dev/cli-common/machines/managed/controllerErrors';
import { createExternalActionDaemonDispatchResponseV1, ExternalActionDaemonDispatchRequestSchema, prepareExternalActionResponseEnvelopeV1 } from '@happier-dev/protocol/actions';
import { createExternalActionDaemonDispatcher, EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1 } from '@/app/api/socket/externalActionDispatcher';
import { forwardRpcCall } from '@/app/api/socket/rpc/forwardRpcCall';
import { qualifyCurrentAccountStoredContentSocket } from '@/app/api/testkit/accountStoredContentCompatibility';
import { createSocketRoomDiscoveryHarness } from '@/app/api/testkit/socketHarness';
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
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { startHostedPresetWorker, type HostedPresetSandboxProvisioner } from '@/app/workers/hostedPresetWorker';
import { readHomeStartWakeTargetsInTx } from '@/app/machines/managed/managedWake';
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
import { AutomationRunTargetUnavailableError, createAutomation, runAutomationNow } from './automationCrudService';
import { prepareMachineRunsEndPoolSelections } from './automationRunLifecycleAdmission';
import { cancelAutomationRun } from './automationRunService';
import { encodeAutomationSessionLifecycleConfiguration } from './automationSessionLifecycleConfigurationCodec';
import { emitHostedPresetWake } from './automationScheduleWake';
import { runAutomationScheduleWorkerPass } from './automationScheduleWorker';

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
            installationPublicKey: new Uint8Array(tweetnacl.sign.keyPair().publicKey), metadata: encodePlainMachineStoredContent({}),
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
        return { run, movedOn: after.nextRunAt!.getTime() > nextRunAt!.getTime() };
    };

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

    it('asks for one new computer for the Pool, and a retry finds the same one also when the Pool is full', async () => {
        const presetId = await savePreset();
        const poolId = await savePool([presetMember(presetId)]);
        // Free, from the same setup, but not this Pool's.
        const outside = await poolComputer(poolId, presetId, 'full');
        await db.managedMachine.updateMany({ where: { enrolledMachineId: outside }, data: { machinePoolId: null } });
        await db.machine.update({ where: { id: outside }, data: { managedActivityKind: 'idle', lastActiveAt: new Date() } });
        const [first, second] = [await schedule(poolId), await schedule(poolId)];
        const { run } = await fire(first);
        expect(run).toMatchObject({ state: 'queued', assignments: [], admittedPresetPlacement: { kind: 'hosted', homeId, presetId, poolId } });
        // Due in the same moment: both were promised a place before either computer existed.
        const waiting = await db.automationRun.findFirst({ where: { automationId: second } }) ?? (await fire(second)).run;

        const made: string[] = [];
        let broken = true;
        const provisionSandbox: HostedPresetSandboxProvisioner = async ({ managed }) => {
            made.push(managed.id);
            if (broken) throw new Error('The provider did not answer');
            return { nativeResource: { vmId: randomUUID() }, installationPublicKey: tweetnacl.sign.keyPair().publicKey };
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

    it('shows a Run that names the reason when the Pool has no computer, and goes on with the next time', async () => {
        const offline = await computer();
        online.clear();
        const poolId = await savePool([{ machineId: offline, priorityTier: 0, enabled: true }]);
        const automationId = await schedule(poolId);
        expect(await fire(automationId)).toMatchObject({ movedOn: true, run: { state: 'failed', errorCode: 'pool_no_available_machine', assignments: [] } });
        await expect(runAutomationNow({ accountId: owner, automationId, io, idempotencyKey: randomUUID() }))
            .rejects.toBeInstanceOf(AutomationRunTargetUnavailableError);

        online.add(offline);
        expect((await fire(automationId)).run).toMatchObject({ state: 'queued', assignments: [{ machineId: offline }] });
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
            return { admin, presetOwner, controller, presetId: id };
        };
        const save = (presetId: string, accountId = owner, enabled = true) => createAutomation({ accountId, input: {
            automationId: randomUUID(), name: 'Nightly', enabled, assignments: [],
            executionRecipe: { ...createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '~', prompt: 'Check' }),
                presetTarget: { homeId, presetId } },
            triggers: [{ triggerId: AutomationTriggerIdSchema.parse(randomUUID()), trigger: { kind: 'schedule', enabled: true,
                schedule: { kind: 'interval', scheduleExpr: null, everyMs: 60_000, timezone: null } } }],
        } });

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

        it('ends a previously saved Run when its Team Preset stops lending the controller', async () => {
            const { presetId, admin } = await teamPreset();
            const { id } = await save(presetId);
            expect(await post('/v1/machines/presets/update', { homeId, id: presetId, expectedRevision: 0,
                patch: { teamAcquireDelegated: false } }, admin)).toMatchObject({ kind: 'saved' });

            expect(await fire(id)).toMatchObject({ movedOn: true, run: { state: 'failed',
                errorCode: 'permission_denied', assignments: [], managedCreationId: null } });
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

    it.each(['ready', 'refused'] as const)('joins an admitted Home wake for concurrent Pool Project jobs (%s)', async outcome => {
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
        const dispatch = createExternalActionDaemonDispatcher({ io: sockets, forwardRpc: async request => {
            if (++callsWaiting === 1) firstWaiting.resolve();
            if (callsWaiting === requestIds.length) {
                const worker = startHostedPresetWorker({
                    readMachinePresence: async () => ({ state: 'known', machineIds: online }),
                    wakeStoppedMachine: async ({ enrolledMachineId }) => {
                        powerStarts.push(enrolledMachineId);
                        if (outcome === 'refused') throw new ManagedMachineNativeRefusal('credential_unavailable');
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
        const results = await Promise.all(placements.map(async (placement, i) => {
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
        expect(powerStarts, JSON.stringify({ results, workerErrors })).toEqual([machineId]);
        if (outcome === 'ready') {
            expect(workerErrors).toEqual([]);
            expect(guestRequests.sort()).toEqual([...requestIds].sort());
            expect(results).toMatchObject([{ kind: 'response' }, { kind: 'response' }]);
        } else {
            expect(guestRequests).toEqual([]);
            for (const result of results) expect(result).toMatchObject({
                kind: 'placement_error', code: 'target_unavailable',
                failureCause: { phase: 'machines.managed.wake', nativeErrorReason: 'credential_unavailable' },
            });
        }
    }, 20_000);
});
