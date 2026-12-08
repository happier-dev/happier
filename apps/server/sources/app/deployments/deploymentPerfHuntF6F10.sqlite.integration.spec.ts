import { randomUUID } from 'node:crypto';
import nacl from 'tweetnacl';
import { decodeBase64 } from 'privacy-kit';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    computeDeploymentTransitionRequestDigestV1,
    DeploymentReceiptResultV1Schema,
    DeploymentTargetLinkHeaderV1Schema,
    encodePlainArtifactStoredContent,
    signMachineInstallationProof,
    type ExternalActionExecutionAuthorizationBindingV1,
} from '@happier-dev/protocol';
import { DeploymentStateV1Schema } from '@happier-dev/deployments/contracts/v1';
import { EnvironmentSecretLaunchAdmissionResultV1Schema } from '@happier-dev/protocol/deployments/environmentSecretLaunchAdmissionV1';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { machineSecretGrantTestKeys } from '@/testkit/machineSecretGrantKeys.testkit';

import { readDeploymentReadAuthorizationInTx } from './deploymentReadAuthorization';
import { transitionDeploymentInTx } from './deploymentService';
import { projectDeploymentTargetHeader, readDeploymentTargetsInTx } from './deploymentTargetLinkService';
import { readEnvironmentSecretLaunchAdmissionInTx } from './environmentSecretLaunchAdmission';

const serverId = `srv_${'f'.repeat(32)}`;
let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({
        tempDirPrefix: 'deployment-perf-hunt-f6-f10-',
        initEncrypt: true,
        env: { HAPPIER_SERVER_IDENTITY_ID: serverId },
    });
}, 600_000);

afterAll(async () => {
    await harness?.close();
});

/**
 * Wraps a real Prisma transaction proxy so every model read/write reports its
 * exact concurrency wave count: when a query starts with `inFlight === 0`, a new
 * sequential wave begins; queries started via `Promise.all` share the same wave.
 */
function wrapTxWithWaveCounter(tx: Tx) {
    let inFlight = 0;
    let waves = 0;
    let maxConcurrency = 0;
    let totalQueries = 0;
    const queryActions = new Set([
        'findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow',
        'findMany', 'count', 'aggregate', 'groupBy',
    ]);
    const trackedTx = new Proxy(tx as Record<string, unknown>, {
        get(target, prop, receiver) {
            const value = Reflect.get(target, prop, receiver);
            if (!value || (typeof value !== 'object' && typeof value !== 'function')) return value;
            if (prop === '$queryRaw' || prop === '$queryRawUnsafe') {
                return (...args: unknown[]) => {
                    if (inFlight === 0) waves += 1;
                    inFlight += 1;
                    totalQueries += 1;
                    if (inFlight > maxConcurrency) maxConcurrency = inFlight;
                    const p = Promise.resolve().then(() => (value as (...a: unknown[]) => Promise<unknown>).apply(target, args));
                    return p.finally(() => { inFlight -= 1; });
                };
            }
            if (typeof value === 'object') {
                return new Proxy(value as Record<string, unknown>, {
                    get(modelTarget, method, modelReceiver) {
                        const fn = Reflect.get(modelTarget, method, modelReceiver);
                        if (typeof fn !== 'function' || typeof method !== 'string' || !queryActions.has(method)) return fn;
                        return (...args: unknown[]) => {
                            if (inFlight === 0) waves += 1;
                            inFlight += 1;
                            totalQueries += 1;
                            if (inFlight > maxConcurrency) maxConcurrency = inFlight;
                            const p = Promise.resolve().then(() => (fn as (...a: unknown[]) => Promise<unknown>).apply(modelTarget, args));
                            return p.finally(() => { inFlight -= 1; });
                        };
                    },
                });
            }
            return value;
        },
    }) as unknown as Tx;

    return {
        tx: trackedTx,
        stats: () => ({ waves, maxConcurrency, totalQueries }),
        reset: () => { inFlight = 0; waves = 0; maxConcurrency = 0; totalQueries = 0; },
    };
}

async function createArtifact(accountId: string, kind: string, body: unknown = {}) {
    return db.artifact.create({
        data: {
            id: randomUUID(),
            accountId,
            kind: `v1:other:${kind}`,
            headerVersion: 1,
            bodyVersion: 1,
            header: decodeBase64(encodePlainArtifactStoredContent({ kind, title: kind })),
            body: decodeBase64(encodePlainArtifactStoredContent(body)),
            dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        },
    });
}

async function seedFixture() {
    const account = await db.account.create({
        data: { encryptionMode: 'plain' },
    });
    const keyPair = nacl.sign.keyPair();
    const xWingKey = new Uint8Array((await machineSecretGrantTestKeys(keyPair.secretKey)).xWingPublicKey);
    const machineId = `machine-${randomUUID()}`;
    const installationId = `inst-${randomUUID()}`;
    await db.machine.create({
        data: {
            id: machineId,
            accountId: account.id,
            metadata: '{}',
            installationId,
            installationPublicKey: new Uint8Array(keyPair.publicKey),
            installationXWingPublicKey: xWingKey,
            active: true,
        },
    });
    const source = await inTx(async tx => createProjectSourceInTx(tx, account.id, {
        serverId,
        requestKey: randomUUID(),
        name: 'Perf Fixture',
        audience: [],
    }));
    if (!source.ok) throw new Error(`Failed to create project source: ${JSON.stringify(source)}`);

    const envArtifact = await createArtifact(account.id, 'deployment-environment.v1');
    const environment = await db.deploymentEnvironment.create({
        data: {
            id: `env-${randomUUID()}`,
            projectSourceId: source.source.id,
            revision: 3,
            protection: 'nonProduction',
            purpose: 'standard',
            deployerMode: 'members',
            controllerMachineId: machineId,
            buildMachineId: machineId,
            contentArtifactId: envArtifact.id,
            contentHeaderVersion: 1,
            contentBodyVersion: 1,
            dataAgentAccess: 'read',
            dataEditorMode: 'chosen',
            createdByAccountId: account.id,
        },
    });

    const runtimeLinkArtifact = await createArtifact(account.id, 'deployment-target-link.v1');
    const runtimeLink = await db.deploymentTargetLink.create({
        data: {
            id: `link-rt-${randomUUID()}`,
            environmentId: environment.id,
            revision: 1,
            role: 'runtime',
            sourceKind: 'host',
            hostTargetId: 'own-server',
            targetKind: 'ownServer',
            state: 'deployed',
            contentArtifactId: runtimeLinkArtifact.id,
            contentHeaderVersion: 1,
            contentBodyVersion: 1,
            createdByAccountId: account.id,
            machines: {
                create: [{ machineId, installationId, state: 'active', position: 0 }],
            },
        },
    });

    const dataLinkArtifact = await createArtifact(account.id, 'deployment-target-link.v1');
    const dataLink = await db.deploymentTargetLink.create({
        data: {
            id: `link-data-${randomUUID()}`,
            environmentId: environment.id,
            revision: 1,
            role: 'data',
            sourceKind: 'plugin',
            pluginId: 'happier.neon',
            contributionLocalId: 'neon-db',
            targetKind: 'neon',
            state: 'provisioned',
            contentArtifactId: dataLinkArtifact.id,
            contentHeaderVersion: 1,
            contentBodyVersion: 1,
            createdByAccountId: account.id,
        },
    });

    await db.deploymentEnvironment.update({
        where: { id: environment.id },
        data: { runtimeTargetLinkId: runtimeLink.id },
    });

    const receiptArtifact = await createArtifact(account.id, 'deployment-receipt.v1');
    const deployment = await db.deployment.create({
        data: {
            id: `dep-${randomUUID()}`,
            environmentId: environment.id,
            targetLinkId: runtimeLink.id,
            revision: 1,
            operation: 'deploy',
            state: 'queued',
            requestKey: `req-${randomUUID()}`,
            requestedByAccountId: account.id,
            actionOperationId: `op-${randomUUID()}`,
            contentArtifactId: receiptArtifact.id,
            contentHeaderVersion: 1,
            contentBodyVersion: 1,
            acceptedControllerMachineId: machineId,
            acceptedControllerInstallationId: installationId,
        },
    });

    return { account, keyPair, machineId, installationId, source: source.source, environment, runtimeLink, dataLink, deployment };
}

describe('NEON-DBW-BACKEND-HUNT-1208 F6 + F10 cost contracts', () => {
    it('F6a: readEnvironmentBindingPreparationInTx overlaps its independent DB reads into 2 Promise.all stages with 0 output Zod .parse', async () => {
        const fixture = await seedFixture();
        const parseSpy = vi.spyOn(EnvironmentSecretLaunchAdmissionResultV1Schema, 'parse');
        try {
            const result = await inTx(async tx => {
                const tracked = wrapTxWithWaveCounter(tx);
                const res = await readEnvironmentSecretLaunchAdmissionInTx(
                    tracked.tx,
                    fixture.account.id,
                    {
                        kind: 'bindingPreparation',
                        serverId,
                        environmentId: fixture.environment.id,
                        expectedRevision: fixture.environment.revision,
                        targetLinkId: fixture.runtimeLink.id,
                        dataRoleTargetLinkIds: [fixture.dataLink.id],
                        domainIds: ['domain-missing-1'],
                        copyRestoreRecipient: {
                            machineId: fixture.machineId,
                            installationId: fixture.installationId,
                        },
                    },
                );
                return { res, stats: tracked.stats() };
            });

            expect(result.res.ok).toBe(true);
            if (result.res.ok) {
                expect(result.res.bindingPreparation?.runtimeInstallations).toHaveLength(1);
                expect(result.res.bindingPreparation?.controllerInstallation?.machineId).toBe(fixture.machineId);
                expect(result.res.bindingPreparation?.copyRestoreInstallation?.machineId).toBe(fixture.machineId);
                expect(result.res.bindingPreparation?.domainDestinations?.status).toBe('incomplete');
                expect(EnvironmentSecretLaunchAdmissionResultV1Schema.safeParse(result.res).success).toBe(true);
            }
            // Before F6: 6 sequential reads after loadDeploymentEnvironmentInTx (maxConcurrency === 1).
            // After F6: 2 Promise.all stages of 3 reads each -> maxConcurrency >= 3.
            expect(result.stats.maxConcurrency).toBeGreaterThanOrEqual(3);
            expect(parseSpy).toHaveBeenCalledTimes(0);
        } finally {
            parseSpy.mockRestore();
        }
    });

    it('F6b: readDeploymentReadAuthorizationInTx overlaps independent reads for managed_deployment databaseTarget', async () => {
        const fixture = await seedFixture();
        const binding: ExternalActionExecutionAuthorizationBindingV1 = {
            serverIdentityId: serverId,
            accountId: fixture.account.id,
            authentication: { kind: 'account', tokenEpoch: 0 },
            accountEncryptionMode: 'plain',
            machineId: fixture.machineId,
            installationId: fixture.installationId,
            custodianAccountId: fixture.account.id,
            actionId: ACTION_INVOKE_ACTION_ID_V1,
            requestId: 'req-f6b',
            requestEnvelopeDigest: 'd'.repeat(43),
            target: { kind: 'machine', machineId: fixture.machineId },
        };
        const admission = {
            actionId: ACTION_INVOKE_ACTION_ID_V1,
            action: parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1)!,
            environmentId: fixture.environment.id,
            targetLinkId: fixture.dataLink.id,
            databaseTarget: {
                kind: 'managed_deployment' as const,
                environment: {
                    serverId,
                    projectSourceId: fixture.source.id,
                    environmentId: fixture.environment.id,
                },
                targetLinkId: fixture.dataLink.id,
                contribution: {
                    pluginId: 'happier.neon',
                    contributionId: 'neon-db',
                },
                database: 'main',
            },
        };

        const result = await inTx(async tx => {
            const tracked = wrapTxWithWaveCounter(tx);
            const res = await readDeploymentReadAuthorizationInTx(tracked.tx, binding, admission as any, {}, 'present_user');
            return { res, stats: tracked.stats() };
        });

        expect(result.res).toMatchObject({
            ok: true,
            artifactIds: [fixture.environment.contentArtifactId, fixture.dataLink.contentArtifactId],
            deploymentDatabaseAccess: {
                agentLevel: 'read',
                policyEnvironmentId: fixture.environment.id,
                policyRevision: fixture.environment.revision,
            },
        });
        // Before F6: policy -> controller -> scope (sequential, maxConcurrency === 1).
        // After F6: overlapped via Promise.all -> maxConcurrency >= 2 (controller + scope + policy).
        expect(result.stats.maxConcurrency).toBeGreaterThanOrEqual(2);
    });

    it('F10: projectDeploymentTargetHeader and transitionDeploymentInTx perform 0 internal DB-row Zod .parse calls', async () => {
        const fixture = await seedFixture();
        const linkParseSpy = vi.spyOn(DeploymentTargetLinkHeaderV1Schema, 'parse');
        const receiptResultParseSpy = vi.spyOn(DeploymentReceiptResultV1Schema, 'parse');
        const stateParseSpy = vi.spyOn(DeploymentStateV1Schema, 'parse');
        try {
            // 1. projectDeploymentTargetHeader over persisted link rows (N=2 -> 0 .parse calls)
            const headers = await inTx(tx => readDeploymentTargetsInTx(tx, fixture.environment.id));
            expect(headers).toHaveLength(2);
            for (const header of headers) {
                expect(DeploymentTargetLinkHeaderV1Schema.safeParse(header).success).toBe(true);
            }
            expect(linkParseSpy).toHaveBeenCalledTimes(0);

            // Also verify direct single-row call still produces exact schema-valid projection
            const rawLinks = await db.deploymentTargetLink.findMany({
                where: { environmentId: fixture.environment.id },
                include: { machines: { orderBy: { position: 'asc' } } },
            });
            for (const row of rawLinks) {
                const projected = projectDeploymentTargetHeader(row);
                expect(DeploymentTargetLinkHeaderV1Schema.safeParse(projected).success).toBe(true);
            }
            expect(linkParseSpy).toHaveBeenCalledTimes(0);

            // 2. transitionDeploymentInTx: queued -> running (receiptResult + state transition check -> 0 .parse calls)
            const body = {
                serverId,
                environmentId: fixture.environment.id,
                deploymentId: fixture.deployment.id,
                actionOperationId: fixture.deployment.actionOperationId,
                expectedRevision: fixture.deployment.revision,
                kind: 'stage' as const,
                state: 'running' as const,
                machineId: fixture.machineId,
                installationId: fixture.installationId,
            };
            const proof = signMachineInstallationProof({
                payload: {
                    version: 1,
                    machineId: fixture.machineId,
                    installationId: fixture.installationId,
                    accountId: fixture.account.id,
                    deploymentTransition: {
                        serverId,
                        environmentId: fixture.environment.id,
                        deploymentId: fixture.deployment.id,
                        actionOperationId: fixture.deployment.actionOperationId,
                        expectedRevision: fixture.deployment.revision,
                        requestBodyDigest: computeDeploymentTransitionRequestDigestV1(body),
                    },
                },
                privateKey: fixture.keyPair.secretKey,
            });
            const transitioned = await inTx(tx => transitionDeploymentInTx(
                tx,
                fixture.account.id,
                { ...body, proof },
            ));
            expect(transitioned).toMatchObject({
                ok: true,
                environmentId: fixture.environment.id,
                deploymentId: fixture.deployment.id,
                state: 'running',
            });
            expect(DeploymentReceiptResultV1Schema.safeParse(transitioned).success).toBe(true);
            expect(receiptResultParseSpy).toHaveBeenCalledTimes(0);
            expect(stateParseSpy).toHaveBeenCalledTimes(0);
        } finally {
            linkParseSpy.mockRestore();
            receiptResultParseSpy.mockRestore();
            stateParseSpy.mockRestore();
        }
    });
});
