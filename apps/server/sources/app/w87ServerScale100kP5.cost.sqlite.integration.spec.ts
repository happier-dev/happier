import { createHash, randomUUID } from "node:crypto";
import type { Socket } from "socket.io";
import * as privacyKit from "privacy-kit";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
    decodeBase64,
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES,
} from "@happier-dev/protocol";
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from "@happier-dev/protocol/plans/happierCloudPlansCatalog";
import { deriveMessageReactionEqualityTokenV1 } from "@happier-dev/protocol/expressions/reactionEqualityV1";

import { db } from "@/storage/db";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createAuthenticatedFakeSocket } from "@/app/api/testkit/socketHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";

import { recordUsageEvent } from "@/app/usage/usageWriteService";
import { completeDirectoryProjection } from "@/app/teams/directory/directoryProjectionRepository";
import {
    canCallSessionScopedRpcMethod,
    reconfirmSessionScopedMachineAccess,
    resolveSessionScopedSocketBinding,
} from "@/app/api/socket/sessionScopedBinding";
import { expireSessionPublisherCandidates } from "@/app/presence/sessionPublisherPresence";
import { migrateDiscussionAccountEncryptionInTx } from "@/app/discussions/accountEncryptionMigration";
import {
    discussionConversionAttachmentCustody,
    discussionConversionAttachmentKey,
} from "@/app/discussions/attachmentEncryptionConversion";
import { discussionAttachmentCandidateStorageKey } from "@/app/discussions/attachmentService";
import { mutateQualifiedConnectedServiceCredential } from "@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository";
import { matchConnectedServicesAccountEncryptionMigrationPostStateInTx } from "@/app/api/routes/connect/credentials/accountEncryptionMigration";
import { previewPlanConfigImpactInTx } from "@/app/plans/planConfigImpact";

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

function countTableAll(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

function sha256Base64Url(input: string): string {
    return createHash("sha256").update(input).digest("base64url");
}

describe("W87 Pass #5 — 100K-User Server Concurrency & Storage Scale cost contracts (SQLite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w87-srv-scale-p5-",
            initAuth: true,
            initEncrypt: true,
            initFiles: false,
            env: {
                HAPPIER_SERVER_IDENTITY_ID: "srv_w87_scale_p5",
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
            },
        });
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        harness?.resetEnv();
        await harness?.resetDbTables([
            () => db.usageEventTeamCredentialGroupAttribution.deleteMany(),
            () => db.usageEvent.deleteMany(),
            () => db.sessionTeamCredentialBinding.deleteMany(),
            () => db.teamCredentialResource.deleteMany(),
            () => db.teamGroupMembershipExternalContribution.deleteMany(),
            () => db.teamGroupMembership.deleteMany(),
            () => db.teamExternalGroupBinding.deleteMany(),
            () => db.teamDirectoryGroupMember.deleteMany(),
            () => db.teamDirectoryGroup.deleteMany(),
            () => db.teamProvisionedIdentity.deleteMany(),
            () => db.teamDirectorySource.deleteMany(),
            () => db.teamIdentityConnection.deleteMany(),
            () => db.identityProviderInstance.deleteMany(),
            () => db.teamGroup.deleteMany(),
            () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(),
            () => db.discussionAttachment.deleteMany(),
            () => db.messageReaction.deleteMany(),
            () => db.discussionMessage.deleteMany(),
            () => db.discussionKeyEnvelope.deleteMany(),
            () => db.discussion.deleteMany(),
            () => db.uploadedFile.deleteMany(),
            () => db.deploymentTargetLink.deleteMany(),
            () => db.deploymentEnvironment.deleteMany(),
            () => db.projectSource.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.serviceAccountToken.deleteMany(),
            () => db.accessKey.deleteMany(),
            () => db.sessionGrant.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.session.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.simpleCache.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it("W1: copyAdmissionGroupAttributionInTx uses portable bulk conflict-ignoring insert instead of 2N serial upserts", async () => {
        const account = await db.account.create({
            data: { publicKey: `pk-w87-w1-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const team = await db.team.create({
            data: { name: `Team W1 ${randomUUID()}` },
            select: { id: true },
        });
        const resource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: account.id,
                displayName: "Res W1",
                disclosureCeiling: "brokered_only",
                sessionUsePolicy: "allow",
                sourceBindingJson: JSON.stringify({ kind: "provider", pluginId: "happier.agent.claude", localId: "claude" }),
            },
            select: { id: true },
        });
        const groupCount = 20;
        const groupIds: string[] = [];
        for (let i = 0; i < groupCount; i++) {
            const g = await db.teamGroup.create({
                data: { teamId: team.id, name: `Group ${i}` },
                select: { id: true },
            });
            groupIds.push(g.id);
        }
        const session = await db.session.create({
            data: { accountId: account.id, tag: `sess-w1-${randomUUID()}`, encryptionMode: "plain", metadata: "{}" },
            select: { id: true },
        });
        const turnId = `turn-w1-${randomUUID()}`;
        const admissionEvent = await db.usageEvent.create({
            data: {
                accountId: account.id,
                sessionId: session.id,
                turnId,
                observedAt: new Date("2026-12-10T10:00:00Z"),
                agentId: "claude",
                source: "team_credential_admission",
                scope: "session_final",
                teamCredentialResourceId: resource.id,
                teamCredentialActorAccountId: account.id,
                credentialDeliveryMode: "brokered",
                requestCount: 1,
            },
            select: { id: true },
        });
        await db.usageEventTeamCredentialGroupAttribution.createMany({
            data: groupIds.map((teamGroupId) => ({ usageEventId: admissionEvent.id, teamGroupId })),
        });

        const observedAt = new Date("2026-12-10T10:00:05Z").getTime();
        const { result, summary } = await captureSqlTelemetry(() =>
            recordUsageEvent(account.id, {
                sessionId: session.id,
                turnId,
                observedAt,
                agentId: "claude",
                modelId: "claude-sonnet-4",
                scope: "session_cumulative",
                source: "session_runtime",
                externalKey: `runtime-w1-${randomUUID()}`,
                isCumulative: true,
                tokens: { total: 1000, input: 700, output: 300, reasoning: null, cacheRead: null, cacheWrite: null },
                cost: { currency: "USD", reportedUsd: 0.01, estimatedUsd: null },
            }),
        );
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error("recordUsageEvent failed");
        const copiedRows = await db.usageEventTeamCredentialGroupAttribution.findMany({
            where: { usageEventId: result.event.id },
            select: { teamGroupId: true },
        });
        expect(copiedRows.map((r) => r.teamGroupId).sort()).toEqual([...groupIds].sort());

        const attrWrites = countTableAll(summary!, "UsageEventTeamCredentialGroupAttribution")
            - countTableVerb(summary!, "SELECT", "UsageEventTeamCredentialGroupAttribution");
        const attrSelects = countTableVerb(summary!, "SELECT", "UsageEventTeamCredentialGroupAttribution");
        expect(attrWrites).toBeLessThanOrEqual(2);
        expect(attrSelects).toBeLessThanOrEqual(2);
    });

    it("W2: directory sync group contributions batch instead of 8N serial SQL per (binding, accountId)", async () => {
        await db.homeGovernancePolicy.upsert({
            where: { id: "home" },
            create: {
                id: "home",
                teamProviderPolicy: {
                    v: 1,
                    allowedTeamProviderKinds: ["workos_sso"],
                    teamJitAllowed: false,
                    approvedGitHubEnterpriseOrigins: [],
                },
            },
            update: {},
        });
        const team = await db.team.create({ data: { name: `Dir W2 ${randomUUID()}` }, select: { id: true } });
        const provider = await db.identityProviderInstance.create({
            data: {
                ownerTeamId: team.id,
                kind: "workos_sso",
                displayName: "WorkOS W2",
                enabled: true,
                firstEnabledAt: new Date(),
                config: { v: 1, kind: "workos_sso" },
            },
            select: { id: true },
        });
        const connection = await db.teamIdentityConnection.create({
            data: {
                teamId: team.id,
                providerInstanceId: provider.id,
                enabled: true,
                externalReference: { v: 1, kind: "workos_sso", organizationId: `org_${randomUUID()}`, connectionId: null },
                settings: { v: 1, kind: "workos_sso" },
            },
            select: { id: true },
        });
        const source = await db.teamDirectorySource.create({
            data: {
                teamId: team.id,
                kind: "workos_directory",
                displayName: "Dir Source W2",
                externalSourceKey: `workos-w2:${team.id}`,
                bindingConfig: { v: 1, kind: "workos_directory", workosDirectoryId: "dir_w2" },
                teamIdentityConnectionId: connection.id,
                state: "initializing",
                activeReconcileRunId: "run-w2-2",
                activeReconcileStartedAt: new Date("2026-12-10T10:00:00Z"),
            },
            select: { id: true },
        });

        const memberCount = 15;
        const groupCount = 3;
        const accounts: Array<{ id: string; membershipId: string }> = [];
        for (let i = 0; i < memberCount; i++) {
            const acc = await db.account.create({
                data: { publicKey: `pk-w2-${i}-${randomUUID()}`, encryptionMode: "plain" },
                select: { id: true },
            });
            const mem = await db.teamMembership.create({
                data: { teamId: team.id, accountId: acc.id, role: "member", status: "active" },
                select: { id: true },
            });
            await db.teamProvisionedIdentity.create({
                data: {
                    directorySourceId: source.id,
                    teamId: team.id,
                    externalUserId: `ext-u-${i}`,
                    displayName: `User ${i}`,
                    state: "active",
                    boundAccountId: acc.id,
                    lastSeenReconcileRunId: "run-w2-2",
                },
            });
            accounts.push({ id: acc.id, membershipId: mem.id });
        }

        const groups: Array<{ groupId: string; bindingId: string; extGroupId: string }> = [];
        for (let g = 0; g < groupCount; g++) {
            const extGroupId = `ext-g-${g}`;
            const tg = await db.teamGroup.create({
                data: { teamId: team.id, name: `Dir Group ${g}` },
                select: { id: true },
            });
            await db.teamDirectoryGroup.create({
                data: {
                    directorySourceId: source.id,
                    externalGroupId: extGroupId,
                    externalDisplayName: `Dir Group ${g}`,
                    state: "active",
                    lastSeenReconcileRunId: "run-w2-2",
                },
            });
            const binding = await db.teamExternalGroupBinding.create({
                data: {
                    teamId: team.id,
                    teamGroupId: tg.id,
                    directorySourceId: source.id,
                    externalGroupId: extGroupId,
                    bindingMode: "native_target",
                },
                select: { id: true },
            });
            groups.push({ groupId: tg.id, bindingId: binding.id, extGroupId });
        }

        for (let g = 0; g < groupCount; g++) {
            const grp = groups[g]!;
            for (let i = 0; i < 5; i++) {
                const mem = accounts[i]!;
                await db.teamGroupMembership.create({
                    data: {
                        teamId: team.id,
                        teamGroupId: grp.groupId,
                        teamMembershipId: mem.membershipId,
                        nativeContribution: i === 0 && g === 0,
                    },
                });
                await db.teamGroupMembershipExternalContribution.create({
                    data: {
                        teamGroupId: grp.groupId,
                        teamMembershipId: mem.membershipId,
                        externalGroupBindingId: grp.bindingId,
                    },
                });
            }
            for (let i = 5; i < memberCount; i++) {
                await db.teamDirectoryGroupMember.create({
                    data: {
                        directorySourceId: source.id,
                        externalGroupId: grp.extGroupId,
                        externalUserId: `ext-u-${i}`,
                        lastSeenReconcileRunId: "run-w2-2",
                    },
                });
            }
        }

        const { summary } = await captureSqlTelemetry(() =>
            completeDirectoryProjection({ sourceId: source.id, reconcileRunId: "run-w2-2", observedManualSyncRequestedAt: null }),
        );

        const allGroupMemberships = await db.teamGroupMembership.findMany({ where: { teamId: team.id } });
        const allExtContribs = await db.teamGroupMembershipExternalContribution.findMany({
            where: { teamGroupId: { in: groups.map((g) => g.groupId) } },
        });
        expect(allGroupMemberships).toHaveLength(31);
        expect(allExtContribs).toHaveLength(30);
        expect(
            allGroupMemberships.find(
                (m) => m.teamGroupId === groups[0]!.groupId && m.teamMembershipId === accounts[0]!.membershipId,
            )?.nativeContribution,
        ).toBe(true);

        const groupMembershipQueries = countTableAll(summary!, "TeamGroupMembership");
        const extContribQueries = countTableAll(summary!, "TeamGroupMembershipExternalContribution");
        expect(groupMembershipQueries).toBeLessThanOrEqual(12);
        expect(extContribQueries).toBeLessThanOrEqual(10);
    });

    it("W3: reconfirmSessionScopedMachineAccess batches AccessKey reads across distinct accounts", async () => {
        const accountCount = 24;
        const entries: Array<{ accountId: string; sessionId: string; socket: Socket; revoked: boolean }> = [];
        for (let i = 0; i < accountCount; i++) {
            const account = await db.account.create({
                data: { publicKey: `pk-w3-${i}-${randomUUID()}`, encryptionMode: "plain" },
                select: { id: true },
            });
            const machine = await db.machine.create({
                data: {
                    id: `m-w3-${i}-${randomUUID()}`,
                    accountId: account.id,
                    metadata: encodePlainMachineStoredContent({
                        host: `host-${i}`,
                        platform: "linux",
                        happyCliVersion: "test",
                        homeDir: "/home/u",
                        happyHomeDir: "/home/u/.happier",
                    }),
                    daemonState: encodePlainMachineStoredContent({ status: "running" }),
                    dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                    installationId: randomUUID(),
                },
                select: { id: true },
            });
            const session = await db.session.create({
                data: { accountId: account.id, tag: `s-w3-${i}-${randomUUID()}`, encryptionMode: "plain", metadata: "{}" },
                select: { id: true },
            });
            await db.accessKey.create({
                data: { accountId: account.id, machineId: machine.id, sessionId: session.id, data: "k" },
            });
            const admitted = await resolveSessionScopedSocketBinding({
                userId: account.id,
                machineId: machine.id,
                sessionId: session.id,
            });
            if (!admitted.ok) throw new Error("admission failed");
            const socket = createAuthenticatedFakeSocket({
                data: { clientType: "session-scoped", userId: account.id, sessionScopedBinding: admitted.binding },
            }) as unknown as Socket;
            const revoked = i < 6;
            if (revoked) {
                await db.machine.update({ where: { id: machine.id }, data: { revokedAt: new Date() } });
            }
            entries.push({ accountId: account.id, sessionId: session.id, socket, revoked });
        }

        const { summary } = await captureSqlTelemetry(() =>
            reconfirmSessionScopedMachineAccess(entries.map((e) => e.socket)),
        );

        for (const entry of entries) {
            const allowed = await canCallSessionScopedRpcMethod({
                socket: entry.socket,
                accountId: entry.accountId,
                method: `${entry.sessionId}:execution.run.start`,
            });
            expect(allowed).toBe(!entry.revoked);
        }

        const accessKeySelects = countTableVerb(summary!, "SELECT", "AccessKey");
        expect(accessKeySelects).toBeLessThanOrEqual(2);
    });

    it("W4: expireSessionPublisherCandidates deduplicates shared broker custodian AccountChange writes across expired sessions", async () => {
        const custodian = await db.account.create({
            data: createSignedAccountContentBinding(),
            select: { id: true, seq: true },
        });
        const team = await db.team.create({ data: { name: `Team W4 ${randomUUID()}` }, select: { id: true } });
        const resource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: custodian.id,
                displayName: "Broker W4",
                disclosureCeiling: "brokered_only",
                sessionUsePolicy: "allow",
                sourceBindingJson: JSON.stringify({ kind: "provider", pluginId: "happier.agent.claude", localId: "claude" }),
            },
            select: { id: true },
        });
        const fence = new Date("2026-12-10T10:00:00Z");
        const sessionCount = 16;
        const candidates: Array<{ sessionId: string; observedFence: Date }> = [];
        for (let i = 0; i < sessionCount; i++) {
            const owner = await db.account.create({
                data: { publicKey: `pk-w4-${i}-${randomUUID()}`, encryptionMode: "plain" },
                select: { id: true },
            });
            const session = await db.session.create({
                data: {
                    accountId: owner.id,
                    tag: `s-w4-${i}-${randomUUID()}`,
                    encryptionMode: "plain",
                    metadata: "{}",
                    active: true,
                    lastActiveAt: fence,
                },
                select: { id: true },
            });
            await db.sessionTeamCredentialBinding.create({
                data: {
                    sessionId: session.id,
                    slotKind: "provider_model:brokered",
                    slotKey: Buffer.from(`slot-${i}`),
                    resourceId: resource.id,
                    resourceRevision: 1,
                },
            });
            candidates.push({ sessionId: session.id, observedFence: fence });
        }

        const seqBefore = (await db.account.findUniqueOrThrow({ where: { id: custodian.id }, select: { seq: true } })).seq;
        const { result, summary } = await captureSqlTelemetry(() =>
            expireSessionPublisherCandidates({ candidates }),
        );

        expect(result).toHaveLength(sessionCount);
        expect(result.every((r) => r.status === "expired")).toBe(true);
        const seqAfter = (await db.account.findUniqueOrThrow({ where: { id: custodian.id }, select: { seq: true } })).seq;
        expect(seqAfter - seqBefore).toBe(1);
        const accountUpdates = countTableVerb(summary!, "UPDATE", "Account");
        expect(accountUpdates).toBeLessThanOrEqual(sessionCount + 2);
    });

    it("W5: migrateDiscussionAccountEncryptionInTx batches discussion, message, reaction, attachment & upload updates", async () => {
        const account = await db.account.create({
            data: createSignedAccountContentBinding(),
            select: { id: true },
        });
        const plainDekB64 = ARTIFACT_PLAIN_DATA_KEY_MARKER;
        const e2eeDekBytes = Buffer.alloc(ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES, 7); e2eeDekBytes[0] = 0;
        const e2eeDekB64 = privacyKit.encodeBase64(e2eeDekBytes);
        const discussionCount = 5;
        const messagesPerDiscussion = 4;
        const reactionsPerMessage = 2;

        const directiveItems: Parameters<typeof migrateDiscussionAccountEncryptionInTx>[1]["directive"] = { items: [] };
        const preparedAttachments = new Map<string, any>();

        for (let d = 0; d < discussionCount; d++) {
            const titleE2ee = { t: "encrypted" as const, c: Buffer.from(`enc-title-${d}`).toString("base64") };
            const titlePlain = { t: "plain" as const, v: { v: 1 as const, title: `Discussion ${d}` } };
            const disc = await db.discussion.create({
                data: {
                    ownerAccountId: account.id,
                    encryptionMode: "e2ee",
                    dataEncryptionKey: e2eeDekBytes,
                    creationLocalId: `loc-d-${d}`,
                    creationEqualityEvidenceV1: { v: 1 },
                    titleContent: titleE2ee,
                    lastMessageAt: new Date("2026-12-10T10:00:00Z"),
                },
                select: { id: true },
            });
            const msgItems: NonNullable<typeof directiveItems>["items"][number]["messages"] = [];
            for (let m = 0; m < messagesPerDiscussion; m++) {
                const blobId = randomUUID();
                const uploadId = `upl-${d}-${m}`;
                const sourceKey = `disc/src/${d}/${m}`;
                const targetKey = discussionAttachmentCandidateStorageKey(blobId, uploadId);
                const sha = "a".repeat(64);
                const msgE2ee = { t: "encrypted" as const, c: Buffer.from(`enc-msg-${d}-${m}`).toString("base64") };
                const msgPlain = {
                    t: "plain" as const,
                    v: {
                        v: 1 as const,
                        parts: [
                            { t: "text" as const, text: `Message ${d}-${m}` },
                            {
                                t: "attachment" as const,
                                attachment: {
                                    kind: "file" as const,
                                    id: blobId,
                                    name: `f-${d}-${m}.txt`,
                                    file: {
                                        blobId,
                                        mime: "text/plain",
                                        sizeBytes: 12,
                                        sha256: "a".repeat(64),
                                    },
                                },
                            },
                        ],
                    },
                };
                const msg = await db.discussionMessage.create({
                    data: {
                        discussionId: disc.id,
                        localId: `loc-m-${d}-${m}`,
                        requestEqualityEvidenceV1: { v: 1 },
                        seq: m + 1,
                        authorAccountId: account.id,
                        content: msgE2ee,
                    },
                    select: { id: true },
                });
                await db.discussionAttachment.create({
                    data: {
                        blobId,
                        messageId: msg.id,
                        storageKey: sourceKey,
                        encryptionMode: "e2ee",
                        storedSizeBytes: BigInt(28),
                    },
                });
                const targetRow = {
                    blobId,
                    messageId: msg.id,
                    storageKey: targetKey,
                    storedSizeBytes: BigInt(12),
                    encryptionMode: "plain" as const,
                };
                await db.uploadedFile.create({
                    data: {
                        accountId: account.id,
                        path: targetKey,
                        reuseKey: discussionConversionAttachmentCustody(targetRow),
                    },
                });
                await db.uploadedFile.create({
                    data: {
                        accountId: account.id,
                        path: sourceKey,
                        reuseKey: `old-reuse-${d}-${m}`,
                    },
                });
                preparedAttachments.set(discussionConversionAttachmentKey(msg.id, blobId), {
                    source: {
                        messageId: msg.id,
                        blobId,
                        storageKey: sourceKey,
                        encryptionMode: "e2ee",
                        storedSizeBytes: BigInt(28),
                    },
                    sourceSizeBytes: 12,
                    expectedContentSha256: sha,
                    target: {
                        accountId: account.id,
                        candidate: true,
                        sizeBytes: 12,
                        contentSha256: sha,
                        row: targetRow,
                    },
                });
                const reactions: NonNullable<(typeof msgItems)[number]["reactions"]> = [];
                for (let r = 0; r < reactionsPerMessage; r++) {
                    const reactionValue = { kind: "unicode" as const, emoji: r === 0 ? "👍" : "🔥" };
                    const oldToken = sha256Base64Url(`e2ee-tok-${d}-${m}-${r}`);
                    const newToken = deriveMessageReactionEqualityTokenV1(
                        { targetKind: "discussion_message", targetId: msg.id, actorId: account.id },
                        reactionValue,
                        null,
                    );
                    const oldPayload = { t: "encrypted" as const, c: Buffer.from(`enc-rx-${d}-${m}-${r}`).toString("base64") };
                    const newPayload = { t: "plain" as const, v: reactionValue };
                    await db.messageReaction.create({
                        data: {
                            targetKind: "discussion_message",
                            targetId: msg.id,
                            actorId: account.id,
                            equalityToken: oldToken,
                            encryptedPayload: oldPayload,
                        },
                    });
                    reactions.push({
                        expected: {
                            targetKind: "discussion_message",
                            targetId: msg.id,
                            actorId: account.id,
                            equalityToken: oldToken,
                            encryptedPayload: oldPayload,
                        },
                        replacement: {
                            targetKind: "discussion_message",
                            targetId: msg.id,
                            actorId: account.id,
                            equalityToken: newToken,
                            encryptedPayload: newPayload,
                        },
                    });
                }
                msgItems.push({
                    id: msg.id,
                    expectedContent: msgE2ee,
                    content: msgPlain,
                    reactions,
                    attachments: [{
                        blobId,
                        expectedContentSha256: sha,
                        content: { t: "plain" as const, uploadId, contentSha256: sha },
                    }],
                });
            }
            directiveItems.items.push({
                discussionId: disc.id,
                expectedDataEncryptionKey: e2eeDekB64,
                dataEncryptionKey: plainDekB64,
                expectedTitleContent: titleE2ee,
                titleContent: titlePlain,
                recipientKeyEnvelopes: [],
                messages: msgItems,
            });
        }

        const { result, summary } = await captureSqlTelemetry(() =>
            inTx((tx) =>
                migrateDiscussionAccountEncryptionInTx(tx, {
                    accountId: account.id,
                    fromMode: "e2ee",
                    toMode: "plain",
                    directive: directiveItems,
                    preparedAttachments: preparedAttachments as unknown as Parameters<
                        typeof migrateDiscussionAccountEncryptionInTx
                    >[1]["preparedAttachments"],
                }),
            ),
        );

        expect(result).toEqual({ status: "applied" });
        const migratedDiscussions = await db.discussion.findMany({ where: { ownerAccountId: account.id } });
        expect(migratedDiscussions.every((d) => d.encryptionMode === "plain")).toBe(true);
        const migratedAttachments = await db.discussionAttachment.findMany();
        expect(migratedAttachments.every((a) => a.encryptionMode === "plain" && a.storedSizeBytes === BigInt(12))).toBe(true);
        const migratedReactions = await db.messageReaction.findMany();
        expect(migratedReactions).toHaveLength(discussionCount * messagesPerDiscussion * reactionsPerMessage);

        const discUpdates = countTableVerb(summary!, "UPDATE", "Discussion");
        const msgUpdates = countTableVerb(summary!, "UPDATE", "DiscussionMessage");
        const rxUpdates = countTableVerb(summary!, "UPDATE", "MessageReaction");
        const attUpdates = countTableVerb(summary!, "UPDATE", "DiscussionAttachment");
        const uploadUpdates = countTableVerb(summary!, "UPDATE", "UploadedFile");
        expect(discUpdates + msgUpdates + rxUpdates + attUpdates + uploadUpdates).toBeLessThanOrEqual(10);
    });

    it("W7: matchConnectedServicesAccountEncryptionMigrationPostStateInTx batches ServiceAccountToken & Account reads", async () => {
        const account = await db.account.create({
            data: { publicKey: `pk-w7-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const credCount = 16;
        const qualifiedCredentials: Array<Record<string, unknown>> = [];

        for (let i = 0; i < credCount; i++) {
            const ref = {
                service: { pluginId: "happier.plugin.w7", localId: "custom-svc" },
                accountId: `acc-${i}`,
            };
            const content = { t: "plain" as const, v: { accessToken: `tok-${i}` } };
            const configContent = { t: "plain" as const, v: { model: `model-${i}` } };
            const metadata = {
                displayName: `Account ${i}`,
                scopes: [],
            };
            const written = await mutateQualifiedConnectedServiceCredential({
                accountId: account.id,
                ref,
                authenticationModeId: "api-key",
                metadata,
                content,
                expectedCredentialRevision: null,
                initialConfiguration: {
                    expectedConfigurationRevision: null,
                    replacementContentEnvelope: configContent,
                },
            });
            expect(written.status).toBe("written");
            if (written.status !== "written") throw new Error("seed failed");
            qualifiedCredentials.push({
                ref,
                authenticationModeId: "api-key",
                expectedCredentialRevision: "csr_" + "a".repeat(32),
                expectedConfigurationRevision: "cscr_" + "b".repeat(32),
                replacementCredentialContentEnvelope: content,
                replacementConfigurationContentEnvelope: configContent,
                metadata,
            });
        }

        const { result, summary } = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) =>
                matchConnectedServicesAccountEncryptionMigrationPostStateInTx({
                    tx,
                    accountId: account.id,
                    toMode: "plain",
                    directive: {
                        action: "migrate",
                        credentials: [],
                        qualifiedCredentials,
                    },
                }),
            ),
        );

        expect(result).toEqual({ status: "matched" });
        const tokenSelects = countTableVerb(summary!, "SELECT", "ServiceAccountToken");
        const accountSelects = countTableVerb(summary!, "SELECT", "Account");
        expect(tokenSelects).toBeLessThanOrEqual(4);
        expect(accountSelects).toBeLessThanOrEqual(2);
    });

    it("W8: previewPlanConfigImpactInTx fuses multi-plan evaluation into one Account scan without Promise.all in tx", async () => {
        const tiers = HAPPIER_CLOUD_PLANS_CONFIG_V1.plans.map((p) => p.id);
        for (let i = 0; i < 18; i++) {
            const tier = tiers[i % tiers.length]!;
            await db.account.create({
                data: {
                    publicKey: `pk-w8-${i}-${randomUUID()}`,
                    plan: tier === "free" ? null : tier,
                    planSource: tier === "free" ? null : "polar",
                },
            });
        }
        const config = { ...HAPPIER_CLOUD_PLANS_CONFIG_V1, graceDays: 7 };
        const candidate = {
            ...config,
            graceDays: 14,
            plans: config.plans.map((plan) => ({
                ...plan,
                limits: { ...plan.limits, sessionRetentionDays: (plan.limits.sessionRetentionDays ?? 30) + 10 },
            })),
        };
        const now = new Date("2026-12-10T12:00:00Z");
        const { result, summary } = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) =>
                previewPlanConfigImpactInTx(tx, {
                    env: { HAPPIER_PLANS__CONFIG: JSON.stringify(config) },
                    candidate,
                    now,
                }),
            ),
        );

        expect(result.status).toBe("ok");
        if (result.status !== "ok") throw new Error("impact preview failed");
        expect(result.affectedAccounts).toBe(18);
        expect(result.plans).toHaveLength(tiers.length);
        const accountSelects = countTableVerb(summary!, "SELECT", "Account");
        expect(accountSelects).toBeLessThanOrEqual(4);
    });
});
