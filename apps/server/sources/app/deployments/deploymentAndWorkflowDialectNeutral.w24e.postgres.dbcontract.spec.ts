import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    computeDeploymentTransitionRequestDigestV1,
    encodePlainArtifactStoredContent,
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    materializeWorkflowAcceptedSnapshotV1,
    sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1,
} from '@happier-dev/protocol';
import { MachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';

import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { createAutomation, runAutomationNow } from '@/app/automations/automationCrudService';
import { claimAutomationRun } from '@/app/automations/automationClaimService';
import { startAutomationRun, succeedAutomationRun } from '@/app/automations/automationRunService';
import { admitWorkflowRunLifecycleAutomationRunsTx } from '@/app/automations/automationRunLifecycleAdmission';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { initEncrypt } from '@/modules/encrypt';
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import { linkDeploymentTargetInTx } from './deploymentTargetLinkService';
import { createDeploymentInTx, transitionDeploymentInTx } from './deploymentService';
import { readDeploymentEnvironmentInTx, readDeploymentReceiptInTx } from './deploymentReadService';

type TelemetrySummary = NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>;

function countStatements(summary: TelemetrySummary, verb: string, table: string): number {
    return (summary.sqlFingerprints ?? [])
        .filter(entry => entry.verb === verb && entry.table === table)
        .reduce((acc, entry) => acc + entry.count, 0);
}

function countWithStatements(summary: TelemetrySummary): number {
    return (summary.sqlFingerprints ?? [])
        .filter(entry => entry.verb === 'WITH')
        .reduce((acc, entry) => acc + entry.count, 0);
}

const plainMachineContent = {
    metadata: encodePlainMachineStoredContent({
        host: 'w24e-pg-host',
        platform: 'linux',
        happyCliVersion: '0.3.0-test',
        homeDir: '/home/w24e-pg',
        happyHomeDir: '/home/w24e-pg/.happier',
    }),
    dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
};

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')(
    'W24-E Deployments & Workflows Strictly Dialect-Neutral SQL Diet (PG17)',
    () => {
        const serverId = `srv_${'e'.repeat(32)}`;

        beforeAll(async () => {
            if (
                !process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
                || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            ) {
                throw new Error('Run with the disposable PostgreSQL DB-contract harness');
            }
            vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
            vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
            vi.stubEnv('HAPPIER_SERVER_IDENTITY_ID', serverId);
            vi.stubEnv('HANDY_MASTER_SECRET', process.env.HANDY_MASTER_SECRET ?? 'w24e-pg-contract-secret');
            vi.stubEnv('HAPPIER_FEATURE_AUTOMATIONS__ENABLED', '1');
            vi.stubEnv('HAPPIER_FEATURE_WORKFLOWS__ENABLED', '1');
            vi.stubEnv('AUTH_REQUIRED_LOGIN_PROVIDERS', '');
            initDbPostgres();
            await db.$connect();
            await initEncrypt();
        });

        afterAll(async () => {
            vi.unstubAllEnvs();
            await shutdownDbClient();
        });

        afterEach(() => {
            vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
            vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
            vi.stubEnv('HAPPIER_SERVER_IDENTITY_ID', serverId);
            vi.stubEnv('HAPPIER_FEATURE_AUTOMATIONS__ENABLED', '1');
            vi.stubEnv('HAPPIER_FEATURE_WORKFLOWS__ENABLED', '1');
        });

        async function createContentArtifact(actorAccountId: string, kind: string, bodyObj: unknown) {
            const created = await createArtifact({
                actorUserId: actorAccountId,
                artifactId: randomUUID(),
                kind: `v1:other:${kind}`,
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: `W24E PG ${kind}` })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(bodyObj) })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            });
            if (!created.ok) throw new Error(created.error);
            return {
                contentArtifactId: created.artifact.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            };
        }

        async function seedDeploymentFixture(options?: Readonly<{ storedPersonalOwner?: boolean; deployerAccountId?: string }>) {
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const keys = installationKeyPairFixture();
            const installationId = randomUUID();
            const machine = await db.machine.create({
                data: {
                    id: randomUUID(),
                    accountId: owner.id,
                    ...plainMachineContent,
                    active: true,
                    installationId,
                    installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
                },
            });
            let sourceId: string;
            if (options?.storedPersonalOwner) {
                const created = await db.projectSource.create({
                    data: {
                        name: 'Stored Personal Source',
                        createdByAccountId: owner.id,
                        owner: { kind: 'account', accountId: owner.id },
                        audience: options.deployerAccountId
                            ? [{ principal: { kind: 'account', accountId: options.deployerAccountId }, level: 'view' }]
                            : [],
                        attachments: [],
                    },
                });
                sourceId = created.id;
            } else {
                const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
                    serverId,
                    requestKey: randomUUID(),
                    name: 'W24E PG Source',
                    audience: options?.deployerAccountId
                        ? [{ principal: { kind: 'account', accountId: options.deployerAccountId }, level: 'view' }]
                        : [],
                }));
                if (!source.ok) throw new Error(source.error);
                sourceId = source.source.id;
            }
            const envContent = await createContentArtifact(owner.id, 'deployment-environment.v1', createDeploymentEnvironmentDetailV1().content);
            const environment = await db.deploymentEnvironment.create({
                data: {
                    projectSourceId: sourceId,
                    createdByAccountId: owner.id,
                    protection: 'nonProduction',
                    purpose: 'standard',
                    deployerMode: options?.deployerAccountId ? 'members' : 'managers',
                    controllerMachineId: machine.id,
                    buildMachineId: machine.id,
                    referencedSavedSecretRevisions: [],
                    ...envContent,
                },
            });
            return { owner, machine, installationId, keys, sourceId, environment };
        }

        it('Deployments DEP-10 & DEP-11 cut redundant SQL on PG17 and preserve explicit personal ownership + standalone Link View grant parity', async () => {
            const f = await seedDeploymentFixture();
            const linkContent = await createContentArtifact(f.owner.id, 'deployment-target-link.v1', {});

            const dep10 = await captureSqlTelemetry(() => inTx(tx => linkDeploymentTargetInTx(tx, f.owner.id, {
                serverId,
                environmentId: f.environment.id,
                expectedRevision: f.environment.revision,
                requestKey: randomUUID(),
                targetId: 'own-server',
                role: 'runtime',
                machines: [{ machineId: f.machine.id, installationId: f.installationId }],
                ...linkContent,
            })));
            const dep10Result = dep10.result;
            expect(dep10Result.ok).toBe(true);
            if (!dep10Result.ok || !dep10.summary) throw new Error('Expected DEP-10 success + summary');
            expect(countStatements(dep10.summary, 'SELECT', 'DeploymentTargetLink')).toBe(2);
            expect(countStatements(dep10.summary, 'SELECT', 'Account')).toBeLessThanOrEqual(4);

            const receiptContent = await createContentArtifact(f.owner.id, 'deployment-receipt.v1', { v: 1, operation: 'deploy' });
            const dep11 = await captureSqlTelemetry(() => inTx(tx => createDeploymentInTx(tx, f.owner.id, {
                serverId,
                environmentId: f.environment.id,
                targetLinkId: dep10Result.targetLinkId,
                expectedRevision: dep10Result.revision,
                expectedTargetLinkRevision: dep10Result.targetLinkRevision,
                requestKey: randomUUID(),
                actionOperationId: randomUUID(),
                ...receiptContent,
            }, 'deploy')));
            expect(dep11.result.ok).toBe(true);
            if (!dep11.result.ok || !dep11.summary) throw new Error('Expected DEP-11 success + summary');
            expect(countStatements(dep11.summary, 'SELECT', 'Deployment')).toBe(1);
            expect(countStatements(dep11.summary, 'SELECT', 'Account')).toBeLessThanOrEqual(4);

            // Stored personal Source + standalone Link View grant parity on PG17
            const deployer = await db.account.create({ data: { encryptionMode: 'plain' } });
            const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
            const personal = await seedDeploymentFixture({ storedPersonalOwner: true, deployerAccountId: deployer.id });

            const personalLink1 = await createContentArtifact(personal.owner.id, 'deployment-target-link.v1', {});
            const linked1 = await inTx(tx => linkDeploymentTargetInTx(tx, personal.owner.id, {
                serverId,
                environmentId: personal.environment.id,
                expectedRevision: personal.environment.revision,
                requestKey: randomUUID(),
                targetId: 'own-server',
                role: 'runtime',
                machines: [{ machineId: personal.machine.id, installationId: personal.installationId }],
                ...personalLink1,
            }));
            expect(linked1.ok).toBe(true);
            if (!linked1.ok) throw new Error(linked1.error);

            await db.artifactGrant.create({
                data: {
                    artifactId: personalLink1.contentArtifactId,
                    principalKind: 'account',
                    accountId: guest.id,
                    accessLevel: 'view',
                    createdByAccountId: personal.owner.id,
                },
            });
            expect((await inTx(tx => readDeploymentEnvironmentInTx(tx, guest.id, {
                serverId,
                environmentId: personal.environment.id,
            }))).ok).toBe(true);

            const personalLink2 = await createContentArtifact(personal.owner.id, 'deployment-target-link.v1', {});
            const replace = await captureSqlTelemetry(() => inTx(tx => linkDeploymentTargetInTx(tx, personal.owner.id, {
                serverId,
                environmentId: personal.environment.id,
                expectedRevision: linked1.revision,
                replacesLinkId: linked1.targetLinkId,
                expectedTargetLinkRevision: linked1.targetLinkRevision,
                requestKey: randomUUID(),
                targetId: 'own-server',
                role: 'runtime',
                machines: [{ machineId: personal.machine.id, installationId: personal.installationId }],
                ...personalLink2,
            })));
            const replaceResult = replace.result;
            expect(replaceResult.ok).toBe(true);
            if (!replaceResult.ok || !replace.summary) throw new Error('Expected replace success + summary');
            // Batched readArtifactAudiencesForPublicationInTx performs 1 Artifact.findMany across from+to artifacts
            // (PG17 total Artifact SELECTs including FOR UPDATE locks <= 10, down from 12).
            expect(countStatements(replace.summary, 'SELECT', 'Artifact')).toBeLessThanOrEqual(10);
            expect((await inTx(tx => readDeploymentEnvironmentInTx(tx, guest.id, {
                serverId,
                environmentId: personal.environment.id,
            }))).ok).toBe(true);

            // Deployer-authored receipt on stored personal Source
            const deployerReceipt = await createContentArtifact(deployer.id, 'deployment-receipt.v1', { v: 1, operation: 'deploy' });
            await db.artifactGrant.create({
                data: {
                    artifactId: deployerReceipt.contentArtifactId,
                    principalKind: 'account',
                    accountId: personal.owner.id,
                    accessLevel: 'admin',
                    createdByAccountId: deployer.id,
                },
            });
            const actionOperationId = randomUUID();
            const deployed = await inTx(tx => createDeploymentInTx(tx, deployer.id, {
                serverId,
                environmentId: personal.environment.id,
                targetLinkId: replaceResult.targetLinkId,
                expectedRevision: replaceResult.revision,
                expectedTargetLinkRevision: replaceResult.targetLinkRevision,
                requestKey: randomUUID(),
                actionOperationId,
                ...deployerReceipt,
            }, 'deploy'));
            expect(deployed.ok).toBe(true);
            if (!deployed.ok || !('deploymentId' in deployed)) throw new Error(deployed.ok ? 'Expected receipt result' : deployed.error);
            expect((await inTx(tx => readDeploymentReceiptInTx(tx, personal.owner.id, {
                serverId,
                environmentId: personal.environment.id,
                deploymentId: deployed.deploymentId,
            }))).ok).toBe(true);

            // Signed transition running -> succeeded on PG17
            await db.deployment.update({
                where: { id: deployed.deploymentId },
                data: {
                    acceptedControllerMachineId: personal.machine.id,
                    acceptedControllerInstallationId: personal.installationId,
                    acceptedBuildMachineId: personal.machine.id,
                    acceptedBuildInstallationId: personal.installationId,
                },
            });
            const runningBody = {
                serverId,
                environmentId: personal.environment.id,
                deploymentId: deployed.deploymentId,
                actionOperationId,
                machineId: personal.machine.id,
                installationId: personal.installationId,
                expectedRevision: deployed.deploymentRevision,
                kind: 'stage' as const,
                state: 'running' as const,
            };
            const proof = signMachineInstallationProof({
                payload: {
                    version: 1,
                    machineId: personal.machine.id,
                    installationId: personal.installationId,
                    accountId: personal.owner.id,
                    deploymentTransition: {
                        serverId,
                        environmentId: personal.environment.id,
                        deploymentId: deployed.deploymentId,
                        actionOperationId,
                        expectedRevision: deployed.deploymentRevision,
                        requestBodyDigest: computeDeploymentTransitionRequestDigestV1(runningBody),
                    },
                },
                privateKey: personal.keys.secretKey,
            });
            expect((await inTx(tx => transitionDeploymentInTx(tx, personal.owner.id, { ...runningBody, proof }))).ok).toBe(true);

            console.log('[W24-E PG17 DEPLOYMENTS OBSERVED]', JSON.stringify({
                dep10Sql: dep10.summary.sqlCount,
                dep10Orm: dep10.summary.ormCount,
                dep10LinkSelects: countStatements(dep10.summary, 'SELECT', 'DeploymentTargetLink'),
                dep10AccountSelects: countStatements(dep10.summary, 'SELECT', 'Account'),
                dep11Sql: dep11.summary.sqlCount,
                dep11Orm: dep11.summary.ormCount,
                dep11DeploymentSelects: countStatements(dep11.summary, 'SELECT', 'Deployment'),
                dep11AccountSelects: countStatements(dep11.summary, 'SELECT', 'Account'),
                dep10ReplaceSql: replace.summary.sqlCount,
                dep10ReplaceArtifactSelects: countStatements(replace.summary, 'SELECT', 'Artifact'),
            }));
        });

        it('Workflows WF-05, WF-06, WF-08b, WF-19 & runLifecycle cut redundant PG17 SQL without dialect forks', async () => {
            const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const machineId = `mach-w24e-pg-${randomUUID()}`;
            const installationId = `inst-w24e-pg-${randomUUID()}`;
            const keyPair = installationKeyPairFixture();
            await db.machine.create({
                data: {
                    id: machineId,
                    accountId: account.id,
                    installationId,
                    installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey),
                    metadata: encodePlainMachineStoredContent(
                        MachinePublishedMetadataV1Schema.parse({
                            host: 'w24e-pg-auto',
                            platform: 'linux',
                            happyCliVersion: '0.3.0-test',
                            homeDir: '/home/w24e-pg',
                            happyHomeDir: '/home/w24e-pg/.happier',
                        }),
                    ),
                    metadataVersion: 1,
                    dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)),
                },
            });

            const automation = await createAutomation({
                accountId: account.id,
                input: {
                    automationId: randomUUID(),
                    name: 'W24E PG Action Rule',
                    enabled: true,
                    executionRecipe: {
                        v: 1,
                        templateVersion: 1,
                        triggerEvidence: null,
                        target: { kind: 'contributedAction', action: { pluginId: 'com.w24e.jobs', localId: 'run' } },
                        template: { t: 'plain', v: { v: 1, prompt: '', actionInput: { kind: 'literal', value: { ok: true } } } },
                    },
                    assignments: [{ machineId }],
                    triggers: [],
                },
            });

            // WF-05: run-now
            const wf05 = await captureSqlTelemetry(() => runAutomationNow({
                accountId: account.id,
                automationId: automation.id,
                idempotencyKey: `w24e-pg-${randomUUID()}`,
            }));
            expect(wf05.result).not.toBeNull();
            if (!wf05.summary) throw new Error('Expected WF-05 summary');
            // On PostgreSQL readHomeConfigSnapshotInTx joins HomeSettings + HomeGovernancePolicy in one statement;
            // W24-E ensures it executes ONCE (not twice) during runAutomationNow.
            expect(countStatements(wf05.summary, 'SELECT', 'HomeSettings')).toBe(1);
            expect(countStatements(wf05.summary, 'SELECT', 'HomeGovernancePolicy')).toBe(0);
            // Non-managed machine skips ManagedMachine + Machine accountId queries inside workflowPublicationAudience.
            expect(countStatements(wf05.summary, 'SELECT', 'ManagedMachine')).toBe(0);
            expect(countStatements(wf05.summary, 'SELECT', 'Machine')).toBe(0);

            // WF-06: claim (execution) — discovery reuses preloadedRuns so AutomationRun SELECT runs twice (discovery + post-lock), not 3x (+ 1 FOR NO KEY UPDATE lock).
            const wf06 = await captureSqlTelemetry(() => claimAutomationRun({
                accountId: account.id,
                machineId,
                leaseDurationMs: 60_000,
                scope: 'execution',
                verifiedMachine: { accountId: account.id, kind: 'persistent', installationId, encryptionMode: 'plain' },
            }));
            expect(wf06.result.run?.id).toBe(wf05.result!.id);
            if (!wf06.summary) throw new Error('Expected WF-06 summary');
            // 2 non-locking AutomationRun SELECTs (discovery + post-lock) + 1 FOR NO KEY UPDATE lock = 3 total (down from 4).
            expect(countStatements(wf06.summary, 'SELECT', 'AutomationRun')).toBe(3);

            // WF-07: start
            const wf07 = await captureSqlTelemetry(() => startAutomationRun({
                accountId: account.id,
                runId: wf06.result.run!.id,
                machineId,
                attempt: wf06.result.run!.attempt,
                accountCurrentness: wf06.result.accountCurrentness!,
            }));
            expect(wf07.result?.run.state).toBe('running');
            if (!wf07.summary) throw new Error('Expected WF-07 summary');

            // WF-19: succeed (uncapped rule skips claim_exclusions wake CTE)
            const wf19 = await captureSqlTelemetry(() => succeedAutomationRun({
                accountId: account.id,
                runId: wf06.result.run!.id,
                machineId,
                attempt: wf06.result.run!.attempt,
                accountCurrentness: wf07.result!.accountCurrentness,
                resultEnvelope: null,
            }));
            expect(wf19.result?.state).toBe('succeeded');
            if (!wf19.summary) throw new Error('Expected WF-19 summary');
            // Uncapped rule skips publishQueuedAutomationRuleMachineWakesInTx's WITH claim_exclusions CTE on PG17
            // (remaining WITH CTEs are markAccountsChanged; capped rule below executes +1 WITH CTE).
            const uncappedWithCtes = countWithStatements(wf19.summary);

            // Capped rule (maxConcurrentRuns: 1) MUST still execute publishQueuedAutomationRuleMachineWakesInTx on PG17.
            const cappedAutomation = await createAutomation({
                accountId: account.id,
                input: {
                    automationId: randomUUID(),
                    name: 'W24E PG Capped Action Rule',
                    enabled: true,
                    maxConcurrentRuns: 1,
                    executionRecipe: {
                        v: 1,
                        templateVersion: 1,
                        triggerEvidence: null,
                        target: { kind: 'contributedAction', action: { pluginId: 'com.w24e.jobs', localId: 'run' } },
                        template: { t: 'plain', v: { v: 1, prompt: '', actionInput: { kind: 'literal', value: { ok: true } } } },
                    },
                    assignments: [{ machineId }],
                    triggers: [],
                },
            });
            const cappedRun = await runAutomationNow({
                accountId: account.id,
                automationId: cappedAutomation.id,
                idempotencyKey: `w24e-pg-cap-${randomUUID()}`,
            });
            expect(cappedRun).not.toBeNull();
            const cappedClaim = await claimAutomationRun({
                accountId: account.id,
                machineId,
                leaseDurationMs: 60_000,
                scope: 'execution',
                verifiedMachine: { accountId: account.id, kind: 'persistent', installationId, encryptionMode: 'plain' },
            });
            expect(cappedClaim.run?.id).toBe(cappedRun!.id);
            const cappedStart = await startAutomationRun({
                accountId: account.id,
                runId: cappedClaim.run!.id,
                machineId,
                attempt: cappedClaim.run!.attempt,
                accountCurrentness: cappedClaim.accountCurrentness!,
            });
            const wf19Capped = await captureSqlTelemetry(() => succeedAutomationRun({
                accountId: account.id,
                runId: cappedClaim.run!.id,
                machineId,
                attempt: cappedClaim.run!.attempt,
                accountCurrentness: cappedStart!.accountCurrentness,
                resultEnvelope: null,
            }));
            expect(wf19Capped.result?.state).toBe('succeeded');
            if (!wf19Capped.summary) throw new Error('Expected capped WF-19 summary');
            const cappedWithCtes = countWithStatements(wf19Capped.summary);
            expect(cappedWithCtes - uncappedWithCtes).toBe(1);

            // WF-08b: claim direct workflow run
            const directRunId = randomUUID();
            const mat = await materializeWorkflowAcceptedSnapshotV1({
                definition: {
                    version: 1,
                    inputs: [],
                    defaults: {},
                    blocks: [{
                        kind: 'wait',
                        id: 'step-1',
                        document: { text: 'Wait', references: [], attachments: [] },
                        result: { kind: 'text' },
                    }],
                },
                context: {
                    source: { kind: 'inline' },
                    inputs: {},
                    machineId,
                    executionTarget: { kind: 'session' },
                    workspaceTarget: { project: { machineId, directory: '/workspace/w24e', checkoutRootPath: '/workspace/w24e' } },
                    origin: { kind: 'direct' },
                    authorization: { principal: { kind: 'host' } },
                },
                admission: { kind: 'user' },
                effects: { resolveTargetAvailability: async () => true },
            });
            if (!mat.ok) throw new Error(mat.error.code);
            const sealedSnap = serializeWorkflowStoredContentEnvelopeV1(
                sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                    mode: 'plain',
                    binding: { v: 1, purpose: 'accepted_snapshot', accountId: account.id, runId: directRunId },
                    acceptedSnapshot: mat.snapshot,
                }),
            );
            await db.automationRun.create({
                data: {
                    id: directRunId,
                    accountId: account.id, linkedAccountId: account.id,
                    originKind: 'direct',
                    causeKind: null,
                    state: 'queued',
                    workflowCustodyState: 'pending',
                    workflowAcceptedSnapshotEnvelope: sealedSnap,
                    scheduledAt: new Date(),
                    dueAt: new Date(),
                    assignments: { create: [{ machineId, priority: 0, admittedMachineInstallationId: installationId, admittedMachineRole: 'manage' }] },
                },
            });
            const wf08b = await captureSqlTelemetry(() => claimAutomationRun({
                accountId: account.id,
                machineId,
                leaseDurationMs: 60_000,
                scope: 'workflow',
                includeInitialWorkflowSnapshot: true,
                verifiedMachine: { accountId: account.id, kind: 'persistent', installationId, encryptionMode: 'plain' },
            }));
            expect(wf08b.result.run?.id).toBe(directRunId);
            if (!wf08b.summary) throw new Error('Expected WF-08b summary');
            expect(countStatements(wf08b.summary, 'SELECT', 'AutomationRun')).toBe(3);

            // Terminal runLifecycle watcher skips WorkflowRunInvocation attention query
            await db.automationRun.update({ where: { id: directRunId }, data: { state: 'succeeded', workflowCustodyState: 'settled', finishedAt: new Date() } });
            await db.automationTrigger.create({
                data: {
                    id: randomUUID(),
                    automationId: automation.id,
                    kind: 'runLifecycle',
                    sourceRunId: directRunId,
                    sourceRunMachineId: null,
                    remainingOccurrences: 1,
                    enabled: true,
                    runLifecycleConfigurationJson: JSON.stringify({
                        v: 1,
                        kind: 'runLifecycle',
                        source: { kind: 'workflow_run', runId: directRunId },
                        condition: 'terminal',
                    }),
                },
            });
            const lifecycle = await captureSqlTelemetry(() => inTx(tx => admitWorkflowRunLifecycleAutomationRunsTx(tx, directRunId)));
            if (!lifecycle.summary) throw new Error('Expected lifecycle summary');
            expect(countStatements(lifecycle.summary, 'SELECT', 'WorkflowRunInvocation')).toBe(0);

            console.log('[W24-E PG17 WORKFLOWS OBSERVED]', JSON.stringify({
                wf05Sql: wf05.summary.sqlCount,
                wf05HomeSettingsSelects: countStatements(wf05.summary, 'SELECT', 'HomeSettings'),
                wf05MachineSelects: countStatements(wf05.summary, 'SELECT', 'Machine'),
                wf05ManagedMachineSelects: countStatements(wf05.summary, 'SELECT', 'ManagedMachine'),
                wf06Sql: wf06.summary.sqlCount,
                wf06RunSelects: countStatements(wf06.summary, 'SELECT', 'AutomationRun'),
                wf07Sql: wf07.summary.sqlCount,
                wf08bSql: wf08b.summary.sqlCount,
                wf08bRunSelects: countStatements(wf08b.summary, 'SELECT', 'AutomationRun'),
                wf19UncappedSql: wf19.summary.sqlCount,
                wf19UncappedWithCtes: uncappedWithCtes,
                wf19CappedSql: wf19Capped.summary.sqlCount,
                wf19CappedWithCtes: cappedWithCtes,
                lifecycleSql: lifecycle.summary.sqlCount,
                lifecycleInvocationSelects: countStatements(lifecycle.summary, 'SELECT', 'WorkflowRunInvocation'),
            }));
        });
    },
);
