import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createManagedPolicyCensusProofV1 } from '@happier-dev/protocol/machines/managed/managedPolicySignature';
import { randomUUID } from 'node:crypto';
import { decodeBase64 } from 'privacy-kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { SessionModelSelectionV2Schema, sessionModelSelectionV2TeamBindingIntent } from '@happier-dev/protocol/providers/selection/v2';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { readSessionTeamCredentialNativeSelectionInTx } from '@/app/teams/credentials/nativeDeliveryRead';
import {
    completeSessionTeamCredentialNativeDeliveryInTx,
    readQualifiedSessionTeamCredentialNativeDeliveriesForManagedMachineInTx,
    stampSessionTeamCredentialNativeDeliveryInTx,
    submitSessionTeamCredentialNativeDeliveryInTx,
    writeSessionTeamCredentialBindingsInTx,
} from '@/app/teams/credentials/sessionBinding';
import {
    createNativeSessionTeamCredentialFixture,
    TEST_AUTHENTICATION,
} from '@/app/teams/credentials/sessionBinding.testkit';
import { registerManagedMachineRoutes } from './managedRoutes';
import { readManagedNativeCredentialTargetInTx } from './credentialDeliveryAdmission';

const HOME_ID = `srv_${'a'.repeat(32)}`;

type CensusMeasurement<T> = Readonly<{
    result: T;
    sqlCount: number;
    ormCount: number;
    txCount: number;
    totalTxOps: number;
    maxConcurrentTxOps: number;
    overlaps: readonly string[];
    countForModel: (model: string) => number;
    countFor: (model: string, action: string) => number;
    countsSnapshot: Readonly<Record<string, number>>;
}>;

/**
 * Measures both physical SQL statement counts (via SQL telemetry) and exact
 * per-transaction Prisma operation concurrency (`maxConcurrentTxOps`) across
 * real SQLite interactive read/write transactions.
 */
async function measureCensus<T>(label: string, fn: () => Promise<T>): Promise<CensusMeasurement<T>> {
    const inFlightByTx = new Map<string, string[]>();
    const countsByModel = new Map<string, number>();
    const countsByModelAction = new Map<string, number>();
    let totalTxOps = 0;
    let maxConcurrentTxOps = 0;
    const overlaps: string[] = [];

    const stop = observeSqliteRequests({
        before: (req) => {
            const model = req.model ?? 'raw';
            const opName = `${model}.${req.action}`;
            countsByModel.set(model, (countsByModel.get(model) ?? 0) + 1);
            countsByModelAction.set(opName, (countsByModelAction.get(opName) ?? 0) + 1);
            if (!req.transactionId) return;
            totalTxOps += 1;
            const active = inFlightByTx.get(req.transactionId) ?? [];
            active.push(opName);
            inFlightByTx.set(req.transactionId, active);
            if (active.length > maxConcurrentTxOps) {
                maxConcurrentTxOps = active.length;
            }
            if (active.length > 1) {
                overlaps.push(`${label} tx=${req.transactionId} concurrent=${active.length} [${active.join(', ')}]`);
            }
        },
        after: (req) => {
            if (!req.transactionId) return;
            const active = inFlightByTx.get(req.transactionId);
            if (!active || active.length === 0) return;
            const opName = `${req.model ?? 'raw'}.${req.action}`;
            const idx = active.lastIndexOf(opName);
            if (idx >= 0) active.splice(idx, 1);
            else active.pop();
        },
    });

    try {
        const { result, summary } = await captureSqlTelemetry(fn);
        if (!summary) {
            throw new Error('Expected SQL telemetry summary to be captured');
        }
        const countsSnapshot: Record<string, number> = {};
        for (const [k, v] of [...countsByModelAction.entries()].sort(([a], [b]) => a.localeCompare(b))) {
            countsSnapshot[k] = v;
        }
        return {
            result,
            sqlCount: summary.sqlCount,
            ormCount: summary.ormCount,
            txCount: summary.txCount,
            totalTxOps,
            maxConcurrentTxOps,
            overlaps,
            countForModel: (model: string) => countsByModel.get(model) ?? 0,
            countFor: (model: string, action: string) => countsByModelAction.get(`${model}.${action}`) ?? 0,
            countsSnapshot,
        };
    } finally {
        stop();
    }
}

async function installConfirmedNativeBinding(params: Readonly<{
    base: Awaited<ReturnType<typeof createNativeSessionTeamCredentialFixture>>;
    sessionId: string;
    guestMachineId: string;
    resourceId: string;
    resourceRevision: number;
}>) {
    const { base, sessionId, guestMachineId, resourceId, resourceRevision } = params;
    const intent = sessionModelSelectionV2TeamBindingIntent(
        SessionModelSelectionV2Schema.parse({
            v: 2,
            updatedAt: 1,
            ref: {
                source: 'team_resource',
                teamId: base.team.id,
                resourceId,
                expectedResourceRevision: resourceRevision,
                deliveryMode: 'vendor-native',
                agentTargetKey: base.application.agentTargetKey,
                modelId: 'shared-model',
            },
        }),
        {
            application: base.application,
            executionMachineId: guestMachineId,
            nativeSource: base.nativeSource,
        },
    );
    const written = await inTx((tx) =>
        writeSessionTeamCredentialBindingsInTx(tx, {
            sessionId,
            accountId: base.creator.id,
            intents: [intent],
            authentication: TEST_AUTHENTICATION,
        }),
    );
    expect(written).toEqual({ ok: true });

    const stamped = await inTx((tx) =>
        stampSessionTeamCredentialNativeDeliveryInTx(tx, {
            sessionId,
            accountId: base.creator.id,
            response: base.sourceResponse,
            authentication: TEST_AUTHENTICATION,
        }),
    );
    if (!stamped.ok) {
        throw new Error(`Expected stamped native delivery, got ${stamped.code}`);
    }

    const requestId = randomUUID();
    const mutationInput = {
        sessionId,
        accountId: base.creator.id,
        bindingKey: stamped.binding.safeFacet.bindingKey,
        expectedResourceRevision: resourceRevision,
        expectedSourceRevision: base.nativeSource.sourceRevision,
        expectedProviderTicket: base.nativeSource.providerTicket,
        requestId,
        operation: 'install' as const,
        authentication: TEST_AUTHENTICATION,
    };
    const submitted = await inTx((tx) => submitSessionTeamCredentialNativeDeliveryInTx(tx, mutationInput));
    expect(submitted).toEqual({ ok: true, submitted: true });

    const selected = await inTx((tx) => readSessionTeamCredentialNativeSelectionInTx(tx, { sessionId }));
    if (!selected.ok) {
        throw new Error(`Expected selected native binding, got ${selected.code}`);
    }
    const cohort = await inTx((tx) =>
        readQualifiedSessionTeamCredentialNativeDeliveriesForManagedMachineInTx(tx, {
            accountId: base.creator.id,
            request: { ...mutationInput, managedId: selected.binding.managedId },
            authentication: TEST_AUTHENTICATION,
        }),
    );
    if (!cohort.ok) {
        throw new Error(`Expected qualified native cohort, got ${cohort.code}`);
    }
    const completed = await inTx((tx) =>
        completeSessionTeamCredentialNativeDeliveryInTx(tx, {
            ...mutationInput,
            outcome: 'confirmed',
            appliedPolicy: {
                ownedBindingKeys: cohort.ownedBindings.map((row) => row.safeFacet.bindingKey),
                desiredBindingKeys: cohort.desiredBindings.map((row) => row.safeFacet.bindingKey),
            },
        }),
    );
    expect(completed).toEqual({ ok: true });

    return {
        managedId: stamped.binding.managedId,
        bindingKey: stamped.binding.safeFacet.bindingKey,
        safeFacet: stamped.binding.safeFacet,
    };
}

async function createManagedGuestMachine(
    base: Awaited<ReturnType<typeof createNativeSessionTeamCredentialFixture>>,
    suffix: string,
) {
    const guest = await db.machine.create({
        data: {
            id: randomUUID(),
            accountId: base.creator.id,
            metadata: encodePlainMachineStoredContent({
                host: `native-${suffix}`,
                platform: 'linux',
                happyCliVersion: 'test',
                homeDir: `/home/native-${suffix}`,
                happyHomeDir: `/home/native-${suffix}/.happier`,
            }),
            dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            installationId: randomUUID(),
            active: true,
        },
    });
    const row = await db.managedMachine.create({
        data: {
            homeId: base.homeId,
            custodianAccountId: base.custodian.id,
            controllerMachineId: base.controller.id,
            controllerInstallationId: base.controller.installationId!,
            admittedActionRequestId: randomUUID(),
            admittedInput: { enrollmentAccountId: base.creator.id },
            presetId: null,
            presetRevision: null,
            launch: base.launch,
            allocation: 'bound',
            creationState: 'active',
            desired: 'start',
            resource: {
                contributionRef: base.launch.provider,
                schemaVersion: 1,
                value: { id: `native-guest-${suffix}` },
            },
            enrolledMachineId: guest.id,
            retention: { kind: 'until-delete' },
            wakeOnAcceptedMessage: false,
        },
    });
    return { guest, row };
}

type ExpectedNativePolicy = Readonly<{
    managedId: string;
    bindingKey: string;
    safeFacet: Record<string, unknown>;
}>;

async function seedNativeCredentialFleet(eligibleCount: number) {
    const base = await createNativeSessionTeamCredentialFixture();
    const controllerKeys = installationKeyPairFixture();
    await db.machine.update({
        where: { id: base.controller.id },
        data: { installationMlDsa65PublicKey: new Uint8Array(controllerKeys.publicKey) },
    });

    const revokedCredential = await db.teamCredentialResource.create({
        data: {
            teamId: base.team.id,
            custodianAccountId: base.custodian.id,
            displayName: 'Revoked Gateway',
            sessionUsePolicy: 'personal_allowed',
            disclosureCeiling: JSON.stringify({
                policy: { preferredAllowedModes: ['vendor-native'] },
                experimentalBindingConfirmations: [],
            }),
            sourceBindingJson: JSON.stringify({
                v: 1,
                kind: 'provider_connection',
                connectionId: 'pc_native',
                connectionSecurityFingerprint: 'connection-security:v1:native',
                credentialSlotId: 'apiKey',
            }),
            memberGrants: {
                create: { teamMembershipId: base.membership.id, deliveryMode: '["vendor-native"]' },
            },
        },
    });

    const eligible: ExpectedNativePolicy[] = [];
    // Eligible #0 uses base.row + base.guest + base.session.
    eligible.push(
        await installConfirmedNativeBinding({
            base,
            sessionId: base.session.id,
            guestMachineId: base.guest.id,
            resourceId: base.credential.id,
            resourceRevision: base.credential.revision,
        }),
    );

    for (let index = 1; index < eligibleCount; index += 1) {
        const { guest } = await createManagedGuestMachine(base, `eligible-${eligibleCount}-${index}`);
        const session = await db.session.create({
            data: {
                accountId: base.creator.id,
                tag: randomUUID(),
                metadata: '{}',
                encryptionMode: 'plain',
            },
        });
        eligible.push(
            await installConfirmedNativeBinding({
                base,
                sessionId: session.id,
                guestMachineId: guest.id,
                resourceId: base.credential.id,
                resourceRevision: base.credential.revision,
            }),
        );
    }

    // 1 machine with 0 native credential bindings.
    const { row: emptyRow } = await createManagedGuestMachine(base, `empty-${eligibleCount}`);

    // 1 control machine whose credential resource is disabled after install.
    const { guest: revokedResourceGuest } = await createManagedGuestMachine(base, `revoked-resource-${eligibleCount}`);
    const revokedResourceSession = await db.session.create({
        data: {
            accountId: base.creator.id,
            tag: randomUUID(),
            metadata: '{}',
            encryptionMode: 'plain',
        },
    });
    const revokedResourceControl = await installConfirmedNativeBinding({
        base,
        sessionId: revokedResourceSession.id,
        guestMachineId: revokedResourceGuest.id,
        resourceId: revokedCredential.id,
        resourceRevision: revokedCredential.revision,
    });
    await db.teamCredentialResource.update({
        where: { id: revokedCredential.id },
        data: { enabled: false },
    });

    // 1 control machine whose enrolled guest is revoked after install.
    const { guest: revokedGuest } = await createManagedGuestMachine(base, `revoked-guest-${eligibleCount}`);
    const revokedGuestSession = await db.session.create({
        data: {
            accountId: base.creator.id,
            tag: randomUUID(),
            metadata: '{}',
            encryptionMode: 'plain',
        },
    });
    const revokedGuestControl = await installConfirmedNativeBinding({
        base,
        sessionId: revokedGuestSession.id,
        guestMachineId: revokedGuest.id,
        resourceId: base.credential.id,
        resourceRevision: base.credential.revision,
    });
    await db.machine.update({
        where: { id: revokedGuest.id },
        data: { revokedAt: new Date() },
    });

    const controller = {
        machineId: base.controller.id,
        installationId: base.controller.installationId!,
    };
    const proof = createManagedPolicyCensusProofV1({
        homeId: base.homeId,
        controller,
        custodianAccountId: base.custodian.id,
        privateKey: controllerKeys.secretKey,
    });

    return {
        base,
        controller,
        proof,
        eligible,
        emptyManagedId: emptyRow.id,
        revokedResourceControl,
        revokedGuestControl,
    };
}

describe('W18 F1: Managed native credential census batching, tx serialization, and parity (SQLite)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w18-managed-native-census-',
            initAuth: false,
            env: {
                HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
                HAPPIER_SERVER_IDENTITY_ID: HOME_ID,
                HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
            },
        });
    }, 180_000);

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it('keeps native credential census SQL O(1) (delta === 0 for M=2 vs M=10), serializes tx ops (maxConcurrentTxOps === 1), and preserves exact per-machine parity', async () => {
        const small = await seedNativeCredentialFleet(2);
        const large = await seedNativeCredentialFleet(10);

        await withAuthenticatedTestApp(registerManagedMachineRoutes, async (app) => {
            const readFleet = (fleet: Awaited<ReturnType<typeof seedNativeCredentialFleet>>, accountId = fleet.base.custodian.id) =>
                app.inject({
                    method: 'POST',
                    url: '/v1/machines/managed/controller/policies',
                    headers: { 'x-test-user-id': accountId },
                    payload: {
                        homeId: fleet.base.homeId,
                        controller: fleet.controller,
                        includeNativeCredentialBindings: true,
                        proof: fleet.proof,
                    },
                });

            const smallMeasured = await measureCensus('native-census-M2', () => readFleet(small));
            const largeMeasured = await measureCensus('native-census-M10', () => readFleet(large));

            expect(smallMeasured.result.statusCode, smallMeasured.result.body).toBe(200);
            expect(largeMeasured.result.statusCode, largeMeasured.result.body).toBe(200);

            const assertFleetParity = (
                fleet: Awaited<ReturnType<typeof seedNativeCredentialFleet>>,
                responseBody: {
                    machines: Array<{ id: string }>;
                    nativeCredentialPolicies?: Array<{
                        managedId: string;
                        bindings: Array<{ safeFacet: Record<string, unknown> }>;
                        desiredBindingKeys: string[];
                    }>;
                },
            ) => {
                const policies = responseBody.nativeCredentialPolicies ?? [];
                const expectedTotal = fleet.eligible.length + 3;
                expect(responseBody.machines).toHaveLength(expectedTotal);
                expect(policies).toHaveLength(expectedTotal);
                expect(policies.map((p) => p.managedId)).toEqual(responseBody.machines.map((m) => m.id));

                const byManagedId = new Map(policies.map((p) => [p.managedId, p]));
                for (const expected of fleet.eligible) {
                    const entry = byManagedId.get(expected.managedId);
                    expect(entry, `missing eligible managedId ${expected.managedId}`).toBeDefined();
                    expect(entry!.bindings).toHaveLength(1);
                    expect(entry!.bindings[0]!.safeFacet).toEqual(expected.safeFacet);
                    expect(entry!.desiredBindingKeys).toEqual([expected.bindingKey]);
                }

                const emptyEntry = byManagedId.get(fleet.emptyManagedId);
                expect(emptyEntry).toEqual({
                    managedId: fleet.emptyManagedId,
                    bindings: [],
                    desiredBindingKeys: [],
                });

                const revokedResourceEntry = byManagedId.get(fleet.revokedResourceControl.managedId);
                expect(revokedResourceEntry).toBeDefined();
                expect(revokedResourceEntry!.bindings).toHaveLength(1);
                expect(revokedResourceEntry!.bindings[0]!.safeFacet).toEqual(fleet.revokedResourceControl.safeFacet);
                expect(revokedResourceEntry!.desiredBindingKeys).toEqual([]);

                const revokedGuestEntry = byManagedId.get(fleet.revokedGuestControl.managedId);
                expect(revokedGuestEntry).toBeDefined();
                expect(revokedGuestEntry!.bindings).toHaveLength(1);
                expect(revokedGuestEntry!.bindings[0]!.safeFacet).toEqual(fleet.revokedGuestControl.safeFacet);
                expect(revokedGuestEntry!.desiredBindingKeys).toEqual([]);
            };

            assertFleetParity(small, smallMeasured.result.json());
            assertFleetParity(large, largeMeasured.result.json());

            // Unauthorized stranger must still be refused fail-closed.
            const strangerResponse = await readFleet(small, small.base.stranger.id);
            expect(strangerResponse.statusCode).toBe(403);

            // Single-machine exact mode (`managedId`) preserves parity and serial tx ops.
            const exactMeasured = await measureCensus('native-census-exact-single', () =>
                app.inject({
                    method: 'POST',
                    url: '/v1/machines/managed/controller/policies',
                    headers: { 'x-test-user-id': small.base.custodian.id },
                    payload: {
                        homeId: small.base.homeId,
                        controller: small.controller,
                        managedId: small.eligible[0]!.managedId,
                        includeNativeCredentialBindings: true,
                        proof: small.proof,
                    },
                }),
            );
            expect(exactMeasured.result.statusCode, exactMeasured.result.body).toBe(200);
            expect(exactMeasured.maxConcurrentTxOps, JSON.stringify(exactMeasured.overlaps)).toBe(1);
            expect(exactMeasured.result.json()).toMatchObject({
                nativeCredentialPolicies: [
                    {
                        managedId: small.eligible[0]!.managedId,
                        bindings: [{ safeFacet: small.eligible[0]!.safeFacet }],
                        desiredBindingKeys: [small.eligible[0]!.bindingKey],
                    },
                ],
            });

            // Zero concurrent Prisma ops inside the interactive tx.
            expect(smallMeasured.maxConcurrentTxOps, JSON.stringify(smallMeasured.overlaps)).toBe(1);
            expect(largeMeasured.maxConcurrentTxOps, JSON.stringify(largeMeasured.overlaps)).toBe(1);

            // O(1) SQL & tx op cost: M=10 must not execute more queries than M=2 (first call may warm ServerIdentity).
            expect(largeMeasured.sqlCount - smallMeasured.sqlCount).toBeLessThanOrEqual(0);
            expect(largeMeasured.totalTxOps - smallMeasured.totalTxOps).toBeLessThanOrEqual(0);
            expect(smallMeasured.countForModel('SessionTeamCredentialBinding')).toBe(1);
            expect(largeMeasured.countForModel('SessionTeamCredentialBinding')).toBe(1);
            expect(largeMeasured.countForModel('ManagedMachine')).toBe(smallMeasured.countForModel('ManagedMachine'));
        });
    });

    it('short-circuits all downstream reads when zero native bindings exist and honors disabled feature gate', async () => {
        const base = await createNativeSessionTeamCredentialFixture();
        const controllerKeys = installationKeyPairFixture();
        await db.machine.update({
            where: { id: base.controller.id },
            data: { installationMlDsa65PublicKey: new Uint8Array(controllerKeys.publicKey) },
        });
        const emptyIds = [base.row.id];
        for (let index = 1; index < 5; index += 1) {
            const { row } = await createManagedGuestMachine(base, `zero-bindings-${index}`);
            emptyIds.push(row.id);
        }
        const controller = {
            machineId: base.controller.id,
            installationId: base.controller.installationId!,
        };
        const proof = createManagedPolicyCensusProofV1({
            homeId: base.homeId,
            controller,
            custodianAccountId: base.custodian.id,
            privateKey: controllerKeys.secretKey,
        });

        await withAuthenticatedTestApp(registerManagedMachineRoutes, async (app) => {
            const measured = await measureCensus('native-census-zero-bindings', () =>
                app.inject({
                    method: 'POST',
                    url: '/v1/machines/managed/controller/policies',
                    headers: { 'x-test-user-id': base.custodian.id },
                    payload: {
                        homeId: base.homeId,
                        controller,
                        includeNativeCredentialBindings: true,
                        proof,
                    },
                }),
            );
            expect(measured.result.statusCode, measured.result.body).toBe(200);
            expect(measured.maxConcurrentTxOps, JSON.stringify(measured.overlaps)).toBe(1);
            expect(measured.countForModel('SessionTeamCredentialBinding')).toBe(1);
            expect(measured.countForModel('TeamCredentialResource')).toBe(0);
            expect(measured.countForModel('Session')).toBe(0);
            const policies = measured.result.json().nativeCredentialPolicies as Array<{
                managedId: string;
                bindings: unknown[];
                desiredBindingKeys: string[];
            }>;
            expect(policies).toHaveLength(emptyIds.length);
            for (const policy of policies) {
                expect(policy.bindings).toEqual([]);
                expect(policy.desiredBindingKeys).toEqual([]);
            }

            // Install 3 confirmed bindings, then verify feature-disabled behavior.
            const activeFleet = await seedNativeCredentialFleet(3);
            const prevFeatureFlag = process.env.HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED;
            process.env.HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED = '0';
            try {
                const disabledMeasured = await measureCensus('native-census-feature-disabled', () =>
                    app.inject({
                        method: 'POST',
                        url: '/v1/machines/managed/controller/policies',
                        headers: { 'x-test-user-id': activeFleet.base.custodian.id },
                        payload: {
                            homeId: activeFleet.base.homeId,
                            controller: activeFleet.controller,
                            includeNativeCredentialBindings: true,
                            proof: activeFleet.proof,
                        },
                    }),
                );
                expect(disabledMeasured.result.statusCode, disabledMeasured.result.body).toBe(200);
                expect(disabledMeasured.maxConcurrentTxOps, JSON.stringify(disabledMeasured.overlaps)).toBe(1);
                expect(disabledMeasured.countForModel('TeamCredentialResource')).toBe(0);
                expect(disabledMeasured.countForModel('Session')).toBe(0);
                const disabledPolicies = disabledMeasured.result.json().nativeCredentialPolicies as Array<{
                    managedId: string;
                    bindings: unknown[];
                    desiredBindingKeys: string[];
                }>;
                const byId = new Map(disabledPolicies.map((p) => [p.managedId, p]));
                for (const expected of activeFleet.eligible) {
                    expect(byId.get(expected.managedId)?.bindings).toHaveLength(1);
                    expect(byId.get(expected.managedId)?.desiredBindingKeys).toEqual([]);
                }
                expect(byId.get(activeFleet.emptyManagedId)).toEqual({
                    managedId: activeFleet.emptyManagedId,
                    bindings: [],
                    desiredBindingKeys: [],
                });
            } finally {
                process.env.HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED = prevFeatureFlag;
            }
        });
    });

    it('serializes multi-chunk selected managedIds policy census inside tx (maxConcurrentTxOps === 1)', async () => {
        const base = await createNativeSessionTeamCredentialFixture();
        const controllerKeys = installationKeyPairFixture();
        await db.machine.update({
            where: { id: base.controller.id },
            data: { installationMlDsa65PublicKey: new Uint8Array(controllerKeys.publicKey) },
        });
        const controller = {
            machineId: base.controller.id,
            installationId: base.controller.installationId!,
        };
        const proof = createManagedPolicyCensusProofV1({
            homeId: base.homeId,
            controller,
            custodianAccountId: base.custodian.id,
            privateKey: controllerKeys.secretKey,
        });
        // Exceed the 940-id portable chunk boundary so managedRoutes.ts executes >= 2 chunks.
        const managedIds = [
            base.row.id,
            ...Array.from({ length: 1_000 }, (_, i) => `missing-managed-${i}`),
        ];

        await withAuthenticatedTestApp(registerManagedMachineRoutes, async (app) => {
            const measured = await measureCensus('managed-ids-multi-chunk', () =>
                app.inject({
                    method: 'POST',
                    url: '/v1/machines/managed/controller/policies',
                    headers: { 'x-test-user-id': base.custodian.id },
                    payload: {
                        homeId: base.homeId,
                        controller,
                        managedIds,
                        proof,
                    },
                }),
            );
            expect(measured.result.statusCode, measured.result.body).toBe(200);
            expect(measured.maxConcurrentTxOps, JSON.stringify(measured.overlaps)).toBe(1);
            expect(measured.result.json().machines.map((m: { id: string }) => m.id)).toEqual([base.row.id]);
        });
    });

    it('rejects a retired controller before reading plugin projections and matches scalar target admission', async () => {
        const base = await createNativeSessionTeamCredentialFixture();
        await installConfirmedNativeBinding({
            base,
            sessionId: base.session.id,
            guestMachineId: base.guest.id,
            resourceId: base.credential.id,
            resourceRevision: base.credential.revision,
        });

        // Baseline: active controller resolves identically via scalar and census paths.
        const activeScalar = await inTx((tx) => readManagedNativeCredentialTargetInTx(tx, {
            accountId: base.creator.id,
            executionMachineId: base.guest.id,
            resourceCustodianAccountId: base.custodian.id,
            homeId: base.homeId,
        }));
        expect(activeScalar?.machine.id).toBe(base.row.id);

        // Retire the controller installation so target admission must reject BEFORE
        // querying plugin materialization / declaration tables.
        await db.machine.update({
            where: { id: base.controller.id },
            data: { revokedAt: new Date() },
        });

        const retiredScalar = await inTx((tx) => readManagedNativeCredentialTargetInTx(tx, {
            accountId: base.creator.id,
            executionMachineId: base.guest.id,
            resourceCustodianAccountId: base.custodian.id,
            homeId: base.homeId,
        }));
        expect(retiredScalar).toBeNull();

        const measured = await measureCensus('retired-controller-no-plugin-read', () =>
            inTx((tx) => readQualifiedSessionTeamCredentialNativeDeliveriesForManagedMachineInTx(tx, {
                accountId: base.custodian.id,
                request: { managedId: base.row.id },
                authentication: TEST_AUTHENTICATION,
            })),
        );
        expect(measured.maxConcurrentTxOps, JSON.stringify(measured.overlaps)).toBe(1);
        expect(measured.result.ok).toBe(true);
        if (measured.result.ok) {
            expect(measured.result.bindings).toHaveLength(1);
            expect(measured.result.desiredBindings).toEqual([]);
        }
        const pluginOps = Object.entries(measured.countsSnapshot)
            .filter(([key]) => key.startsWith('Plugin'))
            .reduce((sum, [, count]) => sum + count, 0);
        expect(pluginOps, JSON.stringify(measured.countsSnapshot)).toBe(0);
    });
});
