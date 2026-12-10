import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchSessionLeavingPage } from "./session/apiSessionLeaving";
import {
    expireServerFeaturesSnapshotForReconnect,
    getServerFeaturesSnapshot,
    resetServerFeaturesClientForTests,
} from "./capabilities/serverFeaturesClient";
import { upsertAndActivateServer } from "@/sync/domains/server/serverRuntime";
import { resetRuntimeFetch, setRuntimeFetch } from "@/sync/http/client";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("W79 Network Wire & Semantic Over-Fetch (UI)", () => {
    afterEach(() => {
        resetServerFeaturesClientForTests();
        resetRuntimeFetch();
        vi.restoreAllMocks();
    });

    it("F1-UI: fetchSessionLeavingPage requests projection=ids on /v2/sessions/leaving", async () => {
        const seenPaths: string[] = [];
        const result = await fetchSessionLeavingPage(undefined, undefined, async (path) => {
            seenPaths.push(path);
            return Response.json({
                rule: { retentionDays: 60, noticeDays: 7, floorAt: 0 },
                count: 1,
                newestLeavesAt: 999,
                sessions: [{ id: "s1", leavesAt: 999 }],
                nextCursor: null,
            });
        });
        expect(result.kind).toBe("page");
        expect(seenPaths).toHaveLength(1);
        const url = new URL(seenPaths[0]!, "https://home.example.test");
        expect(url.pathname).toBe("/v2/sessions/leaving");
        expect(url.searchParams.get("projection")).toBe("ids");
    });

    it("F2-UI & F3-UI: narrow profile callers send connected-accounts-v1 Accept or projection=self", () => {
        const readinessSrc = readFileSync(
            resolve(process.cwd(), "sources/sync/ops/connectedAccounts/readControllerConnectedAccountReadiness.ts"),
            "utf8",
        );
        expect(readinessSrc).toContain("application/json;happier-account-profile-projection=connected-accounts-v1");

        const lifecycleSrc = readFileSync(
            resolve(process.cwd(), "sources/sync/ops/actions/accountLifecycleActionDeps.ts"),
            "utf8",
        );
        expect(lifecycleSrc).toContain("application/json;happier-account-profile-projection=connected-accounts-v1");

        const bootstrapSrc = readFileSync(
            resolve(process.cwd(), "sources/components/personalHome/bootstrap/usePersonalHomeBootstrapRuntime.tsx"),
            "utf8",
        );
        expect(bootstrapSrc).toContain("/v1/account/profile?projection=self");
    });

    it("F10-UI: UI serverFeaturesClient sends If-None-Match after reconnect expiry and reuses snapshot on 304 (0 body bytes)", async () => {
        const serverUrl = "http://w79-ui-features.example.test";
        await upsertAndActivateServer({ serverUrl });
        const etag = "\"w79-ui-features-etag-v1\"";
        const body = JSON.stringify({
            features: { voice: { enabled: true } },
            capabilities: { serverIdentity: { serverIdentityId: "srv_w79_ui" } },
        });
        const seenIfNoneMatch: Array<string | null> = [];
        const responseBytes: number[] = [];

        setRuntimeFetch(async (_input, init) => {
            const inm = new Headers(init?.headers).get("if-none-match");
            seenIfNoneMatch.push(inm);
            if (inm === etag) {
                responseBytes.push(0);
                return new Response(null, { status: 304, headers: { etag } });
            }
            responseBytes.push(Buffer.byteLength(body, "utf8"));
            return new Response(body, { status: 200, headers: { "content-type": "application/json", etag } });
        });

        const first = await getServerFeaturesSnapshot({ force: true });
        expect(first.status).toBe("ready");

        expireServerFeaturesSnapshotForReconnect({ serverId: "srv_w79_ui" });
        const second = await getServerFeaturesSnapshot({ serverId: "srv_w79_ui" });
        console.log(`[W79-METRIC] F10 UI features reconnect: bytes=${JSON.stringify(responseBytes)} inm=${JSON.stringify(seenIfNoneMatch)}`);
        expect(second.status).toBe("ready");
        expect(seenIfNoneMatch).toEqual([null, etag]);
        expect(responseBytes[1]).toBe(0);
    });
});
