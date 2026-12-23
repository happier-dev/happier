import { randomUUID } from "node:crypto";
import tweetnacl from "tweetnacl";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
    sealEncryptedDataKeyEnvelopeV1,
    signAccountContentKeyBindingV1,
} from "@happier-dev/protocol";
import {
    encodeTeamGroupsCursorV1,
    teamGroupsQueryKeyV1,
} from "@happier-dev/protocol/teams";
import { normalizePluginAccountCollectionContractV1 } from "@happier-dev/protocol/plugins/data/collectionsV1";
import { SESSION_METADATA_LAYOUT_VERSION_V1 } from "@happier-dev/protocol/sessions";
import { SESSION_FOLLOW_RULE_ACCOUNT_PREFIX_V1 } from "@happier-dev/protocol/sessions/follow/sessionFollowRuleV1";
import {
    encodeSessionTeamCredentialSlotKeyV1,
    type SessionTeamCredentialBindingIntentListV1,
} from "@happier-dev/protocol/teams/credentials/sessionBindingIntentV1";

import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { preparePluginCollectionRelationReplacementInTx } from "@/app/plugins/data/collections/mutation";
import { setSessionAttentionStandingsInTx } from "@/app/session/organization/organizationMutations";
import { updateSessionMetadataEnvelopeTupleInTx } from "@/app/session/sessionWriteService";
import { loadSessionRuleReadBoundariesInTx } from "@/app/session/personal/readState";
import { resolveOAuthSecurityBinding } from "@/app/api/routes/connect/oauthExternal/oauthSecurityBinding";
import { resolveTeamAdmissionStartBinding } from "@/app/api/routes/connect/oauthExternal/teamAdmissionStartBinding";
import { refreshTeamCredentialUsageCountersInTx } from "@/app/teams/credentials/teamCredentialUsageCounters";
import { listTeamGroupsBatchForActorInTx } from "@/app/teams/groups/groupService";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { registerSessionDataKeyEnvelopeRoutes } from "@/app/api/routes/session/registerSessionDataKeyEnvelopeRoutes";
import { publishSessionRecipientReadinessWake } from "@/app/session/encryption/sessionDataKeyEnvelopeService";
import { admitTeamMemberInTx } from "@/app/teams/memberships/membershipService";
import { db } from "@/storage/db";
import * as inTxModule from "@/storage/inTx";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { toPrismaSessionMessageStoredContent } from "@/storage/sessionMessageContent";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import {
    storedPlainPrivateLabel,
} from "@/testkit/privateLabelFixture";
import { createRotatedE2eeAccount } from "@/testkit/rotatedAccount";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";

type SqlSummary = NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>;

function countTableVerb(summary: SqlSummary, verb: string, table: string): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

async function createE2eeAccount() {
    const signing = tweetnacl.sign.keyPair();
    const content = tweetnacl.box.keyPair();
    const account = await db.account.create({
        data: {
            encryptionMode: "e2ee",
            publicKey: Buffer.from(signing.publicKey).toString("hex"),
            contentPublicKey: new Uint8Array(content.publicKey),
            contentPublicKeySig: signAccountContentKeyBindingV1({
                accountSigningSecretKey: signing.secretKey,
                contentPublicKey: content.publicKey,
            }),
        },
    });
    return { account, signing, content };
}

describe("W88-SERVER-CONCURRENCY-100K-DEEP-P6 SQLite Cost Contracts", () => {
    let harness: LightSqliteHarness;
    const auth = createPresentUserSessionAccessAuthentication();

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_FEATURE_SHARING_SESSION__ENABLED", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w88-srv-100k-p6-",
            initAuth: false,
            env: {
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
                HAPPIER_FEATURE_SHARING_SESSION__ENABLED: "1",
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
            },
        });
    }, 300_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    beforeEach(async () => {
        await db.simpleCache.deleteMany({ where: { key: { startsWith: "server.session-message-content-bytes." } } });
    });

    it("W3: preparePluginCollectionRelationReplacementInTx batches 24 session+message host relation edges", async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const sessions: string[] = [];
        const messages: string[] = [];
        for (let i = 0; i < 12; i++) {
            const s = await db.session.create({
                data: { accountId: owner.id, tag: `w3-${i}-${randomUUID()}`, encryptionMode: "plain", metadata: "{}" },
                select: { id: true },
            });
            sessions.push(s.id);
            const m = await db.sessionMessage.create({
                data: {
                    sessionId: s.id,
                    seq: 1,
                    localId: `w3-m-${i}-${randomUUID()}`,
                    content: toPrismaSessionMessageStoredContent({ t: "plain", v: { role: "user", text: "hi" } }),
                },
                select: { id: true },
            });
            messages.push(m.id);
        }

        const contract = normalizePluginAccountCollectionContractV1({
            pluginId: "w88.test",
            contribution: {
                id: "links",
                schemaVersion: 1,
                rowIdField: "id",
                schema: {
                    type: "object",
                    properties: {
                        id: { type: "string" },
                        sessionRef: { type: "string" },
                        messageRef: { type: "string" },
                    },
                    required: ["id"],
                    additionalProperties: false,
                },
                serverReadable: ["id", "sessionRef", "messageRef"],
                indexes: [],
                uiQueries: [],
                migrations: [],
                identityFields: [],
                relations: [
                    { id: "relSession", field: "sessionRef", kind: "host", hostKind: "session" },
                    { id: "relMessage", field: "messageRef", kind: "host", hostKind: "message" },
                ],
            },
        });

        const changes = sessions.map((sessionId, idx) => ({
            rowDbId: `rowdb-${idx}`,
            rowId: `row-${idx}`,
            revision: 1,
            projection: { id: `row-${idx}`, sessionRef: sessionId, messageRef: messages[idx]! },
        }));

        const { result: prepared, summary } = await captureSqlTelemetry(() =>
            inTx((tx) =>
                preparePluginCollectionRelationReplacementInTx({
                    tx,
                    accountId: owner.id,
                    contract,
                    changes,
                    maximumBatchRows: 100,
                    authentication: auth,
                }),
            ),
        );

        expect(prepared.edges.length).toBe(24);
        const sessionSelects = countTableVerb(summary!, "SELECT", "Session");
        const messageSelects = countTableVerb(summary!, "SELECT", "SessionMessage");
        expect(sessionSelects, `W3 Session SELECTs=${sessionSelects}`).toBeLessThanOrEqual(2);
        expect(messageSelects, `W3 SessionMessage SELECTs=${messageSelects} total=${summary!.sqlCount}`).toBeLessThanOrEqual(2);

        // Fail-closed check: foreign target still rejects
        const outsider = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const foreignSession = await db.session.create({
            data: { accountId: outsider.id, tag: `w3-foreign-${randomUUID()}`, encryptionMode: "plain", metadata: "{}" },
            select: { id: true },
        });
        await expect(
            inTx((tx) =>
                preparePluginCollectionRelationReplacementInTx({
                    tx,
                    accountId: owner.id,
                    contract,
                    changes: [{ rowDbId: "rowdb-bad", rowId: "row-bad", revision: 1, projection: { id: "row-bad", sessionRef: foreignSession.id, messageRef: null } }],
                    maximumBatchRows: 100,
                    authentication: auth,
                }),
            ),
        ).rejects.toThrow(/collection_relation_unavailable/);
    });

    it("W4: setSessionAttentionStandingsInTx batches mark-read across 20 unread sessions", async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const sessionIds: string[] = [];
        for (let i = 0; i < 20; i++) {
            const s = await db.session.create({
                data: {
                    accountId: owner.id,
                    tag: `w4-${i}-${randomUUID()}`,
                    encryptionMode: "plain",
                    metadata: "{}",
                    seq: 10,
                },
                select: { id: true },
            });
            sessionIds.push(s.id);
        }
        await db.accountSessionReadState.createMany({
            data: sessionIds.map((sessionId) => ({
                accountId: owner.id,
                sessionId,
                lastViewedSessionSeq: 3,
                unreadSince: new Date("2026-12-01T00:00:00.000Z"),
            })),
        });

        const remindAt = Date.now() + 3_600_000;
        const { result: results, summary } = await captureSqlTelemetry(() =>
            inTx((tx) =>
                setSessionAttentionStandingsInTx(tx, {
                    accountId: owner.id,
                    sessionIds,
                    request: { remindAt },
                    authentication: auth,
                }),
            ),
        );

        expect(results).toHaveLength(20);
        expect(results.every((r) => !("error" in r))).toBe(true);
        const readStates = await db.accountSessionReadState.findMany({
            where: { accountId: owner.id, sessionId: { in: sessionIds } },
            select: { sessionId: true, lastViewedSessionSeq: true, unreadSince: true },
        });
        expect(readStates).toHaveLength(20);
        expect(readStates.every((rs) => rs.lastViewedSessionSeq === 10 && rs.unreadSince === null)).toBe(true);

        const readStateUpdates = countTableVerb(summary!, "UPDATE", "AccountSessionReadState");
        const sessionSelects = countTableVerb(summary!, "SELECT", "Session");
        expect(readStateUpdates, `W4 AccountSessionReadState UPDATEs=${readStateUpdates}`).toBeLessThanOrEqual(2);
        expect(sessionSelects, `W4 Session SELECTs=${sessionSelects} total=${summary!.sqlCount}`).toBeLessThanOrEqual(3);
    });

    it("W5: updateSessionMetadataEnvelopeTupleInTx retry batches 12 team credential binding currency checks", async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: `W5 Team ${randomUUID()}` } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        const ownerMetaObj = { t: "plain" as const, v: { v: 1 as const } };
        const metadataJson = JSON.stringify({ v: 1 });
        const ownerMetadataJson = JSON.stringify(ownerMetaObj);
        const agentStateJson = null;
        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: `w5-${randomUUID()}`,
                encryptionMode: "plain",
                metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
                metadataVersion: 2,
                metadata: metadataJson,
                ownerMetadata: ownerMetadataJson,
                agentStateVersion: 1,
                agentState: agentStateJson,
            },
        });
        const resource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: owner.id,
                displayName: storedPlainPrivateLabel("W5 Cred"),
                disclosureCeiling: "brokered_only",
                sessionUsePolicy: "personal_allowed",
                revision: 3,
                sourceBindingJson: JSON.stringify({
                    v: 1,
                    kind: "provider_connection",
                    connectionId: "conn-w5",
                    connectionSecurityFingerprint: "connection-security:v1:conn-w5",
                    credentialSlotId: "apiKey",
                }),
            },
        });

        const intents: SessionTeamCredentialBindingIntentListV1 = [];
        const bindingRows = [];
        for (let i = 0; i < 12; i++) {
            const slot = {
                kind: "connected_service_purpose" as const,
                purpose: { consumer: { pluginId: "w88.test", localId: "main" }, purpose: `p-${i}` },
            };
            if (i < 6) {
                intents.push({
                    v: 1,
                    slot,
                    resourceId: resource.id,
                    expectedResourceRevision: 3,
                    deliveryMode: "brokered",
                });
                bindingRows.push({
                    sessionId: session.id,
                    slotKind: "connected_service_purpose:brokered",
                    slotKey: Buffer.from(encodeSessionTeamCredentialSlotKeyV1(slot)),
                    resourceId: resource.id,
                    resourceRevision: 3,
                });
            } else {
                intents.push({
                    v: 1,
                    slot,
                    resourceId: null,
                });
            }
        }
        await db.sessionTeamCredentialBinding.createMany({ data: bindingRows });

        const { result, summary } = await captureSqlTelemetry(() =>
            inTx((tx) =>
                updateSessionMetadataEnvelopeTupleInTx(tx, {
                    mode: "owner_team_credential_binding",
                    operation: "session.connected_service.switch",
                    actorUserId: owner.id,
                    sessionId: session.id,
                    authentication: auth,
                    metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
                    sharedMetadata: { expectedVersion: 1, ciphertext: metadataJson },
                    expectedOwnerMetadata: ownerMetaObj,
                    ownerMetadata: ownerMetaObj,
                    agentState: { expectedVersion: 1, ciphertext: agentStateJson },
                    teamCredentialBindings: intents,
                }),
            ),
        );

        expect(result.ok, `W5 result=${JSON.stringify(result)}`).toBe(true);
        const bindingSelects = countTableVerb(summary!, "SELECT", "SessionTeamCredentialBinding");
        expect(bindingSelects, `W5 SessionTeamCredentialBinding SELECTs=${bindingSelects} total=${summary!.sqlCount}`).toBeLessThanOrEqual(2);
    });

    it("W6: loadSessionRuleReadBoundariesInTx collapses 12 distinct rule inception cutoffs into <= 2 SessionMessage SELECTs", async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const sessionIds: string[] = [];
        const baseMs = Date.parse("2026-12-01T00:00:00.000Z");
        for (let s = 0; s < 6; s++) {
            const sess = await db.session.create({
                data: { accountId: owner.id, tag: `w6-${s}-${randomUUID()}`, encryptionMode: "plain", metadata: "{}", seq: 20 },
                select: { id: true },
            });
            sessionIds.push(sess.id);
            await db.sessionMessage.createMany({
                data: Array.from({ length: 15 }, (_, m) => ({
                    sessionId: sess.id,
                    seq: m + 1,
                    localId: `w6-${s}-${m}-${randomUUID()}`,
                    content: toPrismaSessionMessageStoredContent({ t: "plain", v: { role: "user", text: "m" } }),
                    createdAt: new Date(baseMs + (m + 1) * 60_000),
                })),
            });
        }

        const ruleRows = {
            status: "listed" as const,
            rows: Array.from({ length: 12 }, (_, r) => ({
                physicalKey: `${SESSION_FOLLOW_RULE_ACCOUNT_PREFIX_V1}rule-${r}`,
                envelope: {
                    v: 1 as const,
                    version: 1,
                    receiver: { kind: "account" as const },
                    inception: { createdAt: baseMs + (r + 2) * 60_000 + 30_000 },
                },
            })),
        };

        const { result: boundaries, summary } = await captureSqlTelemetry(() =>
            inTx((tx) =>
                loadSessionRuleReadBoundariesInTx(tx, {
                    accountId: owner.id,
                    authentication: auth,
                    sessionIds,
                    ruleRows: ruleRows as any,
                }),
            ),
        );

        expect(boundaries.size).toBe(6);
        for (const sid of sessionIds) {
            const list = boundaries.get(sid)!;
            expect(list).toHaveLength(12);
            const byId = new Map(list.map((entry) => [entry.ruleId, entry.beforeInceptionSeq]));
            for (let r = 0; r < 12; r++) {
                expect(byId.get(`rule-${r}`)).toBe(r + 2);
            }
        }
        const msgSelects = countTableVerb(summary!, "SELECT", "SessionMessage");
        expect(msgSelects, `W6 SessionMessage SELECTs=${msgSelects} total=${summary!.sqlCount}`).toBeLessThanOrEqual(2);
    });

    it("W7: pure-read OAuth/admission helpers use inReadSnapshot instead of write-mode inTx", async () => {
        const team = await db.team.create({ data: { name: `W7 Team ${randomUUID()}`, admissionMode: "invite_only" } });
        const inTxSpy = vi.spyOn(inTxModule, "inTx");
        const snapSpy = vi.spyOn(inTxModule, "inReadSnapshot");
        try {
            await resolveOAuthSecurityBinding({
                env: process.env,
                providerId: "github",
                binding: undefined,
                purpose: null,
                stage: "oauth_start",
            });
            await resolveTeamAdmissionStartBinding({
                teamId: team.id,
                providerId: "github",
                origin: "home",
                invitationToken: "nonexistent-token",
            });
            expect(inTxSpy, `W7 write-mode inTx calls=${inTxSpy.mock.calls.length}`).not.toHaveBeenCalled();
            expect(snapSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
        } finally {
            inTxSpy.mockRestore();
            snapSpy.mockRestore();
        }
    });

    it("W8: refreshTeamCredentialUsageCountersInTx locks 12 resources without per-resource UPDATE loop", async () => {
        const team = await db.team.create({ data: { name: `W8 Team ${randomUUID()}` } });
        const resources: string[] = [];
        const observedAt = new Date("2026-12-09T12:00:00.000Z");
        for (let i = 0; i < 12; i++) {
            const c = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
            const r = await db.teamCredentialResource.create({
                data: {
                    teamId: team.id,
                    custodianAccountId: c.id,
                    displayName: storedPlainPrivateLabel(`W8 Res ${i}`),
                    disclosureCeiling: "brokered_only",
                    sessionUsePolicy: "personal_allowed",
                    sourceBindingJson: JSON.stringify({
                        v: 1,
                        kind: "provider_connection",
                        connectionId: `conn-w8-${i}`,
                        connectionSecurityFingerprint: `connection-security:v1:conn-w8-${i}`,
                        credentialSlotId: "apiKey",
                    }),
                },
            });
            resources.push(r.id);
        }

        const { summary } = await captureSqlTelemetry(() =>
            inTx((tx) =>
                refreshTeamCredentialUsageCountersInTx(tx, {
                    resourceIds: resources,
                    changedObservedAts: [observedAt],
                }),
            ),
        );

        const resourceUpdates = countTableVerb(summary!, "UPDATE", "TeamCredentialResource");
        expect(resourceUpdates, `W8 TeamCredentialResource UPDATEs=${resourceUpdates} total=${summary!.sqlCount}`).toBeLessThanOrEqual(1);
    });

    it("W9a: listTeamGroupsBatchForActorInTx batches 12 cursor-paginated teams into <= 2 TeamGroup SELECTs", async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const items: Array<{ teamId: string; cursor: string; limit: number }> = [];
        const expectedSecondByTeam = new Map<string, string>();
        for (let t = 0; t < 12; t++) {
            const team = await db.team.create({ data: { name: `W9a Team ${t} ${randomUUID()}` } });
            await inTx((tx) => admitTeamMemberInTx(tx, {
                teamId: team.id,
                accountId: owner.id,
                role: "owner",
                historyAccess: "all_existing",
            }));
            const g1 = `g-${String(t).padStart(2, "0")}-a`;
            const g2 = `g-${String(t).padStart(2, "0")}-b`;
            const g3 = `g-${String(t).padStart(2, "0")}-c`;
            await db.teamGroup.createMany({
                data: [
                    { id: g1, teamId: team.id, name: storedPlainPrivateLabel("A") },
                    { id: g2, teamId: team.id, name: storedPlainPrivateLabel("B") },
                    { id: g3, teamId: team.id, name: storedPlainPrivateLabel("C") },
                ],
            });
            const queryKey = teamGroupsQueryKeyV1({ v: 1, teamId: team.id, archived: "active" });
            items.push({
                teamId: team.id,
                cursor: encodeTeamGroupsCursorV1({ queryKey, id: g1 }),
                limit: 1,
            });
            expectedSecondByTeam.set(team.id, g2);
        }

        const { result: batch, summary } = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) =>
                listTeamGroupsBatchForActorInTx(tx, {
                    actorAccountId: owner.id,
                    archived: "active",
                    items,
                }),
            ),
        );

        expect(batch).toHaveLength(12);
        for (const res of batch) {
            expect(res.ok).toBe(true);
            if (res.ok) {
                expect(res.items.map((g) => g.id)).toEqual([expectedSecondByTeam.get(res.teamId)]);
                expect(res.nextCursor).not.toBeNull();
            }
        }
        const groupSelects = countTableVerb(summary!, "SELECT", "TeamGroup");
        expect(groupSelects, `W9a TeamGroup SELECTs=${groupSelects} total=${summary!.sqlCount}`).toBeLessThanOrEqual(2);
    });

    it("W9b: publishSessionRecipientReadinessWake batches 16 owed team sessions into <= 2 Account UPDATEs", async () => {
        const { account: owner1, content: owner1Content } = await createE2eeAccount();
        const { account: owner2, content: owner2Content } = await createE2eeAccount();
        const recipientFixture = await createRotatedE2eeAccount({ seed: 31 });
        const recipient = { id: recipientFixture.accountId };
        const team = await db.team.create({ data: { name: `W9b Team ${randomUUID()}` } });
        await inTx(async (tx) => {
            await admitTeamMemberInTx(tx, { teamId: team.id, accountId: owner1.id, role: "owner", historyAccess: "all_existing" });
            await admitTeamMemberInTx(tx, { teamId: team.id, accountId: owner2.id, role: "admin", historyAccess: "all_existing" });
            await admitTeamMemberInTx(tx, { teamId: team.id, accountId: recipient.id, role: "member", historyAccess: "all_existing" });
        });

        const dataKey = new Uint8Array(32).fill(42);
        const sessionIds: string[] = [];
        for (let i = 0; i < 16; i++) {
            const owner = i % 2 === 0 ? owner1 : owner2;
            const ownerContent = i % 2 === 0 ? owner1Content : owner2Content;
            const sess = await db.session.create({
                data: {
                    accountId: owner.id,
                    tag: `w9b-${i}-${randomUUID()}`,
                    encryptionMode: "e2ee",
                    metadata: JSON.stringify({ t: "encrypted", c: "AAEC" }),
                    seq: 1,
                },
                select: { id: true },
            });
            sessionIds.push(sess.id);
            await db.sessionDataKeyEnvelope.create({
                data: {
                    sessionId: sess.id,
                    recipientAccountId: owner.id,
                    encryptedDataKey: Buffer.from(sealEncryptedDataKeyEnvelopeV1({
                        purpose: "session",
                        suite: "legacy",
                        dataKey,
                        recipientPublicKey: ownerContent.publicKey,
                        randomBytes: (len) => new Uint8Array(len).fill(7),
                    })),
                },
            });
            await db.sessionGrant.create({
                data: {
                    sessionId: sess.id,
                    createdByAccountId: owner.id,
                    principalKind: "team",
                    teamId: team.id,
                    accessLevel: "view",
                    effectiveAt: new Date(1),
                },
            });
        }

        const { summary } = await captureSqlTelemetry(() =>
            publishSessionRecipientReadinessWake(recipient.id),
        );

        const shareChanges = await db.accountChange.findMany({
            where: { kind: "share", entityId: { in: sessionIds } },
            select: { accountId: true, entityId: true, sessionId: true },
        });
        expect(shareChanges).toHaveLength(16);
        expect(shareChanges.every((row) => row.sessionId === row.entityId)).toBe(true);

        const accountUpdates = countTableVerb(summary!, "UPDATE", "Account");
        const changeInserts = countTableVerb(summary!, "INSERT", "AccountChange");
        expect(accountUpdates, `W9b Account UPDATEs=${accountUpdates}`).toBeLessThanOrEqual(2);
        expect(changeInserts, `W9b AccountChange INSERTs=${changeInserts} total=${summary!.sqlCount}`).toBeLessThanOrEqual(2);
    });

    it("reads exact due Session deliveries at the same SQL shape for 2 and 20 grants", async () => {
        await withAuthenticatedTestApp(registerSessionDataKeyEnvelopeRoutes, async app => {
            const measure = async (count: number) => {
                const { account: owner, content } = await createE2eeAccount();
                const recipients: Awaited<ReturnType<typeof createRotatedE2eeAccount>>[] = [];
                for (let index = 0; index < count; index += 1) recipients.push(await createRotatedE2eeAccount());
                const ownerEnvelope = sealEncryptedDataKeyEnvelopeV1({
                    purpose: "session", suite: "legacy", dataKey: tweetnacl.randomBytes(32),
                    recipientPublicKey: content.publicKey, randomBytes: tweetnacl.randomBytes,
                });
                await db.userRelationship.createMany({ data: recipients.map(recipient => ({
                    fromUserId: owner.id, toUserId: recipient.accountId, status: "friend",
                })) });
                const sessions = recipients.map(recipient => ({ id: randomUUID(), tag: randomUUID(), recipientId: recipient.accountId }));
                const grants = sessions.map(session => ({ id: randomUUID(), sessionId: session.id, accountId: session.recipientId }));
                await db.session.createMany({ data: sessions.map(({ id, tag }) => ({ id, tag, accountId: owner.id,
                    encryptionMode: "e2ee", metadata: "{}", metadataLayoutVersion: 1 })) });
                await db.sessionDataKeyEnvelope.createMany({ data: sessions.map(session => ({ sessionId: session.id,
                    recipientAccountId: owner.id, encryptedDataKey: ownerEnvelope })) });
                await db.sessionGrant.createMany({ data: grants.map(grant => ({ ...grant, createdByAccountId: owner.id,
                    principalKind: "account", accessLevel: "view" })) });
                const { result, summary } = await captureSqlTelemetry(() => app.inject({
                    method: "GET", url: "/v2/sessions/data-key/envelopes/due", headers: { "x-test-user-id": owner.id },
                }));
                expect(result.statusCode, result.body).toBe(200);
                const page = result.json();
                expect(page.nextCursor).toBeNull();
                expect(page.items).toHaveLength(count);
                const actual = page.items.map((row: { sessionId: string; recipient: { directGrantId: string; accountId: string } }) =>
                    [row.sessionId, row.recipient.directGrantId, row.recipient.accountId]);
                expect(new Set(actual.map((tuple: string[]) => tuple.join('/'))))
                    .toEqual(new Set(grants.map(grant => [grant.sessionId, grant.id, grant.accountId].join('/'))));
                if (!summary?.sqlFingerprints) throw new Error("Missing SQL measurements");
                expect(summary.sqlFingerprints.filter(query => ["INSERT", "UPDATE", "DELETE"].includes(query.verb))).toEqual([]);
                return summary.sqlCount;
            };
            // The first request on a fresh SQLite connection also runs its connection PRAGMA.
            await measure(2);
            expect(await measure(20)).toBe(await measure(2));
        });
    });
});
