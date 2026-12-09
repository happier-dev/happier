import { readFileSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
    sharpEvaluations: 0,
    outboundCloses: [] as Array<{ issuer: string; closed: boolean }>,
}));

vi.mock("sharp", () => {
    hoisted.sharpEvaluations += 1;
    const mockSharp = Object.assign(() => ({}), { cache: vi.fn() });
    return { default: mockSharp };
});

vi.mock("@/app/net/outboundIdentityFetch", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/app/net/outboundIdentityFetch")>();
    return {
        ...actual,
        createOutboundIdentityFetch(options: Parameters<typeof actual.createOutboundIdentityFetch>[0]) {
            const inner = actual.createOutboundIdentityFetch(options);
            const record = { issuer: "", closed: false };
            hoisted.outboundCloses.push(record);
            return {
                fetch: async (input: Parameters<typeof inner.fetch>[0], init?: Parameters<typeof inner.fetch>[1]) => {
                    if (!record.issuer) record.issuer = String(input);
                    return await inner.fetch(input, init);
                },
                close: async () => {
                    record.closed = true;
                    return await inner.close();
                },
            };
        },
    };
});

describe("W54-C server heap & retention contracts", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it("loads sharp lazily inside loadSharp() instead of eagerly at module import", async () => {
        vi.resetModules();
        hoisted.sharpEvaluations = 0;

        const mod = await import("@/storage/blob/sharpRuntime");
        expect(hoisted.sharpEvaluations).toBe(0);

        const first = await mod.loadSharp();
        const second = await mod.loadSharp();
        expect(hoisted.sharpEvaluations).toBe(1);
        expect(second).toBe(first);
    });

    it("does not statically import @electric-sql/pglite at module top-level in storage/prisma.ts", () => {
        const prismaSource = readFileSync(
            resolve(process.cwd(), "sources/storage/prisma.ts"),
            "utf8",
        );
        // Value imports pull PGlite WASM + JS eagerly into Postgres/MySQL/SQLite pods.
        const eagerValueImport = /^import\s+(?!type\b).*["']@electric-sql\/pglite["']/m;
        expect(eagerValueImport.test(prismaSource)).toBe(false);
        expect(prismaSource).toMatch(/await\s+import\(["']@electric-sql\/pglite["']\)/);
    });

    it("evicts expired OIDC discovery entries and closes their undici dispatchers across unrelated provider instances", async () => {
        vi.resetModules();
        hoisted.outboundCloses.length = 0;
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const startMs = Date.UTC(2026, 11, 9, 8, 0, 0);
        vi.setSystemTime(startMs);

        let origin = "";
        const server = createServer((req, res) => {
            res.setHeader("content-type", "application/json");
            if (req.url === "/.well-known/openid-configuration") {
                res.end(JSON.stringify({
                    issuer: origin,
                    authorization_endpoint: `${origin}/authorize`,
                    token_endpoint: `${origin}/token`,
                    jwks_uri: `${origin}/jwks`,
                    response_types_supported: ["code"],
                    code_challenge_methods_supported: ["S256"],
                    subject_types_supported: ["public"],
                    id_token_signing_alg_values_supported: ["RS256"],
                }));
            } else {
                res.writeHead(404).end();
            }
        });

        try {
            server.listen(0, "127.0.0.1");
            await once(server, "listening");
            const address = server.address();
            if (!address || typeof address === "string") throw new Error("Missing listener address");
            origin = `http://127.0.0.1:${address.port}`;

            const { discoverOidcConfiguration } = await import("@/app/oauth/providers/oidc/oidcDiscovery");
            const base = {
                type: "oidc" as const,
                displayName: "Test OIDC",
                issuer: origin,
                clientId: "client-a",
                clientSecret: "secret-a",
                clientAuthenticationMethod: "client_secret_post" as const,
                redirectUrl: "https://app.invalid/callback",
                scopes: "openid",
                httpTimeoutSeconds: 5,
                claims: { login: "preferred_username", email: "email", groups: "groups" },
                allow: { usersAllowlist: [], emailDomains: [], groupsAny: [], groupsAll: [] },
                fetchUserInfo: false,
                storeRefreshToken: false,
                ui: { buttonColor: null, iconHint: null },
            };

            await discoverOidcConfiguration({ ...base, id: "team-oidc-deleted" }, "fp-1");
            expect(hoisted.outboundCloses).toHaveLength(1);
            expect(hoisted.outboundCloses[0]!.closed).toBe(false);

            // Advance past DISCOVERY_TTL_MS (10 minutes) without ever touching team-oidc-deleted again.
            vi.setSystemTime(startMs + 11 * 60 * 1000);

            await discoverOidcConfiguration({ ...base, id: "team-oidc-active", clientId: "client-b" }, "fp-2");
            expect(hoisted.outboundCloses[0]!.closed).toBe(true);
        } finally {
            server.closeAllConnections();
            await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
        }
    });

    it("prunes expired recent-disconnect entries on subsequent disconnects even with zero new connections", async () => {
        vi.resetModules();
        const metrics = await import("@/app/monitoring/metrics/socketMetrics");
        const beforeCount = (await metrics.websocketReconnectionsCounter.get()).values.reduce(
            (sum, item) => sum + item.value,
            0,
        );

        // Two clients connect at t=1_000.
        metrics.trackWebSocketConnection({
            socketId: "w54c-sock-a",
            userId: "w54c-user-a",
            clientType: "user-scoped",
            transport: "websocket",
            reconnectWindowMs: 30_000,
            nowMs: 1_000,
        });
        metrics.trackWebSocketConnection({
            socketId: "w54c-sock-b",
            userId: "w54c-user-b",
            clientType: "user-scoped",
            transport: "websocket",
            reconnectWindowMs: 30_000,
            nowMs: 1_000,
        });

        // Client A disconnects at t=2_000 (window expires after 32_000).
        metrics.untrackWebSocketConnection({
            socketId: "w54c-sock-a",
            nowMs: 2_000,
        });

        // Client B disconnects at t=100_000 with ZERO new connections in between.
        // Client A's expired disconnect record must be pruned on this disconnect.
        metrics.untrackWebSocketConnection({
            socketId: "w54c-sock-b",
            nowMs: 100_000,
        });

        // If Client A's expired record was NOT pruned during the t=100_000 disconnect,
        // a lagging reconnect timestamp (t=20_000) would still match it and increment reconnections.
        metrics.trackWebSocketConnection({
            socketId: "w54c-sock-a-2",
            userId: "w54c-user-a",
            clientType: "user-scoped",
            transport: "websocket",
            reconnectWindowMs: 30_000,
            nowMs: 20_000,
        });
        metrics.untrackWebSocketConnection({ socketId: "w54c-sock-a-2", nowMs: 20_001 });

        const afterStaleCheck = (await metrics.websocketReconnectionsCounter.get()).values.reduce(
            (sum, item) => sum + item.value,
            0,
        );
        expect(afterStaleCheck - beforeCount).toBe(0);

        // Meanwhile Client B's unexpired disconnect (t=100_000) MUST still count as a real reconnect at t=110_000.
        metrics.trackWebSocketConnection({
            socketId: "w54c-sock-b-2",
            userId: "w54c-user-b",
            clientType: "user-scoped",
            transport: "websocket",
            reconnectWindowMs: 30_000,
            nowMs: 110_000,
        });
        metrics.untrackWebSocketConnection({ socketId: "w54c-sock-b-2", nowMs: 110_001 });

        const afterLiveReconnect = (await metrics.websocketReconnectionsCounter.get()).values.reduce(
            (sum, item) => sum + item.value,
            0,
        );
        expect(afterLiveReconnect - beforeCount).toBe(1);
    });
});
