import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { SessionOrganizationSnapshotRequestSchema } from "@happier-dev/protocol/sessions/organization/snapshot";

import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { hashSessionOrganizationKey } from "@/app/session/organization/hashKeys";
import {
    readSessionOrganizationPlacementInTx,
    setSessionPinsInTx,
} from "@/app/session/organization/organizationMutations";
import {
    fetchResourceSpaceMemberships,
    fetchSessionOrganizationSnapshot,
} from "@/app/session/organization/organizationQueries";
import {
    matchSessionOrganizationAccountEncryptionMigrationPostStateInTx,
    readSessionOrganizationAccountEncryptionMigrationInventoryInTx,
} from "@/app/session/organization/sessionOrganizationAccountEncryptionMigration";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";

import { readTeamLabelEnvelopeWorkInTx } from "./labelEnvelopes";
import { readTeamSummaryForActorInTx } from "./lifecycle";
import { setTeamPolicyInTx } from "./policy";
import {
    readShareEligibleAccountIdsInTx,
    resolveShareAccountSubjectsInTx,
    resolveShareSubjectWithDetailsInTx,
} from "./shareEligibility";
import {
    readGitHubAppRegistrationTeamIdsInTx,
    readTeamChangePublicationAudienceInTx,
} from "./teamChanges";
import { readTeamSummaryCountsInTx } from "./teamSummaryCounts";

async function measureMaxConcurrentTxOps<T>(
    run: () => Promise<T>,
    options?: Readonly<{ models?: ReadonlySet<string> }>,
): Promise<{ result: T; maxConcurrentTxOps: number }> {
    const inFlightByTx = new Map<string, number>();
    let maxConcurrentTxOps = 0;
    const stop = observeSqliteRequests({
        before: (req) => {
            if (req.transactionId !== undefined && (!options?.models || (req.model !== undefined && options.models.has(req.model)))) {
                const next = (inFlightByTx.get(req.transactionId) ?? 0) + 1;
                inFlightByTx.set(req.transactionId, next);
                if (next > maxConcurrentTxOps) maxConcurrentTxOps = next;
            }
        },
        after: (req) => {
            if (req.transactionId !== undefined && (!options?.models || (req.model !== undefined && options.models.has(req.model)))) {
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

describe("Wave-22 teams and session organization interactive-tx query serialization (SQLite)", () => {
    let harness: LightSqliteHarness;
    const authentication = createPresentUserSessionAccessAuthentication();

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w22-teams-org-tx-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
            env: { HAPPIER_FEATURE_TEAMS__ENABLED: "1" },
        });
    }, 600_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        await harness.resetDbTables([
            () => db.resourceSpaceMembership.deleteMany(),
            () => db.artifactGrant.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.organizationFolderAssignment.deleteMany(),
            () => db.sessionAttentionStanding.deleteMany(),
            () => db.sessionAppearance.deleteMany(),
            () => db.sessionFolderAssignment.deleteMany(),
            () => db.sessionTagAssignment.deleteMany(),
            () => db.sessionOrganizationOrderEntry.deleteMany(),
            () => db.sessionOrganizationLabel.deleteMany(),
            () => db.sessionOrganizationTag.deleteMany(),
            () => db.sessionOrganizationFolder.deleteMany(),
            () => db.sessionOrganizationCheckpoint.deleteMany(),
            () => db.sessionPin.deleteMany(),
            () => db.session.deleteMany(),
            () => db.teamIdentityConnection.deleteMany(),
            () => db.identityProviderInstance.deleteMany(),
            () => db.gitHubAppInstallation.deleteMany(),
            () => db.gitHubAppRegistration.deleteMany(),
            () => db.teamInvitation.deleteMany(),
            () => db.teamGroupMembership.deleteMany(),
            () => db.teamGroup.deleteMany(),
            () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(),
            () => db.userRelationship.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it("serializes interactive-tx queries across teamSummaryCounts, teamChanges, shareEligibility, labelEnvelopes, lifecycle, and policy", async () => {
        const owner = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
        });
        const teammate = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
        });
        const friend = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
        });
        const homeAdmin = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain", homeRole: "admin" },
        });
        await db.userRelationship.create({
            data: { fromUserId: friend.id, toUserId: owner.id, status: "friend" },
        });

        const team = await db.team.create({
            data: { name: "W22 Teams Serial" },
        });
        await db.teamMembership.create({
            data: { teamId: team.id, accountId: owner.id, role: "owner", status: "active" },
        });
        await db.teamMembership.create({
            data: { teamId: team.id, accountId: teammate.id, role: "member", status: "active" },
        });
        const activeGroup = await db.teamGroup.create({
            data: { teamId: team.id, name: storedPlainPrivateLabel("Active Group") },
        });
        await db.teamGroup.create({
            data: {
                teamId: team.id,
                name: storedPlainPrivateLabel("Archived Group"),
                archivedAt: new Date("2026-01-01T00:00:00.000Z"),
            },
        });
        await db.teamInvitation.create({
            data: {
                teamId: team.id,
                tokenHash: new Uint8Array([1, 2, 3, 4]),
                role: "member",
                historyAccess: "from_membership",
                expiresAt: new Date(Date.now() + 60_000),
            },
        });

        const registration = await db.gitHubAppRegistration.create({
            data: {
                githubHost: "https://github.com",
                githubAppId: 2201n,
                githubClientId: "w22-client",
                encryptedSecrets: Uint8Array.from([1]),
                config: {
                    v: 1,
                    secretHealth: {
                        clientSecretConfigured: false,
                        privateKeyConfigured: true,
                        webhookSecretConfigured: false,
                    },
                },
            },
        });
        const installation = await db.gitHubAppInstallation.create({
            data: {
                registrationId: registration.id,
                githubInstallationId: 2202n,
                githubOrganizationId: 2203n,
                githubOrganizationLogin: "W22Org",
                repositorySelection: "all",
            },
        });
        const provider = await db.identityProviderInstance.create({
            data: {
                kind: "github_app_identity",
                displayName: "W22 GitHub",
                config: { v: 1, kind: "github_app_identity" },
                githubAppInstallationId: installation.id,
            },
        });
        await db.teamIdentityConnection.create({
            data: {
                teamId: team.id,
                providerInstanceId: provider.id,
                externalReference: { v: 1, kind: "github_app_identity", installationId: installation.id },
                settings: { v: 1, kind: "github_app_identity", organizationLogin: "W22Org" },
            },
        });

        // 1. teamSummaryCounts.ts (3-way Promise.all -> 1)
        const summaryCounts = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            readTeamSummaryCountsInTx(tx, [team.id]),
        ));
        expect(summaryCounts.result.get(team.id)).toEqual({
            members: 2,
            suspendedMembers: 0,
            groups: 1,
            archivedGroups: 1,
            waitingInvitations: 1,
        });
        expect(summaryCounts.maxConcurrentTxOps).toBe(1);

        // 2. teamChanges.ts (2-way + 3-way Promise.all in audience; 2-way Promise.all in GitHub registration teams -> 1)
        const audience = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            readTeamChangePublicationAudienceInTx(tx, { teamIds: [team.id] }),
        ));
        expect(audience.result).toEqual([owner.id, teammate.id, homeAdmin.id].sort());
        expect(audience.maxConcurrentTxOps).toBe(1);

        const ghTeams = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            readGitHubAppRegistrationTeamIdsInTx(tx, registration.id),
        ));
        expect(ghTeams.result).toEqual([team.id]);
        expect(ghTeams.maxConcurrentTxOps).toBe(1);

        // 3. shareEligibility.ts (3-way + nested chunked + team/group detail + chunked account lookups -> 1)
        const eligibleIds = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            readShareEligibleAccountIdsInTx(tx, owner.id, {
                candidateAccountIds: [friend.id, teammate.id],
            }),
        ));
        expect(new Set(eligibleIds.result)).toEqual(new Set([friend.id, teammate.id]));
        expect(eligibleIds.maxConcurrentTxOps).toBe(1);

        const teamDetails = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            resolveShareSubjectWithDetailsInTx(tx, {
                actorAccountId: owner.id,
                resourceOwnerAccountId: owner.id,
                subject: { kind: "team", teamId: team.id },
                hasExistingGrant: false,
            }),
        ));
        expect(teamDetails.result.ok).toBe(true);
        if (teamDetails.result.ok && teamDetails.result.details.kind === "team") {
            expect(new Set(teamDetails.result.details.memberAccountIds)).toEqual(new Set([owner.id, teammate.id]));
        }
        expect(teamDetails.maxConcurrentTxOps).toBe(1);

        const groupDetails = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            resolveShareSubjectWithDetailsInTx(tx, {
                actorAccountId: owner.id,
                resourceOwnerAccountId: owner.id,
                subject: { kind: "group", teamId: team.id, groupId: activeGroup.id },
                hasExistingGrant: false,
            }),
        ));
        expect(groupDetails.result.ok).toBe(true);
        if (groupDetails.result.ok) {
            expect(groupDetails.result.details.kind).toBe("group");
        }
        expect(groupDetails.maxConcurrentTxOps).toBe(1);

        const missingAccountIds = Array.from({ length: 950 }, (_, index) => `missing-account-${index}`);
        const chunkedAccounts = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            resolveShareAccountSubjectsInTx(tx, {
                actorAccountId: owner.id,
                resourceOwnerAccountId: owner.id,
                subjectAccountIds: [friend.id, ...missingAccountIds],
                hasExistingGrant: false,
            }),
        ));
        expect(chunkedAccounts.result).toHaveLength(951);
        expect(chunkedAccounts.result[0]).toEqual({ ok: true, subject: { kind: "account", accountId: friend.id } });
        expect(chunkedAccounts.result[1]).toEqual({ ok: false, error: "subject_not_found" });
        expect(chunkedAccounts.maxConcurrentTxOps).toBe(1);

        // 4. labelEnvelopes.ts (4-way Promise.all in readStoredTeamLabelsInTx -> 1)
        const labelWork = await measureMaxConcurrentTxOps(
            () => inTx((tx) => readTeamLabelEnvelopeWorkInTx(tx, owner.id)),
            { models: new Set(["TeamGroup", "TeamCredentialResource", "TeamCredentialExternalApiKey", "MachinePool"]) },
        );
        expect(labelWork.result).toEqual({ teams: [] });
        expect(labelWork.maxConcurrentTxOps).toBe(1);

        // 5. lifecycle.ts (4-way Promise.all in projectQualifiedTeamContextsInTx -> 1)
        const summary = await measureMaxConcurrentTxOps(
            () => inTx((tx) => readTeamSummaryForActorInTx(tx, { teamId: team.id, actorAccountId: owner.id })),
            { models: new Set(["TeamGroup", "TeamInvitation", "ProjectSource", "HomeGovernancePolicy"]) },
        );
        expect(summary.result.ok).toBe(true);
        if (summary.result.ok) {
            expect(summary.result.team.id).toBe(team.id);
            expect(summary.result.team.counts).toEqual({
                members: 2,
                suspendedMembers: 0,
                groups: 1,
                archivedGroups: 1,
                waitingInvitations: 1,
            });
        }
        expect(summary.maxConcurrentTxOps).toBe(1);

        // 6. policy.ts (chunked Promise.all on >1 portable chunk + full save projection -> 1)
        const manyMissingGroups = Object.fromEntries(
            Array.from({ length: 950 }, (_, index) => [`missing-group-${index}`, {}]),
        );
        const policyMissing = await measureMaxConcurrentTxOps(
            () => inTx((tx) =>
                setTeamPolicyInTx(tx, {
                    actorAccountId: owner.id,
                    teamId: team.id,
                    managedDefaults: { team: {}, groups: manyMissingGroups },
                    env: { ...process.env, HAPPIER_FEATURE_TEAMS__ENABLED: "1" },
                }),
            ),
            { models: new Set(["TeamGroup", "TeamInvitation", "ProjectSource", "HomeGovernancePolicy"]) },
        );
        expect(policyMissing.result).toEqual({ ok: false, error: "group_not_found" });
        expect(policyMissing.maxConcurrentTxOps).toBe(1);

        const policySaved = await measureMaxConcurrentTxOps(
            () => inTx((tx) =>
                setTeamPolicyInTx(tx, {
                    actorAccountId: owner.id,
                    teamId: team.id,
                    managedDefaults: { team: {}, groups: { [activeGroup.id]: {} } },
                    env: { ...process.env, HAPPIER_FEATURE_TEAMS__ENABLED: "1" },
                }),
            ),
            { models: new Set(["TeamGroup", "TeamInvitation", "ProjectSource", "HomeGovernancePolicy"]) },
        );
        expect(policySaved.result.ok).toBe(true);
        if (policySaved.result.ok) {
            expect(policySaved.result.team.policy.managedDefaults).toEqual({
                team: {},
                groups: { [activeGroup.id]: {} },
            });
        }
        expect(policySaved.maxConcurrentTxOps).toBe(1);
    });

    it("serializes interactive-tx queries across organizationMutations, organizationQueries, and sessionOrganizationAccountEncryptionMigration", async () => {
        const owner = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
        });
        const sharer = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
        });
        const session = await db.session.create({
            data: { tag: `w22-org-session-${randomUUID()}`, accountId: owner.id, metadata: "{}" },
        });
        const folder = await db.sessionOrganizationFolder.create({
            data: {
                accountId: owner.id,
                folderKey: "work",
                folderHash: hashSessionOrganizationKey("work"),
                displayDbValue: JSON.stringify({ t: "plain", v: { name: "Work" } }),
            },
        });
        const tag = await db.sessionOrganizationTag.create({
            data: {
                accountId: owner.id,
                tagKey: "priority",
                tagHash: hashSessionOrganizationKey("priority"),
                displayDbValue: JSON.stringify({ t: "plain", v: { label: "Priority" } }),
            },
        });
        await db.sessionOrganizationLabel.create({
            data: {
                accountId: owner.id,
                labelKind: "workspace",
                scopeKey: "server-1:/repo",
                scopeHash: hashSessionOrganizationKey("server-1:/repo"),
                displayDbValue: JSON.stringify({ t: "plain", v: { label: "Repo" } }),
            },
        });
        await db.sessionFolderAssignment.create({
            data: { accountId: owner.id, sessionId: session.id, folderId: folder.id },
        });
        await db.sessionTagAssignment.create({
            data: { accountId: owner.id, sessionId: session.id, tagId: tag.id },
        });
        await db.sessionAppearance.create({
            data: {
                accountId: owner.id,
                sessionId: session.id,
                displayDbValue: JSON.stringify({ t: "plain", v: { name: "Pinned Session" } }),
            },
        });
        await db.sessionAttentionStanding.create({
            data: { accountId: owner.id, sessionId: session.id, standing: true },
        });
        await db.organizationFolderAssignment.create({
            data: {
                accountId: owner.id,
                entityKind: "workflow",
                entityId: "wf-w22-1",
                folderId: folder.id,
            },
        });

        const sharedArtifact = await db.artifact.create({
            data: {
                id: randomUUID(),
                accountId: sharer.id,
                kind: "review.v1",
                header: new Uint8Array(),
                body: new Uint8Array(),
                dataEncryptionKey: new Uint8Array(),
            },
        });
        await db.artifactGrant.create({
            data: {
                artifactId: sharedArtifact.id,
                principalKind: "account",
                accountId: owner.id,
                accessLevel: "view",
                createdByAccountId: sharer.id,
            },
        });
        await db.resourceSpaceMembership.create({
            data: {
                accountId: owner.id,
                spaceId: "space-w22",
                resourceKind: "artifact",
                resourceId: sharedArtifact.id,
            },
        });

        // 1. organizationMutations.ts: setSessionPinsInTx (2-way Promise.all -> 1)
        const pinned = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            setSessionPinsInTx(tx, {
                accountId: owner.id,
                sessionIds: [session.id],
                request: { pinned: true },
                authentication,
            }),
        ));
        expect(pinned.result).toHaveLength(1);
        expect(pinned.result[0]).toMatchObject({
            pin: { sessionId: session.id, listPinned: true, railPinned: false },
        });
        expect(pinned.maxConcurrentTxOps).toBe(1);

        // 2. organizationMutations.ts: readSessionOrganizationPlacementInTx (2-way Promise.all -> 1)
        const placement = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            readSessionOrganizationPlacementInTx(tx, {
                accountId: owner.id,
                sessionId: session.id,
            }),
        ));
        expect(placement.result).toEqual({ folderId: folder.id, tagIds: [tag.id] });
        expect(placement.maxConcurrentTxOps).toBe(1);

        // 3. organizationQueries.ts: fetchSessionOrganizationSnapshot session mode (10-way Promise.all -> 1)
        const snapshotRequest = SessionOrganizationSnapshotRequestSchema.parse({
            includeFolders: true,
            includeTags: true,
            includeLabels: true,
            includeAllFolderAssignments: true,
            includeAllTagAssignments: true,
            includeAttentionStandings: true,
            includeSessionAppearances: true,
        });
        const snapshot = await measureMaxConcurrentTxOps(() =>
            fetchSessionOrganizationSnapshot({
                accountId: owner.id,
                request: snapshotRequest,
                authentication,
            }),
        );
        expect(snapshot.result.pins.map((pin) => pin.sessionId)).toEqual([session.id]);
        expect(snapshot.result.folders.map((entry) => entry.folderId)).toEqual([folder.id]);
        expect(snapshot.result.tags.map((entry) => entry.tagId)).toEqual([tag.id]);
        expect(snapshot.result.folderAssignments).toEqual([{ sessionId: session.id, folderId: folder.id }]);
        expect(snapshot.result.tagAssignments).toEqual([{ sessionId: session.id, tagIds: [tag.id] }]);
        expect(snapshot.result.labels).toHaveLength(1);
        expect(snapshot.result.attentionStandings).toHaveLength(1);
        expect(snapshot.result.sessionAppearances).toHaveLength(1);
        expect(snapshot.maxConcurrentTxOps).toBe(1);

        // 4. organizationQueries.ts: fetchSessionOrganizationSnapshot workflow mode (3-way Promise.all -> 1)
        const workflowRequest = SessionOrganizationSnapshotRequestSchema.parse({
            entityKind: "workflow",
            includeFolders: true,
            includeAllFolderAssignments: true,
        });
        const workflowSnapshot = await measureMaxConcurrentTxOps(() =>
            fetchSessionOrganizationSnapshot({
                accountId: owner.id,
                request: workflowRequest,
                authentication,
            }),
        );
        expect(workflowSnapshot.result.folders.map((entry) => entry.folderId)).toEqual([folder.id]);
        expect(workflowSnapshot.result.entityFolderAssignments).toEqual([
            { entityKind: "workflow", entityId: "wf-w22-1", folderId: folder.id },
        ]);
        expect(workflowSnapshot.maxConcurrentTxOps).toBe(1);

        // 5. organizationQueries.ts: fetchResourceSpaceMemberships (multi-arm Promise.all -> 1)
        const spaceMemberships = await measureMaxConcurrentTxOps(() =>
            fetchResourceSpaceMemberships({
                accountId: owner.id,
                spaceId: "space-w22",
            }),
        );
        expect(spaceMemberships.result).toEqual({ resourceIds: [sharedArtifact.id] });
        expect(spaceMemberships.maxConcurrentTxOps).toBe(1);

        // 6. sessionOrganizationAccountEncryptionMigration.ts: loadDisplayInventory (5-way Promise.all -> 1)
        const inventory = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            readSessionOrganizationAccountEncryptionMigrationInventoryInTx({
                tx,
                accountId: owner.id,
            }),
        ));
        expect(inventory.result.folders.map((entry) => entry.folderId)).toEqual([folder.id]);
        expect(inventory.result.tags.map((entry) => entry.tagId)).toEqual([tag.id]);
        expect(inventory.result.labels).toHaveLength(1);
        expect(inventory.result.sessionAppearances?.map((entry) => entry.sessionId)).toEqual([session.id]);
        expect(inventory.maxConcurrentTxOps).toBe(1);

        const postState = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            matchSessionOrganizationAccountEncryptionMigrationPostStateInTx({
                tx,
                accountId: owner.id,
                toMode: "plain",
                directive: { action: "assert_empty" },
            }),
        ));
        expect(postState.result).toEqual({ status: "mismatch" });
        expect(postState.maxConcurrentTxOps).toBe(1);
    });
});
