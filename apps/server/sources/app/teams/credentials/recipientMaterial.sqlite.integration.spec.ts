import { TEAM_CREDENTIAL_RECIPIENT_MATERIAL_SEALED_MIGRATION } from "./recipientMaterialMigration";
import { runSqliteMigrationDeploy } from "../../../../scripts/migrate.sqlite.deploy";
import { createTeamDirectActionMaterialFixture } from './directActionMaterial.testkit';
import { createRotatedE2eeAccount } from "@/testkit/rotatedAccount";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { loadXWingDraft11 } from "@happier-dev/protocol/crypto/xWingDraft11";
import { createTeamCredentialDirectMaterialOtherV1 } from "@happier-dev/protocol/teams/credentials/directMaterialV1";
import { resolveVerifiedResourceRecipientV1 } from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";
import { computeContentPublicKeyFingerprint } from "@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint";
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
    TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1,
    computeTeamCredentialConnectedAccountSourceVersionV1,
    computeTeamCredentialPoolMemberSourceVersionV1,
    computeTeamCredentialSourceMemberKeyV1,
    createTeamCredentialDirectMaterialStoredV1,
    materializeTeamCredentialDirectMaterialV1,
    encodeSessionTeamCredentialSlotKeyV1,
} from "@happier-dev/protocol/teams";
import {
    computeCanonicalDomainSeparatedDigest,
    signAccountContentKeyBindingV1,
    verifyAccountContentKeyBindingV1,
} from "@happier-dev/protocol";
import type { ProviderConnectionId } from "@happier-dev/protocol/providers/ids";
import tweetnacl from "tweetnacl";
import { createDbMaintenanceClient, onDbClientQuery } from "@/storage/prisma";
import { readSealedKeyId } from '@/modules/encrypt';

const TEST_CONTRIBUTION_CONTRACT_VERSION = "artifact-example-1";
const TEST_DIRECT_CONTRIBUTION_CONTRACT_VERSION = computeCanonicalDomainSeparatedDigest(
    TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1,
    [TEST_CONTRIBUTION_CONTRACT_VERSION],
);

function directCredentialMetadata(credentialRevision: string) {
    return {
        v: 4 as const,
        storage: "stored_envelope_v1" as const,
        credentialRevision,
        directExportContract: TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1,
        contributionContractVersion: TEST_CONTRIBUTION_CONTRACT_VERSION,
        values: { scopes: [] },
    };
}

import { db } from "@/storage/db";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { observePrismaReads } from "@/testkit/observePrismaReads";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import {
    createQualifiedConnectedAccountGroupDigest,
    createQualifiedConnectedAccountIdentityDigest,
    createQualifiedConnectedAccountServiceDigest,
    createServiceAccountTokenIdentityFields,
} from "@/app/api/routes/connect/qualifiedConnectedAccounts/identity";
import {
    prepareTeamCredentialRecipientMaterialInTx,
    readTeamCredentialDirectMaterialCensusInTx,
    readTeamCredentialPreparationInTx,
    readCurrentTeamCredentialRecipientMaterialInTx,
    upsertTeamCredentialRecipientMaterialInTx,
    withdrawTeamCredentialRecipientMaterialInTx,
} from "./recipientMaterial";
import { readTeamCredentialActivityInTx } from "./resourceActivity";
import { projectTeamCredentialResourceDisplayNameForRecipient } from "./privateLabels";
import { readTeamCredentialCatalogInTx } from './resourceRead';
import { updateTeamCredentialResourceInTx } from './resourceUpdate';

const writerActivation = vi.hoisted(() => ({ enabled: false }));
vi.mock("@happier-dev/protocol/crypto/pqcWriterActivation", () => ({
    get pqcWriterActivationEnabled() { return writerActivation.enabled; },
}));

function createE2eeAccountMaterial(
    signing = tweetnacl.sign.keyPair(),
) {
    const content = tweetnacl.box.keyPair();
    const contentPublicKeySig = signAccountContentKeyBindingV1({
        accountSigningSecretKey: signing.secretKey,
        contentPublicKey: content.publicKey,
    });
    const verified = verifyAccountContentKeyBindingV1({
        accountSigningPublicKey: signing.publicKey,
        contentPublicKey: content.publicKey,
        signature: contentPublicKeySig,
    });
    if (!verified) throw new Error("test content-key binding must verify");
    return {
        signing,
        contentPublicKey: content.publicKey,
        contentPublicKeySig,
        fingerprint: verified.contentPublicKeyFingerprint,
    };
}

describe("Team credential recipient material", () => {
    let harness: LightSqliteHarness;
    let queryClient: Awaited<ReturnType<typeof createQueryClient>>;
    let originalTransaction: typeof db.$transaction;
    const queries: string[] = [];
    const entitlementReads = () => queries.filter(query => /\bSELECT\b/i.test(query)
        && query.includes('TeamCredentialResource') && query.includes('disclosureCeiling')
        && query.includes('allMembersDeliveryMode')).length;
    async function createQueryClient() {
        return await createDbMaintenanceClient("sqlite", undefined, { log: [{ emit: 'event', level: 'query' }] });
    }
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "team-credential-recipient-material-",
            initEncrypt: true,
            env: {
                HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: "1",
                HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_CREDENTIALS_AT_REST: "server_sealed",
            },
        });
        queryClient = await createQueryClient();
        onDbClientQuery(queryClient, event => queries.push(event.query));
        await queryClient.$connect();
        originalTransaction = db.$transaction;
        // Trace only the real database transport; all admission and material logic stays real.
        db.$transaction = new Proxy(originalTransaction, { apply(_target, _receiver, args) {
            return Reflect.apply(queryClient.$transaction, queryClient, args);
        } });
    }, 120_000);
    afterAll(async () => {
        if (originalTransaction) db.$transaction = originalTransaction;
        await queryClient?.$disconnect();
        await harness?.close();
    });

    it("seals new plain recipient material and opens it only for the admitted Account", async () => {
        const fixture = await createTeamDirectActionMaterialFixture();
        const where = { resourceId_recipientAccountId_sourceMemberKey: {
            resourceId: fixture.resource.id,
            recipientAccountId: fixture.recipient.id,
            sourceMemberKey: fixture.sourceMemberKey,
        } };
        const row = await db.teamCredentialRecipientMaterial.findUniqueOrThrow({ where });
        expect(new TextDecoder().decode(row.storedMaterial)).not.toContain("shared-token");
        await expect(fixture.readCurrent()).resolves.toMatchObject({ ok: true, stored: fixture.stored });

        const foreign = await db.account.create({ data: { encryptionMode: "plain", publicKey: null } });
        await expect(fixture.readCurrent({ recipientAccountId: foreign.id }))
            .resolves.toEqual({ ok: false, outcome: "unavailable", reason: "access_removed" });

    });

    it("migrates existing plain rows to sealed storage and still opens the admitted material", async () => {
        const fixture = await createTeamDirectActionMaterialFixture();
        const where = { resourceId_recipientAccountId_sourceMemberKey: {
            resourceId: fixture.resource.id,
            recipientAccountId: fixture.recipient.id,
            sourceMemberKey: fixture.sourceMemberKey,
        } };
        await db.teamCredentialRecipientMaterial.update({
            where,
            data: { storedMaterial: Buffer.from(JSON.stringify(fixture.stored)) },
        });
        // The marker is the only migration asset change. Remove it in this disposable database
        // to model a database which has every predecessor migration already applied.
        await db.$executeRaw`DELETE FROM _prisma_migrations WHERE migration_name = ${TEAM_CREDENTIAL_RECIPIENT_MATERIAL_SEALED_MIGRATION}`;

        const keyring = { active: { id: 'migration-test-storage', secret: 'independent-test-storage-secret' }, previous: [] };
        const deploy = () => runSqliteMigrationDeploy({
            env: { ...process.env, HAPPIER_SERVER_STORAGE_KEYRING: JSON.stringify(keyring) },
            runSchemaSync: async () => {},
        });
        await expect(deploy()).resolves.toMatchObject({ applied: [TEAM_CREDENTIAL_RECIPIENT_MATERIAL_SEALED_MIGRATION] });

        const migrated = await db.teamCredentialRecipientMaterial.findUniqueOrThrow({ where });
        const container = JSON.parse(new TextDecoder().decode(migrated.storedMaterial));
        expect(container).toEqual({
            v: 1, storage: "server_sealed_json_v1", ciphertext: expect.any(String),
        });
        expect(readSealedKeyId(new Uint8Array(Buffer.from(container.ciphertext, 'base64')))).toBe(keyring.active.id);
        await expect(fixture.readCurrent()).resolves.toMatchObject({ ok: true, stored: fixture.stored });
        await expect(deploy()).resolves.toEqual({ applied: [] });
        expect((await db.teamCredentialRecipientMaterial.findUniqueOrThrow({ where })).storedMaterial)
            .toEqual(migrated.storedMaterial);
    });

    it('admits another Account’s declared finite Action once and applies direct grant withdrawal at the next admission', async () => {
        const fixture = await createTeamDirectActionMaterialFixture();
        const { consumer, input, purpose, recipient, resource, readCurrent } = fixture;
        const admitted = await readCurrent();
        expect(admitted).toMatchObject({ ok: true, stored: fixture.stored });
        expect(await readCurrent({ consumer: { ...consumer, actionId: 'example.cloud/actions/undeclared' } }))
            .toEqual({ ok: false, outcome: 'unavailable', reason: 'access_removed' });
        const wrongPurpose = { ...purpose, purpose: 'undeclared' };
        expect(await readCurrent({ consumer: { ...consumer, purpose: wrongPurpose },
            slot: { kind: 'connected_service_purpose', purpose: wrongPurpose } }))
            .toEqual({ ok: false, outcome: 'unavailable', reason: 'access_removed' });
        expect(await readCurrent({ actionAdmission: { ...input.actionAdmission, rootActionId: 'machines.read' } }))
            .toEqual({ ok: false, outcome: 'unavailable', reason: 'access_removed' });
        await fixture.setDeclaredService('other-service');
        await expect(readCurrent()).resolves.toEqual({ ok: false, outcome: 'unavailable', reason: 'access_removed' });
        await fixture.setDeclaredService('cloud');
        expect(await db.teamCredentialActivityEvent.findMany({ where: { resourceId: resource.id, kind: 'direct_delivered' },
            select: { actorAccountId: true } })).toEqual([{ actorAccountId: recipient.id }]);
        await db.teamCredentialResource.update({ where: { id: resource.id }, data: { memberGrants: { deleteMany: {} } } });
        await expect(readCurrent()).resolves.toEqual({ ok: false, outcome: 'unavailable', reason: 'access_removed' });
        if (!admitted.ok) throw new Error('Expected requester material admission');
        expect(materializeTeamCredentialDirectMaterialV1({ stored: admitted.stored, recipientMode: 'plain', expected: {
            homeServerIdentityId: fixture.payload.homeServerIdentityId, teamId: fixture.team.id, resourceId: resource.id,
            resourceRevision: resource.revision, recipientAccountId: recipient.id,
            sourceMemberKey: fixture.sourceMemberKey, sourceVersion: fixture.sourceVersion,
        } })).toEqual(fixture.payload);
    });

    it('qualifies a restricted Team read once per transaction and still refuses unqualified, removed or wrong-Team callers', async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: "1",
            AUTH_REQUIRED_LOGIN_PROVIDERS: "",
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "true",
        });
        try {
            const fixture = await createTeamDirectActionMaterialFixture();
            await db.team.update({ where: { id: fixture.team.id }, data: { authenticationPolicy: {
                v: 1, mode: "restricted", accepted: [{ kind: "home_method", methodId: "key_challenge" }],
            } } });
            // Key-challenge sign-in qualifies only an encrypted Account holding its signing key.
            const e2eeMaterial = createE2eeAccountMaterial();
            await db.account.update({ where: { id: fixture.recipient.id }, data: {
                encryptionMode: "e2ee",
                publicKey: Buffer.from(e2eeMaterial.signing.publicKey).toString("hex"),
                contentPublicKey: Buffer.from(e2eeMaterial.contentPublicKey),
                contentPublicKeySig: Buffer.from(e2eeMaterial.contentPublicKeySig),
            } });
            const encryptedStored = createTeamCredentialDirectMaterialStoredV1({
                payload: fixture.payload, recipientMode: "e2ee",
                recipientContentPublicKey: e2eeMaterial.contentPublicKey,
                randomBytes: length => new Uint8Array(length).fill(17),
            });
            await db.teamCredentialRecipientMaterial.update({
                where: { resourceId_recipientAccountId_sourceMemberKey: {
                    resourceId: fixture.resource.id, recipientAccountId: fixture.recipient.id, sourceMemberKey: fixture.sourceMemberKey,
                } },
                data: { recipientMode: "e2ee", recipientContentPublicKeyFingerprint: e2eeMaterial.fingerprint,
                    storedMaterial: Buffer.from(JSON.stringify(encryptedStored)) },
            });
            const evidence = [{ kind: "home_method" as const, methodId: "key_challenge" }];
            const qualified = {
                sessionAuthentication: { env: process.env, authority: "present_user" as const, authenticationEvidence: evidence },
                authentication: { env: process.env, authenticationAuthority: "present_user" as const, authenticationEvidence: evidence },
            };
            // Each Team sign-in qualification reads the Account's current login facts once.
            const teamQualificationReads = () => queries.filter(query => /\bSELECT\b/i.test(query)
                && query.includes('AccountPasswordCredential')).length;
            queries.length = 0;
            await expect(fixture.readCurrent(qualified)).resolves.toMatchObject({ ok: true, recipientMode: "e2ee", stored: encryptedStored });
            expect(teamQualificationReads()).toBe(1);
            expect(entitlementReads()).toBe(1);

            // The Team operation's own credential is the one qualification; Session
            // evidence alone never qualifies a restricted Team read.
            await expect(fixture.readCurrent()).resolves.toEqual({
                ok: false, outcome: "operation_error", error: "team_authentication_required",
            });
            await expect(fixture.readCurrent({ sessionAuthentication: qualified.sessionAuthentication })).resolves.toEqual({
                ok: false, outcome: "operation_error", error: "team_authentication_required",
            });
            await expect(fixture.readCurrent({ ...qualified, teamId: "another-team" })).resolves.toEqual({
                ok: false, outcome: "unavailable", reason: "access_removed",
            });
            await db.teamCredentialMemberGrant.deleteMany({ where: { resourceId: fixture.resource.id } });
            await expect(fixture.readCurrent(qualified)).resolves.toEqual({
                ok: false, outcome: "unavailable", reason: "access_removed",
            });
            await db.teamMembership.delete({ where: { id: fixture.membership.id } });
            await expect(fixture.readCurrent(qualified)).resolves.toEqual({
                ok: false, outcome: "unavailable", reason: "access_removed",
            });
        } finally {
            harness.resetEnv();
        }
    });

    it('withdraws only the source owner’s exact publication and preserves other members and newer replacements', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain', publicKey: null } });
        const other = await db.account.create({ data: { encryptionMode: 'plain', publicKey: null } });
        const team = await db.team.create({ data: { name: 'Withdrawal' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'member' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: other.id, role: 'owner' } });
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id, custodianAccountId: owner.id, displayName: 'Withdrawal',
            disclosureCeiling: 'direct_allowed', sessionUsePolicy: 'personal_allowed',
            sourceBindingJson: '{}', directSourceVersionsJson: JSON.stringify({ member: 'new', sibling: 'sibling-version' }),
        } });
        for (const [sourceMemberKey, sourceVersion] of [['member', 'new'], ['sibling', 'sibling-version']]) {
            await db.teamCredentialRecipientMaterial.create({ data: {
                resourceId: resource.id, recipientAccountId: other.id, sourceMemberKey, sourceVersion,
                recipientMode: 'plain', storedMaterial: Buffer.from('{}'),
            } });
        }
        const input = { actorAccountId: owner.id, teamId: team.id, resourceId: resource.id,
            sourceMemberKey: 'member', expectedResourceRevision: resource.revision, expectedPublishedSourceVersion: 'new' };
        await expect(inTx(tx => withdrawTeamCredentialRecipientMaterialInTx(tx, { ...input, actorAccountId: other.id })))
            .resolves.toMatchObject({ ok: false, reason: 'source_owner_required' });
        await expect(inTx(tx => withdrawTeamCredentialRecipientMaterialInTx(tx, { ...input, teamId: 'wrong-team' })))
            .resolves.toMatchObject({ ok: false, reason: 'resource_not_found' });
        await expect(inTx(tx => withdrawTeamCredentialRecipientMaterialInTx(tx, { ...input, expectedPublishedSourceVersion: 'old' })))
            .resolves.toMatchObject({ ok: false, reason: 'source_changed' });
        await expect(inTx(tx => withdrawTeamCredentialRecipientMaterialInTx(tx, { ...input, expectedResourceRevision: resource.revision + 1 })))
            .resolves.toMatchObject({ ok: false, reason: 'resource_changed' });
        expect(await db.teamCredentialRecipientMaterial.count({ where: { resourceId: resource.id } })).toBe(2);
        await expect(inTx(tx => withdrawTeamCredentialRecipientMaterialInTx(tx, input))).resolves.toMatchObject({ ok: true, changed: true });
        expect((await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } })).directSourceVersionsJson)
            .toBe(JSON.stringify({ sibling: 'sibling-version' }));
        expect(await db.teamCredentialRecipientMaterial.findMany({ where: { resourceId: resource.id }, select: { sourceMemberKey: true } }))
            .toEqual([{ sourceMemberKey: 'sibling' }]);
        await expect(inTx(tx => withdrawTeamCredentialRecipientMaterialInTx(tx, input))).resolves.toMatchObject({ ok: true, changed: false });
    });

    it.each(["account", "service"] as const)("writes %s configuration through the custodian and fails closed after the final direct grant is removed", async (scope) => {
        const custodian = await db.account.create({ data: { encryptionMode: "plain", publicKey: null } });
        const recipient = await db.account.create({ data: { encryptionMode: "plain", publicKey: null } });
        const team = await db.team.create({ data: { name: "Direct material team" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: "owner" } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: recipient.id, role: "member" } });
        const service = { pluginId: "example.accounts", localId: "service" };
        const sourceAccount = { service, accountId: "source" };
        const sourceCredential = await db.serviceAccountToken.create({ data: {
            accountId: custodian.id,
            ...createServiceAccountTokenIdentityFields({ ref: sourceAccount, authenticationModeId: "api-key" }),
            token: Buffer.from("source-secret"),
            metadata: directCredentialMetadata("csr_cccccccccccccccccccccc"),
        } });
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id,
            custodianAccountId: custodian.id,
            displayName: storedPlainPrivateLabel("Static credential"),
            disclosureCeiling: "direct_allowed",
            sessionUsePolicy: "team_visibility_required",
            sourceBindingJson: JSON.stringify({ v: 1, kind: "connected_account", target: {
                kind: "account", account: sourceAccount,
            }, credentialIncarnation: sourceCredential.id }),
            memberGrants: { create: { teamMembershipId: membership.id, deliveryMode: "direct" } },
        } });
        const sourceVersion = computeTeamCredentialConnectedAccountSourceVersionV1({
            sourceAccountId: sourceAccount.accountId,
            credentialIncarnation: sourceCredential.id,
            sourceMember: {
                kind: "connected_account",
                service,
                connectedAccountId: "source",
            },
            credentialRevision: "csr_cccccccccccccccccccccc",
            configurationRevision: null,
            authenticationModeId: "api-key",
            contributionContractVersion: TEST_DIRECT_CONTRIBUTION_CONTRACT_VERSION,
            ...(scope === "service" ? { privateConfigurationFingerprint: "service-configuration-1" } : {}),
        });
        const payload = {
            v: 1 as const,
            domain: "happier.team-credential-direct-material" as const,
            homeServerIdentityId: "home",
            teamId: team.id,
            resourceId: resource.id,
            resourceRevision: resource.revision,
            recipientAccountId: recipient.id,
            sourceMember: {
                kind: "connected_account" as const,
                service,
                connectedAccountId: "source",
            },
            sourceVersion,
            material: {
                kind: "qualified_connected_account" as const,
                credential: { v: 1 as const, values: { token: "secret-value" } },
                configuration: null,
                authenticationModeId: "api-key",
            },
        };
        const stored = createTeamCredentialDirectMaterialStoredV1({ payload, recipientMode: "plain" });
        const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1(payload.sourceMember);
        const purpose = {
            consumer: { pluginId: "example.agent", localId: "runtime" },
            purpose: "model-request",
        } as const;
        const session = await db.session.create({ data: {
            accountId: recipient.id,
            tag: `direct-material-${crypto.randomUUID()}`,
            metadata: "{}",
            encryptionMode: "plain",
            currentStorageState: "hosted",
            metadataLayoutVersion: 1,
            ownerMetadata: JSON.stringify({ t: "plain", v: { v: 1 } }),
            agentState: null,
            active: true,
        } });
        await db.sessionTeamCredentialBinding.create({ data: {
            sessionId: session.id,
            slotKind: "connected_service_purpose:direct",
            slotKey: Buffer.from(encodeSessionTeamCredentialSlotKeyV1({
                kind: "connected_service_purpose", purpose,
            })),
            resourceId: resource.id,
            resourceRevision: resource.revision,
        } });
        await db.sessionGrant.create({ data: { principalKind: 'team',
            sessionId: session.id,
            teamId: team.id,
            accessLevel: "edit",
            canApprovePermissions: false,
            effectiveAt: new Date(),
        } });
        const readCurrent = () => inTx(tx => readCurrentTeamCredentialRecipientMaterialInTx(tx, {
            teamId: team.id,
            resourceId: resource.id,
            recipientAccountId: recipient.id,
            slot: { kind: "connected_service_purpose", purpose },
            disclosedMember: sourceAccount,
            consumer: { kind: "session", sessionId: session.id },
            sessionAuthentication: { env: process.env, authority: "present_user", authenticationEvidence: [] },
            authentication: { authenticationAuthority: "present_user" },
        }));
        await expect(readCurrent()).resolves.toEqual({
            ok: false,
            outcome: "unavailable",
            reason: "source_changed",
        });
        await expect(db.teamCredentialActivityEvent.count({
            where: { resourceId: resource.id, kind: "direct_delivered" },
        })).resolves.toBe(0);
        await expect(inTx(tx => upsertTeamCredentialRecipientMaterialInTx(tx, {
            actorAccountId: custodian.id, resourceId: resource.id, recipientAccountId: recipient.id,
            sourceMemberKey, sourceVersion, recipientMode: "plain",
            recipientContentPublicKeyFingerprint: null, stored,
            expectedResourceRevision: resource.revision,
            expectedStoredSourceVersion: null,
            expectedPublishedSourceVersion: null,
        }))).resolves.toMatchObject({ ok: true });
        await expect(inTx(tx => prepareTeamCredentialRecipientMaterialInTx(tx, {
            actorAccountId: custodian.id,
            teamId: team.id,
            resourceId: resource.id,
            sourceMemberKey,
            cursor: null,
        }))).resolves.toMatchObject({
            ok: true,
            resourceRevision: resource.revision,
            source: { kind: "connected_account" },
            recipients: [{
                recipientAccountId: recipient.id,
                recipientMode: "plain",
                recipientContentPublicKey: null,
                recipientContentPublicKeyFingerprint: null,
                expectedStoredSourceVersion: sourceVersion,
            }],
            nextCursor: null,
        });
        await expect(inTx(tx => readTeamCredentialDirectMaterialCensusInTx(tx, {
            actorAccountId: custodian.id,
            teamId: team.id,
            resourceId: resource.id,
            cursor: null,
        }))).resolves.toMatchObject({
            ok: true,
            recipients: [{ recipientAccountId: recipient.id, readiness: "ready" }],
        });
        queries.length = 0;
        const concurrentFirstOpens = await Promise.all([readCurrent(), readCurrent(), readCurrent()]);
        expect(concurrentFirstOpens).toEqual(Array.from({ length: 3 }, () => expect.objectContaining({
            ok: true,
            admittedResource: { teamId: team.id },
            sourceVersion,
            recipientMode: "plain",
            recipientContentPublicKeyFingerprint: null,
        })));
        expect(entitlementReads()).toBe(concurrentFirstOpens.length);
        await expect(db.teamCredentialActivityEvent.findMany({
            where: { resourceId: resource.id, kind: "direct_delivered" },
            select: {
                teamId: true,
                resourceId: true,
                kind: true,
                actorAccountId: true,
                subjectDisplayName: true,
            },
        })).resolves.toEqual([{
            teamId: team.id,
            resourceId: resource.id,
            kind: "direct_delivered",
            actorAccountId: recipient.id,
            subjectDisplayName: resource.displayName,
        }]);

        // Removing visibility preserves the durable selection intent but denies
        // the very next material open through the current Session-use owner,
        // which keeps Home's typed Team-visibility refusal (1425a73bbe0).
        await db.sessionGrant.delete({ where: { principalKind: 'team', sessionId_teamId: { sessionId: session.id, teamId: team.id } } });
        await expect(readCurrent()).resolves.toEqual({ ok: false, outcome: "operation_error", error: "team_visibility_required" });
        await expect(db.sessionTeamCredentialBinding.count({ where: { sessionId: session.id } })).resolves.toBe(1);
        await db.sessionGrant.create({ data: { principalKind: 'team',
            sessionId: session.id, teamId: team.id, accessLevel: "edit",
            canApprovePermissions: false, effectiveAt: new Date(),
        } });
        await expect(readCurrent()).resolves.toMatchObject({ ok: true });
        // A Session whose accepted selection names another resource never
        // discloses this one, even though this resource's Team qualified.
        const sibling = await db.teamCredentialResource.create({ data: {
            teamId: team.id, custodianAccountId: custodian.id, displayName: storedPlainPrivateLabel("Sibling credential"),
            disclosureCeiling: "direct_allowed", sessionUsePolicy: "personal_allowed", sourceBindingJson: resource.sourceBindingJson,
            memberGrants: { create: { teamMembershipId: membership.id, deliveryMode: "direct" } },
        } });
        await db.sessionTeamCredentialBinding.updateMany({ where: { sessionId: session.id }, data: { resourceId: sibling.id } });
        await expect(readCurrent()).resolves.toEqual({ ok: false, outcome: "unavailable", reason: "access_removed" });
        await db.sessionTeamCredentialBinding.updateMany({ where: { sessionId: session.id }, data: { resourceId: resource.id } });
        await db.teamCredentialResource.delete({ where: { id: sibling.id } });
        await expect(readCurrent()).resolves.toMatchObject({ ok: true });
        await db.account.update({ where: { id: recipient.id }, data: { encryptionMode: 'e2ee' } });
        await expect(readCurrent()).resolves.toEqual({ ok: false, outcome: 'unavailable', reason: 'recipient_binding_changed' });
        await db.account.update({ where: { id: recipient.id }, data: { encryptionMode: 'plain' } });

        const wrongSourceMember = { ...payload.sourceMember, connectedAccountId: "another-source" };
        const wrongSourceMemberKey = computeTeamCredentialSourceMemberKeyV1(wrongSourceMember);
        await expect(inTx(tx => upsertTeamCredentialRecipientMaterialInTx(tx, {
            actorAccountId: custodian.id,
            resourceId: resource.id,
            recipientAccountId: recipient.id,
            sourceMemberKey: wrongSourceMemberKey,
            sourceVersion: "source-v1",
            recipientMode: "plain",
            recipientContentPublicKeyFingerprint: null,
            stored: createTeamCredentialDirectMaterialStoredV1({
                recipientMode: "plain",
                payload: {
                    ...payload,
                    sourceMember: wrongSourceMember,
                },
            }),
            expectedResourceRevision: resource.revision,
            expectedStoredSourceVersion: null,
            expectedPublishedSourceVersion: null,
        }))).resolves.toEqual({ ok: false, reason: "source_changed" });
        queries.length = 0;
        await expect(readCurrent()).resolves.toMatchObject({ ok: true, stored });
        expect(entitlementReads()).toBe(1);
        await expect(inTx(tx => upsertTeamCredentialRecipientMaterialInTx(tx, {
            actorAccountId: recipient.id, resourceId: resource.id, recipientAccountId: recipient.id,
            sourceMemberKey: `${sourceMemberKey}-2`, sourceVersion, recipientMode: "plain",
            recipientContentPublicKeyFingerprint: null, stored,
            expectedResourceRevision: resource.revision,
            expectedStoredSourceVersion: null,
            expectedPublishedSourceVersion: null,
        }))).resolves.toEqual({ ok: false, reason: "source_owner_required" });
        if (scope === 'account') {
            await db.serviceAccountToken.update({
                where: { id: sourceCredential.id },
                data: { metadata: directCredentialMetadata("csr_dddddddddddddddddddddd") },
            });
            await expect(readCurrent()).resolves.toEqual({
                ok: false, outcome: "unavailable", reason: "source_changed",
            });
        }
        const rotatedSourceVersion = computeTeamCredentialConnectedAccountSourceVersionV1({
            sourceAccountId: sourceAccount.accountId,
            credentialIncarnation: sourceCredential.id,
            sourceMember: payload.sourceMember,
            credentialRevision: scope === 'service' ? "csr_cccccccccccccccccccccc" : "csr_dddddddddddddddddddddd",
            configurationRevision: null,
            authenticationModeId: "api-key",
            contributionContractVersion: TEST_DIRECT_CONTRIBUTION_CONTRACT_VERSION,
            ...(scope === "service" ? { privateConfigurationFingerprint: "service-configuration-2" } : {}),
        });
        const rotatedStored = createTeamCredentialDirectMaterialStoredV1({
            recipientMode: "plain",
            payload: { ...payload, sourceVersion: rotatedSourceVersion },
        });
        await expect(inTx(tx => upsertTeamCredentialRecipientMaterialInTx(tx, {
            actorAccountId: custodian.id,
            resourceId: resource.id,
            recipientAccountId: recipient.id,
            sourceMemberKey,
            sourceVersion: rotatedSourceVersion,
            recipientMode: "plain",
            recipientContentPublicKeyFingerprint: null,
            stored: rotatedStored,
            expectedResourceRevision: resource.revision,
            expectedStoredSourceVersion: sourceVersion,
            expectedPublishedSourceVersion: sourceVersion,
        }))).resolves.toMatchObject({ ok: true, sourceVersion: rotatedSourceVersion });
        await expect(inTx(tx => upsertTeamCredentialRecipientMaterialInTx(tx, {
            actorAccountId: custodian.id,
            resourceId: resource.id,
            recipientAccountId: recipient.id,
            sourceMemberKey,
            sourceVersion,
            recipientMode: "plain",
            recipientContentPublicKeyFingerprint: null,
            stored,
            expectedResourceRevision: resource.revision,
            expectedStoredSourceVersion: sourceVersion,
            expectedPublishedSourceVersion: sourceVersion,
        }))).resolves.toEqual({ ok: false, reason: "source_changed" });
        await expect(readCurrent()).resolves.toMatchObject({ ok: true, sourceVersion: rotatedSourceVersion });
        const readCatalog = () => inTx(tx => readTeamCredentialCatalogInTx(tx, {
            teamId: team.id, actorAccountId: recipient.id,
            authentication: { authenticationAuthority: 'present_user' },
        }));
        await expect(readCatalog()).resolves.toMatchObject({
            ok: true, page: { resources: [expect.objectContaining({ id: resource.id, directMaterialState: 'current' })] },
        });
        // Even with an unchanged Home basis, the current reader never serves an
        // obsolete private snapshot, including a row not yet replaced after
        // another recipient advances publication.
        await db.teamCredentialRecipientMaterial.updateMany({
            where: { resourceId: resource.id, recipientAccountId: recipient.id, sourceMemberKey },
            data: { sourceVersion, storedMaterial: Buffer.from(JSON.stringify(stored)) },
        });
        await expect(readCurrent()).resolves.toMatchObject({ ok: false, reason: 'source_changed' });
        await expect(readCatalog()).resolves.toMatchObject({
            ok: true, page: { resources: [expect.objectContaining({ id: resource.id, directMaterialState: 'stale' })] },
        });
        await db.teamCredentialRecipientMaterial.updateMany({
            where: { resourceId: resource.id, recipientAccountId: recipient.id, sourceMemberKey },
            data: { sourceVersion: rotatedSourceVersion, storedMaterial: Buffer.from(JSON.stringify(rotatedStored)) },
        });

        await expect(inTx(tx => readTeamCredentialDirectMaterialCensusInTx(tx, {
            actorAccountId: custodian.id,
            teamId: team.id,
            resourceId: resource.id,
            cursor: null,
        }))).resolves.toMatchObject({
            ok: true,
            recipients: [{ recipientAccountId: recipient.id, readiness: "ready" }],
        });

        const overlappingGroup = await db.teamGroup.create({ data: {
            teamId: team.id, name: storedPlainPrivateLabel('Direct recipients'),
        } });
        await db.teamGroupMembership.create({ data: {
            teamId: team.id, teamGroupId: overlappingGroup.id, teamMembershipId: membership.id,
        } });
        await db.teamCredentialGroupGrant.create({ data: {
            resourceId: resource.id, teamGroupId: overlappingGroup.id, deliveryMode: 'direct',
        } });
        const replacement = await inTx(tx => updateTeamCredentialResourceInTx(tx, {
            actorAccountId: custodian.id, authentication: { authenticationAuthority: 'present_user' },
            patch: { resourceId: resource.id, expectedRevision: resource.revision, replacement: {
                enabled: true, sessionUsePolicy: 'team_visibility_required',
                requestPolicy: null, allMembersAllowedRoutes: null, groupGrants: [],
                memberGrants: [{ teamMembershipId: membership.id, allowedRoutes: ['direct'] }],
                usageLimitDelta: { upserts: [], deleteIds: [] },
            } },
        }));
        expect(replacement).toMatchObject({ ok: true, revision: resource.revision + 1 });
        const retained = await readCurrent();
        expect(retained).toMatchObject({ ok: true });
        if (!retained.ok) throw new Error('Expected retained recipient material');
        expect(materializeTeamCredentialDirectMaterialV1({
            stored: retained.stored, recipientMode: 'plain', expected: {
                homeServerIdentityId: 'home', teamId: team.id, resourceId: resource.id,
                resourceRevision: resource.revision + 1, recipientAccountId: recipient.id,
                sourceMemberKey, sourceVersion: rotatedSourceVersion,
            },
        })).toMatchObject({ sourceVersion: rotatedSourceVersion, material: payload.material });

        // Census readiness is bound to the recipient's current Account mode
        // and content key, just like the fetch path. A mode transition makes
        // the old Plain tuple stale until the source owner republishes it.
        const e2eeMaterial = createE2eeAccountMaterial();
        await db.account.update({
            where: { id: recipient.id },
            data: {
                encryptionMode: "e2ee",
                publicKey: Buffer.from(e2eeMaterial.signing.publicKey).toString("hex"),
                contentPublicKey: Buffer.from(e2eeMaterial.contentPublicKey),
                contentPublicKeySig: Buffer.from(e2eeMaterial.contentPublicKeySig),
            },
        });
        await expect(readCurrent()).resolves.toEqual({ ok: false, outcome: 'unavailable', reason: 'recipient_binding_changed' });
        await expect(inTx(tx => readTeamCredentialDirectMaterialCensusInTx(tx, {
            actorAccountId: custodian.id,
            teamId: team.id,
            resourceId: resource.id,
            cursor: null,
        }))).resolves.toMatchObject({
            ok: true,
            recipients: [{ recipientAccountId: recipient.id, readiness: "preparing" }],
        });

        const encryptedStored = createTeamCredentialDirectMaterialStoredV1({
            payload: { ...payload, sourceVersion: rotatedSourceVersion },
            recipientMode: "e2ee",
            recipientContentPublicKey: e2eeMaterial.contentPublicKey,
            randomBytes: length => new Uint8Array(length).fill(17),
        });
        await db.teamCredentialRecipientMaterial.update({
            where: {
                resourceId_recipientAccountId_sourceMemberKey: {
                    resourceId: resource.id,
                    recipientAccountId: recipient.id,
                    sourceMemberKey,
                },
            },
            data: {
                recipientMode: "e2ee",
                recipientContentPublicKeyFingerprint: e2eeMaterial.fingerprint,
                storedMaterial: Buffer.from(JSON.stringify(encryptedStored)),
            },
        });
        queries.length = 0;
        await expect(readCurrent()).resolves.toMatchObject({ ok: true, recipientMode: 'e2ee', stored: encryptedStored });
        expect(entitlementReads()).toBe(1);
        await expect(inTx(tx => readTeamCredentialDirectMaterialCensusInTx(tx, {
            actorAccountId: custodian.id,
            teamId: team.id,
            resourceId: resource.id,
            cursor: null,
        }))).resolves.toMatchObject({
            ok: true,
            recipients: [{ recipientAccountId: recipient.id, readiness: "ready" }],
        });

        // Rotating only the content key under the same Account signing key
        // must also invalidate the old tuple in the reconstructible census.
        const rotatedE2eeMaterial = createE2eeAccountMaterial(e2eeMaterial.signing);
        await db.account.update({
            where: { id: recipient.id },
            data: {
                contentPublicKey: Buffer.from(rotatedE2eeMaterial.contentPublicKey),
                contentPublicKeySig: Buffer.from(rotatedE2eeMaterial.contentPublicKeySig),
            },
        });
        await expect(readCurrent()).resolves.toEqual({ ok: false, outcome: 'unavailable', reason: 'recipient_binding_changed' });
        await expect(inTx(tx => readTeamCredentialDirectMaterialCensusInTx(tx, {
            actorAccountId: custodian.id,
            teamId: team.id,
            resourceId: resource.id,
            cursor: null,
        }))).resolves.toMatchObject({
            ok: true,
            recipients: [{ recipientAccountId: recipient.id, readiness: "preparing" }],
        });

        await db.teamCredentialMemberGrant.delete({ where: {
            resourceId_teamMembershipId: { resourceId: resource.id, teamMembershipId: membership.id },
        } });
        await expect(readCurrent()).resolves.toMatchObject({ ok: false, reason: "access_removed" });

        await db.teamCredentialResource.delete({ where: { id: resource.id } });
        await expect(inTx(tx => readTeamCredentialActivityInTx(tx, {
            resourceId: resource.id,
            actorAccountId: custodian.id,
            authentication: { authenticationAuthority: "present_user" },
        }))).resolves.toMatchObject({
            ok: true,
            page: {
                items: expect.arrayContaining([expect.objectContaining({
                    kind: "direct_delivered",
                    actorDisplayName: null,
                    subjectDisplayName: projectTeamCredentialResourceDisplayNameForRecipient({ serialized: resource.displayName, recipientAccountId: custodian.id }),
                })]),
                nextCursor: null,
            },
        });
    });

    it("retains upgraded Direct delivery before activation", async () => {
        // Round-4 ruling 4: after the recipient rotates, no Direct material may target its retired key.
        const custodian = await db.account.create({ data: { encryptionMode: "plain", publicKey: null } });
        const rotated = await createRotatedE2eeAccount({ seed: 61 });
        const upgradedMaterial = createE2eeAccountMaterial();
        const upgraded = await db.account.create({ data: {
            encryptionMode: "e2ee",
            publicKey: Buffer.from(upgradedMaterial.signing.publicKey).toString("hex"),
            contentPublicKey: Buffer.from(upgradedMaterial.contentPublicKey),
            contentPublicKeySig: Buffer.from(upgradedMaterial.contentPublicKeySig),
            accountScopedWriteV2At: new Date(),
        } });
        const team = await db.team.create({ data: { name: "Rotated Direct recipient" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: "owner" } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: rotated.accountId, role: "member" } });
        const upgradedMembership = await db.teamMembership.create({ data: { teamId: team.id, accountId: upgraded.id, role: "member" } });
        const service = { pluginId: "example.accounts", localId: "service" };
        const sourceAccount = { service, accountId: "source" };
        const sourceCredential = await db.serviceAccountToken.create({ data: {
            accountId: custodian.id,
            ...createServiceAccountTokenIdentityFields({ ref: sourceAccount, authenticationModeId: "api-key" }),
            token: Buffer.from("source-secret"),
            metadata: directCredentialMetadata("csr_dddddddddddddddddddddd"),
        } });
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id,
            custodianAccountId: custodian.id,
            displayName: storedPlainPrivateLabel("Static credential"),
            disclosureCeiling: "direct_allowed",
            sessionUsePolicy: "team_visibility_required",
            sourceBindingJson: JSON.stringify({ v: 1, kind: "connected_account", target: {
                kind: "account", account: sourceAccount,
            }, credentialIncarnation: sourceCredential.id }),
            memberGrants: { create: [
                { teamMembershipId: membership.id, deliveryMode: "direct" },
                { teamMembershipId: upgradedMembership.id, deliveryMode: "direct" },
            ] },
        } });
        const sourceMember = { kind: "connected_account" as const, service, connectedAccountId: "source" };
        const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1(sourceMember);
        const sourceVersion = computeTeamCredentialConnectedAccountSourceVersionV1({
            sourceAccountId: sourceAccount.accountId,
            credentialIncarnation: sourceCredential.id,
            sourceMember,
            credentialRevision: "csr_dddddddddddddddddddddd",
            configurationRevision: null,
            authenticationModeId: "api-key",
            contributionContractVersion: TEST_DIRECT_CONTRIBUTION_CONTRACT_VERSION,
        });
        const census = await inTx(tx => prepareTeamCredentialRecipientMaterialInTx(tx, {
            actorAccountId: custodian.id, teamId: team.id, resourceId: resource.id, sourceMemberKey, cursor: null,
        }));
        expect(census).toMatchObject({ ok: true });
        if (!census.ok) throw new Error("Expected Direct preparation");
        expect(census.recipients.map(recipient => recipient.recipientAccountId)).toEqual([upgraded.id]);
        await expect(inTx(tx => readTeamCredentialDirectMaterialCensusInTx(tx, {
            actorAccountId: custodian.id, teamId: team.id, resourceId: resource.id, cursor: null,
        }))).resolves.toMatchObject({ ok: true,
            recipients: expect.arrayContaining([
                { recipientAccountId: rotated.accountId, readiness: "recipient_binding_changed" },
                { recipientAccountId: upgraded.id, readiness: "preparing" },
            ]) });

        const retiredPublicKey = tweetnacl.box.keyPair.fromSecretKey(rotated.retiredContent.secretKey).publicKey;
        const stored = createTeamCredentialDirectMaterialStoredV1({
            recipientMode: "e2ee", recipientContentPublicKey: retiredPublicKey, randomBytes: tweetnacl.randomBytes,
            payload: {
                v: 1, domain: "happier.team-credential-direct-material", homeServerIdentityId: "home",
                teamId: team.id, resourceId: resource.id, resourceRevision: resource.revision,
                recipientAccountId: rotated.accountId, sourceMember, sourceVersion,
                material: { kind: "qualified_connected_account", credential: { v: 1, values: { token: "secret-value" } },
                    configuration: null, authenticationModeId: "api-key" },
            },
        });
        const retiredFingerprint = (await db.account.findUniqueOrThrow({ where: { id: rotated.accountId },
            select: { contentPublicKey: true } })).contentPublicKey;
        await expect(inTx(tx => upsertTeamCredentialRecipientMaterialInTx(tx, {
            actorAccountId: custodian.id, resourceId: resource.id, recipientAccountId: rotated.accountId,
            sourceMemberKey, sourceVersion, recipientMode: "e2ee",
            recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(retiredFingerprint!),
            stored, expectedResourceRevision: resource.revision,
            expectedStoredSourceVersion: null, expectedPublishedSourceVersion: null,
        }))).resolves.toMatchObject({ ok: false, reason: "recipient_binding_changed" });
        expect(await db.teamCredentialRecipientMaterial.count({ where: { resourceId: resource.id } })).toBe(0);
    });

    it("prepares Team Direct for the current signed recipient after activation", async () => {
        const homeId = await getOrCreateServerIdentityId();
        const fixture = await createTeamDirectActionMaterialFixture({ homeServerIdentityId: homeId });
        const { custodian, team, resource, sourceMemberKey, sourceVersion, payload } = fixture;
        const rotated = await createRotatedE2eeAccount({ seed: 62, existingAccountId: fixture.recipient.id });
        const input = {
            actorAccountId: custodian.id, teamId: team.id, resourceId: resource.id, sourceMemberKey, cursor: null,
        };
        writerActivation.enabled = true;
        try {
            const preparation = await inTx(tx => prepareTeamCredentialRecipientMaterialInTx(tx, input));
            expect(preparation).toMatchObject({ ok: true, recipients: [{
                recipientAccountId: rotated.accountId, recipientMode: "e2ee", recipientContentPublicKey: null,
                storedTupleCurrent: false, signedXWingRecipient: { binding: { v: 2 } }, recipientEd25519Pk: expect.any(String),
            }] });
            if (!preparation.ok || !preparation.recipients[0]) throw new Error("Expected current Team Direct recipient");
            const prepared = preparation.recipients[0];
            const verified = await resolveVerifiedResourceRecipientV1({ ...prepared, homeId, accountId: rotated.accountId });
            expect(verified?.publicKey).toEqual(rotated.currentRecipient.publicKey);
            expect(verified?.bindingFingerprint).toBe(prepared.recipientContentPublicKeyFingerprint);
            if (!verified) throw new Error("Expected independently verified Team Direct binding");
            await expect(inTx(tx => readTeamCredentialDirectMaterialCensusInTx(tx, input))).resolves.toMatchObject({
                ok: true, recipients: [{ recipientAccountId: rotated.accountId, readiness: "preparing" }],
            });

            const kem = await loadXWingDraft11();
            const stored = createTeamCredentialDirectMaterialOtherV1({
                payload, recipientPublicKey: verified.publicKey, kem, randomBytes: tweetnacl.randomBytes,
            });
            const publication = {
                ...input, recipientAccountId: rotated.accountId, sourceVersion, recipientMode: "e2ee" as const,
                recipientContentPublicKeyFingerprint: prepared.recipientContentPublicKeyFingerprint,
                expectedResourceRevision: resource.revision, expectedStoredSourceVersion: prepared.expectedStoredSourceVersion,
                expectedPublishedSourceVersion: preparation.publishedSourceVersion,
            };
            const predecessor = createTeamCredentialDirectMaterialStoredV1({
                payload, recipientMode: "e2ee", recipientContentPublicKey: rotated.retiredContent.publicKey,
                randomBytes: tweetnacl.randomBytes,
            });
            await expect(inTx(tx => upsertTeamCredentialRecipientMaterialInTx(tx, {
                ...publication, stored: predecessor,
            }))).resolves.toMatchObject({ ok: false, reason: "invalid_material" });
            await expect(inTx(tx => upsertTeamCredentialRecipientMaterialInTx(tx, {
                ...publication, recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(rotated.retiredContent.publicKey),
                stored,
            }))).resolves.toMatchObject({ ok: false, reason: "recipient_binding_changed" });
            await expect(inTx(tx => upsertTeamCredentialRecipientMaterialInTx(tx, {
                ...publication, stored,
            }))).resolves.toMatchObject({ ok: true, changed: true });
            await expect(inTx(tx => readTeamCredentialDirectMaterialCensusInTx(tx, input))).resolves.toMatchObject({
                ok: true, recipients: [{ recipientAccountId: rotated.accountId, readiness: "ready" }],
            });
            const read = await fixture.readCurrent();
            expect(read).toMatchObject({ ok: true, stored });
            if (!read.ok) throw new Error("Expected admitted Team Direct material");
            const expected = { ...payload, sourceMemberKey };
            expect(materializeTeamCredentialDirectMaterialV1({
                stored: read.stored, recipientMode: read.recipientMode, expected,
                other: { recipient: rotated.currentRecipient, kem },
            })).toEqual(payload);
            expect(materializeTeamCredentialDirectMaterialV1({
                stored: read.stored, recipientMode: read.recipientMode, expected: { ...expected, resourceId: "foreign-resource" },
                other: { recipient: rotated.currentRecipient, kem },
            })).toBe(null);
        } finally {
            writerActivation.enabled = false;
        }
    });

    it("does not let an older preparation overwrite a newer material tuple", async () => {
        const custodian = await db.account.create({ data: { encryptionMode: "plain", publicKey: null } });
        const recipient = await db.account.create({ data: { encryptionMode: "plain", publicKey: null } });
        const team = await db.team.create({ data: { name: "Direct material CAS team" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: "owner" } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: recipient.id, role: "member" } });
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id,
            custodianAccountId: custodian.id,
            displayName: "Static credential",
            disclosureCeiling: "direct_allowed",
            sessionUsePolicy: "personal_allowed",
            sourceBindingJson: JSON.stringify({ v: 1, kind: "provider_connection", connectionId: "connection", connectionSecurityFingerprint: `connection-security:v1:${"a".repeat(43)}`, credentialSlotId: "apiKey" }),
            memberGrants: { create: { teamMembershipId: membership.id, deliveryMode: "direct" } },
        } });
        const sourceMember = { kind: "provider_credential_slot" as const, connectionId: "connection" as ProviderConnectionId, credentialSlotId: "apiKey" };
        const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1(sourceMember);
        const sourceVersion = "provider-source-v1";
        const storedFor = (sourceVersion: string, value: string) => createTeamCredentialDirectMaterialStoredV1({
            recipientMode: "plain",
            payload: {
                v: 1,
                domain: "happier.team-credential-direct-material",
                homeServerIdentityId: "home",
                teamId: team.id,
                resourceId: resource.id,
                resourceRevision: resource.revision,
                recipientAccountId: recipient.id,
                sourceMember,
                sourceVersion,
                material: {
                    kind: "provider_api_key", value,
                    runtimeBinding: {
                        provider: { identity: { pluginId: "happier.provider.test", localId: "test" }, definitionRevision: 1 },
                        endpoint: {
                            endpointTemplateId: "responses", normalizedUrl: "https://api.example.test/v1",
                            protocol: "openai-responses", publicHeaders: {},
                        },
                        credentialTransport: {
                            id: "api-key", protocols: ["openai-responses"], uses: ["runtime"],
                            destination: { kind: "httpHeader", name: "Authorization", format: "bearer" },
                        },
                    },
                },
            },
        });

        await expect(inTx(tx => upsertTeamCredentialRecipientMaterialInTx(tx, {
            actorAccountId: custodian.id,
            resourceId: resource.id,
            recipientAccountId: recipient.id,
            sourceMemberKey,
            sourceVersion,
            recipientMode: "plain",
            recipientContentPublicKeyFingerprint: null,
            stored: storedFor(sourceVersion, "first"),
            expectedResourceRevision: resource.revision,
            expectedStoredSourceVersion: null,
            expectedPublishedSourceVersion: null,
        }))).resolves.toMatchObject({ ok: true });
        await expect(inTx(tx => upsertTeamCredentialRecipientMaterialInTx(tx, {
            actorAccountId: custodian.id,
            resourceId: resource.id,
            recipientAccountId: recipient.id,
            sourceMemberKey,
            sourceVersion,
            recipientMode: "plain",
            recipientContentPublicKeyFingerprint: null,
            stored: storedFor(sourceVersion, "newer"),
            expectedResourceRevision: resource.revision,
            expectedStoredSourceVersion: sourceVersion,
            expectedPublishedSourceVersion: sourceVersion,
        }))).resolves.toMatchObject({ ok: true, sourceVersion });

        await expect(inTx(tx => upsertTeamCredentialRecipientMaterialInTx(tx, {
            actorAccountId: custodian.id,
            resourceId: resource.id,
            recipientAccountId: recipient.id,
            sourceMemberKey,
            sourceVersion: "source-old",
            recipientMode: "plain",
            recipientContentPublicKeyFingerprint: null,
            stored: storedFor("source-old", "stale"),
            expectedResourceRevision: resource.revision,
            expectedStoredSourceVersion: "stale-observation",
            expectedPublishedSourceVersion: null,
        }))).resolves.toEqual({ ok: false, reason: "source_changed" });
        await expect(db.teamCredentialRecipientMaterial.findUniqueOrThrow({
            where: { resourceId_recipientAccountId_sourceMemberKey: { resourceId: resource.id, recipientAccountId: recipient.id, sourceMemberKey } },
            select: { sourceVersion: true },
        })).resolves.toEqual({ sourceVersion });

        // A rejection decided after the publication precondition must leave the
        // published version alone: advancing it would strand every recipient
        // whose still-valid row carries the previous one.
        const publishedBefore = await db.teamCredentialResource.findUniqueOrThrow({
            where: { id: resource.id },
            select: { directSourceVersionsJson: true },
        });
        await expect(inTx(tx => upsertTeamCredentialRecipientMaterialInTx(tx, {
            actorAccountId: custodian.id,
            resourceId: resource.id,
            recipientAccountId: recipient.id,
            sourceMemberKey,
            sourceVersion: "source-old",
            recipientMode: "plain",
            recipientContentPublicKeyFingerprint: null,
            stored: storedFor("source-old", "stale"),
            expectedResourceRevision: resource.revision,
            expectedStoredSourceVersion: "stale-observation",
            expectedPublishedSourceVersion: sourceVersion,
        }))).resolves.toEqual({ ok: false, reason: "source_changed" });
        await expect(db.teamCredentialResource.findUniqueOrThrow({
            where: { id: resource.id },
            select: { directSourceVersionsJson: true },
        })).resolves.toEqual(publishedBefore);
        await expect(db.teamCredentialRecipientMaterial.findUniqueOrThrow({
            where: { resourceId_recipientAccountId_sourceMemberKey: { resourceId: resource.id, recipientAccountId: recipient.id, sourceMemberKey } },
            select: { sourceVersion: true },
        })).resolves.toEqual({ sourceVersion });

        // A recipient key that no longer matches is the same shape and must be
        // just as inert.
        await expect(inTx(tx => upsertTeamCredentialRecipientMaterialInTx(tx, {
            actorAccountId: custodian.id,
            resourceId: resource.id,
            recipientAccountId: recipient.id,
            sourceMemberKey,
            sourceVersion: "provider-source-v2",
            recipientMode: "plain",
            recipientContentPublicKeyFingerprint: "content-key:v1:unexpected",
            stored: storedFor("provider-source-v2", "rotated"),
            expectedResourceRevision: resource.revision,
            expectedStoredSourceVersion: sourceVersion,
            expectedPublishedSourceVersion: sourceVersion,
        }))).resolves.toEqual({ ok: false, reason: "invalid_material" });
        await expect(db.teamCredentialResource.findUniqueOrThrow({
            where: { id: resource.id },
            select: { directSourceVersionsJson: true },
        })).resolves.toEqual(publishedBefore);

        // The same rotation with every precondition satisfied still commits
        // publication and the accepted tuple together.
        const where = { resourceId_recipientAccountId_sourceMemberKey: {
            resourceId: resource.id, recipientAccountId: recipient.id, sourceMemberKey,
        } };
        await db.teamCredentialRecipientMaterial.update({
            where,
            data: { storedMaterial: Buffer.from(JSON.stringify(storedFor(sourceVersion, "legacy"))) },
        });
        await expect(inTx(tx => upsertTeamCredentialRecipientMaterialInTx(tx, {
            actorAccountId: custodian.id,
            resourceId: resource.id,
            recipientAccountId: recipient.id,
            sourceMemberKey,
            sourceVersion: "provider-source-v2",
            recipientMode: "plain",
            recipientContentPublicKeyFingerprint: null,
            stored: storedFor("provider-source-v2", "rotated"),
            expectedResourceRevision: resource.revision,
            expectedStoredSourceVersion: sourceVersion,
            expectedPublishedSourceVersion: sourceVersion,
        }))).resolves.toMatchObject({ ok: true, sourceVersion: "provider-source-v2" });
        await expect(db.teamCredentialResource.findUniqueOrThrow({
            where: { id: resource.id },
            select: { directSourceVersionsJson: true },
        })).resolves.toEqual({
            directSourceVersionsJson: JSON.stringify({ [sourceMemberKey]: "provider-source-v2" }),
        });
        const updatedMaterial = await db.teamCredentialRecipientMaterial.findUniqueOrThrow({ where });
        expect(updatedMaterial.sourceVersion).toBe("provider-source-v2");
        expect(JSON.parse(new TextDecoder().decode(updatedMaterial.storedMaterial))).toEqual({
            v: 1, storage: "server_sealed_json_v1", ciphertext: expect.any(String),
        });
    });

    it("accepts only a currently enabled member of the pinned Connected Service Pool", async () => {
        const custodian = await db.account.create({ data: { encryptionMode: "plain", publicKey: null } });
        const recipient = await db.account.create({ data: { encryptionMode: "plain", publicKey: null } });
        const team = await db.team.create({ data: { name: "Direct Pool team" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: "owner" } });
        const recipientMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: recipient.id, role: "member" },
        });
        const service = { pluginId: "example.connected-accounts", localId: "service" };
        const accountRef = { service, accountId: "pool-member" };
        const credential = await db.serviceAccountToken.create({
            data: {
                accountId: custodian.id,
                ...createServiceAccountTokenIdentityFields({ ref: accountRef, authenticationModeId: "api-key" }),
                token: Buffer.from("pool-secret"),
                metadata: directCredentialMetadata("csr_eeeeeeeeeeeeeeeeeeeeee"),
            },
        });
        const groupId = "shared-pool";
        const pool = await db.connectedServiceAuthGroup.create({
            data: {
                accountId: custodian.id,
                servicePluginId: service.pluginId,
                serviceLocalId: service.localId,
                qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(service),
                qualifiedGroupDigest: createQualifiedConnectedAccountGroupDigest({ service, groupId }),
                groupId,
                policyJson: "{}",
            },
        });
        await db.connectedServiceAuthGroupMember.create({ data: {
            groupDbId: pool.id,
            accountId: custodian.id,
            qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(service),
            qualifiedGroupDigest: createQualifiedConnectedAccountGroupDigest({ service, groupId }),
            qualifiedIdentityDigest: createQualifiedConnectedAccountIdentityDigest(accountRef),
            credentialId: credential.id,
            priority: 0,
            enabled: true,
        } });
        const resource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: custodian.id,
                displayName: "Shared Pool",
                disclosureCeiling: "direct_allowed",
                sessionUsePolicy: "personal_allowed",
                sourceBindingJson: JSON.stringify({
                    v: 1,
                    kind: "connected_pool",
                    target: { kind: "group", service, groupId },
                    poolIncarnation: pool.id,
                }),
                memberGrants: {
                    create: { teamMembershipId: recipientMembership.id, deliveryMode: "direct" },
                },
            },
        });
        const sourceMember = {
            kind: "connected_account" as const,
            service,
            connectedAccountId: accountRef.accountId,
        };
        const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1(sourceMember);
        const connectedAccountSourceVersion = computeTeamCredentialConnectedAccountSourceVersionV1({
            sourceAccountId: accountRef.accountId,
            credentialIncarnation: credential.id,
            sourceMember,
            credentialRevision: "csr_eeeeeeeeeeeeeeeeeeeeee",
            configurationRevision: null,
            authenticationModeId: "api-key",
            contributionContractVersion: TEST_DIRECT_CONTRIBUTION_CONTRACT_VERSION,
            privateConfigurationFingerprint: 'pool-service-configuration',
        });
        const poolSourceVersion = computeTeamCredentialPoolMemberSourceVersionV1({
            connectedAccountSourceVersion,
            poolIncarnation: pool.id,
            memberEnabled: true,
        });
        const stored = createTeamCredentialDirectMaterialStoredV1({
            recipientMode: "plain",
            payload: {
                v: 1,
                domain: "happier.team-credential-direct-material",
                homeServerIdentityId: "home",
                teamId: team.id,
                resourceId: resource.id,
                resourceRevision: resource.revision,
                recipientAccountId: recipient.id,
                sourceMember,
                sourceVersion: poolSourceVersion,
                material: {
                    kind: "qualified_connected_account",
                    credential: { v: 1, values: { token: "pool-secret" } },
                    configuration: null,
                    authenticationModeId: "api-key",
                },
            },
        });
        const upsert = () => inTx((tx) => upsertTeamCredentialRecipientMaterialInTx(tx, {
            actorAccountId: custodian.id,
            resourceId: resource.id,
            recipientAccountId: recipient.id,
            sourceMemberKey,
            sourceVersion: poolSourceVersion,
            recipientMode: "plain",
            recipientContentPublicKeyFingerprint: null,
            stored,
            expectedResourceRevision: resource.revision,
            expectedStoredSourceVersion: null,
            expectedPublishedSourceVersion: null,
        }));

        await expect(upsert()).resolves.toMatchObject({ ok: true });
        await expect(inTx((tx) => readTeamCredentialDirectMaterialCensusInTx(tx, {
            actorAccountId: custodian.id,
            teamId: team.id,
            resourceId: resource.id,
            cursor: null,
        }))).resolves.toMatchObject({
            ok: true,
            recipients: [{ recipientAccountId: recipient.id, readiness: "ready" }],
        });
        const otherAccounts = Array.from({ length: 100 }, () => ({ id: crypto.randomUUID(), encryptionMode: "plain" }));
        await db.account.createMany({ data: otherAccounts });
        await db.teamMembership.createMany({ data: otherAccounts.map(({ id }) => ({ teamId: team.id, accountId: id, role: "member" })) });
        await inReadSnapshot(async tx => {
            const measured = observePrismaReads(tx, ["connectedServiceAuthGroup", "serviceAccountToken", "teamCredentialResource"]);
            expect(await readTeamCredentialPreparationInTx(measured.tx, {
                actorAccountId: custodian.id,
                teamId: team.id,
                resourceId: resource.id,
            })).toMatchObject({ ok: true, status: "ready", counts: { pending: 0 } });
            const sourceReads = measured.reads.filter(read => /^(connectedServiceAuthGroup|serviceAccountToken)\./.test(read));
            expect(sourceReads).toEqual(["connectedServiceAuthGroup.findUnique"]);
            expect(measured.reads.filter(read => read === "teamCredentialResource.findUnique")).toHaveLength(1);
        });
        await db.connectedServiceAuthGroupMember.updateMany({
            where: { groupDbId: pool.id, credentialId: credential.id },
            data: { enabled: false },
        });
        await expect(inTx((tx) => readCurrentTeamCredentialRecipientMaterialInTx(tx, {
            teamId: team.id,
            resourceId: resource.id,
            recipientAccountId: recipient.id,
            slot: { kind: "connected_service_purpose", purpose: {
                consumer: { pluginId: "example.agent", localId: "runtime" }, purpose: "model-request",
            } },
            disclosedMember: accountRef,
            consumer: { kind: "platform_operation", operationId: "pool-member-disabled" },
            sessionAuthentication: { env: process.env, authority: "present_user", authenticationEvidence: [] },
            authentication: { authenticationAuthority: "present_user" },
        }))).resolves.toMatchObject({ ok: false, reason: "source_changed" });
        await expect(inTx((tx) => readTeamCredentialDirectMaterialCensusInTx(tx, {
            actorAccountId: custodian.id,
            teamId: team.id,
            resourceId: resource.id,
            cursor: null,
        }))).resolves.toMatchObject({ ok: true, recipients: [{ readiness: "preparing" }] });
    });
});
