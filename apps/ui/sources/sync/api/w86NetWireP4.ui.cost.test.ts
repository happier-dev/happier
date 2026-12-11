import { afterEach, describe, expect, it, vi } from "vitest";
import "@/sync/domains/state/storage";
import { fetchSessionListPageCompat } from "@/sync/engine/sessions/sessionHttpCompat";
import { fetchAndApplySessions } from "@/sync/engine/sessions/sessionSnapshot";
import { fetchFeed } from "@/sync/api/social/apiFeed";
import { getFriendsList, getUserProfile } from "@/sync/api/social/apiFriends";
import { upsertAndActivateServer } from "@/sync/domains/server/serverRuntime";
import {
    bindHttpConditionalTransportScope,
    resetHttpConditionalCacheForTests,
} from "@/sync/api/httpConditionalCache";

describe("W86 Net Wire Right-Sizing P4 (UI ETag/304 & coalescing cost contracts)", () => {
    afterEach(() => {
        resetHttpConditionalCacheForTests();
        vi.restoreAllMocks();
    });

    it("fetchSessionListPageCompat sends If-None-Match on calls 2..5 even when callers wrap a fresh request callback per call (sessionSnapshot / presence shape)", async () => {
        const sentHeaders: Array<string | null> = [];
        const backingTransport = vi.fn(async (_path: string, init: RequestInit) => {
            const headers = new Headers(init.headers);
            const inm = headers.get("if-none-match");
            sentHeaders.push(inm);
            if (inm === "\"sess-list-etag-1\"") {
                return new Response(null, { status: 304, headers: { etag: "\"sess-list-etag-1\"" } });
            }
            return new Response(JSON.stringify({
                sessions: [],
                nextCursor: null,
                hasNext: false,
            }), {
                status: 200,
                headers: { "content-type": "application/json", etag: "\"sess-list-etag-1\"" },
            });
        });

        for (let i = 0; i < 5; i += 1) {
            // Mirrors sessionSnapshot.ts:1533-1539 and syncEngine.ts:2499 / 4865 building a brand-new wrapper per call.
            const freshWrapper = (path: string, init: RequestInit) => backingTransport(path, { ...init });
            const page = await fetchSessionListPageCompat({
                request: freshWrapper,
                token: "tok-ui-sess-fresh-wrapper",
                limit: 50,
            });
            expect(page.sessions).toEqual([]);
        }

        expect(sentHeaders).toEqual([
            null,
            "\"sess-list-etag-1\"",
            "\"sess-list-etag-1\"",
            "\"sess-list-etag-1\"",
            "\"sess-list-etag-1\"",
        ]);
    });

    it("fetchFeed coalesces 4-way concurrent burst and hits 304 on calls 2..5 with fresh request callbacks per call", async () => {
        const sentHeaders: Array<string | null> = [];
        const backingTransport = vi.fn(async (_path: string, init?: RequestInit) => {
            const headers = new Headers(init?.headers);
            const inm = headers.get("if-none-match");
            sentHeaders.push(inm);
            if (inm === "\"feed-etag-fresh-1\"") {
                return new Response(null, { status: 304, headers: { etag: "\"feed-etag-fresh-1\"" } });
            }
            await new Promise((r) => setTimeout(r, 15));
            return new Response(JSON.stringify({ items: [], hasMore: false }), {
                status: 200,
                headers: { "content-type": "application/json", etag: "\"feed-etag-fresh-1\"" },
            });
        });

        const creds = { token: "tok-ui-feed-fresh-1", secret: "sec" };
        // 4 concurrent calls each passing a fresh request wrapper (matches syncEngine.createAppliedTransportRequest)
        const burst = await Promise.all(
            Array.from({ length: 4 }, () =>
                fetchFeed(creds, {
                    limit: 20,
                    retry: "none",
                    request: (path, init) => backingTransport(path, init),
                }),
            ),
        );
        for (const r of burst) expect(r.items).toEqual([]);
        expect(backingTransport).toHaveBeenCalledTimes(1);

        // 4 subsequent refreshes each passing a fresh request wrapper
        for (let i = 0; i < 4; i += 1) {
            const r = await fetchFeed(creds, {
                limit: 20,
                retry: "none",
                request: (path, init) => backingTransport(path, init),
            });
            expect(r.items).toEqual([]);
        }
        expect(backingTransport).toHaveBeenCalledTimes(5);
        expect(sentHeaders).toEqual([
            null,
            "\"feed-etag-fresh-1\"",
            "\"feed-etag-fresh-1\"",
            "\"feed-etag-fresh-1\"",
            "\"feed-etag-fresh-1\"",
        ]);
    });

    it("getFriendsList and getUserProfile coalesce concurrent calls and hit 304 on calls 2..5 with fresh request callbacks per call", async () => {
        const friendsInm: Array<string | null> = [];
        const userInm: Array<string | null> = [];
        const backingTransport = vi.fn(async (path: string, init?: RequestInit) => {
            const headers = new Headers(init?.headers);
            const inm = headers.get("if-none-match");
            if (path === "/v1/friends") {
                friendsInm.push(inm);
                if (inm === "\"friends-etag-fresh-1\"") {
                    return new Response(null, { status: 304, headers: { etag: "\"friends-etag-fresh-1\"" } });
                }
                await new Promise((r) => setTimeout(r, 15));
                return new Response(JSON.stringify({ friends: [] }), {
                    status: 200,
                    headers: { "content-type": "application/json", etag: "\"friends-etag-fresh-1\"" },
                });
            }
            userInm.push(inm);
            if (inm === "\"user-etag-fresh-1\"") {
                return new Response(null, { status: 304, headers: { etag: "\"user-etag-fresh-1\"" } });
            }
            await new Promise((r) => setTimeout(r, 15));
            return new Response(JSON.stringify({
                user: {
                    id: "u1",
                    firstName: "Ada",
                    lastName: null,
                    username: "ada",
                    avatar: null,
                    bio: null,
                    publicKey: null,
                    status: "friend",
                },
            }), {
                status: 200,
                headers: { "content-type": "application/json", etag: "\"user-etag-fresh-1\"" },
            });
        });

        const creds = { token: "tok-ui-friends-fresh-1", secret: "sec" };
        const friendsBurst = await Promise.all(
            Array.from({ length: 4 }, () =>
                getFriendsList(creds, { retry: "none", request: (p, i) => backingTransport(p, i) }),
            ),
        );
        for (const f of friendsBurst) expect(f).toEqual([]);
        for (let i = 0; i < 4; i += 1) {
            expect(await getFriendsList(creds, { retry: "none", request: (p, i) => backingTransport(p, i) })).toEqual([]);
        }
        expect(friendsInm).toEqual([
            null,
            "\"friends-etag-fresh-1\"",
            "\"friends-etag-fresh-1\"",
            "\"friends-etag-fresh-1\"",
            "\"friends-etag-fresh-1\"",
        ]);

        const userBurst = await Promise.all(
            Array.from({ length: 4 }, () =>
                getUserProfile(creds, "u1", { retry: "none", request: (p, i) => backingTransport(p, i) }),
            ),
        );
        for (const u of userBurst) expect(u?.id).toBe("u1");
        for (let i = 0; i < 4; i += 1) {
            const u = await getUserProfile(creds, "u1", { retry: "none", request: (p, i) => backingTransport(p, i) });
            expect(u?.id).toBe("u1");
        }
        expect(userInm).toEqual([
            null,
            "\"user-etag-fresh-1\"",
            "\"user-etag-fresh-1\"",
            "\"user-etag-fresh-1\"",
            "\"user-etag-fresh-1\"",
        ]);
        // 5 calls for friends (4->1 + 4x304) + 5 calls for user (4->1 + 4x304) = 10 total
        expect(backingTransport).toHaveBeenCalledTimes(10);
    });

    it("never reuses another Account's validator or in-flight request across Account switches", async () => {
        const seenInmByToken = new Map<string, Array<string | null>>();
        const backingTransport = vi.fn(async (path: string, init?: RequestInit) => {
            const headers = new Headers(init?.headers);
            const auth = headers.get("authorization") ?? "";
            const inm = headers.get("if-none-match");
            const key = `${auth}|${path}`;
            const list = seenInmByToken.get(key) ?? [];
            list.push(inm);
            seenInmByToken.set(key, list);

            const etag = auth.includes("tok-acct-A") ? "\"etag-acct-A\"" : "\"etag-acct-B\"";
            if (inm === etag) {
                return new Response(null, { status: 304, headers: { etag } });
            }
            await new Promise((r) => setTimeout(r, 10));
            if (path.startsWith("/v2/sessions")) {
                return new Response(JSON.stringify({ sessions: [], nextCursor: null, hasNext: false }), {
                    status: 200,
                    headers: { "content-type": "application/json", etag },
                });
            }
            if (path.startsWith("/v1/feed")) {
                return new Response(JSON.stringify({ items: [], hasMore: false }), {
                    status: 200,
                    headers: { "content-type": "application/json", etag },
                });
            }
            return new Response(JSON.stringify({ friends: [] }), {
                status: 200,
                headers: { "content-type": "application/json", etag },
            });
        });

        const credsA = { token: "tok-acct-A", secret: "sec-a" };
        const credsB = { token: "tok-acct-B", secret: "sec-b" };

        // Concurrent cross-Account reads must NOT coalesce into one request
        await Promise.all([
            fetchFeed(credsA, { limit: 20, retry: "none", request: (p, i) => backingTransport(p, i) }),
            fetchFeed(credsB, { limit: 20, retry: "none", request: (p, i) => backingTransport(p, i) }),
        ]);
        expect(seenInmByToken.get("Bearer tok-acct-A|/v1/feed?limit=20")).toEqual([null]);
        expect(seenInmByToken.get("Bearer tok-acct-B|/v1/feed?limit=20")).toEqual([null]);

        // Sequential Account A -> Account B on sessions & friends must NOT leak ETag
        await fetchSessionListPageCompat({ request: (p, i) => backingTransport(p, i), token: credsA.token, limit: 50 });
        await fetchSessionListPageCompat({ request: (p, i) => backingTransport(p, i), token: credsB.token, limit: 50 });
        expect(seenInmByToken.get("Bearer tok-acct-A|/v2/sessions?limit=50")).toEqual([null]);
        expect(seenInmByToken.get("Bearer tok-acct-B|/v2/sessions?limit=50")).toEqual([null]);

        await getFriendsList(credsA, { retry: "none", request: (p, i) => backingTransport(p, i) });
        await getFriendsList(credsB, { retry: "none", request: (p, i) => backingTransport(p, i) });
        expect(seenInmByToken.get("Bearer tok-acct-A|/v1/friends")).toEqual([null]);
        expect(seenInmByToken.get("Bearer tok-acct-B|/v1/friends")).toEqual([null]);
    });

    it("never reuses another Home's validator after a Home switch (and invalidates when returning to prior Home with new generation)", async () => {
        const sentByHome: Array<{ home: string; path: string; inm: string | null }> = [];
        let activeHomeLabel = "home-A";
        const backingTransport = vi.fn(async (path: string, init?: RequestInit) => {
            const headers = new Headers(init?.headers);
            const inm = headers.get("if-none-match");
            sentByHome.push({ home: activeHomeLabel, path, inm });
            const etag = `"etag-${activeHomeLabel}"`;
            if (inm === etag) {
                return new Response(null, { status: 304, headers: { etag } });
            }
            if (path.startsWith("/v2/sessions")) {
                return new Response(JSON.stringify({ sessions: [], nextCursor: null, hasNext: false }), {
                    status: 200,
                    headers: { "content-type": "application/json", etag },
                });
            }
            if (path.startsWith("/v1/feed")) {
                return new Response(JSON.stringify({ items: [], hasMore: false }), {
                    status: 200,
                    headers: { "content-type": "application/json", etag },
                });
            }
            return new Response(JSON.stringify({ friends: [] }), {
                status: 200,
                headers: { "content-type": "application/json", etag },
            });
        });

        const creds = { token: "tok-home-switch-same-token", secret: "sec" };
        await upsertAndActivateServer({ serverUrl: "https://home-a-w87.example.test", name: "Home A" });
        activeHomeLabel = "home-A";

        // Warm cache on Home A + confirm hit on Home A
        await fetchSessionListPageCompat({ request: (p, i) => backingTransport(p, i), token: creds.token, limit: 50 });
        await fetchSessionListPageCompat({ request: (p, i) => backingTransport(p, i), token: creds.token, limit: 50 });
        await fetchFeed(creds, { limit: 20, retry: "none", request: (p, i) => backingTransport(p, i) });
        await fetchFeed(creds, { limit: 20, retry: "none", request: (p, i) => backingTransport(p, i) });
        await getFriendsList(creds, { retry: "none", request: (p, i) => backingTransport(p, i) });
        await getFriendsList(creds, { retry: "none", request: (p, i) => backingTransport(p, i) });

        // Switch to Home B with the same bearer token -> MUST send null If-None-Match on all 3 routes
        await upsertAndActivateServer({ serverUrl: "https://home-b-w87.example.test", name: "Home B" });
        activeHomeLabel = "home-B";
        await fetchSessionListPageCompat({ request: (p, i) => backingTransport(p, i), token: creds.token, limit: 50 });
        await fetchFeed(creds, { limit: 20, retry: "none", request: (p, i) => backingTransport(p, i) });
        await getFriendsList(creds, { retry: "none", request: (p, i) => backingTransport(p, i) });

        // Switch back to Home A (new generation!) -> MUST NOT reuse stale pre-switch Home A validator
        await upsertAndActivateServer({ serverUrl: "https://home-a-w87.example.test", name: "Home A" });
        activeHomeLabel = "home-A-gen2";
        await fetchSessionListPageCompat({ request: (p, i) => backingTransport(p, i), token: creds.token, limit: 50 });
        await fetchFeed(creds, { limit: 20, retry: "none", request: (p, i) => backingTransport(p, i) });
        await getFriendsList(creds, { retry: "none", request: (p, i) => backingTransport(p, i) });

        expect(sentByHome).toEqual([
            { home: "home-A", path: "/v2/sessions?limit=50", inm: null },
            { home: "home-A", path: "/v2/sessions?limit=50", inm: "\"etag-home-A\"" },
            { home: "home-A", path: "/v1/feed?limit=20", inm: null },
            { home: "home-A", path: "/v1/feed?limit=20", inm: "\"etag-home-A\"" },
            { home: "home-A", path: "/v1/friends", inm: null },
            { home: "home-A", path: "/v1/friends", inm: "\"etag-home-A\"" },
            { home: "home-B", path: "/v2/sessions?limit=50", inm: null },
            { home: "home-B", path: "/v1/feed?limit=20", inm: null },
            { home: "home-B", path: "/v1/friends", inm: null },
            { home: "home-A-gen2", path: "/v2/sessions?limit=50", inm: null },
            { home: "home-A-gen2", path: "/v1/feed?limit=20", inm: null },
            { home: "home-A-gen2", path: "/v1/friends", inm: null },
        ]);
    });

    it("fetchAndApplySessions ordinary snapshot sends If-None-Match on calls 2..5 and isolates explicit non-active Homes", async () => {
        const sentHeaders: Array<{ serverId: string; inm: string | null }> = [];
        const makeBacking = (serverId: string, etag: string) =>
            vi.fn(async (_path: string, init: RequestInit) => {
                const inm = new Headers(init.headers).get("if-none-match");
                sentHeaders.push({ serverId, inm });
                if (inm === etag) {
                    return new Response(null, { status: 304, headers: { etag } });
                }
                return new Response(JSON.stringify({ sessions: [], nextCursor: null, hasNext: false }), {
                    status: 200,
                    headers: { "content-type": "application/json", etag },
                });
            });

        const transportA = makeBacking("srv-snap-A", "\"snap-etag-A\"");
        const transportB = makeBacking("srv-snap-B", "\"snap-etag-B\"");
        const creds = { token: "tok-snap-ordinary-1", secret: "sec" };
        const fakeEncryption = {
            decryptEncryptionKey: async () => null,
            initializeSessions: async () => {},
            getSessionEncryption: () => null,
        } as unknown as Parameters<typeof fetchAndApplySessions>[0]["encryption"];

        for (let i = 0; i < 5; i += 1) {
            const freshReqA = bindHttpConditionalTransportScope(
                (path: string, init?: RequestInit) => transportA(path, init ?? {}),
                { serverId: "srv-snap-A", endpointUrl: "https://snap-a.example.test" },
            );
            await fetchAndApplySessions({
                credentials: creds,
                encryption: fakeEncryption,
                sessionDataKeys: new Map(),
                request: freshReqA,
                serverId: "srv-snap-A",
                applySessions: () => {},
                log: { log: () => {} },
            });
        }

        // Calling a second explicit Home with the same token must NOT reuse srv-snap-A's validator
        const freshReqB = bindHttpConditionalTransportScope(
            (path: string, init?: RequestInit) => transportB(path, init ?? {}),
            { serverId: "srv-snap-B", endpointUrl: "https://snap-b.example.test" },
        );
        await fetchAndApplySessions({
            credentials: creds,
            encryption: fakeEncryption,
            sessionDataKeys: new Map(),
            request: freshReqB,
            serverId: "srv-snap-B",
            applySessions: () => {},
            log: { log: () => {} },
        });

        expect(sentHeaders).toEqual([
            { serverId: "srv-snap-A", inm: null },
            { serverId: "srv-snap-A", inm: "\"snap-etag-A\"" },
            { serverId: "srv-snap-A", inm: "\"snap-etag-A\"" },
            { serverId: "srv-snap-A", inm: "\"snap-etag-A\"" },
            { serverId: "srv-snap-A", inm: "\"snap-etag-A\"" },
            { serverId: "srv-snap-B", inm: null },
        ]);
    });
});
