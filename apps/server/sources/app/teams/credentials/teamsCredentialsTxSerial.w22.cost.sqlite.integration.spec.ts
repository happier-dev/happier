import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TeamCredentialSourceBindingV1Schema } from "@happier-dev/protocol/teams";

import type { Fastify } from "@/app/api/types";
import {
    mutateQualifiedConnectedServiceCredential,
    readQualifiedConnectedAccountSourceIdentityInTx,
} from "@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository";
import {
    createQualifiedConnectedAccountGroupDigest,
    createQualifiedConnectedAccountIdentityDigest,
    createQualifiedConnectedAccountServiceDigest,
} from "@/app/api/routes/connect/qualifiedConnectedAccounts/identity";
import { writeQualifiedProviderAccountUsageRecord } from "@/app/api/routes/connect/qualifiedConnectedAccounts/usageRepository";
import {
    createProviderAccountUsageRecordKey,
    createUsageSnapshot,
} from "@/app/api/routes/connect/providerAccountUsageTestkit";
import { db } from "@/storage/db";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { plainPrivateLabel, storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";

import { advanceBrokerJobRevisionsForMembershipsInTx } from "./brokerJobWithdrawal";
import { createTeamCredentialExternalApiKeyInTx, listTeamCredentialExternalApiKeysInTx } from "./externalApiKey";
import { openTeamCredentialQuotaBroker } from "./quotaBrokerAdmission";
import { projectTeamCredentialBrokerAdministrationReadiness } from "./registerTeamCredentialResourceRoutes";
import { revokeTeamCredentialAudienceForMembershipsInTx, setTeamCredentialAudienceInTx } from "./resourceAudience";
import { createTeamCredentialResourceInTx } from "./resourceCreate";
import { upsertTeamCredentialUsageLimitInTx } from "./resourceLimits";
import { readTeamCredentialResourceAdministrationInTx } from "./resourceRead";
import { listTeamCredentialSourceCandidatesInTx } from "./resourceSourceCandidates";
import { updateTeamCredentialResourceInTx } from "./resourceUpdate";
import { authorizeTeamCredentialUsageSubjectInTx } from "./resourceUsageSubject";
import {
    evaluateResourcesFromDatabaseInTx,
    loadTeamCredentialUsageAdmissionRequestsInTx,
} from "./teamCredentialUsageLimitEvaluation";

const TEST_AUTHENTICATION = {
    env: process.env,
    authenticationAuthority: "present_user",
    authenticationEvidence: [],
} as const;

const GRANT_AND_LIMIT_MODELS = new Set([
    "TeamCredentialGroupGrant",
    "TeamCredentialMemberGrant",
    "TeamCredentialUsageLimit",
]);

async function measureMaxConcurrentTxOps<T>(
    run: () => Promise<T>,
    options?: Readonly<{ models?: ReadonlySet<string> }>,
): Promise<{ result: T; maxConcurrentTxOps: number }> {
    const inFlightByTx = new Map<string, number>();
    let maxConcurrentTxOps = 0;
    const matches = (req: Readonly<{ model?: string; transactionId?: string }>) =>
        req.transactionId !== undefined
        && (!options?.models || (req.model !== undefined && options.models.has(req.model)));
    const stop = observeSqliteRequests({
        before: (req) => {
            if (matches(req)) {
                const txId = req.transactionId!;
                const next = (inFlightByTx.get(txId) ?? 0) + 1;
                inFlightByTx.set(txId, next);
                if (next > maxConcurrentTxOps) maxConcurrentTxOps = next;
            }
        },
        after: (req) => {
            if (matches(req)) {
                const txId = req.transactionId!;
                inFlightByTx.set(txId, Math.max(0, (inFlightByTx.get(txId) ?? 1) - 1));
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

describe("Wave-22 teams credentials interactive-tx query serialization (SQLite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w22-teams-cred-tx-",
            initAuth: false,
            initEncrypt: true,
            initFiles: false,
        });
    }, 600_000);

    afterAll(async () => {
        await harness?.close();
    });

    it("serializes interactive-tx reads and deletes in resourceAudience and brokerJobWithdrawal", async () => {
        const custodian = await db.account.create({ data: { encryptionMode: "plain" } });
        const manager = await db.account.create({ data: { encryptionMode: "plain" } });
        const member = await db.account.create({ data: { encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: `W22 Audience ${randomUUID()}` } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: "member" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: manager.id, role: "admin" } });
        const memberMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: member.id, role: "member" },
        });
        const group = await db.teamGroup.create({
            data: { teamId: team.id, name: storedPlainPrivateLabel("Engineers") },
        });
        await db.teamGroupMembership.create({
            data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: memberMembership.id },
        });
        const resource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: custodian.id,
                displayName: storedPlainPrivateLabel("W22 Audience Shared"),
                disclosureCeiling: "direct_allowed",
                sessionUsePolicy: "personal_allowed",
                sourceBindingJson: JSON.stringify({
                    v: 1,
                    kind: "provider_connection",
                    connectionId: "w22-aud-conn",
                    connectionSecurityFingerprint: "connection-security:v1:w22-aud",
                    credentialSlotId: "apiKey",
                }),
            },
        });

        // 1. resourceAudience.ts setTeamCredentialAudienceInTx (2-way grant read)
        const setAud = await measureMaxConcurrentTxOps(
            () => inTx((tx) => setTeamCredentialAudienceInTx(tx, {
                actorAccountId: manager.id,
                authentication: TEST_AUTHENTICATION,
                input: {
                    resourceId: resource.id,
                    expectedRevision: 0,
                    allMembersAllowedRoutes: null,
                    groupGrants: [{ teamGroupId: group.id, allowedRoutes: ["direct"] }],
                    memberGrants: [{ teamMembershipId: memberMembership.id, allowedRoutes: ["direct"] }],
                },
            })),
            { models: GRANT_AND_LIMIT_MODELS },
        );
        expect(setAud.result).toEqual({ ok: true, resourceId: resource.id, revision: 1 });
        expect(setAud.maxConcurrentTxOps).toBe(1);

        // 2. brokerJobWithdrawal.ts advanceBrokerJobRevisionsForMembershipsInTx (4-way Promise.all -> 1)
        const withdrawal = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            advanceBrokerJobRevisionsForMembershipsInTx(tx, {
                teamId: team.id,
                memberships: [{ teamMembershipId: memberMembership.id, accountId: member.id }],
            }),
        ));
        expect(withdrawal.maxConcurrentTxOps).toBe(1);
        expect((await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } })).revision).toBe(2);

        // 3. resourceAudience.ts revokeTeamCredentialAudienceForMembershipsInTx (2-way read + 2-way deleteMany -> 1)
        await db.teamCredentialRecipientMaterial.create({
            data: {
                resourceId: resource.id,
                recipientAccountId: member.id,
                sourceMemberKey: "w22-member-key",
                sourceVersion: "w22-source-v1",
                recipientMode: "plain",
                storedMaterial: new Uint8Array([1, 2, 3]),
            },
        });
        const revoke = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            revokeTeamCredentialAudienceForMembershipsInTx(tx, {
                teamId: team.id,
                memberships: [{ teamMembershipId: memberMembership.id, accountId: member.id }],
                actor: { kind: "account", accountId: manager.id },
            }),
        ));
        expect(revoke.maxConcurrentTxOps).toBe(1);
        expect(await db.teamCredentialMemberGrant.count({ where: { resourceId: resource.id } })).toBe(0);
        expect(await db.teamCredentialRecipientMaterial.count({ where: { resourceId: resource.id } })).toBe(0);
        expect((await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } })).revision).toBe(3);
    });

    it("serializes interactive-tx reads and deleteMany writes in resourceCreate and resourceUpdate", async () => {
        const custodian = await db.account.create({ data: { encryptionMode: "plain" } });
        const member = await db.account.create({ data: { encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: `W22 Update ${randomUUID()}` } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: "owner" } });
        const memberMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: member.id, role: "member" },
        });
        const group = await db.teamGroup.create({
            data: { teamId: team.id, name: storedPlainPrivateLabel("Platform") },
        });
        const source = TeamCredentialSourceBindingV1Schema.parse({
            v: 1,
            kind: "provider_connection",
            connectionId: "w22-upd-conn",
            connectionSecurityFingerprint: "connection-security:v1:w22-upd",
            credentialSlotId: "apiKey",
        });
        const resourceId = randomUUID();
        const draft = {
            actorAccountId: custodian.id,
            authentication: TEST_AUTHENTICATION,
            teamId: team.id,
            resourceId,
            displayName: plainPrivateLabel("W22 Updatable"),
            deliveryPolicy: { preferredAllowedModes: ["brokered" as const, "direct" as const] },
            source,
            sessionUsePolicy: "personal_allowed" as const,
            brokerPlacement: null,
            requestPolicy: null,
            allMembersAllowedRoutes: null,
            groupGrants: [{ teamGroupId: group.id, allowedRoutes: ["direct" as const] }],
            memberGrants: [{ teamMembershipId: memberMembership.id, allowedRoutes: ["direct" as const] }],
            usageLimits: [],
        };
        const created = await inTx((tx) => createTeamCredentialResourceInTx(tx, draft));
        expect(created).toEqual({ ok: true, resourceId, revision: 0 });

        // 1. resourceCreate.ts existingMatchesDraft idempotent replay (3-way Promise.all -> 1)
        const replay = await measureMaxConcurrentTxOps(
            () => inTx((tx) => createTeamCredentialResourceInTx(tx, draft)),
            { models: GRANT_AND_LIMIT_MODELS },
        );
        expect(replay.result).toEqual({ ok: true, resourceId, revision: 0 });
        expect(replay.maxConcurrentTxOps).toBe(1);

        // 2. resourceUpdate.ts replacement path (3-way read + 2-way deleteMany -> 1)
        const replaced = await measureMaxConcurrentTxOps(
            () => inTx((tx) => updateTeamCredentialResourceInTx(tx, {
                actorAccountId: custodian.id,
                authentication: TEST_AUTHENTICATION,
                patch: {
                    resourceId,
                    expectedRevision: 0,
                    replacement: {
                        enabled: true,
                        displayName: plainPrivateLabel("W22 Updatable"),
                        sessionUsePolicy: "personal_allowed",
                        requestPolicy: null,
                        allMembersAllowedRoutes: null,
                        groupGrants: [],
                        memberGrants: [{ teamMembershipId: memberMembership.id, allowedRoutes: ["direct"] }],
                        usageLimitDelta: { upserts: [], deleteIds: [] },
                    },
                },
            })),
            { models: GRANT_AND_LIMIT_MODELS },
        );
        expect(replaced.result).toEqual({ ok: true, resourceId, revision: 1 });
        expect(replaced.maxConcurrentTxOps).toBe(1);
        expect(await db.teamCredentialGroupGrant.count({ where: { resourceId } })).toBe(0);
        expect(await db.teamCredentialMemberGrant.count({ where: { resourceId } })).toBe(1);

        // 3. resourceUpdate.ts patch path lowering disclosure (2-way read + 2-way deleteMany -> 1)
        const patched = await measureMaxConcurrentTxOps(
            () => inTx((tx) => updateTeamCredentialResourceInTx(tx, {
                actorAccountId: custodian.id,
                authentication: TEST_AUTHENTICATION,
                patch: {
                    resourceId,
                    expectedRevision: 1,
                    deliveryPolicy: { preferredAllowedModes: ["brokered"] },
                },
            })),
            { models: GRANT_AND_LIMIT_MODELS },
        );
        expect(patched.result).toEqual({ ok: true, resourceId, revision: 2 });
        expect(patched.maxConcurrentTxOps).toBe(1);
        expect(await db.teamCredentialMemberGrant.count({ where: { resourceId } })).toBe(0);
    });

    it("serializes interactive-tx queries in resourceLimits, teamCredentialUsageLimitEvaluation, and resourceUsageSubject", async () => {
        const manager = await db.account.create({ data: { encryptionMode: "plain" } });
        const member = await db.account.create({ data: { encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: `W22 Limits ${randomUUID()}` } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: manager.id, role: "admin" } });
        const memberMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: member.id, role: "member" },
        });
        const group = await db.teamGroup.create({
            data: { teamId: team.id, name: storedPlainPrivateLabel("Quota Group") },
        });
        await db.teamGroupMembership.create({
            data: {
                teamId: team.id,
                teamGroupId: group.id,
                teamMembershipId: memberMembership.id,
                nativeContribution: true,
            },
        });
        const resource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: manager.id,
                displayName: storedPlainPrivateLabel("W22 Limit Resource"),
                disclosureCeiling: "brokered_only",
                sessionUsePolicy: "personal_allowed",
                allMembersDeliveryMode: "brokered",
                sourceBindingJson: "{}",
            },
        });

        // 1. resourceLimits.ts upsertTeamCredentialUsageLimitInTx (2-way grant read -> 1)
        const upserted = await measureMaxConcurrentTxOps(
            () => inTx((tx) => upsertTeamCredentialUsageLimitInTx(tx, {
                actorAccountId: manager.id,
                authentication: TEST_AUTHENTICATION,
                body: {
                    resourceId: resource.id,
                    expectedRevision: 0,
                    limit: {
                        subjectKind: "team_group",
                        subjectId: group.id,
                        period: "day",
                        metric: "inference_requests",
                        maximum: "5",
                        enabled: true,
                    },
                },
            })),
            { models: GRANT_AND_LIMIT_MODELS },
        );
        expect(upserted.result).toMatchObject({ ok: true, resourceId: resource.id, revision: 0, limit: { maximum: "5" } });
        expect(upserted.maxConcurrentTxOps).toBe(1);

        // 2. teamCredentialUsageLimitEvaluation.ts loadTeamCredentialUsageAdmissionRequestsInTx (2-way Promise.all -> 1)
        const loaded = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            loadTeamCredentialUsageAdmissionRequestsInTx(tx, {
                resourceIds: [resource.id],
                actorAccountId: member.id,
            }),
        ));
        expect(loaded.result.requests).toHaveLength(1);
        expect(loaded.result.requests[0]!.limits).toHaveLength(1);
        expect(loaded.result.requests[0]!.currentGroupIds).toContain(group.id);
        expect(loaded.maxConcurrentTxOps).toBe(1);

        // 3. teamCredentialUsageLimitEvaluation.ts evaluateResourcesFromDatabaseInTx (session replay + group attribution -> 1)
        const now = new Date();
        const session = await db.session.create({
            data: { tag: `w22-eval-session-${randomUUID()}`, accountId: member.id, metadata: "{}" },
        });
        await db.usageEvent.create({
            data: {
                accountId: member.id,
                sessionId: session.id,
                observedAt: now,
                agentId: "codex",
                source: "codex_app_server",
                scope: "turn_delta",
                teamCredentialResourceId: resource.id,
                teamCredentialActorAccountId: member.id,
                credentialDeliveryMode: "brokered",
                requestCount: 2,
            },
        });
        const evaluated = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            evaluateResourcesFromDatabaseInTx(tx, {
                requests: loaded.result.requests,
                now,
            }),
        ));
        expect(evaluated.result.get(resource.id)?.ok).toBe(true);
        expect(evaluated.maxConcurrentTxOps).toBe(1);

        // 4. resourceUsageSubject.ts authorizeTeamCredentialUsageSubjectInTx (2-way Promise.all -> 1)
        const subjectAuth = await measureMaxConcurrentTxOps(
            () => inTx((tx) =>
                authorizeTeamCredentialUsageSubjectInTx(
                    tx,
                    manager.id,
                    {
                        subject: { kind: "team", teamId: team.id },
                        startMs: 0,
                        endMs: now.getTime(),
                        granularity: "day",
                        costMode: "auto",
                    },
                    TEST_AUTHENTICATION,
                ),
            ),
            { models: new Set(["TeamCredentialResource", "TeamCredentialActivityEvent"]) },
        );
        expect(subjectAuth.result).toMatchObject({ ok: true, manager: true });
        if (subjectAuth.result.ok) {
            expect(subjectAuth.result.resourceIds).toContain(resource.id);
        }
        expect(subjectAuth.maxConcurrentTxOps).toBe(1);
    });

    it("serializes interactive-tx queries in externalApiKey, resourceSourceCandidates, and registerTeamCredentialResourceRoutes", async () => {
        const custodian = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const manager = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const member = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        // Explicit inherit policy activates captureExternalApiKeyListAuthReadsInTx while staying self-contained.
        const team = await db.team.create({
            data: {
                name: `W22 External Keys ${randomUUID()}`,
                authenticationPolicy: { v: 1, mode: "inherit" },
            },
        });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: "member" } });
        const managerMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: manager.id, role: "owner" },
        });
        const memberMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: member.id, role: "member" },
        });
        const resource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: custodian.id,
                displayName: storedPlainPrivateLabel("W22 External Key Provider"),
                disclosureCeiling: "direct_allowed",
                sessionUsePolicy: "personal_allowed",
                allMembersDeliveryMode: "brokered",
                sourceBindingJson: JSON.stringify({
                    v: 1,
                    kind: "provider_connection",
                    connectionId: "w22-ext-conn",
                    connectionSecurityFingerprint: "connection-security:v1:w22-ext",
                    credentialSlotId: "apiKey",
                }),
            },
        });
        for (const [membershipId, label] of [
            [managerMembership.id, "Manager key"],
            [memberMembership.id, "Member key"],
        ] as const) {
            const created = await inTx((tx) => createTeamCredentialExternalApiKeyInTx(tx, {
                actorAccountId: manager.id,
                authentication: TEST_AUTHENTICATION,
                resourceId: resource.id,
                teamMembershipId: membershipId,
                keyId: randomUUID(),
                label: plainPrivateLabel(label),
                expiresAt: null,
            }));
            expect(created.ok).toBe(true);
        }

        // 1. externalApiKey.ts listTeamCredentialExternalApiKeysInTx (3-way auth capture + 3-way account capture + project loop -> 1)
        const listedKeys = await measureMaxConcurrentTxOps(
            () => inReadSnapshot((tx) =>
                listTeamCredentialExternalApiKeysInTx(tx, {
                    actorAccountId: manager.id,
                    resourceId: resource.id,
                    authentication: TEST_AUTHENTICATION,
                }),
            ),
            { models: new Set([
                "HomeGovernancePolicy",
                "IdentityProviderInstance",
                "TeamIdentityConnection",
                "AccountPasswordCredential",
                "AccountIdentity",
                "TeamCredentialExternalApiKey",
            ]) },
        );
        expect(listedKeys.result.ok).toBe(true);
        if (listedKeys.result.ok) {
            expect(listedKeys.result.keys).toHaveLength(2);
        }
        expect(listedKeys.maxConcurrentTxOps).toBe(1);

        // 2. resourceSourceCandidates.ts listTeamCredentialSourceCandidatesInTx (3-way Promise.all -> 1)
        const candidates = await measureMaxConcurrentTxOps(
            () => inReadSnapshot((tx) =>
                listTeamCredentialSourceCandidatesInTx(tx, {
                    actorAccountId: manager.id,
                    teamId: team.id,
                    authentication: TEST_AUTHENTICATION,
                }),
            ),
            { models: new Set([
                "ConnectedServiceCredential",
                "ConnectedServiceAuthGroup",
                "TeamCredentialResource",
            ]) },
        );
        expect(candidates.result).toMatchObject({
            ok: true,
            supportedKinds: ["connected_account", "connected_pool", "provider_connection"],
        });
        expect(candidates.maxConcurrentTxOps).toBe(1);

        // 3. registerTeamCredentialResourceRoutes.ts projectMissingTeamCredentialReadinessSourcesInTx (4-way Promise.all -> 1)
        const adminView = await inReadSnapshot((tx) => readTeamCredentialResourceAdministrationInTx(tx, {
            resourceId: resource.id,
            actorAccountId: manager.id,
            authentication: TEST_AUTHENTICATION,
        }));
        expect(adminView.ok).toBe(true);
        if (!adminView.ok) return;
        expect(adminView.resource.source).toBeNull();
        const fakeApp = {
            machineDaemonPresence: { in: () => ({ fetchSockets: async () => [] }) },
        } as unknown as Fastify;
        const projected = await measureMaxConcurrentTxOps(() =>
            projectTeamCredentialBrokerAdministrationReadiness(fakeApp, manager.id, [adminView.resource]),
        );
        expect(projected.result).toHaveLength(1);
        expect(projected.result[0]).toMatchObject({ id: resource.id, source: null });
        expect(projected.maxConcurrentTxOps).toBe(1);
    });

    it("serializes interactive-tx plain quota reads across multiple custodians in quotaBrokerAdmission", async () => {
        const custodianA = await db.account.create({ data: { encryptionMode: "plain" } });
        const custodianB = await db.account.create({ data: { encryptionMode: "plain" } });
        const recipient = await db.account.create({ data: { encryptionMode: "plain" } });
        const team = await db.team.create({
            data: {
                name: `W22 Quota ${randomUUID()}`,
                memberships: {
                    create: [
                        { accountId: custodianA.id, role: "owner" },
                        { accountId: custodianB.id, role: "member" },
                        { accountId: recipient.id, role: "member" },
                    ],
                },
            },
        });
        const service = { pluginId: "example.connected-accounts", localId: "w22-quota-serial" };
        const groupId = "w22-quota-group";
        const digests = {
            qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(service),
            qualifiedGroupDigest: createQualifiedConnectedAccountGroupDigest({ service, groupId }),
        };
        const nowMs = Date.now();

        const setupPlainAccount = async (accountId: string, label: string, remaining: number) => {
            const ref = { service, accountId: label };
            const providerSubject = `w22-subject-${label}`;
            const credential = await mutateQualifiedConnectedServiceCredential({
                accountId,
                ref,
                expectedCredentialRevision: null,
                authenticationModeId: "api-key",
                content: { t: "plain", v: { token: "fixture" } },
                metadata: { scopes: [], providerIdentity: { accountId: providerSubject } },
            });
            if (credential.status !== "written") throw new Error("Expected connected credential to be written");
            const identity = await inReadSnapshot((tx) =>
                readQualifiedConnectedAccountSourceIdentityInTx(tx, { accountId, ref }),
            );
            if (!identity) throw new Error("Expected current connected account identity");
            const recordKey = createProviderAccountUsageRecordKey({ accountSubjectId: providerSubject });
            const observed = createUsageSnapshot({ fetchedAt: nowMs, recordKey });
            const snapshot = {
                ...observed,
                meters: observed.meters.map((meter) => ({
                    ...meter,
                    remaining,
                    remainingPct: remaining,
                    used: 100 - remaining,
                    usedPct: 100 - remaining,
                    utilizationPct: 100 - remaining,
                })),
            };
            const written = await writeQualifiedProviderAccountUsageRecord({
                accountId,
                source: { ref, bindingKind: "account" },
                expectedCredentialRevision: credential.credentialRevision,
                expectedConfigurationRevision: null,
                recordId: snapshot.recordId,
                recordKey,
                status: "ok",
                fetchedAt: snapshot.fetchedAtMs,
                staleAfterMs: snapshot.staleAfterMs,
                payloadMode: "plain_json_v1",
                snapshot,
            });
            expect(written).toMatchObject({ sourceOutcome: { status: "linked" } });
            return { ref, identity };
        };

        const acctA = await setupPlainAccount(custodianA.id, `w22-a-${randomUUID()}`, 80);
        const acctB = await setupPlainAccount(custodianB.id, `w22-b-${randomUUID()}`, 40);

        const upstreamResourceB = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: custodianB.id,
                displayName: storedPlainPrivateLabel("W22 Upstream B"),
                enabled: true,
                quotaVisible: true,
                disclosureCeiling: "brokered_only",
                sessionUsePolicy: "personal_allowed",
                allMembersDeliveryMode: "brokered",
                sourceBindingJson: JSON.stringify({
                    v: 1,
                    kind: "connected_account",
                    target: { kind: "account", account: acctB.ref },
                    credentialIncarnation: acctB.identity.incarnation,
                }),
            },
        });
        const groupA = await db.connectedServiceAuthGroup.create({
            data: {
                accountId: custodianA.id,
                ...digests,
                servicePluginId: service.pluginId,
                serviceLocalId: service.localId,
                groupId,
                policyJson: "{}",
            },
        });
        await db.connectedServiceAuthGroupMember.create({
            data: {
                accountId: custodianA.id,
                ...digests,
                groupDbId: groupA.id,
                credentialId: acctA.identity.incarnation,
                qualifiedIdentityDigest: createQualifiedConnectedAccountIdentityDigest(acctA.ref),
                priority: 0,
            },
        });
        await db.connectedServiceAuthGroupMember.create({
            data: {
                accountId: custodianA.id,
                ...digests,
                groupDbId: groupA.id,
                teamCredentialResourceId: upstreamResourceB.id,
                priority: 1,
            },
        });
        const rootResource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: custodianA.id,
                displayName: storedPlainPrivateLabel("W22 Root Pool"),
                enabled: true,
                quotaVisible: true,
                disclosureCeiling: "brokered_only",
                sessionUsePolicy: "personal_allowed",
                allMembersDeliveryMode: "brokered",
                sourceBindingJson: JSON.stringify({
                    v: 1,
                    kind: "connected_pool",
                    target: { kind: "group", service, groupId },
                    poolIncarnation: groupA.id,
                }),
            },
        });

        // quotaBrokerAdmission.ts readPlainContributions (2-custodian Promise.all -> 1)
        const quota = await measureMaxConcurrentTxOps(() =>
            openTeamCredentialQuotaBroker({
                actorAccountId: recipient.id,
                request: { v: 4, resourceId: rootResource.id, consumer: { kind: "quota_read" } },
                readCurrentPresence: async () => {
                    throw new Error("Plain quota needs no broker");
                },
                nowMs,
                grantId: "w22-quota-serial",
                signal: new AbortController().signal,
            }),
        );
        expect(quota.result).toMatchObject({
            ok: true,
            routes: [],
            plainWindows: [{ meterId: "weekly", remainingPct: 60, observations: 1 }],
        });
        expect(quota.maxConcurrentTxOps).toBe(1);
    });
});
