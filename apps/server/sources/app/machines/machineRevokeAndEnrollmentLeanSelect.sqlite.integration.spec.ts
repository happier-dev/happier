import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    PluginManifestV2Schema,
} from '@happier-dev/protocol';
import { MachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { defineProtocolObject, defineProtocolString } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import {
    defineMachineProvisionerSchemas,
    MachineProvisionerBootstrapCarrierV1Schema,
    MachineProvisionerCheckResultProtocolV1Schema,
    MachineProvisionerObservationV1Schema,
    MachineProvisionerPowerResultV1Schema,
} from '@happier-dev/protocol/plugins/contributions/machineProvisioners';

import { createReleaseLessDeclarationV1 } from '@/app/plugins/availability/currentDeclaration';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';

import { revokeMachineInTx } from './machineMutations';
import { admitManagedAcquire } from './managed/managedAcquire';
import {
    linkManagedEnrollmentInTx,
    reportManagedAcquire,
    submitManagedAcquire,
} from './managed/managedMutations';

type ObservedQuery = Readonly<{
    model?: string;
    action: string;
    whereId?: string;
    select?: Record<string, unknown>;
    include?: Record<string, unknown>;
    sqlStatements: readonly string[];
}>;

const MANAGED_MACHINE_JSON_COLUMNS = [
    'admittedInput',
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

const MACHINE_BLOB_COLUMNS = [
    'metadata',
    'metadataBytes',
    'daemonState',
    'daemonStateBytes',
    'dataEncryptionKey',
] as const;

function readRecordField(args: unknown, key: 'select' | 'include'): Record<string, unknown> | undefined {
    if (typeof args !== 'object' || args === null || !(key in args)) return undefined;
    const value = (args as Record<string, unknown>)[key];
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;
}

function readWhereId(args: unknown): string | undefined {
    if (typeof args !== 'object' || args === null || !('where' in args)) return undefined;
    const where = (args as { where?: unknown }).where;
    if (typeof where !== 'object' || where === null || !('id' in where)) return undefined;
    const id = (where as { id?: unknown }).id;
    return typeof id === 'string' ? id : undefined;
}

describe('revokeMachineInTx and linkManagedEnrollmentInTx lean selects (SQLite integration)', () => {
    const homeId = `srv_${'b'.repeat(32)}`;
    let harness: LightSqliteHarness | undefined;
    let observedSql: string[] = [];

    async function observeOperation<T>(run: () => Promise<T>) {
        observedSql = [];
        const queries: Array<{
            model?: string;
            action: string;
            whereId?: string;
            select?: Record<string, unknown>;
            include?: Record<string, unknown>;
            sqlStatements: string[];
        }> = [];
        const pendingByRequest = new WeakMap<object, { entry: (typeof queries)[number]; sqlStart: number }>();
        const stop = observeSqliteRequests({
            before: (request) => {
                const entry = {
                    model: request.model,
                    action: request.action,
                    whereId: readWhereId(request.args),
                    select: readRecordField(request.args, 'select'),
                    include: readRecordField(request.args, 'include'),
                    sqlStatements: [] as string[],
                };
                queries.push(entry);
                pendingByRequest.set(request, { entry, sqlStart: observedSql.length });
            },
            after: (request) => {
                const pending = pendingByRequest.get(request);
                if (!pending) return;
                pending.entry.sqlStatements = observedSql.slice(pending.sqlStart);
                pendingByRequest.delete(request);
            },
        });
        try {
            const result = await run();
            return { result, queries: queries as readonly ObservedQuery[], sqlStatements: [...observedSql] };
        } finally {
            stop();
        }
    }

    async function createInstalledMachine(
        accountId: string,
        options: Readonly<{ plainDataKey?: boolean; active?: boolean }> = {},
    ) {
        const keys = installationKeyPairFixture();
        const metadata = encodePlainMachineStoredContent(
            MachinePublishedMetadataV1Schema.parse({
                host: 'LeanRevokeEnrollHost',
                platform: 'linux',
                happyCliVersion: 'test',
                homeDir: '/home/lean',
                happyHomeDir: '/home/lean/.happier',
            }),
        );
        const daemonState = encodePlainMachineStoredContent({
            status: 'running',
            pid: 5150,
            payload: 'd'.repeat(256),
        });
        const row = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId,
                metadata,
                daemonState,
                dataEncryptionKey: options.plainDataKey === false
                    ? new Uint8Array([1, 2, 3, 4])
                    : privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                active: options.active ?? true,
                installationId: randomUUID(),
                installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
                pluginMaterializationRevision: 1n,
            },
        });
        return { ...row, installationId: row.installationId!, keys };
    }

    async function seedManagedProvisionerFixture(accountId: string) {
        const controllerMachine = await createInstalledMachine(accountId);
        const controller = {
            machineId: controllerMachine.id,
            installationId: controllerMachine.installationId,
        };
        const launch = defineProtocolObject({ image: defineProtocolString({ minLength: 1 }) }, { policy: 'closed' });
        const native = defineProtocolObject({ id: defineProtocolString({ minLength: 1 }) }, { policy: 'closed' });
        const roles = defineMachineProvisionerSchemas({ launch, resource: native });
        const actions = [
            { id: 'check', inputSchema: roles.checkInput.jsonSchema, resultSchema: MachineProvisionerCheckResultProtocolV1Schema.jsonSchema },
            { id: 'acquire', inputSchema: roles.acquireInput.jsonSchema, resultSchema: roles.acquireResult.jsonSchema },
            { id: 'bootstrap', inputSchema: roles.bootstrapInput.jsonSchema, resultSchema: MachineProvisionerBootstrapCarrierV1Schema.jsonSchema },
            { id: 'inspect', inputSchema: roles.resourceInput.jsonSchema, resultSchema: MachineProvisionerObservationV1Schema.jsonSchema },
            { id: 'destroy', inputSchema: roles.resourceInput.jsonSchema, resultSchema: MachineProvisionerPowerResultV1Schema.jsonSchema },
            { id: 'power', inputSchema: roles.powerInput.jsonSchema, resultSchema: MachineProvisionerPowerResultV1Schema.jsonSchema },
        ];
        const manifest = PluginManifestV2Schema.parse({
            schemaVersion: 2,
            id: `fixture.compute.${randomUUID().slice(0, 8)}`,
            version: '1.0.0',
            displayName: 'Managed lean select fixture',
            engines: { happier: '^1.0.0' },
            runtime: { apiVersion: 1 },
            contributes: {
                machineProvisioners: [{
                    id: 'compute',
                    title: 'Guest',
                    icon: 'machine',
                    resourceKind: 'vm',
                    schemaVersion: 1,
                    launchSchema: launch.jsonSchema,
                    resourceSchema: native.jsonSchema,
                    platforms: ['linux'],
                    prerequisites: [],
                    billing: { location: 'local', stoppedBilling: 'not-billed' },
                    retention: { supportedIntents: ['start', 'stop', 'delete', 'resume'] },
                    actions: {
                        check: 'check',
                        acquire: 'acquire',
                        bootstrap: 'bootstrap',
                        inspect: 'inspect',
                        power: 'power',
                        destroy: 'destroy',
                    },
                }],
                actions: actions.map((action) => ({
                    ...action,
                    title: action.id,
                    execution: { target: 'daemon' },
                    surfaces: ['plugin'],
                    scopes: ['global'],
                    dangerLevel: 'safe',
                })),
            },
        });
        const declaration = createReleaseLessDeclarationV1(manifest);
        await db.accountPluginIntent.create({
            data: {
                accountId,
                pluginId: manifest.id,
                enabled: true,
                writableCollections: [],
                releaseLessDeclaration: declaration,
            },
        });
        await db.pluginMachineMaterialization.create({
            data: {
                accountId,
                serverIdentityId: homeId,
                machineId: controller.machineId,
                materializationId: controller.installationId,
                pluginId: manifest.id,
                version: manifest.version,
                sourceClass: 'bundledFirstParty',
                portableRelease: false,
                archiveDigestSha256: declaration.manifestDigestSha256,
                uiArtifacts: [],
                enabled: true,
                trustState: 'trusted',
                observedAt: new Date(),
            },
        });
        return { controller, controllerMachine, manifest };
    }

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-machine-revoke-enroll-lean-',
            initAuth: false,
            initEncrypt: true,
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

    it('omits all 11 ManagedMachine JSON/TOAST columns in revokeMachineInTx while preserving managed-vs-unmanaged revocation behavior', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        const unmanagedMachine = await createInstalledMachine(owner.id, { plainDataKey: false });
        const managedGuestMachine = await createInstalledMachine(owner.id, { plainDataKey: false });
        const session = await db.session.create({
            data: { accountId: owner.id, tag: `revoke-lean-${randomUUID()}`, encryptionMode: 'plain', metadata: '{}' },
            select: { id: true },
        });
        await db.accessKey.create({
            data: { accountId: owner.id, machineId: unmanagedMachine.id, sessionId: session.id, data: 'k-unmanaged' },
        });
        await db.accessKey.create({
            data: { accountId: owner.id, machineId: managedGuestMachine.id, sessionId: session.id, data: 'k-managed' },
        });

        await db.managedMachine.create({
            data: {
                homeId,
                custodianAccountId: owner.id,
                admittedActionRequestId: randomUUID(),
                admittedInput: { enrollmentAccountId: owner.id, large: 'a'.repeat(128) },
                launch: { provider: { pluginId: 'fixture.compute', localId: 'compute' }, schemaVersion: 1, name: 'm', choices: { image: 'linux' } },
                reviewedFacts: { note: 'r'.repeat(128) },
                machineSetup: { state: 'succeeded' },
                allocation: 'bound',
                creationState: 'active',
                resource: { contributionRef: { pluginId: 'fixture.compute', localId: 'compute' }, schemaVersion: 1, value: { id: 'vm-1' } },
                nativeOperationRef: { op: 'op-1' },
                recovery: { attempts: 1 },
                bootstrapCredentialRef: { id: 'cred-1' },
                enrolledMachineId: managedGuestMachine.id,
                retention: { kind: 'until-delete' },
                wakeOnAcceptedMessage: false,
                observation: { availability: 'present', observedAt: 10 },
                cleanup: { disposition: 'pending', reason: 'delete_requested' },
            },
        });

        // 1. Foreign account receives machine_not_found without selecting ManagedMachine JSON columns.
        const foreignRevoke = await observeOperation(() =>
            inTx((tx) => revokeMachineInTx(tx, { accountId: stranger.id, machineId: managedGuestMachine.id })),
        );
        expect(foreignRevoke.result).toEqual({ ok: false, reason: 'machine_not_found' });

        // 2. Managed machine revocation omits all 11 ManagedMachine JSON/TOAST columns and skips content-reader withdrawal.
        const managedRevoke = await observeOperation(() =>
            inTx((tx) => revokeMachineInTx(tx, { accountId: owner.id, machineId: managedGuestMachine.id })),
        );
        expect(managedRevoke.result).toMatchObject({ ok: true, deletedAccessKeys: 1 });
        if (!managedRevoke.result.ok) throw new Error('Expected managed machine revocation to succeed');
        expect(managedRevoke.result.machine.active).toBe(false);
        expect(managedRevoke.result.machine.revokedAt).not.toBeNull();
        expect(await db.accessKey.count({ where: { machineId: managedGuestMachine.id } })).toBe(0);

        const managedFindFirsts = managedRevoke.queries.filter(
            (q) => q.model === 'Machine' && q.action === 'findFirst',
        );
        expect(managedFindFirsts.length).toBeGreaterThanOrEqual(1);
        expect(managedFindFirsts[0]!.include).toBeUndefined();
        expect(managedFindFirsts[0]!.select).toMatchObject({
            kind: true,
            revokedAt: true,
            replacedByMachineId: true,
            deploymentAppDeploymentId: true,
            dataEncryptionKey: true,
            managedResource: { select: { id: true } },
        });
        const managedUpdates = managedRevoke.queries.filter(
            (q) => q.model === 'Machine' && (q.action === 'update' || q.action === 'updateOne'),
        );
        expect(managedUpdates.length).toBeGreaterThanOrEqual(1);
        expect(managedUpdates[0]!.include).toBeUndefined();

        // Scope SQL checks strictly to revokeMachineInTx's own Machine.findFirst and Machine.update queries
        // (excluding separate downstream ManagedMachine.findMany in managedWakeBinding.ts).
        const isManagedMachineSelect = (sql: string) => /\bSELECT\b/i.test(sql) && /["`]ManagedMachine["`]/i.test(sql);
        const managedFindFirstSelectSqls = managedFindFirsts
            .flatMap((q) => q.sqlStatements)
            .filter(isManagedMachineSelect);
        expect(managedFindFirstSelectSqls.length).toBeGreaterThanOrEqual(1);
        for (const sql of managedFindFirstSelectSqls) {
            for (const column of MANAGED_MACHINE_JSON_COLUMNS) {
                expect(sql, `revokeMachineInTx Machine.findFirst ManagedMachine SELECT must omit JSON column ${column}`).not.toMatch(
                    new RegExp(`["\`]${column}["\`]`),
                );
            }
        }
        const managedUpdateSelectSqls = managedUpdates
            .flatMap((q) => q.sqlStatements)
            .filter(isManagedMachineSelect);
        expect(managedUpdateSelectSqls).toHaveLength(0);
        // Managed machines do not withdraw an Account content reader (completeAccountContentRootUpgradeInTx is skipped).
        expect(
            managedRevoke.queries.filter(
                (q) => q.model === 'Account' && q.action === 'findUnique' && q.select?.pqSigningPublicKey === true,
            ),
        ).toHaveLength(0);

        // 3. Unmanaged persistent machine with non-plain dataEncryptionKey DOES run withdrawsContentReader path cleanly.
        const unmanagedRevoke = await observeOperation(() =>
            inTx((tx) => revokeMachineInTx(tx, { accountId: owner.id, machineId: unmanagedMachine.id })),
        );
        expect(unmanagedRevoke.result).toMatchObject({ ok: true, deletedAccessKeys: 1 });
        if (!unmanagedRevoke.result.ok) throw new Error('Expected unmanaged machine revocation to succeed');
        expect(unmanagedRevoke.result.machine.active).toBe(false);
        expect(unmanagedRevoke.result.machine.revokedAt).not.toBeNull();
        expect(await db.accessKey.count({ where: { machineId: unmanagedMachine.id } })).toBe(0);
        expect(
            unmanagedRevoke.queries.filter(
                (q) => q.model === 'Account' && q.action === 'findUnique' && q.select?.pqSigningPublicKey === true,
            ).length,
        ).toBeGreaterThanOrEqual(1);
        const unmanagedMachineQueries = unmanagedRevoke.queries.filter(
            (q) => q.model === 'Machine' && (q.action === 'findFirst' || q.action === 'update' || q.action === 'updateOne'),
        );
        for (const sql of unmanagedMachineQueries.flatMap((q) => q.sqlStatements).filter(isManagedMachineSelect)) {
            for (const column of MANAGED_MACHINE_JSON_COLUMNS) {
                expect(sql).not.toMatch(new RegExp(`["\`]${column}["\`]`));
            }
        }

        // 4. Re-revoking an already-revoked machine preserves its original revokedAt timestamp idempotently.
        const originalRevokedAt = unmanagedRevoke.result.machine.revokedAt!.getTime();
        const secondRevoke = await inTx((tx) =>
            revokeMachineInTx(tx, { accountId: owner.id, machineId: unmanagedMachine.id }),
        );
        expect(secondRevoke.ok).toBe(true);
        if (!secondRevoke.ok) throw new Error('Expected idempotent revoke to succeed');
        expect(secondRevoke.machine.revokedAt?.getTime()).toBe(originalRevokedAt);
    });

    it('omits Machine metadata/daemonState/dataEncryptionKey blobs in linkManagedEnrollmentInTx while preserving link, replacement, conflict, and missing refusals', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { controller, manifest } = await seedManagedProvisionerFixture(owner.id);

        const acquireInput = {
            enrollmentIdentity: { kind: 'existingUser' as const, role: 'adopted' as const },
            selection: {
                kind: 'one-off' as const,
                homeId,
                controller,
                launch: {
                    provider: { pluginId: manifest.id, localId: 'compute' },
                    schemaVersion: 1,
                    name: 'Lean enrollment guest',
                    choices: { image: 'linux' },
                },
                retention: { kind: 'until-delete' as const },
                wakeOnAcceptedMessage: false,
            },
        };
        const requestId = randomUUID();
        const created = await admitManagedAcquire({
            requesterAccountId: owner.id,
            custodianAccountId: owner.id,
            requestEnvelopeDigest: 'lean-enroll-digest',
            input: { requestId, input: acquireInput, continuationPresent: false },
        });
        const correlationBase = {
            homeId,
            managedId: created.machine.id,
            requestId,
            controller,
            expectedIntentRevision: 0,
        };
        const resource = {
            contributionRef: acquireInput.selection.launch.provider,
            schemaVersion: 1,
            value: { id: 'vm-lean-enroll-1' },
        };
        await submitManagedAcquire(correlationBase);
        await reportManagedAcquire({ ...correlationBase, result: { kind: 'bound', resource } });

        const enrollment = { ...correlationBase, resource };
        const guest = await createInstalledMachine(owner.id);
        const competingGuest = await createInstalledMachine(owner.id);
        const foreignGuest = await createInstalledMachine(stranger.id);

        const assertMachineFindUniqueLean = (
            queries: readonly ObservedQuery[],
            sqlStatements: readonly string[],
            machineId: string,
            expectedColumns: readonly string[],
        ) => {
            const lookups = queries.filter(
                (q) => q.model === 'Machine' && q.action === 'findUnique' && q.whereId === machineId,
            );
            expect(lookups.length, `expected Machine.findUnique for ${machineId}`).toBeGreaterThanOrEqual(1);
            const sortedExpected = [...expectedColumns].sort();
            const allowedColumns = new Set(sortedExpected);
            for (const lookup of lookups) {
                expect(lookup.select, 'Machine.findUnique must use explicit narrow select').toBeDefined();
                const selectedColumns = Object.keys(lookup.select!).sort();
                expect(selectedColumns.length).toBeGreaterThanOrEqual(1);
                for (const column of selectedColumns) {
                    expect(
                        allowedColumns.has(column),
                        `Machine.findUnique for ${machineId} selected unexpected column ${column}`,
                    ).toBe(true);
                }
            }
            expect(
                lookups.some((lookup) => {
                    const selectedColumns = Object.keys(lookup.select!).sort();
                    return selectedColumns.length === sortedExpected.length
                        && selectedColumns.every((column, index) => column === sortedExpected[index]);
                }),
                `expected Machine.findUnique for ${machineId} with select [${sortedExpected.join(', ')}]`,
            ).toBe(true);
            const machineSelectSqls = sqlStatements.filter(
                (sql) => /\bSELECT\b/i.test(sql) && /["`]Machine["`]/i.test(sql),
            );
            expect(machineSelectSqls.length).toBeGreaterThanOrEqual(1);
            for (const sql of machineSelectSqls) {
                for (const blobCol of MACHINE_BLOB_COLUMNS) {
                    expect(sql, `Machine SELECT must omit blob column ${blobCol}`).not.toMatch(
                        new RegExp(`["\`]${blobCol}["\`]`),
                    );
                }
            }
        };

        const expectedPrimaryColumns = ['accountId', 'id', 'installationId', 'replacedByMachineId', 'revokedAt'] as const;
        const expectedPreviousColumns = ['accountId', 'id'] as const;

        // 1. Missing guest machine is refused with enrollment_retired using lean select.
        const missingId = randomUUID();
        const missingRun = await observeOperation(async () => {
            try {
                await inTx((tx) => linkManagedEnrollmentInTx(tx, enrollment, owner.id, missingId));
                return 'linked';
            } catch (error) {
                return (error as { code?: string }).code ?? 'unknown';
            }
        });
        expect(missingRun.result).toBe('enrollment_retired');
        assertMachineFindUniqueLean(missingRun.queries, missingRun.sqlStatements, missingId, expectedPrimaryColumns);

        // 2. Foreign-account guest machine is refused with enrollment_retired using lean select.
        const foreignRun = await observeOperation(async () => {
            try {
                await inTx((tx) => linkManagedEnrollmentInTx(tx, enrollment, owner.id, foreignGuest.id));
                return 'linked';
            } catch (error) {
                return (error as { code?: string }).code ?? 'unknown';
            }
        });
        expect(foreignRun.result).toBe('enrollment_retired');
        assertMachineFindUniqueLean(foreignRun.queries, foreignRun.sqlStatements, foreignGuest.id, expectedPrimaryColumns);

        // 3. Controller machine cannot enroll as its own guest (resource_mismatch) using lean select.
        const controllerConflict = await observeOperation(async () => {
            try {
                await inTx((tx) => linkManagedEnrollmentInTx(tx, enrollment, owner.id, controller.machineId));
                return 'linked';
            } catch (error) {
                return (error as { code?: string }).code ?? 'unknown';
            }
        });
        expect(controllerConflict.result).toBe('resource_mismatch');
        assertMachineFindUniqueLean(
            controllerConflict.queries,
            controllerConflict.sqlStatements,
            controller.machineId,
            expectedPrimaryColumns,
        );

        // 4. Valid enrollment succeeds and omits Machine blob columns from SQL.
        const validLink = await observeOperation(() =>
            inTx((tx) => linkManagedEnrollmentInTx(tx, enrollment, owner.id, guest.id)),
        );
        expect(validLink.result).toBeUndefined();
        assertMachineFindUniqueLean(validLink.queries, validLink.sqlStatements, guest.id, expectedPrimaryColumns);
        expect(
            (await db.managedMachine.findUniqueOrThrow({ where: { id: created.machine.id }, select: { enrolledMachineId: true } }))
                .enrolledMachineId,
        ).toBe(guest.id);

        // 5. Competing different machine after enrollment is refused with resource_mismatch.
        const competingConflict = await observeOperation(async () => {
            try {
                await inTx((tx) => linkManagedEnrollmentInTx(tx, enrollment, owner.id, competingGuest.id));
                return 'linked';
            } catch (error) {
                return (error as { code?: string }).code ?? 'unknown';
            }
        });
        expect(competingConflict.result).toBe('resource_mismatch');
        assertMachineFindUniqueLean(
            competingConflict.queries,
            competingConflict.sqlStatements,
            competingGuest.id,
            expectedPrimaryColumns,
        );

        // 6. Replacement enrollment (rebuild lineage at :1220) uses lean 2-column select for previous machine and applies replacement.
        const replacementGuest = await createInstalledMachine(owner.id);
        const currentRow = await db.managedMachine.findUniqueOrThrow({
            where: { id: created.machine.id },
            select: { admittedInput: true },
        });
        await db.managedMachine.update({
            where: { id: created.machine.id },
            data: {
                enrolledMachineId: null,
                admittedInput: {
                    ...(currentRow.admittedInput as Record<string, unknown>),
                    replacementEnrollment: { machineId: guest.id },
                },
            },
        });
        const replacementLink = await observeOperation(() =>
            inTx((tx) => linkManagedEnrollmentInTx(tx, enrollment, owner.id, replacementGuest.id)),
        );
        expect(replacementLink.result).toBeUndefined();
        assertMachineFindUniqueLean(
            replacementLink.queries,
            replacementLink.sqlStatements,
            replacementGuest.id,
            expectedPrimaryColumns,
        );
        assertMachineFindUniqueLean(
            replacementLink.queries,
            replacementLink.sqlStatements,
            guest.id,
            expectedPreviousColumns,
        );
        expect(
            (await db.machine.findUniqueOrThrow({ where: { id: guest.id }, select: { replacedByMachineId: true } }))
                .replacedByMachineId,
        ).toBe(replacementGuest.id);
        expect(
            (await db.managedMachine.findUniqueOrThrow({ where: { id: created.machine.id }, select: { enrolledMachineId: true } }))
                .enrolledMachineId,
        ).toBe(replacementGuest.id);
    });
});
