import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionMachineRequestV1, signExternalActionMachineRpcRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    DeploymentReceiptResultV1Schema,
    encodePlainArtifactStoredContent,
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    projectDeploymentChildRoutingV1,
    type DeploymentChildRpcV1,
} from '@happier-dev/protocol';
import {
  computeExternalActionRequestEnvelopeDigestV1,
  encodeExternalActionResolvedTargetV1,
} from '@happier-dev/protocol/actions';
import {
    EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
    EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
    EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
    ExternalActionRequestEnvelopeV1Schema,
} from '@happier-dev/protocol/actions/externalActionApi';
import {
    MachinePublishedDaemonStateV1Schema,
    MachinePublishedMetadataV1Schema,
} from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';

import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { machineSecretGrantTestKeys } from '@/testkit/machineSecretGrantKeys.testkit';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import { auth } from './auth';
import { verifyExternalActionMachineRpcExecution } from './externalActionExecutionAuthorization';

type ObservedMachineQuery = Readonly<{
    model?: string;
    action: string;
    whereId?: string;
    select?: Record<string, unknown>;
}>;

function readSelectObject(args: unknown): Record<string, unknown> | undefined {
    if (typeof args !== 'object' || args === null || !('select' in args)) return undefined;
    const select = (args as { select?: unknown }).select;
    return typeof select === 'object' && select !== null ? (select as Record<string, unknown>) : undefined;
}

function readWhereId(args: unknown): string | undefined {
    if (typeof args !== 'object' || args === null || !('where' in args)) return undefined;
    const where = (args as { where?: unknown }).where;
    if (typeof where !== 'object' || where === null || !('id' in where)) return undefined;
    const id = (where as { id?: unknown }).id;
    return typeof id === 'string' ? id : undefined;
}

function assertLeanMachineSignerSelect(
    queries: readonly ObservedMachineQuery[],
    sqlStatements: readonly string[],
    signerMachineId: string,
    expectedColumns: readonly string[],
) {
    const signerLookups = queries.filter(
        (q) => q.model === 'Machine' && q.action === 'findUnique' && q.whereId === signerMachineId,
    );
    expect(
        signerLookups.length,
        `expected Machine.findUnique lookup for signer machine ${signerMachineId}`,
    ).toBeGreaterThanOrEqual(1);

    for (const lookup of signerLookups) {
        expect(
            lookup.select,
            'Machine.findUnique authorization lookup must use an explicit lean select',
        ).toBeDefined();
        expect(lookup.select!.metadata).toBeUndefined();
        expect(lookup.select!.metadataBytes).toBeUndefined();
        expect(lookup.select!.daemonState).toBeUndefined();
        expect(lookup.select!.daemonStateBytes).toBeUndefined();
        expect(Object.keys(lookup.select!).sort()).toEqual([...expectedColumns].sort());
    }

    const machineSelectSqls = sqlStatements.filter(
        (sql) => /\bSELECT\b/i.test(sql) && /["`]Machine["`]/i.test(sql),
    );
    expect(
        machineSelectSqls.length,
        'expected raw SQLite SELECT against Machine table',
    ).toBeGreaterThanOrEqual(1);
    // In both child RPC branches, the signer Machine.findUnique runs before any destination lookup.
    const signerSql = machineSelectSqls[0]!;
    expect(signerSql).not.toMatch(/["`]metadata["`]/);
    expect(signerSql).not.toMatch(/["`]metadataBytes["`]/);
    expect(signerSql).not.toMatch(/["`]daemonState["`]/);
    expect(signerSql).not.toMatch(/["`]daemonStateBytes["`]/);
}

describe('External Action child RPC lean Machine select (SQLite integration)', () => {
    const serverId = 'srv_leanMachineAuthSelectTest00001';
    let harness: LightSqliteHarness | undefined;
    let observedSql: string[] = [];

    async function observeVerification<T>(run: () => Promise<T>) {
        observedSql = [];
        const queries: ObservedMachineQuery[] = [];
        const stop = observeSqliteRequests({
            before: ({ model, action, args }) => {
                queries.push({
                    model,
                    action,
                    whereId: readWhereId(args),
                    select: readSelectObject(args),
                });
            },
        });
        try {
            const { result, summary } = await captureSqlTelemetry(run);
            return { result, summary, queries, sqlStatements: [...observedSql] };
        } finally {
            stop();
        }
    }

    async function createInstalledMachine(accountId: string) {
        const keys = installationKeyPairFixture();
        const metadata = encodePlainMachineStoredContent(
            MachinePublishedMetadataV1Schema.parse({
                host: 'LeanSelectHost',
                platform: 'linux',
                happyCliVersion: 'test',
                homeDir: '/home/lean',
                happyHomeDir: '/home/lean/.happier',
            }),
        );
        const daemonState = encodePlainMachineStoredContent(
            MachinePublishedDaemonStateV1Schema.parse({
                status: 'running',
                pid: 4242,
                runtimeId: `lean-select-${'x'.repeat(256)}`,
            }),
        );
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

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-ext-action-machine-lean-',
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

    it('omits metadata and daemonState on deployment child RPC Machine lookup while preserving grants, cross-account/wrong-signer denials, revoked-machine denials, and missing-machine refusals', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsiderAccount = await db.account.create({ data: { encryptionMode: 'plain' } });

        const controller = await createInstalledMachine(owner.id);
        const member = await createInstalledMachine(owner.id);
        const builder = await createInstalledMachine(owner.id);
        const outsiderMachine = await createInstalledMachine(outsiderAccount.id);

        const source = await inTx((tx) =>
            createProjectSourceInTx(tx, owner.id, {
                serverId,
                requestKey: randomUUID(),
                name: 'Lean deployment child source',
                audience: [],
                repository: {
                    protocol: 'https',
                    provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                    repository: { nameWithOwner: 'child/app', cloneUrl: 'https://github.com/child/app.git' },
                },
            }),
        );
        if (!source.ok) throw new Error(source.error);

        const createPlainArtifact = async (kind: string) => {
            const result = await createArtifact({
                actorUserId: owner.id,
                artifactId: randomUUID(),
                kind: `v1:other:${kind}`,
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Lean child' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({})),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            });
            if (!result.ok) throw new Error(result.error);
            return {
                contentArtifactId: result.artifact.id,
                contentHeaderVersion: result.artifact.headerVersion,
                contentBodyVersion: result.artifact.bodyVersion,
            };
        };

        const environment = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: source.source.id,
                createdByAccountId: owner.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'managers',
                controllerMachineId: controller.id,
                buildMachineId: builder.id,
                ...(await createPlainArtifact('deployment-environment.v1')),
            },
        });
        const link = await db.deploymentTargetLink.create({
            data: {
                environmentId: environment.id,
                createdByAccountId: owner.id,
                role: 'runtime',
                state: 'deployed',
                sourceKind: 'host',
                hostTargetId: 'own-server',
                targetKind: 'ownServer',
                machines: {
                    create: [{
                        machineId: member.id,
                        installationId: member.installationId,
                        position: 0,
                        state: 'active',
                    }],
                },
                ...(await createPlainArtifact('deployment-target-link.v1')),
            },
        });
        await db.deploymentEnvironment.update({
            where: { id: environment.id },
            data: { runtimeTargetLinkId: link.id },
        });

        const requestKey = randomUUID();
        const actionOperationId = randomUUID();
        const receiptContent = await createPlainArtifact('deployment-receipt.v1');
        const deployInput = {
            serverId,
            environmentId: environment.id,
            targetLinkId: link.id,
            expectedRevision: environment.revision,
            expectedTargetLinkRevision: link.revision,
            requestKey,
            ...receiptContent,
        };
        const target = { kind: 'machine' as const, machineId: controller.id };
        const rootRequestId = randomUUID();
        const originalActionEnvelope = ExternalActionRequestEnvelopeV1Schema.parse({
            v: 1,
            requestId: rootRequestId,
            target,
            input: deployInput,
        });

        const authorization = await auth.mintExternalActionExecutionAuthorization(
            {
                serverIdentityId: serverId,
                accountId: owner.id,
                authentication: { kind: 'account', tokenEpoch: owner.tokenEpoch },
                actionId: 'deployments.deploy',
                machineId: controller.id,
                target,
                requestId: rootRequestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(originalActionEnvelope),
            },
            { input: originalActionEnvelope.input },
        );

        const admissionPath = `/v1/deployments/environments/${environment.id}/deploy`;
        const admissionInput = { ...deployInput, actionOperationId };
        let receiptId = '';
        await withAuthenticatedTestApp(
            registerDeploymentRoutes,
            async (app) => {
                const response = await app.inject({
                    method: 'POST',
                    url: admissionPath,
                    payload: admissionInput,
                    headers: {
                        [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                        [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: 'deployments.deploy',
                        [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                        [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                            authorizationToken: authorization.token,
                            effectActionId: 'deployments.deploy',
                            target,
                            installationId: controller.installationId,
                            requestId: authorization.binding.requestId,
                            method: 'POST',
                            path: admissionPath,
                            body: admissionInput,
                            privateKey: controller.keys.secretKey,
                        }),
                    },
                });
                expect(response.statusCode, response.body).toBe(200);
                const parsed = DeploymentReceiptResultV1Schema.parse(response.json());
                if (!parsed.ok || !('deploymentId' in parsed)) {
                    throw new Error('Expected admitted deployment receipt');
                }
                receiptId = parsed.deploymentId;
            },
            { authentication: 'real' },
        );

        const job: DeploymentChildRpcV1 = {
            v: 1,
            actionId: 'deployments.deploy',
            kind: 'member',
            input: deployInput,
            machineId: member.id,
            installationId: member.installationId,
            deploymentId: receiptId,
            actionOperationId,
            phase: 'activate',
            selectedDeploymentId: receiptId,
        };

        const verifyDeploymentChild = (
            params: DeploymentChildRpcV1 = job,
            privateKey: Uint8Array = controller.keys.secretKey,
        ) => {
            const method = `${params.machineId}:${RPC_METHODS.DAEMON_DEPLOYMENT_CHILD}`;
            const requestId = randomUUID();
            const deploymentChildRouting = projectDeploymentChildRoutingV1(params);
            const execution = {
                v: 1 as const,
                authorization,
                effectActionId: 'deployments.deploy',
                target,
                installationId: controller.installationId,
                deploymentChildRouting,
                machineSignature: signExternalActionMachineRpcRequestV1({
                    authorizationToken: authorization.token,
                    effectActionId: 'deployments.deploy',
                    target,
                    installationId: controller.installationId,
                    method,
                    requestId,
                    params,
                    deploymentChildRouting,
                    event: SOCKET_RPC_EVENTS.CALL,
                    privateKey,
                }),
            };
            return observeVerification(() =>
                verifyExternalActionMachineRpcExecution(execution, {
                    method,
                    requestId,
                    params,
                    event: SOCKET_RPC_EVENTS.CALL,
                    originalActionEnvelope,
                }),
            );
        };

        const expectedDeploymentColumns = [
            'installationId',
            'installationMlDsa65PublicKey',
            'installationXWingPublicKey',
            'revokedAt',
            'replacedByMachineId',
        ] as const;

        // 1) Authorized deployment child grant succeeds with lean Machine.findUnique select.
        const admitted = await verifyDeploymentChild();
        expect(admitted.result).toMatchObject({
            effectActionId: 'deployments.deploy',
            deploymentChildAdmission: { routing: projectDeploymentChildRoutingV1(job) },
        });
        expect(admitted.summary).toBeDefined();
        assertLeanMachineSignerSelect(
            admitted.queries,
            admitted.sqlStatements,
            controller.id,
            expectedDeploymentColumns,
        );

        // 2) Cross-account / foreign signer and foreign target machine denials are preserved.
        const wrongSigner = await verifyDeploymentChild(job, outsiderMachine.keys.secretKey);
        expect(wrongSigner.result).toBeNull();
        assertLeanMachineSignerSelect(
            wrongSigner.queries,
            wrongSigner.sqlStatements,
            controller.id,
            expectedDeploymentColumns,
        );

        const foreignTarget = await verifyDeploymentChild({
            ...job,
            machineId: outsiderMachine.id,
            installationId: outsiderMachine.installationId,
        });
        expect(foreignTarget.result).toBeNull();
        assertLeanMachineSignerSelect(
            foreignTarget.queries,
            foreignTarget.sqlStatements,
            controller.id,
            expectedDeploymentColumns,
        );

        // 3) Revoked controller machine is denied while still using lean select.
        await db.machine.update({ where: { id: controller.id }, data: { revokedAt: new Date() } });
        const revoked = await verifyDeploymentChild();
        expect(revoked.result).toBeNull();
        assertLeanMachineSignerSelect(
            revoked.queries,
            revoked.sqlStatements,
            controller.id,
            expectedDeploymentColumns,
        );
        await db.machine.update({ where: { id: controller.id }, data: { revokedAt: null } });

        // 4) Missing controller machine is refused while still using lean select.
        await db.deploymentEnvironment.update({
            where: { id: environment.id },
            data: { controllerMachineId: null },
        });
        await db.machine.delete({ where: { id: controller.id } });
        const missing = await verifyDeploymentChild();
        expect(missing.result).toBeNull();
        assertLeanMachineSignerSelect(
            missing.queries,
            missing.sqlStatements,
            controller.id,
            expectedDeploymentColumns,
        );
    });

    it('omits metadata and daemonState on reviewed cross-machine child RPC Machine lookup while preserving grants, cross-account denials, revoked-machine denials, and missing-machine refusals', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const foreignCustodian = await db.account.create({ data: { encryptionMode: 'plain' } });

        const sourceMachine = await createInstalledMachine(owner.id);
        const ownTargetMachine = await createInstalledMachine(owner.id);
        const foreignTargetMachine = await createInstalledMachine(foreignCustodian.id);

        // Grant Manage on foreignTargetMachine so we can prove cross-account grant works and revocation denies.
        const granted = await inTx((tx) =>
            setEligibleMachineAccessGrantInTx(tx, {
                actorAccountId: foreignCustodian.id,
                machineId: foreignTargetMachine.id,
                principal: { kind: 'account', accountId: owner.id },
                level: 'admin',
            }),
        );
        expect(granted).toMatchObject({ kind: 'saved', readiness: 'ready' });

        const ownChild = { homeId: serverId, machineId: ownTargetMachine.id, mode: 'effects' as const };
        const foreignChild = { homeId: serverId, machineId: foreignTargetMachine.id, mode: 'effects' as const };
        const actionId = 'machines.setup.plan' as const;
        const rootRequestId = randomUUID();
        const rootTarget = { kind: 'machine' as const, machineId: sourceMachine.id };
        const rootInput = {
            homeId: serverId,
            machineId: sourceMachine.id,
            targets: [ownChild, foreignChild],
        };
        const originalActionEnvelope = ExternalActionRequestEnvelopeV1Schema.parse({
            v: 1,
            requestId: rootRequestId,
            target: rootTarget,
            input: rootInput,
        });

        const authorization = await auth.mintExternalActionExecutionAuthorization(
            {
                serverIdentityId: serverId,
                accountId: owner.id,
                authentication: { kind: 'account', tokenEpoch: owner.tokenEpoch },
                actionId,
                machineId: sourceMachine.id,
                target: rootTarget,
                requestId: rootRequestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(originalActionEnvelope),
            },
            { input: originalActionEnvelope.input },
        );

        const verifySetupPlanChild = (
            child: typeof ownChild,
            privateKey: Uint8Array = sourceMachine.keys.secretKey,
        ) => {
            const method = `${child.machineId}:${RPC_METHODS.MACHINE_SETUP_PLAN}`;
            const requestId = randomUUID();
            const execution = {
                v: 1 as const,
                authorization,
                effectActionId: actionId,
                target: authorization.binding.target,
                installationId: authorization.binding.installationId,
                machineSignature: signExternalActionMachineRpcRequestV1({
                    authorizationToken: authorization.token,
                    effectActionId: actionId,
                    target: authorization.binding.target,
                    installationId: authorization.binding.installationId,
                    method,
                    requestId,
                    params: child,
                    event: SOCKET_RPC_EVENTS.CALL,
                    privateKey,
                }),
            };
            return observeVerification(() =>
                verifyExternalActionMachineRpcExecution(execution, {
                    method,
                    requestId,
                    params: child,
                    event: SOCKET_RPC_EVENTS.CALL,
                    originalActionEnvelope,
                }),
            );
        };

        const expectedReviewedChildColumns = [
            'installationId',
            'installationMlDsa65PublicKey',
            'revokedAt',
            'replacedByMachineId',
        ] as const;

        // 1) Own-machine and granted-foreign-machine authorizations succeed with lean Machine.findUnique select.
        const admittedOwn = await verifySetupPlanChild(ownChild);
        expect(admittedOwn.result).toMatchObject({
            binding: authorization.binding,
            effectActionId: actionId,
        });
        expect(admittedOwn.summary).toBeDefined();
        assertLeanMachineSignerSelect(
            admittedOwn.queries,
            admittedOwn.sqlStatements,
            sourceMachine.id,
            expectedReviewedChildColumns,
        );

        const admittedForeign = await verifySetupPlanChild(foreignChild);
        expect(admittedForeign.result).toMatchObject({
            binding: authorization.binding,
            effectActionId: actionId,
        });
        assertLeanMachineSignerSelect(
            admittedForeign.queries,
            admittedForeign.sqlStatements,
            sourceMachine.id,
            expectedReviewedChildColumns,
        );

        // 2) Cross-account denial: removing the foreign machine grant denies verification with lean select.
        await db.machineGrant.deleteMany({ where: { machineId: foreignTargetMachine.id } });
        const deniedCrossAccount = await verifySetupPlanChild(foreignChild);
        expect(deniedCrossAccount.result).toBeNull();
        assertLeanMachineSignerSelect(
            deniedCrossAccount.queries,
            deniedCrossAccount.sqlStatements,
            sourceMachine.id,
            expectedReviewedChildColumns,
        );

        // 3) Revoked source machine denial is preserved with lean select.
        await db.machine.update({ where: { id: sourceMachine.id }, data: { revokedAt: new Date() } });
        const deniedRevoked = await verifySetupPlanChild(ownChild);
        expect(deniedRevoked.result).toBeNull();
        assertLeanMachineSignerSelect(
            deniedRevoked.queries,
            deniedRevoked.sqlStatements,
            sourceMachine.id,
            expectedReviewedChildColumns,
        );
        await db.machine.update({ where: { id: sourceMachine.id }, data: { revokedAt: null } });

        // 4) Missing source machine refusal is preserved with lean select.
        await db.machine.delete({ where: { id: sourceMachine.id } });
        const deniedMissing = await verifySetupPlanChild(ownChild);
        expect(deniedMissing.result).toBeNull();
        assertLeanMachineSignerSelect(
            deniedMissing.queries,
            deniedMissing.sqlStatements,
            sourceMachine.id,
            expectedReviewedChildColumns,
        );
    });
});
