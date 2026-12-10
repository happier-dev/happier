import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { HAPPIER_CLOUD_TERMS_VERSION } from "@happier-dev/protocol/auth/hostedTermsAcceptance";
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol/machines/machineStoredContent";
const encodePlainSessionStoredContent = (v: unknown) => JSON.stringify({ t: "plain", v });

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { resolveRunnerCredentialSelection } from "@/app/ephemeralRunner/credentialSelection";
import { readRunnerBrokerReadinessProjectionInTx } from "@/app/teams/credentials/runnerBrokerReadinessAuthorization";
import { transitionMachineContentKeyInTx } from "@/app/machines/transitionMachineContentKeyInTx";
import { applyReleasedUiV021SessionEnd } from "@/app/session/compatibility/applyReleasedUiV021SessionEnd";
import { changeUsernameInTx } from "@/app/social/usernameUpdate";
import { recordTermsAcceptanceInTx } from "@/app/legal/termsAcceptance";
import { claimHomeOwnerInTx } from "@/app/home/governance/ownerAssignment";
import { retainSuppressedFollowInputInTx } from "@/app/session/follow/sessionFollowSuppression";
import { attachDiscussionFollowSourceInTx } from "@/app/session/follow/discussionFollowSource";
import { deleteTaskDiscussionInTx } from "@/app/discussions/deleteTaskDiscussionInTx";
import { taskDiscussionId } from "@/app/discussions/taskDiscussionIdentity";

function extractReturningClause(sql: string): string {
    const match = sql.match(/\bRETURNING\b([\s\S]*)$/i);
    return match ? match[1]! : "";
}

function extractSelectClause(sql: string): string {
    const match = sql.match(/^\s*SELECT\b([\s\S]*?)\bFROM\b/i);
    return match ? match[1]! : "";
}

function countProjectedColumns(clause: string): number {
    return clause.split(",").map((part) => part.trim()).filter(Boolean).length;
}

describe("W75-NETWORK-WIRE-STORAGE-P4: Server fat-model SELECT & discarded RETURNING cost contracts", () => {
    let harness: LightSqliteHarness | undefined;
    const observedStatements: string[] = [];

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w75-net-wire-p4-",
            initAuth: true,
            initEncrypt: true,
            initFiles: true,
            onSqliteStatementAttempt: (sql) => {
                observedStatements.push(sql);
            },
            env: {
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
            },
        });
    }, 180_000);

    afterEach(async () => {
        observedStatements.length = 0;
        vi.restoreAllMocks();
        await harness?.resetDbTables([
            () => db.sessionFollowEdge.deleteMany(),
            () => db.sessionPendingMessage.deleteMany(),
            () => db.discussion.deleteMany(),
            () => db.ephemeralRunnerActivation.deleteMany(),
            () => db.accountLegalAcceptance.deleteMany(),
            () => db.homeAdministrationEvent.deleteMany(),
            () => db.session.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it("narrows EphemeralRunnerActivation SELECT projections in credentialSelection and runnerBrokerReadinessAuthorization", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const activationId = randomUUID();
        await db.ephemeralRunnerActivation.create({
            data: {
                id: activationId,
                draftId: randomUUID(),
                homeServerIdentityId: "home-w75",
                creatorAccountId: owner.id,
                creatorTokenEpoch: owner.tokenEpoch,
                state: "claimed",
                workspacePolicy: "none",
                sessionId: randomUUID(),
                machineId: randomUUID(),
                activationSigningPublicKey: "pk-w75",
                authoringCommitment: "commit-w75",
                artifact: { kind: "inline", blob: "A".repeat(4096) },
                endpointFactsRecipient: { mode: "plain", creatorAccountId: owner.id },
                claim: { kind: "claim", blob: "C".repeat(4096) },
                endpointFacts: { kind: "facts", blob: "E".repeat(4096) },
                readiness: { kind: "readiness", blob: "R".repeat(4096) },
                consent: { kind: "consent", blob: "N".repeat(4096) },
            },
        });

        observedStatements.length = 0;
        const auth = createPresentUserSessionAccessAuthentication();
        const res = await resolveRunnerCredentialSelection({
            activationId,
            creatorAccountId: owner.id,
            request: {
                v: 1,
                selection: {
                    kind: "team_credential_provider_model",
                    resourceId: randomUUID(),
                    teamId: randomUUID(),
                    expectedResourceRevision: 1,
                    agentTargetKey: "agent:happier.agent.codex/codex",
                    modelId: "gpt-5",
                    deliveryMode: "brokered",
                },
                application: {
                    agentTargetKey: "agent:happier.agent.codex/codex",
                    implementationIdentity: { pluginId: "happier.provider.openai", localId: "openai" },
                    endpointTemplateId: "responses",
                    protocol: "openai-responses",
                },
                sourceRevision: "source-revision-1",
                plannedSession: { primaryTeamId: null, teamVisibilityTeamIds: [] },
            },
            authentication: auth,
            readProviderProjection: async () => null,
            readCurrentPresence: async () => ({ state: "known" as const, machineIds: new Set<string>() }),
            readPoolSourceEligibility: async () => ({ eligibleMachineIds: new Set<string>(), reasons: new Map<string, string>() }),
            signal: new AbortController().signal,
        });
        expect(res.status).toBe("unavailable");

        const activationSelects = observedStatements.filter(
            (sql) => /^\s*SELECT\b/i.test(sql) && /[`"]EphemeralRunnerActivation[`"]/.test(sql),
        );
        expect(activationSelects.length).toBeGreaterThanOrEqual(2);
        // Preflight initial check selects creatorAccountId (+ Prisma PK id -> 2 cols instead of 26 cols / 10 blobs)
        expect(countProjectedColumns(extractSelectClause(activationSelects[0]!))).toBeLessThanOrEqual(2);
        // Fenced read drops unused blobs (claim, consent, readiness, artifact)
        const fencedClause = extractSelectClause(activationSelects[1]!);
        expect(countProjectedColumns(fencedClause)).toBeLessThanOrEqual(12);
        expect(fencedClause).not.toMatch(/[`"]claim[`"]|[`"]consent[`"]|[`"]readiness[`"]|[`"]artifact[`"]/) ;

        observedStatements.length = 0;
        const proj = await inTx((tx) => readRunnerBrokerReadinessProjectionInTx(tx, {
            activationId,
            selection: {
                v: 1,
                resourceId: randomUUID(),
                revision: 1,
                brokerMachineId: randomUUID(),
                sourceRevision: "source-revision-1",
                application: {
                    agentTargetKey: "agent:happier.agent.codex/codex",
                    implementationIdentity: { pluginId: "happier.provider.openai", localId: "openai" },
                    endpointTemplateId: "responses",
                    protocol: "openai-responses",
                },
            },
        }));
        expect(proj).toBeNull();
        const authSelects = observedStatements.filter(
            (sql) => /^\s*SELECT\b/i.test(sql) && /[`"]EphemeralRunnerActivation[`"]/.test(sql),
        );
        expect(authSelects.length).toBe(1);
        // 4 requested cols + Prisma PK id = 5 cols (down from 26 cols / 10 blobs)
        expect(countProjectedColumns(extractSelectClause(authSelects[0]!))).toBeLessThanOrEqual(5);
    });

    it("narrows Machine SELECT projections in transitionMachineContentKeyInTx", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const machineId = randomUUID();
        const plainMetadata = encodePlainMachineStoredContent({ host: "w75-host", pad: "M".repeat(2048) });
        const plainDaemonState = encodePlainMachineStoredContent({ status: "running", pad: "D".repeat(2048) });
        await db.machine.create({
            data: {
                id: machineId,
                accountId: owner.id,
                kind: "persistent",
                metadata: plainMetadata,
                metadataVersion: 2,
                daemonState: plainDaemonState,
                daemonStateVersion: 3,
                dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64")),
            },
        });

        observedStatements.length = 0;
        const outcome = await inTx((tx) => transitionMachineContentKeyInTx({
            tx,
            accountId: owner.id,
            input: {
                machineId,
                expected: {
                    dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64").toString("base64"),
                    metadataVersion: 99,
                    daemonStateVersion: 3,
                },
                next: {
                    dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64").toString("base64"),
                    metadata: plainMetadata,
                    daemonState: plainDaemonState,
                },
            },
        }));
        expect(outcome.kind).toBe("conflict");

        const machineSelects = observedStatements.filter(
            (sql) => /^\s*SELECT\b/i.test(sql) && /FROM\s+(?:[`"]main[`"]\.)?[`"]Machine[`"]/.test(sql),
        );
        expect(machineSelects.length).toBeGreaterThanOrEqual(1);
        for (const sql of machineSelects) {
            const clause = extractSelectClause(sql);
            expect(countProjectedColumns(clause)).toBeLessThanOrEqual(13);
            expect(clause).not.toMatch(/[`"]operationProtocolCapabilities[`"]|[`"]maintenancePolicyV1[`"]|[`"]contentRootUpgradeV1[`"]/) ;
        }
    });

    it("narrows discarded UPDATE/CREATE/UPSERT/DELETE RETURNING clauses to primary key only across wide tables", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain", username: "w75owner" } });
        const sessionId = randomUUID();
        await db.session.create({
            data: {
                id: sessionId,
                tag: "w75-tag-" + sessionId,
                accountId: owner.id,
                active: true,
                metadata: encodePlainSessionStoredContent({ path: "/tmp/w75" }),
                metadataVersion: 1,
                agentState: encodePlainSessionStoredContent({}),
                agentStateVersion: 1,
                encryptionMode: "plain",
            },
        });
        const taskRowId = randomUUID();
        const discussionId = taskDiscussionId(taskRowId);
        await db.discussion.create({
            data: {
                id: discussionId,
                ownerAccountId: owner.id,
                createdByAccountId: owner.id,
                encryptionMode: "plain",
                creationLocalId: randomUUID(),
                titleContent: { t: "plain", v: "W75 Discussion" },
                dataEncryptionKey: new Uint8Array([0]),
                creationEqualityEvidenceV1: { kind: "plainDigest", digest: "w75" },
                lastMessageAt: new Date(),
            },
        });

        observedStatements.length = 0;

        const endResult = await applyReleasedUiV021SessionEnd({
            sessionId,
            observedAt: Date.now() + 10_000,
            accountId: owner.id,
        });
        expect(endResult.status).toBe("applied");

        await inTx(async (tx) => {
            await recordTermsAcceptanceInTx(tx, {
                accountId: owner.id,
                version: HAPPIER_CLOUD_TERMS_VERSION,
                context: "signup",
                acceptedAt: new Date(),
            });
            await claimHomeOwnerInTx(tx, {
                targetAccountId: owner.id,
                via: "deployment_command",
            });
            await changeUsernameInTx(tx, owner.id, { kind: "release" });
        });

        await inTx(async (tx) => {
            await attachDiscussionFollowSourceInTx(tx, {
                destinationSessionId: sessionId,
                discussionId,
            });
            await retainSuppressedFollowInputInTx(tx, {
                destinationSessionId: sessionId,
                localId: "w75-local-" + randomUUID(),
                content: { t: "plain", v: { role: "user", content: { type: "text", text: "muted" } } } as never,
                requestedAction: { kind: "send_message" } as never,
                receipt: { v: 1, origin: "discussion_follow" } as never,
                position: 1,
            });
        });

        const deleted = await inTx((tx) => deleteTaskDiscussionInTx(tx, {
            taskRowId,
            ownerAccountId: owner.id,
            audienceAccountIds: [owner.id],
        }));
        expect(deleted).toBe(true);

        const checks: Array<{ label: string; pattern: RegExp; expectedCol: string; maxCols: number }> = [
            { label: "Session.update", pattern: /^UPDATE\s+(?:[`"]main[`"]\.)?[`"]Session[`"](?=\s)/i, expectedCol: "id", maxCols: 1 },
            { label: "Account.update", pattern: /^UPDATE\s+(?:[`"]main[`"]\.)?[`"]Account[`"](?=\s)/i, expectedCol: "id", maxCols: 2 },
            { label: "SessionPendingMessage.create", pattern: /^INSERT\s+INTO\s+(?:[`"]main[`"]\.)?[`"]SessionPendingMessage[`"](?=\s)/i, expectedCol: "id", maxCols: 1 },
            { label: "SessionFollowEdge.upsert", pattern: /^INSERT\s+INTO\s+(?:[`"]main[`"]\.)?[`"]SessionFollowEdge[`"](?=\s)/i, expectedCol: "sourceKey", maxCols: 3 },
            { label: "Discussion.delete", pattern: /^DELETE\s+FROM\s+(?:[`"]main[`"]\.)?[`"]Discussion[`"](?=\s)/i, expectedCol: "id", maxCols: 1 },
        ];

        for (const check of checks) {
            const matching = observedStatements.filter((sql) => check.pattern.test(sql.trim()) && /\bRETURNING\b/i.test(sql));
            if (check.label === "Discussion.delete" && matching.length === 0) {
                const delStmts = observedStatements.filter((sql) => check.pattern.test(sql.trim()));
                expect(delStmts.length, check.label).toBeGreaterThanOrEqual(1);
                const discSelects = observedStatements.filter((sql) => /^\s*SELECT\b/i.test(sql) && /FROM\s+(?:[`"]main[`"]\.)?[`"]Discussion[`"](?=\s)/i.test(sql));
                for (const sel of discSelects) {
                    expect(countProjectedColumns(extractSelectClause(sel)), `${check.label} pre-delete SELECT`).toBeLessThanOrEqual(3);
                }
                continue;
            }
            expect(matching.length, check.label).toBeGreaterThanOrEqual(1);
            for (const sql of matching) {
                const returning = extractReturningClause(sql);
                expect(countProjectedColumns(returning), `${check.label}: ${returning}`).toBeLessThanOrEqual(check.maxCols);
                expect(returning, check.label).toContain(check.expectedCol);
            }
            if (check.label === "Account.update") {
                const singleColCount = matching.filter((sql) => countProjectedColumns(extractReturningClause(sql)) === 1).length;
                expect(singleColCount, "Account.update discarded single-col RETURNING id count").toBeGreaterThanOrEqual(3);
            }
        }
    });
});
