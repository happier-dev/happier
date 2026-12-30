import {
    PASSWORD_ENVELOPE_WRITER_PROFILE_V1,
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
    formatSharedSavedSecretRefV1,
    promotePersonalSavedSecretReference,
    sealEncryptedDataKeyEnvelopeV1,
    sealSavedSecretResourceStoredContentV1,
} from "@happier-dev/protocol";
import { buildConnectedServicesAccountChangeV1 } from "@happier-dev/protocol/changes";
import tweetnacl from "tweetnacl";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { getActivePrismaRuntime } from "@/storage/prisma";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { openPlainAccountSettingsDbValue } from "@/app/encryption/accountSettingsStorage";
import * as accountCurrentness from "@/app/encryption/accountContentKeyAdmission";
import { createRotatedE2eeAccount } from "@/testkit/rotatedAccount";
import { createSavedSecretWriteRecipient, SAVED_SECRET_FIXTURE_DATA_KEY } from "@/testkit/savedSecretWriteRecipient";
import { sealAccountRecipientDataKey } from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";

import {
    SavedSecretResourceTransactionAbort,
    createSavedSecretResourceInTx,
    deleteSavedSecretResourceInTx,
    listSavedSecretResourceMaterialsForAccountInTx,
    listSavedSecretResourcesForAccountInTx,
    listSavedSecretResourcePageForAccountInTx,
    promoteSavedSecretResourceInTx,
    repairSavedSecretResourceKeyEnvelopesInTx,
    setSavedSecretResourceGrantsInTx,
    updateSavedSecretResourceInTx,
} from "./savedSecretResourceService";
import { hashPasswordMaterial } from "@/app/auth/password/passwordMaterialVerifier";
import { buildProfilePhysicalKey, PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY } from '@/app/kv/accountScopedKv';
import { ProfileRecordV1Schema, resolveEffectiveProfileSecretBindingsV1, sealProfileRecordContentV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { deriveSavedSecretImportResourceIdV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import * as resourceService from './savedSecretResourceService';
import { deleteQualifiedConnectedServiceCredential, listQualifiedConnectedAccounts, mutateQualifiedConnectedServiceCredential, readQualifiedConnectedServiceCredential } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { createArtifactTx, updateArtifactTx } from '@/app/artifacts/artifactWriteService';
import { AIBackendProfileSchema } from '@happier-dev/protocol/profiles/backendProfileSchema';
import { mutateProfileTransferInTx, readProfileTransferControlInTx } from '@/app/account/profiles/profileTransferRows';
import { mutateProfileRowsInTx, readProfileReferenceGuardInTx } from '@/app/account/profiles/profileRows';
import { prepareAcpCatalogTransferV2 } from '@happier-dev/protocol/acp/catalog/transferAcpCatalogV2';
import { mutateRemoteHostCatalogRowInTx } from '@/app/account/remoteHosts/remoteHostRows';
import { sealMcpServerCatalogContentV1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { McpServerCatalogRowMutationV1Schema } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { readMcpServerCatalogRowInTx, mutateMcpServerCatalogRowInTx } from '@/app/account/mcp/serverRows';
import type { AccountSettingsStoredContentEnvelope } from '@happier-dev/protocol/account/settings/accountSettingsStoredContentEnvelope';
import { admitAccountWritePolicy, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { sealConnectedAccountCatalogContentV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { readProviderConnectionsRowInTx } from '@/app/account/providers/connectionRows';
import { readConnectedAccountCatalogRowInTx } from '@/app/account/connectedAccounts/configurationRows';
import type { SavedSecretCatalogRevisionsV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { NOTIFICATION_CHANNELS_ACCOUNT_KV_KEY_V1, NotificationChannelCatalogRecordV1Schema } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { sealPromptLibraryContentV1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { mutatePromptLibraryRowInTx, readPromptLibraryRowInTx } from '@/app/account/prompts/promptLibraryRows';
import { SharedSavedSecretListOutputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import type { SavedSecretResourceContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { openSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { computeContentPublicKeyFingerprint } from "@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint";
import { SavedSecretResourceStoredContentV1Schema } from "@happier-dev/protocol/account/settings/savedSecretResourceContentV1";
import { decodeSensitiveContentFromAtRestStorage, encodeSensitiveContentForAtRestStorage } from '@/app/encryption/sensitiveContentAtRestStorage';

import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import {
    createManagedMachinePresetSavedSecretReferenceRewriteV1,
    openManagedMachinePresetContentV1,
    openManagedMachinePresetRecipientProjectionWithDataKeyV1,
    projectManagedMachinePresetForRecipientV1,
    rewriteManagedMachinePresetSavedSecretReferencesV1,
    sealManagedMachinePresetContentV1,
    type ManagedMachinePresetContentV1,
} from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { readStoredOpaquePresetLaunch, storeOpaquePresetLaunch } from '@/app/machines/managed/managedMachineProjection';
const ACCEPTED_EMAIL_PASSWORD = { kind: "home_method" as const, methodId: "email_password" };
const EMAIL_PASSWORD_EVIDENCE = [ACCEPTED_EMAIL_PASSWORD];
const HOME_OFFERS_EMAIL_PASSWORD = {
    HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: "1",
    HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
    HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
};

function createE2eeAccountMaterial() {
    const { publicKey: contentPublicKey } = tweetnacl.box.keyPair();
    return {
        account: { encryptionMode: "e2ee", ...createSignedAccountContentBinding(contentPublicKey) },
        contentPublicKey,
    };
}

function managedPresetRandomBytes(initialValue: number): (length: number) => Uint8Array {
    let value = initialValue;
    return (length) => new Uint8Array(length).fill(value++);
}

function sealTestDataKey(recipientPublicKey: Uint8Array): Uint8Array {
    return sealEncryptedDataKeyEnvelopeV1({
        purpose: 'saved-secret',
        suite: 'legacy',
        dataKey: SAVED_SECRET_FIXTURE_DATA_KEY,
        recipientPublicKey,
        randomBytes: (length) => new Uint8Array(length).fill(9),
    });
}

function sealTestResource(resourceId: string, name = "Shared token") {
    return sealSavedSecretResourceStoredContentV1({
        resourceId,
        mode: "e2ee",
        resourceDataKey: SAVED_SECRET_FIXTURE_DATA_KEY,
        content: { v: 1, name, kind: "token", value: "secret-value" },
        randomBytes: (length) => new Uint8Array(length).fill(8),
    });
}

describe("Saved Secret resource service (SQLite integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-saved-secret-resource-",
            initAuth: false,
            initEncrypt: true,
        });
    }, 300_000);

    afterAll(async () => {
        await harness.close();
    });

    beforeEach(() => {
        harness.resetEnv();
    });

    afterEach(async () => {
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.savedSecretResourceKeyEnvelope.deleteMany(),
            () => db.savedSecretGroupGrant.deleteMany(),
            () => db.savedSecretTeamGrant.deleteMany(),
            () => db.savedSecretAccountGrant.deleteMany(),
            () => db.savedSecretResource.deleteMany(),
            () => db.managedMachine.deleteMany(),
            () => db.managedMachinePreset.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.accountSettingsSnapshot.deleteMany(),
            () => db.userKVStore.deleteMany(),
            () => db.artifactGrant.deleteMany(),
            () => db.artifactRevision.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.teamGroupMembership.deleteMany(),
            () => db.teamGroup.deleteMany(),
            () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(),
            () => db.accountPasswordCredential.deleteMany(),
            () => db.accountIdentity.deleteMany(),
            () => db.userRelationship.deleteMany(),
            () => db.serviceAccountToken.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it.each(['plain', 'e2ee'] as const)('lists value-free storage descriptors without opening %s content', async mode => {
        const ownerMaterial = mode === 'e2ee' ? await createSavedSecretWriteRecipient(120) : null;
        const owner = ownerMaterial
            ? await db.account.findUniqueOrThrow({ where: { id: ownerMaterial.id } })
            : await db.account.create({ data: { encryptionMode: mode } });
        const ownerEnvelope = await ownerMaterial?.seal();
        const provider = { pluginId: 'happier.secret-source.onepassword', localId: 'onepassword' };
        const variants: readonly Readonly<{ content: SavedSecretResourceContentV1; storage: object }>[] = [
            { content: { v: 1, name: 'Value', kind: 'token', value: 'private-value-sentinel' }, storage: { kind: 'value' } },
            { content: { v: 2, name: 'Passkey', kind: 'other', source: { kind: 'passkey', rpId: 'private-rp.example',
                credentialId: 'AQID', userHandle: 'BAUG', privateKey: 'cHJpdmF0ZS1rZXk=', algorithm: -7,
                signCount: 0, backupEligibility: true, backupState: true } }, storage: { kind: 'passkey' } },
            { content: { v: 2, name: 'Linked', kind: 'token', source: { kind: 'external', contribution: provider,
                account: 'private-account-sentinel', reference: 'op://private-vault/private-item/private-field' } },
                storage: { kind: 'external', provider } },
        ];
        for (const [index, variant] of variants.entries()) {
            const resourceId = `storage-${mode}-${index}`;
            const storedContent = sealSavedSecretResourceStoredContentV1({ resourceId, mode, content: variant.content,
                resourceDataKey: SAVED_SECRET_FIXTURE_DATA_KEY, randomBytes: length => new Uint8Array(length).fill(8) });
            expect(await inTx(tx => createSavedSecretResourceInTx(tx, { accountId: owner.id, resourceId,
                displayName: variant.content.name, kind: variant.content.kind, encryptionMode: mode, storedContent,
                ...(ownerEnvelope ? { keyEnvelopes: [ownerEnvelope] } : {}) }))).toMatchObject({ ok: true });
            const row = await db.savedSecretResource.findUniqueOrThrow({ where: { id: resourceId } });
            // The incumbent default codec is the pre-descriptor reader: it drops
            // the additive header and still returns the exact original material.
            const legacyEnvelope = decodeSensitiveContentFromAtRestStorage({
                keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'], value: row.storedContent });
            expect(legacyEnvelope).not.toHaveProperty('storage');
            if (mode === 'e2ee') expect(JSON.stringify(legacyEnvelope)).not.toContain('private-value-sentinel');
            expect(openSavedSecretResourceStoredContentV1({ resourceId, mode, storedContent: legacyEnvelope,
                resourceDataKey: SAVED_SECRET_FIXTURE_DATA_KEY })).toEqual(variant.content);
        }
        const entries = await inTx(tx => listSavedSecretResourcesForAccountInTx(tx, owner.id));
        const wire = SharedSavedSecretListOutputV1Schema.parse({ resources: entries });
        for (const [index, variant] of variants.entries()) {
            const ref = formatSharedSavedSecretRefV1(`storage-${mode}-${index}`);
            expect(wire.resources.find(entry => 'ref' in entry && entry.ref === ref)).toMatchObject({
                name: mode === 'plain' ? variant.content.name : null,
                storage: variant.storage,
            });
        }
        const serialized = JSON.stringify(wire);
        for (const privateFact of ['private-value-sentinel', 'private-rp.example', 'cHJpdmF0ZS1rZXk=',
            'private-account-sentinel', 'op://private-vault/private-item/private-field', 'storedContent', 'recipientEnvelope']) {
            expect(serialized).not.toContain(privateFact);
        }
        const resourceId = `storage-${mode}-2`;
        const replacement = { v: 1 as const, name: 'Linked', kind: 'token' as const, value: 'replacement-private-value' };
        expect(await inTx(tx => updateSavedSecretResourceInTx(tx, { accountId: owner.id, resourceId,
            expectedRevision: 1, displayName: replacement.name, kind: replacement.kind,
            storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode, content: replacement,
                resourceDataKey: SAVED_SECRET_FIXTURE_DATA_KEY, randomBytes: length => new Uint8Array(length).fill(9) }) })))
            .toMatchObject({ ok: true });
        const updated = await inTx(tx => listSavedSecretResourcesForAccountInTx(tx, owner.id));
        const ref = formatSharedSavedSecretRefV1(resourceId);
        expect(updated.find(entry => 'ref' in entry && entry.ref === ref))
            .toMatchObject({ name: mode === 'plain' ? replacement.name : null, storage: { kind: 'value' }, revision: 2 });
    });

    it('projects consent for the exact shared secret to its owner or qualified Team admin on demand', async () => {
        vi.stubEnv('HAPPIER_FEATURE_TEAMS__ENABLED', '1');
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const admin = await db.account.create({ data: { encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Workflow operators' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: 'owner' },
            { teamId: team.id, accountId: admin.id, role: 'admin' },
            { teamId: team.id, accountId: member.id, role: 'member' },
        ] });
        const resourceId = 'scope-for-workflows';
        const content = { v: 2 as const, name: 'Deployment token', kind: 'token' as const, source: {
            kind: 'external' as const, contribution: { pluginId: 'happier.secret-source.onepassword', localId: 'onepassword' },
            account: 'workflow-test', reference: 'op://private-sentinel/item/field',
        } };
        const storedContent = sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', content });
        expect(await inTx(tx => createSavedSecretResourceInTx(tx, {
            accountId: owner.id, resourceId, displayName: content.name, kind: content.kind,
            encryptionMode: 'plain', storedContent, teamGrants: [team.id],
        }))).toMatchObject({ ok: true });
        await db.savedSecretTeamGrant.updateMany({ where: { resourceId, teamId: team.id }, data: { allowTeamAutomations: true } });

        const read = async (actorAccountId: string, selection: { automationScopesResourceId?: string; sharedWithTeamId?: string }) => {
            const result = await inTx(tx => listSavedSecretResourcePageForAccountInTx(tx, {
                actorAccountId, authentication: { authenticationAuthority: 'present_user' }, ...selection,
            }));
            if (!result.ok) throw new Error(result.error);
            return SharedSavedSecretListOutputV1Schema.parse(result.value).resources;
        };
        const scope = { grant: { kind: 'team', teamId: team.id }, allowed: true };
        expect((await read(owner.id, {}))[0]).not.toHaveProperty('automationScopes');
        expect(await read(owner.id, { automationScopesResourceId: resourceId })).toMatchObject([{ automationScopes: [scope] }]);
        const teamSelection = { automationScopesResourceId: resourceId, sharedWithTeamId: team.id };
        const adminRows = await read(admin.id, teamSelection);
        expect(adminRows).toMatchObject([{ audience: null, automationScopes: [scope] }]);
        expect(JSON.stringify(adminRows)).not.toContain('private-sentinel');
        expect((await read(member.id, teamSelection))[0]).not.toHaveProperty('automationScopes');
    });

    it('shares only external references at Plain create, grant, promotion and update boundaries', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const recipient = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        await db.userRelationship.createMany({ data: [
            { fromUserId: owner.id, toUserId: recipient.id, status: 'friend' },
            { fromUserId: recipient.id, toUserId: owner.id, status: 'friend' },
        ] });
        const storedContent = { t: 'plain' as const, v: { v: 2 as const, name: 'Vault token', kind: 'token' as const,
            source: { kind: 'external' as const, contribution: { pluginId: 'acme.vault', localId: 'vault' },
                account: 'my-account', reference: 'op://vault/item/token' } } };
        const input = { accountId: owner.id, resourceId: 'external-personal', displayName: 'Vault token', kind: 'token' as const,
            encryptionMode: 'plain' as const, storedContent };
        expect(await inTx(tx => createSavedSecretResourceInTx(tx, { ...input, resourceId: 'external-shared', accountGrants: [recipient.id] })))
            .toEqual({ ok: true, value: { resourceId: 'external-shared', revision: 1 } });
        expect(await inTx(tx => createSavedSecretResourceInTx(tx, input))).toEqual({ ok: true, value: { resourceId: input.resourceId, revision: 1 } });
        expect(await inTx(tx => setSavedSecretResourceGrantsInTx(tx, { accountId: owner.id, resourceId: input.resourceId,
            expectedRevision: 1, accountGrants: [recipient.id], teamGrants: [], groupGrants: [] })))
            .toEqual({ ok: true, value: { resourceId: input.resourceId, revision: 2 } });
        expect(await db.savedSecretAccountGrant.count({ where: { resourceId: input.resourceId } })).toBe(1);
        expect(await inTx(tx => promoteSavedSecretResourceInTx(tx, { ...input, resourceId: 'external-promote',
            accountGrants: [recipient.id], nextSettings: null,
            referenceCensus: { scope: 'catalogs', accountMode: 'plain', catalogs: {} },
            profileMutations: [] }))).toMatchObject({ ok: true, value: { resourceId: 'external-promote' } });
        const inlineShared = { ...input, resourceId: 'inline-shared', accountGrants: [recipient.id],
            storedContent: { t: 'plain' as const, v: { v: 1 as const, name: input.displayName, kind: input.kind, value: 'inline' } } };
        expect(await inTx(tx => createSavedSecretResourceInTx(tx, inlineShared))).toMatchObject({ ok: true });
        expect(await inTx(tx => updateSavedSecretResourceInTx(tx, { accountId: owner.id, resourceId: inlineShared.resourceId,
            expectedRevision: 1, displayName: input.displayName, kind: input.kind, storedContent })))
            .toEqual({ ok: true, value: { resourceId: inlineShared.resourceId, revision: 2 } });
        expect(await inTx(tx => updateSavedSecretResourceInTx(tx, { accountId: owner.id, resourceId: input.resourceId,
            expectedRevision: 2, displayName: input.displayName, kind: input.kind, storedContent })))
            .toEqual({ ok: true, value: { resourceId: input.resourceId, revision: 3 } });
        const received = await inTx(tx => listSavedSecretResourceMaterialsForAccountInTx(tx, recipient.id));
        expect(received).toHaveLength(4);
        for (const resource of received) {
            expect(resource).toMatchObject({ encryptionMode: 'plain', storedContent,
                entry: { relationship: 'recipient', materialStatus: 'ready' } });
            expect(resource).not.toHaveProperty('value');
        }
    });

    it.each(['plain', 'e2ee'] as const)('creates and retries a resource-only external-reference batch in a %s Account without changing Settings or catalogs', async mode => {
        const ownerMaterial = mode === 'e2ee' ? await createSavedSecretWriteRecipient(120) : null;
        const owner = ownerMaterial
            ? await db.account.findUniqueOrThrow({ where: { id: ownerMaterial.id } })
            : await db.account.create({ data: { encryptionMode: mode } });
        const ownerEnvelope = await ownerMaterial?.seal();
        const resource = (field: string) => {
            const resourceId = `vault-bulk-${mode}-${field}`;
            const content = { v: 2 as const, name: field, kind: 'token' as const,
                source: { kind: 'external' as const, contribution: { pluginId: 'acme.vault', localId: 'vault' },
                    account: 'personal', reference: `vault://item/${field}` } };
            return { resourceId, displayName: content.name, kind: content.kind, encryptionMode: mode,
                storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode, content,
                    resourceDataKey: SAVED_SECRET_FIXTURE_DATA_KEY, randomBytes: length => new Uint8Array(length).fill(8) }),
                ...(ownerEnvelope ? { keyEnvelopes: [ownerEnvelope] } : {}) };
        };
        const first = resource('username');
        const second = resource('password');
        const input = { accountId: owner.id, ...first, additionalSavedSecretResources: [second],
            nextSettings: null, profileMutations: [],
            referenceCensus: { scope: 'catalogs' as const, accountMode: mode, catalogs: {} } };
        const expected = { ok: true, value: { resourceId: first.resourceId, settingsVersion: owner.settingsVersion } };
        expect(await inTx(tx => promoteSavedSecretResourceInTx(tx, input))).toEqual(expected);
        expect(await inTx(tx => promoteSavedSecretResourceInTx(tx, input))).toEqual(expected);
        const entries = await inTx(tx => listSavedSecretResourcesForAccountInTx(tx, owner.id));
        expect(entries).toHaveLength(2);
        for (const created of [first, second]) {
            expect(entries.find(entry => 'ref' in entry && entry.ref === formatSharedSavedSecretRefV1(created.resourceId)))
                .toMatchObject({ revision: 1, relationship: 'owner', storage: { kind: 'external' } });
            const row = await db.savedSecretResource.findUniqueOrThrow({ where: { id: created.resourceId } });
            const storedContent = decodeSensitiveContentFromAtRestStorage({
                keyPath: ['storage', 'saved_secret_resource', created.resourceId, 'v1'], value: row.storedContent });
            const opened = openSavedSecretResourceStoredContentV1({ resourceId: created.resourceId, mode, storedContent,
                resourceDataKey: SAVED_SECRET_FIXTURE_DATA_KEY });
            expect(opened).toMatchObject({ v: 2, source: { kind: 'external', reference: `vault://item/${created.displayName}` } });
            expect(opened).not.toHaveProperty('value');
        }
        const after = await db.account.findUniqueOrThrow({ where: { id: owner.id } });
        expect({ settings: after.settings, settingsVersion: after.settingsVersion })
            .toEqual({ settings: owner.settings, settingsVersion: owner.settingsVersion });
        expect(await db.userKVStore.count({ where: { accountId: owner.id } })).toBe(0);
    });

    it.each(['invalid', 'collision'] as const)('rolls back a resource-only batch when its second external reference is %s', async failure => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const resource = (resourceId: string) => ({ resourceId, displayName: 'Vault field', kind: 'token' as const,
            encryptionMode: 'plain' as const, storedContent: { t: 'plain' as const, v: { v: 2 as const,
                name: 'Vault field', kind: 'token' as const, source: { kind: 'external' as const,
                    contribution: { pluginId: 'acme.vault', localId: 'vault' }, account: 'personal', reference: `vault://item/${resourceId}` } } } });
        const first = resource('vault-rollback-first');
        const second = resource('vault-rollback-second');
        if (failure === 'collision') {
            expect(await inTx(tx => createSavedSecretResourceInTx(tx, { accountId: owner.id, ...second,
                displayName: 'Existing field', storedContent: { ...second.storedContent, v: { ...second.storedContent.v, name: 'Existing field' } } })))
                .toMatchObject({ ok: true });
        }
        const candidate = failure === 'invalid' ? { ...second, displayName: 'Mismatched field' } : second;
        await expect(inTx(tx => promoteSavedSecretResourceInTx(tx, { accountId: owner.id, ...first,
            additionalSavedSecretResources: [candidate], nextSettings: null, profileMutations: [],
            referenceCensus: { scope: 'catalogs', accountMode: 'plain', catalogs: {} } }))).rejects.toMatchObject({
            error: failure === 'invalid' ? 'invalid_resource' : 'resource_changed',
        });
        expect(await db.savedSecretResource.findUnique({ where: { id: first.resourceId } })).toBeNull();
        expect(await db.savedSecretResource.count({ where: { ownerAccountId: owner.id } })).toBe(failure === 'collision' ? 1 : 0);
        expect(await db.accountChange.count({ where: { accountId: owner.id } })).toBe(failure === 'collision' ? 1 : 0);
    });

    it('retains registry token resources and fences deletion with the captured source revision', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const resourceId = 'registry-delete-token';
        await inTx(tx => createSavedSecretResourceInTx(tx, { accountId: owner.id, resourceId,
            displayName: 'Token', kind: 'token', encryptionMode: 'plain', storedContent: {
                t: 'plain', v: { v: 1, name: 'Token', kind: 'token', value: 'private' } } }));
        const content = sealPromptLibraryContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), mode: 'plain', material: null, record: { key: 'registry-sources', value: {
            v: 2, disabledSourceIds: [], sources: [{ id: 'registry:private', title: 'Private', format: 'git', kinds: ['skill'],
                url: 'https://github.com/acme/private', enabled: false, addedAt: 1, token: { secretRef: formatSharedSavedSecretRefV1(resourceId) } }] } } });
        expect(await inTx(tx => mutatePromptLibraryRowInTx(tx, { accountId: owner.id, key: 'registry-sources',
            expectedRevision: 'absent', sourceSettingsVersion: 0, content, referencedSavedSecretIds: [formatSharedSavedSecretRefV1(resourceId)],
            savedSecretRevisions: [{ resourceId, expectedRevision: 1 }] }))).toMatchObject({ status: 'updated', revision: 0 });
        const base = { accountId: owner.id, resourceId, expectedRevision: 1, expectedSettingsVersion: 0,
            referenceCensus: { accountMode: 'plain' as const, profiles: { referenceGuardRevision: 'absent' as const, rows: [] } } };
        expect(await inTx(tx => deleteSavedSecretResourceInTx(tx, base))).toEqual({ ok: false, error: 'references_conflict' });
        const catalogs = { mcp: 'absent' as const, acp: 'absent' as const, providerConnections: 'absent' as const,
            connectedConfigurations: 'absent' as const, connectedPurposes: 'absent' as const, registrySources: 0 };
        expect(await inTx(tx => deleteSavedSecretResourceInTx(tx, { ...base,
            referenceCensus: { ...base.referenceCensus, catalogs } }))).toEqual({ ok: false, error: 'resource_in_use' });
        expect(await db.savedSecretResource.count()).toBe(1);
        expect(await inTx(tx => readPromptLibraryRowInTx(tx, { accountId: owner.id, key: 'registry-sources' })))
            .toMatchObject({ status: 'present', revision: 0, content });
        expect(await inTx(tx => mutatePromptLibraryRowInTx(tx, { accountId: owner.id, key: 'registry-sources',
            expectedRevision: 0, content: null }))).toMatchObject({ status: 'updated', revision: 1 });
        expect(await inTx(tx => deleteSavedSecretResourceInTx(tx, { ...base,
            referenceCensus: { ...base.referenceCensus, catalogs } }))).toEqual({ ok: false, error: 'references_conflict' });
        expect(await inTx(tx => deleteSavedSecretResourceInTx(tx, { ...base,
            referenceCensus: { ...base.referenceCensus, catalogs: { ...catalogs, registrySources: 1 } } })))
            .toEqual({ ok: true, value: { resourceId } });
    });

    it('admits personal MCP references and current owned resources while refusing missing shared references', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const personalContent = sealMcpServerCatalogContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), mode: 'plain', material: null, catalog: { v: 1,
            servers: [{ id: 'personal', name: 'personal', transport: 'stdio', stdio: { command: 'server', args: [] },
                env: { TOKEN: { t: 'savedSecret', secretId: 'personal-key' } }, createdAt: 1, updatedAt: 1 }], bindings: [],
        } });
        expect(await inTx(tx => mutateMcpServerCatalogRowInTx(tx, { accountId: owner.id, mutation: McpServerCatalogRowMutationV1Schema.parse({ expectedRevision: 'absent',
            sourceSettingsVersion: 0, content: personalContent, referencedSavedSecretIds: ['personal-key'] }) })))
            .toMatchObject({ status: 'updated', revision: 0 });
        expect(await inTx(tx => readMcpServerCatalogRowInTx(tx, { accountId: owner.id })))
            .toMatchObject({ status: 'present', revision: 0, content: personalContent });

        const resource = await inTx(tx => createSavedSecretResourceInTx(tx, {
            accountId: owner.id, resourceId: 'owned_mcp_secret', displayName: 'MCP token', kind: 'token',
            encryptionMode: 'plain', storedContent: {
                t: 'plain', v: { v: 1, name: 'MCP token', kind: 'token', value: 'owned-token' },
            },
        }));
        expect(resource).toEqual({ ok: true, value: { resourceId: 'owned_mcp_secret', revision: 1 } });
        if (!resource.ok || personalContent.t !== 'plain') throw new Error('Expected a plain owned resource fixture');
        const ownedRef = formatSharedSavedSecretRefV1(resource.value.resourceId);
        const content = sealMcpServerCatalogContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), mode: 'plain', material: null, catalog: {
            ...personalContent.v, servers: personalContent.v.servers.map(server => ({ ...server,
                env: { TOKEN: { t: 'savedSecret' as const, secretId: ownedRef } },
            })),
        } });
        expect(await inTx(tx => mutateMcpServerCatalogRowInTx(tx, { accountId: owner.id, mutation: McpServerCatalogRowMutationV1Schema.parse({ expectedRevision: 0,
            content, referencedSavedSecretIds: [ownedRef],
            savedSecretRevisions: [{ resourceId: resource.value.resourceId, expectedRevision: resource.value.revision }] }) })))
            .toMatchObject({ status: 'updated', revision: 1 });
        expect(await inTx(tx => readMcpServerCatalogRowInTx(tx, { accountId: owner.id })))
            .toMatchObject({ status: 'present', revision: 1, content });
        if (content.t !== 'plain') throw new Error('Fixture must be plain');
        const sharedRef = formatSharedSavedSecretRefV1('missing-shared');
        const shared = { ...content, v: { ...content.v, servers: content.v.servers.map(server => ({ ...server,
            env: { TOKEN: { t: 'savedSecret' as const, secretId: sharedRef } },
        })) } };
        expect(await inTx(tx => mutateMcpServerCatalogRowInTx(tx, { accountId: owner.id, mutation: McpServerCatalogRowMutationV1Schema.parse({ expectedRevision: 1,
            content: shared, referencedSavedSecretIds: [sharedRef],
            savedSecretRevisions: [{ resourceId: 'missing-shared', expectedRevision: 1 }] }) })))
            .toEqual({ status: 'invalid-reference' });
        expect(await inTx(tx => readMcpServerCatalogRowInTx(tx, { accountId: owner.id })))
            .toMatchObject({ status: 'present', revision: 1, content });
    });

    it('commits two new credentials and their connected catalog despite unrelated Settings drift and refuses a stale catalog', async () => {
        const key = '@happier/account/connected-configurations/v1/catalog';
        const owner = await db.account.create({ data: { encryptionMode: 'plain', settingsVersion: 4,
            settings: JSON.stringify({ t: 'plain', v: { preferredLanguage: 'de' } }) }, select: { id: true } });
        await db.userKVStore.create({ data: { accountId: owner.id, key, version: 0,
            value: Buffer.from(JSON.stringify({ t: 'plain', v: { key: 'configurations', value: { v: 1, entries: [] } } })) } });
        const create = (resourceId: string) => ({ resourceId, displayName: 'Credential', kind: 'token' as const,
            encryptionMode: 'plain' as const,
            storedContent: { t: 'plain' as const, v: { v: 1 as const, name: 'Credential', kind: 'token' as const, value: 'private' } } });
        const first = create('connected-atomic-first');
        const second = create('connected-atomic-second');
        const catalog = { v: 1 as const, entries: [{ service: { pluginId: 'happier.fixture', localId: 'service' },
            modeId: 'api', revision: 'v1', values: { unchanged: 'config' }, secretRefs: {
                first: formatSharedSavedSecretRefV1(first.resourceId), second: formatSharedSavedSecretRefV1(second.resourceId),
            } }] };
        const input = { ...first, accountId: owner.id, nextSettings: null, profileMutations: [],
            additionalSavedSecretResources: [second],
            referenceCensus: { scope: 'catalogs' as const, accountMode: 'plain' as const,
                catalogs: { connectedConfigurations: 0 } },
            catalogMutations: { connectedConfigurations: { expectedRevision: 0,
                content: { t: 'plain' as const, v: { key: 'configurations' as const, value: catalog } },
                referencedSavedSecretIds: [formatSharedSavedSecretRefV1(first.resourceId), formatSharedSavedSecretRefV1(second.resourceId)],
                savedSecretRevisions: [{ resourceId: first.resourceId, expectedRevision: 1 }, { resourceId: second.resourceId, expectedRevision: 1 }] } } };
        await db.account.update({ where: { id: owner.id }, data: { settingsVersion: 5,
            settings: JSON.stringify({ t: 'plain', v: { preferredLanguage: 'fr' } }) } });
        await db.userKVStore.createMany({ data: [
            { accountId: owner.id, key: PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY, version: 7, value: null },
            { accountId: owner.id, key: '@happier/account/mcp/v1/catalog', version: 3,
                value: Buffer.from(JSON.stringify({ t: 'plain', v: { v: 1, servers: [], bindings: [] } })) },
        ] });
        const result = await inTx(tx => promoteSavedSecretResourceInTx(tx, input));
        expect(result).toMatchObject({ ok: true, value: { resourceId: first.resourceId, settingsVersion: 5 } });
        expect(await db.savedSecretResource.count()).toBe(2);
        const row = await db.userKVStore.findUnique({ where: { accountId_key: { accountId: owner.id, key } } });
        expect(row?.version).toBe(1);
        expect(row?.value && JSON.parse(Buffer.from(row.value).toString('utf8'))).toEqual({ t: 'plain', v: { key: 'configurations', value: catalog } });
        const account = await db.account.findUniqueOrThrow({ where: { id: owner.id }, select: { settingsVersion: true, settings: true } });
        expect(account.settingsVersion).toBe(5);
        expect(openPlainAccountSettingsDbValue({ accountId: owner.id, dbValue: account.settings })).toEqual({ t: 'plain', v: { preferredLanguage: 'fr' } });
        expect(await db.accountSettingsSnapshot.count()).toBe(0);
        expect(await db.userKVStore.findUnique({ where: { accountId_key: { accountId: owner.id,
            key: PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY } }, select: { version: true } })).toEqual({ version: 7 });
        expect(await inTx(tx => promoteSavedSecretResourceInTx(tx, input))).toEqual(result);
        const stale = { ...input, ...create('connected-stale-resource'), additionalSavedSecretResources: [],
            catalogMutations: { connectedConfigurations: { ...input.catalogMutations.connectedConfigurations,
                content: { t: 'plain' as const, v: { key: 'configurations' as const, value: { v: 1 as const, entries: [] } } },
                referencedSavedSecretIds: [], savedSecretRevisions: [] } } };
        expect(await inTx(tx => promoteSavedSecretResourceInTx(tx, stale))).toEqual({ ok: false, error: 'references_conflict' });
        expect(await db.savedSecretResource.count()).toBe(2);
        expect(await db.userKVStore.findUnique({ where: { accountId_key: { accountId: owner.id, key } }, select: { version: true } })).toEqual({ version: 1 });
        const unbound = { ...stale, ...create('connected-unbound-resource'),
            referenceCensus: { ...input.referenceCensus, catalogs: { connectedConfigurations: 1 } },
            catalogMutations: { connectedConfigurations: { ...stale.catalogMutations.connectedConfigurations, expectedRevision: 1 } } };
        expect(await inTx(tx => promoteSavedSecretResourceInTx(tx, unbound))).toEqual({ ok: false, error: 'references_invalid' });
        expect(await db.savedSecretResource.count()).toBe(2);
        expect(await db.userKVStore.findUnique({ where: { accountId_key: { accountId: owner.id, key } }, select: { version: true } })).toEqual({ version: 1 });
    });

    it.each([true, false])('accepts an opaque personal declaration only with actual source custody (retained: %s)', async retained => {
        const existingId = 'independent-existing-resource';
        const personalSecretId = formatSharedSavedSecretRefV1(existingId);
        const raw = { secrets: retained ? [{ id: personalSecretId, name: 'Retained personal', kind: 'token',
            encryptedValue: { _isSecretValue: true, value: 'legacy-value' }, createdAt: 1, updatedAt: 2 }] : [] };
        const owner = await db.account.create({ data: { encryptionMode: 'plain',
            settings: JSON.stringify({ t: 'plain', v: raw }) }, select: { id: true } });
        const create = (resourceId: string, value: string) => ({ accountId: owner.id, resourceId,
            displayName: 'Token', kind: 'token' as const, encryptionMode: 'plain' as const,
            storedContent: { t: 'plain' as const, v: { v: 1 as const, name: 'Token', kind: 'token' as const, value } } });
        expect(await inTx(tx => createSavedSecretResourceInTx(tx, create(existingId, 'independent-value')))).toMatchObject({ ok: true });
        const resourceId = deriveSavedSecretImportResourceIdV1({ accountId: owner.id,
            source: { kind: 'personal-saved-secret', secretId: personalSecretId } });
        const input = { ...create(resourceId, 'legacy-value'), expectedSettingsVersion: 0,
            nextSettings: { t: 'plain' as const, v: { secrets: [] } }, profileMutations: [],
            personalSecretPromotions: [{ personalSecretId, resourceId }],
            opaquePresetRewrites: { presets: [], snapshots: [] },
            referenceCensus: { accountMode: 'plain' as const,
                profiles: { referenceGuardRevision: 'absent' as const, rows: [] } } };
        expect(await inTx(tx => promoteSavedSecretResourceInTx(tx, input))).toEqual(retained
            ? { ok: true, value: { resourceId, settingsVersion: 1 } }
            : { ok: false, error: 'references_invalid' });
        expect(await db.savedSecretResource.count()).toBe(retained ? 2 : 1);
        expect(await db.savedSecretResource.findUnique({ where: { id: existingId } })).toMatchObject({ revision: 1 });
        const source = await db.account.findUniqueOrThrow({ where: { id: owner.id } });
        expect(source.settingsVersion).toBe(retained ? 1 : 0);
        expect(openPlainAccountSettingsDbValue({ accountId: owner.id, dbValue: source.settings }))
            .toEqual({ t: 'plain', v: { secrets: retained ? [] : raw.secrets } });
    });

    it('promotes a genuine ACP source credential, activates its original catalog and cleans Settings in one transaction', async () => {
        // Observed predecessor 37a6541578749067b49d4579be8c752c9591b8c8;
        // transferAcpCatalogV2.test.ts pins the complete predecessor producer vector.
        const raw = { preferredLanguage: 'de', secrets: [{ id: 'old-token', name: 'Token', kind: 'token',
            encryptedValue: { _isSecretValue: true, encryptedValue: { t: 'enc-v1', c: 'retained-source-ciphertext' } },
            createdAt: 1, updatedAt: 2 }], acpCatalogSettingsV1: { v: 2, backends: [{
            id: 'configured-kiro', name: 'configured-kiro', title: 'Configured Kiro', description: 'Custom launch',
            command: 'custom-kiro-cli', args: ['acp'],
            env: { REGION: { t: 'literal', v: 'eu' }, TOKEN: { t: 'savedSecret', secretId: 'old-token' } },
            auth: { support: 'login_terminal', machineLoginKey: 'my-login', docsUrl: 'https://example.test/auth',
                loginCommand: { command: 'custom-kiro-cli', args: ['login'] }, envVars: ['TOKEN'],
                statusCommand: ['whoami', '--format', 'json'], parser: 'kiroWhoamiJson' },
            transportProfile: 'kiro', defaultMode: 'default', defaultModel: 'model-pro',
            capabilities: { supportsLoadSession: true, supportsModes: 'yes', supportsModels: 'yes', supportsConfigOptions: 'no', promptImageSupport: 'yes' },
            createdAt: 1, updatedAt: 2,
        }, { id: 'generic', name: 'generic', title: 'Generic', command: 'generic-cli', transportProfile: 'generic', createdAt: 3, updatedAt: 4 }] } };
        const intermediate = { preferredLanguage: raw.preferredLanguage, secrets: raw.secrets };
        const key = '@happier/account/acp/v1/catalog';
        const prepare = async () => {
            const owner = await db.account.create({ data: { encryptionMode: 'plain', settingsVersion: 7,
                settings: JSON.stringify({ t: 'plain', v: raw }) }, select: { id: true } });
            const resourceId = deriveSavedSecretImportResourceIdV1({ accountId: owner.id,
                source: { kind: 'personal-saved-secret', secretId: 'old-token' } });
            const ref = formatSharedSavedSecretRefV1(resourceId);
            const prepared = prepareAcpCatalogTransferV2({ rawSettings: raw, sourceSettingsVersion: 7,
                savedSecretRefs: new Map([['old-token', ref]]) });
            expect(prepared.status).toBe('ready');
            if (prepared.status !== 'ready') throw new Error('The pinned predecessor source must prepare completely');
            const input = { accountId: owner.id, resourceId, displayName: 'Token', kind: 'token' as const,
                encryptionMode: 'plain' as const, storedContent: { t: 'plain' as const,
                    v: { v: 1 as const, name: 'Token', kind: 'token' as const, value: 'source-private' } },
                expectedSettingsVersion: 7, nextSettings: { t: 'plain' as const, v: { preferredLanguage: 'de', secrets: [] } },
                profileMutations: [], referenceCensus: { accountMode: 'plain' as const,
                    profileTransferRevision: 'absent' as const, profiles: { referenceGuardRevision: 'absent' as const, rows: [] }, artifacts: [],
                    catalogs: { mcp: 'absent' as const, acp: 'absent' as const, providerConnections: 'absent' as const,
                        connectedConfigurations: 'absent' as const, connectedPurposes: 'absent' as const } },
                catalogMutations: { acp: { expectedRevision: 'absent' as const, source: 'predecessor' as const,
                    sourceSettingsVersion: 7, content: { t: 'plain' as const, v: prepared.record },
                    settingsCleanup: { expectedSettingsVersion: 7, nextSettings: { t: 'plain' as const, v: intermediate } },
                    referencedSavedSecretIds: [ref], savedSecretRevisions: [{ resourceId, expectedRevision: 1 }] } } };
            return { owner, input, record: prepared.record };
        };
        const first = await prepare();
        const receipt = await inTx(tx => promoteSavedSecretResourceInTx(tx, first.input));
        expect(await inTx(tx => readProfileReferenceGuardInTx(tx, { accountId: first.owner.id }))).toEqual({ status: 'ready', revision: 0 });
        expect(await inTx(tx => resourceService.readSavedSecretReferenceCensusInTx(tx, { ...first.input,
            expectedSettingsVersion: 8, referenceCensus: { ...first.input.referenceCensus,
                catalogs: { ...first.input.referenceCensus.catalogs, acp: 0 }, profiles: { referenceGuardRevision: 0, rows: [] } } })))
            .toMatchObject({ ok: true });
        const retriedReceipt = await inTx(tx => promoteSavedSecretResourceInTx(tx, first.input));
        const acknowledged = { ok: true, value: { resourceId: first.input.resourceId, settingsVersion: 8, catalogRevisions: { acp: 0 } } };
        expect([receipt, retriedReceipt]).toEqual([acknowledged, acknowledged]);
        const row = await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: first.owner.id, key } } });
        expect(row.version).toBe(0);
        expect(row.value && JSON.parse(Buffer.from(row.value).toString('utf8'))).toEqual({ t: 'plain', v: first.record });
        const account = await db.account.findUniqueOrThrow({ where: { id: first.owner.id }, select: { settingsVersion: true, settings: true } });
        expect(account.settingsVersion).toBe(8);
        expect(openPlainAccountSettingsDbValue({ accountId: first.owner.id, dbValue: account.settings })).toEqual(first.input.nextSettings);
        expect(await db.savedSecretResource.count()).toBe(1);
        expect(await db.accountSettingsSnapshot.findMany({ select: { version: true }, orderBy: { version: 'asc' } })).toEqual([{ version: 7 }, { version: 8 }]);

        const retainedSource = await prepare();
        const invalidCleanup = { ...retainedSource.input, nextSettings: { t: 'plain' as const,
            v: { ...raw, secrets: [] } } };
        const cleanupRefusal = await inTx(tx => promoteSavedSecretResourceInTx(tx, invalidCleanup)).catch(error => {
            if (error instanceof SavedSecretResourceTransactionAbort) return { ok: false, error: error.error };
            throw error;
        });
        expect(cleanupRefusal).toEqual({ ok: false, error: 'references_invalid' });
        expect(await db.savedSecretResource.count()).toBe(1);
        expect(await db.userKVStore.findUnique({ where: { accountId_key: { accountId: retainedSource.owner.id, key } } })).toBeNull();
        const retainedAccount = await db.account.findUniqueOrThrow({ where: { id: retainedSource.owner.id }, select: { settingsVersion: true, settings: true } });
        expect(retainedAccount.settingsVersion).toBe(7);
        expect(openPlainAccountSettingsDbValue({ accountId: retainedSource.owner.id, dbValue: retainedAccount.settings })).toEqual({ t: 'plain', v: raw });
        expect(await db.accountSettingsSnapshot.count()).toBe(2);

        const disagreement = await prepare();
        const modified = { ...disagreement.input, catalogMutations: { acp: { ...disagreement.input.catalogMutations.acp,
            content: { t: 'plain' as const, v: { ...disagreement.record, definitions: disagreement.record.definitions.map((definition, index) =>
                index === 0 ? { ...definition, launch: { kind: 'command' as const,
                    command: 'user-edited-before-source-activation', args: definition.launch.args } } : definition) } } } } };
        const rejected = await inTx(tx => promoteSavedSecretResourceInTx(tx, modified)).catch(error => {
            if (error instanceof SavedSecretResourceTransactionAbort) return { ok: false, error: error.error };
            throw error;
        });
        expect(rejected).toEqual({ ok: false, error: 'references_invalid' });
        expect(await db.savedSecretResource.count()).toBe(1);
        expect(await db.userKVStore.findUnique({ where: { accountId_key: { accountId: disagreement.owner.id, key } } })).toBeNull();
        const unchanged = await db.account.findUniqueOrThrow({ where: { id: disagreement.owner.id }, select: { settingsVersion: true, settings: true } });
        expect(unchanged.settingsVersion).toBe(7);
        expect(openPlainAccountSettingsDbValue({ accountId: disagreement.owner.id, dbValue: unchanged.settings })).toEqual({ t: 'plain', v: raw });
        expect(await db.accountSettingsSnapshot.count()).toBe(2);
        const stale = await prepare();
        await db.account.update({ where: { id: stale.owner.id }, data: { settingsVersion: 8 } });
        const staleResult = await inTx(tx => promoteSavedSecretResourceInTx(tx, stale.input)).catch(error => {
            if (error instanceof SavedSecretResourceTransactionAbort) return { ok: false, error: error.error };
            throw error;
        });
        expect(staleResult).toEqual({ ok: false, error: 'settings_conflict' });
        expect(await db.savedSecretResource.count()).toBe(1);
        expect(await db.userKVStore.findUnique({ where: { accountId_key: { accountId: stale.owner.id, key } } })).toBeNull();
        const staleAccount = await db.account.findUniqueOrThrow({ where: { id: stale.owner.id }, select: { settingsVersion: true, settings: true } });
        expect(staleAccount.settingsVersion).toBe(8);
        expect(openPlainAccountSettingsDbValue({ accountId: stale.owner.id, dbValue: staleAccount.settings })).toEqual({ t: 'plain', v: raw });
        expect(await db.accountSettingsSnapshot.count()).toBe(2);
    });

    it('creates a Connected Account key resource and its referencing credential together, or neither, and keeps it in use', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain', settingsVersion: 2 }, select: { id: true } });
        const ref = { service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, accountId: 'one-record' };
        const credentialFor = (accountId: string, resourceId: string) => ({ ref: { ...ref, accountId }, authenticationModeId: 'api-key',
            expectedCredentialRevision: null, metadata: { scopes: [] }, savedSecretResourceIds: [resourceId],
            content: { t: 'plain' as const, v: { v: 1, values: {}, secretRefs: { token: formatSharedSavedSecretRefV1(resourceId) } } } });
        const promotion = (resourceId: string, accountId: string) => ({ accountId: owner.id, resourceId, displayName: 'Anthropic API key',
            kind: 'apiKey' as const, encryptionMode: 'plain' as const,
            storedContent: { t: 'plain' as const, v: { v: 1 as const, name: 'Anthropic API key', kind: 'apiKey' as const, value: 'sk-ant-one-record' } },
            nextSettings: null, profileMutations: [], referenceCensus: { scope: 'catalogs' as const, accountMode: 'plain' as const, catalogs: {} },
            connectedAccountCredentialMutation: credentialFor(accountId, resourceId) });

        const promoted = await inTx(tx => promoteSavedSecretResourceInTx(tx, promotion('anthropic-key-1', 'one-record')));
        expect(promoted).toMatchObject({ ok: true, value: { resourceId: 'anthropic-key-1',
            connectedAccountCredential: { credentialRevision: expect.any(String), configurationRevision: null } } });
        const committed = await readQualifiedConnectedServiceCredential({ accountId: owner.id, ref });
        expect(committed).toMatchObject({ status: 'resolved', credential: {
            credentialRevision: promoted.ok && promoted.value.connectedAccountCredential?.credentialRevision,
            createdSavedSecretResourceIds: ['anthropic-key-1'],
        } });
        const { kind, entityId, hint } = buildConnectedServicesAccountChangeV1(ref.service);
        await expect(db.accountChange.findUnique({
            where: { accountId_kind_entityId: { accountId: owner.id, kind, entityId } },
            select: { hint: true },
        })).resolves.toEqual({ hint });
        const stored = await db.serviceAccountToken.findFirstOrThrow({ where: { accountId: owner.id }, select: { metadata: true, token: true } });
        expect(stored.metadata).toMatchObject({ savedSecretResourceIds: ['anthropic-key-1'] });
        // The Account's profile names the one record that holds this key (ids only, no material).
        expect(await listQualifiedConnectedAccounts({ accountId: owner.id, service: ref.service }))
            .toEqual([expect.objectContaining({ ref, savedSecretResourceIds: ['anthropic-key-1'] })]);
        expect(Buffer.from(stored.token).toString('utf8')).not.toContain('sk-ant-one-record');
        expect(await db.savedSecretResource.count({ where: { ownerAccountId: owner.id } })).toBe(1);

        // The same Connected Account cannot be created twice: the resource rolls back with the refused credential.
        await expect(inTx(tx => promoteSavedSecretResourceInTx(tx, promotion('anthropic-key-2', 'one-record')))).rejects.toMatchObject({ error: 'references_conflict' });
        expect(await db.savedSecretResource.findUnique({ where: { id: 'anthropic-key-2' } })).toBeNull();
        expect(await db.serviceAccountToken.count({ where: { accountId: owner.id } })).toBe(1);
        // Every created resource must be referenced by the credential it was promoted with.
        expect(await inTx(tx => promoteSavedSecretResourceInTx(tx, { ...promotion('anthropic-key-3', 'other'),
            connectedAccountCredentialMutation: credentialFor('other', 'anthropic-key-1') }))).toEqual({ ok: false, error: 'references_invalid' });
        expect(await db.savedSecretResource.findUnique({ where: { id: 'anthropic-key-3' } })).toBeNull();

        const deleteCreated = () => inTx(tx => deleteSavedSecretResourceInTx(tx, {
            accountId: owner.id, resourceId: 'anthropic-key-1', expectedRevision: 1, onlyIfUnshared: true,
            expectedSettingsVersion: 2, referenceCensus: { accountMode: 'plain', profiles: { referenceGuardRevision: 'absent', rows: [] },
                catalogs: { mcp: 'absent', acp: 'absent', providerConnections: 'absent', connectedConfigurations: 'absent',
                    connectedPurposes: 'absent', registrySources: 'absent' } },
        }));
        expect(await deleteCreated()).toEqual({ ok: false, error: 'resource_in_use' });
        if (committed.status !== 'resolved' || !committed.credential.credentialRevision) throw new Error('Expected a revisioned credential');
        expect(await deleteQualifiedConnectedServiceCredential({ accountId: owner.id, ref, cleanupGroupReferences: false,
            expectedCredentialRevision: committed.credential.credentialRevision })).toEqual({ status: 'deleted' });

        const recipient = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const grant = { resourceId: 'anthropic-key-1', accountId: recipient.id, createdByAccountId: owner.id };
        await db.savedSecretAccountGrant.create({ data: grant });
        expect(await deleteCreated()).toEqual({ ok: false, error: 'resource_in_use' });
        await db.savedSecretAccountGrant.deleteMany({ where: grant });
        expect(await deleteCreated()).toMatchObject({ ok: true, value: { resourceId: 'anthropic-key-1' } });
        expect(await db.savedSecretResource.count({ where: { ownerAccountId: owner.id } })).toBe(0);

        const independent = promotion('independent-key', 'exact-retry');
        expect(await inTx(tx => createSavedSecretResourceInTx(tx, independent))).toMatchObject({ ok: true });
        expect(await inTx(tx => promoteSavedSecretResourceInTx(tx, independent))).toMatchObject({ ok: true });
        const reused = await readQualifiedConnectedServiceCredential({ accountId: owner.id, ref: { ...ref, accountId: 'exact-retry' } });
        expect(reused).toMatchObject({ status: 'resolved' });
        if (reused.status !== 'resolved') throw new Error('Expected the existing-key credential');
        expect(reused.credential.createdSavedSecretResourceIds).toBeUndefined();
    });

    it('admits an exact selected key reference at credential commit and refuses stale or foreign references', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const other = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const create = (accountId: string, resourceId: string) => inTx(tx => createSavedSecretResourceInTx(tx, {
            accountId, resourceId, displayName: 'Cloud key', kind: 'apiKey', encryptionMode: 'plain',
            storedContent: { t: 'plain', v: { v: 1, name: 'Cloud key', kind: 'apiKey', value: 'one-key' } },
        }));
        expect(await create(owner.id, 'selected-owned-key')).toMatchObject({ ok: true });
        expect(await create(other.id, 'selected-foreign-key')).toMatchObject({ ok: true });
        const link = (accountId: string, resourceId: string, expectedRevision: number, secondRevision?: number) => mutateQualifiedConnectedServiceCredential({
            accountId: owner.id, ref: { service: { pluginId: 'happier.fixture', localId: 'cloud' }, accountId },
            authenticationModeId: 'api-key', expectedCredentialRevision: null, metadata: { scopes: [] },
            savedSecretResourceIds: [resourceId], savedSecretRevisions: [{ resourceId, expectedRevision },
                ...(secondRevision === undefined ? [] : [{ resourceId, expectedRevision: secondRevision }])],
            content: { t: 'plain', v: { v: 1, values: {}, secretRefs: { token: formatSharedSavedSecretRefV1(resourceId) } } },
        });
        expect(await link('owned', 'selected-owned-key', 1)).toMatchObject({ status: 'written' });
        const linked = await readQualifiedConnectedServiceCredential({ accountId: owner.id,
            ref: { service: { pluginId: 'happier.fixture', localId: 'cloud' }, accountId: 'owned' } });
        expect(linked).toMatchObject({ status: 'resolved' });
        if (linked.status !== 'resolved') throw new Error('Expected the selected-key credential');
        expect(linked.credential.createdSavedSecretResourceIds).toBeUndefined();
        expect(await link('same-selection-two-fields', 'selected-owned-key', 1, 1)).toMatchObject({ status: 'written' });
        expect(await link('conflicting-selections', 'selected-owned-key', 1, 2)).toEqual({ status: 'saved_secret_reference_invalid' });
        expect(await link('stale', 'selected-owned-key', 2)).toEqual({ status: 'saved_secret_reference_invalid' });
        expect(await link('foreign', 'selected-foreign-key', 1)).toEqual({ status: 'saved_secret_reference_invalid' });
        // An existing use grant is not the custodian's consent to link their key
        // into the recipient's independent Connected Account.
        await db.savedSecretAccountGrant.create({ data: {
            resourceId: 'selected-foreign-key', accountId: owner.id, createdByAccountId: other.id,
        } });
        const granted = await inTx(tx => listSavedSecretResourcesForAccountInTx(tx, owner.id));
        expect(granted).toContainEqual(expect.objectContaining({
            ref: formatSharedSavedSecretRefV1('selected-foreign-key'), relationship: 'recipient',
            capabilities: expect.objectContaining({ use: true }),
        }));
        const credentialsBefore = await db.serviceAccountToken.findMany({ where: { accountId: owner.id } });
        expect(await link('granted-foreign', 'selected-foreign-key', 1)).toEqual({ status: 'saved_secret_reference_invalid' });
        expect(await db.serviceAccountToken.findMany({ where: { accountId: owner.id } })).toEqual(credentialsBefore);
        expect(await db.serviceAccountToken.count({ where: { accountId: owner.id } })).toBe(2);
        expect(await db.savedSecretResource.count()).toBe(2);
    });

    it('converts an existing raw Connected Account key on edit, and a stale edit leaves the raw source readable', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain', settingsVersion: 2 }, select: { id: true } });
        const ref = { service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, accountId: 'released-key' };
        const raw = await mutateQualifiedConnectedServiceCredential({ accountId: owner.id, ref, expectedCredentialRevision: null,
            authenticationModeId: 'api-key', metadata: { scopes: [] }, content: { t: 'plain', v: { v: 1, values: { token: 'sk-ant-raw' } } } });
        if (raw.status !== 'written') throw new Error('expected raw credential');
        const edit = (resourceId: string, expectedCredentialRevision: string) => ({ accountId: owner.id, resourceId, displayName: 'Anthropic API key',
            kind: 'apiKey' as const, encryptionMode: 'plain' as const,
            storedContent: { t: 'plain' as const, v: { v: 1 as const, name: 'Anthropic API key', kind: 'apiKey' as const, value: 'sk-ant-edited' } },
            nextSettings: null, profileMutations: [], referenceCensus: { scope: 'catalogs' as const, accountMode: 'plain' as const, catalogs: {} },
            connectedAccountCredentialMutation: { ref, authenticationModeId: 'api-key', expectedCredentialRevision, expectedConfigurationRevision: null,
                metadata: { scopes: [] }, savedSecretResourceIds: [resourceId],
                content: { t: 'plain' as const, v: { v: 1, values: {}, secretRefs: { token: formatSharedSavedSecretRefV1(resourceId) } } } } });
        // A stale edit rolls back: no resource, and the raw source is unchanged and readable.
        await expect(inTx(tx => promoteSavedSecretResourceInTx(tx, edit('edited-key-stale', 'csr_0000000000000000000000STAL')))).rejects.toMatchObject({ error: 'references_conflict' });
        expect(await db.savedSecretResource.count({ where: { ownerAccountId: owner.id } })).toBe(0);
        await expect(readQualifiedConnectedServiceCredential({ accountId: owner.id, ref })).resolves.toMatchObject({ status: 'resolved',
            credential: { credentialRevision: raw.credentialRevision, content: { t: 'plain', v: { v: 1, values: { token: 'sk-ant-raw' } } } } });
        // The current edit converts the row to its one record.
        expect(await inTx(tx => promoteSavedSecretResourceInTx(tx, edit('edited-key', raw.credentialRevision)))).toMatchObject({ ok: true });
        const converted = await readQualifiedConnectedServiceCredential({ accountId: owner.id, ref });
        expect(converted).toMatchObject({ status: 'resolved', credential: { content: { t: 'plain', v: { v: 1, values: {},
            secretRefs: { token: formatSharedSavedSecretRefV1('edited-key') } } } } });
        expect(JSON.stringify(converted)).not.toContain('sk-ant');
    });

    it('commits a new SSH credential and its host catalog without rewriting Settings, and verifies a lost-response retry', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain', settingsVersion: 4,
            settings: JSON.stringify({ t: 'plain', v: { themePreference: 'dark' } }) }, select: { id: true } });
        await db.userKVStore.create({ data: { accountId: owner.id, key: PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY, version: 7, value: null } });
        const catalog = { v: 1 as const, hosts: [{ id: 'host-atomic', name: 'Build host',
            ssh: { target: 'builder@example.test', authMode: 'password' as const,
                passwordSecretRef: formatSharedSavedSecretRefV1('ssh-atomic-secret') },
            createdAt: 1, updatedAt: 1, lastUsedAt: null }] };
        const input = { accountId: owner.id, resourceId: 'ssh-atomic-secret', displayName: 'SSH password',
            kind: 'password' as const, encryptionMode: 'plain' as const,
            storedContent: { t: 'plain' as const, v: { v: 1 as const, name: 'SSH password', kind: 'password' as const, value: 'private' } },
            nextSettings: null, profileMutations: [],
            referenceCensus: { scope: 'catalogs' as const, accountMode: 'plain' as const, catalogs: {},
                remoteHosts: { revision: 'absent' as const, resourceRefs: [] } },
            remoteHostMutation: { expectedRevision: 'absent' as const, sourceSettingsVersion: 4,
                content: { t: 'plain' as const, v: catalog },
                referencedSavedSecretRevisions: [{ resourceId: 'ssh-atomic-secret', revision: 1 }] } };
        const result = await inTx(tx => promoteSavedSecretResourceInTx(tx, input));
        expect(result).toEqual({ ok: true, value: { resourceId: input.resourceId, settingsVersion: 4, remoteHostRevision: 0 } });
        const row = await db.userKVStore.findUnique({ where: { accountId_key: { accountId: owner.id,
            key: '@happier/account/remote-hosts/v1/catalog' } } });
        expect(row?.version).toBe(0);
        expect(row?.value && JSON.parse(Buffer.from(row.value).toString('utf8'))).toEqual({ t: 'plain', v: catalog });
        expect(await db.account.findUnique({ where: { id: owner.id }, select: { settingsVersion: true } })).toEqual({ settingsVersion: 4 });
        expect(await db.accountSettingsSnapshot.count()).toBe(0);
        await db.account.update({ where: { id: owner.id }, data: { settingsVersion: 5 } });
        expect(await inTx(tx => promoteSavedSecretResourceInTx(tx, input))).toEqual({ ok: true,
            value: { resourceId: input.resourceId, settingsVersion: 5, remoteHostRevision: 0 } });
        expect(await db.userKVStore.findUnique({ where: { accountId_key: { accountId: owner.id,
            key: PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY } }, select: { version: true } })).toEqual({ version: 7 });
        expect(await db.savedSecretResource.count()).toBe(1);
    });

    it('commits a scoped SSH credential batch without a Settings or Profile census and refuses a stale host catalog', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain', settingsVersion: 4 }, select: { id: true } });
        const key = '@happier/account/remote-hosts/v1/catalog';
        expect(await inTx(tx => mutateRemoteHostCatalogRowInTx(tx, { accountId: owner.id,
            expectedRevision: 'absent', sourceSettingsVersion: 4, content: { t: 'plain', v: { v: 1, hosts: [] } },
            referencedSavedSecretRevisions: [] }))).toMatchObject({ status: 'updated', revision: 0 });
        const create = (resourceId: string) => ({ resourceId, displayName: 'SSH credential', kind: 'password' as const,
            encryptionMode: 'plain' as const,
            storedContent: { t: 'plain' as const, v: { v: 1 as const, name: 'SSH credential', kind: 'password' as const, value: 'private' } } });
        const first = create('ssh-scoped-password');
        const second = create('ssh-scoped-key');
        const catalog = { v: 1 as const, hosts: [{ id: 'host-scoped', name: 'Build host',
            ssh: { target: 'builder@example.test', authMode: 'password' as const,
                passwordSecretRef: formatSharedSavedSecretRefV1(first.resourceId),
                identityPrivateKeySecretRef: formatSharedSavedSecretRefV1(second.resourceId) },
            createdAt: 1, updatedAt: 1, lastUsedAt: null }] };
        const input = { ...first, accountId: owner.id, nextSettings: null, profileMutations: [],
            additionalSavedSecretResources: [second],
            referenceCensus: { scope: 'catalogs' as const, accountMode: 'plain' as const, catalogs: {},
                remoteHosts: { revision: 0, resourceRefs: [] } },
            remoteHostMutation: { expectedRevision: 0, content: { t: 'plain' as const, v: catalog },
                referencedSavedSecretRevisions: [{ resourceId: first.resourceId, revision: 1 }, { resourceId: second.resourceId, revision: 1 }] } };
        await db.account.update({ where: { id: owner.id }, data: { settingsVersion: 5 } });
        await db.userKVStore.create({ data: { accountId: owner.id, key: PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY, version: 7, value: null } });
        const result = await inTx(tx => promoteSavedSecretResourceInTx(tx, input));
        expect(result).toEqual({ ok: true, value: { resourceId: first.resourceId, settingsVersion: 5, remoteHostRevision: 1 } });
        expect(await db.savedSecretResource.count()).toBe(2);
        expect(await db.accountSettingsSnapshot.count()).toBe(0);
        expect(await db.account.findUniqueOrThrow({ where: { id: owner.id }, select: { settingsVersion: true } })).toEqual({ settingsVersion: 5 });
        expect(await db.userKVStore.findUnique({ where: { accountId_key: { accountId: owner.id, key: PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY } }, select: { version: true } })).toEqual({ version: 7 });
        expect(await inTx(tx => promoteSavedSecretResourceInTx(tx, input))).toEqual(result);
        const stale = { ...input, ...create('ssh-scoped-stale'), additionalSavedSecretResources: [],
            remoteHostMutation: { ...input.remoteHostMutation, content: { t: 'plain' as const, v: { v: 1 as const, hosts: [] } },
                referencedSavedSecretRevisions: [] } };
        expect(await inTx(tx => promoteSavedSecretResourceInTx(tx, stale))).toEqual({ ok: false, error: 'references_conflict' });
        expect(await db.savedSecretResource.count()).toBe(2);
        expect(await db.userKVStore.findUnique({ where: { accountId_key: { accountId: owner.id, key } }, select: { version: true } })).toEqual({ version: 1 });
    });

    it('refuses personal source rewrites in a scoped catalog credential batch before any resource or Machine write', async () => {
        const raw = { preferredLanguage: 'de', secrets: [{ id: 'personal-source', name: 'Credential', kind: 'token',
            encryptedValue: { _isSecretValue: true, encryptedValue: { t: 'enc-v1', c: 'source-ciphertext' } }, createdAt: 1, updatedAt: 2 }] };
        const owner = await db.account.create({ data: { encryptionMode: 'plain', settingsVersion: 4,
            settings: JSON.stringify({ t: 'plain', v: raw }) }, select: { id: true } });
        const controller = await db.machine.create({ data: { id: 'scoped-controller', accountId: owner.id, metadata: 'captured-metadata' } });
        const setupDefinition = { secretRefs: { v: 1, bindings: { TOKEN: { ref: 'personal-source', revision: 1 } } } };
        const launch = { provider: { pluginId: 'fixture.setup', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} };
        const preset = await db.managedMachinePreset.create({ data: { homeId: 'scoped-home', name: 'Scoped preset',
            custodianAccountId: owner.id, controllerMachineId: controller.id, controllerInstallationId: 'scoped-install', launch, setup: setupDefinition } });
        const machine = await db.managedMachine.create({ data: { homeId: 'scoped-home', custodianAccountId: owner.id,
            controllerMachineId: controller.id, controllerInstallationId: 'scoped-install', admittedActionRequestId: 'scoped-request',
            admittedInput: {}, launch, retention: {}, wakeOnAcceptedMessage: false, machineSetup: { setup: setupDefinition } } });
        const key = '@happier/account/connected-configurations/v1/catalog';
        await db.userKVStore.create({ data: { accountId: owner.id, key, version: 0,
            value: Buffer.from(JSON.stringify({ t: 'plain', v: { key: 'configurations', value: { v: 1, entries: [] } } })) } });
        const resourceId = 'scoped-personal-destination';
        const ref = formatSharedSavedSecretRefV1(resourceId);
        const input = { accountId: owner.id, resourceId, displayName: 'Credential', kind: 'token' as const,
            encryptionMode: 'plain' as const, storedContent: { t: 'plain' as const,
                v: { v: 1 as const, name: 'Credential', kind: 'token' as const, value: 'private' } },
            nextSettings: null, profileMutations: [], personalSecretPromotions: [{ personalSecretId: 'personal-source', resourceId }],
            referenceCensus: { scope: 'catalogs' as const, accountMode: 'plain' as const, catalogs: { connectedConfigurations: 0 } },
            opaquePresetRewrites: { presets: [], snapshots: [] },
            catalogMutations: { connectedConfigurations: { expectedRevision: 0,
                content: { t: 'plain' as const, v: { key: 'configurations' as const, value: { v: 1 as const, entries: [{
                    service: { pluginId: 'happier.fixture', localId: 'service' }, modeId: 'api', revision: 'v1', values: {}, secretRefs: { TOKEN: ref },
                }] } } }, referencedSavedSecretIds: [ref], savedSecretRevisions: [{ resourceId, expectedRevision: 1 }] } } };
        expect(await inTx(tx => promoteSavedSecretResourceInTx(tx, input))).toEqual({ ok: false, error: 'references_invalid' });
        expect(await db.savedSecretResource.count()).toBe(0);
        expect(await db.userKVStore.findUnique({ where: { accountId_key: { accountId: owner.id, key } }, select: { version: true } })).toEqual({ version: 0 });
        const account = await db.account.findUniqueOrThrow({ where: { id: owner.id }, select: { settingsVersion: true, settings: true } });
        expect(account.settingsVersion).toBe(4);
        expect(openPlainAccountSettingsDbValue({ accountId: owner.id, dbValue: account.settings })).toEqual({ t: 'plain', v: raw });
        expect(await db.machine.findUniqueOrThrow({ where: { id: controller.id } })).toEqual(controller);
        expect(await db.managedMachinePreset.findUniqueOrThrow({ where: { id: preset.id } })).toEqual(preset);
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: machine.id } })).toEqual(machine);
        expect(await db.accountSettingsSnapshot.count()).toBe(0);
    });

    it('rolls back every SSH resource when a host catalog conflicts or one referenced resource is invalid', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain', settingsVersion: 4 }, select: { id: true } });
        const catalog = { v: 1 as const, hosts: [{ id: 'host-multi', name: 'Build host',
            ssh: { target: 'builder@example.test', authMode: 'password' as const,
                passwordSecretRef: formatSharedSavedSecretRefV1('ssh-multi-password'),
                identityPrivateKeySecretRef: formatSharedSavedSecretRefV1('ssh-multi-key') },
            createdAt: 1, updatedAt: 1, lastUsedAt: null }] };
        const input = { accountId: owner.id, resourceId: 'ssh-multi-password', displayName: 'SSH password',
            kind: 'password' as const, encryptionMode: 'plain' as const,
            storedContent: { t: 'plain' as const, v: { v: 1 as const, name: 'SSH password', kind: 'password' as const, value: 'private-password' } },
            expectedSettingsVersion: 4, nextSettings: null, profileMutations: [],
            referenceCensus: { accountMode: 'plain' as const, profiles: { referenceGuardRevision: 'absent' as const, rows: [] } },
            additionalSavedSecretResources: [{ resourceId: 'ssh-multi-key', displayName: 'SSH private key',
                kind: 'other' as const, encryptionMode: 'plain' as const,
                storedContent: { t: 'plain' as const, v: { v: 1 as const, name: 'SSH private key', kind: 'other' as const, value: 'private-key' } } }],
            remoteHostMutation: { expectedRevision: 'absent' as const, sourceSettingsVersion: 4,
                content: { t: 'plain' as const, v: catalog }, referencedSavedSecretRevisions: [
                    { resourceId: 'ssh-multi-password', revision: 1 }, { resourceId: 'ssh-multi-key', revision: 1 }] } };
        const badResource = { ...input, additionalSavedSecretResources: [{ ...input.additionalSavedSecretResources[0],
            storedContent: { ...input.additionalSavedSecretResources[0]!.storedContent,
                v: { ...input.additionalSavedSecretResources[0]!.storedContent.v, name: 'Wrong metadata' } } }] };
        await expect(inTx(tx => promoteSavedSecretResourceInTx(tx, badResource))).rejects.toMatchObject({ error: 'invalid_resource' });
        expect(await db.savedSecretResource.count()).toBe(0);
        expect(await db.userKVStore.count()).toBe(0);
        expect(await inTx(tx => promoteSavedSecretResourceInTx(tx, input))).toMatchObject({ ok: true, value: { remoteHostRevision: 0 } });
        const staleResourceId = 'ssh-stale-resource';
        const stale = { ...input, resourceId: staleResourceId, remoteHostMutation: {
            ...input.remoteHostMutation, content: { t: 'plain' as const, v: { ...catalog,
                hosts: catalog.hosts.map(host => ({ ...host, ssh: { ...host.ssh,
                    passwordSecretRef: formatSharedSavedSecretRefV1(staleResourceId) } })) } },
            referencedSavedSecretRevisions: [{ resourceId: staleResourceId, revision: 1 },
                { resourceId: 'ssh-multi-key', revision: 1 }] } };
        expect(await inTx(tx => promoteSavedSecretResourceInTx(tx, stale))).toEqual({ ok: false, error: 'references_conflict' });
        expect(await db.savedSecretResource.count()).toBe(2);
        expect(await db.accountSettingsSnapshot.count()).toBe(0);
    });

    it.each(['plain', 'e2ee'] as const)('refuses deletion when a keyholding opaque Preset census reports a sealed %s reference', async (accountMode) => {
        const ownerMaterial = accountMode === 'e2ee' ? await createSavedSecretWriteRecipient(120) : null;
        const owner = ownerMaterial
            ?? await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const ownerEnvelope = await ownerMaterial?.seal();
        const resourceId = `preset-setup-${accountMode}`;
        expect(await inTx(tx => createSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId,
            displayName: 'Setup token',
            kind: 'token',
            encryptionMode: accountMode,
            storedContent: accountMode === 'plain'
                ? { t: 'plain', v: { v: 1, name: 'Setup token', kind: 'token', value: 'private' } }
                : sealTestResource(resourceId, 'Setup token'),
            ...(ownerEnvelope ? { keyEnvelopes: [ownerEnvelope] } : {}),
        }))).toEqual({ ok: true, value: { resourceId, revision: 1 } });

        const presetId = `preset-setup-${accountMode}`;
        const privateContent = { v: 1 as const, name: 'Archived preset', setup: {
            secretRefs: { v: 1 as const, bindings: { TOKEN: { ref: formatSharedSavedSecretRefV1(resourceId), revision: 1 } } },
        } };
        const sealed = ownerMaterial
            ? await sealManagedMachinePresetContentV1({ presetId, mode: 'e2ee', content: privateContent,
                homeId: ownerMaterial.homeId, actor: null, recipientCensus: [ownerMaterial.presetCensus],
                randomBytes: managedPresetRandomBytes(21) })
            : sealManagedMachinePresetContentV1({ presetId, mode: 'plain', content: privateContent });
        await db.managedMachinePreset.create({ data: {
            id: presetId,
            homeId: ownerMaterial?.homeId ?? 'preset-home',
            name: '',
            custodianAccountId: owner.id,
            launch: storeOpaquePresetLaunch({ contentEncryptionMode: accountMode, content: sealed.content, recipients: sealed.recipients }),
            archivedAt: new Date(),
        } });

        const input = { accountId: owner.id, resourceId, expectedRevision: 1, expectedSettingsVersion: 0,
            referenceCensus: { accountMode, profiles: { referenceGuardRevision: 'absent' as const, rows: [] },
                opaquePresetReferences: { presets: [{ presetId }], snapshots: [] } } };
        expect(await inTx(tx => deleteSavedSecretResourceInTx(tx, input))).toEqual({ ok: false, error: 'resource_in_use' });
        expect(await db.savedSecretResource.findUnique({ where: { id: resourceId } })).toMatchObject({ revision: 1 });
        expect(readStoredOpaquePresetLaunch((await db.managedMachinePreset.findUniqueOrThrow({ where: { id: presetId } })).launch))
            .toMatchObject({ content: sealed.content, recipients: sealed.recipients });
    });

    it("refuses deletion when the reference census Settings version is stale", async () => {
        const owner = await db.account.create({
            data: { encryptionMode: "plain", settingsVersion: 4 },
            select: { id: true },
        });
        await inTx((tx) => createSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_stale_census",
            displayName: "Token",
            kind: "token",
            encryptionMode: "plain",
            storedContent: { t: "plain", v: { v: 1, name: "Token", kind: "token", value: "private" } },
        }));
        const result = await inTx((tx) => deleteSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_stale_census",
            expectedRevision: 1,
            expectedSettingsVersion: 3,
            referenceCensus: { accountMode: 'plain', profiles: { referenceGuardRevision: 'absent', rows: [] } },
        }));
        expect(result).toEqual({ ok: false, error: "settings_conflict" });
        expect(await db.savedSecretResource.findUnique({ where: { id: "resource_stale_census" } })).not.toBeNull();
    });

    it('refuses a Profile-only census once an MCP destination catalog exists', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain', settingsVersion: 4 }, select: { id: true } });
        const resourceId = 'resource_mcp_census';
        await inTx(tx => createSavedSecretResourceInTx(tx, { accountId: owner.id, resourceId, displayName: 'Token',
            kind: 'token', encryptionMode: 'plain',
            storedContent: { t: 'plain', v: { v: 1, name: 'Token', kind: 'token', value: 'private' } } }));
        const catalog = { v: 1, servers: [{ id: 'server-a', name: 'server-a', transport: 'http',
            remote: { url: 'https://example.test/mcp', headers: {} }, env: { TOKEN: { t: 'savedSecret', secretId: formatSharedSavedSecretRefV1(resourceId) } },
            createdAt: 1, updatedAt: 1 }], bindings: [] };
        await db.userKVStore.create({ data: { accountId: owner.id, key: '@happier/account/mcp/v1/catalog', version: 0,
            value: Buffer.from(JSON.stringify({ t: 'plain', v: catalog })) } });
        const result = await inTx(tx => deleteSavedSecretResourceInTx(tx, { accountId: owner.id, resourceId, expectedRevision: 1,
            expectedSettingsVersion: 4, referenceCensus: { accountMode: 'plain', profiles: { referenceGuardRevision: 'absent', rows: [] } } }));
        expect(result).toEqual({ ok: false, error: 'references_conflict' });
        expect(await db.savedSecretResource.count()).toBe(1);
        expect(await db.userKVStore.findUnique({ where: { accountId_key: { accountId: owner.id, key: '@happier/account/mcp/v1/catalog' } } }))
            .toMatchObject({ version: 0 });
        expect(await db.userKVStore.count({ where: { key: PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY } })).toBe(0);
    });

    it.each(['mcp', 'providerConnections', 'connectedConfigurations', 'connectedPurposes'] as const)(
        'refuses a captured encrypted %s census with a visible unclassified reference before resource deletion', async arm => {
        const owner = await createSavedSecretWriteRecipient(120);
        const resourceId = `resource_${arm}_outer_census`;
        const ownerEnvelope = await owner.seal();
        expect(await inTx(tx => createSavedSecretResourceInTx(tx, {
            accountId: owner.id, resourceId, displayName: 'Token', kind: 'token',
            encryptionMode: 'e2ee', storedContent: sealTestResource(resourceId, 'Token'),
            keyEnvelopes: [ownerEnvelope],
        }))).toMatchObject({ ok: true });
        const key = arm === 'mcp' ? '@happier/account/mcp/v1/catalog'
            : arm === 'providerConnections' ? '@happier/account/provider-connections/v1/catalog'
            : arm === 'connectedConfigurations' ? '@happier/account/connected-configurations/v1/catalog'
            : '@happier/account/connected-purposes/v1/catalog';
        const cryptoMaterial = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(4) };
        const content = arm === 'mcp'
            ? sealMcpServerCatalogContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), mode: 'e2ee', material: cryptoMaterial, catalog: { v: 1, servers: [], bindings: [] } })
            : arm === 'providerConnections'
                ? { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_provider_connections',
                    material: cryptoMaterial, payload: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, randomBytes: tweetnacl.randomBytes }) }
                : sealConnectedAccountCatalogContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), mode: 'e2ee', material: cryptoMaterial,
                    record: arm === 'connectedConfigurations'
                        ? { key: 'configurations', value: { v: 1, entries: [] } }
                        : { key: 'purposes', value: { v: 1, bindings: [] } } });
        const storedContent = { ...content, retainedMetadata: { label: 'preserved' },
            futureCredential: { t: 'savedSecret', secretId: formatSharedSavedSecretRefV1(resourceId) } };
        await db.userKVStore.create({ data: { accountId: owner.id, key, version: 0,
            value: Buffer.from(JSON.stringify(storedContent)) } });
        const readRow = await inTx(tx => arm === 'mcp'
            ? readMcpServerCatalogRowInTx(tx, { accountId: owner.id })
            : arm === 'providerConnections' ? readProviderConnectionsRowInTx(tx, { accountId: owner.id })
                : readConnectedAccountCatalogRowInTx(tx, { accountId: owner.id,
                    key: arm === 'connectedConfigurations' ? 'configurations' : 'purposes' }));
        expect(readRow.status).toBe('present');
        const captures: SavedSecretCatalogRevisionsV1 = { mcp: 'absent', acp: 'absent', providerConnections: 'absent',
            connectedConfigurations: 'absent', connectedPurposes: 'absent', [arm]: 0 };
        const input = { accountId: owner.id, expectedSettingsVersion: 0,
            referenceCensus: { accountMode: 'e2ee' as const,
                profiles: { referenceGuardRevision: 'absent' as const, rows: [] }, catalogs: captures } };
        const changesBefore = await db.accountChange.count();
        const census = await inTx(tx => resourceService.readSavedSecretReferenceCensusInTx(tx, input));
        expect(census.ok ? 'ready' : census.error).toBe('references_invalid');
        expect(await inTx(tx => deleteSavedSecretResourceInTx(tx, { ...input, resourceId, expectedRevision: 1 })))
            .toEqual({ ok: false, error: 'references_invalid' });
        expect(await db.savedSecretResource.findUnique({ where: { id: resourceId } })).toMatchObject({ revision: 1 });
        expect(await db.account.findUnique({ where: { id: owner.id } })).toMatchObject({ settingsVersion: 0 });
        const row = await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: owner.id, key } } });
        expect(row.version).toBe(0);
        expect(JSON.parse(Buffer.from(row.value!).toString('utf8'))).toEqual(storedContent);
        expect(await db.userKVStore.count({ where: { key: PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY } })).toBe(0);
        expect(await db.accountChange.count()).toBe(changesBefore);

        // Harmless retained metadata is not an incomplete reference inventory.
        await db.userKVStore.update({ where: { accountId_key: { accountId: owner.id, key } },
            data: { version: 1, value: Buffer.from(JSON.stringify({ ...content, retainedMetadata: { label: 'preserved' } })) } });
        const harmlessCensus = await inTx(tx => resourceService.readSavedSecretReferenceCensusInTx(tx, {
            ...input, referenceCensus: { ...input.referenceCensus, catalogs: { ...input.referenceCensus.catalogs, [arm]: 1 } },
        }));
        expect(harmlessCensus.ok ? 'ready' : harmlessCensus.error).toBe('ready');

        await db.userKVStore.update({ where: { accountId_key: { accountId: owner.id, key } }, data: { version: 2, value: null } });
        expect(await inTx(tx => resourceService.readSavedSecretReferenceCensusInTx(tx, {
            ...input, referenceCensus: { ...input.referenceCensus, catalogs: { ...captures, [arm]: 2 } },
        }))).toMatchObject({ ok: true, value: { catalogContents: { [arm]: { revision: 2, content: null } } } });

        const plainPayload = arm === 'mcp' ? { v: 1, servers: [], bindings: [] }
            : arm === 'providerConnections' ? DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1
                : arm === 'connectedConfigurations' ? { key: 'configurations', value: { v: 1, entries: [] } }
                    : { key: 'purposes', value: { v: 1, bindings: [] } };
        await db.userKVStore.update({ where: { accountId_key: { accountId: owner.id, key } },
            data: { version: 3, value: Buffer.from(JSON.stringify({ t: 'plain', v: plainPayload })) } });
        const wrongModeCensus = await inTx(tx => resourceService.readSavedSecretReferenceCensusInTx(tx, {
            ...input, referenceCensus: { ...input.referenceCensus, catalogs: { ...captures, [arm]: 3 } },
        }));
        expect(wrongModeCensus.ok ? 'ready' : wrongModeCensus.error).toBe('references_invalid');
    });

    it('proves each historical SavedSecret source identity against its current owned destination revision', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const savedSecretId = 'legacy-secret-for-history';
        const resourceId = deriveSavedSecretImportResourceIdV1({ accountId: owner.id,
            source: { kind: 'personal-saved-secret', secretId: savedSecretId } });
        await inTx(tx => createSavedSecretResourceInTx(tx, { accountId: owner.id, resourceId, displayName: 'Token',
            kind: 'token', encryptionMode: 'plain', storedContent: { t: 'plain', v: { v: 1, name: 'Token', kind: 'token', value: 'private' } } }));
        const proof = { savedSecretId, resourceId, expectedRevision: 1 };
        await expect(inTx(tx => resourceService.validateSavedSecretHistoryTransferProofsInTx(tx, {
            accountId: owner.id, transfers: [proof] }))).resolves.toEqual({ status: 'ready' });
        await expect(inTx(tx => resourceService.validateSavedSecretHistoryTransferProofsInTx(tx, {
            accountId: owner.id, transfers: [{ ...proof, expectedRevision: 2 }] }))).resolves.toEqual({ status: 'conflict' });
        await expect(inTx(tx => resourceService.validateSavedSecretHistoryTransferProofsInTx(tx, {
            accountId: owner.id, transfers: [{ ...proof, savedSecretId: 'untransferred-source' }] }))).resolves.toEqual({ status: 'invalid' });
        const other = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        await expect(inTx(tx => resourceService.validateSavedSecretHistoryTransferProofsInTx(tx, {
            accountId: other.id, transfers: [proof] }))).resolves.toEqual({ status: 'invalid' });
    });

    it.each(['body', 'header', 'access', 'unchanged', 'team-access', 'team-unchanged', 'team-signed-in', 'team-not-signed-in'] as const)('admits only the captured explicitly selected foreign Artifact (%s)', async changed => {
        const sourceSettings = JSON.stringify({ t: 'plain', v: { secrets: [{ id: 'source-secret', name: 'Token', kind: 'token',
            encryptedValue: { _isSecretValue: true, value: 'private' }, createdAt: 1, updatedAt: 1 }] } });
        const owner = await db.account.create({ data: { encryptionMode: 'plain', settings: sourceSettings }, select: { id: true } });
        const foreign = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const artifactId = `foreign-profile-${changed}`;
        const body = { kind: 'launch-profile.v1', profile: { id: 'selected', name: 'Selected',
            environmentVariables: [], envVarRequirements: [{ name: 'TOKEN', kind: 'secret' }],
            createdAt: 1, updatedAt: 1 }, secretBindings: { TOKEN: 'source-secret' } };
        const bytes = (value: unknown) => new Uint8Array(Buffer.from(encodePlainArtifactStoredContent(value), 'base64'));
        expect(await inTx(tx => createArtifactTx(tx, { actorUserId: foreign.id, artifactId,
            header: bytes({ kind: 'launch-profile.v1', profileId: 'selected', name: 'Selected' }),
            body: bytes({ body: JSON.stringify(body) }), dataEncryptionKey: new Uint8Array(Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64')),
        }))).toMatchObject({ ok: true });
        const teamOwned = changed.startsWith('team-');
        const evidence = [{ kind: 'home_method' as const, methodId: 'email_password' }];
        const restricted = changed === 'team-signed-in' || changed === 'team-not-signed-in';
        if (restricted) {
            harness.resetEnv({ HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: '1',
                HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' });
            await db.accountIdentity.create({ data: { accountId: owner.id, provider: 'email', providerUserId: `${owner.id}@example.test`, profile: {} } });
            await db.accountPasswordCredential.create({ data: { accountId: owner.id, credential: { v: 1, kind: 'password_verifier',
                kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" }, authVerifier: { v: 1, hash: await hashPasswordMaterial(new TextEncoder().encode(`census fixture ${owner.id}`)) } } } });
        }
        if (teamOwned) {
            const team = await db.team.create({ data: { name: `Preset ${changed}`,
                ...(restricted ? { authenticationPolicy: { v: 1, mode: 'restricted', accepted: evidence } } : {}) } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'member' } });
            await db.artifact.update({ where: { id: artifactId }, data: { accountId: null, ownerTeamId: team.id, teamEncryptionMode: 'plain',
                header: bytes({ kind: 'launch-profile.v1', profileId: 'selected', name: 'Selected' }), body: bytes({ body: JSON.stringify(body) }) } });
        } else await db.artifactGrant.create({ data: { principalKind: 'account', artifactId, accountId: owner.id, accessLevel: 'view', createdByAccountId: foreign.id } });
        const capturedStoredArtifact = await db.artifact.findUniqueOrThrow({ where: { id: artifactId } });
        const content = { t: 'plain' as const, v: { v: 1 as const, id: 'selected',
            definition: { kind: 'artifact' as const, artifactId }, enabled: true, promptStack: [], skillSeeds: [], secretBindings: {} } };
        await db.userKVStore.createMany({ data: [
            { accountId: owner.id, key: buildProfilePhysicalKey('selected'), version: 0, value: new TextEncoder().encode(JSON.stringify(content)) },
            { accountId: owner.id, key: PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY, version: 0, value: null },
        ] });
        const referenceCensus = { accountMode: 'plain' as const, profiles: { referenceGuardRevision: 0, rows: [{ id: 'selected', revision: 0 }] },
            artifacts: [{ artifactId, headerVersion: 1, bodyVersion: 1 }] };
        if (changed === 'body') {
            expect(await inTx(tx => updateArtifactTx(tx, { actorUserId: foreign.id, artifactId,
                body: { expectedVersion: 1, bytes: bytes({ body: JSON.stringify({ ...body, secretBindings: { TOKEN: 'another-secret' } }) }) },
            }))).toMatchObject({ ok: true });
        } else if (changed === 'header') {
            expect(await inTx(tx => updateArtifactTx(tx, { actorUserId: foreign.id, artifactId,
                header: { expectedVersion: 1, bytes: bytes({ kind: 'launch-profile.v1', profileId: 'selected', name: 'Selected', title: 'Renamed header title' }) },
            }))).toMatchObject({ ok: true });
        } else if (changed === 'access') {
            await db.artifactGrant.deleteMany({ where: { principalKind: 'account', artifactId, accountId: owner.id } });
        } else if (changed === 'team-access') {
            await db.teamMembership.deleteMany({ where: { accountId: owner.id } });
        }
        const resourceId = deriveSavedSecretImportResourceIdV1({ accountId: owner.id,
            source: { kind: 'personal-saved-secret', secretId: 'source-secret' } });
        const result = await inTx(tx => promoteSavedSecretResourceInTx(tx, { accountId: owner.id, resourceId,
            ...(restricted ? { authentication: { env: process.env, authenticationAuthority: 'present_user' as const,
                ...(changed === 'team-signed-in' ? { authenticationEvidence: evidence } : {}) } } : {}),
            displayName: 'Token', kind: 'token', encryptionMode: 'plain',
            storedContent: { t: 'plain', v: { v: 1, name: 'Token', kind: 'token', value: 'private' } },
            expectedSettingsVersion: 0, nextSettings: { t: 'plain', v: {} }, referenceCensus,
            profileMutations: [{ id: 'selected', operation: 'update', expectedRevision: 0,
                content: { ...content, v: { ...content.v, secretBindings: { TOKEN: formatSharedSavedSecretRefV1(resourceId) } } },
                referencedSavedSecretIds: [formatSharedSavedSecretRefV1(resourceId)], savedSecretRevisions: [{ resourceId, expectedRevision: 1 }],
                artifactRevision: { artifactId, headerVersion: 1, bodyVersion: 1 } }],
        }));
        if (changed === 'unchanged' || changed === 'team-unchanged' || changed === 'team-signed-in') {
            expect(result).toEqual({ ok: true, value: { resourceId, settingsVersion: 1 } });
            expect(await db.savedSecretResource.findUnique({ where: { id: resourceId }, include: { accountGrants: true, teamGrants: true, groupGrants: true } }))
                .toMatchObject({ ownerAccountId: owner.id, revision: 1, accountGrants: [], teamGrants: [], groupGrants: [] });
            const row = await db.userKVStore.findUnique({ where: { accountId_key: { accountId: owner.id, key: buildProfilePhysicalKey('selected') } } });
            expect(row?.version).toBe(1);
            expect(JSON.parse(new TextDecoder().decode(row?.value ?? new Uint8Array()))).toMatchObject({
                t: 'plain', v: { secretBindings: { TOKEN: formatSharedSavedSecretRefV1(resourceId) } },
            });
            const artifact = await db.artifact.findUnique({ where: { id: artifactId } });
            expect(artifact).toMatchObject({ accountId: teamOwned ? null : foreign.id, headerVersion: 1, bodyVersion: 1 });
            expect(artifact?.body).toEqual(capturedStoredArtifact.body);
            expect(artifact?.header).toEqual(capturedStoredArtifact.header);
            expect(await db.artifactGrant.findMany({ where: { principalKind: 'account', artifactId, accountId: owner.id } })).toHaveLength(teamOwned ? 0 : 1);
            return;
        }
        expect(result).toEqual({ ok: false, error: 'references_conflict' });
        expect(await db.savedSecretResource.findUnique({ where: { id: resourceId } })).toBeNull();
        expect(await db.account.findUnique({ where: { id: owner.id } })).toMatchObject({ settingsVersion: 0, settings: sourceSettings });
        expect(await db.userKVStore.findUnique({ where: { accountId_key: { accountId: owner.id, key: buildProfilePhysicalKey('selected') } } })).toMatchObject({ version: 0 });
        expect(await db.userKVStore.findUnique({ where: { accountId_key: { accountId: owner.id, key: PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY } } })).toMatchObject({ version: 0 });
    });

    it.each([true, false])('counts an explicitly selected Artifact binding, not automatic catalog display (selected=%s)', async selected => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const foreign = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const resourceId = `artifact-binding-secret-${selected}`;
        const reference = formatSharedSavedSecretRefV1(resourceId);
        expect(await inTx(tx => createSavedSecretResourceInTx(tx, { accountId: owner.id, resourceId,
            displayName: 'Token', kind: 'token', encryptionMode: 'plain',
            storedContent: { t: 'plain', v: { v: 1, name: 'Token', kind: 'token', value: 'private' } },
        }))).toMatchObject({ ok: true });
        const artifactId = `catalog-profile-${selected}`;
        const content = { kind: 'launch-profile.v1', profile: { id: 'selected', name: 'Selected',
            environmentVariables: [], envVarRequirements: [{ name: 'TOKEN', kind: 'secret' }],
            createdAt: 1, updatedAt: 1 }, secretBindings: { TOKEN: reference } };
        const bytes = (value: unknown) => new Uint8Array(Buffer.from(encodePlainArtifactStoredContent(value), 'base64'));
        expect(await inTx(tx => createArtifactTx(tx, { actorUserId: foreign.id, artifactId,
            header: bytes({ kind: 'launch-profile.v1', profileId: 'selected', name: 'Selected' }),
            body: bytes({ body: JSON.stringify(content) }), dataEncryptionKey: new Uint8Array(Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64')),
        }))).toMatchObject({ ok: true });
        await db.artifactGrant.create({ data: { principalKind: 'account', artifactId, accountId: owner.id, accessLevel: 'view', createdByAccountId: foreign.id } });
        if (selected) {
            await db.userKVStore.createMany({ data: [
                { accountId: owner.id, key: buildProfilePhysicalKey('selected'), version: 0, value: new TextEncoder().encode(JSON.stringify({
                    t: 'plain', v: { v: 1, id: 'selected', definition: { kind: 'artifact', artifactId },
                        enabled: true, promptStack: [], skillSeeds: [], secretBindings: {} },
                })) },
                { accountId: owner.id, key: PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY, version: 0, value: null },
            ] });
        }
        const result = await inTx(tx => deleteSavedSecretResourceInTx(tx, { accountId: owner.id, resourceId,
            expectedRevision: 1, expectedSettingsVersion: 0, referenceCensus: { accountMode: 'plain',
                profiles: { referenceGuardRevision: selected ? 0 : 'absent', rows: selected ? [{ id: 'selected', revision: 0 }] : [] },
                artifacts: selected ? [{ artifactId, headerVersion: 1, bodyVersion: 1 }] : [],
            },
        }));
        expect(result).toEqual(selected ? { ok: false, error: 'resource_in_use' } : { ok: true, value: { resourceId } });
        expect(await db.savedSecretResource.findUnique({ where: { id: resourceId } })).toEqual(selected ? expect.objectContaining({ id: resourceId }) : null);
        expect(await db.artifactGrant.findMany({ where: { principalKind: 'account', artifactId, accountId: owner.id } })).toHaveLength(1);
        expect(await db.artifact.findUnique({ where: { id: artifactId } })).toMatchObject({ bodyVersion: 1 });
        if (!selected) {
            const record = { v: 1 as const, id: 'selected', definition: { kind: 'artifact' as const, artifactId },
                enabled: true, promptStack: [], skillSeeds: [], secretBindings: {} };
            const before = await db.userKVStore.findMany({ where: { accountId: owner.id }, orderBy: { key: 'asc' } });
            const attached = await inTx(tx => mutateProfileRowsInTx(tx, { accountId: owner.id,
                expectedReferenceGuardRevision: 0, mutations: [{ id: record.id, operation: 'create', expectedRevision: 'absent',
                    content: { t: 'plain', v: record }, referencedSavedSecretIds: [],
                    artifactRevision: { artifactId, headerVersion: 1, bodyVersion: 1 } }] }));
            expect(attached).toMatchObject({ status: 'invalid-reference' });
            expect(await db.userKVStore.findMany({ where: { accountId: owner.id }, orderBy: { key: 'asc' } })).toEqual(before);
            expect(await inTx(tx => mutateProfileRowsInTx(tx, { accountId: owner.id,
                expectedReferenceGuardRevision: 0, mutations: [{ id: record.id, operation: 'create', expectedRevision: 'absent',
                    content: { t: 'plain', v: record }, referencedSavedSecretIds: [reference],
                    savedSecretRevisions: [{ resourceId, expectedRevision: 1 }],
                    artifactRevision: { artifactId, headerVersion: 1, bodyVersion: 1 } }] })))
                .toMatchObject({ status: 'invalid-reference' });
            expect(await db.userKVStore.findMany({ where: { accountId: owner.id }, orderBy: { key: 'asc' } })).toEqual(before);
            await db.artifactGrant.deleteMany({ where: { principalKind: 'account', artifactId, accountId: owner.id } });
            expect(await inTx(tx => mutateProfileRowsInTx(tx, { accountId: owner.id,
                expectedReferenceGuardRevision: 0, mutations: [{ id: record.id, operation: 'create', expectedRevision: 'absent',
                    content: { t: 'plain', v: { ...record, secretBindings: { TOKEN: null } } }, referencedSavedSecretIds: [],
                    artifactRevision: { artifactId, headerVersion: 1, bodyVersion: 1 } }] })))
                .toMatchObject({ status: 'invalid-reference' });
            expect(await db.userKVStore.findMany({ where: { accountId: owner.id }, orderBy: { key: 'asc' } })).toEqual(before);
            await db.artifactGrant.create({ data: { principalKind: 'account', artifactId, accountId: owner.id, accessLevel: 'view', createdByAccountId: foreign.id } });
            let revision = { artifactId, headerVersion: 1, bodyVersion: 1 };
            for (const changed of ['header', 'body'] as const) {
                const captured = revision;
                expect(await inTx(tx => updateArtifactTx(tx, { actorUserId: foreign.id, artifactId,
                    ...(changed === 'header'
                        ? { header: { expectedVersion: 1, bytes: bytes({ kind: 'launch-profile.v1', profileId: 'selected', name: 'Selected', title: 'Renamed header title' }) } }
                        : { body: { expectedVersion: 1, bytes: bytes({ body: JSON.stringify({ ...content,
                            profile: { ...content.profile, updatedAt: 2 } }) }) } }),
                }))).toMatchObject({ ok: true });
                revision = { ...revision, ...(changed === 'header' ? { headerVersion: 2 } : { bodyVersion: 2 }) };
                expect(await inTx(tx => mutateProfileRowsInTx(tx, { accountId: owner.id,
                    expectedReferenceGuardRevision: 0, mutations: [{ id: record.id, operation: 'create', expectedRevision: 'absent',
                        content: { t: 'plain', v: { ...record, secretBindings: { TOKEN: null } } }, referencedSavedSecretIds: [],
                        artifactRevision: captured }] }))).toMatchObject({ status: 'invalid-reference' });
                expect(await db.userKVStore.findMany({ where: { accountId: owner.id }, orderBy: { key: 'asc' } })).toEqual(before);
            }
            // An explicit private none masks the unavailable shared default;
            // only the Artifact, not its missing secret, is selected afterward.
            expect(await inTx(tx => mutateProfileRowsInTx(tx, { accountId: owner.id,
                expectedReferenceGuardRevision: 0, mutations: [{ id: record.id, operation: 'create', expectedRevision: 'absent',
                    content: { t: 'plain', v: { ...record, secretBindings: { TOKEN: null } } }, referencedSavedSecretIds: [],
                    artifactRevision: revision }] })))
                .toMatchObject({ status: 'updated', referenceGuardRevision: 1 });
        }
    });

    it('promotes an inactive prepared row atomically while preserving unrelated personal staging bindings', async () => {
        const profile = AIBackendProfileSchema.parse({ id: 'prepared-personal-profile', name: 'Prepared',
            environmentVariables: [], envVarRequirements: [{ name: 'TOKEN', kind: 'secret' }, { name: 'OTHER', kind: 'secret' }],
            createdAt: 1, updatedAt: 1 });
        const secrets = ['source-secret', 'other-secret'].map(id => ({ id, name: id, kind: 'token' as const,
            encryptedValue: { _isSecretValue: true as const, value: `${id}-private` }, createdAt: 1, updatedAt: 1 }));
        const bindings = { TOKEN: 'source-secret', OTHER: 'other-secret' };
        const raw = { profiles: [profile], secrets, secretBindingsByProfileId: { [profile.id]: bindings } };
        const owner = await db.account.create({ data: { encryptionMode: 'plain', settings: JSON.stringify({ t: 'plain', v: raw }) }, select: { id: true } });
        const record = ProfileRecordV1Schema.parse({ v: 1, id: profile.id, definition: { kind: 'legacy', profile },
            enabled: true, promptStack: [], skillSeeds: [], secretBindings: bindings });
        const inventory = [{ kind: 'account_row' as const, id: record.id, revision: 0 }];
        const control = { v: 1 as const, phase: 'prepared' as const, sourceSettingsVersion: 0, migratedLogicalRevision: 0, inventory };
        expect(await inTx(tx => mutateProfileTransferInTx(tx, { accountId: owner.id, mutation: {
            operation: 'prepare', expectedRevision: 'absent', sourceSettingsVersion: 0, inventory, content: { t: 'plain', v: control },
            imports: [{ id: record.id, operation: 'import', expectedRevision: 'absent', content: { t: 'plain', v: record },
                referencedSavedSecretIds: Object.values(bindings) }],
        } }))).toMatchObject({ status: 'updated', revision: 0 });
        const resourceId = deriveSavedSecretImportResourceIdV1({ accountId: owner.id, source: { kind: 'personal-saved-secret', secretId: 'source-secret' } });
        const reference = formatSharedSavedSecretRefV1(resourceId);
        const rewritten = promotePersonalSavedSecretReference(raw, { secretId: 'source-secret', expectedUpdatedAt: 1,
            sharedSecretRef: reference }, { profileRecords: [record] });
        const nextRecord = rewritten.profileRecords?.[0];
        expect(nextRecord).toBeDefined();
        if (!nextRecord) throw new Error('canonical promotion must return the rewritten prepared Profile');
        const result = await inTx(tx => promoteSavedSecretResourceInTx(tx, { accountId: owner.id, resourceId,
            displayName: 'source-secret', kind: 'token', encryptionMode: 'plain',
            storedContent: { t: 'plain', v: { v: 1, name: 'source-secret', kind: 'token', value: 'source-secret-private' } },
            expectedSettingsVersion: 0, nextSettings: { t: 'plain', v: rewritten.settings },
            referenceCensus: { accountMode: 'plain', profileTransferRevision: 0,
                profiles: { referenceGuardRevision: 0, rows: [{ id: record.id, revision: 0 }] } },
            profileMutations: [{ id: record.id, operation: 'import', expectedRevision: 0, content: { t: 'plain', v: nextRecord },
                referencedSavedSecretIds: Object.values(resolveEffectiveProfileSecretBindingsV1({}, nextRecord.secretBindings)),
                savedSecretRevisions: [{ resourceId, expectedRevision: 1 }] }],
        }));
        expect(result).toEqual({ ok: true, value: { resourceId, settingsVersion: 1 } });
        const account = await db.account.findUniqueOrThrow({ where: { id: owner.id } });
        expect(openPlainAccountSettingsDbValue({ accountId: owner.id, dbValue: account.settings })).toEqual({ t: 'plain', v: {
            ...raw, secrets: [secrets[1]], secretBindingsByProfileId: { [record.id]: { TOKEN: reference, OTHER: 'other-secret' } },
        } });
        const row = await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: owner.id, key: buildProfilePhysicalKey(record.id) } } });
        expect(row.version).toBe(1);
        expect(JSON.parse(new TextDecoder().decode(row.value ?? new Uint8Array()))).toEqual({ t: 'plain', v: nextRecord });
        expect(nextRecord.secretBindings).toEqual({ TOKEN: reference, OTHER: 'other-secret' });
        expect(await db.userKVStore.findUnique({ where: { accountId_key: { accountId: owner.id, key: PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY } } })).toMatchObject({ version: 1 });
        expect(await db.savedSecretResource.findUnique({ where: { id: resourceId } })).toMatchObject({ ownerAccountId: owner.id, revision: 1 });
        // Resource attachment is not activation; S3 must reprepare the changed source inventory.
        expect(await inTx(tx => readProfileTransferControlInTx(tx, { accountId: owner.id }))).toMatchObject({
            status: 'present', revision: 0, envelope: { t: 'plain', v: control },
        });
    });

    it('does not treat stale predecessor Profile residue as a reference after the real control activates', async () => {
        const resourceId = 'active-profile-stale-source';
        const ref = formatSharedSavedSecretRefV1(resourceId);
        const profile = AIBackendProfileSchema.parse({ id: 'source-profile', name: 'Source', environmentVariables: [], createdAt: 1, updatedAt: 1 });
        const raw = { profiles: [profile], secretBindingsByProfileId: { 'source-profile': { TOKEN: ref } } };
        const owner = await db.account.create({ data: { encryptionMode: 'plain', settings: JSON.stringify({ t: 'plain', v: raw }) }, select: { id: true } });
        await inTx(tx => createSavedSecretResourceInTx(tx, { accountId: owner.id, resourceId, displayName: 'Token', kind: 'token',
            encryptionMode: 'plain', storedContent: { t: 'plain', v: { v: 1, name: 'Token', kind: 'token', value: 'private' } } }));
        const record = { v: 1 as const, id: profile.id, definition: { kind: 'legacy' as const, profile },
            enabled: true, promptStack: [], skillSeeds: [], secretBindings: { TOKEN: ref } };
        const inventory = [{ kind: 'account_row' as const, id: profile.id, revision: 0 },
            { kind: 'saved_secret' as const, id: resourceId, revision: 1 }];
        const control = { v: 1 as const, phase: 'prepared' as const, sourceSettingsVersion: 0, migratedLogicalRevision: 0, inventory };
        expect(await inTx(tx => mutateProfileTransferInTx(tx, { accountId: owner.id, mutation: {
            operation: 'prepare', expectedRevision: 'absent', sourceSettingsVersion: 0, inventory, content: { t: 'plain', v: control },
            imports: [{ id: record.id, operation: 'import', expectedRevision: 'absent', content: { t: 'plain', v: record },
                referencedSavedSecretIds: [ref], savedSecretRevisions: [{ resourceId, expectedRevision: 1 }] }],
        } }))).toMatchObject({ status: 'updated', revision: 0 });
        expect(await inTx(tx => mutateProfileTransferInTx(tx, { accountId: owner.id, mutation: {
            operation: 'activate', expectedRevision: 0, sourceSettingsVersion: 0, inventory,
            content: { t: 'plain', v: { ...control, phase: 'active' } },
        } }))).toMatchObject({ status: 'updated', revision: 1 });
        expect(await inTx(tx => mutateProfileRowsInTx(tx, { accountId: owner.id, expectedReferenceGuardRevision: 0,
            mutations: [{ id: record.id, operation: 'update', expectedRevision: 0,
                content: { t: 'plain', v: { ...record, secretBindings: {} } }, referencedSavedSecretIds: [] }],
        }))).toMatchObject({ status: 'updated', referenceGuardRevision: 1 });
        const result = await inTx(tx => deleteSavedSecretResourceInTx(tx, { accountId: owner.id, resourceId,
            expectedRevision: 1, expectedSettingsVersion: 0, referenceCensus: { accountMode: 'plain', profileTransferRevision: 1,
                profiles: { referenceGuardRevision: 1, rows: [{ id: record.id, revision: 1 }] } },
        }));
        expect(result).toEqual({ ok: true, value: { resourceId } });
        expect(await db.savedSecretResource.findUnique({ where: { id: resourceId } })).toBeNull();
        expect(await db.account.findUnique({ where: { id: owner.id } })).toMatchObject({ settingsVersion: 0 });
    });

    it('refuses source promotion overtaken by Profile activation at the same Settings version', async () => {
        const profile = AIBackendProfileSchema.parse({ id: 'source-control-profile', name: 'Source', environmentVariables: [], createdAt: 1, updatedAt: 1 });
        const raw = { profiles: [profile], secretBindingsByProfileId: {} };
        const owner = await db.account.create({ data: { encryptionMode: 'plain', settings: JSON.stringify({ t: 'plain', v: raw }) }, select: { id: true } });
        const record = { v: 1 as const, id: profile.id, definition: { kind: 'legacy' as const, profile },
            enabled: true, promptStack: [], skillSeeds: [], secretBindings: {} };
        const inventory = [{ kind: 'account_row' as const, id: profile.id, revision: 0 }];
        const control = { v: 1 as const, phase: 'prepared' as const, sourceSettingsVersion: 0, migratedLogicalRevision: 0, inventory };
        expect(await inTx(tx => mutateProfileTransferInTx(tx, { accountId: owner.id, mutation: {
            operation: 'prepare', expectedRevision: 'absent', sourceSettingsVersion: 0, inventory, content: { t: 'plain', v: control },
            imports: [{ id: record.id, operation: 'import', expectedRevision: 'absent', content: { t: 'plain', v: record }, referencedSavedSecretIds: [] }],
        } }))).toMatchObject({ status: 'updated', revision: 0 });
        const referenceCensus = { accountMode: 'plain' as const, profileTransferRevision: 0,
            profiles: { referenceGuardRevision: 0, rows: [{ id: profile.id, revision: 0 }] } };
        expect(await inTx(tx => mutateProfileTransferInTx(tx, { accountId: owner.id, mutation: {
            operation: 'activate', expectedRevision: 0, sourceSettingsVersion: 0, inventory,
            content: { t: 'plain', v: { ...control, phase: 'active' } },
        } }))).toMatchObject({ status: 'updated', revision: 1 });
        const resourceId = 'source-control-promotion';
        const result = await inTx(tx => promoteSavedSecretResourceInTx(tx, { accountId: owner.id, resourceId,
            displayName: 'Token', kind: 'token', encryptionMode: 'plain',
            storedContent: { t: 'plain', v: { v: 1, name: 'Token', kind: 'token', value: 'private' } },
            expectedSettingsVersion: 0, nextSettings: { t: 'plain', v: { ...raw, secretBindingsByProfileId: { [profile.id]: { TOKEN: formatSharedSavedSecretRefV1(resourceId) } } } },
            referenceCensus, profileMutations: [],
        }));
        expect(result).toEqual({ ok: false, error: 'references_conflict' });
        expect(await db.savedSecretResource.findUnique({ where: { id: resourceId } })).toBeNull();
        expect(await db.account.findUnique({ where: { id: owner.id } })).toMatchObject({ settingsVersion: 0 });
        expect(await db.userKVStore.findUnique({ where: { accountId_key: { accountId: owner.id, key: PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY } } })).toMatchObject({ version: 0 });
    });

    it('refuses an E2EE phantom Profile reference inserted after a complete census', async () => {
        const owner = await createSavedSecretWriteRecipient(120);
        const ownerEnvelope = await owner.seal();
        await inTx(tx => createSavedSecretResourceInTx(tx, {
            accountId: owner.id, resourceId: 'phantom-reference', displayName: 'Token', kind: 'token',
            encryptionMode: 'e2ee', storedContent: sealTestResource('phantom-reference', 'Token'),
            keyEnvelopes: [ownerEnvelope],
        }));
        const captured = { accountMode: 'e2ee' as const, profiles: { referenceGuardRevision: 'absent' as const, rows: [] } };
        const content = sealProfileRecordContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), mode: 'e2ee', material: { type: 'dataKey', machineKey: new Uint8Array(32).fill(4) },
            record: { v: 1, id: 'inserted-profile', definition: { kind: 'artifact', artifactId: 'profile-artifact' },
                enabled: true, promptStack: [], skillSeeds: [], secretBindings: { TOKEN: formatSharedSavedSecretRefV1('phantom-reference') } } });
        await db.userKVStore.createMany({ data: [
            { accountId: owner.id, key: buildProfilePhysicalKey('inserted-profile'), version: 0, value: new TextEncoder().encode(JSON.stringify(content)) },
            { accountId: owner.id, key: PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY, version: 0, value: null },
        ] });
        const result = await inTx(tx => deleteSavedSecretResourceInTx(tx, {
            accountId: owner.id, resourceId: 'phantom-reference', expectedRevision: 1,
            expectedSettingsVersion: 0, referenceCensus: captured,
        }));
        expect(result).toEqual({ ok: false, error: 'references_conflict' });
        expect(await db.savedSecretResource.findUnique({ where: { id: 'phantom-reference' } })).not.toBeNull();
        expect(await db.userKVStore.findUnique({ where: { accountId_key: { accountId: owner.id, key: PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY } } })).toMatchObject({ version: 0 });
    });

    it('requires an explicit opened non-Artifact declaration before writing an opaque Profile', async () => {
        const material = createE2eeAccountMaterial();
        const owner = await db.account.create({ data: material.account, select: { id: true } });
        const id = 'opaque-inline-profile';
        const record = { v: 1 as const, id, definition: { kind: 'inline' as const, profile: {
            v: 3 as const, id, name: 'Opaque inline', extraEnvironmentVariables: [], defaultPermissionModeByTargetKey: {},
            defaultPersistenceModeByTargetKey: {}, compatibilityByTargetKey: {}, createdAt: 1, updatedAt: 1,
        } }, enabled: true, promptStack: [], skillSeeds: [], secretBindings: {} };
        const content = sealProfileRecordContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), mode: 'e2ee', material: { type: 'dataKey', machineKey: new Uint8Array(32).fill(4) }, record });
        const mutation = { id, operation: 'create' as const, expectedRevision: 'absent' as const, content, referencedSavedSecretIds: [] };
        expect(await inTx(tx => mutateProfileRowsInTx(tx, { accountId: owner.id, mutations: [mutation] })))
            .toMatchObject({ status: 'invalid-reference' });
        expect(await db.userKVStore.count({ where: { accountId: owner.id } })).toBe(0);
        expect(await inTx(tx => mutateProfileRowsInTx(tx, { accountId: owner.id,
            mutations: [{ ...mutation, artifactRevision: null }] }))).toMatchObject({ status: 'updated', referenceGuardRevision: 0 });
        const row = await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: owner.id, key: buildProfilePhysicalKey(id) } } });
        expect(JSON.parse(new TextDecoder().decode(row.value!))).toEqual(content);
        expect((await db.account.findUniqueOrThrow({ where: { id: owner.id } })).settingsVersion).toBe(0);
    });

    it('does not create a promoted resource when a newly inserted Profile invalidates its census', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const content = { t: 'plain' as const, v: { v: 1 as const, id: 'inserted-profile',
            definition: { kind: 'artifact' as const, artifactId: 'profile-artifact' }, enabled: true,
            promptStack: [], skillSeeds: [], secretBindings: {} } };
        await db.userKVStore.createMany({ data: [
            { accountId: owner.id, key: buildProfilePhysicalKey('inserted-profile'), version: 0, value: new TextEncoder().encode(JSON.stringify(content)) },
            { accountId: owner.id, key: PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY, version: 0, value: null },
        ] });
        const result = await inTx(tx => promoteSavedSecretResourceInTx(tx, {
            accountId: owner.id, resourceId: 'phantom-promoted', displayName: 'Token', kind: 'token', encryptionMode: 'plain',
            storedContent: { t: 'plain', v: { v: 1, name: 'Token', kind: 'token', value: 'never-written' } },
            expectedSettingsVersion: 0, nextSettings: { t: 'plain', v: {} },
            referenceCensus: { accountMode: 'plain', profiles: { referenceGuardRevision: 'absent', rows: [] } },
            profileMutations: [],
        }));
        expect(result).toEqual({ ok: false, error: 'references_conflict' });
        expect(await db.savedSecretResource.findUnique({ where: { id: 'phantom-promoted' } })).toBeNull();
        expect(await db.account.findUnique({ where: { id: owner.id } })).toMatchObject({ settingsVersion: 0 });
    });

    it("rolls back the resource, grants, and invalidation when the Settings CAS conflicts", async () => {
        const owner = await db.account.create({
            data: {
                encryptionMode: "plain",
                settings: JSON.stringify({ t: "plain", v: { secrets: [] } }),
                settingsVersion: 3,
            },
            select: { id: true },
        });
        const recipient = await db.account.create({
            data: { encryptionMode: "plain" },
            select: { id: true },
        });
        await db.userRelationship.create({
            data: { fromUserId: owner.id, toUserId: recipient.id, status: "friend" },
        });

        let abort: unknown = null;
        try {
            await inTx((tx) => promoteSavedSecretResourceInTx(tx, {
                accountId: owner.id,
                resourceId: "resource_atomic_conflict",
                displayName: "Shared token",
                kind: "token",
                encryptionMode: "plain",
                storedContent: {
                    t: "plain",
                    v: { v: 1, name: "Shared token", kind: "token", value: "never-committed" },
                },
                accountGrants: [recipient.id],
                expectedSettingsVersion: 1,
                nextSettings: { t: "plain", v: { secrets: [] } },
                referenceCensus: { accountMode: 'plain', profiles: { referenceGuardRevision: 'absent', rows: [] } },
                profileMutations: [],
            }));
        } catch (error) {
            abort = error;
        }

        expect(abort).toBeInstanceOf(SavedSecretResourceTransactionAbort);
        expect(abort).toMatchObject({ error: "settings_conflict" });
        await expect(db.savedSecretResource.findUnique({
            where: { id: "resource_atomic_conflict" },
        })).resolves.toBeNull();
        await expect(db.savedSecretAccountGrant.count()).resolves.toBe(0);
        await expect(db.accountChange.count({
            where: { entityId: "resource_atomic_conflict" },
        })).resolves.toBe(0);
    });

    it.each(['replace', 'unchanged', 'unchanged-with-notification'] as const)('atomically rewrites private Profile bindings and validates the complete lost-response receipt with %s Settings', async settingsChange => {
        const unchanged = settingsChange !== 'replace';
        const withNotification = settingsChange === 'unchanged-with-notification';
        const originalSettings = { t: 'plain' as const, v: { themePreference: 'dark' } };
        const owner = await db.account.create({ data: { encryptionMode: 'plain', settings: JSON.stringify(originalSettings) }, select: { id: true } });
        const resourceId = 'private-row-promotion';
        const ref = formatSharedSavedSecretRefV1(resourceId);
        const record = ProfileRecordV1Schema.parse({ v: 1, id: 'private-profile', definition: { kind: 'legacy',
            profile: AIBackendProfileSchema.parse({ id: 'private-profile', name: 'Private', environmentVariables: [], createdAt: 1, updatedAt: 1 }) },
            enabled: true, promptStack: [], skillSeeds: [], secretBindings: { TOKEN: 'personal-token' } });
        await db.userKVStore.createMany({ data: [
            { accountId: owner.id, key: buildProfilePhysicalKey(record.id), version: 3, value: new TextEncoder().encode(JSON.stringify({ t: 'plain', v: record })) },
            { accountId: owner.id, key: PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY, version: 6, value: null },
            ...(withNotification ? [{ accountId: owner.id, key: NOTIFICATION_CHANNELS_ACCOUNT_KV_KEY_V1, version: 3,
                value: new TextEncoder().encode(JSON.stringify({ t: 'plain', v: { v: 1, channels: [] } })) }] : []),
        ] });
        const notificationContent = { t: 'plain' as const, v: NotificationChannelCatalogRecordV1Schema.parse({ v: 1,
            channels: [{ v: 1, kind: 'webhook', id: 'signed', url: 'https://notifications.example/webhook', topics: {}, signingSecretRef: ref }] }) };
        const input = { accountId: owner.id, resourceId, displayName: 'Token', kind: 'token' as const, encryptionMode: 'plain' as const,
            storedContent: { t: 'plain' as const, v: { v: 1 as const, name: 'Token', kind: 'token' as const, value: 'private' } },
            expectedSettingsVersion: 0, nextSettings: unchanged ? null : { t: 'plain' as const, v: {} },
            referenceCensus: { accountMode: 'plain' as const, profiles: { referenceGuardRevision: 6, rows: [{ id: record.id, revision: 3 }] },
                ...(withNotification ? { notificationChannels: { revision: 3, resourceRefs: [] } } : {}) },
            ...(withNotification ? { notificationChannelMutation: { expectedRevision: 3, content: notificationContent,
                savedSecretRevisions: [{ resourceRef: ref, revision: 1 }] } } : {}),
            profileMutations: [{ id: record.id, operation: 'update' as const, expectedRevision: 3,
                content: { t: 'plain' as const, v: { ...record, secretBindings: { TOKEN: ref } } },
                referencedSavedSecretIds: [ref], savedSecretRevisions: [{ resourceId, expectedRevision: 1 }] }] };
        const settingsVersion = unchanged ? 0 : 1;
        const receipt = { resourceId, settingsVersion, ...(withNotification ? { notificationChannelRevision: 4 } : {}) };
        await expect(inTx(tx => promoteSavedSecretResourceInTx(tx, input))).resolves.toEqual({ ok: true, value: receipt });
        const account = await db.account.findUniqueOrThrow({ where: { id: owner.id } });
        expect(account.settingsVersion).toBe(settingsVersion);
        expect(openPlainAccountSettingsDbValue({ accountId: owner.id, dbValue: account.settings }))
            .toEqual(unchanged ? originalSettings : input.nextSettings);
        if (unchanged) expect(await db.accountSettingsSnapshot.count({ where: { accountId: owner.id } })).toBe(0);
        const committed = await db.userKVStore.findMany({ where: { accountId: owner.id }, orderBy: { key: 'asc' } });
        expect(committed.find(row => row.key === buildProfilePhysicalKey(record.id))).toMatchObject({ version: 4 });
        expect(committed.find(row => row.key === PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY)).toMatchObject({ version: 7 });
        if (withNotification) expect(committed.find(row => row.key === NOTIFICATION_CHANNELS_ACCOUNT_KV_KEY_V1))
            .toMatchObject({ version: 4, value: new TextEncoder().encode(JSON.stringify(notificationContent)) });
        await expect(inTx(tx => promoteSavedSecretResourceInTx(tx, input))).resolves.toEqual({ ok: true, value: receipt });
        expect(await db.userKVStore.findMany({ where: { accountId: owner.id }, orderBy: { key: 'asc' } })).toEqual(committed);
        await expect(inTx(tx => deleteSavedSecretResourceInTx(tx, { accountId: owner.id, resourceId,
            expectedRevision: 1, expectedSettingsVersion: settingsVersion, referenceCensus: { accountMode: 'plain', profiles: {
                referenceGuardRevision: 7, rows: [{ id: record.id, revision: 4 }] },
                ...(withNotification ? { notificationChannels: { revision: 4, resourceRefs: [ref] } } : {}) } })))
            .resolves.toEqual({ ok: false, error: 'resource_in_use' });
        expect(await db.userKVStore.findMany({ where: { accountId: owner.id }, orderBy: { key: 'asc' } })).toEqual(committed);
    });

    it('rolls back a newly created resource when a private binding resource revision is refused', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const resourceId = 'private-row-refusal';
        const ref = formatSharedSavedSecretRefV1(resourceId);
        const record = { v: 1 as const, id: 'private-profile', definition: { kind: 'legacy' as const,
            profile: AIBackendProfileSchema.parse({ id: 'private-profile', name: 'Private', environmentVariables: [], createdAt: 1, updatedAt: 1 }) },
            enabled: true, promptStack: [], skillSeeds: [], secretBindings: { TOKEN: 'personal-token' } };
        await db.userKVStore.createMany({ data: [
            { accountId: owner.id, key: buildProfilePhysicalKey(record.id), version: 3, value: new TextEncoder().encode(JSON.stringify({ t: 'plain', v: record })) },
            { accountId: owner.id, key: PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY, version: 6, value: null },
        ] });
        const before = await db.userKVStore.findMany({ where: { accountId: owner.id }, orderBy: { key: 'asc' } });
        await expect(inTx(tx => promoteSavedSecretResourceInTx(tx, { accountId: owner.id, resourceId, displayName: 'Token',
            kind: 'token', encryptionMode: 'plain', storedContent: { t: 'plain', v: { v: 1, name: 'Token', kind: 'token', value: 'private' } },
            expectedSettingsVersion: 0, nextSettings: { t: 'plain', v: {} },
            referenceCensus: { accountMode: 'plain', profiles: { referenceGuardRevision: 6, rows: [{ id: record.id, revision: 3 }] } },
            profileMutations: [{ id: record.id, operation: 'update', expectedRevision: 3,
                content: { t: 'plain', v: { ...record, secretBindings: { TOKEN: ref } } }, referencedSavedSecretIds: [ref],
                savedSecretRevisions: [{ resourceId, expectedRevision: 2 }] }] }))).rejects.toMatchObject({ error: 'references_invalid' });
        expect(await db.savedSecretResource.findUnique({ where: { id: resourceId } })).toBeNull();
        expect(await db.account.findUnique({ where: { id: owner.id } })).toMatchObject({ settingsVersion: 0 });
        expect(await db.userKVStore.findMany({ where: { accountId: owner.id }, orderBy: { key: 'asc' } })).toEqual(before);
    });

    it.each(['plain', 'e2ee'] as const)('atomically rewrites captured opaque source and retained Preset references for a %s promotion retry', async (accountMode) => {
        const resourceId = `resource_lost_response_retry_${accountMode}`;
        const personalSecretId = `personal_before_lost_response_${accountMode}`;
        const settings = {
            secrets: [{ id: personalSecretId, name: 'Shared token', kind: 'token' as const,
                encryptedValue: { _isSecretValue: true as const, value: 'promoted-value' }, createdAt: 1, updatedAt: 7 }],
            secretBindingsByProfileId: { default: { API_TOKEN: personalSecretId } },
        };
        const nextPlainSettings = promotePersonalSavedSecretReference(settings, {
            secretId: personalSecretId, expectedUpdatedAt: 7, sharedSecretRef: formatSharedSavedSecretRefV1(resourceId),
        }).settings;
        const owner = await db.account.create({ data: accountMode === 'plain'
            ? { encryptionMode: 'plain', settingsVersion: 1, settings: JSON.stringify({ t: 'plain', v: settings }) }
            : { encryptionMode: 'e2ee', settingsVersion: 1, settings: 'captured-e2ee-settings-before' }, select: { id: true } });
        const ownerMaterial = accountMode === 'e2ee' ? await createSavedSecretWriteRecipient(120, owner.id) : null;
        const ownerEnvelope = await ownerMaterial?.seal();
        const settingsMaterial = ownerMaterial?.rotated
            ? { type: 'contentRoot' as const, contentRoot: ownerMaterial.rotated.rotatedRoot }
            : null;
        let nextSettings: AccountSettingsStoredContentEnvelope = { t: 'plain', v: nextPlainSettings };
        if (accountMode === 'e2ee') {
            if (!settingsMaterial) throw new Error('Expected the rotated Settings content root');
            const { accountScopedWriteV2At } = await db.account.findUniqueOrThrow({
                where: { id: owner.id }, select: { accountScopedWriteV2At: true },
            });
            const writePolicy = admitAccountWritePolicy({ mode: accountMode, accountScopedWriteV2At: accountScopedWriteV2At?.getTime() ?? null });
            nextSettings = { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                kind: 'account_settings', material: settingsMaterial, writePolicy,
                payload: nextPlainSettings, randomBytes: tweetnacl.randomBytes,
            }) };
        }
        const homeId = ownerMaterial?.homeId ?? 'promotion-home';
        const presetId = `promotion-source-${accountMode}`;
        const unlistedPresetId = `promotion-unlisted-${accountMode}`;
        const privateContent = { v: 1 as const, name: 'Promotion source', setup: {
            secretRefs: { v: 1 as const, bindings: {
                TOKEN: { ref: personalSecretId },
                UNRELATED: { ref: 'unrelated-personal' },
            } },
        } };
        const sealForOwner = (id: string, content: ManagedMachinePresetContentV1, seed: number, copyDataKey?: Uint8Array) =>
            ownerMaterial
                ? sealManagedMachinePresetContentV1({ presetId: id, mode: 'e2ee', content,
                    homeId: ownerMaterial.homeId, actor: null, recipientCensus: [ownerMaterial.presetCensus],
                    copyDataKey, randomBytes: managedPresetRandomBytes(seed) })
                : sealManagedMachinePresetContentV1({ presetId: id, mode: 'plain', content });
        const snapshotKey = new Uint8Array(32).fill(41);
        let initial = await sealForOwner(presetId, privateContent, 42, snapshotKey);
        if (ownerMaterial?.rotated) {
            // The retained snapshot predates current-recipient writes and still wraps its original DEK.
            const encryptedDataKey = sealEncryptedDataKeyEnvelopeV1({
                suite: 'legacy', purpose: 'machine-preset', dataKey: snapshotKey,
                recipientPublicKey: ownerMaterial.classical.publicKey, randomBytes: managedPresetRandomBytes(40),
            });
            initial = { ...initial, recipients: [{ accountId: owner.id, envelope: {
                encryptedDataKey: encodeBase64(encryptedDataKey),
                recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(ownerMaterial.classical.publicKey),
            } }] };
        }
        const unlisted = await sealForOwner(unlistedPresetId, privateContent, 61);
        const opened = ownerMaterial
            ? openManagedMachinePresetContentV1({ presetId, mode: 'e2ee', content: initial.content, recipients: initial.recipients,
                accountId: owner.id, accountKey: ownerMaterial.classical.secretKey })
            : openManagedMachinePresetContentV1({ presetId, mode: 'plain', content: initial.content });
        if (!opened) throw new Error('expected client-openable source Preset');
        const rewrites = [{ personalSecretId, resourceId, resourceRevision: 1 }];
        const rewrittenSource = rewriteManagedMachinePresetSavedSecretReferencesV1({ content: opened, rewrites });
        if (!rewrittenSource) throw new Error('expected client source rewrite');
        const replacement = await sealForOwner(presetId, rewrittenSource, 81);
        const projection = projectManagedMachinePresetForRecipientV1({
            content: initial.content, recipients: initial.recipients, recipientAccountId: owner.id,
        });
        const snapshotOverride = ownerMaterial
            ? createManagedMachinePresetSavedSecretReferenceRewriteV1({ presetId, mode: 'e2ee', projection, rewrites,
                accountId: owner.id, accountKey: ownerMaterial.classical.secretKey, randomBytes: managedPresetRandomBytes(101) })
            : createManagedMachinePresetSavedSecretReferenceRewriteV1({ presetId, mode: 'plain', projection, rewrites });
        if (!snapshotOverride) throw new Error('expected client retained snapshot rewrite');
        const preset = await db.managedMachinePreset.create({ data: {
            id: presetId, homeId, name: '', custodianAccountId: owner.id, revision: 4,
            launch: storeOpaquePresetLaunch({ contentEncryptionMode: accountMode, content: initial.content, recipients: initial.recipients }),
        } });
        await db.managedMachinePreset.create({ data: {
            id: unlistedPresetId, homeId, name: '', custodianAccountId: owner.id, revision: 7,
            launch: storeOpaquePresetLaunch({ contentEncryptionMode: accountMode, content: unlisted.content, recipients: unlisted.recipients }),
        } });
        const managed = await db.managedMachine.create({ data: {
            homeId, custodianAccountId: owner.id, admittedActionRequestId: `promotion-snapshot-${accountMode}`,
            admittedInput: {}, presetId, presetRevision: 4,
            launch: storeOpaquePresetLaunch({ contentEncryptionMode: accountMode, content: initial.content, recipients: initial.recipients }),
            allocation: 'may-exist', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        } });
        const input = {
            accountId: owner.id,
            resourceId,
            displayName: 'Shared token',
            kind: 'token' as const,
            encryptionMode: accountMode,
            storedContent: accountMode === 'plain'
                ? { t: 'plain' as const, v: { v: 1 as const, name: 'Shared token', kind: 'token' as const, value: 'promoted-value' } }
                : sealTestResource(resourceId, 'Shared token'),
            ...(ownerEnvelope ? { keyEnvelopes: [ownerEnvelope] } : {}),
            expectedSettingsVersion: 1,
            nextSettings,
            referenceCensus: { accountMode, profiles: { referenceGuardRevision: 'absent' as const, rows: [] } },
            profileMutations: [],
            personalSecretPromotions: [{ personalSecretId, resourceId }],
            opaquePresetRewrites: {
                presets: [{ presetId, expectedRevision: 4, replacement: { ...replacement, recipients: [...replacement.recipients] } }],
                snapshots: [{ managedId: managed.id, presetId, expectedContentEncryptionMode: accountMode,
                    expectedContent: projection.content, expectedRecipientEnvelope: projection.recipientEnvelope,
                    replacementContent: snapshotOverride.content }],
            },
        };
        expect(await inTx(tx => promoteSavedSecretResourceInTx(tx, {
            ...input, opaquePresetRewrites: undefined,
        }))).toEqual({ ok: false, error: 'references_invalid' });
        expect(await db.savedSecretResource.findUnique({ where: { id: resourceId } })).toBeNull();
        expect(await db.managedMachinePreset.findUniqueOrThrow({ where: { id: preset.id } })).toMatchObject({ revision: 4 });

        await expect(inTx(tx => promoteSavedSecretResourceInTx(tx, input))).resolves.toEqual({
            ok: true, value: { resourceId, settingsVersion: 2 },
        });
        const sourceRow = await db.managedMachinePreset.findUniqueOrThrow({ where: { id: preset.id } });
        const sourceStored = readStoredOpaquePresetLaunch(sourceRow.launch);
        expect(sourceRow.revision).toBe(5);
        expect(sourceStored).toMatchObject({ content: replacement.content, recipients: replacement.recipients });
        const rotated = ownerMaterial?.rotated;
        const sourceOpened = rotated
            ? await openManagedMachinePresetRecipientProjectionWithDataKeyV1({
                presetId, projection: projectManagedMachinePresetForRecipientV1({ ...sourceStored, recipientAccountId: owner.id }),
                openDataKey: async envelope => openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(envelope),
                    purpose: 'machine-preset', recipient: rotated.currentRecipient, kem: await loadXWingDraft11() }),
            })
            : ownerMaterial
                ? openManagedMachinePresetContentV1({ presetId, mode: 'e2ee', content: sourceStored.content, recipients: sourceStored.recipients,
                    accountId: owner.id, accountKey: ownerMaterial.classical.secretKey })
                : openManagedMachinePresetContentV1({ presetId, mode: 'plain', content: sourceStored.content });
        expect(sourceOpened?.setup?.secretRefs?.bindings).toMatchObject({
            TOKEN: { ref: formatSharedSavedSecretRefV1(resourceId), revision: 1 },
            UNRELATED: { ref: 'unrelated-personal' },
        });
        const snapshotStored = readStoredOpaquePresetLaunch((await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).launch);
        expect(snapshotStored).toMatchObject({ content: snapshotOverride.content, recipients: initial.recipients });
        const snapshotOpened = ownerMaterial
            ? openManagedMachinePresetContentV1({ presetId, mode: 'e2ee', content: snapshotStored.content, recipients: snapshotStored.recipients,
                accountId: owner.id, accountKey: ownerMaterial.classical.secretKey })
            : openManagedMachinePresetContentV1({ presetId, mode: 'plain', content: snapshotStored.content });
        expect(snapshotOpened?.setup?.secretRefs?.bindings).toMatchObject({
            TOKEN: { ref: formatSharedSavedSecretRefV1(resourceId), revision: 1 },
            UNRELATED: { ref: 'unrelated-personal' },
        });
        expect(await db.managedMachinePreset.findUniqueOrThrow({ where: { id: unlistedPresetId } })).toMatchObject({ revision: 7, launch:
            storeOpaquePresetLaunch({ contentEncryptionMode: accountMode, content: unlisted.content, recipients: unlisted.recipients }) });

        // A lost response retries the exact committed body, rather than generating a second source revision.
        await expect(inTx(tx => promoteSavedSecretResourceInTx(tx, input))).resolves.toEqual({
            ok: true, value: { resourceId, settingsVersion: 2 },
        });
        if (ownerEnvelope) {
            const encryptedDataKey = Uint8Array.from(ownerEnvelope.encryptedDataKey);
            encryptedDataKey[encryptedDataKey.length - 1] ^= 1;
            await expect(inTx(tx => promoteSavedSecretResourceInTx(tx, {
                ...input, keyEnvelopes: [{ ...ownerEnvelope, encryptedDataKey }],
            }))).resolves.toEqual({ ok: false, error: 'resource_changed' });
        }
        expect(await db.managedMachinePreset.findUniqueOrThrow({ where: { id: preset.id } })).toMatchObject({ revision: 5, launch: sourceRow.launch });
        await expect(db.savedSecretResource.count({ where: { id: resourceId } })).resolves.toBe(1);
        const account = await db.account.findUniqueOrThrow({ where: { id: owner.id }, select: { settingsVersion: true, settings: true } });
        expect(account.settingsVersion).toBe(2);
        if (accountMode === 'plain') {
            const currentContent = openPlainAccountSettingsDbValue({ accountId: owner.id, dbValue: account.settings });
            expect(currentContent).toEqual(input.nextSettings);
            expect(JSON.stringify(currentContent)).not.toContain(personalSecretId);
            expect(JSON.stringify(currentContent)).toContain(formatSharedSavedSecretRefV1(resourceId));
        } else {
            if (nextSettings.t !== 'encrypted' || !settingsMaterial || account.settings === null) {
                throw new Error('Expected committed encrypted Settings');
            }
            expect(account.settings).toBe(nextSettings.c);
            expect(openAccountScopedBlobCiphertext({
                kind: 'account_settings', material: settingsMaterial, ciphertext: account.settings,
            })?.value).toEqual(nextPlainSettings);
        }
    });

    it("server-seals a Plain resource at rest while returning its explicit Plain envelope to its owner", async () => {
        const owner = await db.account.create({
            data: { encryptionMode: "plain" },
            select: { id: true },
        });

        const created = await inTx((tx) => createSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_plain_sealed",
            displayName: "Shared token",
            kind: "token",
            encryptionMode: "plain",
            storedContent: {
                t: "plain",
                v: { v: 1, name: "Shared token", kind: "token", value: "must-not-be-readable-at-rest" },
            },
        }));
        expect(created.ok).toBe(true);

        const stored = await db.savedSecretResource.findUniqueOrThrow({
            where: { id: "resource_plain_sealed" },
            select: { storedContent: true },
        });
        expect(stored.storedContent).not.toContain("must-not-be-readable-at-rest");
        expect(JSON.parse(stored.storedContent)).toMatchObject({
            v: 1,
            storage: "server_sealed_json_v1",
        });

        const materials = await inTx((tx) => listSavedSecretResourceMaterialsForAccountInTx(tx, owner.id));
        expect(materials).toHaveLength(1);
        expect(materials[0] && "resourceId" in materials[0]).toBe(true);
        if (!materials[0] || !("resourceId" in materials[0])) throw new Error("Expected healthy material projection");
        expect(materials[0]?.storedContent).toEqual({
            t: "plain",
            v: { v: 1, name: "Shared token", kind: "token", value: "must-not-be-readable-at-rest" },
        });
    });

    it("rejects a non-canonical resource id before writing any row", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const result = await inTx((tx) => createSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: " resource_with_space",
            displayName: "Shared token",
            kind: "token",
            encryptionMode: "plain",
            storedContent: {
                t: "plain",
                v: { v: 1, name: "Shared token", kind: "token", value: "value" },
            },
        }));
        expect(result).toEqual({ ok: false, error: "invalid_resource" });
        await expect(db.savedSecretResource.count()).resolves.toBe(0);
    });

    it("rejects an unrelated Account instead of treating an existing ID as grant eligibility", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const unrelated = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });

        const result = await inTx((tx) => createSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_unrelated_account",
            displayName: "Shared token",
            kind: "token",
            encryptionMode: "plain",
            storedContent: {
                t: "plain",
                v: { v: 1, name: "Shared token", kind: "token", value: "value" },
            },
            accountGrants: [unrelated.id],
        }));

        expect(result).toEqual({ ok: false, error: "forbidden" });
        await expect(db.savedSecretResource.count()).resolves.toBe(0);
    });

    it("persists all 257 eligible Account grants without truncation", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const recipientIds = Array.from({ length: 257 }, (_, index) => `saved-secret-recipient-${index}`);
        await db.account.createMany({
            data: recipientIds.map((id) => ({ id, encryptionMode: "plain" })),
        });
        await db.userRelationship.createMany({
            data: recipientIds.map((toUserId) => ({ fromUserId: owner.id, toUserId, status: "friend" })),
        });

        const result = await inTx((tx) => createSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_complete_257_account_grants",
            displayName: "Complete audience",
            kind: "token",
            encryptionMode: "plain",
            storedContent: {
                t: "plain",
                v: { v: 1, name: "Complete audience", kind: "token", value: "secret" },
            },
            accountGrants: recipientIds,
        }));

        expect(result).toMatchObject({ ok: true });
        await expect(db.savedSecretAccountGrant.count({
            where: { resourceId: "resource_complete_257_account_grants" },
        })).resolves.toBe(257);
        await expect(db.savedSecretAccountGrant.findMany({
            where: { resourceId: "resource_complete_257_account_grants" },
            select: { accountId: true },
        })).resolves.toEqual(expect.arrayContaining(recipientIds.map((accountId) => ({ accountId }))));
    });

    it("rejects an unrelated Team and Group instead of treating membership enumeration as authority", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const unrelated = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const team = await db.team.create({ data: { name: "Unrelated team" }, select: { id: true } });
        await db.teamMembership.create({
            data: { teamId: team.id, accountId: unrelated.id, role: "owner" },
        });
        const group = await db.teamGroup.create({
            data: { teamId: team.id, name: storedPlainPrivateLabel("Unrelated group") },
            select: { id: true },
        });

        for (const audience of [{ teamGrants: [team.id] }, { groupGrants: [group.id] }]) {
            const result = await inTx((tx) => createSavedSecretResourceInTx(tx, {
                accountId: owner.id,
                resourceId: audience.teamGrants ? "resource_unrelated_team" : "resource_unrelated_group",
                displayName: "Shared token",
                kind: "token",
                encryptionMode: "plain",
                storedContent: {
                    t: "plain",
                    v: { v: 1, name: "Shared token", kind: "token", value: "value" },
                },
                ...audience,
            }));
            expect(result).toEqual({ ok: false, error: "forbidden" });
        }
        await expect(db.savedSecretResource.count()).resolves.toBe(0);
    });

    it("allows active members but denies Guests from sharing their secret with a Team or its Group", async () => {
        const member = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const guest = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const team = await db.team.create({ data: { name: "Credential audience" }, select: { id: true } });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: member.id, role: "member" },
                { teamId: team.id, accountId: guest.id, role: "guest" },
            ],
        });
        const group = await db.teamGroup.create({
            data: { teamId: team.id, name: storedPlainPrivateLabel("Credential group") },
            select: { id: true },
        });

        for (const audience of [{ teamGrants: [team.id] }, { groupGrants: [group.id] }]) {
            const guestResult = await inTx((tx) => createSavedSecretResourceInTx(tx, {
                accountId: guest.id,
                resourceId: audience.teamGrants ? "resource_guest_team" : "resource_guest_group",
                displayName: "Shared token",
                kind: "token",
                encryptionMode: "plain",
                storedContent: {
                    t: "plain",
                    v: { v: 1, name: "Shared token", kind: "token", value: "value" },
                },
                ...audience,
            }));
            expect(guestResult).toEqual({ ok: false, error: "forbidden" });

            const memberResult = await inTx((tx) => createSavedSecretResourceInTx(tx, {
                accountId: member.id,
                resourceId: audience.teamGrants ? "resource_member_team" : "resource_member_group",
                displayName: "Shared token",
                kind: "token",
                encryptionMode: "plain",
                storedContent: {
                    t: "plain",
                    v: { v: 1, name: "Shared token", kind: "token", value: "value" },
                },
                ...audience,
            }));
            expect(memberResult).toMatchObject({ ok: true });
        }

        await db.teamMembership.update({
            where: { teamId_accountId: { teamId: team.id, accountId: member.id } },
            data: { status: "suspended" },
        });
        const revokedResult = await inTx((tx) => createSavedSecretResourceInTx(tx, {
            accountId: member.id,
            resourceId: "resource_revoked_member_team",
            displayName: "Shared token",
            kind: "token",
            encryptionMode: "plain",
            storedContent: {
                t: "plain",
                v: { v: 1, name: "Shared token", kind: "token", value: "value" },
            },
            teamGrants: [team.id],
        }));
        expect(revokedResult).toEqual({ ok: false, error: "forbidden" });
    });

    it("withholds a restricted Team's shared secret from a member whose credential does not qualify", async () => {
        const custodian = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const member = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const team = await db.team.create({
            data: {
                name: "Restricted audience",
                authenticationPolicy: { v: 1, mode: "restricted", accepted: [ACCEPTED_EMAIL_PASSWORD] },
            },
            select: { id: true },
        });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: custodian.id, role: "owner" },
                { teamId: team.id, accountId: member.id, role: "member" },
            ],
        });
        await db.accountIdentity.create({
            data: { accountId: custodian.id, provider: "email", providerUserId: "owner@example.test", profile: {} },
        });
        await db.accountPasswordCredential.create({
            data: {
                accountId: custodian.id,
                credential: {
                    v: 1,
                    kind: "password_verifier",
                    kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" }, authVerifier: { v: 1, hash: await hashPasswordMaterial(new TextEncoder().encode("owner password factor")) },
                },
            },
        });
        await db.accountIdentity.create({
            data: { accountId: member.id, provider: "email", providerUserId: "member@example.test", profile: {} },
        });
        await db.accountPasswordCredential.create({
            data: {
                accountId: member.id,
                credential: {
                    v: 1,
                    kind: "password_verifier",
                    kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" }, authVerifier: { v: 1, hash: await hashPasswordMaterial(new TextEncoder().encode("member password factor")) },
                },
            },
        });

        const qualified = {
            env: { ...process.env, ...HOME_OFFERS_EMAIL_PASSWORD },
            authenticationAuthority: "present_user" as const,
            authenticationEvidence: EMAIL_PASSWORD_EVIDENCE,
        };
        const unqualified = {
            env: { ...process.env, ...HOME_OFFERS_EMAIL_PASSWORD },
            authenticationAuthority: "present_user" as const,
            authenticationEvidence: undefined,
        };

        expect(await inTx((tx) => createSavedSecretResourceInTx(tx, {
            accountId: custodian.id,
            authentication: qualified,
            resourceId: "resource_restricted_team",
            displayName: "Team token",
            kind: "token",
            encryptionMode: "plain",
            storedContent: { t: "plain", v: { v: 1, name: "Team token", kind: "token", value: "team-value" } },
            teamGrants: [team.id],
        }))).toMatchObject({ ok: true });
        expect(await inTx((tx) => createSavedSecretResourceInTx(tx, {
            accountId: custodian.id,
            authentication: qualified,
            resourceId: "resource_direct_grant",
            displayName: "Direct token",
            kind: "token",
            encryptionMode: "plain",
            storedContent: { t: "plain", v: { v: 1, name: "Direct token", kind: "token", value: "direct-value" } },
            accountGrants: [member.id],
        }))).toMatchObject({ ok: true });

        // The member is structurally an active non-guest member of the Team, but
        // presents no evidence of the accepted method.
        const withoutEvidence = await inTx((tx) => listSavedSecretResourcesForAccountInTx(tx, member.id, unqualified));
        expect(withoutEvidence.map((entry) => (entry.materialStatus === "resource_corrupt" ? null : entry.ref))).toEqual([formatSharedSavedSecretRefV1("resource_direct_grant")]);
        const materialsWithoutEvidence = await inTx((tx) =>
            listSavedSecretResourceMaterialsForAccountInTx(tx, member.id, unqualified));
        expect(materialsWithoutEvidence.map((row) => (row.entry.materialStatus === "resource_corrupt" ? null : row.entry.ref))).toEqual([formatSharedSavedSecretRefV1("resource_direct_grant")]);

        const withEvidence = await inTx((tx) => listSavedSecretResourcesForAccountInTx(tx, member.id, qualified));
        expect([...withEvidence.map((entry) => (entry.materialStatus === "resource_corrupt" ? null : entry.ref))].sort())
            .toEqual([
                formatSharedSavedSecretRefV1("resource_direct_grant"),
                formatSharedSavedSecretRefV1("resource_restricted_team"),
            ].sort());
        // An Agent on the member's own computer reads it while that computer holds the sign-in it was connected with.
        for (const [authentication, expected] of [[qualified, 2], [unqualified, 1]] as const) {
            expect(await inTx(tx => listSavedSecretResourceMaterialsForAccountInTx(tx, member.id,
                { ...authentication, authenticationAuthority: "account_automation" }))).toHaveLength(expected);
        }

        for (const [resourceId, authentication, expected] of [
            ['resource_restricted_team', unqualified, false],
            ['resource_restricted_team', qualified, true],
            ['resource_direct_grant', unqualified, true],
        ] as const) {
            expect(await inTx(tx => resourceService.validateSavedSecretResourceReferencesInTx(tx, {
                accountId: member.id, authentication, references: [formatSharedSavedSecretRefV1(resourceId)],
                savedSecretRevisions: [{ resourceId, expectedRevision: 1 }],
            }))).toBe(expected);
        }

        // The custodian's own resources never depend on the Team credential.
        const ownerView = await inTx((tx) => listSavedSecretResourcesForAccountInTx(tx, custodian.id, unqualified));
        expect([...ownerView.map((entry) => (entry.materialStatus === "resource_corrupt" ? null : entry.ref))].sort())
            .toEqual([
                formatSharedSavedSecretRefV1("resource_direct_grant"),
                formatSharedSavedSecretRefV1("resource_restricted_team"),
            ].sort());

        // A Team audience cannot be written with an unqualified credential either.
        expect(await inTx((tx) => createSavedSecretResourceInTx(tx, {
            accountId: member.id,
            authentication: unqualified,
            resourceId: "resource_member_unqualified_team",
            displayName: "Member token",
            kind: "token",
            encryptionMode: "plain",
            storedContent: { t: "plain", v: { v: 1, name: "Member token", kind: "token", value: "member-value" } },
            teamGrants: [team.id],
        }))).toEqual({ ok: false, error: "forbidden" });
    });

    it("names only the restricted arms the caller's credential actually qualified in recipient provenance", async () => {
        const custodian = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const member = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const team = await db.team.create({
            data: {
                name: "Provenance restricted",
                authenticationPolicy: { v: 1, mode: "restricted", accepted: [ACCEPTED_EMAIL_PASSWORD] },
            },
            select: { id: true },
        });
        const custodianMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: custodian.id, role: "owner" },
            select: { id: true },
        });
        const memberMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: member.id, role: "member" },
            select: { id: true },
        });
        const group = await db.teamGroup.create({
            data: { teamId: team.id, name: storedPlainPrivateLabel("Provenance group") },
            select: { id: true },
        });
        await db.teamGroupMembership.createMany({
            data: [
                { teamId: team.id, teamGroupId: group.id, teamMembershipId: custodianMembership.id },
                { teamId: team.id, teamGroupId: group.id, teamMembershipId: memberMembership.id },
            ],
        });
        for (const [accountId, address, factor] of [
            [custodian.id, "provenance-owner@example.test", "owner password factor"],
            [member.id, "provenance-member@example.test", "member password factor"],
        ] as const) {
            await db.accountIdentity.create({
                data: { accountId, provider: "email", providerUserId: address, profile: {} },
            });
            await db.accountPasswordCredential.create({
                data: {
                    accountId,
                    credential: {
                        v: 1,
                        kind: "password_verifier",
                        kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" }, authVerifier: { v: 1, hash: await hashPasswordMaterial(new TextEncoder().encode(factor)) },
                    },
                },
            });
        }

        const qualified = {
            env: { ...process.env, ...HOME_OFFERS_EMAIL_PASSWORD },
            authenticationAuthority: "present_user" as const,
            authenticationEvidence: EMAIL_PASSWORD_EVIDENCE,
        };
        const unqualified = { ...qualified, authenticationEvidence: undefined };

        expect(await inTx((tx) => createSavedSecretResourceInTx(tx, {
            accountId: custodian.id,
            authentication: qualified,
            resourceId: "resource_multi_arm",
            displayName: "Multi-arm token",
            kind: "token",
            encryptionMode: "plain",
            storedContent: { t: "plain", v: { v: 1, name: "Multi-arm token", kind: "token", value: "multi-value" } },
            accountGrants: [member.id],
            teamGrants: [team.id],
            groupGrants: [group.id],
        }))).toMatchObject({ ok: true });

        // The direct grant keeps the material authorized, so the row is still
        // listed. The Team and Group arms are exactly what the current
        // credential failed to qualify, so naming them would disclose a
        // restricted Team's identity and this resource's relationship to it.
        const [withoutEvidence] = await inTx((tx) => listSavedSecretResourcesForAccountInTx(tx, member.id, unqualified));
        if (!withoutEvidence || withoutEvidence.materialStatus === "resource_corrupt") throw new Error("expected the directly granted row");
        expect(withoutEvidence.accessSources).toEqual([{ kind: "account" }]);
        const [materialWithoutEvidence] = await inTx((tx) =>
            listSavedSecretResourceMaterialsForAccountInTx(tx, member.id, unqualified));
        if (!materialWithoutEvidence || materialWithoutEvidence.entry.materialStatus === "resource_corrupt") throw new Error("expected the directly granted material");
        expect(materialWithoutEvidence.entry.accessSources).toEqual([{ kind: "account" }]);

        const [withEvidence] = await inTx((tx) => listSavedSecretResourcesForAccountInTx(tx, member.id, qualified));
        if (!withEvidence || withEvidence.materialStatus === "resource_corrupt") throw new Error("expected the qualified row");
        expect(withEvidence.accessSources).toEqual([
            { kind: "account" },
            { kind: "team", teamId: team.id, name: "Provenance restricted" },
            {
                kind: "group",
                teamId: team.id,
                teamName: "Provenance restricted",
                groupId: group.id,
                name: {
                    kind: "available",
                    label: { content: { t: "plain", v: "Provenance group" }, recipientEnvelope: null },
                },
            },
        ]);

        // The custodian owns the resource: their audience projection is the
        // Team roster they wrote and never depends on their own credential.
        const [ownerView] = await inTx((tx) => listSavedSecretResourcesForAccountInTx(tx, custodian.id, unqualified));
        if (!ownerView || ownerView.materialStatus === "resource_corrupt") throw new Error("expected the owner row");
        expect(ownerView.accessSources).toEqual([]);
        expect(ownerView.audience).toMatchObject({
            teams: [{ kind: "team", teamId: team.id, name: "Provenance restricted" }],
            groups: [{
                kind: "group",
                teamId: team.id,
                teamName: "Provenance restricted",
                groupId: group.id,
                name: {
                    kind: "available",
                    label: { content: { t: "plain", v: "Provenance group" }, recipientEnvelope: null },
                },
            }],
        });
    });

    it("stops authorizing a shared secret and its material through an archived Group or archived Team", async () => {
        const custodian = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const member = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const restricted = await db.team.create({
            data: {
                name: "Restricted arm",
                authenticationPolicy: { v: 1, mode: "restricted", accepted: [ACCEPTED_EMAIL_PASSWORD] },
            },
            select: { id: true },
        });
        const inherited = await db.team.create({ data: { name: "Inherited arm" }, select: { id: true } });
        await db.teamMembership.createMany({
            data: [
                { teamId: restricted.id, accountId: custodian.id, role: "owner" },
                { teamId: restricted.id, accountId: member.id, role: "member" },
            ],
        });
        const custodianInherited = await db.teamMembership.create({
            data: { teamId: inherited.id, accountId: custodian.id, role: "owner" },
            select: { id: true },
        });
        const memberInherited = await db.teamMembership.create({
            data: { teamId: inherited.id, accountId: member.id, role: "member" },
            select: { id: true },
        });
        const group = await db.teamGroup.create({
            data: { teamId: inherited.id, name: storedPlainPrivateLabel("Inherited group") },
            select: { id: true },
        });
        await db.teamGroupMembership.createMany({
            data: [
                { teamId: inherited.id, teamGroupId: group.id, teamMembershipId: custodianInherited.id },
                { teamId: inherited.id, teamGroupId: group.id, teamMembershipId: memberInherited.id },
            ],
        });
        for (const [accountId, address, factor] of [
            [custodian.id, "archived-owner@example.test", "owner password factor"],
            [member.id, "archived-member@example.test", "member password factor"],
        ] as const) {
            await db.accountIdentity.create({
                data: { accountId, provider: "email", providerUserId: address, profile: {} },
            });
            await db.accountPasswordCredential.create({
                data: {
                    accountId,
                    credential: {
                        v: 1,
                        kind: "password_verifier",
                        kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" }, authVerifier: { v: 1, hash: await hashPasswordMaterial(new TextEncoder().encode(factor)) },
                    },
                },
            });
        }

        const qualified = {
            env: { ...process.env, ...HOME_OFFERS_EMAIL_PASSWORD },
            authenticationAuthority: "present_user" as const,
            authenticationEvidence: EMAIL_PASSWORD_EVIDENCE,
        };
        const unqualified = { ...qualified, authenticationEvidence: undefined };

        expect(await inTx((tx) => createSavedSecretResourceInTx(tx, {
            accountId: custodian.id,
            authentication: qualified,
            resourceId: "resource_archived_arm",
            displayName: "Archived arm token",
            kind: "token",
            encryptionMode: "plain",
            storedContent: { t: "plain", v: { v: 1, name: "Archived arm token", kind: "token", value: "archived-value" } },
            teamGrants: [restricted.id],
            groupGrants: [group.id],
        }))).toMatchObject({ ok: true });

        const listedRefs = async (authentication: typeof qualified | typeof unqualified) => {
            const [entries, materials] = await Promise.all([
                inTx((tx) => listSavedSecretResourcesForAccountInTx(tx, member.id, authentication)),
                inTx((tx) => listSavedSecretResourceMaterialsForAccountInTx(tx, member.id, authentication)),
            ]);
            return {
                catalog: entries.map((entry) => (entry.materialStatus === "resource_corrupt" ? null : entry.ref)),
                materials: materials.map((row) => (row.entry.materialStatus === "resource_corrupt" ? null : row.entry.ref)),
                referenceUsable: await inTx(tx => resourceService.validateSavedSecretResourceReferencesInTx(tx, {
                    accountId: member.id, authentication,
                    references: [formatSharedSavedSecretRefV1('resource_archived_arm')],
                    savedSecretRevisions: [{ resourceId: 'resource_archived_arm', expectedRevision: 1 }],
                })),
            };
        };

        // The unqualified member reaches the row only through the inherited-policy
        // Group; the restricted Team arm never qualifies.
        expect(await listedRefs(unqualified)).toEqual({
            catalog: [formatSharedSavedSecretRefV1("resource_archived_arm")],
            materials: [formatSharedSavedSecretRefV1("resource_archived_arm")],
            referenceUsable: true,
        });

        await db.teamGroup.update({ where: { id: group.id }, data: { archivedAt: new Date() } });
        expect(await listedRefs(unqualified)).toEqual({ catalog: [], materials: [], referenceUsable: false });

        await db.teamGroup.update({ where: { id: group.id }, data: { archivedAt: null } });
        await db.team.update({ where: { id: inherited.id }, data: { archivedAt: new Date() } });
        expect(await listedRefs(unqualified)).toEqual({ catalog: [], materials: [], referenceUsable: false });

        // A direct grant still authorizes the row while the Group arm is archived,
        // and provenance never names the archived Group.
        await db.savedSecretAccountGrant.create({
            data: {
                resourceId: "resource_archived_arm",
                accountId: member.id,
                createdByAccountId: custodian.id,
            },
        });
        const [directOnly] = await inTx((tx) => listSavedSecretResourcesForAccountInTx(tx, member.id, unqualified));
        if (!directOnly || directOnly.materialStatus === "resource_corrupt") throw new Error("expected the directly granted row");
        expect(directOnly.accessSources).toEqual([{ kind: "account" }]);
    });

    it("removes Group-granted Saved Secret access when the Account is suspended", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const member = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const team = await db.team.create({ data: { name: "Suspension audience" }, select: { id: true } });
        const ownerMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: owner.id, role: "owner" },
            select: { id: true },
        });
        const memberMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: member.id, role: "member" },
            select: { id: true },
        });
        const group = await db.teamGroup.create({
            data: { teamId: team.id, name: storedPlainPrivateLabel("Suspension group") },
            select: { id: true },
        });
        await db.teamGroupMembership.createMany({
            data: [
                { teamId: team.id, teamGroupId: group.id, teamMembershipId: ownerMembership.id },
                { teamId: team.id, teamGroupId: group.id, teamMembershipId: memberMembership.id },
            ],
        });

        await expect(inTx((tx) => createSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_suspended_group_member",
            displayName: "Suspension token",
            kind: "token",
            encryptionMode: "plain",
            storedContent: { t: "plain", v: { v: 1, name: "Suspension token", kind: "token", value: "suspension-value" } },
            groupGrants: [group.id],
        }))).resolves.toMatchObject({ ok: true });

        const listRefs = async () => {
            const [catalog, materials] = await Promise.all([
                inTx((tx) => listSavedSecretResourcesForAccountInTx(tx, member.id)),
                inTx((tx) => listSavedSecretResourceMaterialsForAccountInTx(tx, member.id)),
            ]);
            return {
                catalog: catalog.map((entry) => ('ref' in entry ? entry.ref : null)),
                materials: materials.map((entry) => ('ref' in entry.entry ? entry.entry.ref : null)),
            };
        };

        expect(await listRefs()).toEqual({
            catalog: [formatSharedSavedSecretRefV1("resource_suspended_group_member")],
            materials: [formatSharedSavedSecretRefV1("resource_suspended_group_member")],
        });

        await db.account.update({ where: { id: member.id }, data: { status: "suspended" } });
        expect(await listRefs()).toEqual({ catalog: [], materials: [] });

        await db.account.update({ where: { id: member.id }, data: { status: "active" } });
        expect(await listRefs()).toEqual({
            catalog: [formatSharedSavedSecretRefV1("resource_suspended_group_member")],
            materials: [formatSharedSavedSecretRefV1("resource_suspended_group_member")],
        });
    });

    it("replaces explicit grants under one owner-only resource revision CAS", async () => {
        const [owner, firstRecipient, secondRecipient] = await Promise.all([
            db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } }),
            db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } }),
            db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } }),
        ]);
        const team = await db.team.create({ data: { name: "Grant eligibility" }, select: { id: true } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: "owner" },
            { teamId: team.id, accountId: firstRecipient.id, role: "member" },
            { teamId: team.id, accountId: secondRecipient.id, role: "member" },
        ] });
        await inTx((tx) => createSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_grant_cas",
            displayName: "Shared token",
            kind: "token",
            encryptionMode: "plain",
            storedContent: {
                t: "plain",
                v: { v: 1, name: "Shared token", kind: "token", value: "secret" },
            },
        }));
        const added = await inTx((tx) => setSavedSecretResourceGrantsInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_grant_cas",
            expectedRevision: 1,
            accountGrants: [firstRecipient.id],
            teamGrants: [],
            groupGrants: [],
        }));
        expect(added).toEqual({ ok: true, value: { resourceId: "resource_grant_cas", revision: 2 } });
    });

    it("reads a Saved Secret with the rotated Account recipient and keeps predecessor rows available", async () => {
        const owner = await createRotatedE2eeAccount();
        const current = await inTx(tx => accountCurrentness.readCurrentAccountResourceRecipientsInTx(tx, [owner.accountId]));
        const recipient = current.get(owner.accountId)?.recipient;
        if (!recipient) throw new Error("Expected a verified rotated recipient");
        const resourceId = "rotated-saved-secret";
        const dataKey = tweetnacl.randomBytes(32);
        const storedContent = sealSavedSecretResourceStoredContentV1({ resourceId, mode: "e2ee", resourceDataKey: dataKey,
            content: { v: 1, name: "Rotated secret", kind: "token", value: "fixture-value" }, randomBytes: tweetnacl.randomBytes });
        const envelope = await sealAccountRecipientDataKey({ recipient: { kind: "other", recipient },
            purpose: "saved-secret", dataKey, randomBytes: tweetnacl.randomBytes });
        const currentEnvelope = {
            encryptedDataKey: Buffer.from(envelope.encryptedDataKey, "base64"),
            recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint,
        };
        // This is a stored-wire read test. The switch can be off after an OTHER row has been persisted.
        await db.savedSecretResource.create({ data: {
            id: resourceId, ownerAccountId: owner.accountId, displayName: "Rotated secret",
            kind: "token", encryptionMode: "e2ee", storedContent: encodeSensitiveContentForAtRestStorage({
                contentMode: "e2ee", keyPath: ["storage", "saved_secret_resource", resourceId, "v1"],
                content: storedContent, contentSchema: SavedSecretResourceStoredContentV1Schema,
            }),
            keyEnvelopes: { create: { recipientAccountId: owner.accountId, ...currentEnvelope } },
        } });
        const read = () => inTx(tx => listSavedSecretResourceMaterialsForAccountInTx(tx, owner.accountId, undefined, [resourceId]));
        await expect(read()).resolves.toMatchObject([{ entry: { materialStatus: "ready" },
            encryptedDataKey: expect.any(Uint8Array), recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint }]);
        await expect(inTx(tx => listSavedSecretResourcePageForAccountInTx(tx, { actorAccountId: owner.accountId, limit: 10 })))
            .resolves.toMatchObject({ ok: true, value: { resources: [{ materialStatus: "ready" }] } });
        await expect(inTx(tx => resourceService.readSavedSecretResourcesForAccountInTx(tx, owner.accountId, undefined, [resourceId])))
            .resolves.toMatchObject([{ materialStatus: "ready" }]);

        const where = { resourceId_recipientAccountId: { resourceId, recipientAccountId: owner.accountId } };
        const legacyFingerprint = computeContentPublicKeyFingerprint(owner.retiredContent.publicKey);
        await db.savedSecretResourceKeyEnvelope.update({ where, data: { recipientContentPublicKeyFingerprint: legacyFingerprint } });
        await expect(read()).resolves.toMatchObject([{ entry: { materialStatus: "ready" }, encryptedDataKey: new Uint8Array(currentEnvelope.encryptedDataKey) }]);
        await db.savedSecretResourceKeyEnvelope.update({ where, data: {
            encryptedDataKey: Buffer.from(sealTestDataKey(owner.retiredContent.publicKey)),
            recipientContentPublicKeyFingerprint: legacyFingerprint,
        } });
        await expect(read()).resolves.toMatchObject([{ entry: { materialStatus: "ready" }, encryptedDataKey: expect.any(Uint8Array) }]);
    });

    it("degrades a mixed E2EE audience per recipient without rejecting its Plain recipient", async () => {
        const owner = await createSavedSecretWriteRecipient(120);
        const encryptedRecipient = await createSavedSecretWriteRecipient(121);
        const plainRecipient = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        await db.userRelationship.createMany({ data: [
            { fromUserId: owner.id, toUserId: encryptedRecipient.id, status: "friend" },
            { fromUserId: owner.id, toUserId: plainRecipient.id, status: "friend" },
        ] });

        const ownerEnvelope = await owner.seal();
        const recipientEnvelope = await encryptedRecipient.seal();
        const created = await inTx((tx) => createSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_mixed_mode",
            displayName: "Shared token",
            kind: "token",
            encryptionMode: "e2ee",
            storedContent: sealTestResource("resource_mixed_mode"),
            accountGrants: [encryptedRecipient.id, plainRecipient.id],
            keyEnvelopes: [ownerEnvelope, recipientEnvelope],
        }));

        expect(created).toMatchObject({ ok: true });
        const encrypted = await inTx((tx) => listSavedSecretResourceMaterialsForAccountInTx(tx, encryptedRecipient.id));
        const plain = await inTx((tx) => listSavedSecretResourceMaterialsForAccountInTx(tx, plainRecipient.id));
        expect(encrypted[0]?.entry.materialStatus).toBe("ready");
        expect(plain[0]?.entry.materialStatus).toBe("recipient_mode_unsupported");
    });

    it("atomically adds current E2EE recipient material with the audience revision", async () => {
        const owner = await createSavedSecretWriteRecipient(120);
        const recipient = await createSavedSecretWriteRecipient(121);
        await db.userRelationship.create({
            data: { fromUserId: owner.id, toUserId: recipient.id, status: "friend" },
        });
        const ownerEnvelope = await owner.seal();
        const recipientEnvelope = await recipient.seal();
        await inTx((tx) => createSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_grant_material",
            displayName: "Shared token",
            kind: "token",
            encryptionMode: "e2ee",
            storedContent: sealTestResource("resource_grant_material"),
            keyEnvelopes: [ownerEnvelope],
        }));

        const changed = await inTx((tx) => setSavedSecretResourceGrantsInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_grant_material",
            expectedRevision: 1,
            accountGrants: [recipient.id],
            teamGrants: [],
            groupGrants: [],
            keyEnvelopes: [recipientEnvelope],
        }));

        expect(changed).toEqual({
            ok: true,
            value: { resourceId: "resource_grant_material", revision: 2 },
        });
        const material = await inTx((tx) => listSavedSecretResourceMaterialsForAccountInTx(tx, recipient.id));
        expect(material[0]).toMatchObject({
            resourceId: "resource_grant_material",
            entry: { materialStatus: "ready", revision: 2 },
            recipientContentPublicKeyFingerprint: recipientEnvelope.recipientContentPublicKeyFingerprint,
        });
    });

    it("keeps the stored recipient envelope available while the current envelope census reports it owed", async () => {
        const owner = await createSavedSecretWriteRecipient(120);
        const recipient = await createSavedSecretWriteRecipient(121);
        await db.userRelationship.create({
            data: { fromUserId: owner.id, toUserId: recipient.id, status: "friend" },
        });
        const ownerEnvelope = await owner.seal();
        const recipientEnvelope = await recipient.seal();
        await inTx((tx) => createSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_stale_envelope",
            displayName: "Shared token",
            kind: "token",
            encryptionMode: "e2ee",
            storedContent: sealTestResource("resource_stale_envelope"),
            accountGrants: [recipient.id],
            keyEnvelopes: [ownerEnvelope, recipientEnvelope],
        }));

        const current = await inTx((tx) => listSavedSecretResourceMaterialsForAccountInTx(tx, recipient.id));
        expect(current[0]?.entry.materialStatus).toBe("ready");
        const validateReference = () => inTx(tx => resourceService.validateSavedSecretResourceReferencesInTx(tx, {
            accountId: recipient.id, references: [formatSharedSavedSecretRefV1('resource_stale_envelope')],
            savedSecretRevisions: [{ resourceId: 'resource_stale_envelope', expectedRevision: 1 }],
        }));
        expect(await validateReference()).toBe(true);
        if (recipient.rotated) {
            const { DbNull } = getActivePrismaRuntime();
            await db.account.update({ where: { id: recipient.id }, data: {
                pqSigningPublicKey: null, xWingContentPublicKey: null, pqRecoveryHistoryCapsule: null,
                pqRecoveryRotationProofV1: DbNull, pqEnrollmentPredecessorInstallations: DbNull,
                pqEnrollmentIncumbentSignature: null, pqEnrollmentPossessionSignature: null,
            } });
        }
        // Replace the binding with independently verified recipient material and keep the old envelope.
        await createSavedSecretWriteRecipient(122, recipient.id);

        const stale = await inTx((tx) => listSavedSecretResourceMaterialsForAccountInTx(tx, recipient.id));
        expect(stale[0]?.entry.materialStatus).toBe(recipient.rotated ? "ready" : "preparing_encrypted_access");
        expect(await validateReference()).toBe(Boolean(recipient.rotated));
        const census = await inTx(tx => resourceService.listSavedSecretResourceEnvelopeCensusInTx(tx, {
            accountId: owner.id, resourceId: "resource_stale_envelope", limit: 10,
        }));
        expect(census).toMatchObject({ ok: true, value: { recipients: expect.arrayContaining([
            expect.objectContaining({ account: expect.objectContaining({ accountId: recipient.id }), envelopeStatus: "stale" }),
        ]) } });
    });

    it("repairs newly eligible E2EE recipient material at the exact resource revision", async () => {
        const owner = await createSavedSecretWriteRecipient(120);
        const recipient = await createSavedSecretWriteRecipient(121);
        await db.userRelationship.create({
            data: { fromUserId: owner.id, toUserId: recipient.id, status: "friend" },
        });
        const ownerEnvelope = await owner.seal();
        const recipientEnvelope = await recipient.seal();
        await inTx((tx) => createSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_envelope_repair",
            displayName: "Shared token",
            kind: "token",
            encryptionMode: "e2ee",
            storedContent: sealTestResource("resource_envelope_repair"),
            keyEnvelopes: [ownerEnvelope],
        }));
        await inTx((tx) => setSavedSecretResourceGrantsInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_envelope_repair",
            expectedRevision: 1,
            accountGrants: [recipient.id],
            teamGrants: [],
            groupGrants: [],
        }));

        const repaired = await inTx((tx) => repairSavedSecretResourceKeyEnvelopesInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_envelope_repair",
            expectedRevision: 2,
            keyEnvelopes: [recipientEnvelope],
        }));

        expect(repaired).toEqual({
            ok: true,
            value: { resourceId: "resource_envelope_repair", revision: 2 },
        });
        expect((await inTx((tx) => listSavedSecretResourceMaterialsForAccountInTx(tx, recipient.id)))[0])
            .toMatchObject({ entry: { revision: 2, materialStatus: "ready" } });
        await expect(inTx((tx) => repairSavedSecretResourceKeyEnvelopesInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_envelope_repair",
            expectedRevision: 1,
            keyEnvelopes: [],
        }))).resolves.toEqual({ ok: false, error: "resource_changed" });
    });

    it("rejects an E2EE envelope that does not match the recipient's current verified binding", async () => {
        const owner = await createSavedSecretWriteRecipient(120);

        const ownerEnvelope = await owner.seal();
        const result = await inTx((tx) => createSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_wrong_envelope_binding",
            displayName: "Shared token",
            kind: "token",
            encryptionMode: "e2ee",
            storedContent: sealTestResource("resource_wrong_envelope_binding"),
            keyEnvelopes: [{
                ...ownerEnvelope,
                recipientContentPublicKeyFingerprint: "sha256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
            }],
        }));

        expect(result).toEqual({ ok: false, error: "invalid_resource" });
        await expect(db.savedSecretResource.findUnique({
            where: { id: "resource_wrong_envelope_binding" },
        })).resolves.toBeNull();
    });

    it("isolates malformed resource content and invalid recipient bindings from healthy catalog rows", async () => {
        const owner = await createSavedSecretWriteRecipient(120);
        const recipient = await createSavedSecretWriteRecipient(121);
        await db.userRelationship.create({
            data: { fromUserId: owner.id, toUserId: recipient.id, status: "friend" },
        });
        const ownerEnvelope = await owner.seal();
        const recipientEnvelope = await recipient.seal();
        for (const resourceId of ["resource_binding_repair", "resource_healthy_sibling"]) {
            await inTx((tx) => createSavedSecretResourceInTx(tx, {
                accountId: owner.id,
                resourceId,
                displayName: resourceId,
                kind: "token",
                encryptionMode: "e2ee",
                storedContent: sealTestResource(resourceId, resourceId),
                accountGrants: [recipient.id],
                keyEnvelopes: [ownerEnvelope, recipientEnvelope],
            }));
        }
        await db.savedSecretResource.update({
            where: { id: "resource_binding_repair" },
            data: { storedContent: "malformed-at-rest-container" },
        });

        // Transparent counter of the signature-verifying owner: both list
        // projections reuse one Account read even with a corrupt neighbor.
        const verify = vi.spyOn(accountCurrentness, "deriveAccountEncryptionCurrentnessFromRow");
        try {
            const beforeBindingDamage = await inTx((tx) => listSavedSecretResourceMaterialsForAccountInTx(tx, recipient.id));
            expect(beforeBindingDamage.find((row) => row.entry.materialStatus === "resource_corrupt")?.entry)
                .toEqual({ materialStatus: "resource_corrupt", relationship: "recipient", repair: null });
            expect(beforeBindingDamage.find((row) => "resourceId" in row && row.resourceId === "resource_healthy_sibling")?.entry.materialStatus)
                .toBe("ready");
            expect(verify).toHaveBeenCalledTimes(1);
            verify.mockClear();
            const catalog = await inTx(tx => listSavedSecretResourcesForAccountInTx(tx, recipient.id));
            expect(catalog.map(row => row.materialStatus).sort()).toEqual(["ready", "resource_corrupt"]);
            expect(verify).toHaveBeenCalledTimes(1);
        } finally { verify.mockRestore(); }

        await db.account.update({
            where: { id: recipient.id },
            data: { contentPublicKeySig: null, xWingContentPublicKey: null },
        });
        const afterBindingDamage = await inTx((tx) => listSavedSecretResourceMaterialsForAccountInTx(tx, recipient.id));
        expect(afterBindingDamage.find((row) => "resourceId" in row && row.resourceId === "resource_healthy_sibling")?.entry.materialStatus)
            .toBe("update_required");
    });

    it("projects malformed retained rows as owner-repairable and recipient-safe without hiding healthy siblings", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const recipient = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        await db.userRelationship.create({
            data: { fromUserId: owner.id, toUserId: recipient.id, status: "friend" },
        });
        await inTx((tx) => createSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_healthy_next_to_corrupt",
            displayName: "Healthy sibling",
            kind: "token",
            encryptionMode: "plain",
            storedContent: {
                t: "plain",
                v: { v: 1, name: "Healthy sibling", kind: "token", value: "healthy-secret" },
            },
            accountGrants: [recipient.id],
        }));
        const malformedResourceId = " malformed-retained-id ";
        await db.savedSecretResource.create({
            data: {
                id: malformedResourceId,
                ownerAccountId: owner.id,
                displayName: "Must not leak to recipient",
                kind: "token",
                encryptionMode: "plain",
                revision: 3,
                storedContent: "malformed-at-rest-container",
                accountGrants: {
                    create: { accountId: recipient.id, createdByAccountId: owner.id },
                },
            },
        });

        const ownerRows = await inTx((tx) => listSavedSecretResourceMaterialsForAccountInTx(tx, owner.id));
        expect(ownerRows).toHaveLength(2);
        expect(ownerRows).toContainEqual(expect.objectContaining({
            entry: {
                materialStatus: "resource_corrupt",
                relationship: "owner",
                repair: {
                    kind: "delete_resource",
                    resourceId: malformedResourceId,
                    expectedRevision: 3,
                },
            },
        }));
        expect(ownerRows.some((row) => "resourceId" in row && row.resourceId === "resource_healthy_next_to_corrupt")).toBe(true);

        const recipientRows = await inTx((tx) => listSavedSecretResourceMaterialsForAccountInTx(tx, recipient.id));
        expect(recipientRows).toHaveLength(2);
        const corruptRecipientRow = recipientRows.find((row) => row.entry.materialStatus === "resource_corrupt");
        // ownerAccountId/revision are server-internal row facts for the route's single decision;
        // the material route serializes only `entry` for a corrupt row.
        expect(corruptRecipientRow).toEqual({
            ownerAccountId: owner.id,
            revision: 3,
            entry: {
                materialStatus: "resource_corrupt",
                relationship: "recipient",
                repair: null,
            },
        });
        expect(JSON.stringify(corruptRecipientRow)).not.toContain(malformedResourceId);
        expect(JSON.stringify(corruptRecipientRow)).not.toContain("Must not leak to recipient");
        expect(recipientRows.some((row) => "resourceId" in row && row.resourceId === "resource_healthy_next_to_corrupt")).toBe(true);
    });

    it("converts an owned E2EE resource to Plain in place, keeping its identity, audience and revision line", async () => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional" });
        const owner = await createSavedSecretWriteRecipient(120);
        const recipient = await createSavedSecretWriteRecipient(121);
        await db.userRelationship.create({
            data: { fromUserId: owner.id, toUserId: recipient.id, status: "friend" },
        });
        const ownerEnvelope = await owner.seal();
        const recipientEnvelope = await recipient.seal();
        await inTx((tx) => createSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_mode_to_plain",
            displayName: "Shared token",
            kind: "token",
            encryptionMode: "e2ee",
            storedContent: sealTestResource("resource_mode_to_plain"),
            accountGrants: [recipient.id],
            keyEnvelopes: [ownerEnvelope, recipientEnvelope],
        }));

        const stale = await inTx((tx) => updateSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_mode_to_plain",
            expectedRevision: 0,
            displayName: "Shared token",
            kind: "token",
            toMode: "plain",
            storedContent: {
                t: "plain",
                v: { v: 1, name: "Shared token", kind: "token", value: "secret-value" },
            },
        }));
        expect(stale).toEqual({ ok: false, error: "resource_changed" });

        const mismatched = await inTx((tx) => updateSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_mode_to_plain",
            expectedRevision: 1,
            displayName: "Shared token",
            kind: "token",
            toMode: "plain",
            storedContent: sealTestResource("resource_mode_to_plain"),
        }));
        expect(mismatched).toEqual({ ok: false, error: "invalid_resource" });

        const converted = await inTx((tx) => updateSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_mode_to_plain",
            expectedRevision: 1,
            displayName: "Shared token",
            kind: "token",
            toMode: "plain",
            storedContent: {
                t: "plain",
                v: { v: 1, name: "Shared token", kind: "token", value: "secret-value" },
            },
        }));
        expect(converted).toEqual({ ok: true, value: { resourceId: "resource_mode_to_plain", revision: 2 } });

        const row = await db.savedSecretResource.findUniqueOrThrow({
            where: { id: "resource_mode_to_plain" },
            select: {
                encryptionMode: true,
                revision: true,
                accountGrants: { select: { accountId: true } },
                keyEnvelopes: { select: { recipientAccountId: true } },
            },
        });
        expect(row.encryptionMode).toBe("plain");
        expect(row.revision).toBe(2);
        expect(row.accountGrants.map((grant) => grant.accountId)).toEqual([recipient.id]);
        expect(row.keyEnvelopes).toEqual([]);

        const material = await inTx((tx) => listSavedSecretResourceMaterialsForAccountInTx(tx, recipient.id));
        expect(material[0]).toMatchObject({
            resourceId: "resource_mode_to_plain",
            entry: { materialStatus: "ready", revision: 2, encryptionMode: "plain" },
            storedContent: {
                t: "plain",
                v: { v: 1, name: "Shared token", kind: "token", value: "secret-value" },
            },
        });
    });

    // Plan 10.08 §10.5: a conversion is "subject to Home policy". A Home whose
    // storage policy admits only one mode refuses a conversion into the other,
    // with the same mode decision Session storage already applies.
    it("refuses a conversion into a mode the Home storage policy does not allow", async () => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "required_e2ee" });
        const owner = await createSavedSecretWriteRecipient(120);
        const ownerEnvelope = await owner.seal();
        await inTx((tx) => createSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_policy_keeps_e2ee",
            displayName: "Shared token",
            kind: "token",
            encryptionMode: "e2ee",
            storedContent: sealTestResource("resource_policy_keeps_e2ee"),
            keyEnvelopes: [ownerEnvelope],
        }));

        const refused = await inTx((tx) => updateSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_policy_keeps_e2ee",
            expectedRevision: 1,
            displayName: "Shared token",
            kind: "token",
            toMode: "plain",
            storedContent: {
                t: "plain",
                v: { v: 1, name: "Shared token", kind: "token", value: "secret-value" },
            },
        }));
        expect(refused).toEqual({ ok: false, error: "forbidden" });

        const row = await db.savedSecretResource.findUniqueOrThrow({
            where: { id: "resource_policy_keeps_e2ee" },
            select: { encryptionMode: true, revision: true, keyEnvelopes: { select: { recipientAccountId: true } } },
        });
        expect(row).toEqual({
            encryptionMode: "e2ee",
            revision: 1,
            keyEnvelopes: [{ recipientAccountId: owner.id }],
        });

        // Rename and rotation in the resource's existing mode are not a
        // conversion and stay untouched by the policy.
        expect(await inTx((tx) => updateSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_policy_keeps_e2ee",
            expectedRevision: 1,
            displayName: "Shared token",
            kind: "token",
            storedContent: sealTestResource("resource_policy_keeps_e2ee"),
        }))).toEqual({ ok: true, value: { resourceId: "resource_policy_keeps_e2ee", revision: 2 } });
    });

    it("converts an owned Plain resource to E2EE with the owner envelope, and refuses one without it", async () => {
        // A Plain resource on an E2EE Account exists only when a Plain-to-E2EE switch left a shared one Plain.
        const owner = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const recipient = await createSavedSecretWriteRecipient(121);
        const plainRecipient = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        await db.userRelationship.createMany({
            data: [
                { fromUserId: owner.id, toUserId: recipient.id, status: "friend" },
                { fromUserId: owner.id, toUserId: plainRecipient.id, status: "friend" },
            ],
        });
        await inTx((tx) => createSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_mode_to_e2ee",
            displayName: "Shared token",
            kind: "token",
            encryptionMode: "plain",
            storedContent: {
                t: "plain",
                v: { v: 1, name: "Shared token", kind: "token", value: "secret-value" },
            },
            accountGrants: [recipient.id, plainRecipient.id],
        }));
        const ownerMaterial = await createSavedSecretWriteRecipient(120, owner.id);

        // A Plain recipient can hold no envelope, so naming one is refused
        // rather than silently dropped.
        const ownerEnvelope = await ownerMaterial.seal();
        const recipientEnvelope = await recipient.seal();
        expect(await inTx((tx) => updateSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_mode_to_e2ee",
            expectedRevision: 1,
            displayName: "Shared token",
            kind: "token",
            toMode: "e2ee",
            storedContent: sealTestResource("resource_mode_to_e2ee"),
            keyEnvelopes: [ownerEnvelope, { ...recipientEnvelope, recipientAccountId: plainRecipient.id }],
        }))).toEqual({ ok: false, error: "invalid_resource" });

        const withoutOwnerEnvelope = await inTx((tx) => updateSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_mode_to_e2ee",
            expectedRevision: 1,
            displayName: "Shared token",
            kind: "token",
            toMode: "e2ee",
            storedContent: sealTestResource("resource_mode_to_e2ee"),
        }));
        expect(withoutOwnerEnvelope).toEqual({ ok: false, error: "invalid_resource" });

        const converted = await inTx((tx) => updateSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_mode_to_e2ee",
            expectedRevision: 1,
            displayName: "Shared token",
            kind: "token",
            toMode: "e2ee",
            storedContent: sealTestResource("resource_mode_to_e2ee"),
            keyEnvelopes: [ownerEnvelope, recipientEnvelope],
        }));
        expect(converted).toEqual({ ok: true, value: { resourceId: "resource_mode_to_e2ee", revision: 2 } });

        const row = await db.savedSecretResource.findUniqueOrThrow({
            where: { id: "resource_mode_to_e2ee" },
            select: {
                encryptionMode: true,
                revision: true,
                accountGrants: { select: { accountId: true } },
                keyEnvelopes: { select: { recipientAccountId: true } },
            },
        });
        expect(row.encryptionMode).toBe("e2ee");
        expect(row.revision).toBe(2);
        expect(row.accountGrants.map((grant) => grant.accountId).sort())
            .toEqual([recipient.id, plainRecipient.id].sort());
        expect(row.keyEnvelopes.map((envelope) => envelope.recipientAccountId).sort())
            .toEqual([owner.id, recipient.id].sort());

        const material = await inTx((tx) => listSavedSecretResourceMaterialsForAccountInTx(tx, recipient.id));
        expect(material[0]).toMatchObject({
            resourceId: "resource_mode_to_e2ee",
            entry: { materialStatus: "ready", revision: 2, encryptionMode: "e2ee" },
        });
        // The Plain recipient keeps its grant and its own Account mode, and
        // now sees the typed mode-incompatible state instead of a value.
        const plainMaterial = await inTx((tx) => listSavedSecretResourceMaterialsForAccountInTx(tx, plainRecipient.id));
        expect(plainMaterial[0]).toMatchObject({
            resourceId: "resource_mode_to_e2ee",
            entry: { materialStatus: "recipient_mode_unsupported", revision: 2, encryptionMode: "e2ee" },
        });
        expect(JSON.stringify(plainMaterial)).not.toContain("secret-value");
        expect(await db.account.findUniqueOrThrow({ where: { id: plainRecipient.id }, select: { encryptionMode: true } }))
            .toEqual({ encryptionMode: "plain" });
    });

    it("refuses a conversion into E2EE for an owner whose Account holds no content key", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        await inTx((tx) => createSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_plain_owner",
            displayName: "Shared token",
            kind: "token",
            encryptionMode: "plain",
            storedContent: {
                t: "plain",
                v: { v: 1, name: "Shared token", kind: "token", value: "secret-value" },
            },
        }));
        expect(await inTx((tx) => updateSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_plain_owner",
            expectedRevision: 1,
            displayName: "Shared token",
            kind: "token",
            toMode: "e2ee",
            storedContent: sealTestResource("resource_plain_owner"),
            keyEnvelopes: [{
                recipientAccountId: owner.id,
                encryptedDataKey: sealTestDataKey(createE2eeAccountMaterial().contentPublicKey),
                recipientContentPublicKeyFingerprint: "fingerprint",
            }],
        }))).toEqual({ ok: false, error: "recipient_mode_unsupported" });
    });

    it("keeps refusing a mode/content mismatch and stray envelopes on an ordinary update", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        await inTx((tx) => createSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_mode_unchanged",
            displayName: "Shared token",
            kind: "token",
            encryptionMode: "plain",
            storedContent: {
                t: "plain",
                v: { v: 1, name: "Shared token", kind: "token", value: "secret-value" },
            },
        }));

        expect(await inTx((tx) => updateSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_mode_unchanged",
            expectedRevision: 1,
            displayName: "Shared token",
            kind: "token",
            storedContent: sealTestResource("resource_mode_unchanged"),
        }))).toEqual({ ok: false, error: "invalid_resource" });

        // Envelope material only ever travels with an explicit conversion; the
        // repair owner keeps every other envelope write.
        expect(await inTx((tx) => updateSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId: "resource_mode_unchanged",
            expectedRevision: 1,
            displayName: "Renamed token",
            kind: "token",
            storedContent: {
                t: "plain",
                v: { v: 1, name: "Renamed token", kind: "token", value: "secret-value" },
            },
            keyEnvelopes: [{
                recipientAccountId: owner.id,
                encryptedDataKey: sealTestDataKey(createE2eeAccountMaterial().contentPublicKey),
                recipientContentPublicKeyFingerprint: "fingerprint",
            }],
        }))).toEqual({ ok: false, error: "invalid_resource" });

        const unchanged = await db.savedSecretResource.findUniqueOrThrow({
            where: { id: "resource_mode_unchanged" },
            select: { encryptionMode: true, revision: true },
        });
        expect(unchanged).toEqual({ encryptionMode: "plain", revision: 1 });
    });
});
