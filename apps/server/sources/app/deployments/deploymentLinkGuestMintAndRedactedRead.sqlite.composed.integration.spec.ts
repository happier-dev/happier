import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { TELEMETRY_ENVIRONMENT_ISSUES_READ_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { ArtifactHttpReadV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { projectDeploymentReadAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentReadAdmissionV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { installationXWingPublicKeyFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io';
import * as privacyKit from 'privacy-kit';
import tweetnacl from 'tweetnacl';
import {
    CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
    ExternalActionExecutionAuthorizationV1Schema,
    computeContentPublicKeyFingerprint,
    computeExternalActionRequestEnvelopeDigestV1,
    openEncryptedDataKeyEnvelopeV1,
    sealEncryptedDataKeyEnvelopeV1,
    sealExternalActionRequestV2,
    sealSessionDataKeyBundleV0,
} from '@happier-dev/protocol';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { prepareOwedArtifactRecipientKeysV1 } from '@happier-dev/protocol/artifacts/artifactRecipientKeyPreparationV1';
import {
    DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
    DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1,
} from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { DATABASE_DESCRIBE_ACTION_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1, TELEMETRY_FUNNEL_READ_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { DATABASE_CONNECTION_RESOURCE_ID_V1 } from '@happier-dev/protocol/databases/databaseResourceIdentityV1';
import { projectDatabaseConnectionResourceReadV1 } from '@happier-dev/protocol/daemon/machineServiceLogsResource';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { auth } from '@/app/auth/auth';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { forwardHostResourceWatch } from '@/app/api/socket/forwardHostResourceWatch';
import type { ExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { listDeploymentEnvironmentsInTx, readDeploymentEnvironmentInTx } from './deploymentReadService';
import { migrateTargetLinkArtifactGrantsInTx } from './deploymentTargetLinkService';

describe('Q020 Link-only Guest mint carrier key & redacted Environment reads (real SQLite)', () => {
    const serverId = `srv_${'f'.repeat(32)}`;
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-q020-link-guest-mint-',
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

    async function createDeploymentArtifact(
        owner: Readonly<{ id: string; publicKey: Uint8Array }>,
        teamId: string,
        kind: string,
        storedKind: string,
        label: string,
    ) {
        const dataKey = tweetnacl.randomBytes(32);
        const header = await sealSessionDataKeyBundleV0({ v: 1, kind }, dataKey);
        const body = await sealSessionDataKeyBundleV0({ v: 1, kind, label }, dataKey);
        const artifact = await db.artifact.create({
            data: {
                id: crypto.randomUUID(),
                accountId: owner.id,
                kind: storedKind,
                header: new Uint8Array(header),
                body: new Uint8Array(body),
                dataEncryptionKey: new Uint8Array(sealEncryptedDataKeyEnvelopeV1({
                    purpose: 'artifact',
                    suite: 'legacy',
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
            ref: { contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 },
        };
    }

    it('keeps the active runtime Link reference on the owner’s sealed metadata revision', async () => {
        const owner = await e2eeAccount();
        const team = await db.team.create({ data: { name: 'Collector pin' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId, requestKey: crypto.randomUUID(), name: 'Telemetry test',
        }));
        if (!source.ok) throw new Error(source.error);
        const environmentContent = await createDeploymentArtifact(owner, team.id, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
            DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, 'Environment');
        const installationId = crypto.randomUUID();
        const collector = await db.machine.create({ data: {
            id: crypto.randomUUID(), accountId: owner.id, metadata: 'meta', installationId,
        } });
        const environment = await db.deploymentEnvironment.create({ data: {
            projectSourceId: source.source.id, createdByAccountId: owner.id, protection: 'nonProduction', purpose: 'standard',
            deployerMode: 'managers', telemetryMachineId: collector.id, ...environmentContent.ref,
        } });
        const content = await createDeploymentArtifact(owner, team.id, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1,
            DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, 'Runtime');
        const link = await db.deploymentTargetLink.create({ data: {
            environmentId: environment.id, createdByAccountId: owner.id, role: 'runtime', sourceKind: 'host',
            hostTargetId: 'own-server', targetKind: 'ownServer', state: 'deployed', ...content.ref,
            machines: { create: { machineId: collector.id, installationId, position: 0, state: 'active' } },
        } });
        await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: link.id } });
        const token = await auth.createToken(owner.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        await withAuthenticatedTestApp(app => {
            artifactsRoutes(app);
            registerDeploymentRoutes(app);
        }, async app => {
            const headers = { ...protocolHeaders, authorization: `Bearer ${token}` };
            const url = `/v1/artifacts/${content.id}`;
            const original = await app.inject({ method: 'GET', url, headers });
            expect(original.statusCode, original.body).toBe(200);
            const dataKey = openEncryptedDataKeyEnvelopeV1({
                envelope: privacyKit.decodeBase64(original.json().dataEncryptionKey), recipientSecretKeyOrSeed: owner.secretKey,
            });
            if (!dataKey) throw new Error('The Link owner could not open the Artifact key');
            const sealedHeader = await sealSessionDataKeyBundleV0({
                v: 1, kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: 'Runtime',
            }, dataKey);
            const saved = await app.inject({ method: 'POST', url, headers, payload: {
                kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, header: privacyKit.encodeBase64(sealedHeader),
                expectedMetadataRevision: { headerVersion: 1, bodyVersion: 1 },
            } });
            expect(saved.statusCode, saved.body).toBe(200);
            expect(saved.json()).toMatchObject({ success: true, headerVersion: 2, bodyVersion: 1 });
            const active = await db.deploymentEnvironment.findUniqueOrThrow({
                where: { id: environment.id }, include: { runtimeTargetLink: true },
            });
            expect(active.runtimeTargetLink).toMatchObject({ id: link.id, contentHeaderVersion: 2, contentBodyVersion: 1 });
            const readEnvironment = await app.inject({ method: 'GET', headers,
                url: `/v1/deployments/environments/${environment.id}?serverId=${serverId}&includeArtifacts=true`,
            });
            expect(readEnvironment.statusCode, readEnvironment.body).toBe(200);
            expect(readEnvironment.json()).toMatchObject({ ok: true, artifacts: expect.arrayContaining([
                expect.objectContaining({ id: content.id, headerVersion: 2, bodyVersion: 1 }),
            ]) });
        }, { authentication: 'real' });
    });

    it.each(['plain', 'e2ee'] as const)('mints exact issue reads for guests of the %s Runtime Link and enforces stored Artifact access', async ownerMode => {
        const plainAccount = async () => {
            const account = await db.account.create({ data: { encryptionMode: 'plain' } });
            return { id: account.id, tokenEpoch: account.tokenEpoch };
        };
        const encryptedOwner = ownerMode === 'e2ee' ? await e2eeAccount() : null;
        const owner = encryptedOwner ?? await plainAccount();
        const plainGuest = await plainAccount();
        const encryptedGuest = await e2eeAccount();
        const stranger = await plainAccount();
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId, requestKey: crypto.randomUUID(), name: 'Checkout',
        }));
        if (!source.ok) throw new Error(source.error);
        const machineId = crypto.randomUUID();
        const installationId = crypto.randomUUID();
        const machineKey = installationKeyPairFixture().publicKey;
        await db.machine.create({ data: {
            id: machineId, accountId: owner.id, metadata: 'meta', installationId, active: true,
            installationMlDsa65PublicKey: machineKey, installationXWingPublicKey: installationXWingPublicKeyFixture(machineKey),
        } });
        const linkKey = tweetnacl.randomBytes(32);
        const createContent = async (kind: string, storedKind: string) => {
            const header = { v: 1, kind, title: 'Checkout' };
            const body = { v: 1, body: '{}' };
            const encoded = async (record: typeof header | typeof body) => encryptedOwner
                ? new Uint8Array(await sealSessionDataKeyBundleV0(record, linkKey))
                : Buffer.from(encodePlainArtifactStoredContent(record), 'base64');
            const artifact = await db.artifact.create({ data: {
                id: crypto.randomUUID(), accountId: owner.id, kind: storedKind, header: await encoded(header), body: await encoded(body),
                dataEncryptionKey: encryptedOwner ? new Uint8Array(sealEncryptedDataKeyEnvelopeV1({
                    purpose: 'artifact', suite: 'legacy', dataKey: linkKey, recipientPublicKey: encryptedOwner.publicKey,
                    randomBytes: tweetnacl.randomBytes,
                })) : Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64'),
                headerVersion: 1, bodyVersion: 1,
            } });
            return { contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        };
        const environmentContent = await createContent(DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1);
        const environment = await db.deploymentEnvironment.create({ data: {
            projectSourceId: source.source.id, createdByAccountId: owner.id, protection: 'nonProduction', purpose: 'standard',
            deployerMode: 'managers', telemetryMachineId: machineId, telemetryExceptionsEnabled: true, ...environmentContent,
        } });
        const linkContent = await createContent(DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1);
        const link = await db.deploymentTargetLink.create({ data: {
            environmentId: environment.id, createdByAccountId: owner.id, role: 'runtime', sourceKind: 'host',
            hostTargetId: 'checkout-host', targetKind: 'ownServer', state: 'deployed', ...linkContent,
            machines: { create: { machineId, installationId, position: 0, state: 'active' } },
        } });
        await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: link.id } });
        const actor = async (account: { id: string; tokenEpoch: number }) => ({
            ...account, headers: { ...protocolHeaders, authorization: `Bearer ${await auth.createToken(account.id, undefined,
                { kind: 'account', authority: 'present_user', signIn: 'new' })}` },
        });
        const [ownerActor, plain, encrypted, outsider] = await Promise.all([owner, plainGuest, encryptedGuest, stranger].map(actor));
        await withAuthenticatedTestApp(app => {
            artifactsRoutes(app);
            registerExternalActionRoutes(app);
        }, async app => {
            const artifactUrl = `/v1/artifacts/${linkContent.contentArtifactId}`;
            const readLink = (headers: typeof ownerActor.headers) => app.inject({ method: 'GET', url: artifactUrl, headers });
            const mint = (guest: typeof plain) => {
                const input = {
                    action: parseQualifiedPluginActionId(TELEMETRY_ENVIRONMENT_ISSUES_READ_ACTION_ID_V1)!,
                    input: { serverId, environmentId: environment.id, selection: 'exact', issueId: 'issue-1' },
                };
                const envelope = sealExternalActionRequestV2({
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                    projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                    binding: { serverIdentityId: serverId, accountId: guest.id,
                        authentication: { kind: 'account', tokenEpoch: guest.tokenEpoch },
                        actionId: ACTION_INVOKE_ACTION_ID_V1, requestId: crypto.randomUUID(), target: { kind: 'machine', machineId } },
                    material: { type: 'dataKey', machineKey: tweetnacl.randomBytes(32) }, input, randomBytes: tweetnacl.randomBytes,
                });
                return app.inject({ method: 'POST', url: `/v1/actions/${ACTION_INVOKE_ACTION_ID_V1}/execution-authorization`,
                    headers: guest.headers, payload: { v: 1, machineId, envelope: { ...envelope, telemetryCollectorCodec: true,
                        deploymentReadAdmission: projectDeploymentReadAdmissionV1(ACTION_INVOKE_ACTION_ID_V1, input) } } });
            };
            for (const guest of [plain, encrypted]) {
                await makeShareEligibleForTest(owner.id, guest.id);
                const grant = await app.inject({ method: 'PUT', url: `${artifactUrl}/access/grants`, headers: ownerActor.headers,
                    payload: { artifactId: linkContent.contentArtifactId, principal: { kind: 'account', accountId: guest.id }, accessLevel: 'view' } });
                expect(grant.statusCode, grant.body).toBe(200);
                const authorization = await mint(guest);
                expect(authorization.statusCode).toBe(200);
                expect(ExternalActionExecutionAuthorizationV1Schema.parse(authorization.json()).binding)
                    .toMatchObject({ accountId: guest.id, custodianAccountId: owner.id, installationId });
            }
            expect((await readLink(outsider.headers)).statusCode).toBe(404);
            expect((await mint(outsider)).statusCode).toBe(403);
            if (ownerMode === 'e2ee') {
                const plainRefusal = await readLink(plain.headers);
                expect(plainRefusal.statusCode).toBe(409);
                expect(plainRefusal.json()).toMatchObject({ error: 'recipient_key_unavailable', reason: 'plain_account' });
                const encryptedRefusal = await readLink(encrypted.headers);
                expect(encryptedRefusal.statusCode).toBe(409);
                expect(encryptedRefusal.json()).toMatchObject({ error: 'artifact_content_unavailable', reason: 'key_not_held' });
                // A recipient key that was already delivered is part of the stored Artifact.
                await db.artifactKeyEnvelope.create({ data: {
                    artifactId: linkContent.contentArtifactId,
                    recipientAccountId: encryptedGuest.id,
                    recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(encryptedGuest.publicKey),
                    encryptedDataKey: new Uint8Array(sealEncryptedDataKeyEnvelopeV1({
                        purpose: 'artifact', suite: 'legacy', dataKey: linkKey, recipientPublicKey: encryptedGuest.publicKey,
                        randomBytes: tweetnacl.randomBytes,
                    })),
                } });
            }
            for (const guest of ownerMode === 'plain' ? [plain, encrypted] : [encrypted]) {
                const response = await readLink(guest.headers);
                expect(response.statusCode).toBe(200);
                const artifact = ArtifactHttpReadV1Schema.parse(response.json());
                expect(artifact.encryptionMode).toBe(ownerMode);
                if (ownerMode === 'plain') {
                    expect(decodePlainArtifactStoredContent(artifact.body)).toMatchObject({ body: '{}' });
                } else {
                    expect(openEncryptedDataKeyEnvelopeV1({ envelope: privacyKit.decodeBase64(artifact.dataEncryptionKey),
                        recipientSecretKeyOrSeed: encryptedGuest.secretKey })).toEqual(linkKey);
                    expect(decodePlainArtifactStoredContent(artifact.body)).toBeNull();
                }
            }
        }, { authentication: 'real' });
    });

    it('returns the keys of the computer at mint for a Link-only Guest, refuses unauthorized callers opaquely, and marks redacted Environments', async () => {
        const owner = await e2eeAccount();
        const { accountId: guestId, tokenEpoch, retiredContent } = await createRotatedE2eeAccount();
        const guest = { id: guestId, tokenEpoch, secretKey: retiredContent.secretKey };
        const outsider = await e2eeAccount();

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
            data: { teamId: guestTeam.id, name: storedPlainPrivateLabel('DBW Link Guests') },
        });
        const guestMembership = await db.teamMembership.findUniqueOrThrow({
            where: { teamId_accountId: { teamId: guestTeam.id, accountId: guest.id } },
        });
        await db.teamGroupMembership.create({
            data: { teamId: guestTeam.id, teamGroupId: guestGroup.id, teamMembershipId: guestMembership.id },
        });

        const machineId = `machine-${crypto.randomUUID()}`;
        const installationId = `inst-${crypto.randomUUID()}`;
        const machineKeyPair = installationKeyPairFixture();
        await db.machine.create({
            data: {
                id: machineId,
                accountId: owner.id,
                metadata: 'meta',
                installationId,
                installationMlDsa65PublicKey: privacyKit.encodeBase64(machineKeyPair.publicKey),
                installationXWingPublicKey: installationXWingPublicKeyFixture(machineKeyPair.publicKey),
                active: true,
                lastActiveAt: new Date(),
            },
        });

        const sourceId = crypto.randomUUID();
        await db.projectSource.create({
            data: {
                id: sourceId,
                name: 'Private Billing Project',
                owner: { kind: 'team', teamId: ownerTeam.id },
                repository: {
                    provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                    repository: { nameWithOwner: 'acme/private-billing', cloneUrl: 'https://github.com/acme/private-billing.git', visibility: 'private' },
                    protocol: 'https',
                },
                attachments: [],
                audience: [],
                revision: 1,
                createdByAccountId: owner.id,
            },
        });

        const envContent = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, 'private-env');
        const dataLinkContent = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, 'billing-db');

        const environment = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: sourceId,
                createdByAccountId: owner.id,
                controllerMachineId: machineId,
                telemetryMachineId: machineId,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'chosen',
                dataEditorMode: 'off',
                dataAgentAccess: 'read',
                ...envContent.ref,
            },
        });
        const dataLink = await db.deploymentTargetLink.create({
            data: {
                environmentId: environment.id,
                role: 'data',
                sourceKind: 'plugin',
                pluginId: 'happier.neon',
                contributionLocalId: 'database',
                targetKind: 'managed',
                state: 'deployed',
                createdByAccountId: owner.id,
                ...dataLinkContent.ref,
            },
        });

        // Grant ONLY the Data Link artifact `view` to Guest's group (no Project Source audience, no Machine share).
        await db.artifactGrant.create({
            data: {
                principalKind: 'group',
                artifactId: dataLinkContent.id,
                teamGroupId: guestGroup.id,
                accessLevel: 'view',
                createdByAccountId: owner.id,
            },
        });

        const ownerToken = await auth.createToken(owner.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const guestToken = await auth.createToken(guest.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const outsiderToken = await auth.createToken(outsider.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });

        await withAuthenticatedTestApp(app => {
            artifactsRoutes(app);
            registerDeploymentRoutes(app);
            registerExternalActionRoutes(app);
        }, async app => {
            const wakeRequest = async (method: 'GET' | 'POST', url: string, payload?: object) => {
                const response = await app.inject({
                    method,
                    url,
                    headers: { authorization: `Bearer ${ownerToken}`, ...protocolHeaders },
                    ...(payload ? { payload } : {}),
                });
                if (response.statusCode !== 200) throw Object.assign(new Error(response.body), { status: response.statusCode });
                return response.json();
            };
            await prepareOwedArtifactRecipientKeysV1({
                homeId: serverId,
                randomBytes: tweetnacl.randomBytes,
                actor: { accountId: owner.id }, readAdmission: () => ({ admits: () => true, contentPurpose: 'artifact', privateDetails: true }),
                readOwedPage: cursor => wakeRequest('GET', `/v1/artifacts/access/recipients/owed${cursor === null ? '' : `?cursor=${encodeURIComponent(cursor)}`}`),
                openKeys: async census => {
                    const dataKey = census.dataEncryptionKey ? openEncryptedDataKeyEnvelopeV1({
                        envelope: privacyKit.decodeBase64(census.dataEncryptionKey),
                        recipientSecretKeyOrSeed: owner.secretKey,
                    }) : null;
                    return dataKey ? { dataKey, provenanceDataKey: null } : null;
                },
                commit: input => wakeRequest('POST', `/v1/artifacts/${input.artifactId}/access/key-envelopes`, input),
            });

            // Gap A: POST /v1/actions/action.invoke/execution-authorization for Link-only Guest
            const statementAction = parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1)!;
            const requestId = `req-${crypto.randomUUID()}`;
            const statementInput = {
                action: statementAction,
                input: {
                    target: {
                        kind: 'managed_deployment' as const,
                        environment: { serverId, projectSourceId: sourceId, environmentId: environment.id },
                        targetLinkId: dataLink.id,
                        contribution: { pluginId: 'happier.neon', contributionId: 'database' },
                        platformProjectId: 'proj-1',
                        branchId: 'main',
                        database: 'neondb',
                    },
                    statement: 'SELECT 1',
                    mode: 'read' as const,
                },
            };
            const envelope = sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                binding: {
                    serverIdentityId: serverId,
                    accountId: guest.id,
                    authentication: { kind: 'account', tokenEpoch: guest.tokenEpoch },
                    actionId: 'action.invoke',
                    requestId,
                    target: { kind: 'machine', machineId },
                },
                material: { type: 'dataKey', machineKey: guest.secretKey },
                input: statementInput,
                randomBytes: tweetnacl.randomBytes,
            });

            const guestMintRes = await app.inject({
                method: 'POST',
                url: '/v1/actions/action.invoke/execution-authorization',
                headers: { authorization: `Bearer ${guestToken}` },
                payload: { v: 1, machineId, envelope },
            });
            expect(guestMintRes.statusCode, guestMintRes.body).toBe(200);
            const parsedMint = ExternalActionExecutionAuthorizationV1Schema.parse(guestMintRes.json());
            expect(parsedMint.installationRecipient?.installationMlDsa65PublicKey).toBe(
                Buffer.from(machineKeyPair.publicKey).toString('base64url'),
            );
            expect(parsedMint.binding.machineId).toBe(machineId);
            expect(parsedMint.binding.installationId).toBe(installationId);
            expect(parsedMint.binding.custodianAccountId).toBe(owner.id);
            expect(parsedMint.binding.requestEnvelopeDigest).toBe(computeExternalActionRequestEnvelopeDigestV1(envelope));
            expect(parsedMint.binding.deploymentReadAdmission).toMatchObject({
                actionId: 'action.invoke',
                environmentId: environment.id,
                targetLinkId: dataLink.id,
                access: 'read',
            });

            const describeInput = { operation: 'describe', target: statementInput.input.target };
            const describeAction = parseQualifiedPluginActionId(DATABASE_DESCRIBE_ACTION_ID_V1)!;
            const resource = projectDatabaseConnectionResourceReadV1({
                callerPluginId: describeAction.pluginId,
                expectedCallerOccurrenceId: 'account-workbench',
                resource: { pluginId: describeAction.pluginId, localId: DATABASE_CONNECTION_RESOURCE_ID_V1 },
                context: { kind: 'surface', mountInstanceKey: 'environment-page', launchInput: describeInput },
            })!;
            const describeEnvelope = sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                binding: { serverIdentityId: serverId, accountId: guest.id,
                    authentication: { kind: 'account', tokenEpoch: guest.tokenEpoch },
                    actionId: 'action.invoke', requestId: crypto.randomUUID(), target: { kind: 'machine', machineId } },
                material: { type: 'dataKey', machineKey: guest.secretKey },
                input: resource.input,
                resourceContinuation: { method: RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN,
                    params: { machineId, subscriptionId: 'environment-database', resource } },
                randomBytes: tweetnacl.randomBytes,
            });
            const describeRequest = { v: 1, machineId, envelope: describeEnvelope };
            const describeMint = await app.inject({ method: 'POST',
                url: '/v1/actions/action.invoke/execution-authorization',
                headers: { authorization: `Bearer ${guestToken}` }, payload: describeRequest });
            expect(describeMint.statusCode, describeMint.body).toBe(200);
            const credential = (await auth.verifyToken(guestToken))!;
            // Socket transport fixture carries the real credential installed at connect time.
            const socket = { connected: true, data: { clientType: 'user-scoped', userId: guest.id,
                authTokenKind: credential.authTokenKind, authAuthority: credential.authority,
                tokenEpoch: credential.tokenEpoch, signIn: credential.signIn,
                authTokenAuthenticationEvidence: credential.authenticationEvidence } } as Socket;
            const forward = vi.fn<ExternalActionDaemonDispatcher>().mockResolvedValue({ kind: 'placement_error', code: 'target_unavailable' });
            const followDescribe = () => forwardHostResourceWatch({ actorAccountId: guest.id, socket, machineId, forward,
                request: { ...describeRequest, executionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse(describeMint.json()) },
                continuation: { returnTo: { socketId: 'guest-socket', requestId: 'environment-database' },
                    cancellation: { signal: new AbortController().signal, onTargetSelected: () => {} } },
            });
            await followDescribe();
            expect(forward).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                admittedMachine: expect.objectContaining({ actorAccountId: guest.id, custodianAccountId: owner.id, installationId, role: 'use' }),
            }), expect.anything());

            const funnelEnvelope = sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                binding: {
                    serverIdentityId: serverId,
                    accountId: guest.id,
                    authentication: { kind: 'account', tokenEpoch: guest.tokenEpoch },
                    actionId: 'action.invoke',
                    requestId: crypto.randomUUID(),
                    target: { kind: 'machine', machineId },
                },
                material: { type: 'dataKey', machineKey: guest.secretKey },
                input: {
                    action: parseQualifiedPluginActionId(TELEMETRY_FUNNEL_READ_ACTION_ID_V1)!,
                    input: { serverId, environmentId: environment.id, since: 0, until: 100 },
                },
                randomBytes: tweetnacl.randomBytes,
            });
            const funnelMint = await app.inject({
                method: 'POST',
                url: '/v1/actions/action.invoke/execution-authorization',
                headers: { authorization: `Bearer ${guestToken}` },
                payload: { v: 1, machineId, envelope: { ...funnelEnvelope, telemetryCollectorCodec: true } },
            });
            expect(funnelMint.statusCode, funnelMint.body).toBe(403);
            expect(funnelMint.json()).toMatchObject({ error: 'credential_scope_denied' });
            expect(funnelMint.body).not.toContain(envContent.id);

            // Unauthorized outsider gets opaque target_unavailable (zero cross-account Machine oracle!).
            const outsiderMintRes = await app.inject({
                method: 'POST',
                url: '/v1/actions/action.invoke/execution-authorization',
                headers: { authorization: `Bearer ${outsiderToken}` },
                payload: { v: 1, machineId, envelope },
            });
            expect(outsiderMintRes.statusCode).toBe(409);
            expect(outsiderMintRes.json()).toMatchObject({ code: 'target_unavailable' });
            expect(outsiderMintRes.body).not.toContain('installationRecipient');

            // Gap B: listDeploymentEnvironmentsInTx with projectSourceId & readDeploymentEnvironmentInTx
            const guestListWithSource = await inTx(tx => listDeploymentEnvironmentsInTx(tx, guest.id, {
                serverId,
                projectSourceId: sourceId,
            }));
            expect(guestListWithSource.ok).toBe(true);
            if (guestListWithSource.ok) {
                expect(guestListWithSource.items).toHaveLength(1);
                expect(guestListWithSource.items[0]!.id).toBe(environment.id);
                expect(guestListWithSource.items[0]!.contentRedacted).toBe(true);
                // Do not leak private Project Source name to Link-only Guest.
                expect(guestListWithSource.projectSources).toEqual([]);
            }

            const guestGet = await inTx(tx => readDeploymentEnvironmentInTx(tx, guest.id, {
                serverId,
                environmentId: environment.id,
            }));
            expect(guestGet.ok).toBe(true);
            if (guestGet.ok) {
                expect(guestGet.environment.contentRedacted).toBe(true);
                expect(guestGet.targetLinks.map(link => link.id)).toEqual([dataLink.id]);
            }

            // Owner (with Project Source access) does NOT get contentRedacted.
            const ownerGet = await inTx(tx => readDeploymentEnvironmentInTx(tx, owner.id, {
                serverId,
                environmentId: environment.id,
            }));
            expect(ownerGet.ok).toBe(true);
            if (ownerGet.ok) {
                expect(ownerGet.environment.contentRedacted).toBeUndefined();
            }

            // Gap B (Medium-1 anti-oracle): Link-only Guest cannot probe the withheld Source's repository via previewRepository.
            const guestPreviewRepoProbe = await inTx(tx => listDeploymentEnvironmentsInTx(tx, guest.id, {
                serverId,
                previewRepository: { kind: 'github', deployment: 'https://github.com', repository: 'acme/private-billing' },
            }));
            expect(guestPreviewRepoProbe.ok).toBe(true);
            if (guestPreviewRepoProbe.ok) {
                expect(guestPreviewRepoProbe.items).toHaveLength(0);
            }
            const guestUnfilteredList = await inTx(tx => listDeploymentEnvironmentsInTx(tx, guest.id, { serverId }));
            expect(guestUnfilteredList.ok).toBe(true);
            if (guestUnfilteredList.ok) {
                expect(guestUnfilteredList.items.map(item => item.id)).toEqual([environment.id]);
            }
            const ownerPreviewRepoList = await inTx(tx => listDeploymentEnvironmentsInTx(tx, owner.id, {
                serverId,
                previewRepository: { kind: 'github', deployment: 'https://github.com', repository: 'acme/private-billing' },
            }));
            expect(ownerPreviewRepoList.ok).toBe(true);
            if (ownerPreviewRepoList.ok) {
                expect(ownerPreviewRepoList.items.map(item => item.id)).toEqual([environment.id]);
            }

            // Unauthorized outsider querying list with projectSourceId still gets deployment_unavailable (anti-oracle!).
            const outsiderList = await inTx(tx => listDeploymentEnvironmentsInTx(tx, outsider.id, {
                serverId,
                projectSourceId: sourceId,
            }));
            expect(outsiderList).toMatchObject({ ok: false, error: 'deployment_unavailable' });

            // Gap C: migrateTargetLinkArtifactGrantsInTx emits TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 for the successor owner.
            const successorLinkContent = await createDeploymentArtifact(owner, ownerTeam.id, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, 'billing-db-v2');
            const successorLink = await db.deploymentTargetLink.create({
                data: {
                    environmentId: environment.id,
                    role: 'data',
                    sourceKind: 'plugin',
                    pluginId: 'happier.neon',
                    contributionLocalId: 'database',
                    targetKind: 'managed',
                    state: 'deployed',
                    predecessorTargetLinkId: dataLink.id,
                    createdByAccountId: owner.id,
                    ...successorLinkContent.ref,
                },
            });
            const beforeOwnerTeamChange = await db.accountChange.findUnique({
                where: {
                    accountId_kind_entityId: {
                        accountId: owner.id,
                        kind: 'account',
                        entityId: TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1,
                    },
                },
            });
            await inTx(tx => migrateTargetLinkArtifactGrantsInTx(tx, {
                actorAccountId: owner.id,
                owner: { kind: 'team', teamId: ownerTeam.id },
                fromArtifactId: dataLinkContent.id,
                toArtifactId: successorLinkContent.id,
                toLinkId: successorLink.id,
            }));
            const afterOwnerTeamChange = await db.accountChange.findUnique({
                where: {
                    accountId_kind_entityId: {
                        accountId: owner.id,
                        kind: 'account',
                        entityId: TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1,
                    },
                },
            });
            expect(afterOwnerTeamChange).not.toBeNull();
            expect(afterOwnerTeamChange!.cursor).toBeGreaterThan(beforeOwnerTeamChange?.cursor ?? 0);
            // The grant follows the Link lineage. Revoke the successor grant to test
            // replay of the original signed watch after effective access is withdrawn.
            const revoked = await db.artifactGrant.deleteMany({
                where: { artifactId: successorLinkContent.id, teamGroupId: guestGroup.id },
            });
            expect(revoked.count).toBe(1);
            await expect(followDescribe()).resolves.toMatchObject({ ok: false, errorCode: 'RPC_FORBIDDEN' });
            expect(forward).toHaveBeenCalledTimes(1);
        }, { authentication: 'real' });
    });
});
