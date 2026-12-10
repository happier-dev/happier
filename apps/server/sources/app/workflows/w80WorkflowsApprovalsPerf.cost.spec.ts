import { beforeAll, describe, expect, it, vi } from "vitest";
import {
    GENERAL_PLUGIN_PERMISSION_SUBJECT_V1,
    PluginPermissionGrantListActionInputV1Schema,
    PluginPermissionGrantListActionOutputV1Schema,
    type PluginPermissionGrantV1,
} from "@happier-dev/protocol/plugins/permissions/grants";
import { initDbSqlite } from "@/storage/db";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { projectWorkflowRunKeysFromOwnerInTx, readWorkflowRunKeyProjectionsInTx } from "./workflowRunAccess";
import { createPluginPermissionGrantOperations } from "../plugins/permissions/operations";
import { readReviewSeenBeforeInTx } from "../reviews/reviewListService";

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(async () => {
    process.env.HAPPIER_DB_PROVIDER = "sqlite";
    process.env.DATABASE_URL = "file:/tmp/w80-unused-unit-runtime.sqlite";
    await initDbSqlite();
});

describe("W80 Corridors 2 & 3 — Workflows, Permissions & Reviews cost contracts", () => {
    it("uses narrow select on workflowRunDataKeyEnvelope.findMany in single and batch key projections", async () => {
        const findManyCalls: any[] = [];
        const binding = createSignedAccountContentBinding();
        const ownerAccount = {
            id: "acc-1",
            seq: 1,
            ...binding,
            encryptionMode: "e2ee",
        };
        const tx = {
            workflowRunDataKeyEnvelope: {
                findMany: vi.fn(async (args: any) => {
                    findManyCalls.push(args);
                    return [];
                }),
            },
            automationRun: {
                findMany: vi.fn(async () => [
                    { id: "run-1", accountId: "acc-1", sourceArtifactId: null, visibleTeamId: null, workflowCustodyState: "pending", account: { encryptionMode: "e2ee" } },
                    { id: "run-2", accountId: "acc-1", sourceArtifactId: null, visibleTeamId: null, workflowCustodyState: "pending", account: { encryptionMode: "e2ee" } },
                ]),
            },
            account: {
                findMany: vi.fn(async () => [ownerAccount]),
            },
        } as any;

        await projectWorkflowRunKeysFromOwnerInTx(tx, {
            actorAccountId: "acc-1",
            runId: "run-1",
            row: { accountId: "acc-1", sourceArtifactId: null, visibleTeamId: null },
            ownerAccount,
        });
        await readWorkflowRunKeyProjectionsInTx(tx, { actorAccountId: "acc-1", runIds: ["run-1", "run-2"] });

        expect(findManyCalls.length).toBe(2);
        expect(findManyCalls[0]?.select).toBeDefined();
        expect(findManyCalls[1]?.select).toEqual({
            runId: true,
            recipientAccountId: true,
            recipientContentPublicKeyFingerprint: true,
            encryptedDataKey: true,
        });
    });

    it("does not re-parse already-admitted store rows via PluginPermissionGrantListActionOutputV1Schema on list()", async () => {
        const grants: PluginPermissionGrantV1[] = Array.from({ length: 50 }, (_, i) => ({
            v: 1,
            id: `grant-${i}`,
            accountId: "acc-1",
            pluginId: "happier.review.coderabbit",
            capability: "reviews.comments.write.direct",
            targetScope: { kind: "project", projectId: "proj-1" },
            subject: GENERAL_PLUGIN_PERMISSION_SUBJECT_V1,
            authoritySource: { kind: "machine_installation", machineId: "m-1", installationId: "inst-1" },
            status: "active",
            requestId: `req-${i}`,
            grantedByUserId: "user-1",
            grantedAt: 1000 + i,
            createdAt: 1000 + i,
            updatedAt: 1000 + i,
        }));
        const store = {
            list: vi.fn(async () => ({ grants, pendingRequests: [] })),
            findActiveGrant: vi.fn(async () => null),
            findPendingRequest: vi.fn(async () => null),
            getRequest: vi.fn(async () => null),
            getGrant: vi.fn(async () => grants[0]!),
            createPendingRequest: vi.fn(async () => {}),
            grantPendingRequest: vi.fn(async () => {}),
            resolvePendingRequestWithExistingGrant: vi.fn(async () => {}),
            revokeGrant: vi.fn(async () => {}),
            dismissPendingRequest: vi.fn(async () => {}),
        };
        const parseSpy = vi.spyOn(PluginPermissionGrantListActionOutputV1Schema, "parse");
        try {
            const ops = createPluginPermissionGrantOperations(store);
            const input = PluginPermissionGrantListActionInputV1Schema.parse({ limit: 50 });
            const res = await ops.list({ accountId: "acc-1", input });
            expect(res.grants).toHaveLength(50);
            expect(parseSpy).toHaveBeenCalledTimes(0);
        } finally {
            parseSpy.mockRestore();
        }
    });

    it("overlaps readArtifactCandidateAccessInTx and selected artifact lookup in readReviewSeenBeforeInTx", async () => {
        let inFlight = 0;
        let peakInFlight = 0;
        const track = async <T>(fn: () => Promise<T>): Promise<T> => {
            inFlight += 1;
            if (inFlight > peakInFlight) peakInFlight = inFlight;
            await delay(15);
            try { return await fn(); } finally { inFlight -= 1; }
        };
        const tx = {
            $queryRaw: vi.fn((() => { let call = 0; return () => { call += 1; return call === 1 ? Promise.resolve([{ id: "rev-1" }]) : track(async () => []); }; })()),
            teamMembership: { findMany: vi.fn(() => track(async () => [])) },
            teamGroupMembership: { findMany: vi.fn(() => track(async () => [])) },
            artifactGrant: { findMany: vi.fn(() => track(async () => [])) },
            artifactSharedFolder: { findMany: vi.fn(() => track(async () => [])) },
            artifact: {
                findFirst: vi.fn(() => track(async () => null)),
                findMany: vi.fn(async () => []),
            },
        } as any;

        const result = await readReviewSeenBeforeInTx(tx, {
            actorAccountId: "acc-1",
            reviewId: "rev-1",
            findingIdentity: "finding-1",
        });
        expect(result.matches).toEqual([]);
        expect(peakInFlight).toBeGreaterThanOrEqual(2);
    });
});
