import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
} from '@happier-dev/protocol';
import {
  computeExternalActionRequestEnvelopeDigestV1,
  encodeExternalActionResolvedTargetV1,
} from '@happier-dev/protocol/actions';
import { ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import {
    computeEnvironmentSecretLaunchAdmissionDigestV1,
    EnvironmentSecretLaunchAdmissionBodyV1Schema,
} from '@happier-dev/protocol/deployments/environmentSecretLaunchAdmissionV1';
import { MachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';

import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { machineSecretGrantTestKeys } from '@/testkit/machineSecretGrantKeys.testkit';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';

import { auth } from './auth';
import { verifyExternalActionDomainExecutionRequest } from './externalActionExecutionAuthorization';

type ObservedQuery = Readonly<{
    model?: string;
    action: string;
    select?: Record<string, unknown>;
}>;

const EXPECTED_CONTRIBUTED_ENVIRONMENT_SELECT_COLUMNS = [
    'contentArtifactId',
    'contentBodyVersion',
    'contentHeaderVersion',
    'controllerMachineId',
    'deletedAt',
    'id',
    'revision',
    'runtimeTargetLinkId',
] as const;

function readSelectObject(args: unknown): Record<string, unknown> | undefined {
    if (typeof args !== 'object' || args === null || !('select' in args)) return undefined;
    const select = (args as { select?: unknown }).select;
    return typeof select === 'object' && select !== null ? (select as Record<string, unknown>) : undefined;
}

describe('External Action backup HTTP guard order, batching, and contributed receipt environment select (SQLite integration)', () => {
    const serverId = 'srv_extActionGuardOrderSelect001';
    let harness: LightSqliteHarness | undefined;
    let observedSql: string[] = [];

    async function observeVerification<T>(run: () => Promise<T>) {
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
                host: 'GuardOrderHost',
                platform: 'linux',
                happyCliVersion: 'test',
                homeDir: '/home/guard',
                happyHomeDir: '/home/guard/.happier',
            }),
        );
        const daemonState = encodePlainMachineStoredContent({ status: 'running', pid: 1001 });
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
                installationXWingPublicKey: new Uint8Array(
                    (await machineSecretGrantTestKeys(keys.secretKey)).xWingPublicKey,
                ),
            },
        });
        return { ...row, installationId: row.installationId!, keys };
    }

    async function createPlainArtifact(actorUserId: string, kind: string) {
        const result = await createArtifact({
            actorUserId,
            artifactId: randomUUID(),
            kind: `v1:other:${kind}`,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Guard test' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({})),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        });
        if (!result.ok) throw new Error(result.error);
        return {
            contentArtifactId: result.artifact.id,
            contentHeaderVersion: result.artifact.headerVersion,
            contentBodyVersion: result.artifact.bodyVersion,
        };
    }

    async function createDeployedEnvironment(input: Readonly<{
        ownerId: string;
        projectSourceId: string;
        controllerMachineId: string;
        member: Awaited<ReturnType<typeof createInstalledMachine>>;
        pendingDeployContent?: Record<string, unknown>;
    }>) {
        const environment = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: input.projectSourceId,
                createdByAccountId: input.ownerId,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'managers',
                controllerMachineId: input.controllerMachineId,
                ...(input.pendingDeployContent ? {
                    pendingDeployContent: input.pendingDeployContent as never,
                    referencedSavedSecretRevisions: { savedSecret: 1 } as never,
                } : {}),
                ...(await createPlainArtifact(input.ownerId, 'deployment-environment.v1')),
            },
        });
        const link = await db.deploymentTargetLink.create({
            data: {
                environmentId: environment.id,
                createdByAccountId: input.ownerId,
                role: 'runtime',
                state: 'deployed',
                sourceKind: 'host',
                hostTargetId: 'own-server',
                targetKind: 'ownServer',
                machines: {
                    create: [{
                        machineId: input.member.id,
                        installationId: input.member.installationId,
                        position: 0,
                        state: 'active',
                    }],
                },
                ...(await createPlainArtifact(input.ownerId, 'deployment-target-link.v1')),
            },
        });
        const receipt = await db.deployment.create({
            data: {
                environmentId: environment.id,
                targetLinkId: link.id,
                operation: 'deploy',
                state: 'succeeded',
                requestKey: randomUUID(),
                requestedByAccountId: input.ownerId,
                actionOperationId: randomUUID(),
                ...(await createPlainArtifact(input.ownerId, 'deployment-receipt.v1')),
            },
        });
        await db.deploymentTargetLink.update({
            where: { id: link.id },
            data: { activeDeploymentId: receipt.id },
        });
        const updatedEnvironment = await db.deploymentEnvironment.update({
            where: { id: environment.id },
            data: { runtimeTargetLinkId: link.id },
        });
        return { environment: updatedEnvironment, link, receipt };
    }

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-ext-action-guard-order-',
            initAuth: true,
            initEncrypt: true,
            initFiles: false,
            onSqliteStatementAttempt: (sql) => {
                observedSql.push(sql);
            },
            env: {
                HAPPIER_SERVER_IDENTITY_ID: serverId,
                AUTH_REQUIRED_LOGIN_PROVIDERS: '',
            },
        });
    }, 600_000);

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it('short-circuits mismatched effectActionId and invalid backup/restore HTTP proofs with 0 deployment DB queries, batches copy-source scope reads, and preserves exact allow/refusal parity', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const controller = await createInstalledMachine(owner.id);
        const member = await createInstalledMachine(owner.id);
        const source = await inTx((tx) =>
            createProjectSourceInTx(tx, owner.id, {
                serverId,
                requestKey: randomUUID(),
                name: 'Backup guard order source',
                audience: [],
                repository: {
                    protocol: 'https',
                    provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                    repository: { nameWithOwner: 'guard/backup', cloneUrl: 'https://github.com/guard/backup.git' },
                },
            }),
        );
        if (!source.ok) throw new Error(source.error);

        const copySource = await createDeployedEnvironment({
            ownerId: owner.id,
            projectSourceId: source.source.id,
            controllerMachineId: controller.id,
            member,
        });
        const destination = await createDeployedEnvironment({
            ownerId: owner.id,
            projectSourceId: source.source.id,
            controllerMachineId: controller.id,
            member,
        });
        const unrelatedArtifact = await createPlainArtifact(owner.id, 'deployment-receipt.v1');

        const restoreActionId = 'deployments.backups.restore' as const;
        const restoreInput = {
            mode: 'prepare' as const,
            serverId,
            environmentId: destination.environment.id,
            targetLinkId: destination.link.id,
            deploymentId: copySource.receipt.id,
            machineId: member.id,
            installationId: member.installationId,
            expectedRevision: destination.environment.revision,
            source: {
                kind: 'repository' as const,
                snapshotId: 'a'.repeat(64),
                origin: { environmentId: copySource.environment.id, targetLinkId: copySource.link.id },
            },
            destination: { kind: 'database' as const, service: 'database', database: 'moved_db' },
        };
        const target = { kind: 'machine' as const, machineId: member.id };
        const requestId = randomUUID();
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse({
            v: 1,
            requestId,
            target,
            input: restoreInput,
        });
        const authorization = await auth.mintExternalActionExecutionAuthorization(
            {
                serverIdentityId: serverId,
                accountId: owner.id,
                authentication: { kind: 'account', tokenEpoch: owner.tokenEpoch },
                actionId: restoreActionId,
                machineId: member.id,
                target,
                requestId,
                admittedMachineRole: 'use',
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            },
            { input: restoreInput },
        );

        const verifyRestore = (input: Readonly<{
            method: string;
            path: string;
            body?: unknown;
            routeInput?: unknown;
            effectActionId?: string;
        }>) => {
            const effectActionId = input.effectActionId ?? restoreActionId;
            return observeVerification(() =>
                verifyExternalActionDomainExecutionRequest({
                    authorizationToken: authorization.token,
                    effectActionId,
                    encodedTarget: encodeExternalActionResolvedTargetV1(target),
                    method: input.method,
                    path: input.path,
                    body: input.body,
                    routeInput: input.routeInput,
                    machineSignature: signExternalActionMachineRequestV1({
                        authorizationToken: authorization.token,
                        effectActionId,
                        target,
                        installationId: member.installationId,
                        requestId: authorization.binding.requestId,
                        method: input.method,
                        path: input.path,
                        body: input.body,
                        privateKey: member.keys.secretKey,
                    }),
                }),
            );
        };

        const countDeploymentQueries = (queries: readonly ObservedQuery[]) =>
            queries.filter(
                (q) =>
                    q.model === 'DeploymentEnvironment'
                    || q.model === 'DeploymentTargetLink'
                    || q.model === 'Deployment',
            );

        // 1. Mismatched effectActionId executes 0 DeploymentEnvironment / DeploymentTargetLink / Deployment queries.
        const mismatchedEffect = await verifyRestore({
            method: 'GET',
            path: '/v1/account/encryption/currentness',
            routeInput: {},
            effectActionId: 'deployments.deploy',
        });
        expect(mismatchedEffect.result).toBeNull();
        expect(countDeploymentQueries(mismatchedEffect.queries)).toHaveLength(0);

        // 2. Disallowed non-POST path executes 0 deployment DB queries (6 wasted queries on RED).
        const disallowedGet = await verifyRestore({
            method: 'GET',
            path: '/v1/sessions',
        });
        expect(disallowedGet.result).toBeNull();
        expect(countDeploymentQueries(disallowedGet.queries)).toHaveLength(0);

        // 3. Invalid POST secret-launch-admission payload (unmatched targetLinkId) executes 0 deployment DB queries (6 wasted on RED).
        const wrongTargetBody = EnvironmentSecretLaunchAdmissionBodyV1Schema.parse({
            serverId,
            environmentId: copySource.environment.id,
            targetLinkId: 'nonexistent-target-link',
            machineId: member.id,
            installationId: member.installationId,
            materialization: {
                kind: 'copySourceRead',
                deploymentId: copySource.receipt.id,
                actionOperationId: copySource.receipt.actionOperationId,
            },
        });
        const wrongTargetPayload = {
            ...wrongTargetBody,
            proof: signMachineInstallationProof({
                payload: {
                    version: 1,
                    accountId: owner.id,
                    machineId: wrongTargetBody.machineId,
                    installationId: wrongTargetBody.installationId,
                    deploymentSecretLaunch: {
                        requestBodyDigest: computeEnvironmentSecretLaunchAdmissionDigestV1(wrongTargetBody),
                    },
                },
                privateKey: member.keys.secretKey,
            }),
        };
        const wrongTargetPost = await verifyRestore({
            method: 'POST',
            path: `/v1/deployments/environments/${encodeURIComponent(copySource.environment.id)}/secret-launch-admission`,
            body: wrongTargetPayload,
            routeInput: wrongTargetPayload,
        });
        expect(wrongTargetPost.result).toBeNull();
        expect(countDeploymentQueries(wrongTargetPost.queries)).toHaveLength(0);

        // 4. Invalid workspace list POST executes 0 deployment DB queries.
        const invalidWorkspaceList = await verifyRestore({
            method: 'POST',
            path: `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`,
            body: { serverId, kinds: ['not-workspace-ref'] },
        });
        expect(invalidWorkspaceList.result).toBeNull();
        expect(countDeploymentQueries(invalidWorkspaceList.queries)).toHaveLength(0);

        // 5. Valid copy-source destination Environment artifact read batches both scopes (1 env + 1 link, 0 Deployment queries).
        const destEnvArtifactId = destination.environment.contentArtifactId;
        if (destEnvArtifactId === null) throw new Error('Expected the destination Environment artifact');
        const destEnvArtifact = await verifyRestore({
            method: 'GET',
            path: `/v1/artifacts/${encodeURIComponent(destEnvArtifactId)}`,
            routeInput: { id: destEnvArtifactId },
        });
        expect(destEnvArtifact.result).not.toBeNull();
        expect(destEnvArtifact.result?.deploymentChildArtifactRead).toMatchObject({
            requesterAccountId: owner.id,
            content: { contentArtifactId: destination.environment.contentArtifactId },
        });
        expect(destEnvArtifact.queries.filter((q) => q.model === 'DeploymentEnvironment')).toHaveLength(1);
        expect(destEnvArtifact.queries.filter((q) => q.model === 'DeploymentTargetLink')).toHaveLength(1);
        expect(destEnvArtifact.queries.filter((q) => q.model === 'Deployment')).toHaveLength(0);

        // 6. Valid encryption currentness read & workspace list POST omit Deployment.findMany (0 Deployment queries).
        const currentness = await verifyRestore({
            method: 'GET',
            path: '/v1/account/encryption/currentness',
            routeInput: {},
        });
        expect(currentness.result).not.toBeNull();
        expect(currentness.queries.filter((q) => q.model === 'Deployment')).toHaveLength(0);

        const workspaceList = await verifyRestore({
            method: 'POST',
            path: `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`,
            body: { serverId, kinds: ['workspace-ref'] },
        });
        expect(workspaceList.result).not.toBeNull();
        expect(workspaceList.queries.filter((q) => q.model === 'Deployment')).toHaveLength(0);

        // 7. Valid copySourceRead secret-launch-admission POST succeeds and queries only the matching scope.
        const validCopySecretBody = EnvironmentSecretLaunchAdmissionBodyV1Schema.parse({
            serverId,
            environmentId: copySource.environment.id,
            targetLinkId: copySource.link.id,
            machineId: member.id,
            installationId: member.installationId,
            materialization: {
                kind: 'copySourceRead',
                deploymentId: copySource.receipt.id,
                actionOperationId: copySource.receipt.actionOperationId,
            },
        });
        const validCopySecretPayload = {
            ...validCopySecretBody,
            proof: signMachineInstallationProof({
                payload: {
                    version: 1,
                    accountId: owner.id,
                    machineId: validCopySecretBody.machineId,
                    installationId: validCopySecretBody.installationId,
                    deploymentSecretLaunch: {
                        requestBodyDigest: computeEnvironmentSecretLaunchAdmissionDigestV1(validCopySecretBody),
                    },
                },
                privateKey: member.keys.secretKey,
            }),
        };
        const validCopySecret = await verifyRestore({
            method: 'POST',
            path: `/v1/deployments/environments/${encodeURIComponent(copySource.environment.id)}/secret-launch-admission`,
            body: validCopySecretPayload,
            routeInput: validCopySecretPayload,
        });
        expect(validCopySecret.result).not.toBeNull();
        expect(validCopySecret.queries.filter((q) => q.model === 'DeploymentEnvironment')).toHaveLength(1);
        expect(validCopySecret.queries.filter((q) => q.model === 'DeploymentTargetLink')).toHaveLength(1);
        expect(validCopySecret.queries.filter((q) => q.model === 'Deployment')).toHaveLength(1);

        // 8. Valid receipt artifact reads succeed; unrelated artifact is refused.
        const sourceReceiptRead = await verifyRestore({
            method: 'GET',
            path: `/v1/artifacts/${encodeURIComponent(copySource.receipt.contentArtifactId!)}`,
            routeInput: { id: copySource.receipt.contentArtifactId! },
        });
        expect(sourceReceiptRead.result).not.toBeNull();
        expect(sourceReceiptRead.result?.deploymentChildArtifactRead).toMatchObject({
            requesterAccountId: owner.id,
            content: { contentArtifactId: copySource.receipt.contentArtifactId },
        });

        const unrelatedRead = await verifyRestore({
            method: 'GET',
            path: `/v1/artifacts/${encodeURIComponent(unrelatedArtifact.contentArtifactId)}`,
            routeInput: { id: unrelatedArtifact.contentArtifactId },
        });
        expect(unrelatedRead.result).toBeNull();

        // 9. Missing environments/links still refuse even for currentness/workspace-list reads.
        for (const item of [copySource, destination]) {
            await db.deploymentTargetLink.update({
                where: { id: item.link.id },
                data: { activeDeploymentId: null },
            });
            await db.deployment.delete({ where: { id: item.receipt.id } });
            await db.deploymentEnvironment.update({
                where: { id: item.environment.id },
                data: { runtimeTargetLinkId: null },
            });
            await db.deploymentTargetLinkMachine.deleteMany({ where: { targetLinkId: item.link.id } });
            await db.deploymentTargetLink.delete({ where: { id: item.link.id } });
            await db.deploymentEnvironment.delete({ where: { id: item.environment.id } });
        }
        const missingEnvCurrentness = await verifyRestore({
            method: 'GET',
            path: '/v1/account/encryption/currentness',
            routeInput: {},
        });
        expect(missingEnvCurrentness.result).toBeNull();
        const missingEnvWorkspace = await verifyRestore({
            method: 'POST',
            path: `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`,
            body: { serverId, kinds: ['workspace-ref'] },
        });
        expect(missingEnvWorkspace.result).toBeNull();

        // 10. Revoked bound machine is refused in verifyCommon before backup purpose with 0 deployment DB queries.
        // (Admitted finite native backup/restore operations spend their signed admission rather than re-checking account tokenEpoch.)
        await db.machine.update({
            where: { id: member.id },
            data: { revokedAt: new Date() },
        });
        const revoked = await verifyRestore({
            method: 'GET',
            path: '/v1/account/encryption/currentness',
            routeInput: {},
        });
        expect(revoked.result).toBeNull();
        expect(countDeploymentQueries(revoked.queries)).toHaveLength(0);
    });

    it('narrows isContributedRootEnvironmentRead receipt environment select to omit pendingDeployContent and referencedSavedSecretRevisions while preserving authorization parity', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const controller = await createInstalledMachine(owner.id);
        const member = await createInstalledMachine(owner.id);
        const source = await inTx((tx) =>
            createProjectSourceInTx(tx, owner.id, {
                serverId,
                requestKey: randomUUID(),
                name: 'Contributed select source',
                audience: [],
                repository: {
                    protocol: 'https',
                    provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                    repository: { nameWithOwner: 'guard/contributed', cloneUrl: 'https://github.com/guard/contributed.git' },
                },
            }),
        );
        if (!source.ok) throw new Error(source.error);

        const deployed = await createDeployedEnvironment({
            ownerId: owner.id,
            projectSourceId: source.source.id,
            controllerMachineId: controller.id,
            member,
            pendingDeployContent: { largePendingBlob: 'p'.repeat(1024) },
        });

        const mintInvoke = async (machine: Awaited<ReturnType<typeof createInstalledMachine>>) => {
            const target = { kind: 'machine' as const, machineId: machine.id };
            const requestId = randomUUID();
            const input = { action: { pluginId: 'example.contributed', localId: 'read' }, input: {} };
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse({
                v: 1,
                requestId,
                target,
                input,
            });
            const authorization = await auth.mintExternalActionExecutionAuthorization(
                {
                    serverIdentityId: serverId,
                    accountId: owner.id,
                    authentication: { kind: 'account', tokenEpoch: owner.tokenEpoch },
                    actionId: 'action.invoke',
                    machineId: machine.id,
                    target,
                    requestId,
                    admittedMachineRole: 'use',
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                },
                { input },
            );
            return { authorization, target, machine };
        };

        const verifyReceiptArtifact = (
            minted: Awaited<ReturnType<typeof mintInvoke>>,
            artifactId: string,
        ) => {
            const path = `/v1/artifacts/${encodeURIComponent(artifactId)}`;
            return observeVerification(() =>
                verifyExternalActionDomainExecutionRequest({
                    authorizationToken: minted.authorization.token,
                    effectActionId: 'action.invoke',
                    encodedTarget: encodeExternalActionResolvedTargetV1(minted.target),
                    method: 'GET',
                    path,
                    body: undefined,
                    routeInput: { id: artifactId },
                    machineSignature: signExternalActionMachineRequestV1({
                        authorizationToken: minted.authorization.token,
                        effectActionId: 'action.invoke',
                        target: minted.target,
                        installationId: minted.machine.installationId,
                        requestId: minted.authorization.binding.requestId,
                        method: 'GET',
                        path,
                        privateKey: minted.machine.keys.secretKey,
                    }),
                }),
            );
        };

        const memberInvoke = await mintInvoke(member);
        const controllerInvoke = await mintInvoke(controller);

        // 1. Active member reads the active receipt's content artifact with minimal environment select.
        const allowed = await verifyReceiptArtifact(memberInvoke, deployed.receipt.contentArtifactId!);
        expect(allowed.result).not.toBeNull();

        const receiptFindFirsts = allowed.queries.filter(
            (q) => q.model === 'Deployment' && q.action === 'findFirst',
        );
        expect(receiptFindFirsts.length).toBeGreaterThanOrEqual(1);
        const receiptSelect = receiptFindFirsts[0]!.select;
        expect(receiptSelect).toBeDefined();
        expect(receiptSelect!.environment).not.toBe(true);
        const envSelect = readSelectObject(receiptSelect!.environment);
        expect(envSelect).toBeDefined();
        expect(envSelect!.pendingDeployContent).toBeUndefined();
        expect(envSelect!.referencedSavedSecretRevisions).toBeUndefined();
        expect(Object.keys(envSelect!).sort()).toEqual([...EXPECTED_CONTRIBUTED_ENVIRONMENT_SELECT_COLUMNS]);

        // Raw SQLite SELECT against DeploymentEnvironment must not select pendingDeployContent or referencedSavedSecretRevisions.
        const envSelectSqls = allowed.sqlStatements.filter(
            (sql) => /\bSELECT\b/i.test(sql) && /["`]DeploymentEnvironment["`]/i.test(sql),
        );
        expect(envSelectSqls.length).toBeGreaterThanOrEqual(1);
        for (const sql of envSelectSqls) {
            expect(sql).not.toMatch(/["`]pendingDeployContent["`]/);
            expect(sql).not.toMatch(/["`]referencedSavedSecretRevisions["`]/);
        }

        // Passing preloadedReceipt avoids re-querying Deployment.findUnique inside readDeploymentTargetAuthorizationInTx.
        expect(
            allowed.queries.filter((q) => q.model === 'Deployment' && q.action === 'findUnique'),
        ).toHaveLength(0);

        // 2. Non-member machine (controller, not active on target link) is still refused.
        const nonMember = await verifyReceiptArtifact(controllerInvoke, deployed.receipt.contentArtifactId!);
        expect(nonMember.result).toBeNull();

        // 3. Soft-deleted environment is still refused.
        await db.deploymentEnvironment.update({
            where: { id: deployed.environment.id },
            data: { deletedAt: new Date() },
        });
        const deletedEnv = await verifyReceiptArtifact(memberInvoke, deployed.receipt.contentArtifactId!);
        expect(deletedEnv.result).toBeNull();
    });
});
