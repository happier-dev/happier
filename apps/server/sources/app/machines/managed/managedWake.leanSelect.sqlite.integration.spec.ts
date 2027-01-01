import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
    MACHINE_PLAIN_DATA_KEY_MARKER,
    decodeBase64,
    encodePlainMachineStoredContent,
} from '@happier-dev/protocol';

import { MANAGED_POWER_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { buildAutomationRunSummaryChangeEntityIdV1 } from '@happier-dev/protocol/changes';

import { projectAdmittedAutomationPresetPlacement } from '@/app/automations/automationRunPresetPlacement';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';

import { ManagedMachineError, storeOpaquePresetLaunch } from './managedRows';
import {
    bindPresetAcquiredMachineToAutomationRunInTx,
    publishManagedReplyHandoffWakeInTx,
    readEventWakeOutcome,
} from './managedWake';

type ObservedQuery = Readonly<{
    model?: string;
    action: string;
    select?: Record<string, unknown>;
}>;

const UNUSED_AUTOMATION_RUN_TOAST_COLUMNS = [
    'workflowAcceptedSnapshotEnvelope',
    'workflowDisplaySummaryEnvelope',
    'workflowCheckpointEnvelope',
    'workflowCheckpointEnvelopeBytes',
    'triggerEvidenceEnvelope',
    'executionInputEnvelope',
    'resultEnvelope',
    'resultEnvelopeBytes',
    'dataViewResultCiphertext',
    'replyContextEnvelope',
    'summaryCiphertext',
    'cloudMediaHandoffs',
    'cloudGscTarget',
    'cloudGrowthUsageReservation',
    'causeRunLifecycleEvidenceJson',
    'causeActionEvidenceJson',
    'causePluginEventEvidenceJson',
] as const;

const UNUSED_MANAGED_MACHINE_RUN_BIND_JSON_COLUMNS = [
    'launch',
    'reviewedFacts',
    'machineSetup',
    'resource',
    'nativeOperationRef',
    'recovery',
    'bootstrapCredentialRef',
    'retention',
    'observation',
    'cleanup',
] as const;

function readSelectObject(args: unknown): Record<string, unknown> | undefined {
    if (typeof args !== 'object' || args === null || !('select' in args)) return undefined;
    const select = (args as { select?: unknown }).select;
    return typeof select === 'object' && select !== null ? (select as Record<string, unknown>) : undefined;
}

function escapeRegex(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isTableSelectSql(sql: string, table: string): boolean {
    return /\bSELECT\b/i.test(sql)
        && new RegExp(`\\bFROM\\s+(?:["\`][^"\`]+["\`]\\.)?["\`]${escapeRegex(table)}["\`]`, 'i').test(sql);
}

function selectPrimaryManagedMachineByIdSqls(sqlStatements: readonly string[]): string[] {
    return sqlStatements.filter(
        (sql) => isTableSelectSql(sql, 'ManagedMachine') && !/["`]enrolledMachineId["`]\s+IN\b/i.test(sql),
    );
}

function assertSqlOmitsColumns(sql: string, columns: readonly string[], label: string): void {
    for (const column of columns) {
        expect(
            sql,
            `${label} SQL must omit unused column "${column}"`,
        ).not.toMatch(new RegExp(`["\`]${escapeRegex(column)}["\`]`));
    }
}

describe('managedWake preset bind minimal select (SQLite integration)', () => {
    const homeId = `srv_${'a'.repeat(32)}`;
    const initialEnv = snapshotEnv();
    let harness: LightSqliteHarness | undefined;
    let observedSql: string[] = [];

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-managed-wake-lean-select-',
            initAuth: false,
            initEncrypt: true,
            initFiles: false,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId },
            onSqliteStatementAttempt: (sql) => {
                observedSql.push(sql);
            },
        });
    }, 600_000);

    afterEach(async () => {
        observedSql = [];
        if (!harness) return;
        await harness.resetDbTables([
            () => db.automationRunAssignment.deleteMany(),
            () => db.pluginWebhookDelivery.deleteMany(),
            () => db.pluginWebhookEndpoint.deleteMany(),
            () => db.pluginWebhookRoute.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.pluginMachineMaterialization.deleteMany(),
            () => db.accountPluginRelease.deleteMany(),
            () => db.accountPluginIntent.deleteMany(),
            () => db.managedMachine.deleteMany(),
            () => db.managedMachinePreset.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        try {
            await harness?.close();
        } finally {
            restoreEnv(initialEnv);
        }
    });

    async function observeBind<T>(run: () => Promise<T>) {
        observedSql = [];
        const queries: ObservedQuery[] = [];
        const stop = observeSqliteRequests({
            before: ({ model, action, args }) => {
                queries.push({ model, action, select: readSelectObject(args) });
            },
        });
        try {
            const result = await run();
            return { result, queries, sqlStatements: [...observedSql] };
        } finally {
            stop();
        }
    }

    async function createMachineFixture(params: Readonly<{
        accountId: string;
        host: string;
    }>) {
        const keys = installationKeyPairFixture();
        return db.machine.create({
            data: {
                id: randomUUID(),
                accountId: params.accountId,
                installationId: randomUUID(),
                active: true,
                installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
                metadata: encodePlainMachineStoredContent({
                    host: params.host,
                    platform: 'linux',
                    happyCliVersion: 'test',
                    homeDir: `/home/${params.host}`,
                    happyHomeDir: `/home/${params.host}/.happier`,
                }),
                dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            },
        });
    }

    async function createManagedSandboxFixture(params: Readonly<{
        custodianAccountId: string;
        enrolledMachineId: string;
        presetId: string;
        requestId: string;
        controller?: Readonly<{ machineId: string; installationId: string }>;
        desired?: 'start' | 'stop';
        machineSetup?: Readonly<{ state: 'running' | 'succeeded' }> | null;
    }>) {
        return db.managedMachine.create({
            data: {
                homeId,
                custodianAccountId: params.custodianAccountId,
                controllerMachineId: params.controller?.machineId ?? null,
                controllerInstallationId: params.controller?.installationId ?? null,
                presetId: params.presetId,
                presetRevision: 1,
                admittedActionRequestId: params.requestId,
                admittedInput: {},
                allocation: 'bound',
                creationState: 'active',
                desired: params.desired ?? 'start',
                enrolledMachineId: params.enrolledMachineId,
                launch: storeOpaquePresetLaunch({
                    contentEncryptionMode: 'plain',
                    recipients: [],
                    content: {
                        t: 'plain',
                        v: {
                            v: 1,
                            name: 'Lean select preset sandbox',
                            launch: {
                                name: 'Lean select sandbox',
                                provider: { pluginId: 'fixture.compute', localId: 'vm' },
                                schemaVersion: 1,
                                choices: { largeBlob: 'x'.repeat(2048) },
                            },
                        },
                    },
                }),
                reviewedFacts: { heavyBlob: 'r'.repeat(2048) },
                ...(params.machineSetup !== undefined && params.machineSetup !== null
                    ? { machineSetup: params.machineSetup }
                    : {}),
                resource: {
                    contributionRef: { pluginId: 'fixture.compute', localId: 'vm' },
                    schemaVersion: 1,
                    value: { providerVmId: 'vm-1', detail: 'v'.repeat(1024) },
                },
                nativeOperationRef: { opId: 'op-1', payload: 'n'.repeat(1024) },
                recovery: { attempt: 1, note: 'c'.repeat(1024) },
                retention: { kind: 'unused', afterMs: 60_000, effect: 'delete' },
                wakeOnAcceptedMessage: true,
                observation: { observedAt: 1, availability: 'present', power: 'running', storage: 'retained' },
            },
        });
    }

    it.each(['automation', 'direct'] as const)('binds a %s Run, invalidates its page and keeps Run bind and replay selects lean', async (originKind) => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const controller = await createMachineFixture({ accountId: account.id, host: 'controller' });
        const guest = await createMachineFixture({
            accountId: account.id,
            host: 'sandbox-guest',
        });
        const presetId = `preset_${randomUUID()}`;
        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: 'Preset wake automation',
                templateCiphertext: 'ciphertext-placeholder',
                templateVersion: 2,
            },
        });
        const now = new Date();
        const run = await db.automationRun.create({
            data: {
                accountId: account.id,
                originKind,
                automationId: originKind === 'automation' ? automation.id : null,
                linkedAccountId: account.id,
                state: 'queued',
                causeKind: originKind === 'automation' ? 'manual' : null,
                causeOccurredAt: originKind === 'automation' ? now : null,
                workflowCustodyState: originKind === 'direct' ? 'pending' : null,
                scheduledAt: now,
                dueAt: now,
                admittedPresetPlacement: projectAdmittedAutomationPresetPlacement({
                    homeId,
                    presetId,
                    controller: {
                        machineId: controller.id,
                        installationId: controller.installationId!,
                        custodianAccountId: account.id,
                    },
                }, 2),
                workflowAcceptedSnapshotEnvelope: 'snap-'.repeat(512),
                workflowDisplaySummaryEnvelope: 'disp-'.repeat(512),
                workflowCheckpointEnvelope: 'ckpt-'.repeat(512),
                executionInputEnvelope: 'exec-'.repeat(512),
                resultEnvelope: 'res-'.repeat(512),
                summaryCiphertext: 'sum-'.repeat(512),
                cloudMediaHandoffs: { blob: 'm'.repeat(1024) },
                cloudGrowthTarget: { blob: 'g'.repeat(1024) },
                cloudGrowthUsageReservation: { blob: 'u'.repeat(1024) },
            },
        });
        const managed = await createManagedSandboxFixture({
            custodianAccountId: account.id,
            enrolledMachineId: guest.id,
            presetId,
            requestId: run.id,
            controller: { machineId: controller.id, installationId: controller.installationId! },
            machineSetup: { state: 'running' },
        });

        const bound = await observeBind(() =>
            inTx((tx) =>
                bindPresetAcquiredMachineToAutomationRunInTx(tx, {
                    custodianAccountId: account.id,
                    homeId,
                    controller: { machineId: controller.id, installationId: controller.installationId! },
                    runId: run.id,
                    managedId: managed.id,
                    enrolledMachineId: guest.id,
                    expectedInstallationId: guest.installationId!,
                }),
            ),
        );

        expect(bound.result).toEqual({ bound: true });

        const [kind, entityId] = originKind === 'direct'
            ? ['account', `workflow-run:${run.id}`] as const
            : ['automation', buildAutomationRunSummaryChangeEntityIdV1(automation.id, run.id)] as const;
        expect(await db.accountChange.findUnique({ where: { accountId_kind_entityId: { accountId: account.id, kind, entityId } } }))
            .not.toBeNull();

        // Functional parity: the Run and its Assignment are atomically bound.
        const storedRun = await db.automationRun.findUniqueOrThrow({
            where: { id: run.id },
            include: { assignments: true },
        });
        expect(storedRun.managedCreationId).toBe(managed.id);
        expect(storedRun.revision).toBe(1);
        expect(storedRun.assignments).toHaveLength(1);
        expect(storedRun.assignments[0]).toMatchObject({
            machineId: guest.id,
            admittedMachineInstallationId: guest.installationId,
        });

        // 1) AutomationRun.findUnique uses explicit minimal select and omits TOAST/envelope columns in SQL.
        const runQueries = bound.queries.filter((q) => q.model === 'AutomationRun' && q.action === 'findUnique');
        expect(runQueries).toHaveLength(1);
        expect(runQueries[0]!.select, 'AutomationRun.findUnique must use explicit minimal select').toBeDefined();
        expect(runQueries[0]!.select!.workflowAcceptedSnapshotEnvelope).toBeUndefined();
        expect(runQueries[0]!.select!.resultEnvelope).toBeUndefined();
        // The second one asks whether that computer still has to end another Run.
        const runSelectSqls = bound.sqlStatements.filter((sql) => isTableSelectSql(sql, 'AutomationRun'));
        expect(runSelectSqls).toHaveLength(2);
        for (const sql of runSelectSqls) assertSqlOmitsColumns(sql, UNUSED_AUTOMATION_RUN_TOAST_COLUMNS, 'AutomationRun');

        // 2) ManagedMachine.findUnique uses explicit minimal select and omits all 10 unused JSON columns in SQL.
        const managedQueries = bound.queries.filter((q) => q.model === 'ManagedMachine' && q.action === 'findUnique');
        expect(managedQueries).toHaveLength(1);
        expect(managedQueries[0]!.select, 'ManagedMachine.findUnique must use explicit minimal select').toBeDefined();
        expect(managedQueries[0]!.select!.launch).toBeUndefined();
        expect(managedQueries[0]!.select!.machineSetup).toBeUndefined();
        const managedSelectSqls = selectPrimaryManagedMachineByIdSqls(bound.sqlStatements);
        expect(managedSelectSqls).toHaveLength(1);
        assertSqlOmitsColumns(managedSelectSqls[0]!, UNUSED_MANAGED_MACHINE_RUN_BIND_JSON_COLUMNS, 'ManagedMachine');

        // 3) Idempotent replay returns alreadyBound: true with lean AutomationRun & ManagedMachine selects.
        const replay = await observeBind(() =>
            inTx((tx) =>
                bindPresetAcquiredMachineToAutomationRunInTx(tx, {
                    custodianAccountId: account.id,
                    homeId,
                    controller: { machineId: controller.id, installationId: controller.installationId! },
                    runId: run.id,
                    managedId: managed.id,
                    enrolledMachineId: guest.id,
                    expectedInstallationId: guest.installationId!,
                }),
            ),
        );
        expect(replay.result).toEqual({ bound: true, alreadyBound: true });
        expect(replay.queries.filter((q) => q.model === 'PluginWebhookDelivery')).toHaveLength(0);
        const replayManagedSqls = selectPrimaryManagedMachineByIdSqls(replay.sqlStatements);
        expect(replayManagedSqls).toHaveLength(1);
        assertSqlOmitsColumns(replayManagedSqls[0]!, UNUSED_MANAGED_MACHINE_RUN_BIND_JSON_COLUMNS, 'ManagedMachine replay');
    });

    it('reads one retained event wake refusal for the original requester and operation', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await createMachineFixture({ accountId: account.id, host: 'event-guest' });
        const managed = await createManagedSandboxFixture({ custodianAccountId: account.id,
            enrolledMachineId: machine.id, presetId: randomUUID(), requestId: randomUUID(), desired: 'stop' });
        const wakeOperationId = randomUUID();
        const key = { homeId, requesterAccountId: account.id, machineId: machine.id, wakeOperationId };
        const intentRevision = managed.intentRevision + 2;
        await db.managedMachine.update({ where: { id: managed.id }, data: {
            intentRevision,
            admittedInput: { currentAdmission: { kind: 'control', actorAccountId: account.id,
                request: { action: MANAGED_POWER_SET_ACTION_ID_V1, requestId: wakeOperationId, input: { homeId, managedId: managed.id,
                    when: 'now', intent: 'start', expectedRevision: managed.intentRevision } } },
                refusedStart: { intentRevision, errorCode: 'provider_unavailable' } },
        } });

        const outcome = await observeBind(() => readEventWakeOutcome(key));
        expect(outcome.result).toEqual({ kind: 'failed', errorCode: 'provider_unavailable' });
        expect(outcome.queries.filter(q => q.model === 'ManagedMachine')).toHaveLength(1);
        for (const other of [{ homeId: randomUUID() }, { requesterAccountId: randomUUID() },
            { machineId: randomUUID() }, { wakeOperationId: randomUUID() }]) {
            expect(await readEventWakeOutcome({ ...key, ...other })).toBeNull();
        }
        await db.managedMachine.update({ where: { id: managed.id }, data: { intentRevision: intentRevision + 1 } });
        expect(await readEventWakeOutcome(key)).toBeNull();
    });

    it('publishes the accepted reply wake before an in-flight stop finishes', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await createMachineFixture({ accountId: account.id, host: 'reply-guest' });
        const managed = await createManagedSandboxFixture({ custodianAccountId: account.id,
            enrolledMachineId: machine.id, presetId: randomUUID(), requestId: randomUUID(), desired: 'stop' });
        await db.machine.update({ where: { id: machine.id }, data: { active: false } });
        await db.managedMachine.update({ where: { id: managed.id }, data: {
            observation: { observedAt: 1, availability: 'present', power: 'unknown', storage: 'retained' },
            admittedInput: { submittedEffect: { homeId, managedId: managed.id, requestId: randomUUID(),
                expectedIntentRevision: managed.intentRevision, intent: 'stop' } },
        } });

        await inTx(tx => publishManagedReplyHandoffWakeInTx(tx, {
            accountId: account.id, machineId: machine.id, runId: randomUUID(), handoffId: randomUUID(), revision: 1,
        }));

        expect(await db.accountChange.findUnique({ where: { accountId_kind_entityId: {
            accountId: account.id, kind: 'account', entityId: managed.id,
        } } })).not.toBeNull();
    });

    it('preserves hosted preset wake bind, non-queued refusal, desired/installation guards, and requester isolation with lean selects', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const guest = await createMachineFixture({ accountId: account.id, host: 'hosted-sandbox' });
        const foreignGuest = await createMachineFixture({ accountId: outsider.id, host: 'foreign-sandbox' });
        const presetId = `preset_hosted_${randomUUID()}`;
        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: 'Hosted preset wake automation',
                templateCiphertext: 'ciphertext-placeholder',
                templateVersion: 1,
            },
        });
        const now = new Date();
        const run = await db.automationRun.create({
            data: {
                accountId: account.id,
                automationId: automation.id,
                state: 'queued',
                causeKind: 'manual',
                causeOccurredAt: now,
                scheduledAt: now,
                dueAt: now,
                admittedPresetPlacement: projectAdmittedAutomationPresetPlacement({
                    homeId,
                    presetId,
                    hostedAccountId: account.id,
                }, 1),
                workflowAcceptedSnapshotEnvelope: 'hosted-snap-'.repeat(256),
            },
        });
        const managed = await createManagedSandboxFixture({
            custodianAccountId: account.id,
            enrolledMachineId: guest.id,
            presetId,
            requestId: run.id,
            desired: 'stop',
        });

        // desired !== 'start' with expectedInstallationId -> automation_rearm_required.
        await expect(
            inTx((tx) =>
                bindPresetAcquiredMachineToAutomationRunInTx(tx, {
                    custodianAccountId: account.id,
                    homeId,
                    runId: run.id,
                    managedId: managed.id,
                    enrolledMachineId: guest.id,
                    expectedInstallationId: guest.installationId!,
                }),
            ),
        ).rejects.toMatchObject({ code: 'automation_rearm_required' });

        // Requester-enrolled sandbox isolation -> permission_denied when guest belongs to another account.
        await db.managedMachine.update({
            where: { id: managed.id },
            data: { desired: 'start', enrolledMachineId: foreignGuest.id },
        });
        await expect(
            inTx((tx) =>
                bindPresetAcquiredMachineToAutomationRunInTx(tx, {
                    custodianAccountId: account.id,
                    homeId,
                    runId: run.id,
                    managedId: managed.id,
                    enrolledMachineId: foreignGuest.id,
                }),
            ),
        ).rejects.toMatchObject({ code: 'permission_denied' });

        // Restore requester's guest and bind cleanly under hosted (controller === undefined) mode.
        await db.managedMachine.update({
            where: { id: managed.id },
            data: { enrolledMachineId: guest.id },
        });
        const hostedBind = await observeBind(() =>
            inTx((tx) =>
                bindPresetAcquiredMachineToAutomationRunInTx(tx, {
                    custodianAccountId: account.id,
                    homeId,
                    runId: run.id,
                    managedId: managed.id,
                    enrolledMachineId: guest.id,
                    expectedInstallationId: guest.installationId!,
                }),
            ),
        );
        expect(hostedBind.result).toEqual({ bound: true });
        const hostedManagedSqls = selectPrimaryManagedMachineByIdSqls(hostedBind.sqlStatements);
        expect(hostedManagedSqls).toHaveLength(1);
        assertSqlOmitsColumns(hostedManagedSqls[0]!, UNUSED_MANAGED_MACHINE_RUN_BIND_JSON_COLUMNS, 'Hosted ManagedMachine');

        // Already-claimed run returns { bound: false }.
        const claimedRun = await db.automationRun.create({
            data: {
                accountId: account.id,
                automationId: automation.id,
                state: 'running',
                causeKind: 'manual',
                causeOccurredAt: now,
                claimedByMachineId: guest.id,
                scheduledAt: now,
                dueAt: now,
                admittedPresetPlacement: projectAdmittedAutomationPresetPlacement({
                    homeId,
                    presetId,
                    hostedAccountId: account.id,
                }, 1),
                workflowAcceptedSnapshotEnvelope: 'claimed-snap',
            },
        });
        await db.managedMachine.update({
            where: { id: managed.id },
            data: { admittedActionRequestId: claimedRun.id },
        });
        const nonQueued = await inTx((tx) =>
            bindPresetAcquiredMachineToAutomationRunInTx(tx, {
                custodianAccountId: account.id,
                homeId,
                runId: claimedRun.id,
                managedId: managed.id,
                enrolledMachineId: guest.id,
            }),
        );
        expect(nonQueued).toEqual({ bound: false });

        // Mismatched presetId throws ManagedMachineError('admission_unavailable').
        let caught: unknown;
        try {
            await inTx((tx) =>
                bindPresetAcquiredMachineToAutomationRunInTx(tx, {
                    custodianAccountId: account.id,
                    homeId,
                    runId: `missing-${randomUUID()}`,
                    managedId: managed.id,
                    enrolledMachineId: guest.id,
                }),
            );
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeInstanceOf(ManagedMachineError);
        expect((caught as ManagedMachineError).code).toBe('admission_unavailable');
    });

});
