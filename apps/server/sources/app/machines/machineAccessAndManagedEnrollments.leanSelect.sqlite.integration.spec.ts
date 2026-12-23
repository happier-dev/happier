import { randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
} from '@happier-dev/protocol/machines/machineStoredContent';
import { MachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';

import {
    readAccessibleMachineAccessInTx,
    readAccessibleMachineOpeningsInTx,
    readMachineDataKeyForCallerInTx,
} from './machineAccess';
import { serializeExternalActionMachineBootstrapRow, serializeMachineHostFacts } from './machineSerialization';
import { readMachineDevcontainerChildInTx, readMachineDevcontainerChildrenInTx } from './managed/managedRows';

type ObservedQuery = Readonly<{
    model?: string;
    action: string;
    select?: Record<string, unknown>;
}>;

const EXPECTED_OPENING_LEAN_MANAGED_RESOURCE_COLUMNS = [
    'controllerMachineId',
    'custodianAccountId',
    'homeId',
    'id',
    'observation',
] as const;

const OMITTED_OPENING_MANAGED_JSON_COLUMNS = [
    'admittedInput',
    'launch',
    'reviewedFacts',
    'machineSetup',
    'resource',
    'nativeOperationRef',
    'recovery',
    'bootstrapCredentialRef',
    'retention',
    'cleanup',
] as const;

const EXPECTED_DEVCONTAINER_ENROLLMENT_SELECT_COLUMNS = [
    'admittedInput',
    'allocation',
    'archivedAt',
    'controllerMachineId',
    'creationState',
    'custodianAccountId',
    'enrolledMachineId',
    'homeId',
    'id',
    'resource',
] as const;

const OMITTED_DEVCONTAINER_MANAGED_JSON_COLUMNS = [
    'launch',
    'reviewedFacts',
    'machineSetup',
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

function assertLeanOpeningManagedSelect(
    queries: readonly ObservedQuery[],
    sqlStatements: readonly string[],
) {
    const machineFindManys = queries.filter((q) => q.model === 'Machine' && q.action === 'findMany');
    expect(machineFindManys.length).toBeGreaterThanOrEqual(1);
    const managedResource = machineFindManys[0]!.select?.managedResource;
    expect(managedResource, 'Machine opening must narrow managedResource instead of selecting true').not.toBe(true);
    expect(typeof managedResource).toBe('object');
    expect(managedResource).not.toBeNull();
    const nestedSelect = readSelectObject(managedResource);
    expect(nestedSelect, 'Machine opening managedResource must define an explicit lean select').toBeDefined();
    expect(Object.keys(nestedSelect!).sort()).toEqual([...EXPECTED_OPENING_LEAN_MANAGED_RESOURCE_COLUMNS]);
    for (const omitted of OMITTED_OPENING_MANAGED_JSON_COLUMNS) {
        expect(nestedSelect![omitted]).toBeUndefined();
    }

    const managedSqls = sqlStatements.filter(
        (sql) => /\bSELECT\b/i.test(sql) && /["`]ManagedMachine["`]/i.test(sql),
    );
    expect(managedSqls.length).toBeGreaterThanOrEqual(1);
    for (const sql of managedSqls) {
        for (const omitted of OMITTED_OPENING_MANAGED_JSON_COLUMNS) {
            expect(sql, `ManagedMachine opening SELECT must omit unused JSON column ${omitted}`).not.toMatch(
                new RegExp(`["\`]${omitted}["\`]`),
            );
        }
    }
}

function assertLeanEnrollmentFindMany(
    queries: readonly ObservedQuery[],
    sqlStatements: readonly string[],
) {
    const managedFindManys = queries.filter((q) => q.model === 'ManagedMachine' && q.action === 'findMany');
    expect(managedFindManys).toHaveLength(1);
    const select = managedFindManys[0]!.select;
    expect(select, 'readCurrentMachineManagedEnrollmentsInTx must use an explicit lean select').toBeDefined();
    expect(Object.keys(select!).sort()).toEqual([...EXPECTED_DEVCONTAINER_ENROLLMENT_SELECT_COLUMNS]);
    for (const omitted of OMITTED_DEVCONTAINER_MANAGED_JSON_COLUMNS) {
        expect(select![omitted]).toBeUndefined();
    }

    const managedSqls = sqlStatements.filter(
        (sql) => /\bSELECT\b/i.test(sql) && /["`]ManagedMachine["`]/i.test(sql),
    );
    expect(managedSqls).toHaveLength(1);
    for (const omitted of OMITTED_DEVCONTAINER_MANAGED_JSON_COLUMNS) {
        expect(managedSqls[0]!, `ManagedMachine enrollment SELECT must omit unused JSON column ${omitted}`).not.toMatch(
            new RegExp(`["\`]${omitted}["\`]`),
        );
    }
}

describe('W5-3 — Lean ManagedMachine select in machineAccess openings and managedRows enrollments (SQLite integration)', () => {
    const homeId = `srv_${'e'.repeat(32)}`;
    const foreignHomeId = `srv_${'f'.repeat(32)}`;
    const devcontainerProvider = {
        pluginId: 'happier.machine.devcontainer',
        localId: 'devcontainer',
    } as const;

    let harness: LightSqliteHarness | undefined;
    let observedSql: string[] = [];

    async function observeRead<T>(run: () => Promise<T>) {
        observedSql = [];
        const queries: ObservedQuery[] = [];
        const stop = observeSqliteRequests({
            before: ({ model, action, args }) => {
                queries.push({
                    model,
                    action,
                    select: readSelectObject(args),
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

    function makeDevcontainerResource(containerId: string) {
        return {
            contributionRef: devcontainerProvider,
            schemaVersion: 1,
            value: { containerId },
            devcontainerObservation: {
                nativeResourceId: containerId,
                user: 'vscode',
                workspaceFolder: `/workspaces/${containerId}`,
                storage: { kind: 'child', childPath: `/workspaces/${containerId}` },
            },
        };
    }

    async function createMachineRow(params: Readonly<{
        accountId: string;
        prefix: string;
        revokedAt?: Date | null;
        replacedByMachineId?: string | null;
    }>) {
        const metadata = encodePlainMachineStoredContent(
            MachinePublishedMetadataV1Schema.parse({
                host: `${params.prefix}-host`,
                platform: 'linux',
                happyCliVersion: '0.3.0',
                homeDir: `/home/${params.prefix}`,
                happyHomeDir: `/home/${params.prefix}/.happier`,
            }),
        );
        const daemonState = encodePlainMachineStoredContent({ status: 'running', pid: 4242 });
        return db.machine.create({
            data: {
                id: `${params.prefix}-${randomUUID()}`,
                accountId: params.accountId,
                installationId: `inst-${params.prefix}-${randomUUID()}`,
                active: true,
                revokedAt: params.revokedAt ?? null,
                replacedByMachineId: params.replacedByMachineId ?? null,
                metadata,
                daemonState,
                dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)),
            },
        });
    }

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w5-machine-access-lean-select-',
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
            onSqliteStatementAttempt: (sql) => {
                observedSql.push(sql);
            },
            env: {
                HAPPIER_SERVER_IDENTITY_ID: homeId,
            },
        });
    }, 600_000);

    afterAll(async () => {
        await harness?.close();
    });

    beforeEach(async () => {
        await db.managedMachine.deleteMany();
        await db.machine.deleteMany();
        await db.account.deleteMany();
    });

    it('narrows ManagedMachine columns on apiTokenBootstrap, readAccessibleMachineAccessInTx, and readMachineDataKeyForCallerInTx while preserving hostFacts managedInputRuntime parity', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });

        const controller = await createMachineRow({ accountId: owner.id, prefix: 'ctrl' });
        const managedGuest = await createMachineRow({ accountId: owner.id, prefix: 'guest' });
        const plainMachine = await createMachineRow({ accountId: owner.id, prefix: 'plain' });

        // Populate schema-valid JSON payloads across ManagedMachine JSON/TOAST columns so real detoasting & hostFacts projection are exercised.
        const managedRow = await db.managedMachine.create({
            data: {
                id: `mm-${randomUUID()}`,
                homeId,
                custodianAccountId: owner.id,
                controllerMachineId: controller.id,
                controllerInstallationId: controller.installationId,
                admittedActionRequestId: `req-${randomUUID()}`,
                admittedInput: { enrollmentAccountId: owner.id },
                presetId: 'preset-lean-select',
                presetRevision: 1,
                launch: {
                    provider: devcontainerProvider,
                    schemaVersion: 1,
                    name: 'Devcontainer lean-select target',
                    choices: { image: 'ubuntu' },
                },
                machineSetup: { setup: {}, state: 'succeeded' },
                allocation: 'bound',
                creationState: 'active',
                resource: makeDevcontainerResource('dc-opening') as any,
                nativeOperationRef: {
                    contributionRef: devcontainerProvider,
                    schemaVersion: 1,
                    value: { op: 'op-opening-1' },
                },
                recovery: { reference: 'ref-opening-1', reason: 'provider_recovery_hint' },
                bootstrapCredentialRef: { kind: 'shared_resource', resourceId: 'cred-opening-1' },
                enrolledMachineId: managedGuest.id,
                desired: 'start',
                desiredWhen: 'now',
                intentRevision: 1,
                retention: { kind: 'until-delete' },
                wakeOnAcceptedMessage: true,
                observation: { availability: 'present', observedAt: 100 },
                cleanup: { disposition: 'pending', reason: 'delete_requested' },
            },
        });

        // 1. contentProjection: 'apiTokenBootstrap' omits 10/11 ManagedMachine JSON/TOAST columns and preserves bootstrap row parity.
        const bootstrapObserved = await observeRead(() =>
            inTx((tx) =>
                readAccessibleMachineOpeningsInTx(tx, {
                    actorAccountId: owner.id,
                    machineIds: [managedGuest.id, plainMachine.id],
                    contentProjection: 'apiTokenBootstrap',
                    includeManagedWakeAvailability: false,
                }),
            ),
        );
        assertLeanOpeningManagedSelect(bootstrapObserved.queries, bootstrapObserved.sqlStatements);
        const managedBootstrapOpening = bootstrapObserved.result.get(managedGuest.id);
        const plainBootstrapOpening = bootstrapObserved.result.get(plainMachine.id);
        expect(managedBootstrapOpening).toBeDefined();
        expect(plainBootstrapOpening).toBeDefined();
        expect(
            serializeExternalActionMachineBootstrapRow({
                ...managedBootstrapOpening!.machine,
                activationClaim: null,
                access: managedBootstrapOpening!.access,
            }),
        ).toMatchObject({
            id: managedGuest.id,
            managedMachineRef: { homeId, managedId: managedRow.id },
            active: true,
            revokedAt: null,
            replacedByMachineId: null,
            installationId: managedGuest.installationId,
            access: {
                custodian: { accountId: owner.id },
                role: 'manage',
                resourceMode: 'plain',
                accessState: 'ready',
            },
        });
        expect(
            serializeExternalActionMachineBootstrapRow({
                ...plainBootstrapOpening!.machine,
                activationClaim: null,
                access: plainBootstrapOpening!.access,
            }),
        ).toMatchObject({
            id: plainMachine.id,
            managedMachineRef: null,
            active: true,
        });

        // 2. readAccessibleMachineAccessInTx uses lean managedResource select (omitting 10/11 JSON/TOAST columns) with exact access parity.
        const accessObserved = await observeRead(() =>
            inTx((tx) =>
                readAccessibleMachineAccessInTx(tx, {
                    actorAccountId: owner.id,
                    machineId: managedGuest.id,
                }),
            ),
        );
        assertLeanOpeningManagedSelect(accessObserved.queries, accessObserved.sqlStatements);
        expect(accessObserved.result).toEqual({
            custodian: { accountId: owner.id, displayName: '' },
            role: 'manage',
            resourceMode: 'plain',
            accessState: 'ready',
        });

        const outsiderAccess = await observeRead(() =>
            inTx((tx) =>
                readAccessibleMachineAccessInTx(tx, {
                    actorAccountId: outsider.id,
                    machineId: managedGuest.id,
                }),
            ),
        );
        assertLeanOpeningManagedSelect(outsiderAccess.queries, outsiderAccess.sqlStatements);
        expect(outsiderAccess.result).toBeNull();

        // 3. readMachineDataKeyForCallerInTx uses lean managedResource select (omitting 10/11 JSON/TOAST columns) with exact key parity.
        const keyObserved = await observeRead(() =>
            inTx((tx) =>
                readMachineDataKeyForCallerInTx(tx, {
                    actorAccountId: owner.id,
                    machineId: managedGuest.id,
                }),
            ),
        );
        assertLeanOpeningManagedSelect(keyObserved.queries, keyObserved.sqlStatements);
        expect(keyObserved.result).toBeInstanceOf(Uint8Array);
        expect(Buffer.from(keyObserved.result!).toString('base64')).toBe(MACHINE_PLAIN_DATA_KEY_MARKER);

        const outsiderKey = await observeRead(() =>
            inTx((tx) =>
                readMachineDataKeyForCallerInTx(tx, {
                    actorAccountId: outsider.id,
                    machineId: managedGuest.id,
                }),
            ),
        );
        assertLeanOpeningManagedSelect(outsiderKey.queries, outsiderKey.sqlStatements);
        expect(outsiderKey.result).toBeNull();

        // 4. contentProjection: 'hostFacts' retains full managedResource so serializeMachineHostFacts keeps projecting managedInputRuntime.
        const hostFactsOpenings = await inTx((tx) =>
            readAccessibleMachineOpeningsInTx(tx, {
                actorAccountId: owner.id,
                machineIds: [managedGuest.id],
                contentProjection: 'hostFacts',
            }),
        );
        const hostOpening = hostFactsOpenings.get(managedGuest.id);
        expect(hostOpening).toBeDefined();
        const hostFacts = serializeMachineHostFacts(hostOpening!.machine, hostOpening!.access);
        expect(hostFacts.managedMachineRef).toEqual({ homeId, managedId: managedRow.id });
        expect(hostFacts.managedInputRuntime).not.toBeNull();
    });

    it('narrows ManagedMachine.findMany in readCurrentMachineManagedEnrollmentsInTx (omitting 9/11 JSON/TOAST columns) while preserving exact devcontainer projection parity', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const otherAccount = await db.account.create({ data: { encryptionMode: 'plain' } });

        const controller = await createMachineRow({ accountId: owner.id, prefix: 'dc-ctrl' });
        const replacement = await createMachineRow({ accountId: owner.id, prefix: 'dc-repl' });

        const activeDcGuest = await createMachineRow({ accountId: owner.id, prefix: 'dc-active' });
        const archivedDcGuest = await createMachineRow({ accountId: owner.id, prefix: 'dc-archived' });
        const revokedDcGuest = await createMachineRow({
            accountId: owner.id,
            prefix: 'dc-revoked',
            revokedAt: new Date(),
        });
        const replacedDcGuest = await createMachineRow({
            accountId: owner.id,
            prefix: 'dc-replaced',
            replacedByMachineId: replacement.id,
        });
        const wrongHomeDcGuest = await createMachineRow({ accountId: owner.id, prefix: 'dc-wrong-home' });
        const wrongAccountDcGuest = await createMachineRow({ accountId: owner.id, prefix: 'dc-wrong-acct' });
        const activeHostedGuest = await createMachineRow({ accountId: owner.id, prefix: 'hosted-active' });
        const unenrolledMachine = await createMachineRow({ accountId: owner.id, prefix: 'unenrolled' });

        const baseManaged = (overrides: Record<string, unknown>) => ({
            id: `mm-${randomUUID()}`,
            homeId,
            custodianAccountId: owner.id,
            controllerMachineId: controller.id,
            controllerInstallationId: controller.installationId,
            admittedActionRequestId: `req-${randomUUID()}`,
            admittedInput: { enrollmentAccountId: owner.id },
            presetId: 'preset-dc-lean',
            presetRevision: 1,
            launch: {
                provider: devcontainerProvider,
                schemaVersion: 1,
                name: 'Devcontainer child',
                choices: { image: 'ubuntu' },
            },
            machineSetup: { setup: {}, state: 'succeeded' },
            allocation: 'bound',
            creationState: 'active',
            resource: makeDevcontainerResource('dc-default') as any,
            nativeOperationRef: {
                contributionRef: devcontainerProvider,
                schemaVersion: 1,
                value: { op: 'op-dc' },
            },
            recovery: { reference: 'ref-dc', reason: 'provider_recovery_hint' },
            bootstrapCredentialRef: { kind: 'shared_resource', resourceId: 'cred-dc' },
            retention: { kind: 'until-delete' },
            wakeOnAcceptedMessage: true,
            observation: { availability: 'present', observedAt: 200 },
            cleanup: { disposition: 'pending', reason: 'delete_requested' },
            ...overrides,
        });

        await db.managedMachine.create({
            data: baseManaged({
                enrolledMachineId: activeDcGuest.id,
                resource: makeDevcontainerResource('dc-active'),
            }),
        });
        await db.managedMachine.create({
            data: baseManaged({
                enrolledMachineId: archivedDcGuest.id,
                archivedAt: new Date(),
                resource: makeDevcontainerResource('dc-archived'),
            }),
        });
        await db.managedMachine.create({
            data: baseManaged({
                enrolledMachineId: revokedDcGuest.id,
                resource: makeDevcontainerResource('dc-revoked'),
            }),
        });
        await db.managedMachine.create({
            data: baseManaged({
                enrolledMachineId: replacedDcGuest.id,
                resource: makeDevcontainerResource('dc-replaced'),
            }),
        });
        await db.managedMachine.create({
            data: baseManaged({
                homeId: foreignHomeId,
                enrolledMachineId: wrongHomeDcGuest.id,
                resource: makeDevcontainerResource('dc-wrong-home'),
            }),
        });
        await db.managedMachine.create({
            data: baseManaged({
                admittedInput: { enrollmentAccountId: otherAccount.id },
                enrolledMachineId: wrongAccountDcGuest.id,
                resource: makeDevcontainerResource('dc-wrong-acct'),
            }),
        });
        await db.managedMachine.create({
            data: baseManaged({
                controllerMachineId: null,
                controllerInstallationId: null,
                enrolledMachineId: activeHostedGuest.id,
                resource: {},
            }),
        });

        const fleetIds = [
            activeDcGuest.id,
            archivedDcGuest.id,
            revokedDcGuest.id,
            replacedDcGuest.id,
            wrongHomeDcGuest.id,
            wrongAccountDcGuest.id,
            activeHostedGuest.id,
            unenrolledMachine.id,
        ];

        const fleetObserved = await observeRead(() =>
            inTx((tx) => readMachineDevcontainerChildrenInTx(tx, fleetIds)),
        );
        assertLeanEnrollmentFindMany(fleetObserved.queries, fleetObserved.sqlStatements);

        expect(fleetObserved.result.get(activeDcGuest.id)).toMatchObject({
            relation: { managedMachineKind: 'devcontainer', parentMachineId: controller.id },
            observation: { nativeResourceId: 'dc-active', workspaceFolder: '/workspaces/dc-active' },
        });
        // Current enrollment with archivedAt !== null or non-devcontainer resource resolves to null (present in map with null value).
        expect(fleetObserved.result.has(archivedDcGuest.id)).toBe(true);
        expect(fleetObserved.result.get(archivedDcGuest.id)).toBeNull();
        expect(fleetObserved.result.has(activeHostedGuest.id)).toBe(true);
        expect(fleetObserved.result.get(activeHostedGuest.id)).toBeNull();
        // Revoked, replaced, wrong-home, wrong-account, and unenrolled machines are omitted from the current-enrollment map.
        for (const omittedId of [
            revokedDcGuest.id,
            replacedDcGuest.id,
            wrongHomeDcGuest.id,
            wrongAccountDcGuest.id,
            unenrolledMachine.id,
        ]) {
            expect(fleetObserved.result.has(omittedId)).toBe(false);
        }

        // Point read wrapper readMachineDevcontainerChildInTx uses the same lean select path.
        const pointObserved = await observeRead(() =>
            inTx((tx) => readMachineDevcontainerChildInTx(tx, activeDcGuest.id)),
        );
        assertLeanEnrollmentFindMany(pointObserved.queries, pointObserved.sqlStatements);
        expect(pointObserved.result).toEqual(fleetObserved.result.get(activeDcGuest.id));
    });
});
