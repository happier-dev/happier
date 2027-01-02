import { createHash, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
    createPlainSessionOwnerMetadataEnvelopeV1,
    projectSessionSharedMetadataV1,
    decodeBase64,
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    computeCanonicalDomainSeparatedDigest,
} from "@happier-dev/protocol";
import { BACKUP_VAULT_CHECKOUT_EMAIL_PATH } from "@happier-dev/protocol/plans/accountPlanV1";
import {
    TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1,
    computeTeamCredentialConnectedAccountSourceVersionV1,
    computeTeamCredentialSourceMemberKeyV1,
    createTeamCredentialDirectMaterialStoredV1,
} from "@happier-dev/protocol/teams";
import { PluginManifestV2Schema } from "@happier-dev/protocol/plugins/manifest/v2";

import { db } from "@/storage/db";
import { inTx, TransactionReplayRequiredError } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";

import { billingRoutes } from "@/app/billing/registerBillingRoutes";
import { createAffonsoReferralValidator } from "@/app/billing/affonsoReferral";
import { deliverDueBackupVaultLapseNotices } from "@/app/backupVault/lapseNotices";
import { assertReviewRoundBinding } from "@/app/reviews/reviewRecordService";
import { backfillSessionMessageAuthorProjection } from "@/app/session/messages/backfillSessionMessageAuthorProjection";
import { writeSessionTranscriptMessageInTx } from "@/app/session/sessionTranscriptWrite";
import { upsertTeamCredentialRecipientMaterialsBatchInTx } from "@/app/teams/credentials/recipientMaterial";
import { createTeamCredentialResourceInTx } from "@/app/teams/credentials/resourceCreate";
import { mutateQualifiedConnectedServiceCredential } from "@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository";
import { createServiceAccountTokenIdentityFields } from "@/app/api/routes/connect/qualifiedConnectedAccounts/identity";
import { writeSessionTeamCredentialBindingsInTx } from "@/app/teams/credentials/sessionBinding";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { readTeamOperationAuthenticationFromRequest } from "@/app/teams/actorContext";
import { settleSessionFollowInputReasonsInTx, type SessionFollowInputRelation } from "@/app/session/follow/sessionFollowRuleProgress";
import {
    createTeamCredentialExternalApiKeyInTx,
    listTeamCredentialExternalApiKeysInTx,
    revokeTeamCredentialExternalApiKeyInTx,
} from "@/app/teams/credentials/externalApiKey";
import { registerPublicShareOwnerRoutes } from "@/app/api/routes/share/registerPublicShareOwnerRoutes";
import {
    cleanupRejectedDiscussionAttachmentUploads,
    discussionAttachmentRejectedUploadReuseKey,
} from "@/app/discussions/attachmentService";

type TelemetrySummary = NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>;

function countTableVerb(summary: TelemetrySummary, verb: string, table: string): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

function countSqlBindParameters(sql: string): number {
    const withoutStrings = sql.replace(/'(?:\|[^'])*'/g, "''");
    let count = 0;
    for (let i = 0; i < withoutStrings.length; i += 1) {
        if (withoutStrings.charCodeAt(i) === 63) count += 1;
    }
    return count;
}

const STORED_PLAIN_OWNER_METADATA_ENVELOPE = JSON.stringify(
    createPlainSessionOwnerMetadataEnvelopeV1({ v: 1 }),
);
const STORED_SHARED_METADATA = JSON.stringify(projectSessionSharedMetadataV1({ metadata: {} }));
const TEST_AUTH = {
    env: process.env,
    authenticationAuthority: "present_user",
    authenticationEvidence: [],
} as const;

describe("W73-SERVER-P12 Single-Query inReadSnapshot, N+1 Batching, Bind-Ceiling & Storage Right-Sizing Cost Pass #12", () => {
    let harness: LightSqliteHarness | undefined;
    const observedStatements: string[] = [];
    let maxObservedBinds = 0;
    let maxObservedSql = "";

    function resetObservedSql() {
        observedStatements.length = 0;
        maxObservedBinds = 0;
        maxObservedSql = "";
    }

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w73-p12-cost-",
            initAuth: true,
            initEncrypt: true,
            initFiles: true,
            onSqliteStatementAttempt: (sql) => {
                observedStatements.push(sql);
                const binds = countSqlBindParameters(sql);
                if (binds > maxObservedBinds) {
                    maxObservedBinds = binds;
                    maxObservedSql = sql;
                }
            },
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
                HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: "1",
                HAPPIER_FEATURE_SESSIONS__ENABLED: "1",
                HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED: "1",
                HAPPIER_SERVER_IDENTITY_ID: `srv_${"w".repeat(32)}`,
            },
        });
    }, 180_000);

    afterEach(async () => {
        resetObservedSql();
        vi.restoreAllMocks();
        await harness?.resetDbTables([
            () => db.teamCredentialExternalApiKey.deleteMany(),
            () => db.teamCredentialActivityEvent.deleteMany(),
            () => db.teamCredentialRecipientMaterial.deleteMany(),
            () => db.sessionTeamCredentialBinding.deleteMany(),
            () => db.teamCredentialMemberGrant.deleteMany(),
            () => db.teamCredentialGroupGrant.deleteMany(),
            () => db.teamCredentialResource.deleteMany(),
            () => db.serviceAccountToken.deleteMany(),
            () => db.accountPluginIntent.deleteMany(),
            () => db.sessionFollowEdge.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.publicSessionShare.deleteMany(),
            () => db.sessionMessage.deleteMany(),
            () => db.session.deleteMany(),
            () => db.reviewMetadata.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(),
            () => db.accountEmail.deleteMany(),
            () => db.uploadedFile.deleteMany(),
            () => db.simpleCache.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness?.close();
    });

    it("1A: GET BACKUP_VAULT_CHECKOUT_EMAIL_PATH eliminates interactive inReadSnapshot TX on verified mailbox check", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain", publicKey: null } });
        await db.accountEmail.create({
            data: {
                accountId: account.id,
                address: "verified@example.com",
                normalizedEmail: "verified@example.com",
            },
        });
        const checkoutId = randomUUID();
        await withAuthenticatedTestApp(
            (app) => billingRoutes(app, {
                env: { ...process.env, POLAR_ACCESS_TOKEN: "fixture-token" },
                fetchImpl: async () => { throw new Error("Verified mailbox should not read Polar"); },
            }),
            async (app) => {
                const { result, summary } = await captureSqlTelemetry(() =>
                    app.inject({
                        method: "GET",
                        url: BACKUP_VAULT_CHECKOUT_EMAIL_PATH.replace(":checkoutId", checkoutId),
                        headers: { "x-test-user-id": account.id },
                    }),
                );
                expect(result.statusCode).toBe(404);
                expect(summary!.txCount).toBe(0);
                expect(summary!.sqlCount).toBe(1);
            },
        );
    });

    it("1B: single-query reads (assertReviewRoundBinding, deliverDueBackupVaultLapseNotices, affonsoReferral) execute with 0 TX", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain", publicKey: null } });
        await db.accountEmail.create({
            data: {
                accountId: account.id,
                address: "partner@example.com",
                normalizedEmail: "partner@example.com",
            },
        });
        const artifact = await db.artifact.create({
            data: {
                id: randomUUID(),
                accountId: account.id,
                header: Buffer.from(JSON.stringify({ t: "plain", v: { title: "Review" } })),
                body: Buffer.from(JSON.stringify({ t: "plain", v: { body: "" } })),
                dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64"),
            },
        });
        await db.reviewMetadata.create({
            data: {
                artifactId: artifact.id,
                state: "active",
                subjectKind: "artifact",
                sourceKind: "manual",
                currentRoundOrdinal: 2,
                startedAt: new Date(),
            },
        });
        const lapsedAt = "2026-01-01T00:00:00.000Z";
        const now = new Date("2026-01-02T00:00:00.000Z");
        for (const channel of ["in_app", "push", "email"] as const) {
            await db.simpleCache.create({
                data: {
                    key: `backup-vault.notice.v1:${account.id}:${lapsedAt}:read_only:${channel}`,
                    value: "sent",
                },
            });
        }
        const validateAffiliate = createAffonsoReferralValidator("test-key", (async () => ({
            ok: true,
            json: async () => ({
                success: true,
                data: [{ tracking_id: "PARTNER1", partnership_status: "APPROVED", email: "partner@example.com" }],
                pagination: { hasNextPage: false },
            }),
        })) as unknown as typeof fetch);

        const { summary } = await captureSqlTelemetry(async () => {
            await assertReviewRoundBinding({ reviewId: artifact.id, roundOrdinal: 2 });
            await deliverDueBackupVaultLapseNotices({
                lapses: [{ accountId: account.id, lapsedAt }],
                now,
                env: process.env,
                mailDelivery: { isReady: async () => true, deliver: async () => ({ status: "sent" }) },
            });
            const clickId = await validateAffiliate(account.id, "PARTNER1");
            expect(clickId).toBeNull();
        });

        expect(summary!.txCount).toBe(0);
        expect(summary!.sqlCount).toBe(3);
    });

    it("2A: backfillSessionMessageAuthorProjection batches 15 messages across 5 authors into 1 portable CASE UPDATE", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain", publicKey: null } });
        const authors = await Promise.all(
            Array.from({ length: 5 }, () => db.account.create({ data: { encryptionMode: "plain", publicKey: null } })),
        );
        const session = await db.session.create({
            data: {
                id: `sess-${randomUUID()}`,
                tag: `tag-${randomUUID()}`,
                accountId: owner.id,
                encryptionMode: "plain",
                metadata: STORED_SHARED_METADATA,
                metadataLayoutVersion: 1,
                ownerMetadata: STORED_PLAIN_OWNER_METADATA_ENVELOPE,
                currentStorageState: "hosted",
            },
        });
        const expectedById = new Map<string, string>();
        await inTx(async (tx) => {
            for (let i = 0; i < 15; i += 1) {
                const authorId = authors[i % authors.length]!.id;
                const persisted = await writeSessionTranscriptMessageInTx(tx, {
                    sessionId: session.id,
                    writeAuthority: "hosted",
                    sessionEncryptionMode: "plain",
                    storagePolicy: "optional",
                    content: { t: "plain", v: { role: "user", content: { type: "text", text: `msg-${i}` } } },
                    localId: `local-${i}`,
                    sidechainId: null,
                    messageRole: "user",
                    inputAdmissionReceipt: {
                        v: 1,
                        issuer: "authenticatedAccount",
                        actorAccountId: authorId,
                        sessionRelationship: "sharedEditor",
                    },
                });
                if (!persisted.ok) throw new Error("write failed");
                expectedById.set(persisted.message.id, authorId);
            }
        });
        await db.sessionMessage.updateMany({ where: { sessionId: session.id }, data: { authorAccountId: null } });

        const { result, summary } = await captureSqlTelemetry(() =>
            backfillSessionMessageAuthorProjection({ client: db, batchSize: 100 }),
        );
        expect(result).toMatchObject({ ok: true, filled: 15, disagreements: 0 });
        expect(countTableVerb(summary!, "UPDATE", "SessionMessage")).toBe(1);

        const rows = await db.sessionMessage.findMany({
            where: { sessionId: session.id },
            select: { id: true, authorAccountId: true },
        });
        for (const row of rows) {
            expect(row.authorAccountId).toBe(expectedById.get(row.id));
        }
        expect((await backfillSessionMessageAuthorProjection({ client: db, batchSize: 100 })).filled).toBe(0);
    });

    it("2B: upsertTeamCredentialRecipientMaterialsBatchInTx batches 15 recipient material rotations into 1 portable CASE UPDATE", async () => {
        const custodian = await db.account.create({ data: { encryptionMode: "plain", publicKey: null } });
        const recipients = await Promise.all(
            Array.from({ length: 15 }, () => db.account.create({ data: { encryptionMode: "plain", publicKey: null } })),
        );
        const team = await db.team.create({ data: { name: "Rotation Cost Team" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: "owner" } });
        const memberships = await Promise.all(
            recipients.map((r) => db.teamMembership.create({ data: { teamId: team.id, accountId: r.id, role: "member" } })),
        );
        const manifest = PluginManifestV2Schema.parse({
            schemaVersion: 2,
            id: "example.cloud",
            version: "1.0.0",
            displayName: "Cloud",
            engines: { happier: "^0.3.0" },
            runtime: { apiVersion: 1 },
            hostAccess: {
                required: [{
                    id: "cloud-api",
                    capability: "connectedAccounts",
                    reason: "Provision Machines",
                    scope: { serviceRefs: ["cloud"], operations: ["use"] },
                }],
                optional: [],
            },
            contributes: {
                actions: [{
                    id: "options",
                    title: "Options",
                    scopes: ["machine"],
                    surfaces: ["plugin"],
                    dangerLevel: "safe",
                    execution: { target: "daemon" },
                    hostAccess: ["cloud-api"],
                    inputSchema: { type: "object" },
                    resultSchema: { type: "object" },
                }],
            },
        });
        const sourceAccount = { service: { pluginId: manifest.id, localId: "cloud" }, accountId: "custodian-cloud" };
        const authenticationModeId = "api-key";
        const contributionContractVersion = "artifact-example-1";
        const w1 = await mutateQualifiedConnectedServiceCredential({
            accountId: custodian.id,
            ref: sourceAccount,
            authenticationModeId,
            expectedCredentialRevision: null,
            content: { t: "plain", v: { v: 1, values: { token: "token-v1" } } },
            metadata: { scopes: [] },
            directExportContract: TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1,
            contributionContractVersion,
        });
        if (w1.status !== "written") throw new Error("cred v1 failed");
        const credRow = await db.serviceAccountToken.findFirstOrThrow({
            where: { accountId: custodian.id, ...createServiceAccountTokenIdentityFields({ ref: sourceAccount, authenticationModeId }) },
        });
        const created = await inTx((tx) =>
            createTeamCredentialResourceInTx(tx, {
                actorAccountId: custodian.id,
                authentication: readTeamOperationAuthenticationFromRequest({
                    authAuthority: "present_user",
                    authTokenAuthenticationEvidence: [],
                }),
                resourceId: randomUUID(),
                teamId: team.id,
                displayName: { content: { t: "plain", v: "Shared Cloud" }, recipients: [] },
                source: { v: 1, kind: "connected_account", target: { kind: "account", account: sourceAccount }, credentialIncarnation: credRow.id },
                deliveryPolicy: { preferredAllowedModes: ["direct"] },
                brokerPlacement: null,
                sessionUsePolicy: "personal_allowed",
                requestPolicy: null,
                allMembersAllowedRoutes: null,
                groupGrants: [],
                memberGrants: memberships.map((m) => ({ teamMembershipId: m.id, allowedRoutes: ["direct"] as const })),
                usageLimits: [],
            }),
        );
        if (!created.ok) throw new Error(`resource create failed: ${created.error}`);
        const resource = await db.teamCredentialResource.findUniqueOrThrow({ where: { id: created.resourceId } });
        const sourceMember = { kind: "connected_account" as const, service: sourceAccount.service, connectedAccountId: sourceAccount.accountId };
        const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1(sourceMember);
        const contractDigest = computeCanonicalDomainSeparatedDigest(
            TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1,
            [contributionContractVersion],
        );
        const v1 = computeTeamCredentialConnectedAccountSourceVersionV1({
            sourceAccountId: sourceAccount.accountId,
            credentialIncarnation: credRow.id,
            sourceMember,
            credentialRevision: w1.credentialRevision,
            configurationRevision: null,
            authenticationModeId,
            contributionContractVersion: contractDigest,
        });
        const homeServerIdentityId = process.env.HAPPIER_SERVER_IDENTITY_ID!;
        const initialUpsert = await inTx((tx) =>
            upsertTeamCredentialRecipientMaterialsBatchInTx(tx, {
                actorAccountId: custodian.id,
                authentication: TEST_AUTH,
                teamId: team.id,
                resourceId: resource.id,
                items: recipients.map((r) => ({
                    recipientAccountId: r.id,
                    sourceMemberKey,
                    expectedResourceRevision: resource.revision,
                    expectedPublishedSourceVersion: null,
                    expectedStoredSourceVersion: null,
                    sourceVersion: v1,
                    recipientMode: "plain",
                    recipientContentPublicKeyFingerprint: null,
                    stored: createTeamCredentialDirectMaterialStoredV1({
                        recipientMode: "plain",
                        payload: {
                            v: 1,
                            domain: "happier.team-credential-direct-material",
                            homeServerIdentityId,
                            teamId: team.id,
                            resourceId: resource.id,
                            resourceRevision: resource.revision,
                            recipientAccountId: r.id,
                            sourceMember,
                            sourceVersion: v1,
                            material: {
                                kind: "qualified_connected_account",
                                credential: { v: 1, values: { token: "token-v1" } },
                                configuration: null,
                                authenticationModeId,
                            },
                        },
                    }),
                })),
            }),
        );
        expect(initialUpsert.ok).toBe(true);

        const w2 = await mutateQualifiedConnectedServiceCredential({
            accountId: custodian.id,
            ref: sourceAccount,
            authenticationModeId,
            expectedCredentialRevision: w1.credentialRevision, expectedConfigurationRevision: null,
            content: { t: "plain", v: { v: 1, values: { token: "token-v2" } } },
            metadata: { scopes: [] },
            directExportContract: TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1,
            contributionContractVersion,
        });
        if (w2.status !== "written") throw new Error("cred v2 failed");
        const v2 = computeTeamCredentialConnectedAccountSourceVersionV1({
            sourceAccountId: sourceAccount.accountId,
            credentialIncarnation: credRow.id,
            sourceMember,
            credentialRevision: w2.credentialRevision,
            configurationRevision: null,
            authenticationModeId,
            contributionContractVersion: contractDigest,
        });

        const { result: rotated, summary } = await captureSqlTelemetry(() =>
            inTx((tx) =>
                upsertTeamCredentialRecipientMaterialsBatchInTx(tx, {
                    actorAccountId: custodian.id,
                    authentication: TEST_AUTH,
                    teamId: team.id,
                    resourceId: resource.id,
                    items: recipients.map((r) => ({
                        recipientAccountId: r.id,
                        sourceMemberKey,
                        expectedResourceRevision: resource.revision,
                        expectedPublishedSourceVersion: v1,
                        expectedStoredSourceVersion: v1,
                        sourceVersion: v2,
                        recipientMode: "plain",
                        recipientContentPublicKeyFingerprint: null,
                        stored: createTeamCredentialDirectMaterialStoredV1({
                            recipientMode: "plain",
                            payload: {
                                v: 1,
                                domain: "happier.team-credential-direct-material",
                                homeServerIdentityId,
                                teamId: team.id,
                                resourceId: resource.id,
                                resourceRevision: resource.revision,
                                recipientAccountId: r.id,
                                sourceMember,
                                sourceVersion: v2,
                                material: {
                                    kind: "qualified_connected_account",
                                    credential: { v: 1, values: { token: "token-v2" } },
                                    configuration: null,
                                    authenticationModeId,
                                },
                            },
                        }),
                    })),
                }),
            ),
        );
        expect(rotated.ok).toBe(true);
        if (rotated.ok) {
            expect(rotated.results.every((entry) => entry.ok && entry.changed)).toBe(true);
        }
        expect(countTableVerb(summary!, "UPDATE", "TeamCredentialRecipientMaterial")).toBe(1);
    });

    it("2C: writeSessionTeamCredentialBindingsInTx batches 15 binding updates into 1 portable CASE UPDATE", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain", publicKey: null } });
        const team = await db.team.create({ data: { name: "Binding Cost Team" } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        const broker = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                metadata: encodePlainMachineStoredContent({ host: "broker", platform: "linux", happyCliVersion: "0.3.0", homeDir: "/h", happyHomeDir: "/h/.h" }),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                active: true,
                operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1, 3] }, irohMachineEndpoint: { protocolVersions: [1], endpointId: "c".repeat(64) } },
            },
        });
        const sourceAccount = { service: { pluginId: "example.cloud", localId: "cloud" }, accountId: "acct-bind-1" };
        const w = await mutateQualifiedConnectedServiceCredential({
            accountId: owner.id,
            ref: sourceAccount,
            authenticationModeId: "api-key",
            expectedCredentialRevision: null,
            content: { t: "plain", v: { v: 1, values: { token: "tok-bind" } } },
            metadata: { scopes: [] },
            directExportContract: TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1,
            contributionContractVersion: "artifact-example-1",
        });
        if (w.status !== "written") throw new Error("bind cred failed");
        const credRow = await db.serviceAccountToken.findFirstOrThrow({
            where: { accountId: owner.id, ...createServiceAccountTokenIdentityFields({ ref: sourceAccount, authenticationModeId: "api-key" }) },
        });
        const resource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: owner.id,
                displayName: storedPlainPrivateLabel("Connected Service"),
                disclosureCeiling: "brokered_only",
                sessionUsePolicy: "personal_allowed",
                revision: 1,
                brokerMachineId: broker.id,
                sourceBindingJson: JSON.stringify({
                    v: 1,
                    kind: "connected_account",
                    target: { kind: "account", account: sourceAccount },
                    credentialIncarnation: credRow.id,
                }),
                memberGrants: { create: { teamMembershipId: membership.id, deliveryMode: "brokered" } },
            },
        });
        const session = await db.session.create({
            data: {
                id: `sess-bind-${randomUUID()}`,
                tag: `tag-bind-${randomUUID()}`,
                accountId: owner.id,
                encryptionMode: "plain",
                metadata: STORED_SHARED_METADATA,
                metadataLayoutVersion: 1,
                ownerMetadata: STORED_PLAIN_OWNER_METADATA_ENVELOPE,
                currentStorageState: "hosted",
            },
        });
        const auth = createPresentUserSessionAccessAuthentication();
        const makeIntents = (expectedResourceRevision: number) =>
            Array.from({ length: 15 }, (_, i) => ({
                v: 1 as const,
                slot: {
                    kind: "connected_service_purpose" as const,
                    purpose: { consumer: { pluginId: "example.cloud", localId: "options" }, purpose: `slot-${i}` },
                },
                resourceId: resource.id,
                expectedResourceRevision,
                deliveryMode: "brokered" as const,
            }));
        const seeded = await inTx((tx) =>
            writeSessionTeamCredentialBindingsInTx(tx, {
                sessionId: session.id,
                accountId: owner.id,
                intents: makeIntents(1),
                authentication: auth,
            }),
        );
        expect(seeded).toEqual({ ok: true });
        await db.teamCredentialResource.update({ where: { id: resource.id }, data: { revision: 2 } });

        const { result: updated, summary } = await captureSqlTelemetry(() =>
            inTx((tx) =>
                writeSessionTeamCredentialBindingsInTx(tx, {
                    sessionId: session.id,
                    accountId: owner.id,
                    intents: makeIntents(2),
                    authentication: auth,
                }),
            ),
        );
        expect(updated).toEqual({ ok: true });
        expect(countTableVerb(summary!, "UPDATE", "SessionTeamCredentialBinding")).toBe(1);
        const storedRows = await db.sessionTeamCredentialBinding.findMany({
            where: { sessionId: session.id },
            select: { resourceRevision: true },
        });
        expect(storedRows).toHaveLength(15);
        expect(storedRows.every((r) => r.resourceRevision === 2)).toBe(true);
    });

    it("2D: settleSessionFollowInputReasonsInTx batches 15 run-follow edge updates into 1 UPDATE and preserves CAS conflict", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain", publicKey: null } });
        const sourceSess = await db.session.create({
            data: {
                id: `sess-src-run-${randomUUID()}`,
                tag: `tag-src-run-${randomUUID()}`,
                accountId: owner.id,
                encryptionMode: "plain",
                metadata: STORED_SHARED_METADATA,
                metadataLayoutVersion: 1,
                ownerMetadata: STORED_PLAIN_OWNER_METADATA_ENVELOPE,
                currentStorageState: "hosted",
            },
        });
        const runId = `exec-run-${randomUUID()}`;
        const sessions = await Promise.all(
            Array.from({ length: 15 }, (_, i) =>
                db.session.create({
                    data: {
                        id: `sess-follow-${i}-${randomUUID()}`,
                        tag: `tag-follow-${i}-${randomUUID()}`,
                        accountId: owner.id,
                        encryptionMode: "plain",
                        metadata: STORED_SHARED_METADATA,
                        metadataLayoutVersion: 1,
                        ownerMetadata: STORED_PLAIN_OWNER_METADATA_ENVELOPE,
                        currentStorageState: "hosted",
                    },
                }),
            ),
        );
        const attachedAt = new Date("2026-06-01T00:00:00.000Z");
        const sourceKey = `execution_run:${sourceSess.id}:${runId}`;
        const relations: SessionFollowInputRelation[] = [];
        for (const sess of sessions) {
            await db.sessionFollowEdge.create({
                data: {
                    destinationSessionId: sess.id,
                    sourceExecutionRunSessionId: sourceSess.id,
                    sourceExecutionRunId: runId,
                    sourceKey,
                    relation: "follower",
                    attachedAt,
                    policyJson: JSON.stringify({ v: 1 }),
                    deliveredExecutionRunTerminalEventId: null,
                },
            });
            relations.push({
                destinationSessionId: sess.id,
                sourceSessionId: null,
                sourceKey,
                relation: "follower",
                attachedAt,
                setByAnotherPerson: false,
                policyJson: JSON.stringify({ v: 1 }),
                deliveredTranscriptSeq: 0,
                deliveredReadyEventSeq: 0,
                deliveredAgentStateVersion: 0,
                deliveredTurnId: null,
                deliveredTurnStatus: null,
                deliveredWorkflowRunRevision: null,
                deliveredExecutionRunTerminalEventId: null,
            });
        }
        const delivery = {
            v: 1 as const,
            original: {
                source: { kind: "execution_run" as const, sessionId: sourceSess.id, runId },
                terminalEventId: "evt-terminal-1",
                state: "succeeded" as const,
            },
            selectedDelivery: { kind: "followUp" as const },
        } as unknown as Parameters<typeof settleSessionFollowInputReasonsInTx>[1]["delivery"];

        const { result, summary } = await captureSqlTelemetry(() =>
            inTx((tx) =>
                settleSessionFollowInputReasonsInTx(tx, {
                    progresses: [],
                    relations,
                    observed: { transcriptSeq: 0, readyEventSeq: 0, agentStateVersion: 0, turn: null },
                    delivery,
                }),
            ),
        );
        expect(result).toEqual({ relationProgressAdvanced: true });
        expect(countTableVerb(summary!, "UPDATE", "SessionFollowEdge")).toBe(1);

        let conflictError: unknown;
        try {
            await inTx((tx) =>
                settleSessionFollowInputReasonsInTx(tx, {
                    progresses: [],
                    relations,
                    observed: { transcriptSeq: 0, readyEventSeq: 0, agentStateVersion: 0, turn: null },
                    delivery: {
                        ...delivery,
                        original: { ...(delivery.original as Record<string, unknown>), terminalEventId: "evt-terminal-2" },
                    } as typeof delivery,
                }),
            );
        } catch (error) {
            conflictError = error;
        }
        const rootCause = conflictError instanceof TransactionReplayRequiredError
            ? conflictError
            : (conflictError as { cause?: unknown } | undefined)?.cause;
        expect(rootCause).toBeInstanceOf(TransactionReplayRequiredError);
    });

    it("2E+4: storage & wire right-sizing narrows PublicSessionShare, TeamCredentialResource, UploadedFile and removes redundant revoke reread", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain", publicKey: null } });
        const team = await db.team.create({ data: { name: "Projection Cost Team" } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        const resource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: owner.id,
                displayName: storedPlainPrivateLabel("Provider"),
                disclosureCeiling: "brokered_only",
                sessionUsePolicy: "personal_allowed",
                sourceBindingJson: JSON.stringify({
                    v: 1,
                    kind: "provider_connection",
                    connectionId: "conn-1",
                    connectionSecurityFingerprint: "connection-security:v1:conn-1",
                    credentialSlotId: "apiKey",
                }),
                memberGrants: { create: { teamMembershipId: membership.id, deliveryMode: "brokered" } },
            },
        });
        const keyId = randomUUID();
        const createdKey = await inTx((tx) =>
            createTeamCredentialExternalApiKeyInTx(tx, {
                actorAccountId: owner.id,
                authentication: TEST_AUTH,
                resourceId: resource.id,
                teamMembershipId: membership.id,
                keyId,
                label: { content: { t: "plain", v: "CI key" }, recipients: [] },
                expiresAt: null,
            }),
        );
        expect(createdKey.ok).toBe(true);

        resetObservedSql();
        const listed = await inTx((tx) =>
            listTeamCredentialExternalApiKeysInTx(tx, {
                actorAccountId: owner.id,
                resourceId: resource.id,
                authentication: TEST_AUTH,
            }),
        );
        expect(listed.ok).toBe(true);
        const listResSql = observedStatements.find((s) => s.includes("SELECT") && s.includes("TeamCredentialResource") && !s.includes("TeamCredentialExternalApiKey"));
        expect(listResSql).toBeDefined();
        expect(listResSql).not.toContain("directSourceVersionsJson");
        expect(listResSql).not.toContain("requestPolicyJson");
        expect(listResSql).not.toContain("sourceBindingJson");

        resetObservedSql();
        const { result: revoked } = await captureSqlTelemetry(() =>
            inTx((tx) =>
                revokeTeamCredentialExternalApiKeyInTx(tx, {
                    actorAccountId: owner.id,
                    resourceId: resource.id,
                    keyId,
                    authentication: TEST_AUTH,
                }),
            ),
        );
        expect(revoked).toMatchObject({ ok: true, revoked: true });
        const revokeWideResourceSelects = observedStatements.filter(
            (s) => s.includes("SELECT") && s.includes("FROM `main`.`TeamCredentialResource`") && s.includes("directSourceVersionsJson"),
        );
        // Only admitTeamCredentialWithdrawalInTx post-lock reread; resolveManagedResourceInTx reuses the admitted row instead of re-querying.
        expect(revokeWideResourceSelects).toHaveLength(1);

        const session = await db.session.create({
            data: {
                id: `sess-share-${randomUUID()}`,
                tag: `tag-share-${randomUUID()}`,
                accountId: owner.id,
                encryptionMode: "plain",
                metadata: STORED_SHARED_METADATA,
                metadataLayoutVersion: 1,
                ownerMetadata: STORED_PLAIN_OWNER_METADATA_ENVELOPE,
                currentStorageState: "hosted",
            },
        });
        await db.publicSessionShare.create({
            data: {
                id: randomUUID(),
                sessionId: session.id,
                createdByUserId: owner.id,
                tokenHash: createHash("sha256").update("tok").digest(),
                encryptedDataKey: Buffer.from("secret-dek"),
                keyDerivation: "fragment_v1",
            },
        });
        resetObservedSql();
        await withAuthenticatedTestApp(registerPublicShareOwnerRoutes, async (app) => {
            const res = await app.inject({
                method: "GET",
                url: `/v1/sessions/${session.id}/public-share`,
                headers: { "x-test-user-id": owner.id },
            });
            expect(res.statusCode).toBe(200);
            const { publicShare } = res.json();
            expect(publicShare.addressRevision).toEqual(expect.any(String));
            expect(publicShare.token).toBeNull();
            expect(publicShare).not.toHaveProperty("tokenHash");
        });
        const shareSelectSql = observedStatements.find((s) => s.includes("SELECT") && s.includes("PublicSessionShare"));
        expect(shareSelectSql).toBeDefined();
        expect(shareSelectSql).toContain("tokenHash");
        expect(shareSelectSql).not.toContain("encryptedDataKey");
        expect(shareSelectSql).not.toContain("sealedDiscussionKey");

        await db.uploadedFile.create({
            data: {
                accountId: owner.id,
                path: `discussions/rejected/${randomUUID()}`,
                reuseKey: discussionAttachmentRejectedUploadReuseKey("blob-1"),
            },
        });
        resetObservedSql();
        await cleanupRejectedDiscussionAttachmentUploads(owner.id);
        const uploadSelectSql = observedStatements.find((s) => s.includes("SELECT") && s.includes("UploadedFile"));
        expect(uploadSelectSql).toBeDefined();
        expect(uploadSelectSql).not.toContain("thumbhash");
        expect(uploadSelectSql).not.toContain("storedSizeBytes");

        expect(maxObservedBinds, `max binds SQL: ${maxObservedSql}`).toBeLessThanOrEqual(999);
    });
});
