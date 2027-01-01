import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createManagedPolicyProofV1 } from '@happier-dev/protocol/machines/managed/managedPolicySignature';
import { randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { encodeManagedPolicyProofV1, MANAGED_POLICY_PROOF_HEADER, PluginManifestV2Schema, serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol';
import {
    projectAutomationSessionLifecycleStructuralTrigger,
    type AutomationSessionLifecycleTrigger,
} from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { parseAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import {
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
} from '@happier-dev/protocol/machines/machineStoredContent';

import { encodeAutomationSessionLifecycleConfiguration } from '@/app/automations/automationSessionLifecycleConfigurationCodec';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { createAccountSignInInTx } from '@/app/auth/accountSignIns';
import { eventRouter } from '@/app/events/eventRouter';
import type { ClientConnection } from '@/app/events/eventPayloadTypes';
import { setMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { serializeManagedInputRuntime } from '@/app/machines/machineSerialization';
import type { MachineDaemonPresenceSocketServer } from '@/app/machines/machineDaemonPresence';
import { storeOpaquePresetLaunch } from '@/app/machines/managed/managedMachineProjection';
import { reportManagedIntent } from '@/app/machines/managed/managedMutations';
import { createPluginAvailabilityOperations } from '@/app/plugins/availability/operations';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { readSessionPlacementLifecycleReason } from '@/app/session/messages/sessionInputAdmission';
import { applySessionTurnMutation } from '@/app/session/sessionWriteService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';

const TEST_SERVER_ID = 'srv_00000000000000000000000000000000';
const PLAIN_DATA_KEY_BYTES = new Uint8Array(privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER));
const PRESENT_USER_AUTH = createPresentUserSessionAccessAuthentication();

type ObservedQuery = Readonly<{
    model?: string;
    action: string;
    args: unknown;
    transactionId?: string;
    isReadClient: boolean;
}>;

function readRecordField(value: unknown, key: string): unknown {
    if (typeof value !== 'object' || value === null || !(key in value)) return undefined;
    return (value as Record<string, unknown>)[key];
}

function isDeletedMachineSessionScan(query: ObservedQuery, machineId: string): boolean {
    if (query.model !== 'Session' || query.action !== 'findMany') return false;
    const where = readRecordField(query.args, 'where');
    const target = readRecordField(where, 'runtimeMachineTarget');
    return readRecordField(target, 'equals') === machineId;
}

function isInstalledPublisherMachineLookup(query: ObservedQuery, machineId: string): boolean {
    if (query.model !== 'Machine' || query.action !== 'findUnique') return false;
    const where = readRecordField(query.args, 'where');
    const select = readRecordField(query.args, 'select');
    if (typeof select !== 'object' || select === null) return false;
    // Match the exact 4-field select of readInstalledMachinePublishersInTx so we do not
    // conflate it with markManagedMachineOfflineInTx -> lockMachinePresenceInTx's 8-field
    // SQLite presence-lock lookup (which also selects id, active, lastActiveAt, kind).
    const keys = Object.keys(select as Record<string, unknown>);
    return (
        readRecordField(where, 'id') === machineId
        && keys.length === 4
        && readRecordField(select, 'accountId') === true
        && readRecordField(select, 'installationId') === true
        && readRecordField(select, 'revokedAt') === true
        && readRecordField(select, 'replacedByMachineId') === true
    );
}

describe('W9-2 — Owned finalisation reportManagedIntent publisher scan deduplication & parallel pool prep (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;
    let observedSql: string[] = [];

    async function observeOperation<T>(run: () => Promise<T>) {
        observedSql = [];
        const queries: ObservedQuery[] = [];
        const writerClient = Reflect.get(Reflect.get(db, '_requestHandler'), 'client');
        const stop = observeSqliteRequests({
            before: ({ model, action, args, transactionId, client }) => {
                queries.push({
                    model,
                    action,
                    args,
                    transactionId,
                    isReadClient: client !== writerClient,
                });
            },
        });
        try {
            const result = await run();
            return { result, queries, sqlStatements: [...observedSql] };
        } finally {
            stop();
        }
    }

    async function seedPlainAccount(label: string) {
        const account = await db.account.create({
            data: { publicKey: `${label}-${randomUUID()}`, encryptionMode: 'plain' },
            select: { id: true },
        });
        return account.id;
    }

    async function seedInstalledMachine(accountId: string, prefix: string) {
        const machineId = `${prefix}-${randomUUID()}`;
        const installationId = randomUUID();
        const keys = installationKeyPairFixture();
        await db.machine.create({
            data: {
                id: machineId,
                accountId,
                active: true,
                metadata: encodePlainMachineStoredContent({
                    host: `${prefix}-host`,
                    platform: 'linux',
                    happyCliVersion: '0.3.0',
                    homeDir: '/home/test',
                    happyHomeDir: '/home/test/.happier',
                }),
                dataEncryptionKey: PLAIN_DATA_KEY_BYTES,
                installationId,
                installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
            },
        });
        return { machineId, installationId, keys };
    }

    async function seedBoundPublisherSession(params: Readonly<{
        accountId: string;
        machineId: string;
        installationId: string;
        tagPrefix: string;
        withActiveTurn?: boolean;
    }>) {
        const suffix = randomUUID();
        const session = await db.session.create({
            data: {
                accountId: params.accountId,
                tag: `${params.tagPrefix}-${suffix}`,
                encryptionMode: 'plain',
                metadata: '{}',
            },
            select: { id: true, accountId: true },
        });
        await db.accessKey.create({
            data: {
                accountId: params.accountId,
                machineId: params.machineId,
                sessionId: session.id,
                data: 'encrypted',
            },
        });
        const presence = createSessionPublisherPresence();
        const registered = await presence.registerPublisher({
            socket: {},
            binding: {
                accountId: params.accountId,
                machineId: params.machineId,
                sessionId: session.id,
            },
            completeActivitySnapshot: { state: 'active', activeCount: 1 },
        });
        expect(registered.status).toBe('registered');

        let turnId: string | undefined;
        if (params.withActiveTurn) {
            turnId = `turn-${suffix}`;
            const turnResult = await applySessionTurnMutation({
                actorUserId: params.accountId,
                authentication: PRESENT_USER_AUTH,
                mutation: {
                    v: 1,
                    sessionId: session.id,
                    mutationId: `begin-${suffix}`,
                    action: 'begin',
                    turnId,
                    observedAt: Date.now() - 1_000,
                    initiator: 'user',
                    workDepth: 2,
                },
            });
            expect(turnResult).toMatchObject({ ok: true, didApply: true });
        }

        const stored = await db.session.findUniqueOrThrow({
            where: { id: session.id },
            select: { id: true, active: true, runtimeMachineTarget: true },
        });
        expect(stored.active).toBe(true);
        expect(stored.runtimeMachineTarget).toMatchObject({
            homeId: TEST_SERVER_ID,
            accountId: params.accountId,
            sessionId: session.id,
            machineId: params.machineId,
            installationId: params.installationId,
        });

        return { sessionId: session.id, turnId, suffix };
    }

    async function seedManagedMachineWithSubmittedIntent(params: Readonly<{
        custodianAccountId: string;
        enrolledMachineId: string;
        intent: 'delete' | 'stop' | 'start' | 'rebuild';
    }>) {
        const controller = await seedInstalledMachine(params.custodianAccountId, 'native-controller');
        const provider = { pluginId: 'fixture.machine', localId: 'sandbox' } as const;
        const resource = {
            contributionRef: provider,
            schemaVersion: 1,
            value: { id: `native-${randomUUID()}` },
        };
        const managed = await db.managedMachine.create({
            data: {
                homeId: TEST_SERVER_ID,
                custodianAccountId: params.custodianAccountId,
                controllerMachineId: controller.machineId,
                controllerInstallationId: controller.installationId,
                admittedActionRequestId: `create-${randomUUID()}`,
                admittedInput: {},
                launch: {
                    provider,
                    schemaVersion: 1,
                    name: 'Sandbox',
                    choices: {},
                },
                resource,
                retention: { kind: 'until-delete' },
                wakeOnAcceptedMessage: false,
                allocation: 'bound',
                enrolledMachineId: params.enrolledMachineId,
            },
            select: { id: true },
        });
        const report = {
            homeId: TEST_SERVER_ID,
            managedId: managed.id,
            expectedIntentRevision: 0,
            requestId: `${params.intent}-${randomUUID()}`,
            controller: {
                machineId: controller.machineId,
                installationId: controller.installationId,
            },
        };
        await db.managedMachine.update({
            where: { id: managed.id },
            data: {
                admittedInput: {
                    submittedEffect: { ...report, intent: params.intent },
                },
            },
        });
        return { managedId: managed.id, report, resource, controllerKeys: controller.keys };
    }

    async function attachParentTurnCancelledPoolWorkflowTrigger(params: Readonly<{
        accountId: string;
        sessionId: string;
        turnId: string;
        presetId: string;
    }>) {
        const workflowRecipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
            v: 2,
            templateVersion: 1,
            triggerEvidence: null,
            workflow: {
                t: 'plain',
                v: {
                    workspace: { directory: '/tmp/w9-2-finalisation' },
                    executionTarget: { kind: 'session' },
                },
            },
        });
        if (workflowRecipe.kind === 'contentInvalid') {
            throw new Error('Expected valid workflow recipe');
        }
        const parsed = parseAutomationStoredWorkflowDefinitionRecipeV2(workflowRecipe.serialized);
        if (parsed.kind !== 'available') {
            throw new Error('Expected available workflow recipe');
        }
        const withPreset = serializeAutomationStoredWorkflowDefinitionRecipeV2({
            ...parsed.recipe,
            presetTarget: { homeId: TEST_SERVER_ID, presetId: params.presetId },
        });
        if (withPreset.kind === 'contentInvalid') {
            throw new Error('Expected valid preset-targeted workflow recipe');
        }
        const automation = await db.automation.create({
            data: {
                accountId: params.accountId,
                name: `Pool finalisation ${randomUUID()}`,
                enabled: true,
                targetType: null,
                templateCiphertext: withPreset.serialized,
                templateVersion: 1,
                workflowDefinitionId: 'builtin:keep-going',
            },
            select: { id: true },
        });
        const assignmentMachineId = `assignment-${randomUUID()}`;
        await db.machine.create({
            data: { id: assignmentMachineId, accountId: params.accountId, metadata: '{}' },
        });
        await db.automationAssignment.create({
            data: { automationId: automation.id, machineId: assignmentMachineId, enabled: true },
        });
        const definition: AutomationSessionLifecycleTrigger = {
            kind: 'sessionLifecycle',
            subject: { kind: 'session', serverId: TEST_SERVER_ID, sessionId: params.sessionId },
            events: ['parentTurnCancelled'],
            policy: { kind: 'currentTurn', sourceTurnId: params.turnId },
        };
        const lifecycle = encodeAutomationSessionLifecycleConfiguration(
            projectAutomationSessionLifecycleStructuralTrigger(definition),
        );
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        await db.automationTrigger.create({
            data: {
                id: triggerId,
                automationId: automation.id,
                kind: 'sessionLifecycle',
                revision: 1,
                enabled: true,
                deletedAt: null,
                definitionEnvelope: JSON.stringify(
                    sealAutomationTriggerDefinitionStoredEnvelopeV1({
                        mode: 'plain',
                        binding: {
                            v: 1,
                            automationId: automation.id,
                            triggerId,
                            triggerRevision: 1,
                            triggerKind: 'sessionLifecycle',
                        },
                        definition,
                    }),
                ),
                ...lifecycle,
            },
        });
        return { automationId: automation.id, triggerId };
    }

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w9-2-delete-finalisation-',
            sqliteConnectionLimit: 2,
            initAuth: true,
            initEncrypt: true,
            initFiles: false,
            onSqliteStatementAttempt: (sql) => {
                observedSql.push(sql);
            },
        });
    }, 600_000);

    beforeEach(() => {
        harness?.resetEnv({ HAPPIER_SERVER_IDENTITY_ID: TEST_SERVER_ID });
    });

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        await db.automationRunEvent.deleteMany();
        await db.automationRunAssignment.deleteMany();
        await db.automationRun.deleteMany();
        await db.automationTrigger.deleteMany();
        await db.automationAssignment.deleteMany();
        await db.automation.deleteMany();
        await db.managedMachine.deleteMany();
        await db.managedMachinePreset.deleteMany();
        await db.machinePoolMember.deleteMany();
        await db.machinePool.deleteMany();
        await db.homeAdministrationEvent.deleteMany();
        await db.sessionTurnMutationReceipt.deleteMany();
        await db.sessionTurn.deleteMany();
        await db.sessionGrant.deleteMany();
        await db.accessKey.deleteMany();
        await db.session.deleteMany();
        await db.accountChange.deleteMany();
        await db.machineGrant.deleteMany();
        await db.userRelationship.deleteMany();
        await db.machine.deleteMany();
        await db.account.deleteMany();
    });

    it('drops the plugin declarations of a cloud computer only once its deletion is confirmed', async () => {
        const accountId = await seedPlainAccount('owner');
        const guest = await seedInstalledMachine(accountId, 'managed-guest');
        const surviving = await seedInstalledMachine(accountId, 'surviving-machine');
        const operations = createPluginAvailabilityOperations();
        for (const [machine, version] of [[surviving, '2.0.0'], [guest, '1.0.0']] as const) {
            await operations.claimCollectionWriters({ accountId, publisher: machine, input: { manifest: PluginManifestV2Schema.parse({
                schemaVersion: 2, id: 'com.example.cloud', version, displayName: 'Cloud', engines: { happier: '^1.0.0' }, contributes: {} }) } });
        }
        const read = async () => ({
            machines: (await operations.readIntent({ accountId, input: { pluginId: 'com.example.cloud' } })).machineDeclarations?.map(entry => entry.machineId).sort(),
            bodies: await db.accountPluginDeclarationBody.count({ where: { accountId } }),
        });
        const { report } = await seedManagedMachineWithSubmittedIntent({ custodianAccountId: accountId,
            enrolledMachineId: guest.machineId, intent: 'delete' });
        await reportManagedIntent({ ...report, result: { kind: 'unknown' }, observation: { observedAt: 100, availability: 'present', power: 'stopped' } });
        expect(await read()).toEqual({ machines: [guest.machineId, surviving.machineId].sort(), bodies: 2 });
        await reportManagedIntent({ ...report, result: { kind: 'confirmed' }, observation: { observedAt: 200, availability: 'absent' } });
        expect(await read()).toEqual({ machines: [surviving.machineId], bodies: 1 });
    });

    it.each(['plain', 'e2ee'] as const)('closes the connections a deleted cloud computer opened with its own sign-in (%s Account)', async encryptionMode => {
        const accountId = await seedPlainAccount('owner');
        await db.account.update({ where: { id: accountId }, data: { encryptionMode } });
        const guest = await seedInstalledMachine(accountId, 'managed-guest');
        const [guestSignIn, phoneSignIn] = await inTx(async tx => [
            await createAccountSignInInTx(tx, { accountId, kind: 'terminal' }),
            await createAccountSignInInTx(tx, { accountId, kind: 'account' }),
        ]);
        await db.machine.update({ where: { id: guest.machineId }, data: { signInId: guestSignIn } });
        // The socket transport is the outside boundary; admission stamps each socket with its sign-in.
        const open = new Set([guestSignIn, phoneSignIn]);
        const connections = [...open].map((signInId): ClientConnection => ({ connectionType: 'user-scoped', userId: accountId,
            socket: { id: signInId, connected: true, data: { userId: accountId, clientType: 'user-scoped', signInId },
                emit: () => true, disconnect: () => { open.delete(signInId); } } as unknown as ClientConnection['socket'] }));
        const { report } = await seedManagedMachineWithSubmittedIntent({ custodianAccountId: accountId,
            enrolledMachineId: guest.machineId, intent: 'delete' });
        for (const connection of connections) eventRouter.addConnection(accountId, connection);
        try {
            // While nobody knows that it is gone, it stays connected and manageable.
            await reportManagedIntent({ ...report, result: { kind: 'unknown' }, observation: { observedAt: 100, availability: 'present', power: 'running' } });
            expect([...open]).toEqual([guestSignIn, phoneSignIn]);
            await reportManagedIntent({ ...report, result: { kind: 'confirmed' }, observation: { observedAt: 200, availability: 'absent' } });
            expect([...open]).toEqual([phoneSignIn]);
        } finally { for (const connection of connections) eventRouter.removeConnection(accountId, connection); }
        // The row stays, so an old Session still opens and names its computer; readers learn that it is gone.
        const row = await db.machine.findUniqueOrThrow({ where: { id: guest.machineId }, include: { managedResource: true } });
        expect(row).toMatchObject({ signInId: null, revokedAt: null });
        expect(serializeManagedInputRuntime(row)).toMatchObject({ state: 'absent', nativeReady: false });
        // While a rebuild swaps the resource the old one is absent too, but the computer is not gone.
        expect(serializeManagedInputRuntime({ ...row, managedResource: { ...row.managedResource!, allocation: 'bound',
            admittedInput: { submittedEffect: { ...report, intent: 'rebuild' } } } }))
            .toMatchObject({ state: null, nativeReady: false });
    });

    it.each([
        { intent: 'start', observedAt: 200, ended: true },
        { intent: 'start', observedAt: 50, ended: false },
        { intent: 'rebuild', observedAt: 200, ended: false },
    ] as const)('settles guest custody only on a fresh terminal absence ($intent at $observedAt)', async ({ intent, observedAt, ended }) => {
        const accountId = await seedPlainAccount('owner');
        const guest = await seedInstalledMachine(accountId, 'absent-guest');
        const other = await seedInstalledMachine(accountId, 'alternate');
        const signInId = await inTx(tx => createAccountSignInInTx(tx, { accountId, kind: 'terminal' }));
        await db.machine.update({ where: { id: guest.machineId }, data: { signInId, active: false } });
        const ops = createPluginAvailabilityOperations();
        const pluginId = 'com.example.cloud';
        await ops.claimCollectionWriters({ accountId, publisher: guest, input: { manifest: PluginManifestV2Schema.parse({
            schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Cloud', engines: { happier: '^1.0.0' }, contributes: {},
        }) } });
        const now = new Date();
        const assigned = [{ machineId: guest.machineId, priority: 0 }, { machineId: other.machineId, priority: 1 }];
        const sole = await db.automationRun.create({ data: {
            accountId, originKind: 'direct', causeKind: null, state: 'running', scheduledAt: now, dueAt: now, startedAt: now,
            claimedByMachineId: guest.machineId, claimedAt: now, leaseExpiresAt: now, attempt: 1,
            workflowCustodyState: 'pending', workflowAcceptedSnapshotEnvelope: '{}', workflowCheckpointEnvelope: '{}',
            assignments: { create: assigned.slice(0, 1) },
            workflowInvocations: { create: { id: randomUUID(), sequence: 0n, parentRecordId: null, memberOrdinal: 0n,
                attempt: 0n, lifecycle: 'running', contentEnvelope: '{}' } },
        } });
        const alternate = await db.automationRun.create({ data: {
            accountId, originKind: 'direct', causeKind: null, state: 'queued', scheduledAt: now, dueAt: now, workflowCustodyState: 'pending', workflowAcceptedSnapshotEnvelope: '{}', assignments: { create: assigned },
        } });
        const { managedId, report, resource, controllerKeys } = await seedManagedMachineWithSubmittedIntent({
            custodianAccountId: accountId, enrolledMachineId: guest.machineId, intent,
        });
        const parked = { observedAt: 100, availability: 'present', power: 'stopped' };
        await db.managedMachine.update({ where: { id: managedId }, data: { desired: intent, observation: parked } });
        const path = '/v1/machines/managed/controller/report-intent';
        const observation = { observedAt, availability: 'absent' } as const;
        const body = { ...report, observation, result: { kind: 'refused', code: 'provider_unavailable' } };
        const proof = createManagedPolicyProofV1({ correlation: report, purpose: { kind: 'retention' },
            resource, custodianAccountId: accountId, path, body, privateKey: controllerKeys.secretKey });
        const token = await auth.createToken(accountId, undefined, { signIn: { none: 'readiness' }, kind: 'terminal', authority: 'account_automation' });
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const response = await app.inject({ method: 'POST', url: path, payload: body, headers: {
                authorization: `Bearer ${token}`, [MANAGED_POLICY_PROOF_HEADER]: encodeManagedPolicyProofV1(proof),
            } });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json().machine).toMatchObject({ allocation: ended ? 'confirmed-absent' : 'bound',
                observation: observedAt < parked.observedAt ? parked : observation });
        }, { authentication: 'real' });
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: alternate.id } }))
            .toMatchObject({ state: 'queued', errorCode: null });
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: sole.id } })).toMatchObject(ended
            ? { state: 'outcome_uncertain', errorCode: 'workflow_machine_ended', workflowCustodyState: 'settled' }
            : { state: 'running', errorCode: null, workflowCustodyState: 'pending' });
        expect(await db.machine.findUniqueOrThrow({ where: { id: guest.machineId } }))
            .toMatchObject({ signInId: ended ? null : signInId });
        expect(await db.accountSignIn.count({ where: { id: signInId, accountId } })).toBe(ended ? 0 : 1);
        const declarations = (await ops.readIntent({ accountId, input: { pluginId } })).machineDeclarations ?? [];
        expect(declarations.map(declaration => declaration.machineId)).toEqual(ended ? [] : [guest.machineId]);
    });

    it.each([
        { name: 'deleted Full', accessClass: 'full', intent: 'delete', ends: true },
        { name: 'stopped Restricted', accessClass: 'restricted', intent: 'stop', ends: true },
        { name: 'stopped Full', accessClass: 'full', intent: 'stop', ends: false },
        { name: 'suspended Restricted', accessClass: 'restricted', intent: 'stop', ends: true, power: 'suspended' },
        { name: 'suspended Full', accessClass: 'full', intent: 'stop', ends: false, power: 'suspended' },
    ] as const)('ends the running Run of a $name cloud computer only when nothing can finish it', async (testCase) => {
        const { accessClass, intent, ends } = testCase;
        const power = 'power' in testCase ? testCase.power : 'stopped';
        const accountId = await seedPlainAccount('owner');
        const guest = await seedInstalledMachine(accountId, 'managed-guest');
        await db.machine.update({ where: { id: guest.machineId }, data: { accessClass } });
        const other = await seedInstalledMachine(accountId, 'surviving-machine');
        const now = new Date();
        const seedRun = async (machineId: string) => {
            const rootId = randomUUID();
            const run = await db.automationRun.create({ data: {
                accountId, originKind: 'direct', causeKind: null, state: 'running', scheduledAt: now, dueAt: now, startedAt: now,
                claimedByMachineId: machineId, claimedAt: now, leaseExpiresAt: now, attempt: 1,
                workflowCustodyState: 'pending', workflowAcceptedSnapshotEnvelope: '{}', workflowCheckpointEnvelope: '{}',
                assignments: { create: { machineId, priority: 0 } },
                workflowInvocations: { create: { id: rootId, sequence: 0n, parentRecordId: null, memberOrdinal: 0n,
                    attempt: 0n, lifecycle: 'running', contentEnvelope: '{}' } },
            }, select: { id: true } });
            return { runId: run.id, rootId };
        };
        const ended = await seedRun(guest.machineId);
        const untouched = await seedRun(other.machineId);
        const read = async ({ runId, rootId }: typeof ended) => ({
            ...await db.automationRun.findUniqueOrThrow({ where: { id: runId }, select: { state: true, errorCode: true, workflowCustodyState: true } }),
            root: (await db.workflowRunInvocation.findUniqueOrThrow({ where: { id: rootId }, select: { lifecycle: true } })).lifecycle,
        });
        const running = { state: 'running', errorCode: null, workflowCustodyState: 'pending', root: 'running' };
        const { report } = await seedManagedMachineWithSubmittedIntent({ custodianAccountId: accountId,
            enrolledMachineId: guest.machineId, intent });
        await reportManagedIntent({ ...report, result: { kind: 'unknown' },
            observation: { observedAt: 100, availability: 'present', power: 'running' } });
        expect(await read(ended)).toEqual(running);
        if (intent === 'stop') {
            await reportManagedIntent({ ...report, result: { kind: 'confirmed' },
                observation: { observedAt: 50, availability: 'present', power } });
            expect(await read(ended)).toEqual(running);
        }
        await reportManagedIntent({ ...report, result: { kind: 'confirmed' }, observation: intent === 'delete'
            ? { observedAt: 200, availability: 'absent' } : { observedAt: 200, availability: 'present', power } });
        expect(await read(ended)).toEqual(ends ? { state: 'outcome_uncertain', errorCode: 'workflow_machine_ended',
            workflowCustodyState: 'settled', root: 'outcome_uncertain' } : running);
        expect(await read(untouched)).toEqual(running);
        if (intent === 'stop' && ends) {
            const wake = { ...report, expectedIntentRevision: 1, requestId: randomUUID() };
            await db.managedMachine.update({ where: { id: report.managedId }, data: {
                desired: 'start', intentRevision: 1, admittedInput: { submittedEffect: { ...wake, intent: 'start' } },
            } });
            await reportManagedIntent({ ...wake, result: { kind: 'confirmed' },
                observation: { observedAt: 300, availability: 'present', power: 'running' } });
            const afterWake = await seedRun(guest.machineId);
            await expect(reportManagedIntent({ ...report, result: { kind: 'confirmed' },
                observation: { observedAt: 400, availability: 'present', power } })).rejects.toMatchObject({ code: 'request_conflict' });
            expect(await read(afterWake)).toEqual(running);
        }
    });

    it('drops in-tx Session.findMany scans from 3 to 2 on reportManagedIntent(delete, absent) without poolTransport while closing multi-account publishers, advancing cursors, and isolating non-deleted machines', async () => {
        const ownerAccountId = await seedPlainAccount('owner');
        const collaboratorAccountId = await seedPlainAccount('collaborator');
        const viewerAccountId = await seedPlainAccount('viewer');

        await makeShareEligibleForTest(ownerAccountId, [collaboratorAccountId, viewerAccountId]);

        const sourceMachine = await seedInstalledMachine(ownerAccountId, 'managed-guest');
        const otherMachine = await seedInstalledMachine(ownerAccountId, 'surviving-machine');

        const grantResult = await inTx((tx) =>
            setMachineAccessGrantInTx(tx, {
                actorAccountId: ownerAccountId,
                machineId: sourceMachine.machineId,
                principal: { kind: 'account', accountId: collaboratorAccountId },
                level: 'view',
            }),
        );
        expect(grantResult).toMatchObject({ kind: 'saved' });

        const ownerSessionA = await seedBoundPublisherSession({
            accountId: ownerAccountId,
            machineId: sourceMachine.machineId,
            installationId: sourceMachine.installationId,
            tagPrefix: 'owner-a',
            withActiveTurn: true,
        });
        const ownerSessionB = await seedBoundPublisherSession({
            accountId: ownerAccountId,
            machineId: sourceMachine.machineId,
            installationId: sourceMachine.installationId,
            tagPrefix: 'owner-b',
            withActiveTurn: true,
        });
        const collaboratorSession = await seedBoundPublisherSession({
            accountId: collaboratorAccountId,
            machineId: sourceMachine.machineId,
            installationId: sourceMachine.installationId,
            tagPrefix: 'collab',
            withActiveTurn: true,
        });
        const survivingSession = await seedBoundPublisherSession({
            accountId: ownerAccountId,
            machineId: otherMachine.machineId,
            installationId: otherMachine.installationId,
            tagPrefix: 'surviving',
            withActiveTurn: true,
        });

        await db.sessionGrant.create({
            data: {
                sessionId: ownerSessionA.sessionId,
                principalKind: 'account',
                accountId: viewerAccountId,
                createdByAccountId: ownerAccountId,
                accessLevel: 'view',
            },
        });

        const { report } = await seedManagedMachineWithSubmittedIntent({
            custodianAccountId: ownerAccountId,
            enrolledMachineId: sourceMachine.machineId,
            intent: 'delete',
        });

        const [ownerBefore, collaboratorBefore, viewerBefore] = await Promise.all([
            db.account.findUniqueOrThrow({ where: { id: ownerAccountId }, select: { seq: true } }),
            db.account.findUniqueOrThrow({ where: { id: collaboratorAccountId }, select: { seq: true } }),
            db.account.findUniqueOrThrow({ where: { id: viewerAccountId }, select: { seq: true } }),
        ]);

        const observed = await observeOperation(() =>
            reportManagedIntent({
                ...report,
                result: { kind: 'confirmed' },
                observation: { observedAt: 100, availability: 'absent' },
            }),
        );

        expect(observed.result).toMatchObject({ machine: { allocation: 'confirmed-absent' } });
        expect(observed.sqlStatements.length).toBeGreaterThan(0);

        // RED runs 3 full-table Session.findMany scans inside the write tx (pre-lock + post-lock + closeInstalledMachinePublishersInTx).
        // GREEN reuses the post-lock publisher snapshot in closeInstalledMachinePublishersInTx -> strictly 2 scans.
        const deletedScans = observed.queries.filter((q) => isDeletedMachineSessionScan(q, sourceMachine.machineId));
        expect(deletedScans).toHaveLength(2);
        const publisherMachineLookups = observed.queries.filter((q) =>
            isInstalledPublisherMachineLookup(q, sourceMachine.machineId),
        );
        expect(publisherMachineLookups).toHaveLength(2);

        // Exact finalisation parity: all 3 sessions across both owner and collaborator are closed with machine_deleted reason.
        const closedSessions = await db.session.findMany({
            where: { id: { in: [ownerSessionA.sessionId, ownerSessionB.sessionId, collaboratorSession.sessionId] } },
            select: { id: true, accountId: true, active: true, publisherGenerationLastActiveAt: true, runtimeMachineTarget: true },
        });
        expect(closedSessions).toHaveLength(3);
        for (const session of closedSessions) {
            expect(session.active).toBe(false);
            expect(session.publisherGenerationLastActiveAt).toBeNull();
            expect(readSessionPlacementLifecycleReason(session)).toBe('machine_deleted');
        }

        // Deleted machine is offline; unrelated surviving machine and its session remain active and untouched.
        const [deletedMachineRow, survivingMachineRow, survivingSessionRow] = await Promise.all([
            db.machine.findUniqueOrThrow({ where: { id: sourceMachine.machineId }, select: { active: true } }),
            db.machine.findUniqueOrThrow({ where: { id: otherMachine.machineId }, select: { active: true } }),
            db.session.findUniqueOrThrow({
                where: { id: survivingSession.sessionId },
                select: { id: true, accountId: true, active: true, runtimeMachineTarget: true },
            }),
        ]);
        expect(deletedMachineRow.active).toBe(false);
        expect(survivingMachineRow.active).toBe(true);
        expect(survivingSessionRow.active).toBe(true);
        expect(readSessionPlacementLifecycleReason(survivingSessionRow)).toBeUndefined();

        // Multi-account cursor & AccountChange parity across owner, collaborator, and shared-session viewer.
        const [ownerAfter, collaboratorAfter, viewerAfter] = await Promise.all([
            db.account.findUniqueOrThrow({ where: { id: ownerAccountId }, select: { seq: true } }),
            db.account.findUniqueOrThrow({ where: { id: collaboratorAccountId }, select: { seq: true } }),
            db.account.findUniqueOrThrow({ where: { id: viewerAccountId }, select: { seq: true } }),
        ]);
        expect(ownerAfter.seq).toBeGreaterThan(ownerBefore.seq);
        expect(collaboratorAfter.seq).toBeGreaterThan(collaboratorBefore.seq);
        expect(viewerAfter.seq).toBeGreaterThan(viewerBefore.seq);

        const [ownerChanges, collaboratorChanges, viewerChanges] = await Promise.all([
            db.accountChange.findMany({
                where: { accountId: ownerAccountId, kind: 'session', cursor: { gt: ownerBefore.seq } },
                select: { entityId: true },
            }),
            db.accountChange.findMany({
                where: { accountId: collaboratorAccountId, kind: 'session', cursor: { gt: collaboratorBefore.seq } },
                select: { entityId: true },
            }),
            db.accountChange.findMany({
                where: { accountId: viewerAccountId, kind: 'session', cursor: { gt: viewerBefore.seq } },
                select: { entityId: true },
            }),
        ]);
        expect(ownerChanges.map((c) => c.entityId)).toEqual(
            expect.arrayContaining([ownerSessionA.sessionId, ownerSessionB.sessionId]),
        );
        expect(collaboratorChanges.map((c) => c.entityId)).toEqual(expect.arrayContaining([collaboratorSession.sessionId]));
        expect(viewerChanges.map((c) => c.entityId)).toEqual(expect.arrayContaining([ownerSessionA.sessionId]));
    });

    it('drops total Session.findMany scans from 4 to 3 and runs prepareSessionLifecyclePoolSelections concurrently via Promise.all when poolTransport is supplied', async () => {
        const ownerAccountId = await seedPlainAccount('pool-owner');
        const sourceMachine = await seedInstalledMachine(ownerAccountId, 'pool-guest');
        const poolController = await seedInstalledMachine(ownerAccountId, 'pool-controller');

        const poolId = randomUUID();
        await db.machinePool.create({
            data: {
                id: poolId,
                accountId: ownerAccountId,
                name: storedPlainPrivateLabel('W9-2 pool'),
                members: { create: [{ machineId: poolController.machineId, priorityTier: 0 }] },
            },
        });
        const preset = await db.managedMachinePreset.create({
            data: {
                homeId: TEST_SERVER_ID,
                custodianAccountId: ownerAccountId,
                name: 'Sandbox',
                launch: storeOpaquePresetLaunch({
                    contentEncryptionMode: 'plain',
                    controllerPoolId: poolId,
                    content: {
                        t: 'plain',
                        v: {
                            v: 1,
                            name: 'Sandbox',
                            launch: {
                                provider: { pluginId: 'fixture.machine', localId: 'sandbox' },
                                schemaVersion: 1,
                                name: 'Sandbox',
                                choices: {},
                            },
                        },
                    },
                    recipients: [],
                }),
            },
            select: { id: true },
        });

        const session1 = await seedBoundPublisherSession({
            accountId: ownerAccountId,
            machineId: sourceMachine.machineId,
            installationId: sourceMachine.installationId,
            tagPrefix: 'pool-s1',
            withActiveTurn: true,
        });
        const session2 = await seedBoundPublisherSession({
            accountId: ownerAccountId,
            machineId: sourceMachine.machineId,
            installationId: sourceMachine.installationId,
            tagPrefix: 'pool-s2',
            withActiveTurn: true,
        });

        const trigger1 = await attachParentTurnCancelledPoolWorkflowTrigger({
            accountId: ownerAccountId,
            sessionId: session1.sessionId,
            turnId: session1.turnId!,
            presetId: preset.id,
        });
        const trigger2 = await attachParentTurnCancelledPoolWorkflowTrigger({
            accountId: ownerAccountId,
            sessionId: session2.sessionId,
            turnId: session2.turnId!,
            presetId: preset.id,
        });

        const { report } = await seedManagedMachineWithSubmittedIntent({
            custodianAccountId: ownerAccountId,
            enrolledMachineId: sourceMachine.machineId,
            intent: 'delete',
        });

        let activeFetches = 0;
        let maxConcurrentFetches = 0;
        let releaseConcurrentWaiters: (() => void) | undefined;
        const bothInFlight = new Promise<void>((resolve) => {
            releaseConcurrentWaiters = resolve;
        });
        const io: MachineDaemonPresenceSocketServer = {
            in: () => ({
                fetchSockets: async () => {
                    activeFetches += 1;
                    maxConcurrentFetches = Math.max(maxConcurrentFetches, activeFetches);
                    if (activeFetches >= 2) releaseConcurrentWaiters?.();
                    try {
                        await Promise.race([
                            bothInFlight,
                            new Promise((resolve) => setTimeout(resolve, 150)),
                        ]);
                        return [
                            {
                                data: {
                                    clientType: 'machine-scoped',
                                    userId: ownerAccountId,
                                    machineId: poolController.machineId,
                                },
                            },
                        ];
                    } finally {
                        activeFetches -= 1;
                    }
                },
            }),
        };

        const observed = await observeOperation(() =>
            reportManagedIntent(
                {
                    ...report,
                    result: { kind: 'confirmed' },
                    observation: { observedAt: 200, availability: 'absent' },
                },
                { io },
            ),
        );

        expect(observed.result).toMatchObject({ machine: { allocation: 'confirmed-absent' } });

        // RED runs 4 scans (1 pre-tx inReadSnapshot + 3 in-tx) and runs pool prep serially (maxConcurrentFetches === 1).
        // GREEN runs 3 scans (1 pre-tx + 2 in-tx) and prepares both sessions concurrently (maxConcurrentFetches >= 2).
        const deletedScans = observed.queries.filter((q) => isDeletedMachineSessionScan(q, sourceMachine.machineId));
        expect(deletedScans).toHaveLength(3);
        expect(maxConcurrentFetches).toBeGreaterThanOrEqual(2);

        // Both triggers admitted runs with the exact resolved pool controller placement.
        const runs = await db.automationRun.findMany({
            where: { triggerId: { in: [trigger1.triggerId, trigger2.triggerId] } },
            select: { triggerId: true, admittedPresetPlacement: true },
        });
        expect(runs).toHaveLength(2);
        for (const run of runs) {
            expect(run.admittedPresetPlacement).toMatchObject({
                kind: 'controller',
                controllerMachineId: poolController.machineId,
                controllerInstallationId: poolController.installationId,
            });
        }
    });

    it.each(['stopped', 'suspended'] as const)('closes publishers and marks the computer offline on a Stop reported as %s, with bounded reads', async power => {
        const ownerAccountId = await seedPlainAccount('stop-owner');
        const sourceMachine = await seedInstalledMachine(ownerAccountId, 'stop-guest');
        const otherMachine = await seedInstalledMachine(ownerAccountId, 'stop-other');

        const stoppedSession = await seedBoundPublisherSession({
            accountId: ownerAccountId,
            machineId: sourceMachine.machineId,
            installationId: sourceMachine.installationId,
            tagPrefix: 'stop-s1',
            withActiveTurn: true,
        });
        const otherSession = await seedBoundPublisherSession({
            accountId: ownerAccountId,
            machineId: otherMachine.machineId,
            installationId: otherMachine.installationId,
            tagPrefix: 'stop-other-s1',
            withActiveTurn: true,
        });

        const { report } = await seedManagedMachineWithSubmittedIntent({
            custodianAccountId: ownerAccountId,
            enrolledMachineId: sourceMachine.machineId,
            intent: 'stop',
        });

        const io: MachineDaemonPresenceSocketServer = {
            in: () => ({ fetchSockets: async () => [] }),
        };

        const observed = await observeOperation(() =>
            reportManagedIntent(
                {
                    ...report,
                    result: { kind: 'confirmed' },
                    observation: { observedAt: 300, availability: 'present', power },
                },
                { io },
            ),
        );

        expect(observed.result).toMatchObject({
            machine: { observation: { availability: 'present', power } },
        });

        // One read finds the stopped computer, whose ended Runs may choose from a pool (482f6b284c6).
        const readSnapshotManagedReads = observed.queries.filter(
            (q) => q.isReadClient && q.model === 'ManagedMachine',
        );
        expect(readSnapshotManagedReads).toHaveLength(1);

        // In-tx publisher discovery drops from 3 to 2 (closeInstalledMachinePublishersInTx reuses the post-lock snapshot).
        const publisherMachineLookups = observed.queries.filter((q) =>
            isInstalledPublisherMachineLookup(q, sourceMachine.machineId),
        );
        expect(publisherMachineLookups).toHaveLength(2);

        const [stoppedRow, otherRow, sourceMachineRow, otherMachineRow] = await Promise.all([
            db.session.findUniqueOrThrow({
                where: { id: stoppedSession.sessionId },
                select: { id: true, accountId: true, active: true, runtimeMachineTarget: true },
            }),
            db.session.findUniqueOrThrow({
                where: { id: otherSession.sessionId },
                select: { id: true, accountId: true, active: true, runtimeMachineTarget: true },
            }),
            db.machine.findUniqueOrThrow({ where: { id: sourceMachine.machineId }, select: { active: true } }),
            db.machine.findUniqueOrThrow({ where: { id: otherMachine.machineId }, select: { active: true } }),
        ]);
        expect(stoppedRow.active).toBe(false);
        expect(readSessionPlacementLifecycleReason(stoppedRow)).toBeUndefined();
        expect(sourceMachineRow.active).toBe(false);
        expect(otherRow.active).toBe(true);
        expect(otherMachineRow.active).toBe(true);
    });

    it('reuses the empty post-lock publisher snapshot when the deleted managed machine has zero bound sessions', async () => {
        const ownerAccountId = await seedPlainAccount('empty-owner');
        const emptyMachine = await seedInstalledMachine(ownerAccountId, 'empty-guest');
        const unrelatedMachine = await seedInstalledMachine(ownerAccountId, 'unrelated-guest');
        const unrelatedSession = await seedBoundPublisherSession({
            accountId: ownerAccountId,
            machineId: unrelatedMachine.machineId,
            installationId: unrelatedMachine.installationId,
            tagPrefix: 'unrelated',
        });

        const { report } = await seedManagedMachineWithSubmittedIntent({
            custodianAccountId: ownerAccountId,
            enrolledMachineId: emptyMachine.machineId,
            intent: 'delete',
        });

        const observed = await observeOperation(() =>
            reportManagedIntent({
                ...report,
                result: { kind: 'confirmed' },
                observation: { observedAt: 400, availability: 'absent' },
            }),
        );

        expect(observed.result).toMatchObject({ machine: { allocation: 'confirmed-absent' } });
        const deletedScans = observed.queries.filter((q) => isDeletedMachineSessionScan(q, emptyMachine.machineId));
        expect(deletedScans).toHaveLength(2);

        const surviving = await db.session.findUniqueOrThrow({
            where: { id: unrelatedSession.sessionId },
            select: { id: true, accountId: true, active: true, runtimeMachineTarget: true },
        });
        expect(surviving.active).toBe(true);
        expect(readSessionPlacementLifecycleReason(surviving)).toBeUndefined();
    });
});
