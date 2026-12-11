import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchSessionListPageCompat } from "@/sync/engine/sessions/sessionHttpCompat";
import { fetchFeed } from "@/sync/api/social/apiFeed";
import { getFriendsList, getUserProfile } from "@/sync/api/social/apiFriends";

describe("W86 Net Wire Right-Sizing P4 (UI ETag/304 & coalescing cost contracts)", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("fetchSessionListPageCompat sends If-None-Match and serves cached parsed page on 304 (0 B body)", async () => {
        const sentHeaders: Array<string | null> = [];
        const request = vi.fn(async (_path: string, init: RequestInit) => {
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

        const first = await fetchSessionListPageCompat({
            request,
            token: "tok-ui-sess-1",
            limit: 50,
        });
        const second = await fetchSessionListPageCompat({
            request,
            token: "tok-ui-sess-1",
            limit: 50,
        });

        expect(first.sessions).toEqual([]);
        expect(second.sessions).toEqual([]);
        expect(sentHeaders).toEqual([null, "\"sess-list-etag-1\""]);
    });

    it("fetchFeed coalesces concurrent identical reads (N->1) and hits 304 on repeat polls", async () => {
        const sentHeaders: Array<string | null> = [];
        const request = vi.fn(async (_path: string, init?: RequestInit) => {
            const headers = new Headers(init?.headers);
            const inm = headers.get("if-none-match");
            sentHeaders.push(inm);
            if (inm === "\"feed-etag-1\"") {
                return new Response(null, { status: 304, headers: { etag: "\"feed-etag-1\"" } });
            }
            await new Promise((r) => setTimeout(r, 15));
            return new Response(JSON.stringify({ items: [], hasMore: false }), {
                status: 200,
                headers: { "content-type": "application/json", etag: "\"feed-etag-1\"" },
            });
        });

        const creds = { token: "tok-ui-feed-1", secret: "sec" };
        const [r1, r2, r3] = await Promise.all([
            fetchFeed(creds, { limit: 20, retry: "none", request }),
            fetchFeed(creds, { limit: 20, retry: "none", request }),
            fetchFeed(creds, { limit: 20, retry: "none", request }),
        ]);
        expect(r1.items).toEqual([]);
        expect(r2.items).toEqual([]);
        expect(r3.items).toEqual([]);
        expect(request).toHaveBeenCalledTimes(1);

        const r4 = await fetchFeed(creds, { limit: 20, retry: "none", request });
        expect(r4.items).toEqual([]);
        expect(request).toHaveBeenCalledTimes(2);
        expect(sentHeaders).toEqual([null, "\"feed-etag-1\""]);
    });

    it("getFriendsList and getUserProfile coalesce concurrent calls and consume ETag/304", async () => {
        const friendsInm: Array<string | null> = [];
        const request = vi.fn(async (path: string, init?: RequestInit) => {
            const headers = new Headers(init?.headers);
            const inm = headers.get("if-none-match");
            if (path === "/v1/friends") {
                friendsInm.push(inm);
                if (inm === "\"friends-etag-1\"") {
                    return new Response(null, { status: 304, headers: { etag: "\"friends-etag-1\"" } });
                }
                await new Promise((r) => setTimeout(r, 15));
                return new Response(JSON.stringify({ friends: [] }), {
                    status: 200,
                    headers: { "content-type": "application/json", etag: "\"friends-etag-1\"" },
                });
            }
            if (inm === "\"user-etag-1\"") {
                return new Response(null, { status: 304, headers: { etag: "\"user-etag-1\"" } });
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
                headers: { "content-type": "application/json", etag: "\"user-etag-1\"" },
            });
        });

        const creds = { token: "tok-ui-friends-1", secret: "sec" };
        const [f1, f2] = await Promise.all([
            getFriendsList(creds, { retry: "none", request }),
            getFriendsList(creds, { retry: "none", request }),
        ]);
        expect(f1).toEqual([]);
        expect(f2).toEqual([]);
        const f3 = await getFriendsList(creds, { retry: "none", request });
        expect(f3).toEqual([]);
        expect(friendsInm).toEqual([null, "\"friends-etag-1\""]);

        const [u1, u2] = await Promise.all([
            getUserProfile(creds, "u1", { retry: "none", request }),
            getUserProfile(creds, "u1", { retry: "none", request }),
        ]);
        expect(u1?.id).toBe("u1");
        expect(u2?.id).toBe("u1");
        const u3 = await getUserProfile(creds, "u1", { retry: "none", request });
        expect(u3?.id).toBe("u1");
        // 2 calls for friends (coalesced 2->1 + 304) + 2 calls for user (coalesced 2->1 + 304) = 4 total
        expect(request).toHaveBeenCalledTimes(4);
    });
});
