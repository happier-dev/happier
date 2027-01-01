import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { createHash, randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    computeDeploymentTransitionRequestDigestV1,
    encodePlainArtifactStoredContent,
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
} from '@happier-dev/protocol';
import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { DeploymentEnvironmentContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { getDbProviderFromEnv } from '@/config/databaseProvider';
import { inTx, type Tx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';

import { admitDeploymentDefinitionMachinesInTx } from './deploymentAdmission';
import {
    deleteDeploymentEnvironmentInTx,
    readCompleteTeardownTargetLinkIdsInTx,
    unlinkDeploymentTargetInTx,
} from './deploymentDispositionService';
import { createDeploymentDomainInTx, prepareDeploymentDomainContentInTx } from './deploymentDomainService';
import { createDeploymentEnvironmentInTx, setDeploymentEnvironmentBindingsInTx, updateDeploymentEnvironmentInTx } from './deploymentEnvironmentService';
import { readDeploymentPreparationAuthorizationInTx } from './deploymentPreparationAuthorization';
import { listDeploymentEnvironmentsInTx } from './deploymentReadService';
import { createDeploymentInTx, settleDeploymentsOnControllerOffline, transitionDeploymentInTx } from './deploymentService';
import { linkDeploymentTargetInTx } from './deploymentTargetLinkService';
import { readLatestDeploymentTeardownsInTx } from './deploymentTeardownProof';

const serverId = `srv_${'4'.repeat(32)}`;
let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({
        tempDirPrefix: 'deployment-wave4-query-cost-',
        initEncrypt: true,
        env: {
            HAPPIER_SERVER_IDENTITY_ID: serverId,
        },
    });
}, 600_000);

afterAll(async () => {
    await harness?.close();
});

type PrismaReq = { model?: string; action: string; args: unknown };

function createQueryObserver() {
    const requests: PrismaReq[] = [];
    const stop = observePrismaRequests(db, { before: request => { requests.push(request as PrismaReq); } });
    const reset = () => { requests.length = 0; };
    const readActions = new Set(['findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany', 'count', 'aggregate', 'groupBy']);
    const countReads = (model: string) => requests.filter(r => r.model === model && readActions.has(r.action)).length;
    /** Whole rows only; the audience of stored content reads ids of the same tables. */
    const countRowReads = (model: string) => requests.filter(r => r.model === model && readActions.has(r.action)
        && !(typeof r.args === 'object' && r.args !== null && 'select' in r.args)).length;
    const countAction = (model: string, action: string) => requests.filter(r => r.model === model && r.action === action).length;
    const countRaw = (match?: RegExp | string) => requests.filter(r => (r.action === 'queryRaw' || r.action === '$queryRaw' || r.action === '$queryRawUnsafe')
        && (!match || (typeof match === 'string' ? JSON.stringify(r.args).includes(match) : match.test(JSON.stringify(r.args))))).length;
    // Exact Source admission reads rows through Prisma on SQLite and captures policy facts in SQL on PostgreSQL.
    const countSourceReads = () => countRowReads('ProjectSource') + countRaw('capture_sources');
    return { requests, stop, reset, countReads, countRowReads, countAction, countRaw, countSourceReads };
}

async function withQueryCounter<T>(run: (tx: Tx, helpers: ReturnType<typeof createQueryObserver>) => Promise<T>) {
    const obs = createQueryObserver();
    try {
        return await inTx(async tx => run(tx, obs));
    } finally {
        obs.stop();
    }
}

async function createPlainArtifact(accountId: string, kind: string, body: unknown = {}) {
    const created = await createArtifact({
        actorUserId: accountId,
        artifactId: randomUUID(),
        header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Wave4 cost test' })),
        body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: typeof body === 'string' ? body : JSON.stringify(body) })),
        dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
    });
    if (!created.ok) throw new Error(created.error);
    return created.artifact;
}

function makeEnvContent(name: string, composeDocument = '{"services":{"app":{"image":"app:1"}}}') {
    return DeploymentEnvironmentContentV1Schema.parse({
        name,
        retainPreviousDeployments: 1,
        bindings: [],
        definition: {
            kind: 'stored',
            contentRevision: 1,
            document: composeDocument,
            profiles: [],
            services: ['app'],
            composeDigest: `sha256:${createHash('sha256').update(composeDocument).digest('hex')}`,
        },
    });
}

async function createMachine(accountId: string, overrides?: Partial<{ revokedAt: Date | null }>) {
    const keys = installationKeyPairFixture();
    const machine = await db.machine.create({
        data: {
            id: randomUUID(),
            accountId,
            metadata: encodePlainMachineStoredContent({
                host: 'Wave4',
                platform: 'linux',
                happyCliVersion: 'test',
                homeDir: '/home/test',
                happyHomeDir: '/home/test/.happier',
            }),
            dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            installationId: randomUUID(),
            installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
            ...(overrides?.revokedAt !== undefined ? { revokedAt: overrides.revokedAt } : {}),
        },
    });
    return { machine, keys };
}

describe('O-DEPLOY Wave 4 Server hot-path optimizations ([S1]-[S7])', () => {
    it('[S1]: admitDeploymentDefinitionMachinesInTx resolves custody + actor admission in 1 Machine query pass', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'S1 Team' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });

        const { machine: m1 } = await createMachine(owner.id);
        const { machine: m2 } = await createMachine(owner.id);
        const { machine: revokedMachine } = await createMachine(owner.id, { revokedAt: new Date() });

        await db.machineGrant.create({
            data: { machineId: m1.id, principalKind: 'team', teamId: team.id, accessLevel: 'admin', createdByAccountId: owner.id },
        });
        await db.machineGrant.create({
            data: { machineId: m1.id, principalKind: 'account', accountId: viewer.id, accessLevel: 'view', createdByAccountId: owner.id },
        });

        // 1a: Account owner === actor with duplicate machineIds -> 1 Machine.findMany, 0 MachineGrant.findMany
        await withQueryCounter(async (tx, { countReads }) => {
            const failure = await admitDeploymentDefinitionMachinesInTx(
                tx,
                owner.id,
                { kind: 'account', accountId: owner.id },
                [
                    { machineId: m1.id, role: 'controller' },
                    { machineId: m1.id, role: 'build' },
                    { machineId: m2.id, role: 'target', installationId: m2.installationId! },
                ],
            );
            expect(failure).toBeNull();
            expect(countReads('Machine')).toBe(1);
            expect(countReads('MachineGrant')).toBe(0);
        });

        // 1b: Team owner -> 1 Machine.findMany pass
        await withQueryCounter(async (tx, { countReads }) => {
            const failure = await admitDeploymentDefinitionMachinesInTx(
                tx,
                owner.id,
                { kind: 'team', teamId: team.id },
                [{ machineId: m1.id, role: 'controller' }],
            );
            expect(failure).toBeNull();
            expect(countReads('Machine')).toBe(1);
        });

        // 1c: Security invariants preserved
        const missingCustody = await inTx(tx => admitDeploymentDefinitionMachinesInTx(
            tx,
            owner.id,
            { kind: 'team', teamId: team.id },
            [{ machineId: m2.id, role: 'controller' }],
        ));
        expect(missingCustody).toMatchObject({
            ok: false,
            error: 'machine_unavailable',
            role: 'controller',
            diagnostic: { reason: 'source_machine_access_missing' },
        });

        const revokedFailure = await inTx(tx => admitDeploymentDefinitionMachinesInTx(
            tx,
            owner.id,
            { kind: 'account', accountId: owner.id },
            [{ machineId: revokedMachine.id, role: 'target' }],
        ));
        expect(revokedFailure).toMatchObject({ ok: false, error: 'machine_unavailable', role: 'target' });

        const viewOnlyDenied = await inTx(tx => admitDeploymentDefinitionMachinesInTx(
            tx,
            viewer.id,
            { kind: 'account', accountId: owner.id },
            [{ machineId: m1.id, role: 'target' }],
        ));
        expect(viewOnlyDenied).toEqual({ ok: false, error: 'deployment_access_denied' });
    });

    it('[S2]: readLatestDeploymentTeardownsInTx computes hasEarlierNonSkipped in SQL and eliminates N+1 Deployment.findFirst', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId,
            requestKey: randomUUID(),
            name: 'S2 Teardown Proof Source',
            audience: [],
        }));
        if (!source.ok) throw new Error(source.error);

        const { machine } = await createMachine(owner.id);
        const envArt = await createPlainArtifact(owner.id, 'deployment-environment.v1', makeEnvContent('S2 Env'));
        const linkArt = await createPlainArtifact(owner.id, 'deployment-target-link.v1');
        const receiptArt = await createPlainArtifact(owner.id, 'deployment-receipt.v1');

        const env = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: source.source.id,
                createdByAccountId: owner.id,
                controllerMachineId: machine.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'managers',
                contentArtifactId: envArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });

        const createLink = async () => db.deploymentTargetLink.create({
            data: {
                environmentId: env.id,
                createdByAccountId: owner.id,
                role: 'runtime',
                sourceKind: 'host',
                hostTargetId: 'own-server',
                targetKind: 'ownServer',
                state: 'configured',
                contentArtifactId: linkArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
                machines: { create: [{ machineId: machine.id, installationId: machine.installationId!, position: 0, state: 'joining' }] },
            },
            include: { machines: true },
        });

        const linkFreshWithSkipped = await createLink();
        const linkWithEarlierNonSkipped = await createLink();
        const linkNoDeployments = await createLink();

        const t1 = new Date('2026-11-30T10:00:00.000Z');
        const t2 = new Date('2026-11-30T10:01:00.000Z');

        // linkFreshWithSkipped: 1 earlier skipped + 1 unstarted failed deploy -> hasEarlierNonSkipped MUST be false (complete teardown!)
        await db.deployment.create({
            data: {
                environmentId: env.id,
                targetLinkId: linkFreshWithSkipped.id,
                requestedByAccountId: owner.id,
                requestKey: randomUUID(),
                actionOperationId: randomUUID(),
                operation: 'deploy',
                state: 'skipped',
                requestedAt: t1,
                settledAt: t1,
                contentArtifactId: receiptArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });
        await db.deployment.create({
            data: {
                environmentId: env.id,
                targetLinkId: linkFreshWithSkipped.id,
                requestedByAccountId: owner.id,
                requestKey: randomUUID(),
                actionOperationId: randomUUID(),
                operation: 'deploy',
                state: 'failed',
                requestedAt: t2,
                startedAt: null,
                settledAt: t2,
                contentArtifactId: receiptArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });

        // linkWithEarlierNonSkipped: 1 earlier failed + 1 unstarted failed deploy -> hasEarlierNonSkipped MUST be true (NOT complete teardown!)
        await db.deployment.create({
            data: {
                environmentId: env.id,
                targetLinkId: linkWithEarlierNonSkipped.id,
                requestedByAccountId: owner.id,
                requestKey: randomUUID(),
                actionOperationId: randomUUID(),
                operation: 'deploy',
                state: 'failed',
                requestedAt: t1,
                startedAt: t1,
                settledAt: t1,
                contentArtifactId: receiptArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });
        await db.deployment.create({
            data: {
                environmentId: env.id,
                targetLinkId: linkWithEarlierNonSkipped.id,
                requestedByAccountId: owner.id,
                requestKey: randomUUID(),
                actionOperationId: randomUUID(),
                operation: 'deploy',
                state: 'failed',
                requestedAt: t2,
                startedAt: null,
                settledAt: t2,
                contentArtifactId: receiptArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });

        const links = [linkFreshWithSkipped, linkWithEarlierNonSkipped, linkNoDeployments];

        // Verify readLatestDeploymentTeardownsInTx exposes hasEarlierNonSkipped accurately
        const teardowns = await inTx(tx => readLatestDeploymentTeardownsInTx(tx, env.id, links.map(l => l.id)));
        expect(teardowns.get(linkFreshWithSkipped.id)?.hasEarlierNonSkipped).toBe(false);
        expect(teardowns.get(linkWithEarlierNonSkipped.id)?.hasEarlierNonSkipped).toBe(true);
        expect(teardowns.get(linkNoDeployments.id)?.hasEarlierNonSkipped).toBe(false);

        // Verify readCompleteTeardownTargetLinkIdsInTx issues 0 Deployment.findFirst queries
        await withQueryCounter(async (tx, { countReads, countRaw }) => {
            const completeIds = await readCompleteTeardownTargetLinkIdsInTx(tx, env.id, links, null, links);
            expect(completeIds).toEqual([linkFreshWithSkipped.id, linkNoDeployments.id]);
            expect(countReads('Deployment')).toBe(0);
            expect(countRaw('attempt_count')).toBe(1);
        });

        // Verify PostgreSQL SQL parity & BigInt attempt_count handling
        const previousProvider = process.env.HAPPIER_DB_PROVIDER;
        try {
            process.env.HAPPIER_DB_PROVIDER = 'postgres';
            let capturedSql = '';
            const pgTeardowns = await readLatestDeploymentTeardownsInTx({
                $queryRaw: async (query: { strings?: readonly string[]; sql?: string }) => {
                    capturedSql = query.sql ?? (query.strings ? query.strings.join('?') : String(query));
                    return [
                        {
                            id: 'dep-pg-1',
                            targetLinkId: linkFreshWithSkipped.id,
                            operation: 'deploy',
                            state: 'failed',
                            startedAt: null,
                            settledAt: t2,
                            teardownProof: null,
                            acceptedControllerMachineId: null,
                            acceptedControllerInstallationId: null,
                            acceptedBuildMachineId: null,
                            acceptedBuildInstallationId: null,
                            attempt_count: 1n,
                        },
                        {
                            id: 'dep-pg-2',
                            targetLinkId: linkWithEarlierNonSkipped.id,
                            operation: 'deploy',
                            state: 'failed',
                            startedAt: null,
                            settledAt: t2,
                            teardownProof: null,
                            acceptedControllerMachineId: null,
                            acceptedControllerInstallationId: null,
                            acceptedBuildMachineId: null,
                            acceptedBuildInstallationId: null,
                            attempt_count: 2n,
                        },
                    ];
                },
            } as unknown as Tx, env.id, [linkFreshWithSkipped.id, linkWithEarlierNonSkipped.id]);
            expect(capturedSql).toMatch(/COUNT\(\*\)\s+OVER\s*\(\s*PARTITION BY\s+"targetLinkId"\s*\)\s+AS\s+attempt_count/i);
            expect(capturedSql).toMatch(/state\s*<>/i);
            expect(pgTeardowns.get(linkFreshWithSkipped.id)?.hasEarlierNonSkipped).toBe(false);
            expect(pgTeardowns.get(linkWithEarlierNonSkipped.id)?.hasEarlierNonSkipped).toBe(true);
        } finally {
            if (previousProvider === undefined) delete process.env.HAPPIER_DB_PROVIDER;
            else process.env.HAPPIER_DB_PROVIDER = previousProvider;
        }
    });

    it('[S3]: unlink, delete, and link-replace eliminate duplicate DeploymentTargetLink and buildMachine reads', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId,
            requestKey: randomUUID(),
            name: 'S3 Source',
            audience: [],
        }));
        if (!source.ok) throw new Error(source.error);

        const { machine: controller } = await createMachine(owner.id);
        const { machine: builder } = await createMachine(owner.id);
        const envArt = await createPlainArtifact(owner.id, 'deployment-environment.v1', makeEnvContent('S3 Env'));
        const linkArt = await createPlainArtifact(owner.id, 'deployment-target-link.v1');
        const linkArt2 = await createPlainArtifact(owner.id, 'deployment-target-link.v1');
        const dataLinkArt = await createPlainArtifact(owner.id, 'deployment-target-link.v1');

        const env = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: source.source.id,
                createdByAccountId: owner.id,
                controllerMachineId: controller.id,
                buildMachineId: builder.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'managers',
                contentArtifactId: envArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });
        const runtimeLink = await db.deploymentTargetLink.create({
            data: {
                environmentId: env.id,
                createdByAccountId: owner.id,
                role: 'runtime',
                sourceKind: 'host',
                hostTargetId: 'own-server',
                targetKind: 'ownServer',
                state: 'configured',
                contentArtifactId: linkArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
                machines: { create: [{ machineId: controller.id, installationId: controller.installationId!, position: 0, state: 'active' }] },
            },
        });
        const dataLink = await db.deploymentTargetLink.create({
            data: {
                environmentId: env.id,
                createdByAccountId: owner.id,
                role: 'data',
                sourceKind: 'plugin',
                pluginId: 'happier.deploy.supabase',
                contributionLocalId: 'database',
                targetKind: 'postgres',
                state: 'configured',
                contentArtifactId: dataLinkArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });
        await db.deploymentEnvironment.update({ where: { id: env.id }, data: { runtimeTargetLinkId: runtimeLink.id } });

        // 3a: record-only unlink reads the links once and the builder once to retain its grants.
        await withQueryCounter(async (tx, { countReads }) => {
            const unlinked = await unlinkDeploymentTargetInTx(tx, owner.id, {
                serverId,
                environmentId: env.id,
                targetLinkId: dataLink.id,
                expectedRevision: 1,
                expectedTargetLinkRevision: 1,
                requestKey: randomUUID(),
            });
            expect(unlinked).toMatchObject({ ok: true, targetLinkId: dataLink.id });
            expect(countReads('DeploymentTargetLink')).toBe(1);
            expect(countReads('Machine')).toBe(1);
        });

        // 3b: linkDeploymentTargetInTx with replacesLinkId -> 1 DeploymentTargetLink read
        let replacedLinkRevision = 1;
        await withQueryCounter(async (tx, { countRowReads }) => {
            const linked = await linkDeploymentTargetInTx(tx, owner.id, {
                serverId,
                environmentId: env.id,
                expectedRevision: 2,
                role: 'runtime',
                targetId: 'own-server',
                replacesLinkId: runtimeLink.id,
                expectedTargetLinkRevision: 1,
                machines: [{ machineId: controller.id, installationId: controller.installationId! }],
                requestKey: randomUUID(),
                contentArtifactId: linkArt2.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            });
            expect(linked.ok).toBe(true);
            if (linked.ok) replacedLinkRevision = linked.targetLinkRevision;
            expect(countRowReads('DeploymentTargetLink')).toBe(1);
        });
        expect(replacedLinkRevision).toBe(1);

        // 3c: deleteDeploymentEnvironmentInTx -> 1 DeploymentTargetLink read
        await withQueryCounter(async (tx, { countRowReads }) => {
            const deleted = await deleteDeploymentEnvironmentInTx(tx, owner.id, {
                serverId,
                environmentId: env.id,
                expectedRevision: 3,
                requestKey: randomUUID(),
            });
            expect(deleted).toMatchObject({ ok: true, environmentId: env.id });
            expect(countRowReads('DeploymentTargetLink')).toBe(1);
        });
    });

    it('[S4]: createDeploymentInTx batches pendingDeploy content admission and skips duplicate publish on non-prod promote', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId,
            requestKey: randomUUID(),
            name: 'S4 Source',
            audience: [],
        }));
        if (!source.ok) throw new Error(source.error);

        const { machine } = await createMachine(owner.id);
        const envArt = await createPlainArtifact(owner.id, 'deployment-environment.v1', makeEnvContent('S4 Env'));
        const envArtUpdated = await createPlainArtifact(
            owner.id,
            'deployment-environment.v1',
            DeploymentEnvironmentContentV1Schema.parse({
                name: 'S4 Env',
                retainPreviousDeployments: 1,
                bindings: [],
                definition: {
                    kind: 'stored',
                    contentRevision: 2,
                    document: '{"services":{"app":{"image":"app:2"}}}',
                    profiles: [],
                    services: ['app'],
                    composeDigest: `sha256:${createHash('sha256').update('{"services":{"app":{"image":"app:2"}}}').digest('hex')}`,
                },
            }),
        );
        const linkArt = await createPlainArtifact(owner.id, 'deployment-target-link.v1');
        const receiptArt1 = await createPlainArtifact(owner.id, 'deployment-receipt.v1');
        const receiptArt2 = await createPlainArtifact(owner.id, 'deployment-receipt.v1');
        const receiptArtPromote = await createPlainArtifact(owner.id, 'deployment-receipt.v1');

        const env = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: source.source.id,
                createdByAccountId: owner.id,
                controllerMachineId: machine.id,
                buildMachineId: machine.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'managers',
                contentArtifactId: envArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });
        const link = await db.deploymentTargetLink.create({
            data: {
                environmentId: env.id,
                createdByAccountId: owner.id,
                role: 'runtime',
                sourceKind: 'host',
                hostTargetId: 'own-server',
                targetKind: 'ownServer',
                state: 'configured',
                contentArtifactId: linkArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
                machines: { create: [{ machineId: machine.id, installationId: machine.installationId!, position: 0, state: 'active' }] },
            },
        });
        await db.deploymentEnvironment.update({ where: { id: env.id }, data: { runtimeTargetLinkId: link.id } });

        // 4a: Non-production promote skips intermediate environment publish -> 1 environment publish, not 2
        const sourceDeployment = await db.deployment.create({
            data: {
                environmentId: env.id,
                targetLinkId: link.id,
                requestedByAccountId: owner.id,
                requestKey: randomUUID(),
                actionOperationId: randomUUID(),
                operation: 'deploy',
                state: 'succeeded',
                contentArtifactId: receiptArt1.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });

        const seqBeforePromote = (await db.account.findUniqueOrThrow({ where: { id: owner.id }, select: { seq: true } })).seq;
        await withQueryCounter(async (tx) => {
            const promoted = await createDeploymentInTx(tx, owner.id, {
                serverId,
                environmentId: env.id,
                targetLinkId: link.id,
                expectedRevision: 1,
                expectedTargetLinkRevision: 1,
                sourceDeploymentId: sourceDeployment.id,
                requestKey: randomUUID(),
                actionOperationId: randomUUID(),
                contentArtifactId: receiptArtPromote.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
                destinationContent: {
                    contentArtifactId: envArtUpdated.id,
                    contentHeaderVersion: 1,
                    contentBodyVersion: 1,
                },
            }, 'promote');
            expect(promoted.ok).toBe(true);
        });
        const seqAfterPromote = (await db.account.findUniqueOrThrow({ where: { id: owner.id }, select: { seq: true } })).seq;
        // 3 cursors: 1 env publish (admittedRevision=3) + 1 receipt publish + 1 activityChanged (instead of 4 with duplicate env publish!)
        expect(seqAfterPromote - seqBeforePromote).toBe(3);

        // 4b: whenBusy: 'supersede' + pendingDeploy batches receipt + env artifact header reads into 1 Artifact.findMany
        const supersedeRequestKey = randomUUID();
        const supersedeActionOpId = randomUUID();
        await withQueryCounter(async (tx, { countReads }) => {
            const superseded = await createDeploymentInTx(tx, owner.id, {
                serverId,
                environmentId: env.id,
                targetLinkId: link.id,
                expectedRevision: 3,
                expectedTargetLinkRevision: 1,
                whenBusy: 'supersede',
                pendingDeploy: {
                    t: 'plain',
                    v: {
                        sourceIntent: {
                            kind: 'stored',
                            contentRevision: 2,
                            composeDigest: `sha256:${createHash('sha256').update('{"services":{"app":{"image":"app:2"}}}').digest('hex')}`,
                            document: '{"services":{"app":{"image":"app:2"}}}', profiles: [], services: ['app'],
                        },
                        requestKey: supersedeRequestKey,
                        targetLinkId: link.id,
                        actionOperationId: supersedeActionOpId,
                    },
                },
                requestKey: supersedeRequestKey,
                actionOperationId: supersedeActionOpId,
                contentArtifactId: receiptArt2.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            }, 'deploy');
            expect(superseded.ok).toBe(true);
            expect(countReads('Artifact')).toBe(1);
        });
    });

    it('[S5]: listDeploymentEnvironmentsInTx batches dataTargetLinks artifact admission across multiple owners', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const teamA = await db.team.create({ data: { name: 'S5 Team A' } });
        const teamB = await db.team.create({ data: { name: 'S5 Team B' } });
        await db.teamMembership.createMany({
            data: [
                { teamId: teamA.id, accountId: owner.id, role: 'owner' },
                { teamId: teamB.id, accountId: owner.id, role: 'owner' },
            ],
        });
        const { machine } = await createMachine(owner.id);

        const makeEnvWithDataLink = async (sourceOwner: { kind: 'account'; accountId: string } | { kind: 'team'; teamId: string }, label: string) => {
            const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
                serverId,
                requestKey: randomUUID(),
                name: label,
                ...(sourceOwner.kind === 'team' ? { owner: sourceOwner } : {}),
                audience: [],
            }));
            if (!source.ok) throw new Error(source.error);
            const envArt = await createPlainArtifact(owner.id, 'deployment-environment.v1', makeEnvContent(label));
            const dataArt = await createPlainArtifact(owner.id, 'deployment-target-link.v1');
            if (sourceOwner.kind === 'team') {
                await db.artifactGrant.createMany({
                    data: [
                        { artifactId: envArt.id, principalKind: 'team', teamId: sourceOwner.teamId, accessLevel: 'admin', createdByAccountId: owner.id },
                        { artifactId: dataArt.id, principalKind: 'team', teamId: sourceOwner.teamId, accessLevel: 'admin', createdByAccountId: owner.id },
                    ],
                });
            }
            const env = await db.deploymentEnvironment.create({
                data: {
                    projectSourceId: source.source.id,
                    createdByAccountId: owner.id,
                    controllerMachineId: machine.id,
                    protection: 'nonProduction',
                    purpose: 'standard',
                    deployerMode: 'managers',
                    contentArtifactId: envArt.id,
                    contentHeaderVersion: 1,
                    contentBodyVersion: 1,
                },
            });
            const dataLink = await db.deploymentTargetLink.create({
                data: {
                    environmentId: env.id,
                    createdByAccountId: owner.id,
                    role: 'data',
                    sourceKind: 'plugin',
                    pluginId: 'happier.deploy.supabase',
                    contributionLocalId: 'database',
                    targetKind: 'postgres',
                    state: 'configured',
                    contentArtifactId: dataArt.id,
                    contentHeaderVersion: 1,
                    contentBodyVersion: 1,
                },
            });
            return { env, dataLink };
        };

        const e1 = await makeEnvWithDataLink({ kind: 'account', accountId: owner.id }, 'S5 Personal');
        const e2 = await makeEnvWithDataLink({ kind: 'team', teamId: teamA.id }, 'S5 Team A');
        const e3 = await makeEnvWithDataLink({ kind: 'team', teamId: teamB.id }, 'S5 Team B');

        await withQueryCounter(async (tx, { countReads, requests }) => {
            const listed = await listDeploymentEnvironmentsInTx(tx, owner.id, {
                serverId,
                dataTargetLinks: true,
                environmentIds: [e1.env.id, e2.env.id, e3.env.id],
            });
            expect(listed.ok).toBe(true);
            if (!listed.ok) throw new Error(listed.error);
            const returnedDataLinks = 'dataTargetLinks' in listed ? listed.dataTargetLinks : undefined;
            expect(returnedDataLinks?.map(l => l.id).sort()).toEqual(
                [e1.dataLink.id, e2.dataLink.id, e3.dataLink.id].sort(),
            );
            // 1 batched Artifact.findMany for all 3 owners' dataTargetLinks (plus 1 for page/source admission = 2 total, down from 4)
            expect(countReads('Artifact')).toBe(2);
            // 1 batched ArtifactGrant read across both teams (not 2 separate per-owner reads)
            expect(requests.filter(r => r.model === 'ArtifactGrant' && JSON.stringify(r.args).includes('"accessLevel":"admin"'))).toHaveLength(1);
        });
    });

    it('[S6]: settleDeploymentsOnControllerOffline settles all in-flight receipts in 1 transaction with deduplicated Source reads', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId,
            requestKey: randomUUID(),
            name: 'S6 Offline Source',
            audience: [],
        }));
        if (!source.ok) throw new Error(source.error);

        const { machine: controller } = await createMachine(owner.id);
        const envArt = await createPlainArtifact(owner.id, 'deployment-environment.v1', makeEnvContent('S6 Env'));
        const linkArt = await createPlainArtifact(owner.id, 'deployment-target-link.v1');
        const receiptArt = await createPlainArtifact(owner.id, 'deployment-receipt.v1');

        const receiptIds: string[] = [];
        const startedAt = new Date('2026-11-30T11:00:00.000Z');
        const wentOfflineAt = new Date('2026-11-30T11:05:00.000Z');

        for (let i = 0; i < 3; i++) {
            const env = await db.deploymentEnvironment.create({
                data: {
                    projectSourceId: source.source.id,
                    createdByAccountId: owner.id,
                    controllerMachineId: controller.id,
                    protection: 'nonProduction',
                    purpose: 'standard',
                    deployerMode: 'managers',
                    contentArtifactId: envArt.id,
                    contentHeaderVersion: 1,
                    contentBodyVersion: 1,
                },
            });
            const link = await db.deploymentTargetLink.create({
                data: {
                    environmentId: env.id,
                    createdByAccountId: owner.id,
                    role: 'runtime',
                    sourceKind: 'host',
                    hostTargetId: 'own-server',
                    targetKind: 'ownServer',
                    state: 'configured',
                    contentArtifactId: linkArt.id,
                    contentHeaderVersion: 1,
                    contentBodyVersion: 1,
                },
            });
            const dep = await db.deployment.create({
                data: {
                    environmentId: env.id,
                    targetLinkId: link.id,
                    requestedByAccountId: owner.id,
                    requestKey: randomUUID(),
                    actionOperationId: randomUUID(),
                    operation: 'deploy',
                    state: 'running',
                    acceptedControllerMachineId: controller.id,
                    acceptedControllerInstallationId: controller.installationId,
                    requestedAt: startedAt,
                    startedAt,
                    contentArtifactId: receiptArt.id,
                    contentHeaderVersion: 1,
                    contentBodyVersion: 1,
                },
            });
            receiptIds.push(dep.id);
        }

        const obs = createQueryObserver();
        try {
            await settleDeploymentsOnControllerOffline(controller.id, wentOfflineAt);
        } finally {
            obs.stop();
        }

        // All 3 receipts settled
        const settled = await db.deployment.findMany({ where: { id: { in: receiptIds } } });
        expect(settled.every(r => r.state === 'outcome_unknown' && r.settledAt?.getTime() === wentOfflineAt.getTime())).toBe(true);

        // 0 per-receipt Deployment.findFirst; only 1 outer findMany + 1 batched in-tx findMany = 2 Deployment reads
        expect(obs.countAction('Deployment', 'findFirst')).toBe(0);
        expect(obs.countReads('Deployment')).toBe(2);
        // 1 deduplicated ProjectSource read (not 3!)
        expect(obs.countReads('ProjectSource')).toBe(1);
    });

    it('[S7]: createDeploymentDomainInTx batches workload+controller admission and avoids re-querying telemetryMachineId', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId,
            requestKey: randomUUID(),
            name: 'S7 Domain Source',
            audience: [],
        }));
        if (!source.ok) throw new Error(source.error);

        const { machine: controller } = await createMachine(owner.id);
        const { machine: workloadMachine } = await createMachine(owner.id);
        const { machine: telemetryMachine } = await createMachine(owner.id);
        const envArt = await createPlainArtifact(owner.id, 'deployment-environment.v1', makeEnvContent('S7 Env'));
        const linkArt = await createPlainArtifact(owner.id, 'deployment-target-link.v1');
        const domainArt1 = await createPlainArtifact(owner.id, 'deployment-domain.v1');
        const domainArt2 = await createPlainArtifact(owner.id, 'deployment-domain.v1');

        const env = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: source.source.id,
                createdByAccountId: owner.id,
                controllerMachineId: controller.id,
                telemetryMachineId: telemetryMachine.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'managers',
                contentArtifactId: envArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });
        const link = await db.deploymentTargetLink.create({
            data: {
                environmentId: env.id,
                createdByAccountId: owner.id,
                role: 'runtime',
                sourceKind: 'host',
                hostTargetId: 'own-server',
                targetKind: 'ownServer',
                state: 'configured',
                contentArtifactId: linkArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
                machines: {
                    create: [{ machineId: workloadMachine.id, installationId: workloadMachine.installationId!, position: 0, state: 'active' }],
                },
            },
        });
        await db.deploymentEnvironment.update({ where: { id: env.id }, data: { runtimeTargetLinkId: link.id } });

        // 7a: Provider domain with temporaryOrigin (workload) -> 0 separate Machine.findFirst for controller
        await withQueryCounter(async (tx, { countAction }) => {
            const created = await createDeploymentDomainInTx(tx, owner.id, {
                serverId,
                environmentId: env.id,
                targetLinkId: link.id,
                domainId: randomUUID(),
                expectedRevision: 1,
                expectedTargetLinkRevision: 1,
                requestKey: randomUUID(),
                requestId: randomUUID(),
                actionOperationId: randomUUID(),
                provider: true,
                placements: [],
                temporaryOrigin: { machineId: workloadMachine.id, installationId: workloadMachine.installationId! },
                contentArtifactId: domainArt1.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            });
            expect(created.ok).toBe(true);
            expect(countAction('Machine', 'findFirst')).toBe(0);
        });

        // 7b: Own-server domain with telemetryMachineId -> avoids redundant Machine.findMany for already-loaded telemetryMachineId
        await withQueryCounter(async (tx, { requests }) => {
            const created = await createDeploymentDomainInTx(tx, owner.id, {
                serverId,
                environmentId: env.id,
                targetLinkId: link.id,
                domainId: randomUUID(),
                expectedRevision: 2,
                expectedTargetLinkRevision: 1,
                requestKey: randomUUID(),
                requestId: randomUUID(),
                actionOperationId: randomUUID(),
                telemetryMachineId: telemetryMachine.id,
                placements: [{
                    machineId: telemetryMachine.id,
                    installationId: telemetryMachine.installationId!,
                    nativeServer: 'caddy',
                    dockerEngineId: 'default',
                    listener: 'public',
                }],
                contentArtifactId: domainArt2.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            });
            expect(created.ok).toBe(true);
            // readDeploymentDomainCollectorPlacementInTx loads telemetryMachine once via Machine.findFirst;
            // admitDeploymentMachinesInTx should NOT issue a second Machine.findMany for telemetryMachine's row facts
            // (1 Machine.findMany for resolveMachinePrincipalAccessForMachinesInTx only, not 2!)
            const machineFindManys = requests.filter(r => r.model === 'Machine' && r.action === 'findMany');
            expect(machineFindManys).toHaveLength(1);
        });
    });

    it('[R1]: settleDeploymentsOnControllerOffline batches resolveProjectSourceAudiencesInTx across distinct ProjectSources', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { machine: controller } = await createMachine(owner.id);
        const envArt = await createPlainArtifact(owner.id, 'deployment-environment.v1', makeEnvContent('R1 Env'));
        const linkArt = await createPlainArtifact(owner.id, 'deployment-target-link.v1');
        const receiptArt = await createPlainArtifact(owner.id, 'deployment-receipt.v1');

        const receiptIds: string[] = [];
        const startedAt = new Date('2026-11-30T12:00:00.000Z');
        const wentOfflineAt = new Date('2026-11-30T12:05:00.000Z');

        for (let i = 0; i < 3; i++) {
            const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
                serverId,
                requestKey: randomUUID(),
                name: `R1 Offline Source ${i}`,
                audience: [],
            }));
            if (!source.ok) throw new Error(source.error);
            const env = await db.deploymentEnvironment.create({
                data: {
                    projectSourceId: source.source.id,
                    createdByAccountId: owner.id,
                    controllerMachineId: controller.id,
                    protection: 'nonProduction',
                    purpose: 'standard',
                    deployerMode: 'managers',
                    contentArtifactId: envArt.id,
                    contentHeaderVersion: 1,
                    contentBodyVersion: 1,
                },
            });
            const link = await db.deploymentTargetLink.create({
                data: {
                    environmentId: env.id,
                    createdByAccountId: owner.id,
                    role: 'runtime',
                    sourceKind: 'host',
                    hostTargetId: 'own-server',
                    targetKind: 'ownServer',
                    state: 'configured',
                    contentArtifactId: linkArt.id,
                    contentHeaderVersion: 1,
                    contentBodyVersion: 1,
                },
            });
            const dep = await db.deployment.create({
                data: {
                    environmentId: env.id,
                    targetLinkId: link.id,
                    requestedByAccountId: owner.id,
                    requestKey: randomUUID(),
                    actionOperationId: randomUUID(),
                    operation: 'deploy',
                    state: 'running',
                    acceptedControllerMachineId: controller.id,
                    acceptedControllerInstallationId: controller.installationId,
                    requestedAt: startedAt,
                    startedAt,
                    contentArtifactId: receiptArt.id,
                    contentHeaderVersion: 1,
                    contentBodyVersion: 1,
                },
            });
            receiptIds.push(dep.id);
        }

        const obs = createQueryObserver();
        try {
            await settleDeploymentsOnControllerOffline(controller.id, wentOfflineAt);
        } finally {
            obs.stop();
        }

        const settled = await db.deployment.findMany({ where: { id: { in: receiptIds } } });
        expect(settled.every(r => r.state === 'outcome_unknown' && r.settledAt?.getTime() === wentOfflineAt.getTime())).toBe(true);
        // 1 batched resolveProjectSourceAudiencesInTx Account.findMany across all 3 sources (not 3 per-source queries!)
        expect(obs.countAction('Account', 'findMany')).toBe(1);
        expect(obs.countReads('ProjectSource')).toBe(1);
    });

    it('[R2]: updateDeploymentEnvironmentInTx and setDeploymentEnvironmentBindingsInTx batch plain (candidate, previous) Artifact reads', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId,
            requestKey: randomUUID(),
            name: 'R2 Plain Batch Source',
            audience: [],
        }));
        if (!source.ok) throw new Error(source.error);

        const { machine: controller } = await createMachine(owner.id);
        const envArt1 = await createPlainArtifact(owner.id, 'deployment-environment.v1', makeEnvContent('R2 Env v1'));
        const envArt2 = await createPlainArtifact(owner.id, 'deployment-environment.v1', makeEnvContent('R2 Env v2'));
        const envArt3 = await createPlainArtifact(owner.id, 'deployment-environment.v1', makeEnvContent('R2 Env v2'));
        const linkContentBase = {
            providerIdentity: { providerAccountId: 'team', providerResourceId: 'project', providerEnvironment: 'main' },
            providerEnvironment: { kind: 'native', selection: { branchId: 'main' } },
            credentialPrincipal: {
                kind: 'account',
                accountId: owner.id,
                purpose: { consumer: { pluginId: 'com.example.railway', localId: 'projects-link' }, purpose: 'deploy' },
                target: { kind: 'account', account: { service: { pluginId: 'com.example.railway', localId: 'railway' }, accountId: 'token' } },
            },
        };
        const linkArt1 = await createPlainArtifact(owner.id, 'deployment-target-link.v1', {
            ...linkContentBase,
            ownedVariables: [{ key: 'MODE', providerId: 'env_mode', desiredRevision: 1 }],
        });
        const linkArt2 = await createPlainArtifact(owner.id, 'deployment-target-link.v1', {
            ...linkContentBase,
            ownedVariables: [{ key: 'MODE', providerId: 'env_mode', desiredRevision: 2 }],
        });

        const env = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: source.source.id,
                createdByAccountId: owner.id,
                controllerMachineId: controller.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'managers',
                contentArtifactId: envArt1.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });
        const link = await db.deploymentTargetLink.create({
            data: {
                environmentId: env.id,
                createdByAccountId: owner.id,
                role: 'runtime',
                sourceKind: 'plugin',
                pluginId: 'com.example.railway',
                contributionLocalId: 'railway',
                targetKind: 'railway',
                state: 'configured',
                contentArtifactId: linkArt1.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });
        await db.deploymentEnvironment.update({ where: { id: env.id }, data: { runtimeTargetLinkId: link.id } });

        // 2a: updateDeploymentEnvironmentInTx batches (candidate=envArt2, previous=envArt1) into 1 Artifact.findMany (0 Artifact.findFirst).
        await withQueryCounter(async (tx, { countAction }) => {
            const updated = await updateDeploymentEnvironmentInTx(tx, owner.id, {
                serverId,
                environmentId: env.id,
                expectedRevision: 1,
                contentArtifactId: envArt2.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
                patch: {},
            });
            expect(updated.ok).toBe(true);
            expect(countAction('Artifact', 'findFirst')).toBe(0);
            expect(countAction('Artifact', 'findMany')).toBe(1);
        });

        // 2b: setDeploymentEnvironmentBindingsInTx batches (linkCandidate=linkArt2, link=linkArt1, envCandidate=envArt3, envPrevious=envArt2) into 1 Artifact.findMany (0 Artifact.findFirst).
        await withQueryCounter(async (tx, { countAction }) => {
            const bound = await setDeploymentEnvironmentBindingsInTx(tx, owner.id, {
                serverId,
                environmentId: env.id,
                expectedRevision: 2,
                contentArtifactId: envArt3.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
                grants: [],
                referencedSavedSecretRevisions: [],
                targetLinkContent: {
                    targetLinkId: link.id,
                    expectedTargetLinkRevision: 1,
                    contentArtifactId: linkArt2.id,
                    contentHeaderVersion: 1,
                    contentBodyVersion: 1,
                },
            });
            expect(bound.ok).toBe(true);
            expect(countAction('Artifact', 'findFirst')).toBe(0);
            expect(countAction('Artifact', 'findMany')).toBe(1);
        });
    });
});

function countSourceAudienceReads(requests: readonly PrismaReq[], teamId: string): number {
    return requests.filter(request => {
        if (request.model !== 'TeamMembership' || request.action !== 'findMany') return false;
        const args = request.args as {
            where?: { teamId?: { in?: readonly string[] } };
            select?: { accountId?: boolean; teamId?: boolean; role?: boolean };
        };
        // The Source census reads roles for all effective members of the requested Teams.
        return args.where?.teamId?.in?.includes(teamId)
            && args.select?.accountId && args.select.teamId && args.select.role;
    }).length;
}

describe('O-DEPLOY Wave 7 Server optimizations ([S1]-[S2])', () => {
    it('[S1]: transition and domain preparation reuse the Deployment Source audience across content updates and publication', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Wave7 S1 Team' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId,
            requestKey: randomUUID(),
            name: 'Wave7 S1 Source',
            audience: [{ principal: { kind: 'team', teamId: team.id }, level: 'view' }],
        }));
        if (!source.ok) throw new Error(source.error);

        const { machine: controller, keys: controllerKeys } = await createMachine(owner.id);
        await db.machineGrant.create({
            data: { machineId: controller.id, principalKind: 'team', teamId: team.id, accessLevel: 'admin', createdByAccountId: owner.id },
        });
        const envArt = await createPlainArtifact(owner.id, 'deployment-environment.v1', makeEnvContent('Wave7 S1 Env'));
        const linkArt = await createPlainArtifact(owner.id, 'deployment-target-link.v1');
        const receiptArt = await createPlainArtifact(owner.id, 'deployment-receipt.v1');
        const domainArt = await createPlainArtifact(owner.id, 'deployment-domain.v1');

        const env = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: source.source.id,
                createdByAccountId: owner.id,
                controllerMachineId: controller.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'managers',
                contentArtifactId: envArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });
        const link = await db.deploymentTargetLink.create({
            data: {
                environmentId: env.id,
                createdByAccountId: owner.id,
                role: 'runtime',
                sourceKind: 'host',
                hostTargetId: 'own-server',
                targetKind: 'ownServer',
                state: 'configured',
                contentArtifactId: linkArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
                machines: { create: [{ machineId: controller.id, installationId: controller.installationId!, position: 0, state: 'active' }] },
            },
        });
        await db.deploymentEnvironment.update({ where: { id: env.id }, data: { runtimeTargetLinkId: link.id } });

        const actionOperationId = randomUUID();
        const dep = await db.deployment.create({
            data: {
                environmentId: env.id,
                targetLinkId: link.id,
                requestedByAccountId: owner.id,
                requestKey: randomUUID(),
                actionOperationId,
                operation: 'deploy',
                state: 'running',
                acceptedControllerMachineId: controller.id,
                acceptedControllerInstallationId: controller.installationId,
                requestedAt: new Date(),
                startedAt: new Date(),
                contentArtifactId: receiptArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });

        const sqlite = getDbProviderFromEnv(process.env, 'postgres') === 'sqlite';

        // Both paths retain one Deployment census. The Artifact pipeline reads
        // the audience once per changed Artifact on SQLite and three times on PostgreSQL.
        const transitionBody = {
            serverId,
            environmentId: env.id,
            deploymentId: dep.id,
            actionOperationId,
            kind: 'settle' as const,
            expectedRevision: dep.revision,
            expectedTargetLinkRevision: link.revision,
            state: 'succeeded' as const,
            machineId: controller.id,
            installationId: controller.installationId!,
            contentUpdate: {
                expectedBodyVersion: 1,
                body: encodePlainArtifactStoredContent({ body: JSON.stringify({ phase: 'done' }) }),
            },
        };
        const transitionProof = signMachineInstallationProof({
            privateKey: controllerKeys.secretKey,
            payload: {
                version: 1,
                machineId: controller.id,
                installationId: controller.installationId!,
                accountId: owner.id,
                deploymentTransition: {
                    serverId,
                    environmentId: env.id,
                    deploymentId: dep.id,
                    actionOperationId,
                    expectedRevision: dep.revision,
                    requestBodyDigest: computeDeploymentTransitionRequestDigestV1(transitionBody),
                },
            },
        });
        await withQueryCounter(async (tx, { requests }) => {
            const res = await transitionDeploymentInTx(tx, owner.id, { ...transitionBody, proof: transitionProof });
            expect(res.ok).toBe(true);
            expect.soft(countSourceAudienceReads(requests, team.id)).toBe(sqlite ? 2 : 4);
        });

        // Domain preparation changes both the Domain and Environment Artifacts.
        const domainOpId = randomUUID();
        const domainRequestId = randomUUID();
        const domainDigest = 'sha256:0000000000000000000000000000000000000000000000000000000000000000';
        const domainId = randomUUID();
        const domainBinding: ExternalActionExecutionAuthorizationBindingV1 = {
            serverIdentityId: serverId,
            accountId: owner.id,
            custodianAccountId: owner.id,
            authentication: { kind: 'account', tokenEpoch: 0 },
            actionId: 'deployments.domains.add',
            machineId: controller.id,
            installationId: controller.installationId!,
            requestId: domainRequestId,
            requestEnvelopeDigest: domainDigest,
            target: { kind: 'machine', machineId: controller.id },
        };
        const createdDomain = await inTx(tx => createDeploymentDomainInTx(tx, owner.id, {
            serverId,
            environmentId: env.id,
            targetLinkId: link.id,
            domainId,
            expectedRevision: env.revision,
            expectedTargetLinkRevision: link.revision + 1,
            requestKey: randomUUID(),
            requestId: domainRequestId,
            actionOperationId: domainOpId,
            placements: [{
                machineId: controller.id,
                installationId: controller.installationId!,
                nativeServer: 'caddy',
                dockerEngineId: 'default',
                listener: 'privateOrigin',
            }],
            contentArtifactId: domainArt.id,
            contentHeaderVersion: 1,
            contentBodyVersion: 1,
        }, {}, domainBinding));
        if (!createdDomain.ok || !createdDomain.domain.placements?.[0]) {
            throw new Error(`Expected created domain, got ${JSON.stringify(createdDomain)}`);
        }
        const publicCapture = createdDomain.domain.placements[0];
        await withQueryCounter(async (tx, { requests }) => {
            const prepared = await prepareDeploymentDomainContentInTx(tx, owner.id, {
                serverId,
                environmentId: env.id,
                domainId,
                expectedDomainRevision: createdDomain.domain.revision,
                actionOperationId: domainOpId,
                capture: publicCapture,
                contentUpdate: {
                    expectedBodyVersion: 1,
                    body: encodePlainArtifactStoredContent({ body: JSON.stringify({ tunnelId: 't-1' }) }),
                },
                environmentContentUpdate: {
                    expectedBodyVersion: 1,
                    body: encodePlainArtifactStoredContent({ body: JSON.stringify(makeEnvContent('Wave7 S1 Env Updated')) }),
                },
            }, domainBinding);
            expect(prepared.ok).toBe(true);
            expect(countSourceAudienceReads(requests, team.id)).toBe(sqlite ? 3 : 7);
        });
    });

    it('[S2]: createDeploymentEnvironmentInTx and readDeploymentPreparationAuthorizationInTx reuse knownSourceAdmission without weakening cross-source checks', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId,
            requestKey: randomUUID(),
            name: 'Wave7 S2 Source',
            repository: {
                provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.example/enterprise' },
                repository: { nameWithOwner: 'acme/app', cloneUrl: 'https://github.example/enterprise/acme/app.git' },
                protocol: 'https',
            },
            audience: [],
        }));
        if (!source.ok) throw new Error(source.error);
        const otherSource = await inTx(tx => createProjectSourceInTx(tx, outsider.id, {
            serverId,
            requestKey: randomUUID(),
            name: 'Wave7 S2 Outsider Source',
            audience: [],
        }));
        if (!otherSource.ok) throw new Error(otherSource.error);

        const { machine: controller } = await createMachine(owner.id);
        const { machine: outsiderMachine } = await createMachine(outsider.id);
        const templateEnvArt = await createPlainArtifact(owner.id, 'deployment-environment.v1', makeEnvContent('Template Env'));
        const templateLinkArt = await createPlainArtifact(owner.id, 'deployment-target-link.v1');
        const copyEnvArt1 = await createPlainArtifact(owner.id, 'deployment-environment.v1', makeEnvContent('Copy Env 1'));
        const previewEnvArt = await createPlainArtifact(owner.id, 'deployment-environment.v1', makeEnvContent('Preview Env'));
        const outsiderEnvArt = await createPlainArtifact(outsider.id, 'deployment-environment.v1', makeEnvContent('Outsider Env'));
        const crossCopyEnvArt = await createPlainArtifact(owner.id, 'deployment-environment.v1', makeEnvContent('Cross Copy Env'));

        const templateEnv = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: source.source.id,
                createdByAccountId: owner.id,
                controllerMachineId: controller.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'managers',
                contentArtifactId: templateEnvArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });
        const templateLink = await db.deploymentTargetLink.create({
            data: {
                environmentId: templateEnv.id,
                createdByAccountId: owner.id,
                role: 'runtime',
                sourceKind: 'host',
                hostTargetId: 'own-server',
                targetKind: 'ownServer',
                state: 'configured',
                contentArtifactId: templateLinkArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });
        await db.deploymentEnvironment.update({ where: { id: templateEnv.id }, data: { runtimeTargetLinkId: templateLink.id } });
        await db.automation.create({
            data: {
                accountId: owner.id,
                name: 'Preview Admission',
                enabled: true,
                targetType: 'new_session',
                templateCiphertext: 'placeholder',
                deploymentEnvironmentId: templateEnv.id,
                deploymentPreviewRole: 'preview_admission',
            },
        });

        const outsiderEnv = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: otherSource.source.id,
                createdByAccountId: outsider.id,
                controllerMachineId: outsiderMachine.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'managers',
                contentArtifactId: outsiderEnvArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });

        // 2a: createDeploymentEnvironmentInTx with same-source copyFrom -> 1 Source read (not 2)
        const copyRequestKey = randomUUID();
        const copyInput = {
            serverId,
            requestKey: copyRequestKey,
            projectSourceId: source.source.id,
            protection: 'nonProduction' as const,
            purpose: 'standard' as const,
            deployerMode: 'managers' as const,
            controllerMachineId: controller.id,
            contentArtifactId: copyEnvArt1.id,
            contentHeaderVersion: 1,
            contentBodyVersion: 1,
            copyFrom: { environmentId: templateEnv.id, expectedRevision: templateEnv.revision },
        };
        await withQueryCounter(async (tx, { countSourceReads }) => {
            const created = await createDeploymentEnvironmentInTx(tx, owner.id, copyInput);
            expect(created.ok).toBe(true);
            expect(countSourceReads()).toBe(1);
        });

        // 2b: replay of same-source copyFrom -> 1 Source read (not 3)
        await withQueryCounter(async (tx, { countSourceReads }) => {
            const replayed = await createDeploymentEnvironmentInTx(tx, owner.id, copyInput);
            expect(replayed).toMatchObject({ ok: true, replayed: true });
            expect(countSourceReads()).toBe(1);
        });

        // 2c: createDeploymentEnvironmentInTx with preview relation -> 1 Source read (not 2)
        await withQueryCounter(async (tx, { countSourceReads }) => {
            const created = await createDeploymentEnvironmentInTx(tx, owner.id, {
                serverId,
                requestKey: randomUUID(),
                projectSourceId: source.source.id,
                protection: 'nonProduction',
                purpose: 'preview',
                deployerMode: 'managers',
                controllerMachineId: controller.id,
                contentArtifactId: previewEnvArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
                preview: {
                    templateEnvironmentId: templateEnv.id,
                    expectedTemplateRevision: templateEnv.revision,
                    runtimeTargetLinkId: templateLink.id,
                    pullRequestId: 'pr-42',
                },
            });
            expect(created.ok).toBe(true);
            expect(countSourceReads()).toBe(1);
        });

        // 2d: cross-source copyFrom falls through to full resolution and denies unauthorized source
        await withQueryCounter(async (tx, { countSourceReads }) => {
            const denied = await createDeploymentEnvironmentInTx(tx, owner.id, {
                serverId,
                requestKey: randomUUID(),
                projectSourceId: source.source.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'managers',
                controllerMachineId: controller.id,
                contentArtifactId: crossCopyEnvArt.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
                copyFrom: { environmentId: outsiderEnv.id, expectedRevision: outsiderEnv.revision },
            });
            expect(denied).toMatchObject({ ok: false, error: 'deployment_unavailable' });
            expect(countSourceReads()).toBe(2);
        });

        // A stranger with their own controller and content cannot create on the private Source.
        const outsiderCandidate = await createPlainArtifact(outsider.id, 'deployment-environment.v1', makeEnvContent('Outsider Candidate'));
        await withQueryCounter(async (tx, { countSourceReads }) => {
            const denied = await createDeploymentEnvironmentInTx(tx, outsider.id, {
                serverId,
                requestKey: randomUUID(),
                projectSourceId: source.source.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'managers',
                controllerMachineId: outsiderMachine.id,
                contentArtifactId: outsiderCandidate.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            });
            expect(denied).toMatchObject({ ok: false, error: 'deployment_unavailable' });
            expect(countSourceReads()).toBe(1);
        });

        // 2e: readDeploymentPreparationAuthorizationInTx (create) with same-source copyFrom + preview -> 1 Source read (not 3)
        const createBinding: ExternalActionExecutionAuthorizationBindingV1 = {
            serverIdentityId: serverId,
            accountId: owner.id,
            custodianAccountId: owner.id,
            authentication: { kind: 'account', tokenEpoch: 0 },
            actionId: 'deployments.environments.create',
            machineId: controller.id,
            installationId: controller.installationId!,
            requestId: randomUUID(),
            requestEnvelopeDigest: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
            target: { kind: 'machine', machineId: controller.id },
        };
        await withQueryCounter(async (tx, { countSourceReads }) => {
            const authz = await readDeploymentPreparationAuthorizationInTx(tx, createBinding, {
                operation: 'create',
                mode: 'apply',
                requestKey: randomUUID(),
                deployerMode: 'managers',
                source: { id: source.source.id },
                purpose: 'preview',
                protection: 'nonProduction',
                copyFrom: { environmentId: templateEnv.id, expectedRevision: templateEnv.revision },
                preview: {
                    templateEnvironmentId: templateEnv.id,
                    expectedTemplateRevision: templateEnv.revision,
                    runtimeTargetLinkId: templateLink.id,
                    pullRequestId: 'pr-99',
                },
            });
            expect(authz).toEqual({ ok: true });
            expect(countSourceReads()).toBe(1);
        });

        // 2f: readDeploymentPreparationAuthorizationInTx (create) with unauthorized cross-source copyFrom denies and reads both sources
        await withQueryCounter(async (tx, { countSourceReads }) => {
            const authz = await readDeploymentPreparationAuthorizationInTx(tx, createBinding, {
                operation: 'create',
                mode: 'apply',
                requestKey: randomUUID(),
                deployerMode: 'managers',
                source: { id: source.source.id },
                purpose: 'standard',
                protection: 'nonProduction',
                copyFrom: { environmentId: outsiderEnv.id, expectedRevision: outsiderEnv.revision },
            });
            expect(authz).toEqual({ ok: false, code: 'credential_scope_denied' });
            expect(countSourceReads()).toBe(2);
        });
    });
});
