import { beforeAll, describe, expect, it, vi } from "vitest";
import {
    GENERAL_PLUGIN_PERMISSION_SUBJECT_V1,
    PluginPermissionGrantListActionInputV1Schema,
    PluginPermissionGrantListActionOutputV1Schema,
    type PluginPermissionGrantV1,
} from "@happier-dev/protocol/plugins/permissions/grants";
import { initDbSqlite } from "@/storage/db";
import { createPluginPermissionGrantOperations } from "../plugins/permissions/operations";

beforeAll(async () => {
    process.env.HAPPIER_DB_PROVIDER = "sqlite";
    process.env.DATABASE_URL = "file:/tmp/w80-unused-unit-runtime.sqlite";
    await initDbSqlite();
});

describe("W80 Corridors 2 & 3 — Workflows, Permissions & Reviews cost contracts", () => {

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
});
