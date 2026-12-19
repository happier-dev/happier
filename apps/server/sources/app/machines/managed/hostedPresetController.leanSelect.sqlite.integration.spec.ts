import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { projectAdmittedAutomationPresetPlacement } from '@/app/automations/automationRunPresetPlacement';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';

import {
    computeHostedPresetAcquireRequestEnvelopeDigest,
    readHostedPresetPlacementPinInTx,
    type HostedPresetControllerJobCapability,
} from './hostedPresetController';
import { storeOpaquePresetLaunch } from './managedRows';

type ObservedQuery = Readonly<{
    model?: string;
    action: string;
    select?: Record<string, unknown>;
}>;

const UNUSED_MANAGED_MACHINE_JSON_COLUMNS = [
    'reviewedFacts',
    'machineSetup',
    'nativeOperationRef',
    'recovery',
    'bootstrapCredentialRef',
    'retention',
    'observation',
    'cleanup',
] as const;

const EXPECTED_PLACEMENT_PIN_MANAGED_SELECT_KEYS = [
    'admittedActionRequestId',
    'admittedInput',
    'allocation',
    'archivedAt',
    'controllerInstallationId',
    'controllerMachineId',
    'creationState',
    'custodianAccountId',
    'homeId',
    'id',
    'launch',
    'presetId',
    'resource',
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

function assertPlacementPinLeanSelect(
    queries: readonly ObservedQuery[],
    sqlStatements: readonly string[],
): void {
    const managedQueries = queries.filter(
        (q) => q.model === 'ManagedMachine' && q.action === 'findUnique',
    );
    expect(managedQueries).toHaveLength(1);
    const select = managedQueries[0]!.select;
    expect(
        select,
        'readHostedPresetPlacementPinInTx must use an explicit minimal select on ManagedMachine.findUnique',
    ).toBeDefined();
    expect(Object.keys(select!).sort()).toEqual([...EXPECTED_PLACEMENT_PIN_MANAGED_SELECT_KEYS]);
    for (const column of UNUSED_MANAGED_MACHINE_JSON_COLUMNS) {
        expect(select![column], `select must omit unused JSON column "${column}"`).toBeUndefined();
    }

    const managedSelectSqls = sqlStatements.filter((sql) => isTableSelectSql(sql, 'ManagedMachine'));
    expect(managedSelectSqls).toHaveLength(1);
    const sql = managedSelectSqls[0]!;
    for (const column of UNUSED_MANAGED_MACHINE_JSON_COLUMNS) {
        expect(
            sql,
            `ManagedMachine SQL must omit unused JSON column "${column}"`,
        ).not.toMatch(new RegExp(`["\`]${escapeRegex(column)}["\`]`));
    }
}

describe('hostedPresetController placement pin minimal select (SQLite integration)', () => {
    const homeId = `srv_${'b'.repeat(32)}`;
    const initialEnv = snapshotEnv();
    let harness: LightSqliteHarness | undefined;
    let observedSql: string[] = [];

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-hosted-preset-pin-select-',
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
            () => db.automationRun.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.managedMachine.deleteMany(),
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

    async function observePinRead<T>(run: () => Promise<T>) {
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

    async function seedHostedPlacementFixture(options?: Readonly<{
        pinnedLaunchResource?: Record<string, unknown>;
        fallbackRowResource?: Record<string, unknown> | null;
        admittedInput?: Record<string, unknown>;
        allocation?: string;
        archivedAt?: Date | null;
        controllerMachineId?: string | null;
        controllerInstallationId?: string | null;
        templateVersion?: number;
    }>) {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const presetId = `preset_hosted_pin_${randomUUID()}`;
        const templateVersion = options?.templateVersion ?? 2;
        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: 'Hosted placement pin automation',
                templateCiphertext: 'ciphertext-placeholder',
                templateVersion,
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
                admittedPresetPlacement: projectAdmittedAutomationPresetPlacement(
                    { homeId, presetId, hostedAccountId: account.id },
                    templateVersion,
                ),
            },
        });
        const launch = storeOpaquePresetLaunch({
            contentEncryptionMode: 'plain',
            recipients: [],
            content: {
                t: 'plain',
                v: {
                    v: 1,
                    name: 'Hosted Pin Sandbox',
                    launch: {
                        provider: { pluginId: 'happier.machine.hosted', localId: 'sandbox' },
                        schemaVersion: 1,
                        name: 'Hosted Sandbox',
                        choices: {},
                    },
                    ...(options?.pinnedLaunchResource ? {
                        nativeResult: {
                            kind: 'bound' as const,
                            resource: {
                                contributionRef: { pluginId: 'happier.machine.hosted', localId: 'sandbox' },
                                schemaVersion: 1,
                                value: options.pinnedLaunchResource,
                            },
                        },
                    } : {}),
                },
            },
        });
        const managed = await db.managedMachine.create({
            data: {
                homeId,
                custodianAccountId: account.id,
                controllerMachineId: options?.controllerMachineId ?? null,
                controllerInstallationId: options?.controllerInstallationId ?? null,
                presetId,
                presetRevision: 1,
                admittedActionRequestId: run.id,
                admittedInput: options?.admittedInput ?? {},
                allocation: options?.allocation ?? 'bound',
                creationState: 'active',
                archivedAt: options?.archivedAt ?? null,
                launch,
                reviewedFacts: { heavyBlob: 'r'.repeat(2048) },
                machineSetup: { state: 'succeeded' },
                ...(options?.fallbackRowResource !== undefined && options.fallbackRowResource !== null
                    ? { resource: options.fallbackRowResource }
                    : {}),
                nativeOperationRef: { opId: 'op-pin', detail: 'n'.repeat(1024) },
                recovery: { attempt: 1, detail: 'c'.repeat(1024) },
                bootstrapCredentialRef: { kind: 'shared_resource', resourceId: 'sec-1', resourceRevision: 1 },
                retention: { kind: 'unused', afterMs: 60_000, effect: 'delete' },
                wakeOnAcceptedMessage: true,
                observation: { observedAt: 1, availability: 'present', power: 'running', storage: 'retained' },
                cleanup: { state: 'idle', note: 'k'.repeat(1024) },
            },
        });
        return { account, presetId, automation, run, managed };
    }

    it('omits the 8 unused ManagedMachine JSON columns when resolving a bound plain placement pin and fallback resource pin', async () => {
        const pinnedResource = { sandboxId: 'sbx-bound-1', region: 'us-east' };
        const boundFixture = await seedHostedPlacementFixture({
            pinnedLaunchResource: pinnedResource,
            fallbackRowResource: { sandboxId: 'sbx-fallback-ignored' },
            templateVersion: 2,
        });

        const boundObserved = await observePinRead(() =>
            inTx((tx) =>
                readHostedPresetPlacementPinInTx(tx, {
                    homeId,
                    managedId: boundFixture.managed.id,
                    runId: boundFixture.run.id,
                }),
            ),
        );

        expect(boundObserved.result).toEqual({
            homeId,
            accountId: boundFixture.account.id,
            managedId: boundFixture.managed.id,
            presetId: boundFixture.presetId,
            nativeResource: pinnedResource,
            automationId: boundFixture.automation.id,
            runId: boundFixture.run.id,
            automationRunId: boundFixture.run.id,
            templateVersion: 2,
        });
        assertPlacementPinLeanSelect(boundObserved.queries, boundObserved.sqlStatements);

        // When plain launch carries no bound nativeResult, readHostedPresetPlacementPinInTx falls back to managed.resource.
        const fallbackResource = { sandboxId: 'sbx-row-resource-2', region: 'eu-west' };
        const fallbackFixture = await seedHostedPlacementFixture({
            fallbackRowResource: fallbackResource,
            templateVersion: 3,
        });

        const fallbackObserved = await observePinRead(() =>
            inTx((tx) =>
                readHostedPresetPlacementPinInTx(tx, {
                    homeId,
                    managedId: fallbackFixture.managed.id,
                    runId: fallbackFixture.run.id,
                }),
            ),
        );

        expect(fallbackObserved.result).toEqual({
            homeId,
            accountId: fallbackFixture.account.id,
            managedId: fallbackFixture.managed.id,
            presetId: fallbackFixture.presetId,
            nativeResource: fallbackResource,
            automationId: fallbackFixture.automation.id,
            runId: fallbackFixture.run.id,
            automationRunId: fallbackFixture.run.id,
            templateVersion: 3,
        });
        assertPlacementPinLeanSelect(fallbackObserved.queries, fallbackObserved.sqlStatements);
    });

    it('preserves private-provision broker, escrow fail-closed, and lifecycle/ownership refusals with lean ManagedMachine select', async () => {
        // 1) Private provision broker branch reads admittedInput even when plain launch has a bound resource;
        // invalid broker payload must fail closed (null) instead of falling through to plain launch.
        const brokerFixture = await seedHostedPlacementFixture({
            pinnedLaunchResource: { sandboxId: 'should-not-leak' },
            admittedInput: { privateProvisionBroker: { malformed: true } },
        });
        const brokerObserved = await observePinRead(() =>
            inTx((tx) =>
                readHostedPresetPlacementPinInTx(tx, {
                    homeId,
                    managedId: brokerFixture.managed.id,
                    runId: brokerFixture.run.id,
                }),
            ),
        );
        expect(brokerObserved.result).toBeNull();
        assertPlacementPinLeanSelect(brokerObserved.queries, brokerObserved.sqlStatements);

        // 2) Escrow branch passes the lean row into openHostedPresetSandboxEscrowInTx and fails closed when un-armed.
        const escrowFixture = await seedHostedPlacementFixture({
            pinnedLaunchResource: { sandboxId: 'plain-not-encrypted' },
        });
        const escrowJob: HostedPresetControllerJobCapability = {
            kind: 'hosted_runtime_controller_job',
            homeId,
            requesterAccountId: escrowFixture.account.id,
            requestId: escrowFixture.run.id,
            presetId: escrowFixture.presetId,
            hostedEscrowArmingGrantId: `arm_${randomUUID()}`,
        };
        const digest = computeHostedPresetAcquireRequestEnvelopeDigest(escrowJob);
        await db.managedMachine.update({
            where: { id: escrowFixture.managed.id },
            data: { admittedInput: { requestEnvelopeDigest: digest } },
        });
        const escrowObserved = await observePinRead(() =>
            inTx((tx) =>
                readHostedPresetPlacementPinInTx(tx, {
                    homeId,
                    managedId: escrowFixture.managed.id,
                    runId: escrowFixture.run.id,
                    escrowJob,
                }),
            ),
        );
        expect(escrowObserved.result).toBeNull();
        assertPlacementPinLeanSelect(escrowObserved.queries, escrowObserved.sqlStatements);

        // 3) Archived or unbound rows return null with lean ManagedMachine select.
        const archivedFixture = await seedHostedPlacementFixture({
            pinnedLaunchResource: { sandboxId: 'archived-sbx' },
            archivedAt: new Date(),
        });
        const archivedObserved = await observePinRead(() =>
            inTx((tx) =>
                readHostedPresetPlacementPinInTx(tx, {
                    homeId,
                    managedId: archivedFixture.managed.id,
                    runId: archivedFixture.run.id,
                }),
            ),
        );
        expect(archivedObserved.result).toBeNull();
        assertPlacementPinLeanSelect(archivedObserved.queries, archivedObserved.sqlStatements);

        const unboundFixture = await seedHostedPlacementFixture({
            pinnedLaunchResource: { sandboxId: 'unbound-sbx' },
            allocation: 'unsubmitted',
        });
        const unboundObserved = await observePinRead(() =>
            inTx((tx) =>
                readHostedPresetPlacementPinInTx(tx, {
                    homeId,
                    managedId: unboundFixture.managed.id,
                    runId: unboundFixture.run.id,
                }),
            ),
        );
        expect(unboundObserved.result).toBeNull();
        assertPlacementPinLeanSelect(unboundObserved.queries, unboundObserved.sqlStatements);

        // 4) Wrong homeId fails closed before querying ManagedMachine.
        const wrongHomeObserved = await observePinRead(() =>
            inTx((tx) =>
                readHostedPresetPlacementPinInTx(tx, {
                    homeId: `srv_${'f'.repeat(32)}`,
                    managedId: archivedFixture.managed.id,
                    runId: archivedFixture.run.id,
                }),
            ),
        );
        expect(wrongHomeObserved.result).toBeNull();
        expect(wrongHomeObserved.queries.filter((q) => q.model === 'ManagedMachine')).toHaveLength(0);
    });
});
