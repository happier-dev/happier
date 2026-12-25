import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { inspectAccountSettingsForEncryptionTransitionInTx } from "@/app/accountSettings/accountEncryptionTransitionCensus";
import { matchConnectedServicesAccountEncryptionMigrationPostStateInTx } from "@/app/api/routes/connect/credentials/accountEncryptionMigration";
import { buildLinkedIdentityManagementProjectionInTx } from "@/app/auth/providers/accountLinkedIdentityManagement";
import { readAccountPrivateLabelMigrationInventoryInTx } from "@/app/encryption/accountPrivateLabelContent";
import {
    readSavedSecretAudienceRecipientAccountsInTx,
    readTeamResourceRecipientAccountsInTx,
    resolveSavedSecretAudienceAccountIdsInTx,
} from "@/app/encryption/savedSecretRecipientEnvelopeCensus";
import { resolveManagedGitHubIdentityProviderRuntimeMetadataInTx } from "@/app/integrations/github/githubManagedIdentityProvider";
import { PLUGIN_DECLARATIVE_SETTINGS_KEY_PREFIX } from "@/app/kv/accountScopedKv";
import { readMembershipSessionDataKeyEnvelopePage } from "@/app/session/encryption/membershipSessionDataKeyEnvelopeService";
import { admitTeamMemberInTx } from "@/app/teams/memberships/membershipService";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { createRotatedE2eeAccount } from "@/testkit/rotatedAccount";

async function measureMaxConcurrentTxOps<T>(
    run: () => Promise<T>,
    models?: ReadonlySet<string>,
): Promise<{ result: T; maxConcurrentTxOps: number }> {
    const inFlightByTx = new Map<string, number>();
    let maxConcurrentTxOps = 0;
    const stop = observeSqliteRequests({
        before: (req) => {
            if (req.transactionId !== undefined && (!models || (req.model !== undefined && models.has(req.model)))) {
                const next = (inFlightByTx.get(req.transactionId) ?? 0) + 1;
                inFlightByTx.set(req.transactionId, next);
                if (next > maxConcurrentTxOps) maxConcurrentTxOps = next;
            }
        },
        after: (req) => {
            if (req.transactionId !== undefined && (!models || (req.model !== undefined && models.has(req.model)))) {
                inFlightByTx.set(
                    req.transactionId,
                    Math.max(0, (inFlightByTx.get(req.transactionId) ?? 1) - 1),
                );
            }
        },
    });
    try {
        const result = await run();
        return { result, maxConcurrentTxOps };
    } finally {
        stop();
    }
}

describe("Wave-26 clean interactive-tx serialization cluster (SQLite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w26-clean-tx-serial-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
            env: {
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            },
        });
    }, 600_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        await harness.resetDbTables([
            () => db.sessionDataKeyEnvelope.deleteMany(),
            () => db.sessionGrant.deleteMany(),
            () => db.session.deleteMany(),
            () => db.connectedServiceAuthGroupMember.deleteMany(),
            () => db.connectedServiceAuthGroup.deleteMany(),
            () => db.userKVStore.deleteMany(),
            () => db.accountSettingsSnapshot.deleteMany(),
            () => db.accountApiToken.deleteMany(),
            () => db.accountHomeDirectoryEntry.deleteMany(),
            () => db.machinePool.deleteMany(),
            () => db.accountIdentity.deleteMany(),
            () => db.identityProviderInstance.deleteMany(),
            () => db.gitHubAppInstallation.deleteMany(),
            () => db.gitHubAppRegistration.deleteMany(),
            () => db.teamGroupMembership.deleteMany(),
            () => db.teamGroup.deleteMany(),
            () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it("serializes all interactive-tx queries across all 7 Wave-26 clean cluster owners with exact output parity", async () => {
        const owner = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
        });
        const member = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
        });
        const guest = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
        });
        const explicitOnly = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
        });
        const team = await db.team.create({
            data: { name: "W26 Serial Team" },
        });
        await db.teamMembership.create({
            data: { teamId: team.id, accountId: owner.id, role: "owner", status: "active" },
        });
        await db.teamMembership.create({
            data: { teamId: team.id, accountId: member.id, role: "member", status: "active" },
        });
        const guestMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: guest.id, role: "guest", status: "active" },
        });
        const group = await db.teamGroup.create({
            data: { teamId: team.id, name: storedPlainPrivateLabel("W26 Group") },
        });
        await db.teamGroupMembership.create({
            data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: guestMembership.id },
        });

        // 1. githubManagedIdentityProvider.ts (nested Promise.all in captureManagedGitHubIdentityProviderFactsInTx -> 1)
        const registration = await db.gitHubAppRegistration.create({
            data: {
                githubHost: "https://github.com",
                githubAppId: 144n,
                githubClientId: "Iv1.w26",
                config: {
                    v: 1,
                    secretHealth: {
                        clientSecretConfigured: true,
                        privateKeyConfigured: true,
                        webhookSecretConfigured: false,
                    },
                },
                encryptedSecrets: Uint8Array.from([1]),
                state: "verified",
                securityRevision: 4,
                lastVerifiedAt: new Date("2026-09-06T00:00:00.000Z"),
            },
        });
        const installation = await db.gitHubAppInstallation.create({
            data: {
                registrationId: registration.id,
                githubInstallationId: 1301n,
                githubOrganizationId: 1401n,
                githubOrganizationLogin: "W26Org",
                repositorySelection: "all",
                state: "verified",
                revision: 5,
                verifiedPermissions: { members: "read" },
                lastVerifiedAt: new Date("2026-09-06T00:00:00.000Z"),
            },
        });
        const providerRow = await db.identityProviderInstance.create({
            data: {
                kind: "github_app_identity",
                displayName: "W26 GitHub",
                enabled: true,
                securityRevision: 3,
                config: { v: 1, kind: "github_app_identity" },
                githubAppInstallationId: installation.id,
            },
        });
        const githubMetadata = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            resolveManagedGitHubIdentityProviderRuntimeMetadataInTx(tx, {
                env: {},
                context: { kind: "home" },
                provider: {
                    id: providerRow.id,
                    owner: { kind: "home" },
                    kind: "github_app_identity",
                    displayName: providerRow.displayName,
                    enabled: providerRow.enabled,
                    firstEnabledAt: providerRow.firstEnabledAt,
                    securityRevision: providerRow.securityRevision,
                    revision: providerRow.revision,
                    lastSuccessfulTest: null,
                    config: { v: 1, kind: "github_app_identity" },
                    githubAppInstallationId: providerRow.githubAppInstallationId,
                    createdByAccountId: providerRow.createdByAccountId,
                    createdAt: providerRow.createdAt,
                    updatedAt: providerRow.updatedAt,
                },
                connectionId: null,
                connectionRevision: null,
            }),
        ));
        expect(githubMetadata.result).not.toBeNull();
        expect(githubMetadata.result?.runtimeFingerprint).toContain(":3:4:5:");
        expect(githubMetadata.maxConcurrentTxOps).toBe(1);

        // 2. savedSecretRecipientEnvelopeCensus.ts (all 3 interactive-tx Promise.all sites -> 1)
        const teamRecipients = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            readTeamResourceRecipientAccountsInTx(tx, [team.id], [explicitOnly.id]),
        ));
        expect(new Set(teamRecipients.result.memberIdsByTeam.get(team.id))).toEqual(new Set([owner.id, member.id]));
        expect(new Set(teamRecipients.result.accountsById.keys())).toEqual(new Set([owner.id, member.id, explicitOnly.id]));
        expect(teamRecipients.maxConcurrentTxOps).toBe(1);

        const audienceIds = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            resolveSavedSecretAudienceAccountIdsInTx(tx, {
                ownerAccountId: owner.id,
                teamIds: [team.id],
                groupIds: [group.id],
            }),
        ));
        expect(new Set(audienceIds.result)).toEqual(new Set([owner.id, member.id, guest.id]));
        expect(audienceIds.maxConcurrentTxOps).toBe(1);

        const audienceAccounts = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            readSavedSecretAudienceRecipientAccountsInTx(tx, {
                ownerAccountId: owner.id,
                accountIds: [explicitOnly.id],
                teamIds: [team.id],
                groupIds: [group.id],
            }),
        ));
        expect(new Set(audienceAccounts.result.recipientAccountIds)).toEqual(
            new Set([owner.id, member.id, guest.id, explicitOnly.id]),
        );
        expect(audienceAccounts.result.accountsById.size).toBe(4);
        expect(audienceAccounts.maxConcurrentTxOps).toBe(1);

        // 3. accountLinkedIdentityManagement.ts (3-way Promise.all in buildLinkedIdentityManagementProjectionInTx -> 1)
        await db.accountIdentity.create({
            data: {
                accountId: owner.id,
                provider: "github",
                providerUserId: `gh-${randomUUID()}`,
                providerLogin: "w26user",
                profile: {},
            },
        });
        const linkedIdentity = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            buildLinkedIdentityManagementProjectionInTx(tx, {
                accountId: owner.id,
                env: {},
            }),
        ));
        expect(linkedIdentity.result).toHaveLength(1);
        expect(linkedIdentity.result[0]).toMatchObject({
            providerId: "github",
            canPublishProfile: true,
        });
        expect(linkedIdentity.maxConcurrentTxOps).toBe(1);

        // 4. accountPrivateLabelContent.ts (3-way Promise.all in readAccountPrivateLabelMigrationRowsInTx -> 1)
        const token = await db.accountApiToken.create({
            data: {
                accountId: owner.id,
                id: randomUUID(),
                label: "W26 Token",
                displayPrefix: "hap_w26",
                secretDigest: randomUUID(),
            },
        });
        const homeEntry = await db.accountHomeDirectoryEntry.create({
            data: {
                accountId: owner.id,
                homeServerIdentityId: randomUUID(),
                canonicalServerUrl: "https://w26-home.example.test",
                label: "W26 Home",
                connectionDescriptor: { canonicalServerUrl: "https://w26-home.example.test", revision: 1 },
            },
        });
        const pool = await db.machinePool.create({
            data: {
                accountId: owner.id,
                id: randomUUID(),
                name: "W26 Pool",
                description: "W26 Pool Description",
            },
        });
        const privateLabelInventory = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            readAccountPrivateLabelMigrationInventoryInTx(tx, owner.id),
        ));
        expect(privateLabelInventory.result.kind).toBe("available");
        if (privateLabelInventory.result.kind === "available") {
            expect(privateLabelInventory.result.inventory.items.map(item => `${item.entity}:${item.field}:${item.id}`)).toEqual([
                `account_api_token:label:${token.id}`,
                `account_directory_home:label:${homeEntry.homeServerIdentityId}`,
                `machine_pool:name:${pool.id}`,
                `machine_pool:description:${pool.id}`,
            ]);
        }
        expect(privateLabelInventory.maxConcurrentTxOps).toBe(1);

        // 5. membershipSessionDataKeyEnvelopeService.ts (2-way tx.session.count Promise.all -> 1)
        const manager = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "e2ee" },
        });
        const target = await createRotatedE2eeAccount({ seed: 19 });
        const envTeam = await db.team.create({
            data: { name: "W26 Envelope Team" },
        });
        const admitted = await inTx(async (tx) => {
            const managerAdmit = await admitTeamMemberInTx(tx, {
                teamId: envTeam.id,
                accountId: manager.id,
                role: "owner",
                historyAccess: "all_existing",
            });
            const targetAdmit = await admitTeamMemberInTx(tx, {
                teamId: envTeam.id,
                accountId: target.accountId,
                role: "member",
                historyAccess: "all_existing",
            });
            return { managerAdmit, targetAdmit };
        });
        if (!admitted.managerAdmit.ok || !admitted.targetAdmit.ok || !('membership' in admitted.targetAdmit)) {
            throw new Error("Expected W26 envelope team admission to succeed");
        }
        const { teamMembershipId } = admitted.targetAdmit.membership;
        const ownedSession = await db.session.create({
            data: {
                accountId: manager.id,
                tag: randomUUID(),
                encryptionMode: "e2ee",
                metadata: JSON.stringify({ t: "encrypted", c: "" }),
                seq: 1,
            },
        });
        await db.sessionGrant.create({
            data: {
                principalKind: "team",
                sessionId: ownedSession.id,
                teamId: envTeam.id,
                accessLevel: "view",
                effectiveAt: new Date(),
            },
        });
        // Scope to Session model so dirty-WT upstream actorContext.ts:482 (Team/TeamMembership/TeamIdentityPolicy)
        // does not mask membershipSessionDataKeyEnvelopeService.ts's own Session count serialization.
        const envelopePage = await measureMaxConcurrentTxOps(() =>
            readMembershipSessionDataKeyEnvelopePage({
                actorAccountId: manager.id,
                subject: {
                    kind: "team",
                    teamId: envTeam.id,
                    teamMembershipId,
                },
                query: { state: "action_required", limit: 10 },
                authentication: {
                    env: process.env,
                    authority: "present_user",
                    authenticationEvidence: undefined,
                },
            }),
            new Set(["Session"]),
        );
        expect(envelopePage.result.ok).toBe(true);
        if (envelopePage.result.ok) {
            expect(envelopePage.result.page.status).toBe("ready");
            if (envelopePage.result.page.status === "ready") {
                expect(envelopePage.result.page.recipientAccountId).toBe(target.accountId);
                expect(envelopePage.result.page.items).toEqual([]);
                expect(envelopePage.result.page.exceptions).toEqual({
                    callerVisibleNonTransferableSessionCount: 1,
                    callerEnvelopeRepairRequiredCount: 0,
                });
            }
        }
        expect(envelopePage.maxConcurrentTxOps).toBe(1);

        // 6. accountEncryptionTransitionCensus.ts (2-way Promise.all -> 1)
        const settingsEmpty = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            inspectAccountSettingsForEncryptionTransitionInTx(tx, owner.id),
        ));
        expect(settingsEmpty.result).toEqual({ status: "empty" });
        expect(settingsEmpty.maxConcurrentTxOps).toBe(1);

        await db.userKVStore.create({
            data: {
                accountId: owner.id,
                key: `${PLUGIN_DECLARATIVE_SETTINGS_KEY_PREFIX}w26.demo`,
                value: Uint8Array.from([1, 2, 3]),
                version: 1,
            },
        });
        await db.accountSettingsSnapshot.create({
            data: {
                accountId: owner.id,
                version: 1,
                settingsDbValue: "{}",
                encryptionMode: "plain",
                contentKind: "plain",
            },
        });
        const settingsNonEmpty = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            inspectAccountSettingsForEncryptionTransitionInTx(tx, owner.id),
        ));
        expect(settingsNonEmpty.result).toEqual({
            status: "nonempty",
            declarativeSettings: true,
            history: true,
        });
        expect(settingsNonEmpty.maxConcurrentTxOps).toBe(1);

        // 7. accountEncryptionMigration.ts (both interactive-tx Promise.all sites -> 1)
        const migrationMatched = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            matchConnectedServicesAccountEncryptionMigrationPostStateInTx({
                tx,
                accountId: owner.id,
                toMode: "plain",
                directive: { action: "clear" },
            }),
        ));
        expect(migrationMatched.result).toEqual({ status: "matched" });
        expect(migrationMatched.maxConcurrentTxOps).toBe(1);

        await db.connectedServiceAuthGroup.create({
            data: {
                accountId: owner.id,
                vendor: "anthropic",
                servicePluginId: "core",
                serviceLocalId: "anthropic",
                qualifiedServiceDigest: "svc-digest-w26",
                qualifiedGroupDigest: "grp-digest-w26",
                groupId: "default",
                policyJson: "{}",
                activeProfileId: "prof-1",
            },
        });
        const migrationMismatch = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            matchConnectedServicesAccountEncryptionMigrationPostStateInTx({
                tx,
                accountId: owner.id,
                toMode: "plain",
                directive: { action: "clear" },
            }),
        ));
        expect(migrationMismatch.result).toEqual({ status: "mismatch" });
        expect(migrationMismatch.maxConcurrentTxOps).toBe(1);
    });
});
