import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { installationXWingPublicKeyFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { resolveDeploymentEnvironmentAdmissionInTx } from './deploymentAdmission';
import { afterAll, assert, beforeAll, describe, expect, it, vi } from 'vitest';
import * as privacyKit from 'privacy-kit';
import tweetnacl from 'tweetnacl';
import {
  CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
  DeploymentReceiptGetResultV1Schema,
  DeploymentTargetLinkResultV1Schema,
  computeContentPublicKeyFingerprint,
  computeExternalActionRequestEnvelopeDigestV1,
  encodeExternalActionResolvedTargetV1,
  encodePlainMachineStoredContent,
  MACHINE_PLAIN_DATA_KEY_MARKER,
  openEncryptedDataKeyEnvelopeV1,
  openSessionDataKeyBundleV0,
  sealEncryptedDataKeyEnvelopeV1,
  sealPublicShareDataKeyV1,
  sealSessionDataKeyBundleV0,
} from '@happier-dev/protocol';
import {
    bindExternalActionExecutionAuthorizationHttpPathV1,
    ExternalActionExecutionAuthorizationV1Schema,
    EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
    EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
    EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
} from '@happier-dev/protocol/actions/externalActionApi';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import type { ArtifactAccessActionIdV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { projectDeploymentReadAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentReadAdmissionV1';
import { createDeploymentApprovalScopeResolverV1 } from '@happier-dev/protocol/deployments/deploymentApprovalScopeV1';
import { prepareOwedArtifactRecipientKeysV1, runArtifactRecipientKeyPreparationV1 } from '@happier-dev/protocol/artifacts/artifactRecipientKeyPreparationV1';
import {
    DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
    DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1,
    DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1,
} from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import {
    DATABASE_STATEMENT_RUN_ACTION_ID_V1, DATABASE_STATS_ENABLE_ACTION_ID_V1,
    DATABASE_TARGETS_LIST_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { auth } from '@/app/auth/auth';
import {
    resolveExternalActionExecutionMachineAdmissionInTx,
    verifyExternalActionDomainExecutionRequest,
} from '@/app/auth/externalActionExecutionAuthorization';
import { readDeploymentReadAuthorizationInTx } from './deploymentReadAuthorization';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { registerArtifactSignedInLinkRoutes } from '@/app/api/routes/share/registerArtifactSignedInLinkRoutes';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import {
    listDeploymentEnvironmentsInTx,
    listDeploymentReceiptsInTx,
    readDeploymentEnvironmentInTx,
    readDeploymentReceiptInTx,
} from './deploymentReadService';
import { readCompleteTeardownTargetLinkIdsInTx } from './deploymentDispositionService';
import { loadDeploymentEnvironmentForReadInTx } from './deploymentEnvironmentService';
import { projectDeploymentTargetHeader } from './deploymentTargetLinkService';
import * as artifactAccessService from '@/app/artifacts/artifactAccessService';

describe('Q020 standalone Link View grant admission & carryover across Unlink -> Link and Move (real SQLite)', () => {
    const serverId = `srv_${'e'.repeat(32)}`;
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-q020-link-grant-',
            initEncrypt: true,
            initAuth: true,
            env: { HAPPIER_FEATURE_TEAMS__ENABLED: '1', HAPPIER_SERVER_IDENTITY_ID: serverId },
        });
    }, 180_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    const protocolHeaders = { 'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) };

    async function e2eeAccount() {
        const content = tweetnacl.box.keyPair();
        const account = await db.account.create({
            data: { ...createSignedAccountContentBinding(content.publicKey), encryptionMode: 'e2ee' },
        });
        return { id: account.id, tokenEpoch: account.tokenEpoch, secretKey: content.secretKey, publicKey: content.publicKey };
    }

    async function createEnrolledGuest() {
        const { accountId, tokenEpoch, currentRecipient } = await createRotatedE2eeAccount();
        return { id: accountId, tokenEpoch, currentRecipient };
    }

    type App = Parameters<Parameters<typeof withAuthenticatedTestApp>[1]>[0];

    function createWake(app: App, owner: Readonly<{ id: string; secretKey: Uint8Array }>) {
        const request = async (method: 'GET' | 'POST', url: string, payload?: object) => {
            const response = await app.inject({
                method,
                url,
                headers: { 'x-test-user-id': owner.id, ...protocolHeaders },
                ...(payload ? { payload } : {}),
            });
            if (response.statusCode !== 200) throw Object.assign(new Error(response.body), { status: response.statusCode });
            return response.json();
        };
        return () => prepareOwedArtifactRecipientKeysV1({
            homeId: serverId,
            randomBytes: tweetnacl.randomBytes,
            actor: { accountId: owner.id }, readAdmission: () => ({ admits: () => true, contentPurpose: 'artifact', privateDetails: true }),
            readOwedPage: cursor => request('GET', `/v1/artifacts/access/recipients/owed${cursor === null ? '' : `?cursor=${encodeURIComponent(cursor)}`}`),
            openKeys: async census => {
                const dataKey = census.dataEncryptionKey ? openEncryptedDataKeyEnvelopeV1({
                    envelope: privacyKit.decodeBase64(census.dataEncryptionKey),
                    recipientSecretKeyOrSeed: owner.secretKey,
                }) : null;
                return dataKey ? { dataKey, provenanceDataKey: null } : null;
            },
            commit: input => request('POST', `/v1/artifacts/${input.artifactId}/access/key-envelopes`, input),
        });
    }

    async function createDeploymentArtifact(
        owner: Readonly<{ id: string; publicKey: Uint8Array }>,
        teamId: string,
        kind: string,
        storedKind: string,
        label: string,
        explicitId?: string,
    ) {
        const dataKey = tweetnacl.randomBytes(32);
        const document = { v: 1, kind, label };
        const header = await sealSessionDataKeyBundleV0({ v: 1, kind }, dataKey);
        const body = await sealSessionDataKeyBundleV0(document, dataKey);
        const artifact = await db.artifact.create({
            data: {
                id: explicitId ?? crypto.randomUUID(),
                accountId: owner.id,
                kind: storedKind,
                header: new Uint8Array(header),
                body: new Uint8Array(body),
                dataEncryptionKey: new Uint8Array(sealEncryptedDataKeyEnvelopeV1({
                    purpose: 'artifact', suite: 'legacy',
                    dataKey,
                    recipientPublicKey: owner.publicKey,
                    randomBytes: tweetnacl.randomBytes,
                })),
                headerVersion: 1,
                bodyVersion: 1,
            },
        });
        await db.artifactGrant.create({
            data: {
                principalKind: 'team',
                artifactId: artifact.id,
                teamId,
                accessLevel: 'admin',
                createdByAccountId: owner.id,
            },
        });
        return {
            id: artifact.id,
            dataKey,
            document,
            ref: { contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 },
        };
    }

    async function createMachine(ownerId: string, installationId: string, shareWithTeamId?: string) {
        const machineId = `machine-${crypto.randomUUID()}`;
        const keyPair = installationKeyPairFixture();
        await db.machine.create({
            data: {
                id: machineId,
                accountId: ownerId,
                metadata: 'meta',
                installationId,
                installationMlDsa65PublicKey: privacyKit.encodeBase64(keyPair.publicKey),
                installationXWingPublicKey: installationXWingPublicKeyFixture(keyPair.publicKey),
                active: true,
                lastActiveAt: new Date(),
            },
        });
        if (shareWithTeamId) {
            await db.machineGrant.create({
                data: {
                    machineId,
                    principalKind: 'team',
                    teamId: shareWithTeamId,
                    accessLevel: 'admin',
                    createdByAccountId: ownerId,
                },
            });
        }
        return { id: machineId, installationId, signingSecretKey: keyPair.secretKey };
    }

    it('admits database target discovery for a Project Source viewer on the Environment controller', async () => {
        const owner = await e2eeAccount();
        const viewer = await e2eeAccount();
        const otherAccount = await e2eeAccount();
        const team = await db.team.create({ data: { name: 'DBW Source discovery fixture' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const controller = await createMachine(owner.id, `inst-${crypto.randomUUID()}`);
        const unrelatedMachine = await createMachine(owner.id, `inst-${crypto.randomUUID()}`);
        const source = await db.projectSource.create({
            data: {
                name: 'dbw-source-viewer', owner: { kind: 'account', accountId: owner.id }, attachments: [],
                audience: [{ principal: { kind: 'account', accountId: viewer.id }, level: 'view' }],
                revision: 1, createdByAccountId: owner.id,
            },
        });
        const content = await createDeploymentArtifact(owner, team.id, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
            DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, 'source-viewer');
        const managedLinkContent = await createDeploymentArtifact(owner, team.id, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1,
            DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, 'managed-database');
        const environment = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: source.id, createdByAccountId: owner.id, controllerMachineId: controller.id,
                protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', ...content.ref,
            },
        });
        const managedLink = await db.deploymentTargetLink.create({
            data: {
                environmentId: environment.id, role: 'data', sourceKind: 'plugin', pluginId: 'happier.supabase',
                contributionLocalId: 'database', targetKind: 'managed', state: 'deployed',
                createdByAccountId: owner.id, ...managedLinkContent.ref,
            },
        });
        const input = {
            action: parseQualifiedPluginActionId(DATABASE_TARGETS_LIST_ACTION_ID_V1)!,
            input: {
                scope: { kind: 'environment', environment: { serverId, projectSourceId: source.id, environmentId: environment.id },
                    selection: { kind: 'managed_link', targetLinkId: managedLink.id } },
            },
        };
        const actionId = ACTION_INVOKE_ACTION_ID_V1;
        const tokenFor = (accountId: string) => auth.createToken(accountId, undefined, {
            signIn: { none: 'source-viewer-database-discovery' }, kind: 'account', authority: 'present_user',
        });
        const [ownerToken, viewerToken, otherAccountToken] = await Promise.all([
            tokenFor(owner.id), tokenFor(viewer.id), tokenFor(otherAccount.id),
        ]);
        await withAuthenticatedTestApp(app => { registerExternalActionRoutes(app); }, async app => {
            const mint = (account: Readonly<{ id: string; tokenEpoch: number }>, token: string, machineId: string,
                operands = input) => {
                const envelope = sealExternalActionRequestV2({
                    binding: {
                        serverIdentityId: serverId, accountId: account.id, actionId, requestId: crypto.randomUUID(),
                        authentication: { kind: 'account', tokenEpoch: account.tokenEpoch },
                        target: { kind: 'machine', machineId },
                    },
                    input: operands, writePolicy: 'invocation', projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                    material: { type: 'dataKey', machineKey: tweetnacl.randomBytes(32) }, randomBytes: tweetnacl.randomBytes,
                });
                return app.inject({
                    method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
                    headers: { authorization: `Bearer ${token}`, ...protocolHeaders },
                    payload: { v: 1, machineId, envelope },
                });
            };
            const ownerAdmission = await mint(owner, ownerToken, controller.id);
            expect(ownerAdmission.statusCode, ownerAdmission.statusCode === 200 ? undefined : ownerAdmission.body).toBe(200);
            const otherAccountRefusal = await mint(otherAccount, otherAccountToken, controller.id);
            expect(otherAccountRefusal.json()).toMatchObject({ code: 'target_unavailable' });
            const unrelatedMachineRefusal = await mint(viewer, viewerToken, unrelatedMachine.id);
            expect(unrelatedMachineRefusal.json()).toMatchObject({ code: 'target_unavailable' });
            const wrongSourceRefusal = await mint(viewer, viewerToken, controller.id, {
                ...input, input: { scope: { ...input.input.scope,
                    environment: { ...input.input.scope.environment, projectSourceId: crypto.randomUUID() },
                } },
            });
            expect(wrongSourceRefusal.json()).toMatchObject({ code: 'target_unavailable' });

            const viewerAdmission = await mint(viewer, viewerToken, controller.id);
            expect(viewerAdmission.statusCode, viewerAdmission.statusCode === 200 ? undefined : viewerAdmission.body).toBe(200);
            expect(ExternalActionExecutionAuthorizationV1Schema.parse(viewerAdmission.json())).toMatchObject({
                installationRecipient: { installationMlDsa65PublicKey: expect.any(String), installationXWingPublicKey: expect.any(String) },
                binding: {
                    accountId: viewer.id, custodianAccountId: owner.id, machineId: controller.id,
                    installationId: controller.installationId,
                    deploymentReadAdmission: projectDeploymentReadAdmissionV1(actionId, input),
                },
            });

            await db.projectSource.update({ where: { id: source.id }, data: { audience: [], revision: 2 } });
            const afterWithdrawal = await mint(viewer, viewerToken, controller.id);
            expect(afterWithdrawal.json()).toMatchObject({ code: 'target_unavailable' });
        }, { authentication: 'real' });
    });

    it('admits a standalone Link View grant without Project Source audience or Machine share, while refusing writes and sibling Links', async () => {
        const owner = await e2eeAccount();
        const guest = await createEnrolledGuest();
        const outsider = await e2eeAccount();

        // Owner's team owns the Project Source; Guest is NOT a member of this team and has NO Project Source grant
        // and NO Machine share. Guest is only in a separate group that receives a Link View grant.
        const ownerTeam = await db.team.create({ data: { name: 'DBW Owners' } });
        await db.teamMembership.create({ data: { teamId: ownerTeam.id, accountId: owner.id, role: 'owner' } });

        const guestTeam = await db.team.create({ data: { name: 'DBW Guests Team' } });
        await db.teamMembership.createMany({
            data: [
                { teamId: guestTeam.id, accountId: owner.id, role: 'owner' },
                { teamId: guestTeam.id, accountId: guest.id, role: 'member' },
            ],
        });
        const guestGroup = await db.teamGroup.create({
            data: { teamId: guestTeam.id, name: storedPlainPrivateLabel('DBW Guests') },
        });
        const guestMembership = await db.teamMembership.findUniqueOrThrow({
            where: { teamId_accountId: { teamId: guestTeam.id, accountId: guest.id } },
        });
        await db.teamGroupMembership.create({ data: { teamId: guestTeam.id, teamGroupId: guestGroup.id, teamMembershipId: guestMembership.id } });

        const machine = await createMachine(owner.id, `inst-${crypto.randomUUID()}`);
        const sourceId = crypto.randomUUID();
        await db.projectSource.create({
            data: {
                id: sourceId,
                name: 'dbw-project',
                owner: { kind: 'team', teamId: ownerTeam.id },
                attachments: [],
                audience: [],
                revision: 1,
                createdByAccountId: owner.id,
            },
        });

        // Primary Environment with Link A (runtime, granted to guest) and sibling Link B (data, NOT granted).
        const envContent = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, 'primary-env');
        const linkAContent = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, 'link-a');
        const linkBContent = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, 'link-b');
        const receiptAContent = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, 'receipt-a');
        const receiptBContent = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, 'receipt-b');

        const buildMachine = await createMachine(owner.id, `inst-build-${crypto.randomUUID()}`);
        const revokedVictimMachine = await createMachine(owner.id, `inst-revoked-${crypto.randomUUID()}`);
        await db.machine.update({ where: { id: revokedVictimMachine.id }, data: { revokedAt: new Date() } });

        const environment = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: sourceId,
                createdByAccountId: owner.id,
                controllerMachineId: machine.id,
                buildMachineId: buildMachine.id,
                telemetryMachineId: buildMachine.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'chosen',
                dataEditorMode: 'chosen',
                dataAgentAccess: 'read',
                principals: {
                    create: [
                        { purpose: 'deploy', principalKind: 'account', principalId: owner.id, createdByAccountId: owner.id },
                        { purpose: 'dataEdit', principalKind: 'account', principalId: owner.id, createdByAccountId: owner.id },
                    ],
                },
                ...envContent.ref,
            },
        });
        const linkA = await db.deploymentTargetLink.create({
            data: {
                environmentId: environment.id,
                role: 'runtime',
                sourceKind: 'host',
                hostTargetId: 'own-server',
                targetKind: 'ownServer',
                state: 'deployed',
                createdByAccountId: owner.id,
                ...linkAContent.ref,
                machines: { create: [{ machineId: machine.id, installationId: machine.installationId, position: 0, state: 'active' }] },
            },
        });
        const linkB = await db.deploymentTargetLink.create({
            data: {
                environmentId: environment.id,
                role: 'data',
                sourceKind: 'plugin',
                pluginId: 'happier.neon',
                contributionLocalId: 'database',
                targetKind: 'managed',
                state: 'deployed',
                createdByAccountId: owner.id,
                ...linkBContent.ref,
            },
        });
        const receiptA = await db.deployment.create({
            data: {
                environmentId: environment.id,
                targetLinkId: linkA.id,
                operation: 'deploy',
                state: 'succeeded',
                requestKey: crypto.randomUUID(),
                requestedByAccountId: owner.id,
                actionOperationId: crypto.randomUUID(),
                ...receiptAContent.ref,
            },
        });
        const receiptB = await db.deployment.create({
            data: {
                environmentId: environment.id,
                targetLinkId: linkB.id,
                operation: 'deploy',
                state: 'succeeded',
                requestKey: crypto.randomUUID(),
                requestedByAccountId: owner.id,
                actionOperationId: crypto.randomUUID(),
                ...receiptBContent.ref,
            },
        });
        await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: linkA.id } });
        await db.deploymentTargetLink.update({ where: { id: linkA.id }, data: { activeDeploymentId: receiptA.id } });

        // Sibling Environment in the same Project (NO grant for Guest).
        const siblingEnvContent = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, 'sibling-env');
        const siblingEnv = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: sourceId,
                createdByAccountId: owner.id,
                controllerMachineId: machine.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'managers',
                ...siblingEnvContent.ref,
            },
        });

        // Grant ONLY Link A `view` to DBW Guests group.
        await db.artifactGrant.create({
            data: {
                principalKind: 'group',
                artifactId: linkAContent.id,
                teamGroupId: guestGroup.id,
                accessLevel: 'view',
                createdByAccountId: owner.id,
            },
        });

        await withAuthenticatedTestApp(app => {
            artifactsRoutes(app);
            registerDeploymentRoutes(app);
        }, async app => {
            // Q020 M1: Wake repair seals E2EE keys for Guest on Link A and Receipt A ONLY — NEVER on Environment, Sibling Link B, or Sibling Env.
            await createWake(app, owner)();

            const readArtifact = (artifactId: string, accountId: string) =>
                app.inject({ method: 'GET', url: `/v1/artifacts/${artifactId}`, headers: { 'x-test-user-id': accountId, ...protocolHeaders } });

            const kem = await loadXWingDraft11();
            for (const item of [linkAContent, receiptAContent]) {
                const res = await readArtifact(item.id, guest.id);
                expect(res.statusCode, `${item.document.label}: ${res.body}`).toBe(200);
                const dataKey = openEncryptedDataKeyEnvelopeV1({
                    envelope: privacyKit.decodeBase64(res.json().dataEncryptionKey),
                    recipient: guest.currentRecipient,
                    purpose: 'artifact',
                    kem,
                });
                assert(dataKey);
                expect(await openSessionDataKeyBundleV0(privacyKit.decodeBase64(res.json().body), dataKey))
                    .toEqual({ status: 'authenticated', value: item.document });
            }
            expect((await readArtifact(envContent.id, guest.id)).statusCode).toBe(404);
            expect((await readArtifact(linkBContent.id, guest.id)).statusCode).toBe(404);
            expect((await readArtifact(receiptBContent.id, guest.id)).statusCode).toBe(404);
            expect((await readArtifact(siblingEnvContent.id, guest.id)).statusCode).toBe(404);

            // Environment read succeeds for Guest, read-only capabilities, ONLY Link A visible (Sibling Link B hidden),
            // and Environment-wide / ungranted-Link metadata redacted (MEDIUM #3).
            // DS-02: loadDeploymentEnvironmentForReadInTx executes exactly 1 deploymentEnvironment.findUnique on a Link-only Guest read.
            const guestLoadCount = await inTx(async tx => {
                let findUniqueCalls = 0;
                const origFindUnique = tx.deploymentEnvironment.findUnique.bind(tx.deploymentEnvironment);
                const countedTx = new Proxy(tx, {
                    get(target, prop, receiver) {
                        if (prop === 'deploymentEnvironment') {
                            return new Proxy(target.deploymentEnvironment, {
                                get(modelTarget, modelProp, modelReceiver) {
                                    if (modelProp === 'findUnique') {
                                        return (...args: Parameters<typeof origFindUnique>) => {
                                            findUniqueCalls += 1;
                                            return origFindUnique(...args);
                                        };
                                    }
                                    return Reflect.get(modelTarget, modelProp, modelReceiver);
                                },
                            });
                        }
                        return Reflect.get(target, prop, receiver);
                    },
                });
                const loaded = await loadDeploymentEnvironmentForReadInTx(countedTx, guest.id, serverId, environment.id, {}, {
                    linkGrant: { kind: 'environment' },
                });
                assert(loaded.ok && loaded.linkGrantOnly);
                return findUniqueCalls;
            });
            expect(guestLoadCount).toBe(1);

            const envRead = await inTx(tx => readDeploymentEnvironmentInTx(tx, guest.id, { serverId, environmentId: environment.id }));
            assert(envRead.ok);
            expect(envRead.environment.capabilities).toMatchObject({
                read: true,
                deploy: false,
                editData: false,
                manage: false,
                manageTargets: false,
                delete: false,
            });
            expect(envRead.targetLinks.map(l => l.id)).toEqual([linkA.id]);
            expect(envRead.environment.deployerPrincipals).toEqual([]);
            expect(envRead.environment.dataEditors).toEqual([]);
            // The running app is shared, so its issues can be read where they are collected.
            expect(envRead.environment.telemetryMachineId).toBe(buildMachine.id);
            expect(envRead.environment.buildMachineId).toBeUndefined();
            expect(envRead.environment.ingress).toBeUndefined();
            expect(envRead.controller).toBeUndefined();
            expect(envRead.secretScope).toBeUndefined();
            expect(envRead.runtimeReinstall).toBeUndefined();
            expect(envRead.savedSecretRevisions).toBeUndefined();
            expect(envRead.pendingDeploy).toBeUndefined();

            // Sibling Environment read refused for Guest.
            const siblingEnvRead = await inTx(tx => readDeploymentEnvironmentInTx(tx, guest.id, { serverId, environmentId: siblingEnv.id }));
            expect(siblingEnvRead.ok).toBe(false);

            // Receipt read & list: Link A succeeds, Sibling Link B refused/hidden.
            const receiptRead = await inTx(tx => readDeploymentReceiptInTx(tx, guest.id, { serverId, environmentId: environment.id, deploymentId: receiptA.id }));
            expect(receiptRead).toMatchObject({ ok: true, deployment: { id: receiptA.id }, cancellable: false });
            const siblingReceiptRead = await inTx(tx => readDeploymentReceiptInTx(tx, guest.id, { serverId, environmentId: environment.id, deploymentId: receiptB.id }));
            expect(siblingReceiptRead.ok).toBe(false);
            const receiptList = await inTx(tx => listDeploymentReceiptsInTx(tx, guest.id, { serverId, environmentId: environment.id }));
            assert(receiptList.ok);
            expect(receiptList.items.map(item => item.id)).toEqual([receiptA.id]);

            // Environment inventory list: Guest sees ONLY Primary Environment (and NOT Sibling Environment).
            const envList = await inTx(tx => listDeploymentEnvironmentsInTx(tx, guest.id, { serverId }));
            assert(envList.ok);
            expect(envList.items.map(item => item.id)).toEqual([environment.id]);
            expect(envList.runtimeTargetLinks.map(item => item.id)).toEqual([linkA.id]);

            // Carrier & mint admission WITHOUT Machine share:
            const statementAction = parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1)!;
            const listAction = parseQualifiedPluginActionId(DATABASE_TARGETS_LIST_ACTION_ID_V1)!;
            const target = { kind: 'machine' as const, machineId: machine.id };
            const linkADbTarget = {
                kind: 'deployment_service' as const,
                environment: { serverId, projectSourceId: sourceId, environmentId: environment.id },
                deploymentId: receiptA.id,
                targetLinkId: linkA.id,
                serviceId: 'postgres',
                database: 'app',
            };
            const linkBDbTarget = {
                kind: 'managed_deployment' as const,
                environment: { serverId, projectSourceId: sourceId, environmentId: environment.id },
                targetLinkId: linkB.id,
                contribution: { pluginId: 'happier.neon', contributionId: 'database' },
                platformProjectId: 'proj',
                branchId: 'main',
                database: 'app',
            };

            // Standalone Machine-local database target MUST STILL be refused for Guest without Machine Manage.
            const manualCarrier = await inTx(tx => resolveExternalActionExecutionMachineAdmissionInTx(tx, {
                actorAccountId: guest.id,
                machineId: machine.id,
                actionId: 'action.invoke',
                envelope: {
                    v: 1,
                    requestId: crypto.randomUUID(),
                    target,
                    input: { action: statementAction, input: { operation: 'statement.run', mode: 'read', target: { kind: 'manual', associationId: 'local-db' }, statement: { sql: 'SELECT 1', parameters: [] } } },
                },
                authentication: { authenticationAuthority: 'present_user' },
            }));
            expect(manualCarrier).toEqual({ kind: 'denied', code: 'access_denied' });

            const readInput = { action: statementAction, input: { operation: 'statement.run', mode: 'read', target: linkADbTarget, statement: { sql: 'SELECT 1', parameters: [] } } };
            // HIGH #1: Zero cross-account Machine existence/availability/capability oracle.
            // A stranger probing nonexistent, revoked/unavailable, and available victim Machines gets the exact same denial.
            const probeCarrier = (actorAccountId: string, machineId: string) =>
                inTx(tx => resolveExternalActionExecutionMachineAdmissionInTx(tx, {
                    actorAccountId,
                    machineId,
                    actionId: 'action.invoke',
                    envelope: { v: 1, requestId: crypto.randomUUID(), target: { kind: 'machine', machineId }, input: readInput },
                    authentication: { authenticationAuthority: 'present_user' },
                }));
            const probeNonexistent = await probeCarrier(outsider.id, `machine-missing-${crypto.randomUUID()}`);
            const probeRevoked = await probeCarrier(outsider.id, revokedVictimMachine.id);
            const probeAvailable = await probeCarrier(outsider.id, machine.id);
            expect(probeNonexistent).toEqual({ kind: 'denied', code: 'access_denied' });
            expect(probeRevoked).toEqual(probeNonexistent);
            expect(probeAvailable).toEqual(probeNonexistent);
            // Guest with Link A grant probing a Machine that is NOT Link A's carrier also gets the exact same denial.
            expect(await probeCarrier(guest.id, buildMachine.id)).toEqual(probeNonexistent);
            expect(await probeCarrier(guest.id, revokedVictimMachine.id)).toEqual(probeNonexistent);

            // Environment database READ on Link A: carrier admitted AND mint succeeds!
            const readEnvelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input: readInput };
            const guestDbCarrier = await inTx(tx => resolveExternalActionExecutionMachineAdmissionInTx(tx, {
                actorAccountId: guest.id,
                machineId: machine.id,
                actionId: 'action.invoke',
                envelope: readEnvelope,
                authentication: { authenticationAuthority: 'present_user' },
            }));
            expect(guestDbCarrier).toMatchObject({ kind: 'admitted', role: 'use', actorAccountId: guest.id, machineId: machine.id });

            const mintedRead = await auth.mintExternalActionExecutionAuthorization({
                accountId: guest.id,
                serverIdentityId: serverId,
                authentication: { kind: 'account', tokenEpoch: guest.tokenEpoch },
                actionId: 'action.invoke',
                machineId: machine.id,
                target,
                requestId: readEnvelope.requestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(readEnvelope),
                deploymentReadAdmission: projectDeploymentReadAdmissionV1('action.invoke', readInput),
            });
            expect(mintedRead.binding.deploymentDatabaseAccess?.summary).toEqual({
                canRead: true,
                canWrite: false,
                reason: 'database_not_an_editor',
            });

            // Q020 M1: readDeploymentReadAuthorizationInTx succeeds for Link A WITHOUT envContent.id in artifactIds,
            // and Guest's signed projection CANNOT fetch envContent.id via deploymentChildArtifactRead (data query OR native read).
            const readAuth = await inTx(tx => readDeploymentReadAuthorizationInTx(
                tx,
                mintedRead.binding,
                mintedRead.binding.deploymentReadAdmission!,
                { authenticationAuthority: 'present_user' },
            ));
            assert(readAuth && readAuth.ok);
            expect(readAuth.artifactIds).not.toContain(envContent.id);
            expect(readAuth.artifactIds).toContain(linkAContent.id);
            expect(readAuth.artifactIds).toContain(receiptAContent.id);

            const verifySignedArtifactGet = (
                minted: typeof mintedRead,
                artifactId: string,
                effectActionId = minted.binding.actionId,
            ) => {
                const method = 'GET';
                const path = `/v1/artifacts/${artifactId}`;
                const machineSignature = signExternalActionMachineRequestV1({
                    authorizationToken: minted.token,
                    effectActionId,
                    target: minted.binding.target,
                    installationId: minted.binding.installationId,
                    requestId: minted.binding.requestId,
                    method,
                    path,
                    privateKey: machine.signingSecretKey,
                });
                return verifyExternalActionDomainExecutionRequest({
                    authorizationToken: minted.token,
                    effectActionId,
                    encodedTarget: encodeExternalActionResolvedTargetV1(minted.binding.target),
                    machineSignature,
                    method,
                    path,
                    body: undefined,
                });
            };
            expect(await verifySignedArtifactGet(mintedRead, envContent.id)).toBeNull();
            expect((await verifySignedArtifactGet(mintedRead, linkAContent.id))?.deploymentChildArtifactRead).toMatchObject({
                content: { contentArtifactId: linkAContent.id },
                requesterAccountId: guest.id,
            });
            expect((await verifySignedArtifactGet(mintedRead, receiptAContent.id))?.deploymentChildArtifactRead).toMatchObject({
                content: { contentArtifactId: receiptAContent.id },
                requesterAccountId: guest.id,
            });
            // A valid Console read token for Link A cannot open the sibling Link's content or receipt.
            expect(await verifySignedArtifactGet(mintedRead, linkBContent.id)).toBeNull();
            expect(await verifySignedArtifactGet(mintedRead, receiptBContent.id)).toBeNull();

            // Same refusal for native read (`deployments.logs.read` / `readDeploymentNativeReadHttpPurpose`).
            const logsInput = { kind: 'runtime' as const, serverId, environmentId: environment.id, deploymentId: receiptA.id, targetLinkId: linkA.id, machineId: machine.id, installationId: machine.installationId };
            const logsEnvelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input: logsInput };
            const mintedLogs = await auth.mintExternalActionExecutionAuthorization({
                accountId: guest.id,
                serverIdentityId: serverId,
                authentication: { kind: 'account', tokenEpoch: guest.tokenEpoch },
                actionId: 'deployments.logs.read',
                machineId: machine.id,
                target,
                requestId: logsEnvelope.requestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(logsEnvelope),
                deploymentReadAdmission: projectDeploymentReadAdmissionV1('deployments.logs.read', logsInput),
            });
            expect(await verifySignedArtifactGet(mintedLogs, envContent.id)).toBeNull();
            expect(await verifySignedArtifactGet(mintedLogs, linkAContent.id)).not.toBeNull();
            expect(await verifySignedArtifactGet(mintedLogs, receiptAContent.id)).not.toBeNull();

            // Environment database listing (`databaseEnvironment`) succeeds for Guest, refused for Outsider.
            const listInput = { action: listAction, input: { scope: { kind: 'environment', environment: { serverId, projectSourceId: sourceId, environmentId: environment.id } } } };
            const listEnvelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input: listInput };
            await expect(auth.mintExternalActionExecutionAuthorization({
                accountId: guest.id,
                serverIdentityId: serverId,
                authentication: { kind: 'account', tokenEpoch: guest.tokenEpoch },
                actionId: 'action.invoke',
                machineId: machine.id,
                target,
                requestId: listEnvelope.requestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(listEnvelope),
                deploymentReadAdmission: projectDeploymentReadAdmissionV1('action.invoke', listInput),
            })).resolves.toMatchObject({ binding: { actionId: 'action.invoke' } });

            await expect(auth.mintExternalActionExecutionAuthorization({
                accountId: outsider.id,
                serverIdentityId: serverId,
                authentication: { kind: 'account', tokenEpoch: outsider.tokenEpoch },
                actionId: 'action.invoke',
                machineId: machine.id,
                target,
                requestId: listEnvelope.requestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(listEnvelope),
                deploymentReadAdmission: projectDeploymentReadAdmissionV1('action.invoke', listInput),
            })).rejects.toMatchObject({ code: 'credential_scope_denied' });

            // Sibling Link B database read MUST be refused `credential_scope_denied`.
            const siblingDbInput = { action: statementAction, input: { operation: 'statement.run', mode: 'read', target: linkBDbTarget, statement: { sql: 'SELECT 1', parameters: [] } } };
            const siblingDbEnvelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input: siblingDbInput };
            await expect(auth.mintExternalActionExecutionAuthorization({
                accountId: guest.id,
                serverIdentityId: serverId,
                authentication: { kind: 'account', tokenEpoch: guest.tokenEpoch },
                actionId: 'action.invoke',
                machineId: machine.id,
                target,
                requestId: siblingDbEnvelope.requestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(siblingDbEnvelope),
                deploymentReadAdmission: projectDeploymentReadAdmissionV1('action.invoke', siblingDbInput),
            })).rejects.toMatchObject({ code: 'credential_scope_denied' });

            // Guest attempting WRITE on Link A carries `canWrite: false, reason: 'database_not_an_editor'`.
            const writeInput = {
                action: statementAction,
                input: {
                    operation: 'statement.run',
                    mode: 'write',
                    target: linkADbTarget,
                    executionMode: 'transaction',
                    statements: [{ sql: 'DELETE FROM t', parameters: [] }],
                },
            };
            const writeEnvelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input: writeInput };
            const mintedWrite = await auth.mintExternalActionExecutionAuthorization({
                accountId: guest.id,
                serverIdentityId: serverId,
                authentication: { kind: 'account', tokenEpoch: guest.tokenEpoch },
                actionId: 'action.invoke',
                machineId: machine.id,
                target,
                requestId: writeEnvelope.requestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(writeEnvelope),
                deploymentReadAdmission: projectDeploymentReadAdmissionV1('action.invoke', writeInput),
            });
            expect(mintedWrite.binding.deploymentDatabaseAccess?.summary).toEqual({
                canRead: true,
                canWrite: false,
                reason: 'database_not_an_editor',
            });
            expect(await verifySignedArtifactGet(mintedWrite, linkBContent.id)).toBeNull();

            // Deployment health current & logs read on Link A succeed for Guest without Machine share.
            const healthInput = { serverId, environmentId: environment.id, targetLinkId: linkA.id, machineId: machine.id };
            const healthEnvelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input: healthInput };
            await expect(auth.mintExternalActionExecutionAuthorization({
                accountId: guest.id,
                serverIdentityId: serverId,
                authentication: { kind: 'account', tokenEpoch: guest.tokenEpoch },
                actionId: 'deployments.health.current',
                machineId: machine.id,
                target,
                requestId: healthEnvelope.requestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(healthEnvelope),
                deploymentReadAdmission: projectDeploymentReadAdmissionV1('deployments.health.current', healthInput),
            })).resolves.toMatchObject({ binding: { actionId: 'deployments.health.current' } });

            // After a database Move to a separate Environment, the Owner uses the ordinary
            // Link grant route for the chosen Group. The second source Guest stays behind.
            const destinationLinkContent = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1,
                DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, 'destination-link');
            const destinationReceiptContent = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1,
                DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, 'destination-receipt');
            const destinationLink = await db.deploymentTargetLink.create({ data: {
                environmentId: siblingEnv.id, role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server',
                targetKind: 'ownServer', state: 'deployed', createdByAccountId: owner.id, ...destinationLinkContent.ref,
                machines: { create: [{ machineId: machine.id, installationId: machine.installationId, position: 0, state: 'active' }] },
            } });
            const destinationReceipt = await db.deployment.create({ data: {
                environmentId: siblingEnv.id, targetLinkId: destinationLink.id, operation: 'deploy', state: 'succeeded',
                requestKey: crypto.randomUUID(), requestedByAccountId: owner.id, actionOperationId: crypto.randomUUID(),
                ...destinationReceiptContent.ref,
            } });
            await db.deploymentEnvironment.update({ where: { id: siblingEnv.id }, data: { runtimeTargetLinkId: destinationLink.id, dataEditorMode: 'chosen' } });
            await db.deploymentTargetLink.update({ where: { id: destinationLink.id }, data: { activeDeploymentId: destinationReceipt.id } });
            await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: linkAContent.id,
                accountId: outsider.id, accessLevel: 'view', createdByAccountId: owner.id } });
            const destinationDbTarget = { ...linkADbTarget, environment: { ...linkADbTarget.environment, environmentId: siblingEnv.id },
                targetLinkId: destinationLink.id, deploymentId: destinationReceipt.id };
            const mintDestination = (actor: Pick<typeof guest, 'id' | 'tokenEpoch'>, input: typeof writeInput | typeof readInput) => {
                const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input };
                return auth.mintExternalActionExecutionAuthorization({
                    accountId: actor.id, serverIdentityId: serverId, authentication: { kind: 'account', tokenEpoch: actor.tokenEpoch },
                    actionId: 'action.invoke', machineId: machine.id, target, requestId: envelope.requestId,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                    deploymentReadAdmission: projectDeploymentReadAdmissionV1('action.invoke', input),
                });
            };
            const destinationRead = { ...readInput, input: { ...readInput.input, target: destinationDbTarget } };
            await expect(mintDestination(outsider, readInput)).resolves.toMatchObject({ binding: {
                deploymentDatabaseAccess: { summary: { canRead: true, canWrite: false } },
            } });
            await expect(mintDestination(guest, destinationRead)).rejects.toMatchObject({ code: 'credential_scope_denied' });
            const grantInput = { artifactId: destinationLinkContent.id,
                principal: { kind: 'group', teamId: guestTeam.id, groupId: guestGroup.id } as const, accessLevel: 'view' as const };
            const artifactPath = `/v1/artifacts/${grantInput.artifactId}`;
            const grantPath = `${artifactPath}/access/grants`;
            const denied = await app.inject({ method: 'PUT', url: grantPath,
                headers: { 'x-test-user-id': outsider.id, ...protocolHeaders }, payload: grantInput });
            expect(denied.statusCode, denied.body).toBe(404);
            expect(denied.json()).toMatchObject({ error: 'artifact_not_found' });

            const createAgent = async (actor: Pick<typeof owner, 'id' | 'tokenEpoch'>, host: typeof machine) => {
                const session = await db.session.create({ data: { accountId: actor.id, tag: crypto.randomUUID(),
                    encryptionMode: 'e2ee', metadata: '{}' } });
                await db.accessKey.create({ data: { accountId: actor.id, machineId: host.id, sessionId: session.id, data: 'agent-session' } });
                return { actor, host, sessionId: session.id };
            };
            const ownerAgent = await createAgent(owner, machine);
            const guestAgent = await createAgent(guest, await createMachine(guest.id, `inst-${crypto.randomUUID()}`));
            const resolveCurrentSessionMachine = async ({ accountId, sessionId }: { accountId: string; sessionId: string }) =>
                [ownerAgent, guestAgent].find(agent => agent.actor.id === accountId && agent.sessionId === sessionId)?.host.id ?? null;
            await withAuthenticatedTestApp(signedApp => {
                signedApp.decorate('resolveCurrentSessionMachine', resolveCurrentSessionMachine);
                artifactsRoutes(signedApp);
            }, async signedApp => {
                const sign = async ({ actor, host, sessionId }: typeof ownerAgent,
                    actionId: ArtifactAccessActionIdV1, input: object) => {
                    const target = { kind: 'machine' as const, machineId: host.id };
                    const requestId = crypto.randomUUID();
                    const envelope = { v: 1 as const, target, requestId, input };
                    const { token } = await auth.mintExternalActionExecutionAuthorization({
                        accountId: actor.id, authentication: { kind: 'account', tokenEpoch: actor.tokenEpoch },
                        serverIdentityId: serverId, actionId, machineId: host.id, target, requestId,
                        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                        sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
                            sourceTurnId: 'move-share-turn', callerPermissionMode: null, requestId },
                        sessionActionSource: { machineId: host.id, installationId: host.installationId },
                    }, { input, resolveCurrentSessionMachine });
                    return (method: 'GET' | 'PUT' | 'POST' | 'DELETE', path: string, body?: object) => signedApp.inject({
                        method, url: path, ...(body ? { payload: body } : {}),
                        headers: { ...protocolHeaders, [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: token,
                            [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                            [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                            [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                                authorizationToken: token, effectActionId: actionId, target, requestId, method, path, body,
                                installationId: host.installationId, privateKey: host.signingSecretKey,
                            }) },
                    });
                };
                const set = await sign(ownerAgent, 'artifact.access.grants.set', grantInput);
                const granted = await set('PUT', grantPath, grantInput);
                expect(granted.statusCode, granted.body).toBe(200);
                expect(granted.json()).toMatchObject({ access: 'owner', changed: true, grants: expect.arrayContaining([
                    expect.objectContaining({ principal: grantInput.principal, accessLevel: 'view', createdByAccountId: owner.id }),
                ]) });

                const detail = await set('GET', artifactPath);
                expect(detail.statusCode, detail.body).toBe(200);
                const ownerEnvelope: string = detail.json().dataEncryptionKey;
                const keys = await runArtifactRecipientKeyPreparationV1({
                    homeId: serverId,
                    artifactId: grantInput.artifactId, openedDataEncryptionKey: ownerEnvelope, randomBytes: tweetnacl.randomBytes,
                    dataKey: openEncryptedDataKeyEnvelopeV1({ envelope: privacyKit.decodeBase64(ownerEnvelope), recipientSecretKeyOrSeed: owner.secretKey }),
                    actor: { accountId: owner.id }, readAdmission: () => ({ admits: () => true, contentPurpose: 'artifact', privateDetails: true }),
                    readCensus: async () => {
                        const census = await set('GET', `${artifactPath}/access/recipients`);
                        expect(census.statusCode, census.body).toBe(200);
                        return census.json();
                    },
                    commit: async input => {
                        const commit = await set('POST', `${artifactPath}/access/key-envelopes`, input);
                        expect(commit.statusCode, commit.body).toBe(200);
                        return commit.json();
                    },
                });
                expect(keys.appliedRecipientAccountIds).toContain(guest.id);

                const list = await sign(ownerAgent, 'artifact.access.grants.list', { artifactId: grantInput.artifactId });
                const listed = await list('GET', grantPath);
                expect(listed.statusCode, listed.body).toBe(200);
                expect(listed.json()).toMatchObject({ grants: expect.arrayContaining([
                    expect.objectContaining({ principal: grantInput.principal, accessLevel: 'view' }),
                ]) });

                // The Owner's Machine cannot attest a Session owned by the Guest.
                await expect(sign({ ...ownerAgent, sessionId: guestAgent.sessionId }, 'artifact.access.grants.set', grantInput))
                    .rejects.toMatchObject({ code: 'target_unavailable' });
                const guestSet = await sign(guestAgent, 'artifact.access.grants.set', grantInput);
                const refused = await guestSet('PUT', grantPath, grantInput);
                expect(refused.statusCode, refused.body).toBe(403);
                expect(refused.json()).toMatchObject({ error: 'artifact_access_forbidden' });

                const removeInput = { artifactId: grantInput.artifactId, principal: grantInput.principal };
                const wrongEffect = await set('DELETE', grantPath, removeInput);
                expect(wrongEffect.statusCode, wrongEffect.body).toBe(401);
                expect(wrongEffect.json()).toMatchObject({ error: 'invalid_token', authorizationRefusal: 'verification_purpose' });
                const remove = await sign(ownerAgent, 'artifact.access.grants.remove', removeInput);
                const removed = await remove('DELETE', grantPath, removeInput);
                expect(removed.statusCode, removed.body).toBe(200);
                expect(removed.json()).toMatchObject({ access: 'owner', changed: true });
                const restored = await set('PUT', grantPath, grantInput);
                expect(restored.statusCode, restored.body).toBe(200);
            }, { authentication: 'real' });
            await expect(mintDestination(guest, destinationRead)).resolves.toMatchObject({ binding: {
                deploymentDatabaseAccess: { summary: { canRead: true, canWrite: false } },
            } });
            const automationCarrier = (actor: Pick<typeof guest, 'id' | 'tokenEpoch'>) => inTx(tx => resolveExternalActionExecutionMachineAdmissionInTx(tx, {
                actorAccountId: actor.id, machineId: machine.id, actionId: 'action.invoke',
                envelope: { v: 1, requestId: crypto.randomUUID(), target, input: destinationRead },
                authentication: { authenticationAuthority: 'account_automation' },
            }));
            await expect(automationCarrier(guest)).resolves.toMatchObject({ kind: 'admitted', actorAccountId: guest.id });
            await expect(automationCarrier(outsider)).resolves.toMatchObject({ kind: 'denied', code: 'access_denied' });
            await expect(mintDestination(outsider, destinationRead)).rejects.toMatchObject({ code: 'credential_scope_denied' });
            await expect(mintDestination(guest, { ...writeInput, input: { ...writeInput.input, target: destinationDbTarget } }))
                .resolves.toMatchObject({ binding: { deploymentDatabaseAccess: { summary: {
                    canRead: true, canWrite: false, reason: 'database_not_an_editor',
                } } } });

            // A source editor is re-shared as an editor: the Owner's ordinary grant keeps that role, and the
            // Link role alone still writes nothing, because data editing is the destination Environment's choice.
            const editorReShare = await app.inject({ method: 'PUT', url: `/v1/artifacts/${destinationLinkContent.id}/access/grants`,
                headers: { 'x-test-user-id': owner.id, ...protocolHeaders },
                payload: { artifactId: destinationLinkContent.id, principal: { kind: 'account', accountId: guest.id }, accessLevel: 'edit' } });
            expect(editorReShare.statusCode, editorReShare.body).toBe(200);
            expect(await db.artifactGrant.count({ where: { artifactId: destinationLinkContent.id, accountId: guest.id, accessLevel: 'edit' } })).toBe(1);
            await expect(mintDestination(guest, { ...writeInput, input: { ...writeInput.input, target: destinationDbTarget } }))
                .resolves.toMatchObject({ binding: { deploymentDatabaseAccess: { summary: {
                    canRead: true, canWrite: false, reason: 'database_not_an_editor',
                } } } });
        });
    });

    it.each([
        { mode: 'detachKeepRunning', detachKeepRunning: true },
        { mode: 'unlinkRemoved', detachKeepRunning: false },
    ])('carries Link View grant across Unlink ($mode) -> Link without zombie grants, and preserves unstarted first-deploy failure disposition', async ({ detachKeepRunning }) => {
        const owner = await e2eeAccount();
        const guest = await createEnrolledGuest();
        const ownerTeam = await db.team.create({ data: { name: `Unlink Owners ${detachKeepRunning}` } });
        await db.teamMembership.create({ data: { teamId: ownerTeam.id, accountId: owner.id, role: 'owner' } });
        const machine1 = await createMachine(owner.id, `inst-1-${crypto.randomUUID()}`, ownerTeam.id);
        const machine2 = await createMachine(owner.id, `inst-2-${crypto.randomUUID()}`, ownerTeam.id);
        const sourceId = crypto.randomUUID();
        await db.projectSource.create({
            data: {
                id: sourceId,
                name: 'unlink-project',
                owner: { kind: 'team', teamId: ownerTeam.id },
                attachments: [],
                audience: [],
                revision: 1,
                createdByAccountId: owner.id,
            },
        });

        const envContent = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, 'env');
        const link1Content = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, 'link-1');
        const link2Content = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, 'link-2');
        const receipt1Content = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, 'receipt-1');
        const receipt2Content = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, 'receipt-2');

        const environment = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: sourceId,
                createdByAccountId: owner.id,
                controllerMachineId: machine1.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'managers',
                ...envContent.ref,
            },
        });
        const link1 = await db.deploymentTargetLink.create({
            data: {
                environmentId: environment.id,
                role: 'runtime',
                sourceKind: 'host',
                hostTargetId: 'own-server',
                targetKind: 'ownServer',
                state: 'deployed',
                createdByAccountId: owner.id,
                ...link1Content.ref,
                machines: { create: [{ machineId: machine1.id, installationId: machine1.installationId, position: 0, state: 'active' }] },
            },
        });
        const receipt1 = await db.deployment.create({
            data: {
                environmentId: environment.id,
                targetLinkId: link1.id,
                operation: 'deploy',
                state: 'succeeded',
                requestKey: crypto.randomUUID(),
                requestedByAccountId: owner.id,
                actionOperationId: crypto.randomUUID(),
                ...receipt1Content.ref,
            },
        });
        await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: link1.id } });
        await db.deploymentTargetLink.update({ where: { id: link1.id }, data: { activeDeploymentId: receipt1.id } });

        // Direct Guest Link View grant on Link 1.
        await db.artifactGrant.create({
            data: {
                principalKind: 'account',
                artifactId: link1Content.id,
                accountId: guest.id,
                accessLevel: 'view',
                createdByAccountId: owner.id,
            },
        });

        // Simulate Unlink (either detached or deleted) and clear runtimeTargetLinkId.
        const unlinkedAt = new Date();
        await db.deploymentTargetLink.update({
            where: { id: link1.id },
            data: detachKeepRunning
                ? { detachedAt: unlinkedAt, state: 'detached', activeDeploymentId: null }
                : { deletedAt: unlinkedAt, state: 'configured', activeDeploymentId: null },
        });
        await db.deploymentEnvironment.update({
            where: { id: environment.id },
            data: { runtimeTargetLinkId: null, revision: { increment: 1 } },
        });

        await withAuthenticatedTestApp(app => {
            artifactsRoutes(app);
            registerDeploymentRoutes(app);
        }, async app => {
            const currentEnv = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environment.id } });
            const linked = await app.inject({
                method: 'POST',
                url: `/v1/deployments/environments/${environment.id}/targets`,
                headers: { 'x-test-user-id': owner.id, ...protocolHeaders },
                payload: {
                    serverId,
                    environmentId: environment.id,
                    expectedRevision: currentEnv.revision,
                    requestKey: crypto.randomUUID(),
                    role: 'runtime',
                    targetId: 'own-server',
                    ...link2Content.ref,
                    machines: [{ machineId: machine2.id, installationId: machine2.installationId }],
                },
            });
            expect(linked.statusCode, linked.body).toBe(200);
            const linkedBody = DeploymentTargetLinkResultV1Schema.parse(linked.json());
            assert(linkedBody.ok);

            const link2Row = await db.deploymentTargetLink.findUniqueOrThrow({
                where: { id: linkedBody.targetLinkId },
                include: { machines: true },
            });
            expect(link2Row.predecessorTargetLinkId).toBe(link1.id);
            expect(link2Row.state).toBe('configured');
            expect(link2Row.activeDeploymentId).toBeNull();

            // Non-custody grant migrated from Link 1 to Link 2; zero zombie grant on Link 1!
            expect(await db.artifactGrant.count({ where: { artifactId: link1Content.id, accountId: guest.id } })).toBe(0);
            expect(await db.artifactGrant.count({ where: { artifactId: link2Content.id, accountId: guest.id, accessLevel: 'view' } })).toBe(1);
            // Custody grant on Link 1 remains intact.
            expect(await db.artifactGrant.count({ where: { artifactId: link1Content.id, teamId: ownerTeam.id, accessLevel: 'admin' } })).toBe(1);

            // Unstarted first-deploy failure on Link 2 still does NOT require teardown (because Link 1 was already unlinked/detached).
            const failedFirstDeploy = await db.deployment.create({
                data: {
                    environmentId: environment.id,
                    targetLinkId: link2Row.id,
                    operation: 'deploy',
                    state: 'failed',
                    requestedAt: new Date(Date.now() - 1_000),
                    startedAt: null,
                    settledAt: new Date(),
                    requestKey: crypto.randomUUID(),
                    requestedByAccountId: owner.id,
                    actionOperationId: crypto.randomUUID(),
                    ...receipt2Content.ref,
                },
            });
            const link1Row = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: link1.id }, include: { machines: true } });
            const completeCleanupIds = await inTx(tx => readCompleteTeardownTargetLinkIdsInTx(
                tx,
                environment.id,
                [link2Row],
                link2Row.id,
                [projectDeploymentTargetHeader(link1Row), projectDeploymentTargetHeader(link2Row)],
            ));
            expect(completeCleanupIds).toContain(link2Row.id);

            // Wake repair seals E2EE keys for Guest on Link 2, new receipt, and historical receipt 1!
            await createWake(app, owner)();
            const readReceipt = (id: string) => app.inject({
                method: 'GET',
                url: `/v1/deployments/environments/${environment.id}/deployments/${id}?serverId=${encodeURIComponent(serverId)}`,
                headers: { 'x-test-user-id': guest.id, ...protocolHeaders },
            });
            expect((await readReceipt(failedFirstDeploy.id)).statusCode).toBe(200);
            expect(DeploymentReceiptGetResultV1Schema.parse((await readReceipt(receipt1.id)).json())).toMatchObject({ ok: true, deployment: { id: receipt1.id } });

            // Revoking on Link 2's contentArtifactId cleanly revokes BOTH Link 2 AND historical Link 1 receipts!
            const revoked = await app.inject({
                method: 'DELETE',
                url: `/v1/artifacts/${link2Content.id}/access/grants`,
                headers: { 'x-test-user-id': owner.id, ...protocolHeaders },
                payload: { artifactId: link2Content.id, principal: { kind: 'account', accountId: guest.id } },
            });
            expect(revoked.statusCode, revoked.body).toBe(200);
            expect((await readReceipt(failedFirstDeploy.id)).statusCode).toBe(404);
            expect((await readReceipt(receipt1.id)).statusCode).toBe(404);
        });
    });

    it('migrates Link View grant atomically on Move (replacesLinkId) and cleanly revokes from the new head Link', async () => {
        const owner = await e2eeAccount();
        const teamMember = await e2eeAccount();
        const guest = await createEnrolledGuest();
        const ownerTeam = await db.team.create({ data: { name: 'Move Owners' } });
        await db.teamMembership.createMany({
            data: [
                { teamId: ownerTeam.id, accountId: owner.id, role: 'owner' },
                { teamId: ownerTeam.id, accountId: teamMember.id, role: 'member' },
            ],
        });
        const machine1 = await createMachine(owner.id, `inst-m1-${crypto.randomUUID()}`, ownerTeam.id);
        const machine2 = await createMachine(owner.id, `inst-m2-${crypto.randomUUID()}`, ownerTeam.id);
        const sourceId = crypto.randomUUID();
        await db.projectSource.create({
            data: {
                id: sourceId,
                name: 'move-project',
                owner: { kind: 'team', teamId: ownerTeam.id },
                attachments: [],
                audience: [],
                revision: 1,
                createdByAccountId: owner.id,
            },
        });

        // Force toArtifactId < fromArtifactId so the PostgreSQL publication-lock cohort union is exercised
        // when the destination Artifact sorts before the source Artifact.
        const envContent = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, 'env');
        const link1Content = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, 'link-1', `ffffffff-${crypto.randomUUID().slice(9)}`);
        const link2Content = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, 'link-2', `00000000-${crypto.randomUUID().slice(9)}`);
        expect(link2Content.id < link1Content.id).toBe(true);
        const receipt1Content = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, 'receipt-1');
        const receipt2Content = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, 'receipt-2');

        const environment = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: sourceId,
                createdByAccountId: owner.id,
                controllerMachineId: machine1.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'managers',
                ...envContent.ref,
            },
        });
        const link1 = await db.deploymentTargetLink.create({
            data: {
                environmentId: environment.id,
                role: 'runtime',
                sourceKind: 'host',
                hostTargetId: 'own-server',
                targetKind: 'ownServer',
                state: 'deployed',
                createdByAccountId: owner.id,
                ...link1Content.ref,
                machines: { create: [{ machineId: machine1.id, installationId: machine1.installationId, position: 0, state: 'active' }] },
            },
        });
        const receipt1 = await db.deployment.create({
            data: {
                environmentId: environment.id,
                targetLinkId: link1.id,
                operation: 'deploy',
                state: 'succeeded',
                requestKey: crypto.randomUUID(),
                requestedByAccountId: owner.id,
                actionOperationId: crypto.randomUUID(),
                ...receipt1Content.ref,
            },
        });
        await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: link1.id } });
        await db.deploymentTargetLink.update({ where: { id: link1.id }, data: { activeDeploymentId: receipt1.id } });

        await db.artifactGrant.create({
            data: {
                principalKind: 'account',
                artifactId: link1Content.id,
                accountId: guest.id,
                accessLevel: 'view',
                createdByAccountId: owner.id,
            },
        });

        await withAuthenticatedTestApp(app => {
            artifactsRoutes(app);
            registerDeploymentRoutes(app);
        }, async app => {
            const lockSpy = vi.spyOn(artifactAccessService, 'acquireArtifactPublicationLocksInTx');
            const moved = await app.inject({
                method: 'POST',
                url: `/v1/deployments/environments/${environment.id}/targets`,
                headers: { 'x-test-user-id': owner.id, ...protocolHeaders },
                payload: {
                    serverId,
                    environmentId: environment.id,
                    expectedRevision: environment.revision,
                    replacesLinkId: link1.id,
                    expectedTargetLinkRevision: link1.revision,
                    requestKey: crypto.randomUUID(),
                    role: 'runtime',
                    targetId: 'own-server',
                    ...link2Content.ref,
                    machines: [{ machineId: machine2.id, installationId: machine2.installationId }],
                },
            });
            expect(moved.statusCode, moved.body).toBe(200);
            const movedBody = DeploymentTargetLinkResultV1Schema.parse(moved.json());
            assert(movedBody.ok);

            // Verify PostgreSQL publication-lock contract: both calls run in sorted Artifact order
            // (toArtifactId < fromArtifactId) and BOTH pass the full pre-computed Account cohort
            // (owner + teamMember + guest) so call 1 locks every Account before either Artifact lock.
            expect(lockSpy.mock.calls.map(call => call[1])).toEqual([link2Content.id, link1Content.id]);
            for (const call of lockSpy.mock.calls) {
                const cohort = new Set(call[2] ?? []);
                expect(cohort.has(owner.id)).toBe(true);
                expect(cohort.has(teamMember.id)).toBe(true);
                expect(cohort.has(guest.id)).toBe(true);
            }
            lockSpy.mockRestore();

            // Grant migrated atomically from Link 1 to Link 2; zero zombie grant on Link 1!
            expect(await db.artifactGrant.count({ where: { artifactId: link1Content.id, accountId: guest.id } })).toBe(0);
            expect(await db.artifactGrant.count({ where: { artifactId: link2Content.id, accountId: guest.id, accessLevel: 'view' } })).toBe(1);

            const receipt2 = await db.deployment.create({
                data: {
                    environmentId: environment.id,
                    targetLinkId: movedBody.targetLinkId,
                    operation: 'deploy',
                    state: 'succeeded',
                    requestKey: crypto.randomUUID(),
                    requestedByAccountId: owner.id,
                    actionOperationId: crypto.randomUUID(),
                    ...receipt2Content.ref,
                },
            });

            await createWake(app, owner)();
            const readReceipt = (id: string) => app.inject({
                method: 'GET',
                url: `/v1/deployments/environments/${environment.id}/deployments/${id}?serverId=${encodeURIComponent(serverId)}`,
                headers: { 'x-test-user-id': guest.id, ...protocolHeaders },
            });
            expect((await readReceipt(receipt2.id)).statusCode).toBe(200);
            expect((await readReceipt(receipt1.id)).statusCode).toBe(200);

            // Revoke on new head Link 2 revokes BOTH Link 2 and historical Link 1!
            const revoked = await app.inject({
                method: 'DELETE',
                url: `/v1/artifacts/${link2Content.id}/access/grants`,
                headers: { 'x-test-user-id': owner.id, ...protocolHeaders },
                payload: { artifactId: link2Content.id, principal: { kind: 'account', accountId: guest.id } },
            });
            expect(revoked.statusCode, revoked.body).toBe(200);
            expect((await readReceipt(receipt2.id)).statusCode).toBe(404);
            expect((await readReceipt(receipt1.id)).statusCode).toBe(404);
        });
    });

    it('HIGH #2: after Move (Link 1 -> Link 2) -> Unlink Link 2 -> Unlink retiring Link 1 -> Link 3, picks chain head Link 2 (never superseded Link 1)', async () => {
        const owner = await e2eeAccount();
        const guest = await createEnrolledGuest();
        const ownerTeam = await db.team.create({ data: { name: 'Chain Head Owners' } });
        await db.teamMembership.create({ data: { teamId: ownerTeam.id, accountId: owner.id, role: 'owner' } });
        const machine1 = await createMachine(owner.id, `inst-ch1-${crypto.randomUUID()}`, ownerTeam.id);
        const machine2 = await createMachine(owner.id, `inst-ch2-${crypto.randomUUID()}`, ownerTeam.id);
        const machine3 = await createMachine(owner.id, `inst-ch3-${crypto.randomUUID()}`, ownerTeam.id);
        const sourceId = crypto.randomUUID();
        await db.projectSource.create({
            data: {
                id: sourceId,
                name: 'chain-head-project',
                owner: { kind: 'team', teamId: ownerTeam.id },
                attachments: [],
                audience: [],
                revision: 1,
                createdByAccountId: owner.id,
            },
        });

        const envContent = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, 'env');
        const link1Content = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, 'link-1');
        const link2Content = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, 'link-2');
        const link3Content = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, 'link-3');
        const receipt1Content = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, 'receipt-1');
        const receipt2Content = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, 'receipt-2');
        const receipt3Content = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, 'receipt-3');

        const environment = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: sourceId,
                createdByAccountId: owner.id,
                controllerMachineId: machine1.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'managers',
                ...envContent.ref,
            },
        });
        const link1 = await db.deploymentTargetLink.create({
            data: {
                environmentId: environment.id,
                role: 'runtime',
                sourceKind: 'host',
                hostTargetId: 'own-server',
                targetKind: 'ownServer',
                state: 'deployed',
                createdByAccountId: owner.id,
                ...link1Content.ref,
                machines: { create: [{ machineId: machine1.id, installationId: machine1.installationId, position: 0, state: 'active' }] },
            },
        });
        const receipt1 = await db.deployment.create({
            data: {
                environmentId: environment.id,
                targetLinkId: link1.id,
                operation: 'deploy',
                state: 'succeeded',
                requestKey: crypto.randomUUID(),
                requestedByAccountId: owner.id,
                actionOperationId: crypto.randomUUID(),
                ...receipt1Content.ref,
            },
        });
        await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: link1.id } });
        await db.deploymentTargetLink.update({ where: { id: link1.id }, data: { activeDeploymentId: receipt1.id } });
        await db.artifactGrant.create({
            data: {
                principalKind: 'account',
                artifactId: link1Content.id,
                accountId: guest.id,
                accessLevel: 'view',
                createdByAccountId: owner.id,
            },
        });

        await withAuthenticatedTestApp(app => {
            artifactsRoutes(app);
            registerDeploymentRoutes(app);
        }, async app => {
            // 1. Move Link 1 -> Link 2 (grant migrates Link 1 -> Link 2).
            const moved = await app.inject({
                method: 'POST',
                url: `/v1/deployments/environments/${environment.id}/targets`,
                headers: { 'x-test-user-id': owner.id, ...protocolHeaders },
                payload: {
                    serverId,
                    environmentId: environment.id,
                    expectedRevision: environment.revision,
                    replacesLinkId: link1.id,
                    expectedTargetLinkRevision: link1.revision,
                    requestKey: crypto.randomUUID(),
                    role: 'runtime',
                    targetId: 'own-server',
                    ...link2Content.ref,
                    machines: [{ machineId: machine2.id, installationId: machine2.installationId }],
                },
            });
            expect(moved.statusCode, moved.body).toBe(200);
            const movedBody = DeploymentTargetLinkResultV1Schema.parse(moved.json());
            assert(movedBody.ok);
            const link2Id = movedBody.targetLinkId;

            const receipt2 = await db.deployment.create({
                data: {
                    environmentId: environment.id,
                    targetLinkId: link2Id,
                    operation: 'deploy',
                    state: 'succeeded',
                    requestKey: crypto.randomUUID(),
                    requestedByAccountId: owner.id,
                    actionOperationId: crypto.randomUUID(),
                    ...receipt2Content.ref,
                },
            });

            // 2. Unlink Link 2 at T1, then later unlink retiring Link 1 at T2 > T1 (so Link 1 has a newer updatedAt!).
            const t1 = new Date(Date.now() - 5_000);
            const t2 = new Date();
            await db.deploymentTargetLink.update({
                where: { id: link2Id },
                data: { detachedAt: t1, state: 'detached', activeDeploymentId: null, updatedAt: t1 },
            });
            await db.deploymentTargetLink.update({
                where: { id: link1.id },
                data: { deletedAt: t2, state: 'configured', activeDeploymentId: null, updatedAt: t2 },
            });
            await db.deploymentEnvironment.update({
                where: { id: environment.id },
                data: { runtimeTargetLinkId: null, revision: { increment: 1 } },
            });

            // 3. Link 3 (fresh runtime link without replacesLinkId) MUST pick chain head Link 2, NOT Link 1!
            const currentEnv = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environment.id } });
            const linked3 = await app.inject({
                method: 'POST',
                url: `/v1/deployments/environments/${environment.id}/targets`,
                headers: { 'x-test-user-id': owner.id, ...protocolHeaders },
                payload: {
                    serverId,
                    environmentId: environment.id,
                    expectedRevision: currentEnv.revision,
                    requestKey: crypto.randomUUID(),
                    role: 'runtime',
                    targetId: 'own-server',
                    ...link3Content.ref,
                    machines: [{ machineId: machine3.id, installationId: machine3.installationId }],
                },
            });
            expect(linked3.statusCode, linked3.body).toBe(200);
            const link3Body = DeploymentTargetLinkResultV1Schema.parse(linked3.json());
            assert(link3Body.ok);

            const link3Row = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: link3Body.targetLinkId } });
            expect(link3Row.predecessorTargetLinkId).toBe(link2Id);
            // Grant migrated cleanly to Link 3; ZERO zombie grants on Link 1 or Link 2!
            expect(await db.artifactGrant.count({ where: { artifactId: link1Content.id, accountId: guest.id } })).toBe(0);
            expect(await db.artifactGrant.count({ where: { artifactId: link2Content.id, accountId: guest.id } })).toBe(0);
            expect(await db.artifactGrant.count({ where: { artifactId: link3Content.id, accountId: guest.id, accessLevel: 'view' } })).toBe(1);

            const receipt3 = await db.deployment.create({
                data: {
                    environmentId: environment.id,
                    targetLinkId: link3Row.id,
                    operation: 'deploy',
                    state: 'succeeded',
                    requestKey: crypto.randomUUID(),
                    requestedByAccountId: owner.id,
                    actionOperationId: crypto.randomUUID(),
                    ...receipt3Content.ref,
                },
            });

            await createWake(app, owner)();
            const readReceipt = (id: string) => app.inject({
                method: 'GET',
                url: `/v1/deployments/environments/${environment.id}/deployments/${id}?serverId=${encodeURIComponent(serverId)}`,
                headers: { 'x-test-user-id': guest.id, ...protocolHeaders },
            });
            expect((await readReceipt(receipt1.id)).statusCode).toBe(200);
            expect((await readReceipt(receipt2.id)).statusCode).toBe(200);
            expect((await readReceipt(receipt3.id)).statusCode).toBe(200);

            // Revoking on Link 3 immediately revokes Link 3 AND all historical receipts (Link 1 & Link 2)!
            const revoked = await app.inject({
                method: 'DELETE',
                url: `/v1/artifacts/${link3Content.id}/access/grants`,
                headers: { 'x-test-user-id': owner.id, ...protocolHeaders },
                payload: { artifactId: link3Content.id, principal: { kind: 'account', accountId: guest.id } },
            });
            expect(revoked.statusCode, revoked.body).toBe(200);
            expect((await readReceipt(receipt3.id)).statusCode).toBe(404);
            expect((await readReceipt(receipt2.id)).statusCode).toBe(404);
            expect((await readReceipt(receipt1.id)).statusCode).toBe(404);
        });
    });

    it('HIGH H1: excludes owner-Team custody grants from Link grantees and enforces Team sign-in qualification on Team/Group Link grants', async () => {
        const owner = await e2eeAccount();
        const ownerTeamMember = await e2eeAccount();
        const guest = await createEnrolledGuest();

        const ownerTeam = await db.team.create({ data: { name: 'H1 Owner Team' } });
        await db.teamMembership.createMany({
            data: [
                { teamId: ownerTeam.id, accountId: owner.id, role: 'owner' },
                { teamId: ownerTeam.id, accountId: ownerTeamMember.id, role: 'member' },
            ],
        });

        const guestTeam = await db.team.create({ data: { name: 'H1 Guest Team' } });
        await db.teamMembership.createMany({
            data: [
                { teamId: guestTeam.id, accountId: owner.id, role: 'owner' },
                { teamId: guestTeam.id, accountId: guest.id, role: 'member' },
            ],
        });
        const guestGroup = await db.teamGroup.create({
            data: { teamId: guestTeam.id, name: storedPlainPrivateLabel('H1 DBW Guests') },
        });
        const guestMembership = await db.teamMembership.findUniqueOrThrow({
            where: { teamId_accountId: { teamId: guestTeam.id, accountId: guest.id } },
        });
        await db.teamGroupMembership.create({
            data: { teamId: guestTeam.id, teamGroupId: guestGroup.id, teamMembershipId: guestMembership.id },
        });

        const machine = await createMachine(owner.id, `inst-h1-${crypto.randomUUID()}`);
        const sourceId = crypto.randomUUID();
        await db.projectSource.create({
            data: {
                id: sourceId,
                name: 'h1-project',
                owner: { kind: 'team', teamId: ownerTeam.id },
                attachments: [],
                audience: [],
                revision: 1,
                createdByAccountId: owner.id,
            },
        });

        const envContent = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, 'h1-env');
        const linkContent = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, 'h1-link');
        const receiptContent = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, 'h1-receipt');

        const environment = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: sourceId,
                createdByAccountId: owner.id,
                controllerMachineId: machine.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'managers',
                dataEditorMode: 'managers',
                dataAgentAccess: 'read',
                ...envContent.ref,
            },
        });
        const link = await db.deploymentTargetLink.create({
            data: {
                environmentId: environment.id,
                role: 'runtime',
                sourceKind: 'host',
                hostTargetId: 'own-server',
                targetKind: 'ownServer',
                state: 'deployed',
                createdByAccountId: owner.id,
                ...linkContent.ref,
                machines: { create: [{ machineId: machine.id, installationId: machine.installationId, position: 0, state: 'active' }] },
            },
        });
        const receipt = await db.deployment.create({
            data: {
                environmentId: environment.id,
                targetLinkId: link.id,
                operation: 'deploy',
                state: 'succeeded',
                requestKey: crypto.randomUUID(),
                requestedByAccountId: owner.id,
                actionOperationId: crypto.randomUUID(),
                ...receiptContent.ref,
            },
        });
        await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: link.id } });
        await db.deploymentTargetLink.update({ where: { id: link.id }, data: { activeDeploymentId: receipt.id } });

        // Grant Link View to guestGroup (note: linkContent ALSO has the ownerTeam admin custody grant!).
        await db.artifactGrant.create({
            data: {
                principalKind: 'group',
                artifactId: linkContent.id,
                teamGroupId: guestGroup.id,
                accessLevel: 'view',
                createdByAccountId: owner.id,
            },
        });

        await withAuthenticatedTestApp(app => {
            artifactsRoutes(app);
            registerDeploymentRoutes(app);
        }, async app => {
            await createWake(app, owner)();

            const unqualifiedAuth = { legacyHomeCredential: true as const };
            const qualifiedAuth = { authenticationAuthority: 'present_user' as const };
            const statementAction = parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1)!;
            const target = { kind: 'machine' as const, machineId: machine.id };
            const dbTarget = {
                kind: 'deployment_service' as const,
                environment: { serverId, projectSourceId: sourceId, environmentId: environment.id },
                deploymentId: receipt.id,
                targetLinkId: link.id,
                serviceId: 'postgres',
                database: 'app',
            };
            const dbReadInput = {
                action: statementAction,
                input: { operation: 'statement.run', mode: 'read', target: dbTarget, statement: { sql: 'SELECT 1', parameters: [] } },
            };

            // (a) Owner-Team member with unqualified sign-in MUST be refused everywhere (cannot bypass via owner-Team custody grant).
            expect((await inTx(tx => readDeploymentEnvironmentInTx(tx, ownerTeamMember.id, { serverId, environmentId: environment.id }, unqualifiedAuth))).ok).toBe(false);
            expect((await inTx(tx => readDeploymentReceiptInTx(tx, ownerTeamMember.id, { serverId, environmentId: environment.id, deploymentId: receipt.id }, unqualifiedAuth))).ok).toBe(false);
            const unqualifiedMemberList = await inTx(tx => listDeploymentEnvironmentsInTx(tx, ownerTeamMember.id, { serverId }, unqualifiedAuth));
            assert(unqualifiedMemberList.ok);
            expect(unqualifiedMemberList.items).toEqual([]);
            const unqualifiedMemberCarrier = await inTx(tx => resolveExternalActionExecutionMachineAdmissionInTx(tx, {
                actorAccountId: ownerTeamMember.id,
                machineId: machine.id,
                actionId: 'action.invoke',
                envelope: { v: 1, requestId: crypto.randomUUID(), target, input: dbReadInput },
                authentication: unqualifiedAuth,
            }));
            expect(unqualifiedMemberCarrier).toEqual({ kind: 'denied', code: 'access_denied' });

            // (b) Guest with Team-Group Link View grant whose sign-in fails Team qualification MUST be refused everywhere.
            expect((await inTx(tx => readDeploymentEnvironmentInTx(tx, guest.id, { serverId, environmentId: environment.id }, unqualifiedAuth))).ok).toBe(false);
            expect((await inTx(tx => readDeploymentReceiptInTx(tx, guest.id, { serverId, environmentId: environment.id, deploymentId: receipt.id }, unqualifiedAuth))).ok).toBe(false);
            const unqualifiedGuestList = await inTx(tx => listDeploymentEnvironmentsInTx(tx, guest.id, { serverId }, unqualifiedAuth));
            assert(unqualifiedGuestList.ok);
            expect(unqualifiedGuestList.items).toEqual([]);
            const unqualifiedGuestCarrier = await inTx(tx => resolveExternalActionExecutionMachineAdmissionInTx(tx, {
                actorAccountId: guest.id,
                machineId: machine.id,
                actionId: 'action.invoke',
                envelope: { v: 1, requestId: crypto.randomUUID(), target, input: dbReadInput },
                authentication: unqualifiedAuth,
            }));
            expect(unqualifiedGuestCarrier).toEqual({ kind: 'denied', code: 'access_denied' });

            // Qualified Guest with Team-Group Link View grant STILL succeeds!
            expect((await inTx(tx => readDeploymentEnvironmentInTx(tx, guest.id, { serverId, environmentId: environment.id }, qualifiedAuth))).ok).toBe(true);
            expect((await inTx(tx => readDeploymentReceiptInTx(tx, guest.id, { serverId, environmentId: environment.id, deploymentId: receipt.id }, qualifiedAuth))).ok).toBe(true);
            const qualifiedGuestList = await inTx(tx => listDeploymentEnvironmentsInTx(tx, guest.id, { serverId }, qualifiedAuth));
            assert(qualifiedGuestList.ok);
            expect(qualifiedGuestList.items.map(item => item.id)).toEqual([environment.id]);
            const qualifiedGuestCarrier = await inTx(tx => resolveExternalActionExecutionMachineAdmissionInTx(tx, {
                actorAccountId: guest.id,
                machineId: machine.id,
                actionId: 'action.invoke',
                envelope: { v: 1, requestId: crypto.randomUUID(), target, input: dbReadInput },
                authentication: qualifiedAuth,
            }));
            expect(qualifiedGuestCarrier).toMatchObject({ kind: 'admitted', role: 'use', actorAccountId: guest.id, machineId: machine.id });
            expect((await app.inject({
                method: 'GET',
                url: `/v1/artifacts/${receiptContent.id}`,
                headers: { 'x-test-user-id': guest.id, ...protocolHeaders },
            })).statusCode).toBe(200);

            // (c) Restricted Team authenticationPolicy on guestTeam: account_automation, present_user without
            //     matching evidence, AND direct artifact read (withArtifactSourceReadersInTx) are ALL refused,
            //     while present_user WITH matching evidence is admitted!
            await db.team.update({
                where: { id: guestTeam.id },
                data: { authenticationPolicy: { v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }] } },
            });
            const automationAuth = { authenticationAuthority: 'account_automation' as const };
            for (const refusedAuth of [automationAuth, qualifiedAuth]) {
                expect((await inTx(tx => readDeploymentEnvironmentInTx(tx, guest.id, { serverId, environmentId: environment.id }, refusedAuth))).ok).toBe(false);
                expect((await inTx(tx => readDeploymentReceiptInTx(tx, guest.id, { serverId, environmentId: environment.id, deploymentId: receipt.id }, refusedAuth))).ok).toBe(false);
                const refusedCarrier = await inTx(tx => resolveExternalActionExecutionMachineAdmissionInTx(tx, {
                    actorAccountId: guest.id,
                    machineId: machine.id,
                    actionId: 'action.invoke',
                    envelope: { v: 1, requestId: crypto.randomUUID(), target, input: dbReadInput },
                    authentication: refusedAuth,
                }));
                expect(refusedCarrier).toEqual({ kind: 'denied', code: 'access_denied' });
            }
            // M-1: direct artifact read path (withArtifactSourceReadersInTx) refuses Guest under restricted Team policy.
            expect((await app.inject({
                method: 'GET',
                url: `/v1/artifacts/${receiptContent.id}`,
                headers: { 'x-test-user-id': guest.id, ...protocolHeaders },
            })).statusCode).toBe(404);

            // Matching sign-in evidence satisfies the restricted Team policy on Link-grant and carrier admission!
            const matchingEvidenceAuth = {
                authenticationAuthority: 'present_user' as const,
                authenticationEvidence: [{ kind: 'home_method' as const, methodId: 'key_challenge' as const, verifiedAtMs: Date.now() }],
            };
            expect((await inTx(tx => loadDeploymentEnvironmentForReadInTx(tx, guest.id, serverId, environment.id, matchingEvidenceAuth, {
                linkGrant: { kind: 'link', targetLinkId: link.id },
            }))).ok).toBe(true);
            expect(await inTx(tx => resolveExternalActionExecutionMachineAdmissionInTx(tx, {
                actorAccountId: guest.id,
                machineId: machine.id,
                actionId: 'action.invoke',
                envelope: { v: 1, requestId: crypto.randomUUID(), target, input: dbReadInput },
                authentication: matchingEvidenceAuth,
            }))).toMatchObject({ kind: 'admitted', role: 'use', actorAccountId: guest.id, machineId: machine.id });
        });
    });

    it('Q020 M1 (plain mode): refuses environment.contentArtifactId directly and via signed deploymentChildArtifactRead while admitting Link and Receipt reads', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
        const ownerTeam = await db.team.create({ data: { name: 'Plain M1 Owners' } });
        await db.teamMembership.create({ data: { teamId: ownerTeam.id, accountId: owner.id, role: 'owner' } });
        const machine = await createMachine(owner.id, `inst-plain-m1-${crypto.randomUUID()}`);
        const sourceId = crypto.randomUUID();
        await db.projectSource.create({
            data: {
                id: sourceId,
                name: 'plain-m1-project',
                owner: { kind: 'team', teamId: ownerTeam.id },
                attachments: [],
                audience: [],
                revision: 1,
                createdByAccountId: owner.id,
            },
        });
        const createPlainDeploymentArtifact = async (kind: string, storedKind: string, label: string) => {
            const header = privacyKit.decodeBase64(encodePlainArtifactStoredContent({ v: 1, kind, title: label }));
            const body = privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, kind, label }) }));
            const artifact = await db.artifact.create({
                data: {
                    id: crypto.randomUUID(),
                    accountId: owner.id,
                    kind: storedKind,
                    header: new Uint8Array(header),
                    body: new Uint8Array(body),
                    dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)),
                    headerVersion: 1,
                    bodyVersion: 1,
                },
            });
            await db.artifactGrant.create({
                data: {
                    principalKind: 'team',
                    artifactId: artifact.id,
                    teamId: ownerTeam.id,
                    accessLevel: 'admin',
                    createdByAccountId: owner.id,
                },
            });
            return {
                id: artifact.id,
                ref: { contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 },
            };
        };

        const envContent = await createPlainDeploymentArtifact(DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, 'plain-env');
        const linkAContent = await createPlainDeploymentArtifact(DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, 'plain-link-a');
        const receiptAContent = await createPlainDeploymentArtifact(DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, 'plain-receipt-a');

        const environment = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: sourceId,
                createdByAccountId: owner.id,
                controllerMachineId: machine.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'managers',
                dataEditorMode: 'chosen',
                dataAgentAccess: 'read',
                ...envContent.ref,
            },
        });
        const linkA = await db.deploymentTargetLink.create({
            data: {
                environmentId: environment.id,
                role: 'runtime',
                sourceKind: 'host',
                hostTargetId: 'own-server',
                targetKind: 'ownServer',
                state: 'deployed',
                createdByAccountId: owner.id,
                ...linkAContent.ref,
                machines: { create: [{ machineId: machine.id, installationId: machine.installationId, position: 0, state: 'active' }] },
            },
        });
        const receiptA = await db.deployment.create({
            data: {
                environmentId: environment.id,
                targetLinkId: linkA.id,
                operation: 'deploy',
                state: 'succeeded',
                requestKey: crypto.randomUUID(),
                requestedByAccountId: owner.id,
                actionOperationId: crypto.randomUUID(),
                ...receiptAContent.ref,
            },
        });
        await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: linkA.id } });
        await db.deploymentTargetLink.update({ where: { id: linkA.id }, data: { activeDeploymentId: receiptA.id } });

        await db.artifactGrant.create({
            data: {
                principalKind: 'account',
                artifactId: linkAContent.id,
                accountId: guest.id,
                accessLevel: 'view',
                createdByAccountId: owner.id,
            },
        });

        await withAuthenticatedTestApp(app => {
            artifactsRoutes(app);
            registerDeploymentRoutes(app);
        }, async app => {
            const readArtifact = (artifactId: string, accountId: string) =>
                app.inject({ method: 'GET', url: `/v1/artifacts/${artifactId}`, headers: { 'x-test-user-id': accountId, ...protocolHeaders } });

            // Plain-mode Guest gets 404 on Environment artifact, 200 on Link A and Receipt A.
            expect((await readArtifact(envContent.id, guest.id)).statusCode).toBe(404);
            expect((await readArtifact(linkAContent.id, guest.id)).statusCode).toBe(200);
            expect((await readArtifact(receiptAContent.id, guest.id)).statusCode).toBe(200);

            await withAuthenticatedTestApp(artifactsRoutes, async authenticated => {
                const token = await auth.createToken(guest.id, undefined, {
                    signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
                });
                const headers = { ...protocolHeaders, authorization: `Bearer ${token}` };
                const path = `/v1/artifacts/${linkAContent.id}`;
                const principal = { kind: 'account', accountId: guest.id } as const;
                const revision = () => db.artifact.findUniqueOrThrow({ where: { id: linkAContent.id },
                    select: { header: true, headerVersion: true, body: true, bodyVersion: true } });
                const where = { artifactId_accountId: { artifactId: linkAContent.id, accountId: guest.id } };
                for (const accessLevel of ['edit', 'admin'] as const) {
                    const current = await revision();
                    await db.artifactGrant.update({ where, data: { accessLevel } });
                    const update = await authenticated.inject({ method: 'POST', url: path, headers, payload: {
                        header: encodePlainArtifactStoredContent({ kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: 'Updated fixture label' }),
                        expectedHeaderVersion: current.headerVersion,
                        body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, label: 'Updated fixture label' }) }),
                        expectedBodyVersion: current.bodyVersion,
                    } });
                    const set = await authenticated.inject({ method: 'PUT', url: `${path}/access/grants`, headers,
                        payload: { artifactId: linkAContent.id, principal, accessLevel: 'view' } });
                    const remove = await authenticated.inject({ method: 'DELETE', url: `${path}/access/grants`, headers,
                        payload: { artifactId: linkAContent.id, principal } });
                    expect.soft(update.statusCode, `${accessLevel} content update`).toBe(403);
                    expect.soft(set.statusCode, `${accessLevel} grant update`).toBe(403);
                    expect.soft(remove.statusCode, `${accessLevel} grant removal`).toBe(403);
                    expect.soft((await revision()).headerVersion).toBe(current.headerVersion);
                    expect.soft((await revision()).bodyVersion).toBe(current.bodyVersion);
                }
                await db.artifactGrant.update({ where, data: { accessLevel: 'view' } });
            }, { authentication: 'real' });

            // Environment read and inventory list still succeed for Plain-mode Link-only Guest.
            const envRead = await inTx(tx => readDeploymentEnvironmentInTx(tx, guest.id, { serverId, environmentId: environment.id }));
            assert(envRead.ok);
            expect(envRead.targetLinks.map(l => l.id)).toEqual([linkA.id]);
            const envList = await inTx(tx => listDeploymentEnvironmentsInTx(tx, guest.id, { serverId }));
            assert(envList.ok);
            expect(envList.items.map(item => item.id)).toEqual([environment.id]);

            // Signed projection for Plain-mode Guest cannot fetch envContent.id via deploymentChildArtifactRead
            // in either readDeploymentDataQueryHttpPurpose (action.invoke) or readDeploymentNativeReadHttpPurpose (deployments.data.size / deployments.logs.read).
            const statementAction = parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1)!;
            const target = { kind: 'machine' as const, machineId: machine.id };
            const readInput = {
                action: statementAction,
                input: {
                    operation: 'statement.run',
                    mode: 'read',
                    target: {
                        kind: 'deployment_service' as const,
                        environment: { serverId, projectSourceId: sourceId, environmentId: environment.id },
                        deploymentId: receiptA.id,
                        targetLinkId: linkA.id,
                        serviceId: 'postgres',
                        database: 'app',
                    },
                    statement: { sql: 'SELECT 1', parameters: [] },
                },
            };
            const readEnvelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input: readInput };
            const mintedRead = await auth.mintExternalActionExecutionAuthorization({
                accountId: guest.id,
                serverIdentityId: serverId,
                authentication: { kind: 'account', tokenEpoch: guest.tokenEpoch },
                actionId: 'action.invoke',
                machineId: machine.id,
                target,
                requestId: readEnvelope.requestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(readEnvelope),
                deploymentReadAdmission: projectDeploymentReadAdmissionV1('action.invoke', readInput),
            });
            const signGet = (artifactId: string) => {
                const method = 'GET';
                const path = `/v1/artifacts/${artifactId}`;
                const machineSignature = signExternalActionMachineRequestV1({
                    authorizationToken: mintedRead.token,
                    effectActionId: mintedRead.binding.actionId,
                    target,
                    installationId: mintedRead.binding.installationId,
                    requestId: mintedRead.binding.requestId,
                    method,
                    path,
                    privateKey: machine.signingSecretKey,
                });
                return verifyExternalActionDomainExecutionRequest({
                    authorizationToken: mintedRead.token,
                    effectActionId: mintedRead.binding.actionId,
                    encodedTarget: encodeExternalActionResolvedTargetV1(target),
                    machineSignature,
                    method,
                    path,
                    body: undefined,
                });
            };
            expect(await signGet(envContent.id)).toBeNull();
            expect((await signGet(linkAContent.id))?.deploymentChildArtifactRead).toMatchObject({
                content: { contentArtifactId: linkAContent.id },
                requesterAccountId: guest.id,
            });
            expect((await signGet(receiptAContent.id))?.deploymentChildArtifactRead).toMatchObject({
                content: { contentArtifactId: receiptAContent.id },
                requesterAccountId: guest.id,
            });

            // Last, because a raw content write moves the Link Artifact past the version the Link row pins:
            // a non-owner who manages the Environment (owner-Team admin) still writes the Link through its Team custody grant.
            await withAuthenticatedTestApp(artifactsRoutes, async authenticated => {
                const path = `/v1/artifacts/${linkAContent.id}`;
                const revision = () => db.artifact.findUniqueOrThrow({ where: { id: linkAContent.id },
                    select: { headerVersion: true, bodyVersion: true } });
                const manager = await db.account.create({ data: { encryptionMode: 'plain' } });
                await db.teamMembership.create({ data: { teamId: ownerTeam.id, accountId: manager.id, role: 'admin' } });
                const managerToken = await auth.createToken(manager.id, undefined, {
                    signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
                });
                const before = await revision();
                const managed = await authenticated.inject({ method: 'POST', url: path,
                    headers: { ...protocolHeaders, authorization: `Bearer ${managerToken}` }, payload: {
                        header: encodePlainArtifactStoredContent({ kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: 'Manager label' }),
                        expectedHeaderVersion: before.headerVersion,
                        body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, label: 'Manager label' }) }),
                        expectedBodyVersion: before.bodyVersion,
                    } });
                expect(managed.statusCode, managed.body).toBe(200);
                expect(managed.json()).toMatchObject({ success: true });
                expect((await revision()).bodyVersion).toBe(before.bodyVersion + 1);
            }, { authentication: 'real' });
        });
    });

    it('N-2 preview-filter regression (L-1): Link-only Guest cannot probe preview filters when granted a Link other than previewTargetLinkId', async () => {
        const owner = await e2eeAccount();
        // The owner repairs historical Artifact keys through the current recipient's enrolled binding.
        const { accountId: guestId } = await createRotatedE2eeAccount();
        const ownerTeam = await db.team.create({ data: { name: 'Preview Filter Owners' } });
        await db.teamMembership.create({ data: { teamId: ownerTeam.id, accountId: owner.id, role: 'owner' } });
        const machine = await createMachine(owner.id, `inst-preview-filter-${crypto.randomUUID()}`);
        const sourceId = crypto.randomUUID();
        await db.projectSource.create({
            data: {
                id: sourceId,
                name: 'preview-filter-project',
                owner: { kind: 'team', teamId: ownerTeam.id },
                attachments: [],
                audience: [],
                revision: 1,
                createdByAccountId: owner.id,
            },
        });

        const templateEnvContent = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, 'template-env');
        const templateEnv = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: sourceId,
                createdByAccountId: owner.id,
                controllerMachineId: machine.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'managers',
                ...templateEnvContent.ref,
            },
        });

        const previewEnvContent = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, 'preview-env');
        const linkAContent = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, 'preview-link-a');
        const linkBContent = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, 'preview-link-b');
        const previewRepositoryId = sourceId;
        const previewPullRequestId = '42';

        const previewEnv = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: sourceId,
                createdByAccountId: owner.id,
                controllerMachineId: machine.id,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'managers',
                ...previewEnvContent.ref,
            },
        });
        const linkA = await db.deploymentTargetLink.create({
            data: {
                environmentId: previewEnv.id,
                role: 'data',
                sourceKind: 'plugin',
                pluginId: 'happier.neon',
                contributionLocalId: 'database',
                targetKind: 'managed',
                state: 'deployed',
                createdByAccountId: owner.id,
                ...linkAContent.ref,
            },
        });
        const linkB = await db.deploymentTargetLink.create({
            data: {
                environmentId: previewEnv.id,
                role: 'runtime',
                sourceKind: 'host',
                hostTargetId: 'own-server',
                targetKind: 'ownServer',
                state: 'deployed',
                createdByAccountId: owner.id,
                ...linkBContent.ref,
                machines: { create: [{ machineId: machine.id, installationId: machine.installationId, position: 0, state: 'active' }] },
            },
        });
        await db.deploymentEnvironment.update({
            where: { id: previewEnv.id },
            data: {
                purpose: 'preview',
                previewTemplateEnvironmentId: templateEnv.id,
                previewRepositoryId,
                previewPullRequestId,
                runtimeTargetLinkId: linkB.id,
                previewTargetLinkId: linkB.id,
            },
        });

        // Grant ONLY Link A (not previewTargetLinkId Link B) to Guest.
        await db.artifactGrant.create({
            data: {
                principalKind: 'account',
                artifactId: linkAContent.id,
                accountId: guestId,
                accessLevel: 'view',
                createdByAccountId: owner.id,
            },
        });

        await withAuthenticatedTestApp(app => {
            artifactsRoutes(app);
            registerDeploymentRoutes(app);
        }, async app => {
            await createWake(app, owner)();

            // Control (N1): unfiltered list returns previewEnv with its preview relation redacted for Link-A-only Guest.
            const unfiltered = await inTx(tx => listDeploymentEnvironmentsInTx(tx, guestId, {
                serverId,
                includeTotal: true,
            }));
            assert(unfiltered.ok);
            expect(unfiltered.items.map(item => item.id)).toEqual([previewEnv.id]);
            expect(unfiltered.totalCount).toBe(1);
            expect(unfiltered.items[0]).toMatchObject({
                id: previewEnv.id,
                purpose: 'standard',
            });
            expect(unfiltered.items[0]!.previewTemplateEnvironmentId).toBeUndefined();
            expect(unfiltered.items[0]!.previewRepositoryId).toBeUndefined();
            expect(unfiltered.items[0]!.previewPullRequestId).toBeUndefined();
            expect(unfiltered.items[0]!.previewTargetLinkId).toBeUndefined();

            // Guest granted Link A (not previewTargetLinkId Link B): omitted from preview-filtered list AND excluded from includeTotal!
            const byTemplate = await inTx(tx => listDeploymentEnvironmentsInTx(tx, guestId, {
                serverId,
                previewTemplateEnvironmentId: templateEnv.id,
                includeTotal: true,
            }));
            assert(byTemplate.ok);
            expect(byTemplate.items).toEqual([]);
            expect(byTemplate.totalCount).toBe(0);

            const byRepoAndPr = await inTx(tx => listDeploymentEnvironmentsInTx(tx, guestId, {
                serverId,
                previewRepositoryId,
                previewPullRequestIds: [previewPullRequestId],
                includeTotal: true,
            }));
            assert(byRepoAndPr.ok);
            expect(byRepoAndPr.items).toEqual([]);
            expect(byRepoAndPr.totalCount).toBe(0);

            // Grant Link B (the previewTargetLinkId) to the same Guest and seal its E2EE key.
            await db.artifactGrant.create({
                data: {
                    principalKind: 'account',
                    artifactId: linkBContent.id,
                    accountId: guestId,
                    accessLevel: 'view',
                    createdByAccountId: owner.id,
                },
            });
            await createWake(app, owner)();

            // Same Guest granted Link B now sees the preview Environment in both filters and includeTotal.
            const byTemplateAfter = await inTx(tx => listDeploymentEnvironmentsInTx(tx, guestId, {
                serverId,
                previewTemplateEnvironmentId: templateEnv.id,
                includeTotal: true,
            }));
            assert(byTemplateAfter.ok);
            expect(byTemplateAfter.items.map(item => item.id)).toEqual([previewEnv.id]);
            expect(byTemplateAfter.totalCount).toBe(1);

            const byRepoAndPrAfter = await inTx(tx => listDeploymentEnvironmentsInTx(tx, guestId, {
                serverId,
                previewRepositoryId,
                previewPullRequestIds: [previewPullRequestId],
                includeTotal: true,
            }));
            assert(byRepoAndPrAfter.ok);
            expect(byRepoAndPrAfter.items.map(item => item.id)).toEqual([previewEnv.id]);
            expect(byRepoAndPrAfter.totalCount).toBe(1);
        });
    });

    // SECURITY-1202-B32: composed negatives for the standalone Link View grant. A Link grant admits
    // exactly that Link's read (and its lineage after relink/Move inside the same Environment); it never
    // reaches a sibling Link or Environment, a write, another Machine action, another person, or survives
    // revocation; and only an Environment manager can mint it.
    describe('SECURITY-1202-B32 composed negatives', () => {
        type Account = Awaited<ReturnType<typeof e2eeAccount>>;
        type Attempt = Readonly<{ admitted: true; canWrite: boolean | undefined }> | Readonly<{ admitted: false; stage: 'carrier' | 'mint'; code: string }>;
        const statementAction = parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1)!;
        const telemetryAction = parseQualifiedPluginActionId('happier.telemetry/actions/issues/resolve')!;

        /** The real server pair the external Action route runs: carrier admission, then the signed mint. */
        async function attempt(actor: Account, machineId: string, actionId: string, input: object,
            authenticationAuthority: 'present_user' | 'account_automation' = 'present_user'): Promise<Attempt> {
            const target = { kind: 'machine' as const, machineId };
            const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input };
            const carrier = await inTx(tx => resolveExternalActionExecutionMachineAdmissionInTx(tx, {
                actorAccountId: actor.id, machineId, actionId, envelope, authentication: { authenticationAuthority },
            }));
            if (carrier.kind !== 'admitted') return { admitted: false, stage: 'carrier', code: carrier.code };
            try {
                const minted = await auth.mintExternalActionExecutionAuthorization({
                    accountId: actor.id, serverIdentityId: serverId,
                    authentication: { kind: 'account', tokenEpoch: actor.tokenEpoch },
                    actionId, machineId, target, requestId: envelope.requestId,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                    deploymentReadAdmission: projectDeploymentReadAdmissionV1(actionId, input),
                } as Parameters<typeof auth.mintExternalActionExecutionAuthorization>[0]);
                return { admitted: true, canWrite: minted.binding.deploymentDatabaseAccess?.summary.canWrite };
            } catch (error) {
                return { admitted: false, stage: 'mint', code: String((error as { code?: unknown }).code) };
            }
        }

        const dbRead = (environment: Readonly<{ sourceId: string; environmentId: string }>, deploymentId: string, targetLinkId: string) => ({
            action: statementAction,
            input: { operation: 'statement.run', mode: 'read', statement: { sql: 'SELECT 1', parameters: [] }, target: {
                kind: 'deployment_service' as const,
                environment: { serverId, projectSourceId: environment.sourceId, environmentId: environment.environmentId },
                deploymentId, targetLinkId, serviceId: 'postgres', database: 'app',
            } },
        });

        /** One deployed runtime Link (Link + active receipt) in its own Environment. */
        async function seedDeployedEnvironment(input: Readonly<{ owner: Account; teamId: string; sourceId: string; machine: Readonly<{ id: string; installationId: string }>; label: string }>) {
            const { owner, teamId, sourceId, machine, label } = input;
            const envContent = await createDeploymentArtifact(owner, teamId, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, `${label}-env`);
            const linkContent = await createDeploymentArtifact(owner, teamId, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, `${label}-link`);
            const receiptContent = await createDeploymentArtifact(owner, teamId, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, `${label}-receipt`);
            const environment = await db.deploymentEnvironment.create({ data: {
                projectSourceId: sourceId, createdByAccountId: owner.id, controllerMachineId: machine.id,
                protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', dataEditorMode: 'chosen', dataAgentAccess: 'read',
                principals: { create: [
                    { purpose: 'deploy', principalKind: 'account', principalId: owner.id, createdByAccountId: owner.id },
                    { purpose: 'dataEdit', principalKind: 'account', principalId: owner.id, createdByAccountId: owner.id },
                ] },
                ...envContent.ref,
            } });
            const link = await db.deploymentTargetLink.create({ data: {
                environmentId: environment.id, role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server', targetKind: 'ownServer',
                state: 'deployed', createdByAccountId: owner.id, ...linkContent.ref,
                machines: { create: [{ machineId: machine.id, installationId: machine.installationId, position: 0, state: 'active' }] },
            } });
            const receipt = await db.deployment.create({ data: {
                environmentId: environment.id, targetLinkId: link.id, operation: 'deploy', state: 'succeeded',
                requestKey: crypto.randomUUID(), requestedByAccountId: owner.id, actionOperationId: crypto.randomUUID(), ...receiptContent.ref,
            } });
            await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: link.id } });
            await db.deploymentTargetLink.update({ where: { id: link.id }, data: { activeDeploymentId: receipt.id } });
            return { environmentId: environment.id, sourceId, link, linkContent, receipt };
        }

        it('admits native statistics setup with editing off and refuses a read-only agent and a Link-only guest at Home', async () => {
            const owner = await e2eeAccount();
            const team = await db.team.create({ data: { name: 'Statistics setup' } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
            const machine = await createMachine(owner.id, `inst-stats-${crypto.randomUUID()}`, team.id);
            const sourceId = crypto.randomUUID();
            await db.projectSource.create({ data: { id: sourceId, name: 'stats-project', owner: { kind: 'team', teamId: team.id },
                attachments: [], audience: [], revision: 1, createdByAccountId: owner.id } });
            const deployed = await seedDeployedEnvironment({ owner, teamId: team.id, sourceId, machine, label: 'native-stats' });
            await db.deploymentEnvironment.update({ where: { id: deployed.environmentId }, data: { dataEditorMode: 'off' } });
            const read = dbRead(deployed, deployed.receipt.id, deployed.link.id);
            const input = { action: parseQualifiedPluginActionId(DATABASE_STATS_ENABLE_ACTION_ID_V1)!,
                input: { operation: 'stats.enable', target: read.input.target } };
            const target = { kind: 'machine' as const, machineId: machine.id };
            async function mint(actor: Account, callerAuthority: 'present_user' | 'account_automation') {
                const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input };
                const carrier = await inTx(tx => resolveExternalActionExecutionMachineAdmissionInTx(tx, {
                    actorAccountId: actor.id, machineId: machine.id, actionId: 'action.invoke', envelope,
                    authentication: { authenticationAuthority: callerAuthority },
                }));
                if (carrier.kind !== 'admitted') throw new Error(`Statistics test carrier refused (${carrier.code})`);
                return auth.mintExternalActionExecutionAuthorization({
                    accountId: actor.id, serverIdentityId: serverId,
                    authentication: { kind: 'account', tokenEpoch: actor.tokenEpoch },
                    actionId: 'action.invoke', machineId: machine.id, admittedMachineRole: carrier.role, target, requestId: envelope.requestId,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                    deploymentReadAdmission: projectDeploymentReadAdmissionV1('action.invoke', input),
                } as Parameters<typeof auth.mintExternalActionExecutionAuthorization>[0], { callerAuthority });
            }
            const resolveApproval = createDeploymentApprovalScopeResolverV1(async () => {
                throw new Error('Review must consume the Home decision without reading the Environment again');
            });
            const review = (authorization: Awaited<ReturnType<typeof mint>>, authority: 'present_user' | 'account_automation') =>
                resolveApproval({ actionId: DATABASE_STATS_ENABLE_ACTION_ID_V1, input: input.input, phase: 'prepare',
                    context: { surface: authority === 'present_user' ? 'cli' : 'agent', authority,
                        externalActionExecutionAuthorization: authorization } });
            expect(await attempt(owner, machine.id, 'action.invoke', read)).toEqual({ admitted: true, canWrite: false });
            const manager = await mint(owner, 'present_user');
            expect(manager.binding).toMatchObject({ admittedMachineRole: 'manage',
                deploymentDatabaseAccess: { nativeStatisticsSetup: true, summary: { canRead: true, canWrite: true } } });
            await expect(review(manager, 'present_user')).resolves.toMatchObject({ scope: { kind: 'environment',
                environmentId: deployed.environmentId }, targetApproval: { databaseAgentLevel: 'read' } });

            const agent = await mint(owner, 'account_automation');
            expect(agent.binding.deploymentDatabaseAccess).toMatchObject({ nativeStatisticsSetup: true,
                summary: { canRead: true, canWrite: false, reason: 'database_agent_access_read_only' } });
            await expect(review(agent, 'account_automation')).resolves.toMatchObject({ ok: false, errorCode: 'database_agent_access_read_only' });

            const guest = await e2eeAccount();
            await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: deployed.linkContent.id,
                accountId: guest.id, accessLevel: 'view', createdByAccountId: owner.id } });
            const linkGuest = await mint(guest, 'present_user');
            expect(linkGuest.binding).toMatchObject({ admittedMachineRole: 'use', deploymentDatabaseAccess: { nativeStatisticsSetup: true,
                summary: { canRead: true, canWrite: false, reason: 'database_statistics_manage_required' } } });
            await expect(review(linkGuest, 'present_user')).resolves.toMatchObject({ ok: false, errorCode: 'database_statistics_manage_required' });
        });

        it('refuses the databases of an Environment to a Team guest who may only read its Project Source', async () => {
            const owner = await e2eeAccount();
            const member = await e2eeAccount();
            const sourceReader = await e2eeAccount();
            const team = await db.team.create({ data: { name: 'Source reader' } });
            await db.teamMembership.createMany({ data: [
                { teamId: team.id, accountId: owner.id, role: 'owner' },
                { teamId: team.id, accountId: member.id, role: 'member' },
                { teamId: team.id, accountId: sourceReader.id, role: 'guest' },
            ] });
            const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('Source readers') } });
            const membership = await db.teamMembership.findUniqueOrThrow({ where: { teamId_accountId: { teamId: team.id, accountId: sourceReader.id } } });
            await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: membership.id } });
            const machineOwner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const machine = await createMachine(machineOwner.id, `inst-source-reader-${crypto.randomUUID()}`);
            // Both may use the computer, so only the Project decides who reads the database.
            await db.machine.update({ where: { id: machine.id }, data: {
                metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
                    homeDir: '/home/owner', happyHomeDir: '/home/owner/.happier' }),
                dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64') } });
            await db.machineGrant.createMany({ data: [
                { machineId: machine.id, principalKind: 'team', teamId: team.id, accessLevel: 'view', createdByAccountId: machineOwner.id },
                { machineId: machine.id, principalKind: 'group', teamGroupId: group.id, accessLevel: 'view', createdByAccountId: machineOwner.id },
            ] });
            const sourceId = crypto.randomUUID();
            await db.projectSource.create({ data: { id: sourceId, name: 'source-reader', owner: { kind: 'team', teamId: team.id }, attachments: [],
                audience: [{ principal: { kind: 'group', teamId: team.id, groupId: group.id }, level: 'view' }],
                revision: 1, createdByAccountId: owner.id } });
            const deployed = await seedDeployedEnvironment({ owner, teamId: team.id, sourceId, machine, label: 'source-reader' });
            const managedContent = await createDeploymentArtifact(owner, team.id, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1,
                DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, 'source-reader-managed');
            const contribution = { pluginId: 'happier.neon', contributionId: 'database' };
            const managedLink = await db.deploymentTargetLink.create({ data: { environmentId: deployed.environmentId, role: 'data',
                sourceKind: 'plugin', pluginId: contribution.pluginId, contributionLocalId: contribution.contributionId,
                targetKind: 'managed', state: 'deployed', createdByAccountId: owner.id, ...managedContent.ref } });
            const service = dbRead(deployed, deployed.receipt.id, deployed.link.id);
            const managed = { action: statementAction, input: { ...service.input, target: { kind: 'managed_deployment' as const,
                environment: service.input.target.environment, targetLinkId: managedLink.id, contribution,
                platformProjectId: 'project-1', branchId: 'main', database: 'app' } } };

            expect(await inTx(tx => resolveDeploymentEnvironmentAdmissionInTx(tx, sourceReader.id, { serverId, projectSourceId: sourceId }))).toMatchObject({ ok: true });
            for (const [label, input] of [['service database', service], ['managed database', managed]] as const) {
                expect(await attempt(member, machine.id, 'action.invoke', input), label).toEqual({ admitted: true, canWrite: false });
                for (const authority of ['present_user', 'account_automation'] as const) {
                    expect(await attempt(sourceReader, machine.id, 'action.invoke', input, authority), `${label}, ${authority}`)
                        .toEqual({ admitted: false, stage: 'mint', code: 'credential_scope_denied' });
                }
            }
        });

        it('confines a Link grant to its Link, read-only, its lineage, and the current grant; another person never reaches it', async () => {
            const owner = await e2eeAccount();
            const guest = await createEnrolledGuest();
            const outsider = await e2eeAccount();
            const guestTeamPeer = await e2eeAccount();
            const siblingGrantee = await e2eeAccount();
            const stranger = await e2eeAccount();
            const ownerTeam = await db.team.create({ data: { name: 'B32 Owners' } });
            await db.teamMembership.create({ data: { teamId: ownerTeam.id, accountId: owner.id, role: 'owner' } });
            // The Guest's Team: the Guest is in the granted Group; a peer of the same Team is not.
            const guestTeam = await db.team.create({ data: { name: 'B32 Guests' } });
            await db.teamMembership.createMany({ data: [
                { teamId: guestTeam.id, accountId: owner.id, role: 'owner' },
                { teamId: guestTeam.id, accountId: guest.id, role: 'member' },
                { teamId: guestTeam.id, accountId: guestTeamPeer.id, role: 'member' },
            ] });
            const guestGroup = await db.teamGroup.create({ data: { teamId: guestTeam.id, name: storedPlainPrivateLabel('B32 Link Guests') } });
            const guestMembership = await db.teamMembership.findUniqueOrThrow({ where: { teamId_accountId: { teamId: guestTeam.id, accountId: guest.id } } });
            await db.teamGroupMembership.create({ data: { teamId: guestTeam.id, teamGroupId: guestGroup.id, teamMembershipId: guestMembership.id } });
            const machine = await createMachine(owner.id, `inst-b32-${crypto.randomUUID()}`, ownerTeam.id);
            // A Machine owned by another person, shared with the owner's Team so the manager may Move onto it.
            const machineOwner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const strangerMachine = { id: `machine-${crypto.randomUUID()}`, installationId: `inst-b32-stranger-${crypto.randomUUID()}` };
            await db.machine.create({ data: { id: strangerMachine.id, accountId: machineOwner.id,
                metadata: encodePlainMachineStoredContent({ host: 'stranger', platform: 'linux', happyCliVersion: 'test',
                    homeDir: '/home/stranger', happyHomeDir: '/home/stranger/.happier' }),
                dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
                installationId: strangerMachine.installationId,
                installationMlDsa65PublicKey: privacyKit.encodeBase64(installationKeyPairFixture().publicKey),
                active: true, lastActiveAt: new Date() } });
            await db.machineGrant.create({ data: { machineId: strangerMachine.id, principalKind: 'team', teamId: ownerTeam.id,
                accessLevel: 'admin', createdByAccountId: machineOwner.id } });
            const sourceId = crypto.randomUUID();
            await db.projectSource.create({ data: { id: sourceId, name: 'b32-project', owner: { kind: 'team', teamId: ownerTeam.id },
                attachments: [], audience: [], revision: 1, createdByAccountId: owner.id } });
            const primary = await seedDeployedEnvironment({ owner, teamId: ownerTeam.id, sourceId, machine, label: 'primary' });
            const sibling = await seedDeployedEnvironment({ owner, teamId: ownerTeam.id, sourceId, machine, label: 'sibling' });
            // A different Project owned by another Team and person, on the same Machine.
            const otherTeam = await db.team.create({ data: { name: 'B32 Other Project Team' } });
            await db.teamMembership.create({ data: { teamId: otherTeam.id, accountId: stranger.id, role: 'owner' } });
            await db.machineGrant.create({ data: { machineId: machine.id, principalKind: 'team', teamId: otherTeam.id, accessLevel: 'view', createdByAccountId: owner.id } });
            const otherSourceId = crypto.randomUUID();
            await db.projectSource.create({ data: { id: otherSourceId, name: 'b32-other', owner: { kind: 'team', teamId: otherTeam.id },
                attachments: [], audience: [], revision: 1, createdByAccountId: stranger.id } });
            const other = await seedDeployedEnvironment({ owner: stranger, teamId: otherTeam.id, sourceId: otherSourceId, machine, label: 'other' });

            await db.artifactGrant.create({ data: { principalKind: 'group', artifactId: primary.linkContent.id, teamGroupId: guestGroup.id,
                accessLevel: 'view', createdByAccountId: owner.id } });
            // A recipient of a different Link (the sibling Environment's).
            await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: sibling.linkContent.id, accountId: siblingGrantee.id,
                accessLevel: 'view', createdByAccountId: owner.id } });

            const primaryRead = dbRead(primary, primary.receipt.id, primary.link.id);
            // Positive control: the Guest reads exactly their Link's database, read-only.
            expect(await attempt(guest, machine.id, 'action.invoke', primaryRead)).toEqual({ admitted: true, canWrite: false });
            expect(await attempt(guest, machine.id, 'action.invoke', primaryRead, 'account_automation')).toEqual({ admitted: true, canWrite: false });

            // 1. Another Link: the sibling Environment's Link, a different Project's Link, and crafted mixes of
            //    the granted Link with another Link's receipt or Environment.
            for (const [label, input] of [
                ['sibling Environment Link', dbRead(sibling, sibling.receipt.id, sibling.link.id)],
                ['other Project Link', dbRead(other, other.receipt.id, other.link.id)],
                ['granted Link + sibling receipt', dbRead(primary, sibling.receipt.id, primary.link.id)],
                ['sibling Environment + granted Link', dbRead(sibling, primary.receipt.id, primary.link.id)],
                ['granted Environment + sibling Link', dbRead(primary, sibling.receipt.id, sibling.link.id)],
            ] as const) {
                expect(await attempt(guest, machine.id, 'action.invoke', input), label).toMatchObject({ admitted: false });
            }
            for (const [label, environment, link] of [
                ['sibling health', sibling, sibling.link], ['other Project health', other, other.link],
                ['sibling Environment + granted Link health', sibling, primary.link],
            ] as const) {
                const health = { serverId, environmentId: environment.environmentId, targetLinkId: link.id, machineId: machine.id };
                expect(await attempt(guest, machine.id, 'deployments.health.current', health), label).toMatchObject({ admitted: false });
            }
            for (const environment of [sibling, other]) {
                expect((await inTx(tx => readDeploymentEnvironmentInTx(tx, guest.id, { serverId, environmentId: environment.environmentId }))).ok).toBe(false);
                expect((await inTx(tx => listDeploymentReceiptsInTx(tx, guest.id, { serverId, environmentId: environment.environmentId }))).ok).toBe(false);
                expect((await inTx(tx => readDeploymentReceiptInTx(tx, guest.id, { serverId, environmentId: environment.environmentId, deploymentId: environment.receipt.id }))).ok).toBe(false);
            }

            // 2. No reach beyond the Link's read: a write stays unsigned for writing, and another plugin's
            //    Action or a Machine-local database on the carrier Machine is refused at carrier admission.
            const writeInput = { action: statementAction, input: { operation: 'statement.run', mode: 'write', executionMode: 'transaction',
                target: primaryRead.input.target, statements: [{ sql: 'DELETE FROM t', parameters: [] }] } };
            expect(await attempt(guest, machine.id, 'action.invoke', writeInput)).toEqual({ admitted: true, canWrite: false });
            expect(await attempt(guest, machine.id, 'action.invoke', { action: telemetryAction, input: { issueId: 'issue-1' } }))
                .toMatchObject({ admitted: false, stage: 'carrier' });
            expect(await attempt(guest, machine.id, 'action.invoke', { action: statementAction, input: { operation: 'statement.run', mode: 'read',
                target: { kind: 'manual', associationId: 'local-db' }, statement: { sql: 'SELECT 1', parameters: [] } } }))
                .toMatchObject({ admitted: false, stage: 'carrier' });

            // 5. Other people: another Account (and its agent), a peer in the Guest's Team outside the Group,
            //    and a recipient of a different Link.
            for (const [label, actor, authority] of [
                ['another Account', outsider, 'present_user'], ['agent of another Account', outsider, 'account_automation'],
                ['Guest Team peer outside the Group', guestTeamPeer, 'present_user'],
                ['agent of that peer', guestTeamPeer, 'account_automation'],
                ['recipient of a different Link', siblingGrantee, 'present_user'],
            ] as const) {
                expect(await attempt(actor, machine.id, 'action.invoke', primaryRead, authority), label).toMatchObject({ admitted: false });
                expect((await inTx(tx => readDeploymentEnvironmentInTx(tx, actor.id, { serverId, environmentId: primary.environmentId }))).ok, label).toBe(false);
            }
            // The different Link's recipient keeps exactly their own Link.
            expect(await attempt(siblingGrantee, machine.id, 'action.invoke', dbRead(sibling, sibling.receipt.id, sibling.link.id)))
                .toEqual({ admitted: true, canWrite: false });

            await withAuthenticatedTestApp(app => {
                artifactsRoutes(app);
                registerDeploymentRoutes(app);
            }, async app => {
                // 6. A View grantee cannot mint or widen a grant.
                const guestShares = await app.inject({ method: 'PUT', url: `/v1/artifacts/${primary.linkContent.id}/access/grants`,
                    headers: { 'x-test-user-id': guest.id, ...protocolHeaders },
                    payload: { artifactId: primary.linkContent.id, principal: { kind: 'account', accountId: outsider.id }, accessLevel: 'view' } });
                expect(guestShares.statusCode).toBe(403);

                // 3. Move to another person's Machine keeps the lineage and widens nothing.
                const link2Content = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, 'primary-link-2');
                const currentEnv = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: primary.environmentId } });
                const moved = await app.inject({ method: 'POST', url: `/v1/deployments/environments/${primary.environmentId}/targets`,
                    headers: { 'x-test-user-id': owner.id, ...protocolHeaders },
                    payload: { serverId, environmentId: primary.environmentId, expectedRevision: currentEnv.revision,
                        replacesLinkId: primary.link.id, expectedTargetLinkRevision: primary.link.revision, requestKey: crypto.randomUUID(),
                        role: 'runtime', targetId: 'own-server', ...link2Content.ref,
                        machines: [{ machineId: strangerMachine.id, installationId: strangerMachine.installationId }] } });
                expect(moved.statusCode, moved.body).toBe(200);
                const movedBody = DeploymentTargetLinkResultV1Schema.parse(moved.json());
                assert(movedBody.ok);
                await db.deploymentTargetLink.update({ where: { id: movedBody.targetLinkId }, data: { state: 'deployed' } });
                await db.deploymentTargetLinkMachine.updateMany({ where: { targetLinkId: movedBody.targetLinkId }, data: { state: 'active' } });
                const receipt2Content = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, 'primary-receipt-2');
                const receipt2 = await db.deployment.create({ data: { environmentId: primary.environmentId, targetLinkId: movedBody.targetLinkId,
                    operation: 'deploy', state: 'succeeded', requestKey: crypto.randomUUID(), requestedByAccountId: owner.id,
                    actionOperationId: crypto.randomUUID(), ...receipt2Content.ref } });
                await db.deploymentTargetLink.update({ where: { id: movedBody.targetLinkId }, data: { activeDeploymentId: receipt2.id } });
                const movedRead = dbRead(primary, receipt2.id, movedBody.targetLinkId);
                expect(await attempt(guest, strangerMachine.id, 'action.invoke', movedRead)).toEqual({ admitted: true, canWrite: false });
                // Seal E2EE receipt key envelopes owed to the Link-only Guest across the lineage (as on wake repair).
                await createWake(app, owner)();
                // Historical receipts of the lineage stay readable (owner ruling 11-30).
                expect((await inTx(tx => readDeploymentReceiptInTx(tx, guest.id, { serverId, environmentId: primary.environmentId, deploymentId: primary.receipt.id }))).ok).toBe(true);
                // The other person's Machine admits nothing else for the Guest or for outsiders.
                expect(await attempt(guest, strangerMachine.id, 'action.invoke', { action: telemetryAction, input: { issueId: 'issue-1' } }))
                    .toMatchObject({ admitted: false, stage: 'carrier' });
                expect(await attempt(guest, strangerMachine.id, 'action.invoke', primaryRead)).toMatchObject({ admitted: false });
                expect(await attempt(outsider, strangerMachine.id, 'action.invoke', movedRead)).toMatchObject({ admitted: false });

                // 4. Revocation on the current head takes effect at the next admission, for the head and its history.
                const revoked = await app.inject({ method: 'DELETE', url: `/v1/artifacts/${link2Content.id}/access/grants`,
                    headers: { 'x-test-user-id': owner.id, ...protocolHeaders },
                    payload: { artifactId: link2Content.id, principal: { kind: 'group', teamId: guestTeam.id, groupId: guestGroup.id } } });
                expect(revoked.statusCode, revoked.body).toBe(200);
                expect(await attempt(guest, strangerMachine.id, 'action.invoke', movedRead)).toMatchObject({ admitted: false });
                expect(await attempt(guest, machine.id, 'action.invoke', primaryRead)).toMatchObject({ admitted: false });
                expect((await inTx(tx => readDeploymentEnvironmentInTx(tx, guest.id, { serverId, environmentId: primary.environmentId }))).ok).toBe(false);
                expect((await inTx(tx => readDeploymentReceiptInTx(tx, guest.id, { serverId, environmentId: primary.environmentId, deploymentId: primary.receipt.id }))).ok).toBe(false);

                // 3. A deployment linked in another Project never inherits this Environment's Link grants.
                expect((await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: other.link.id } })).predecessorTargetLinkId).toBeNull();
            });
        });

        it('refuses a Link grant minted or changed by a Team member who does not manage the Environment', async () => {
            const owner = await e2eeAccount();
            const member = await e2eeAccount();
            const outsider = await e2eeAccount();
            const ownerTeam = await db.team.create({ data: { name: 'B32 Mint Owners' } });
            await db.teamMembership.createMany({ data: [
                { teamId: ownerTeam.id, accountId: owner.id, role: 'owner' },
                { teamId: ownerTeam.id, accountId: member.id, role: 'member' },
            ] });
            // The member's own Team, which includes an outside person.
            const memberTeam = await db.team.create({ data: { name: 'B32 Member Friends' } });
            await db.teamMembership.createMany({ data: [
                { teamId: memberTeam.id, accountId: member.id, role: 'owner' },
                { teamId: memberTeam.id, accountId: outsider.id, role: 'member' },
            ] });
            const machine = await createMachine(owner.id, `inst-b32-mint-${crypto.randomUUID()}`, ownerTeam.id);
            const sourceId = crypto.randomUUID();
            await db.projectSource.create({ data: { id: sourceId, name: 'b32-mint', owner: { kind: 'team', teamId: ownerTeam.id },
                attachments: [], audience: [], revision: 1, createdByAccountId: owner.id } });
            const primary = await seedDeployedEnvironment({ owner, teamId: ownerTeam.id, sourceId, machine, label: 'mint' });
            const loaded = await inTx(tx => readDeploymentEnvironmentInTx(tx, member.id, { serverId, environmentId: primary.environmentId }));
            // Not an Environment manager (here not even a Source reader), yet a Team-admin custody grant covers the Link Artifact.
            expect(loaded.ok && loaded.environment.capabilities.manage).toBeFalsy();
            const read = dbRead(primary, primary.receipt.id, primary.link.id);
            expect(await attempt(outsider, machine.id, 'action.invoke', read)).toMatchObject({ admitted: false });

            await withAuthenticatedTestApp(app => {
                artifactsRoutes(app);
                registerDeploymentRoutes(app);
            }, async app => {
                const minted = await app.inject({ method: 'PUT', url: `/v1/artifacts/${primary.linkContent.id}/access/grants`,
                    headers: { 'x-test-user-id': member.id, ...protocolHeaders },
                    payload: { artifactId: primary.linkContent.id, principal: { kind: 'team', teamId: memberTeam.id }, accessLevel: 'view' } });
                // The member-minted grant must neither land nor admit the outside person to the database.
                expect({ status: minted.statusCode, outsider: await attempt(outsider, machine.id, 'action.invoke', read) })
                    .toMatchObject({ status: 403, outsider: { admitted: false } });
            });
        });

        it('refuses kind-laundering a Link Artifact through a signed-in link (F1) while allowing unclassified row labelling', async () => {
            const owner = await e2eeAccount();
            const member = await e2eeAccount();
            const outsider = await e2eeAccount();
            const ownerTeam = await db.team.create({ data: { name: 'F1 Launder Owners' } });
            await db.teamMembership.createMany({ data: [
                { teamId: ownerTeam.id, accountId: owner.id, role: 'owner' },
                { teamId: ownerTeam.id, accountId: member.id, role: 'member' },
            ] });
            const machine = await createMachine(owner.id, `inst-f1-launder-${crypto.randomUUID()}`, ownerTeam.id);
            const sourceId = crypto.randomUUID();
            await db.projectSource.create({ data: { id: sourceId, name: 'f1-launder', owner: { kind: 'team', teamId: ownerTeam.id },
                attachments: [], audience: [], revision: 1, createdByAccountId: owner.id } });
            // Member is the Link Artifact author (e.g. demoted Team admin or former personal owner),
            // yet does not manage the Environment now.
            const primary = await seedDeployedEnvironment({ owner: member, teamId: ownerTeam.id, sourceId, machine, label: 'launder' });
            const loaded = await inTx(tx => readDeploymentEnvironmentInTx(tx, member.id, { serverId, environmentId: primary.environmentId }));
            expect(loaded.ok && loaded.environment.capabilities.manage).toBeFalsy();
            const read = dbRead(primary, primary.receipt.id, primary.link.id);

            await withAuthenticatedTestApp(app => {
                artifactsRoutes(app);
                registerArtifactSignedInLinkRoutes(app);
                registerDeploymentRoutes(app);
            }, async app => {
                // Step 0: direct Link grant write is refused by B32.
                const directGrant = await app.inject({
                    method: 'PUT',
                    url: `/v1/artifacts/${primary.linkContent.id}/access/grants`,
                    headers: { 'x-test-user-id': member.id, ...protocolHeaders },
                    payload: { artifactId: primary.linkContent.id, principal: { kind: 'account', accountId: outsider.id }, accessLevel: 'view' },
                });
                expect(directGrant.statusCode, directGrant.body).toBe(403);

                // Step 1: attempt to flip the Link Artifact's stored kind to an unlisted kind hint.
                const flipOut = await app.inject({
                    method: 'POST',
                    url: `/v1/artifacts/${primary.linkContent.id}`,
                    headers: { 'x-test-user-id': member.id, ...protocolHeaders },
                    payload: { kind: 'v1:other:unlisted-hint.v1', expectedHeaderVersion: 1 },
                });

                // Step 2: attempt to mint a signed-in link on the Link Artifact.
                const lookupId = `f1-lookup-${crypto.randomUUID()}`;
                const mintLink = await app.inject({
                    method: 'POST',
                    url: '/v1/artifact-signed-in-links',
                    headers: { 'x-test-user-id': member.id, ...protocolHeaders },
                    payload: {
                        artifactId: primary.linkContent.id,
                        lookupId,
                        encryptedDataKey: sealPublicShareDataKeyV1({
                            dataKey: primary.linkContent.dataKey,
                            secret: 'A'.repeat(43),
                            randomBytes: tweetnacl.randomBytes,
                        }),
                    },
                });

                // Step 3: outsider attempts to join the signed-in link.
                const outsiderJoin = await app.inject({
                    method: 'POST',
                    url: `/v1/artifact-signed-in-links/${lookupId}/join`,
                    headers: { 'x-test-user-id': outsider.id, ...protocolHeaders },
                    payload: {
                        keyEnvelope: {
                            recipientAccountId: outsider.id,
                            encryptedDataKey: privacyKit.encodeBase64(sealEncryptedDataKeyEnvelopeV1({
                                suite: 'legacy',
                                purpose: 'artifact',
                                dataKey: primary.linkContent.dataKey,
                                recipientPublicKey: outsider.publicKey,
                                randomBytes: tweetnacl.randomBytes,
                            })),
                            recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(outsider.publicKey),
                        },
                    },
                });

                // Step 4: author revokes any signed-in link.
                await app.inject({
                    method: 'DELETE',
                    url: `/v1/artifact-signed-in-links/${primary.linkContent.id}`,
                    headers: { 'x-test-user-id': member.id, ...protocolHeaders },
                });

                // Step 5: author attempts to flip the kind back to the Link stored kind.
                await app.inject({
                    method: 'POST',
                    url: `/v1/artifacts/${primary.linkContent.id}`,
                    headers: { 'x-test-user-id': member.id, ...protocolHeaders },
                    payload: { kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, expectedHeaderVersion: 1 },
                });

                // Step 6: outsider must NOT be admitted and must hold NO ArtifactGrant on the Link Artifact;
                // the kind flip itself must have been refused.
                expect({
                    flipOutStatus: flipOut.statusCode,
                    mintLinkStatus: mintLink.statusCode,
                    outsiderJoinStatus: outsiderJoin.statusCode,
                    outsiderGrantCount: await db.artifactGrant.count({
                        where: { artifactId: primary.linkContent.id, principalKind: 'account', accountId: outsider.id },
                    }),
                    outsiderAdmission: await attempt(outsider, machine.id, 'action.invoke', read),
                }).toMatchObject({
                    flipOutStatus: 400,
                    mintLinkStatus: 400,
                    outsiderJoinStatus: 404,
                    outsiderGrantCount: 0,
                    outsiderAdmission: { admitted: false },
                });

                // Labelling an unclassified (kind: null) Artifact as a deployment Artifact kind stays allowed.
                const unclassifiedKey = tweetnacl.randomBytes(32);
                const unclassified = await db.artifact.create({
                    data: {
                        id: crypto.randomUUID(),
                        accountId: owner.id,
                        kind: null,
                        header: new Uint8Array(await sealSessionDataKeyBundleV0({ v: 1 }, unclassifiedKey)),
                        body: new Uint8Array(await sealSessionDataKeyBundleV0({ v: 1 }, unclassifiedKey)),
                        dataEncryptionKey: new Uint8Array(sealEncryptedDataKeyEnvelopeV1({
                            suite: 'legacy',
                            purpose: 'artifact',
                            dataKey: unclassifiedKey,
                            recipientPublicKey: owner.publicKey,
                            randomBytes: tweetnacl.randomBytes,
                        })),
                        headerVersion: 1,
                        bodyVersion: 1,
                    },
                });
                const labelled = await app.inject({
                    method: 'POST',
                    url: `/v1/artifacts/${unclassified.id}`,
                    headers: { 'x-test-user-id': owner.id, ...protocolHeaders },
                    payload: { kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, expectedHeaderVersion: 1 },
                });
                expect(labelled.statusCode, labelled.body).toBe(200);
                expect((await db.artifact.findUniqueOrThrow({ where: { id: unclassified.id }, select: { kind: true } })).kind)
                    .toBe(DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1);
            });
        });

        it('refuses signed-in link minting on a plain-mode deployment Link Artifact even when its plain header is rewritten to a shareable kind (ORCHTOP-SEC-BATCH-1207)', async () => {
            const plainOwner = await db.account.create({
                data: {
                    publicKey: `pk-plain-f1-${crypto.randomUUID()}`,
                    encryptionMode: 'plain',
                    encryptionModeUpdatedAt: new Date(),
                },
            });
            const artifactId = crypto.randomUUID();
            const forgedHeader = encodePlainArtifactStoredContent({ title: 'Forged document' });
            const forgedBody = encodePlainArtifactStoredContent({ body: 'forged markdown' });
            await db.artifact.create({
                data: {
                    id: artifactId,
                    accountId: plainOwner.id,
                    kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1,
                    header: new Uint8Array(privacyKit.decodeBase64(forgedHeader)),
                    body: new Uint8Array(privacyKit.decodeBase64(forgedBody)),
                    dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)),
                    headerVersion: 1,
                    bodyVersion: 1,
                },
            });

            await withAuthenticatedTestApp(app => {
                artifactsRoutes(app);
                registerArtifactSignedInLinkRoutes(app);
            }, async app => {
                const lookupId = `forged-plain-link-${crypto.randomUUID()}`;
                const mint = await app.inject({
                    method: 'POST',
                    url: '/v1/artifact-signed-in-links',
                    headers: { 'x-test-user-id': plainOwner.id, ...protocolHeaders },
                    payload: { artifactId, lookupId },
                });
                expect(mint.statusCode, mint.body).toBe(400);
                expect(mint.json()).toMatchObject({ error: 'artifact_kind_not_shareable' });
                expect(await db.artifactSignedInLink.count({ where: { artifactId } })).toBe(0);
            });
        });

        it.each([
            { role: 'owner', mayManage: true },
            { role: 'member', mayManage: false },
        ] as const)('uses the signed-in Team $role’s Environment permission for direct grants and folder placement', async ({ role, mayManage }) => {
            const owner = await e2eeAccount();
            const recipient = await e2eeAccount();
            const folderReader = await e2eeAccount();
            const sharingTeam = await db.team.create({ data: { name: 'Sharing team' } });
            await db.teamMembership.createMany({ data: [
                { teamId: sharingTeam.id, accountId: owner.id, role: 'owner' },
                { teamId: sharingTeam.id, accountId: recipient.id, role: 'member' },
                { teamId: sharingTeam.id, accountId: folderReader.id, role: 'member' },
            ] });
            const team = await db.team.create({ data: {
                name: 'Deployment team',
                authenticationPolicy: { v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }] },
            } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role } });
            const machine = await createMachine(owner.id, `inst-${crypto.randomUUID()}`, team.id);
            const source = await db.projectSource.create({ data: {
                id: crypto.randomUUID(), name: 'Service', owner: { kind: 'team', teamId: team.id },
                attachments: [], audience: [], revision: 1, createdByAccountId: owner.id,
            } });
            const { linkContent } = await seedDeployedEnvironment({ owner, teamId: team.id, sourceId: source.id, machine, label: 'Service' });
            const folder = await db.artifactSharedFolder.create({ data: { accountId: owner.id, name: 'Shared deployments' } });
            await db.artifactSharedFolderGrant.create({ data: {
                folderId: folder.id, principalKind: 'account', accountId: folderReader.id, accessLevel: 'view', createdByAccountId: owner.id,
            } });
            const token = await auth.createToken(owner.id, undefined, {
                signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
                authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }],
            });

            await withAuthenticatedTestApp(artifactsRoutes, async app => {
                const artifactId = linkContent.id;
                const url = `/v1/artifacts/${artifactId}`;
                const headers = { authorization: `Bearer ${token}`, ...protocolHeaders };
                const direct = await app.inject({
                    method: 'PUT', url: `${url}/access/grants`, headers,
                    payload: { artifactId, principal: { kind: 'account', accountId: recipient.id }, accessLevel: 'view' },
                });
                expect(direct.statusCode, direct.body).toBe(mayManage ? 200 : 403);
                if (!mayManage) expect(direct.json()).toEqual({ error: 'artifact_access_forbidden' });

                const payload = { folderId: folder.id };
                const preview = await app.inject({ method: 'POST', url: `${url}/folder/preview?includeAccessDowngrade=1`, headers, payload });
                const apply = await app.inject({ method: 'PUT', url: `${url}/folder`, headers, payload });
                const status = mayManage ? 200 : 403;
                expect({ preview: preview.statusCode, apply: apply.statusCode }, JSON.stringify([preview.json(), apply.json()]))
                    .toEqual({ preview: status, apply: status });
                if (mayManage) {
                    expect(preview.json()).toMatchObject({ currentFolderId: null, accessGained: [{ accountId: folderReader.id }] });
                    expect(apply.json()).toMatchObject({ folder: { id: folder.id } });
                } else {
                    const refusal = { error: 'artifact_folder_item_sharing_restricted' };
                    expect(preview.json()).toEqual(refusal);
                    expect(apply.json()).toEqual(refusal);
                }
                expect(await db.artifact.findUnique({ where: { id: artifactId }, select: { sharedFolderId: true } }))
                    .toEqual({ sharedFolderId: mayManage ? folder.id : null });
            }, { authentication: 'real' });
        });

        it('threads request credential context into Link grant set/remove under a restricted Team sign-in policy (F3)', async () => {
            const owner = await e2eeAccount();
            const guest = await e2eeAccount();
            const ownerTeam = await db.team.create({
                data: {
                    name: 'F3 Restricted Policy Owners',
                    authenticationPolicy: { v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }] },
                },
            });
            await db.teamMembership.create({ data: { teamId: ownerTeam.id, accountId: owner.id, role: 'owner' } });
            const guestTeam = await db.team.create({ data: { name: 'F3 Policy Guests' } });
            await db.teamMembership.createMany({ data: [
                { teamId: guestTeam.id, accountId: owner.id, role: 'owner' },
                { teamId: guestTeam.id, accountId: guest.id, role: 'member' },
            ] });
            const machine = await createMachine(owner.id, `inst-f3-policy-${crypto.randomUUID()}`, ownerTeam.id);
            const sourceId = crypto.randomUUID();
            await db.projectSource.create({ data: { id: sourceId, name: 'f3-policy', owner: { kind: 'team', teamId: ownerTeam.id },
                attachments: [], audience: [], revision: 1, createdByAccountId: owner.id } });
            const primary = await seedDeployedEnvironment({ owner, teamId: ownerTeam.id, sourceId, machine, label: 'f3-policy' });

            const qualifiedHeaders = {
                'x-test-user-id': owner.id,
                'x-test-authentication-evidence': JSON.stringify([{ kind: 'home_method', methodId: 'key_challenge', verifiedAtMs: Date.now() }]),
                ...protocolHeaders,
            };
            const unqualifiedHeaders = {
                'x-test-user-id': owner.id,
                ...protocolHeaders,
            };

            await withAuthenticatedTestApp(app => {
                artifactsRoutes(app);
            }, async app => {
                // Without matching Team sign-in evidence, set is refused.
                const refusedSet = await app.inject({
                    method: 'PUT',
                    url: `/v1/artifacts/${primary.linkContent.id}/access/grants`,
                    headers: unqualifiedHeaders,
                    payload: { artifactId: primary.linkContent.id, principal: { kind: 'account', accountId: guest.id }, accessLevel: 'view' },
                });
                expect(refusedSet.statusCode, refusedSet.body).toBe(403);

                // With valid matching Team sign-in evidence, set succeeds.
                const admittedSet = await app.inject({
                    method: 'PUT',
                    url: `/v1/artifacts/${primary.linkContent.id}/access/grants`,
                    headers: qualifiedHeaders,
                    payload: { artifactId: primary.linkContent.id, principal: { kind: 'account', accountId: guest.id }, accessLevel: 'view' },
                });
                expect(admittedSet.statusCode, admittedSet.body).toBe(200);

                // Without matching Team sign-in evidence, remove is refused.
                const refusedRemove = await app.inject({
                    method: 'DELETE',
                    url: `/v1/artifacts/${primary.linkContent.id}/access/grants`,
                    headers: unqualifiedHeaders,
                    payload: { artifactId: primary.linkContent.id, principal: { kind: 'account', accountId: guest.id } },
                });
                expect(refusedRemove.statusCode, refusedRemove.body).toBe(403);

                // With valid matching Team sign-in evidence, remove succeeds.
                const admittedRemove = await app.inject({
                    method: 'DELETE',
                    url: `/v1/artifacts/${primary.linkContent.id}/access/grants`,
                    headers: qualifiedHeaders,
                    payload: { artifactId: primary.linkContent.id, principal: { kind: 'account', accountId: guest.id } },
                });
                expect(admittedRemove.statusCode, admittedRemove.body).toBe(200);
            });
        });
    });
});
