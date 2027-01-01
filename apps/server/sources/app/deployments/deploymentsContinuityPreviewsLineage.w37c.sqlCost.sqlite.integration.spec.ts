import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import tweetnacl from 'tweetnacl';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    computeContentPublicKeyFingerprint,
    encodePlainArtifactStoredContent,
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    sealEncryptedDataKeyEnvelopeV1,
    sealSessionDataKeyBundleV0,
} from '@happier-dev/protocol';
import {
    DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1,
} from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { AutomationDefinitionCreateRequestSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { DeploymentEnvironmentContentV1Schema } from '@happier-dev/deployments/contracts/v1';

import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { createAutomation } from '@/app/automations/automationCrudService';
import { eventRouter } from '@/app/events/eventRouter';
import { createDeploymentEnvironmentInTx } from '@/app/deployments/deploymentEnvironmentService';
import { readLiveReferencedDeploymentIdsInTx } from '@/app/deployments/deploymentLiveReferences';
import { retireDeploymentPreviewsForSourceReplacementInTx } from '@/app/deployments/deploymentPreviewRetirement';
import { readProjectSourceOwnerContinuityInTx } from '@/app/projects/sources/projectSourceOwnerContinuity';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

const serverId = `srv_${'d'.repeat(32)}`;

type TelemetrySummary = NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>;

function countTableVerb(summary: TelemetrySummary, verb: string, table: string): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe('W37-C Deployments continuity, preview retirement & live references SQL cost contracts (SQLite)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w37c-deployments-cost-',
            initEncrypt: true,
            env: {
                HAPPIER_SERVER_IDENTITY_ID: serverId,
                HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
                HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
            },
        });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    it('1. readProjectSourceOwnerContinuityInTx batches recipient census across N=25 plain & E2EE artifacts (O(1) SQL + full authorization/provenance checks)', async () => {
        // --- A. Plain mode scale test: N=5 vs N=25 referenced artifacts with a 2-member Team audience ---
        async function buildPlainContinuityFixture(envCount: number, linksPerEnv: number) {
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const member = await db.account.create({ data: { encryptionMode: 'plain' } });
            const team = await db.team.create({ data: { name: `Plain Continuity Team ${envCount}` } });
            await db.teamMembership.createMany({
                data: [
                    { teamId: team.id, accountId: owner.id, role: 'owner' },
                    { teamId: team.id, accountId: member.id, role: 'member' },
                ],
            });
            const keys = installationKeyPairFixture();
            const machine = await db.machine.create({
                data: {
                    id: randomUUID(),
                    accountId: owner.id,
                    metadata: '{}',
                    installationId: randomUUID(),
                    installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
                },
            });
            await db.machineGrant.create({
                data: {
                    machineId: machine.id,
                    principalKind: 'team',
                    teamId: team.id,
                    accessLevel: 'admin',
                    createdByAccountId: owner.id,
                },
            });
            const created = await inTx((tx) => createProjectSourceInTx(tx, owner.id, {
                serverId,
                requestKey: randomUUID(),
                name: `Plain Continuity Source ${envCount}`,
                audience: [{ principal: { kind: 'team', teamId: team.id }, level: 'view' }],
            }));
            if (!created.ok) throw new Error(`createProjectSourceInTx failed: ${created.error}`);

            const createdArtifactIds: string[] = [];
            const createPlainTeamArtifact = async (kind: string, storedKind: string) => {
                const art = await db.artifact.create({
                    data: {
                        id: randomUUID(),
                        accountId: owner.id,
                        kind: storedKind,
                        headerVersion: 1,
                        bodyVersion: 1,
                        header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'W37-C plain' })),
                        body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({})),
                        dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                    },
                });
                await db.artifactGrant.create({
                    data: {
                        artifactId: art.id,
                        principalKind: 'team',
                        teamId: team.id,
                        accessLevel: 'admin',
                        createdByAccountId: owner.id,
                    },
                });
                createdArtifactIds.push(art.id);
                return art;
            };

            for (let i = 0; i < envCount; i += 1) {
                const envArt = await createPlainTeamArtifact('deployment-environment.v1', DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1);
                const env = await db.deploymentEnvironment.create({
                    data: {
                        projectSourceId: created.source.id,
                        createdByAccountId: owner.id,
                        controllerMachineId: machine.id,
                        protection: 'nonProduction',
                        purpose: 'standard',
                        deployerMode: 'members',
                        contentArtifactId: envArt.id,
                        contentHeaderVersion: 1,
                        contentBodyVersion: 1,
                        referencedSavedSecretRevisions: [],
                    },
                });
                for (let j = 0; j < linksPerEnv; j += 1) {
                    const linkArt = await createPlainTeamArtifact('deployment-target-link.v1', DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1);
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
                    await db.deploymentTargetLinkMachine.create({
                        data: {
                            targetLinkId: link.id,
                            machineId: machine.id,
                            installationId: machine.installationId!,
                            position: 0,
                            state: 'active',
                        },
                    });
                    if (j === 0) {
                        await db.deploymentEnvironment.update({
                            where: { id: env.id },
                            data: { runtimeTargetLinkId: link.id },
                        });
                    }
                }
            }
            return { owner, member, team, source: created.source, createdArtifactIds };
        }

        // 5 artifacts (1 env + 4 links) vs 25 artifacts (5 envs + 20 links)
        const small = await buildPlainContinuityFixture(1, 4);
        const large = await buildPlainContinuityFixture(5, 4);
        expect(small.createdArtifactIds).toHaveLength(5);
        expect(large.createdArtifactIds).toHaveLength(25);

        const tSmall0 = performance.now();
        const smallRun = await captureSqlTelemetry(() =>
            inTx((tx) => readProjectSourceOwnerContinuityInTx(tx, small.owner.id, {
                source: small.source,
                owner: { kind: 'team', teamId: small.team.id },
            })),
        );
        const smallMs = performance.now() - tSmall0;
        const tLarge0 = performance.now();
        const largeRun = await captureSqlTelemetry(() =>
            inTx((tx) => readProjectSourceOwnerContinuityInTx(tx, large.owner.id, {
                source: large.source,
                owner: { kind: 'team', teamId: large.team.id },
            })),
        );
        const largeMs = performance.now() - tLarge0;

        expect(smallRun.result).toBeNull();
        expect(largeRun.result).toBeNull();
        const largeSummary = largeRun.summary!;
        const smallSummary = smallRun.summary!;

        console.info('W37C_CONTINUITY_PLAIN', JSON.stringify({
            n5: { sql: smallSummary.sqlCount, orm: smallSummary.ormCount, wallMs: Number(smallMs.toFixed(2)) },
            n25: {
                sql: largeSummary.sqlCount,
                orm: largeSummary.ormCount,
                wallMs: Number(largeMs.toFixed(2)),
                artifactSelect: countTableVerb(largeSummary, 'SELECT', 'Artifact'),
                accountSelect: countTableVerb(largeSummary, 'SELECT', 'Account'),
                keyEnvelopeSelect: countTableVerb(largeSummary, 'SELECT', 'ArtifactKeyEnvelope'),
            },
        }));

        // O(1) SQL cost contracts: baseline at N=25 with 2-member team was 750 SQL (71x Artifact, 200x Account, 26x KeyEnvelope)
        expect(largeSummary.sqlCount).toBeLessThanOrEqual(65);
        expect(largeSummary.sqlCount - smallSummary.sqlCount).toBe(0);
        expect(countTableVerb(largeSummary, 'SELECT', 'Artifact')).toBeLessThanOrEqual(4);
        expect(countTableVerb(largeSummary, 'SELECT', 'Account')).toBeLessThanOrEqual(12);
        expect(countTableVerb(largeSummary, 'SELECT', 'ArtifactKeyEnvelope')).toBeLessThanOrEqual(1);

        // --- B. E2EE mode with provenance keys + non-owner team member actor + negative authorization/envelope checks ---
        const ownerBox = tweetnacl.box.keyPair();
        const memberBox = tweetnacl.box.keyPair();
        const ownerFp = computeContentPublicKeyFingerprint(ownerBox.publicKey);
        const memberFp = computeContentPublicKeyFingerprint(memberBox.publicKey);

        const e2eeOwner = await db.account.create({
            data: { ...createSignedAccountContentBinding(ownerBox.publicKey), encryptionMode: 'e2ee' },
        });
        const e2eeMember = await db.account.create({
            data: { ...createSignedAccountContentBinding(memberBox.publicKey), encryptionMode: 'e2ee' },
        });
        const e2eeTeam = await db.team.create({ data: { name: 'E2EE Continuity Team' } });
        await db.teamMembership.createMany({
            data: [
                { teamId: e2eeTeam.id, accountId: e2eeOwner.id, role: 'owner' },
                { teamId: e2eeTeam.id, accountId: e2eeMember.id, role: 'admin' },
            ],
        });
        const e2eeMachineKeys = installationKeyPairFixture();
        const e2eeMachine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: e2eeOwner.id,
                metadata: '{}',
                installationId: randomUUID(),
                installationMlDsa65PublicKey: new Uint8Array(e2eeMachineKeys.publicKey),
            },
        });
        await db.machineGrant.create({
            data: {
                machineId: e2eeMachine.id,
                principalKind: 'team',
                teamId: e2eeTeam.id,
                accessLevel: 'admin',
                createdByAccountId: e2eeOwner.id,
            },
        });
        const e2eeSourceRes = await inTx((tx) => createProjectSourceInTx(tx, e2eeOwner.id, {
            serverId,
            requestKey: randomUUID(),
            name: 'E2EE Continuity Source',
            audience: [{ principal: { kind: 'team', teamId: e2eeTeam.id }, level: 'view' }],
        }));
        if (!e2eeSourceRes.ok) throw new Error(`E2EE source create failed: ${e2eeSourceRes.error}`);

        const e2eeArtifactIds: string[] = [];
        const createE2eeArtifact = async (storedKind: string, withProvenanceKey: boolean) => {
            const contentKey = randomBytes(32);
            const provenanceKey = withProvenanceKey ? randomBytes(32) : null;
            const headerBytes = await sealSessionDataKeyBundleV0({ kind: 'deployment-environment.v1', title: 'E2EE' }, contentKey);
            const bodyBytes = await sealSessionDataKeyBundleV0({ body: '{}' }, contentKey);
            const wrapKey = (dataKey: Uint8Array, recipientPublicKey: Uint8Array) => sealEncryptedDataKeyEnvelopeV1({
                purpose: 'artifact',
                suite: 'legacy',
                dataKey,
                recipientPublicKey,
                randomBytes: (length: number) => randomBytes(length),
            });
            const ownerDataKey = wrapKey(contentKey, ownerBox.publicKey);
            const ownerProvKey = provenanceKey ? wrapKey(provenanceKey, ownerBox.publicKey) : null;
            const memberDataKey = wrapKey(contentKey, memberBox.publicKey);
            const memberProvKey = provenanceKey ? wrapKey(provenanceKey, memberBox.publicKey) : null;
            const art = await db.artifact.create({
                data: {
                    id: randomUUID(),
                    accountId: e2eeOwner.id,
                    kind: storedKind,
                    headerVersion: 1,
                    bodyVersion: 1,
                    header: new Uint8Array(headerBytes),
                    body: new Uint8Array(bodyBytes),
                    dataEncryptionKey: new Uint8Array(ownerDataKey),
                    provenanceDataEncryptionKey: ownerProvKey ? new Uint8Array(ownerProvKey) : null,
                },
            });
            await db.artifactGrant.create({
                data: {
                    artifactId: art.id,
                    principalKind: 'team',
                    teamId: e2eeTeam.id,
                    accessLevel: 'admin',
                    createdByAccountId: e2eeOwner.id,
                },
            });
            await db.artifactKeyEnvelope.create({
                data: {
                    artifactId: art.id,
                    recipientAccountId: e2eeMember.id,
                    encryptedDataKey: new Uint8Array(memberDataKey),
                    recipientContentPublicKeyFingerprint: memberFp,
                    encryptedProvenanceDataKey: memberProvKey ? new Uint8Array(memberProvKey) : null,
                },
            });
            e2eeArtifactIds.push(art.id);
            return { art, memberProvKey };
        };

        // Create 15 E2EE artifacts (3 envs + 12 links, first env includes provenanceDataEncryptionKey)
        let provenanceArtifactId = '';
        let savedMemberProvKey: Uint8Array | null = null;
        for (let i = 0; i < 3; i += 1) {
            const envRes = await createE2eeArtifact(DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, i === 0);
            if (i === 0) {
                provenanceArtifactId = envRes.art.id;
                savedMemberProvKey = envRes.memberProvKey;
            }
            const env = await db.deploymentEnvironment.create({
                data: {
                    projectSourceId: e2eeSourceRes.source.id,
                    createdByAccountId: e2eeOwner.id,
                    controllerMachineId: e2eeMachine.id,
                    protection: 'nonProduction',
                    purpose: 'standard',
                    deployerMode: 'members',
                    contentArtifactId: envRes.art.id,
                    contentHeaderVersion: 1,
                    contentBodyVersion: 1,
                    referencedSavedSecretRevisions: [],
                },
            });
            for (let j = 0; j < 4; j += 1) {
                const linkRes = await createE2eeArtifact(DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, false);
                const link = await db.deploymentTargetLink.create({
                    data: {
                        environmentId: env.id,
                        createdByAccountId: e2eeOwner.id,
                        role: 'runtime',
                        sourceKind: 'host',
                        hostTargetId: 'own-server',
                        targetKind: 'ownServer',
                        state: 'configured',
                        contentArtifactId: linkRes.art.id,
                        contentHeaderVersion: 1,
                        contentBodyVersion: 1,
                    },
                });
                await db.deploymentTargetLinkMachine.create({
                    data: {
                        targetLinkId: link.id,
                        machineId: e2eeMachine.id,
                        installationId: e2eeMachine.installationId!,
                        position: 0,
                        state: 'active',
                    },
                });
            }
        }
        expect(e2eeArtifactIds).toHaveLength(15);

        // Positive E2EE check as owner (15 artifacts in O(1) SQL)
        const e2eeOwnerRun = await captureSqlTelemetry(() =>
            inTx((tx) => readProjectSourceOwnerContinuityInTx(tx, e2eeOwner.id, {
                source: e2eeSourceRes.source,
                owner: { kind: 'team', teamId: e2eeTeam.id },
            })),
        );
        expect(e2eeOwnerRun.result).toBeNull();
        expect(countTableVerb(e2eeOwnerRun.summary!, 'SELECT', 'ArtifactKeyEnvelope')).toBeLessThanOrEqual(2);
        expect(e2eeOwnerRun.summary!.sqlCount).toBeLessThanOrEqual(70);

        // Positive E2EE check as non-owner team admin (tests non-owner ownerKey/provenance lookup path!)
        const e2eeMemberRun = await captureSqlTelemetry(() =>
            inTx((tx) => readProjectSourceOwnerContinuityInTx(tx, e2eeMember.id, {
                source: e2eeSourceRes.source,
                owner: { kind: 'team', teamId: e2eeTeam.id },
            })),
        );
        expect(e2eeMemberRun.result).toBeNull();
        expect(countTableVerb(e2eeMemberRun.summary!, 'SELECT', 'ArtifactKeyEnvelope')).toBeLessThanOrEqual(2);

        // Negative E2EE 1: missing encryptedProvenanceDataKey fails for BOTH owner and non-owner callers!
        await db.artifactKeyEnvelope.update({
            where: { artifactId_recipientAccountId: { artifactId: provenanceArtifactId, recipientAccountId: e2eeMember.id } },
            data: { encryptedProvenanceDataKey: null },
        });
        expect(await inTx((tx) => readProjectSourceOwnerContinuityInTx(tx, e2eeOwner.id, {
            source: e2eeSourceRes.source,
            owner: { kind: 'team', teamId: e2eeTeam.id },
        }))).toBe('source_move_documents_unavailable');
        expect(await inTx((tx) => readProjectSourceOwnerContinuityInTx(tx, e2eeMember.id, {
            source: e2eeSourceRes.source,
            owner: { kind: 'team', teamId: e2eeTeam.id },
        }))).toBe('source_move_documents_unavailable');
        // Restore provenance key
        await db.artifactKeyEnvelope.update({
            where: { artifactId_recipientAccountId: { artifactId: provenanceArtifactId, recipientAccountId: e2eeMember.id } },
            data: { encryptedProvenanceDataKey: new Uint8Array(savedMemberProvKey!) },
        });

        // Negative E2EE 2: stale recipientContentPublicKeyFingerprint fails cleanly
        const targetEnvelopeId = e2eeArtifactIds[e2eeArtifactIds.length - 1]!;
        await db.artifactKeyEnvelope.update({
            where: { artifactId_recipientAccountId: { artifactId: targetEnvelopeId, recipientAccountId: e2eeMember.id } },
            data: { recipientContentPublicKeyFingerprint: ownerFp },
        });
        expect(await inTx((tx) => readProjectSourceOwnerContinuityInTx(tx, e2eeOwner.id, {
            source: e2eeSourceRes.source,
            owner: { kind: 'team', teamId: e2eeTeam.id },
        }))).toBe('source_move_documents_unavailable');

        // Restore fingerprint and verify missing envelope fails cleanly
        await db.artifactKeyEnvelope.delete({
            where: { artifactId_recipientAccountId: { artifactId: targetEnvelopeId, recipientAccountId: e2eeMember.id } },
        });
        expect(await inTx((tx) => readProjectSourceOwnerContinuityInTx(tx, e2eeOwner.id, {
            source: e2eeSourceRes.source,
            owner: { kind: 'team', teamId: e2eeTeam.id },
        }))).toBe('source_move_documents_unavailable');
    }, 120_000);

    it('2. retireDeploymentPreviewsForSourceReplacementInTx batches N=20 preview admission retirements in O(1) SQL and preserves triggers, catalog revision, changes & events', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const repository = {
            provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.example' },
            repository: { nameWithOwner: 'owner/w37c-previews', cloneUrl: 'https://github.example/owner/w37c-previews.git' },
            protocol: 'https' as const,
        };
        const source = await inTx((tx) => createProjectSourceInTx(tx, owner.id, {
            serverId,
            requestKey: randomUUID(),
            name: 'W37-C Preview Source',
            audience: [],
            repository,
        }));
        if (!source.ok) throw new Error(source.error);

        const machine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                installationId: randomUUID(),
                metadata: encodePlainMachineStoredContent({
                    host: 'Preview-W37C',
                    platform: 'linux',
                    happyCliVersion: 'test',
                    homeDir: '/home/test',
                    happyHomeDir: '/home/test/.happier',
                }),
                dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            },
        });
        const composeDocument = '{"services":{"app":{"image":"app:1"}}}';

        const createTemplateEnv = async (label: string) => {
            const stored = await createArtifact({
                actorUserId: owner.id,
                artifactId: randomUUID(),
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: label })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({
                    body: JSON.stringify(DeploymentEnvironmentContentV1Schema.parse({
                        name: label,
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
                    })),
                })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            });
            if (!stored.ok) throw new Error(stored.error);
            const env = await inTx((tx) => createDeploymentEnvironmentInTx(tx, owner.id, {
                serverId,
                projectSourceId: source.source.id,
                protection: 'nonProduction',
                deployerMode: 'managers',
                controllerMachineId: machine.id,
                purpose: 'standard',
                requestKey: randomUUID(),
                contentArtifactId: stored.artifact.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            }));
            if (!env.ok) throw new Error(env.error);
            return env.environmentId;
        };

        const templateIds: string[] = [];
        const admissionJobIds: string[] = [];
        let ordinaryJobId = '';

        for (let i = 0; i < 20; i += 1) {
            const envId = await createTemplateEnv(`Template ${i}`);
            templateIds.push(envId);
            const recipe = createAutomationWorkflowRecipeFixture({
                templateVersion: 1,
                directory: '/workspace/app',
                prompt: `Preview admission ${i}`,
            });
            const created = await createAutomation({
                accountId: owner.id,
                input: AutomationDefinitionCreateRequestSchema.parse({
                    automationId: randomUUID(),
                    name: `Preview admission ${i}`,
                    enabled: true,
                    triggers: i === 0
                        ? [{
                            triggerId: randomUUID(),
                            trigger: {
                                kind: 'schedule',
                                enabled: true,
                                schedule: { kind: 'interval', everyMs: 60_000, scheduleExpr: null, timezone: null },
                            },
                        }]
                        : [],
                    assignments: [{ machineId: machine.id }],
                    executionRecipe: {
                        ...recipe,
                        deploymentEnvironment: {
                            serverId,
                            projectSourceId: source.source.id,
                            environmentId: envId,
                            previewRole: 'preview_admission',
                        },
                    },
                }),
            });
            admissionJobIds.push(created.id);

            // Attach a pluginEvent trigger directly on job #1 to verify catalog revision advancement
            if (i === 1) {
                await db.automationTrigger.create({
                    data: {
                        id: randomUUID(),
                        automationId: created.id,
                        kind: 'pluginEvent',
                        enabled: true,
                        revision: 1,
                        eventPluginId: 'fixture.github',
                        eventLocalId: 'pull_request',
                        sourceSelectorId: 'src-w37c-1',
                        sourceContractVersion: 1,
                        observationTransport: 'checkpointedPull',
                        definitionEnvelope: '{}',
                    },
                });
            }
            if (i === 0) {
                const ordinary = await createAutomation({
                    accountId: owner.id,
                    input: AutomationDefinitionCreateRequestSchema.parse({
                        automationId: randomUUID(),
                        name: 'Ordinary unrelated job',
                        enabled: true,
                        triggers: [],
                        assignments: [{ machineId: machine.id }],
                        executionRecipe: {
                            ...recipe,
                            deploymentEnvironment: {
                                serverId,
                                projectSourceId: source.source.id,
                                environmentId: envId,
                            },
                        },
                    }),
                });
                ordinaryJobId = ordinary.id;
            }
        }

        // Verify schedule trigger starts with a non-null nextRunAt
        const scheduleBefore = await db.automationTrigger.findFirstOrThrow({
            where: { automationId: admissionJobIds[0]!, kind: 'schedule', deletedAt: null },
        });
        expect(scheduleBefore.nextRunAt).not.toBeNull();
        const catalogBefore = await db.automationEventCatalogState.findUnique({ where: { accountId: owner.id } });
        const emittedUpdates: Array<{ userId: string; payload: { seq: number; body: Record<string, unknown> } }> = [];
        const emitSpy = vi.spyOn(eventRouter, 'emitUpdate').mockImplementation((event) => {
            emittedUpdates.push(event as never);
        });

        let summary: TelemetrySummary;
        let previewMs = 0;
        try {
            const tPrev0 = performance.now();
            const measured = await captureSqlTelemetry(() =>
                inTx((tx) => retireDeploymentPreviewsForSourceReplacementInTx(tx, {
                    projectSourceId: source.source.id,
                })),
            );
            previewMs = performance.now() - tPrev0;
            summary = measured.summary!;
        } finally {
            emitSpy.mockRestore();
        }

        console.info('W37C_PREVIEW_RETIREMENT', JSON.stringify({
            n20: {
                sql: summary.sqlCount,
                orm: summary.ormCount,
                wallMs: Number(previewMs.toFixed(2)),
                automationSelect: countTableVerb(summary, 'SELECT', 'Automation'),
                assignmentSelect: countTableVerb(summary, 'SELECT', 'AutomationAssignment'),
                triggerSelect: countTableVerb(summary, 'SELECT', 'AutomationTrigger'),
                automationUpdate: countTableVerb(summary, 'UPDATE', 'Automation'),
                accountUpdate: countTableVerb(summary, 'UPDATE', 'Account'),
                accountChangeInsert: countTableVerb(summary, 'INSERT', 'AccountChange'),
            },
        }));

        // Correctness assertions
        expect(await db.automation.count({ where: { id: { in: admissionJobIds }, enabled: false } })).toBe(20);
        expect((await db.automation.findUniqueOrThrow({ where: { id: ordinaryJobId } })).enabled).toBe(true);

        const scheduleAfter = await db.automationTrigger.findFirstOrThrow({
            where: { id: scheduleBefore.id },
        });
        expect(scheduleAfter.nextRunAt).toBeNull();

        const catalogAfter = await db.automationEventCatalogState.findUniqueOrThrow({ where: { accountId: owner.id } });
        expect(catalogAfter.eventSourceDefinitionsRevision).toBe((catalogBefore?.eventSourceDefinitionsRevision ?? 0n) + 1n);

        const changeRows = await db.accountChange.findMany({
            where: { accountId: owner.id, kind: 'automation', entityId: { in: admissionJobIds } },
            select: { entityId: true, cursor: true },
        });
        expect(changeRows).toHaveLength(20);
        expect(new Set(changeRows.map((row) => row.cursor)).size).toBe(20);

        const upserts = emittedUpdates.filter((u) => u.userId === owner.id && u.payload.body.t === 'automation-upsert');
        expect(upserts).toHaveLength(20);
        const upsertByAutomation = new Map(upserts.map((u) => [u.payload.body.automationId as string, u]));
        for (const row of changeRows) {
            const emitted = upsertByAutomation.get(row.entityId);
            expect(emitted).toBeDefined();
            expect(emitted!.payload.seq).toBe(row.cursor);
            expect(emitted!.payload.body.enabled).toBe(false);
        }

        // O(1) SQL cost contracts: baseline at N=20 was 186 SQL / 103 ORM (40x Automation, 40x Assign, 40x Trigger, 20x Update, 20x Account)
        expect(summary.sqlCount).toBeLessThanOrEqual(24);
        expect(countTableVerb(summary, 'SELECT', 'Automation')).toBeLessThanOrEqual(2);
        expect(countTableVerb(summary, 'SELECT', 'AutomationAssignment')).toBe(0);
        expect(countTableVerb(summary, 'SELECT', 'AutomationTrigger')).toBeLessThanOrEqual(2);
        expect(countTableVerb(summary, 'UPDATE', 'Automation')).toBeLessThanOrEqual(2);
        expect(countTableVerb(summary, 'UPDATE', 'Account')).toBeLessThanOrEqual(2);

        // Single-template fine-grained hint preservation check
        const singleSource = await inTx((tx) => createProjectSourceInTx(tx, owner.id, {
            serverId,
            requestKey: randomUUID(),
            name: 'W37-C Single Template Source',
            audience: [],
            repository,
        }));
        if (!singleSource.ok) throw new Error(singleSource.error);
        const storedSingle = await createArtifact({
            actorUserId: owner.id,
            artifactId: randomUUID(),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Single' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({
                body: JSON.stringify(DeploymentEnvironmentContentV1Schema.parse({
                    name: 'Single',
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
                })),
            })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        });
        if (!storedSingle.ok) throw new Error(storedSingle.error);
        const singleEnv = await inTx((tx) => createDeploymentEnvironmentInTx(tx, owner.id, {
            serverId,
            projectSourceId: singleSource.source.id,
            protection: 'nonProduction',
            deployerMode: 'managers',
            controllerMachineId: machine.id,
            purpose: 'standard',
            requestKey: randomUUID(),
            contentArtifactId: storedSingle.artifact.id,
            contentHeaderVersion: 1,
            contentBodyVersion: 1,
        }));
        if (!singleEnv.ok) throw new Error(singleEnv.error);
        const singleRecipe = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/workspace/app', prompt: 'Single' });
        const singleJob = await createAutomation({
            accountId: owner.id,
            input: AutomationDefinitionCreateRequestSchema.parse({
                automationId: randomUUID(),
                name: 'Single template admission',
                enabled: true,
                triggers: [],
                assignments: [{ machineId: machine.id }],
                executionRecipe: {
                    ...singleRecipe,
                    deploymentEnvironment: {
                        serverId,
                        projectSourceId: singleSource.source.id,
                        environmentId: singleEnv.environmentId,
                        previewRole: 'preview_admission',
                    },
                },
            }),
        });
        await inTx((tx) => retireDeploymentPreviewsForSourceReplacementInTx(tx, { projectSourceId: singleSource.source.id }));
        const singleChange = await db.accountChange.findUniqueOrThrow({
            where: { accountId_kind_entityId: { accountId: owner.id, kind: 'automation', entityId: singleJob.id } },
        });
        expect(singleChange.hint).toEqual({ deploymentSavedCheckEnvironmentId: singleEnv.environmentId });
    }, 120_000);

    it('3. readLiveReferencedDeploymentIdsInTx traverses depth=25, diamonds, cycles, and >400 roots via portable WITH RECURSIVE in O(1) SQL', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx((tx) => createProjectSourceInTx(tx, owner.id, {
            serverId,
            requestKey: randomUUID(),
            name: 'W37-C Lineage Source',
            audience: [],
        }));
        if (!source.ok) throw new Error(source.error);

        const mkArtifact = async (storedKind: string) => {
            const art = await db.artifact.create({
                data: {
                    id: randomUUID(),
                    accountId: owner.id,
                    kind: storedKind,
                    headerVersion: 1,
                    bodyVersion: 1,
                    header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Lineage' })),
                    body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({})),
                    dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                },
            });
            return art.id;
        };

        const mkEnv = async (deletedAt: Date | null = null) => {
            const artId = await mkArtifact(DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1);
            const env = await db.deploymentEnvironment.create({
                data: {
                    projectSourceId: source.source.id,
                    createdByAccountId: owner.id,
                    protection: 'nonProduction',
                    purpose: 'standard',
                    deployerMode: 'managers',
                    deletedAt,
                    contentArtifactId: artId,
                    contentHeaderVersion: 1,
                    contentBodyVersion: 1,
                },
            });
            const linkArtId = await mkArtifact(DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1);
            const link = await db.deploymentTargetLink.create({
                data: {
                    environmentId: env.id,
                    createdByAccountId: owner.id,
                    role: 'runtime',
                    sourceKind: 'host',
                    hostTargetId: 'own-server',
                    targetKind: 'ownServer',
                    state: 'configured',
                    contentArtifactId: linkArtId,
                    contentHeaderVersion: 1,
                    contentBodyVersion: 1,
                },
            });
            return { envId: env.id, linkId: link.id };
        };

        const envA = await mkEnv(null);
        const envLiveB = await mkEnv(null);
        const envDeletedC = await mkEnv(new Date());
        const receiptArtId = await mkArtifact(DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1);

        const mkDep = async (
            target: { envId: string; linkId: string },
            edges: { promotedFromDeploymentId?: string; rollbackOfDeploymentId?: string } = {},
        ) => {
            const dep = await db.deployment.create({
                data: {
                    id: randomUUID(),
                    environmentId: target.envId,
                    targetLinkId: target.linkId,
                    operation: edges.rollbackOfDeploymentId ? 'rollback' : edges.promotedFromDeploymentId ? 'promote' : 'deploy',
                    state: 'succeeded',
                    requestKey: randomUUID(),
                    actionOperationId: randomUUID(),
                    contentArtifactId: receiptArtId,
                    contentHeaderVersion: 1,
                    contentBodyVersion: 1,
                    promotedFromDeploymentId: edges.promotedFromDeploymentId ?? null,
                    rollbackOfDeploymentId: edges.rollbackOfDeploymentId ?? null,
                },
            });
            return dep.id;
        };

        // Empty input: 0 SQL
        const emptyRun = await captureSqlTelemetry(() =>
            inTx((tx) => readLiveReferencedDeploymentIdsInTx(tx, envA.envId, [])),
        );
        expect([...emptyRun.result]).toEqual([]);
        expect(emptyRun.summary!.ormCount).toBe(0);

        // Depth 5 chain vs Depth 25 chain (alternating promote & rollback hops -> live envLiveB)
        const buildChain = async (depth: number, leafEnv: { envId: string; linkId: string }) => {
            const rootId = await mkDep(envA);
            let prevId = rootId;
            for (let hop = 1; hop <= depth; hop += 1) {
                const target = hop === depth ? leafEnv : envA;
                prevId = await mkDep(
                    target,
                    hop % 2 === 1 ? { promotedFromDeploymentId: prevId } : { rollbackOfDeploymentId: prevId },
                );
            }
            return rootId;
        };

        const rootDepth5 = await buildChain(5, envLiveB);
        const rootDepth25Live = await buildChain(25, envLiveB);
        const rootDepth25Deleted = await buildChain(25, envDeletedC);
        const rootDepth10SelfOnly = await buildChain(10, envA);

        const tD5 = performance.now();
        const runDepth5 = await captureSqlTelemetry(() =>
            inTx((tx) => readLiveReferencedDeploymentIdsInTx(tx, envA.envId, [rootDepth5])),
        );
        const d5Ms = performance.now() - tD5;
        const tD25 = performance.now();
        const runDepth25 = await captureSqlTelemetry(() =>
            inTx((tx) => readLiveReferencedDeploymentIdsInTx(tx, envA.envId, [
                rootDepth25Live,
                rootDepth25Deleted,
                rootDepth10SelfOnly,
            ])),
        );
        const d25Ms = performance.now() - tD25;

        expect([...runDepth5.result]).toEqual([rootDepth5]);
        expect([...runDepth25.result]).toEqual([rootDepth25Live]);

        console.info('W37C_LIVE_REFERENCES', JSON.stringify({
            depth5: { sql: runDepth5.summary!.sqlCount, orm: runDepth5.summary!.ormCount, wallMs: Number(d5Ms.toFixed(2)) },
            depth25: { sql: runDepth25.summary!.sqlCount, orm: runDepth25.summary!.ormCount, wallMs: Number(d25Ms.toFixed(2)) },
        }));

        // O(1) depth cost contract: baseline at depth 25 was 52 SQL / 25 ORM (2 SQL/hop)
        expect(runDepth25.summary!.sqlCount).toBeLessThanOrEqual(4);
        expect(runDepth25.summary!.ormCount).toBeLessThanOrEqual(1);
        expect(runDepth25.summary!.sqlCount).toBe(runDepth5.summary!.sqlCount);

        // Chained selected roots (s1 -> s2 -> liveLeaf) returns BOTH s1 and s2
        const s1 = await mkDep(envA);
        const s2 = await mkDep(envA, { promotedFromDeploymentId: s1 });
        await mkDep(envLiveB, { rollbackOfDeploymentId: s2 });
        const chainedRes = await inTx((tx) => readLiveReferencedDeploymentIdsInTx(tx, envA.envId, [s1, s2]));
        expect([...chainedRes].sort()).toEqual([s1, s2].sort());

        // Diamond DAG (root -> b1, root -> b2, merge has BOTH promotedFrom=b1 & rollbackOf=b2 -> liveLeaf)
        const dRoot = await mkDep(envA);
        const dB1 = await mkDep(envA, { promotedFromDeploymentId: dRoot });
        const dB2 = await mkDep(envA, { rollbackOfDeploymentId: dRoot });
        const dMerge = await mkDep(envA, { promotedFromDeploymentId: dB1, rollbackOfDeploymentId: dB2 });
        await mkDep(envLiveB, { promotedFromDeploymentId: dMerge });
        const diamondRes = await inTx((tx) => readLiveReferencedDeploymentIdsInTx(tx, envA.envId, [dRoot]));
        expect([...diamondRes]).toEqual([dRoot]);

        // Cycle safety: synthetic 2-node cycle in envA terminates cleanly with empty set
        const cyc1 = await mkDep(envA);
        const cyc2 = await mkDep(envA, { promotedFromDeploymentId: cyc1 });
        await db.deployment.update({ where: { id: cyc1 }, data: { rollbackOfDeploymentId: cyc2 } });
        const cycleRes = await inTx((tx) => readLiveReferencedDeploymentIdsInTx(tx, envA.envId, [cyc1]));
        expect([...cycleRes]).toEqual([]);

        // >400 roots chunking (450 roots, live references at first and last indices, zero P2029)
        const bulkRoots: string[] = [];
        for (let i = 0; i < 450; i += 1) {
            bulkRoots.push(randomUUID());
        }
        await db.deployment.createMany({
            data: bulkRoots.map((id) => ({
                id,
                environmentId: envA.envId,
                targetLinkId: envA.linkId,
                operation: 'deploy',
                state: 'succeeded',
                requestKey: randomUUID(),
                actionOperationId: randomUUID(),
                contentArtifactId: receiptArtId,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            })),
        });
        await mkDep(envLiveB, { promotedFromDeploymentId: bulkRoots[0]! });
        await mkDep(envLiveB, { rollbackOfDeploymentId: bulkRoots[449]! });
        const bulkRun = await captureSqlTelemetry(() =>
            inTx((tx) => readLiveReferencedDeploymentIdsInTx(tx, envA.envId, bulkRoots)),
        );
        expect([...bulkRun.result].sort()).toEqual([bulkRoots[0]!, bulkRoots[449]!].sort());
        expect(bulkRun.summary!.ormCount).toBeLessThanOrEqual(2);
    }, 120_000);
});
