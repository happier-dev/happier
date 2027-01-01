import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    PluginManifestV2Schema,
} from '@happier-dev/protocol';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions';
import { ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { MachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { defineProtocolObject, defineProtocolString } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import {
    defineMachineProvisionerSchemas,
    MachineProvisionerBootstrapCarrierV1Schema,
    MachineProvisionerCheckResultProtocolV1Schema,
    MachineProvisionerObservationV1Schema,
    MachineProvisionerPowerResultV1Schema,
} from '@happier-dev/protocol/plugins/contributions/machineProvisioners';

import { admitManagedAcquire } from '@/app/machines/managed/managedAcquire';
import {
    admitManagedControl,
    linkManagedEnrollmentInTx,
    reportManagedAcquire,
    submitManagedAcquire,
} from '@/app/machines/managed/managedMutations';
import { createReleaseLessDeclarationV1 } from '@/app/plugins/availability/currentDeclaration';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';

import { auth } from './auth';
import { readCurrentManagedGuestActivityInTx } from './externalActionExecutionAuthorization';

type ObservedQuery = Readonly<{
    model?: string;
    action: string;
    select?: Record<string, unknown>;
}>;

const EXPECTED_GUEST_ACTIVITY_MANAGED_SELECT_COLUMNS = [
    'admittedActionRequestId',
    'admittedInput',
    'allocation',
    'archivedAt',
    'controllerInstallationId',
    'controllerMachineId',
    'creationState',
    'custodianAccountId',
    'desired',
    'desiredWhen',
    'enrolledMachineId',
    'homeId',
    'id',
    'intentRevision',
    'launch',
    'presetId',
    'resource',
] as const;

const OMITTED_MANAGED_JSON_COLUMNS = [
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

function assertLeanEnrolledFindUnique(
    queries: readonly ObservedQuery[],
    sqlStatements: readonly string[],
) {
    const findUniques = queries.filter((q) => q.model === 'ManagedMachine' && q.action === 'findUnique');
    expect(findUniques).toHaveLength(1);
    const select = findUniques[0]!.select;
    expect(select, 'ManagedMachine.findUnique must use an explicit lean select').toBeDefined();
    expect(Object.keys(select!).sort()).toEqual([...EXPECTED_GUEST_ACTIVITY_MANAGED_SELECT_COLUMNS]);
    for (const omitted of OMITTED_MANAGED_JSON_COLUMNS) {
        expect(select![omitted]).toBeUndefined();
    }

    const enrolledSqls = sqlStatements.filter(
        (sql) => /\bSELECT\b/i.test(sql) && /["`]ManagedMachine["`]/i.test(sql) && /["`]enrolledMachineId["`]/i.test(sql),
    );
    expect(enrolledSqls.length).toBeGreaterThanOrEqual(1);
    // The enrolledMachineId lookup is the first ManagedMachine SELECT in readCurrentManagedGuestActivityInTx.
    const enrolledSql = enrolledSqls[0]!;
    for (const omitted of OMITTED_MANAGED_JSON_COLUMNS) {
        expect(enrolledSql, `enrolledMachineId SELECT must omit unused JSON column ${omitted}`).not.toMatch(
            new RegExp(`["\`]${omitted}["\`]`),
        );
    }
}

describe('readCurrentManagedGuestActivityInTx single ManagedMachine read and lean select (SQLite integration)', () => {
    const homeId = `srv_${'c'.repeat(32)}`;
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

    async function createInstalledMachine(accountId: string) {
        const keys = installationKeyPairFixture();
        const metadata = encodePlainMachineStoredContent(
            MachinePublishedMetadataV1Schema.parse({
                host: 'GuestActivityHost',
                platform: 'linux',
                happyCliVersion: 'test',
                homeDir: '/home/guest',
                happyHomeDir: '/home/guest/.happier',
            }),
        );
        const daemonState = encodePlainMachineStoredContent({ status: 'running', pid: 7777 });
        const row = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId,
                metadata,
                daemonState,
                dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                active: true,
                installationId: randomUUID(),
                installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
                pluginMaterializationRevision: 1n,
            },
        });
        return { ...row, installationId: row.installationId!, keys };
    }

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-managed-guest-activity-single-read-',
            initAuth: true,
            initEncrypt: true,
            initFiles: false,
            onSqliteStatementAttempt: (sql) => {
                observedSql.push(sql);
            },
            env: {
                HAPPIER_SERVER_IDENTITY_ID: homeId,
                AUTH_REQUIRED_LOGIN_PROVIDERS: '',
            },
        });
    }, 600_000);

    afterAll(async () => {
        await harness?.close();
    });

    it('reuses the lean enrolled ManagedMachine row via requireCurrentManagedMachineRowInTx (2 -> 1 reads in readCurrentManagedGuestActivityInTx) while preserving exact allow/refusal parity', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });

        const controllerMachine = await createInstalledMachine(owner.id);
        const guestMachine = await createInstalledMachine(owner.id);
        const outsiderMachine = await createInstalledMachine(outsider.id);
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
            id: 'fixture.guest.activity',
            version: '1.0.0',
            displayName: 'Managed guest activity fixture',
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
                accountId: owner.id,
                pluginId: manifest.id,
                enabled: true,
                writableCollections: [],
                releaseLessDeclaration: declaration,
            },
        });
        await db.pluginMachineMaterialization.create({
            data: {
                accountId: owner.id,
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

        const acquireInput = {
            enrollmentIdentity: { kind: 'existingUser' as const, role: 'adopted' as const },
            selection: {
                kind: 'one-off' as const,
                homeId,
                controller,
                launch: {
                    provider: { pluginId: manifest.id, localId: 'compute' },
                    schemaVersion: 1,
                    name: 'Guest activity target',
                    choices: { image: 'linux' },
                },
                retention: { kind: 'until-delete' as const },
                wakeOnAcceptedMessage: false,
            },
        };
        const acquireRequestId = randomUUID();
        const created = await admitManagedAcquire({
            requesterAccountId: owner.id,
            custodianAccountId: owner.id,
            requestEnvelopeDigest: 'guest-activity-acquire-digest',
            input: { requestId: acquireRequestId, input: acquireInput, continuationPresent: false },
        });
        const acquireCorrelation = {
            homeId,
            managedId: created.machine.id,
            requestId: acquireRequestId,
            controller,
            expectedIntentRevision: 0,
        };
        const resource = {
            contributionRef: acquireInput.selection.launch.provider,
            schemaVersion: 1,
            value: { id: 'vm-guest-activity-1' },
        };
        await submitManagedAcquire(acquireCorrelation);
        await reportManagedAcquire({ ...acquireCorrelation, result: { kind: 'bound', resource } });
        await inTx((tx) => linkManagedEnrollmentInTx(tx, { ...acquireCorrelation, resource }, owner.id, guestMachine.id));

        const controlRequestId = randomUUID();
        const controlInput = {
            homeId,
            managedId: created.machine.id,
            intent: 'stop' as const,
            when: 'after-idle' as const,
        };
        await admitManagedControl({
            actorAccountId: owner.id,
            custodianAccountId: owner.id,
            input: {
                action: 'machines.managed.power.set',
                requestId: controlRequestId,
                input: controlInput,
            },
        });

        // Populate unused JSON/TOAST columns with schema-valid persisted payloads so the lean select proof exercises real persisted JSON fields.
        await db.managedMachine.update({
            where: { id: created.machine.id },
            data: {
                presetId: 'preset-guest-activity',
                presetRevision: 1,
                machineSetup: { setup: {}, state: 'succeeded' },
                nativeOperationRef: {
                    contributionRef: acquireInput.selection.launch.provider,
                    schemaVersion: 1,
                    value: { op: 'op-guest-activity' },
                },
                recovery: { reference: 'ref-guest-activity', reason: 'provider_recovery_hint' },
                bootstrapCredentialRef: { kind: 'shared_resource', resourceId: 'cred-guest-activity' },
                observation: { availability: 'present', observedAt: 100 },
                cleanup: { disposition: 'pending', reason: 'delete_requested' },
            },
        });

        const retained = await db.managedMachine.findUniqueOrThrow({ where: { id: created.machine.id } });
        const validTarget = {
            homeId,
            managedId: created.machine.id,
            expectedRevision: retained.intentRevision,
            controller,
        };

        const actionTarget = { kind: 'machine' as const, machineId: controller.machineId };
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse({
            v: 1,
            requestId: controlRequestId,
            target: actionTarget,
            input: controlInput,
        });
        const authorization = await auth.mintExternalActionExecutionAuthorization(
            {
                serverIdentityId: homeId,
                accountId: owner.id,
                authentication: { kind: 'account', tokenEpoch: owner.tokenEpoch },
                actionId: 'machines.managed.power.set',
                machineId: controller.machineId,
                target: actionTarget,
                requestId: controlRequestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            },
            { input: controlInput },
        );

        const outsiderTarget = { kind: 'machine' as const, machineId: outsiderMachine.id };
        const outsiderEnvelope = ExternalActionRequestEnvelopeV1Schema.parse({
            v: 1,
            requestId: controlRequestId,
            target: outsiderTarget,
            input: controlInput,
        });
        const outsiderAuthorization = await auth.mintExternalActionExecutionAuthorization(
            {
                serverIdentityId: homeId,
                accountId: outsider.id,
                authentication: { kind: 'account', tokenEpoch: outsider.tokenEpoch },
                actionId: 'machines.managed.power.set',
                machineId: outsiderMachine.id,
                target: outsiderTarget,
                requestId: controlRequestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(outsiderEnvelope),
            },
            { input: controlInput },
        );

        // 1. Valid guest activity (explicit target): drops requireCurrentManagedMachineInTx duplicate read
        //    (3 -> 2 total ManagedMachine queries: 1 lean findUnique + 1 findFirst in resolveManagedGuestActivityAdmissionInTx).
        const validExplicit = await observeRead(() =>
            inTx((tx) => readCurrentManagedGuestActivityInTx(tx, authorization.binding, guestMachine.id, validTarget)),
        );
        expect(validExplicit.result).toEqual({
            machineId: guestMachine.id,
            installationId: guestMachine.installationId,
            encryptionMode: 'plain',
        });
        assertLeanEnrolledFindUnique(validExplicit.queries, validExplicit.sqlStatements);
        expect(
            validExplicit.queries.filter((q) => q.model === 'ManagedMachine' && q.action === 'findFirst'),
        ).toHaveLength(1);
        expect(validExplicit.queries.filter((q) => q.model === 'ManagedMachine')).toHaveLength(2);

        // 2. Valid guest activity (omitted target): identical single-read reuse and allow parity.
        const validDefault = await observeRead(() =>
            inTx((tx) => readCurrentManagedGuestActivityInTx(tx, authorization.binding, guestMachine.id)),
        );
        expect(validDefault.result).toEqual({
            machineId: guestMachine.id,
            installationId: guestMachine.installationId,
            encryptionMode: 'plain',
        });
        assertLeanEnrolledFindUnique(validDefault.queries, validDefault.sqlStatements);
        expect(
            validDefault.queries.filter((q) => q.model === 'ManagedMachine' && q.action === 'findFirst'),
        ).toHaveLength(1);
        expect(validDefault.queries.filter((q) => q.model === 'ManagedMachine')).toHaveLength(2);

        // 3. Mismatched target.managedId refuses upfront with 2 -> 1 ManagedMachine queries (0 findFirst).
        const wrongManagedId = await observeRead(() =>
            inTx((tx) =>
                readCurrentManagedGuestActivityInTx(tx, authorization.binding, guestMachine.id, {
                    ...validTarget,
                    managedId: `wrong_${randomUUID()}`,
                }),
            ),
        );
        expect(wrongManagedId.result).toBeNull();
        assertLeanEnrolledFindUnique(wrongManagedId.queries, wrongManagedId.sqlStatements);
        expect(wrongManagedId.queries.filter((q) => q.model === 'ManagedMachine')).toHaveLength(1);

        // 4. Mismatched target.homeId refuses upfront with 1 lean ManagedMachine query (0 findFirst).
        const wrongHomeId = await observeRead(() =>
            inTx((tx) =>
                readCurrentManagedGuestActivityInTx(tx, authorization.binding, guestMachine.id, {
                    ...validTarget,
                    homeId: `srv_${'z'.repeat(32)}`,
                }),
            ),
        );
        expect(wrongHomeId.result).toBeNull();
        assertLeanEnrolledFindUnique(wrongHomeId.queries, wrongHomeId.sqlStatements);
        expect(wrongHomeId.queries.filter((q) => q.model === 'ManagedMachine')).toHaveLength(1);

        // 5. Stale expectedRevision refuses via requireCurrentManagedMachineRowInTx with 2 -> 1 ManagedMachine queries.
        const staleRevision = await observeRead(() =>
            inTx((tx) =>
                readCurrentManagedGuestActivityInTx(tx, authorization.binding, guestMachine.id, {
                    ...validTarget,
                    expectedRevision: retained.intentRevision + 1,
                }),
            ),
        );
        expect(staleRevision.result).toBeNull();
        assertLeanEnrolledFindUnique(staleRevision.queries, staleRevision.sqlStatements);
        expect(staleRevision.queries.filter((q) => q.model === 'ManagedMachine')).toHaveLength(1);

        // 6. Retired (archived) managed machine refuses with 2 -> 1 ManagedMachine queries.
        await db.managedMachine.update({
            where: { id: created.machine.id },
            data: { archivedAt: new Date() },
        });
        const retiredRow = await observeRead(() =>
            inTx((tx) => readCurrentManagedGuestActivityInTx(tx, authorization.binding, guestMachine.id, validTarget)),
        );
        expect(retiredRow.result).toBeNull();
        assertLeanEnrolledFindUnique(retiredRow.queries, retiredRow.sqlStatements);
        expect(retiredRow.queries.filter((q) => q.model === 'ManagedMachine')).toHaveLength(1);
        await db.managedMachine.update({
            where: { id: created.machine.id },
            data: { archivedAt: null },
        });

        // 7. Canceled managed machine refuses with 2 -> 1 ManagedMachine queries.
        await db.managedMachine.update({
            where: { id: created.machine.id },
            data: { creationState: 'canceled' },
        });
        const canceledRow = await observeRead(() =>
            inTx((tx) => readCurrentManagedGuestActivityInTx(tx, authorization.binding, guestMachine.id, validTarget)),
        );
        expect(canceledRow.result).toBeNull();
        assertLeanEnrolledFindUnique(canceledRow.queries, canceledRow.sqlStatements);
        expect(canceledRow.queries.filter((q) => q.model === 'ManagedMachine')).toHaveLength(1);
        await db.managedMachine.update({
            where: { id: created.machine.id },
            data: { creationState: 'active' },
        });

        // 8. Missing managed machine (unenrolled machineId) refuses with 1 lean ManagedMachine query.
        const missingRow = await observeRead(() =>
            inTx((tx) =>
                readCurrentManagedGuestActivityInTx(tx, authorization.binding, controllerMachine.id, validTarget),
            ),
        );
        expect(missingRow.result).toBeNull();
        assertLeanEnrolledFindUnique(missingRow.queries, missingRow.sqlStatements);
        expect(missingRow.queries.filter((q) => q.model === 'ManagedMachine')).toHaveLength(1);

        // 9. Wrong requester (outsider binding) refuses with 1 lean ManagedMachine query (0 findFirst).
        const wrongRequester = await observeRead(() =>
            inTx((tx) =>
                readCurrentManagedGuestActivityInTx(tx, outsiderAuthorization.binding, guestMachine.id, validTarget),
            ),
        );
        expect(wrongRequester.result).toBeNull();
        assertLeanEnrolledFindUnique(wrongRequester.queries, wrongRequester.sqlStatements);
        expect(wrongRequester.queries.filter((q) => q.model === 'ManagedMachine')).toHaveLength(1);

        // 10. Revoked guest machine is refused cleanly while preserving single-read reuse in readCurrentManagedGuestActivityInTx.
        await db.machine.update({
            where: { id: guestMachine.id },
            data: { revokedAt: new Date() },
        });
        const revokedGuest = await observeRead(() =>
            inTx((tx) => readCurrentManagedGuestActivityInTx(tx, authorization.binding, guestMachine.id, validTarget)),
        );
        expect(revokedGuest.result).toBeNull();
        assertLeanEnrolledFindUnique(revokedGuest.queries, revokedGuest.sqlStatements);
        expect(revokedGuest.queries.filter((q) => q.model === 'ManagedMachine')).toHaveLength(2);
    });
});
