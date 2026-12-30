import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { join } from "node:path";
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from "@happier-dev/protocol/plans/happierCloudPlansCatalog";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import {
    createStartServerDbMocks,
    installStartServerDbModuleMock,
    startVoiceProviderIdentityBackfillWorkerMock,
} from "@/testkit/startServerMocks";
import { createStartServerHarness } from "@/testkit/startServerHarness";

const startServerDbMocks = createStartServerDbMocks({
    getDbProviderFromEnv: (env: any, fallback: any) => {
        const raw = (env?.HAPPIER_DB_PROVIDER ?? env?.HAPPY_DB_PROVIDER)?.toString().trim().toLowerCase();
        if (!raw) return fallback;
        if (raw === "postgresql" || raw === "postgres") return "postgres";
        if (raw === "pglite") return "pglite";
        if (raw === "sqlite") return "sqlite";
        if (raw === "mysql") return "mysql";
        return fallback;
    },
});
const { initDbPostgres, initDbPglite, initDbMysql, initDbSqlite } = startServerDbMocks;
const initializeServerIdentityCache = vi.fn(async () => "srv_startupCache123");

vi.mock("@/storage/redis/redis", async () => {
    const { EventEmitter } = await import("node:events");
    return {
        getRedisClient: () => ({
            ping: vi.fn(async () => "PONG"),
            duplicate: () => Object.assign(new EventEmitter(), {
                status: "ready",
                subscribe: vi.fn(async () => 1),
                unsubscribe: vi.fn(async () => 1),
                disconnect: vi.fn(),
            }),
        }),
    };
});
vi.mock("@/app/events/createRedisStreamsRoomEmitter", () => ({
    createRedisStreamsRoomEmitter: vi.fn(() => ({})),
}));
vi.mock("@/app/events/eventRouter", () => ({
    eventRouter: { setIo: vi.fn() },
}));

installStartServerDbModuleMock(startServerDbMocks);


vi.mock("@/app/serverIdentity/serverIdentity", () => ({
    initializeServerIdentityCache,
}));

const applySqliteMigrationsIfNeeded = vi.fn(async () => ({ applied: [] }));
vi.mock("@/flavors/light/sqliteMigrations", () => ({
    applySqliteMigrationsIfNeeded,
}));

// Avoid hanging in tests: startServer calls awaitShutdown().
vi.mock("@/utils/process/shutdown", async () => {
    const actual = await vi.importActual<any>("@/utils/process/shutdown");
    return { ...actual, awaitShutdown: vi.fn(async () => {}) };
});

describe("startServer DB provider selection", () => {
    const startServerHarness = createStartServerHarness({
        HAPPY_DB_PROVIDER: undefined,
        HAPPIER_DB_PROVIDER: undefined,
        SERVER_ROLE: undefined,
        HAPPY_SERVER_LIGHT_DATA_DIR: undefined,
        HAPPIER_SERVER_LIGHT_DATA_DIR: undefined,
        HAPPY_SQLITE_CONNECTION_LIMIT: undefined,
        HAPPIER_SQLITE_CONNECTION_LIMIT: undefined,
        DATABASE_URL: undefined,
    });

    beforeEach(() => {
        startServerDbMocks.reset();
        initializeServerIdentityCache.mockReset().mockResolvedValue("srv_startupCache123");
        startServerHarness.reset();
        applySqliteMigrationsIfNeeded.mockReset().mockResolvedValue({ applied: [] });
        startVoiceProviderIdentityBackfillWorkerMock.mockReset();
    });

    afterEach(() => {
        startServerHarness.restore();
    });

    it("uses MySQL when HAPPIER_DB_PROVIDER=mysql (full flavor)", async () => {
        await startServerHarness.start("full", {
            SERVER_ROLE: "api",
            HAPPIER_DB_PROVIDER: "mysql",
        });

        expect(initDbMysql).toHaveBeenCalledTimes(1);
        expect(initDbPostgres).not.toHaveBeenCalled();
    });

    it("refuses Cloud startup with Hosted Voice enabled and no provider-dollar cap", async () => {
        await expect(startServerHarness.start("full", {
            SERVER_ROLE: "api",
            HAPPIER_DB_PROVIDER: "postgres",
            HAPPIER_PLANS__CONFIG: "cloud",
            HAPPIER_FEATURE_VOICE__ENABLED: "true",
            VOICE_BRIDGE_WS_URL: "wss://voice.example.test/v1/realtime",
            VOICE_BRIDGE_SIGNING_SECRET: "test-signing",
            VOICE_BRIDGE_INTERNAL_SECRET: "test-internal",
            VOICE_GLOBAL_PROVIDER_USD_PER_DAY_MAX: undefined,
            VOICE_PROVIDER_USD_PER_MINUTE: undefined,
        })).rejects.toThrow("voice_provider_dollar_cap_required");
    });

    it("refuses a JSON plan override on the trusted Cloud deployment", async () => {
        const catalog = HAPPIER_CLOUD_PLANS_CATALOG_V1.config;
        const plans = catalog.plans.map(plan => ({ ...plan,
            limits: { ...plan.limits, sessionRetentionDays: 1 },
        }));
        await expect(startServerHarness.start("full", {
            SERVER_ROLE: "api",
            HAPPIER_DB_PROVIDER: "postgres",
            HAPPIER_CANONICAL_SERVER_URL: "https://api.happier.dev",
            HAPPIER_SERVER_AUTH_KEYRING: JSON.stringify({ active: { id: "signing", secret: "signing-key" } }),
            HAPPIER_SERVER_STORAGE_KEYRING: JSON.stringify({ active: { id: "storage", secret: "storage-key" } }),
            HAPPIER_PLANS__CONFIG: JSON.stringify({ ...catalog, plans }),
            HAPPIER_FEATURE_VOICE__ENABLED: "false",
        })).rejects.toMatchObject({ code: "cloud_plans_catalog_required" });
        const { startApi } = await import("@/app/api/api");
        expect(startApi).not.toHaveBeenCalled();
    });

    it("refuses Cloud billing startup when a configured provider has no product mapping", async () => {
        await expect(startServerHarness.start("full", {
            SERVER_ROLE: "api",
            HAPPIER_DB_PROVIDER: "postgres",
            HAPPIER_PLANS__CONFIG: "cloud",
            HAPPIER_PLANS__PROVIDER_PRODUCTS: undefined,
            POLAR_ACCESS_TOKEN: "fixture-token",
            POLAR_WEBHOOK_SECRET: "fixture-webhook",
        })).rejects.toMatchObject({ code: "cloud_provider_products_missing" });
        expect(initializeServerIdentityCache).not.toHaveBeenCalled();
    });

    function cloudPolarEnv() {
        const productId = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
        const planPrices = HAPPIER_CLOUD_PLANS_CATALOG_V1.config.plans
            .flatMap(({ id: planId, prices }) => prices
                .filter(({ amountMinor }) => amountMinor > 0)
                .map(({ interval }) => ({ planId, interval })))
            .map((price, index) => ({ ...price, productId: productId(index + 1) }));

        return {
            SERVER_ROLE: "api",
            HAPPIER_DB_PROVIDER: "postgres",
            HAPPIER_FEATURE_VOICE__ENABLED: "false",
            HAPPIER_PLANS__CONFIG: "cloud",
            HAPPIER_PLANS__OVERRIDES: undefined,
            REVENUECAT_SECRET_KEY: undefined,
            HAPPIER_BACKUP_VAULT__CONFIG: undefined,
            HAPPIER_VOICE_PACKS__CONFIG: undefined,
            POLAR_ACCESS_TOKEN: "fixture-token",
            POLAR_WEBHOOK_SECRET: "fixture-webhook",
            HAPPIER_PLANS__PROVIDER_PRODUCTS: JSON.stringify({ polar: {
                planPrices,
                teamSeat: productId(20),
                supporter: { monthly: productId(21), once: productId(22) },
                alwaysOn: { managedServers: productId(23), serverMonitors: productId(24) },
            } }),
        };
    }

    it("opens the Cloud API even if Polar product reads are unavailable", async () => {
        const polarFetch = vi.fn(async () => Response.json({}, { status: 503 }));
        vi.stubGlobal("fetch", polarFetch);
        try {
            await startServerHarness.start("full", cloudPolarEnv());

            const { startApi } = await import("@/app/api/api");
            expect(startApi).toHaveBeenCalledOnce();
            expect(polarFetch).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it("reports a Polar outage in the deployment check without opening the database or API", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => Response.json({}, { status: 503 })));
        try {
            startServerHarness.prepareImport(cloudPolarEnv());
            const { runFullServerMain } = await import("@/flavors/full/main");

            await expect(runFullServerMain(["--check-cloud-polar-products"])).rejects.toMatchObject({ status: 503 });
            const { startApi } = await import("@/app/api/api");
            expect(initDbPostgres).not.toHaveBeenCalled();
            expect(startApi).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it("requires the Team product tag in the Cloud product check", async () => {
        const env = cloudPolarEnv();
        const bindings = JSON.parse(env.HAPPIER_PLANS__PROVIDER_PRODUCTS).polar;
        const { config, addOns } = HAPPIER_CLOUD_PLANS_CATALOG_V1;
        startServerHarness.prepareImport(env);
        const { runFullServerMain } = await import("@/flavors/full/main");
        const { selectTeamSeatPrice } = await import("@/app/plans/teamSeatPrice");
        const teamPrice = selectTeamSeatPrice(config.teams)!;
        const products = new Map<string, { interval: string | null; price: object }>();
        for (const { planId, interval, productId } of bindings.planPrices) {
            const price = config.plans.find(plan => plan.id === planId)!.prices.find(price => price.interval === interval)!;
            products.set(productId, { interval, price: { amount_type: "fixed", price_amount: price.amountMinor } });
        }
        const unitPrice = (amount: number) => ({
            amount_type: "unit_based", tiers: { tiers: [{ bound: null, unit_amount: String(amount) }] },
        });
        products.set(bindings.teamSeat, { interval: teamPrice.interval, price: unitPrice(teamPrice.amountMinor) });
        products.set(bindings.alwaysOn.managedServers, { interval: addOns.extraManagedServer.interval, price: unitPrice(addOns.extraManagedServer.amountMinor) });
        products.set(bindings.alwaysOn.serverMonitors, { interval: addOns.extraServerMonitors.interval, price: unitPrice(addOns.extraServerMonitors.amountMinor) });
        for (const [interval, id] of [["month", bindings.supporter.monthly], [null, bindings.supporter.once]] as const) {
            products.set(id, { interval, price: { amount_type: "custom", minimum_amount: config.supporter!.minimumMinor } });
        }
        let teamMetadata: Record<string, string> = { happier_kind: "team" };
        const fetchProduct = vi.fn(async (url: string) => {
            const id = new URL(url).pathname.split("/").pop()!;
            const { interval, price } = products.get(id)!;
            return Response.json({
                id, is_archived: false, recurring_interval: interval, recurring_interval_count: interval ? 1 : null,
                metadata: id === bindings.teamSeat ? teamMetadata
                    : id === bindings.supporter.monthly || id === bindings.supporter.once ? { happier_kind: "supporter" }
                        : interval === "year" ? { happier_kind: "plus", happier_interval: "year" } : {},
                prices: [{ is_archived: false, price_currency: "usd", ...price }],
            });
        });
        vi.stubGlobal("fetch", fetchProduct);
        try {
            await expect(runFullServerMain(["--check-cloud-polar-products"])).resolves.toBeUndefined();
            teamMetadata = {};
            await expect(runFullServerMain(["--check-cloud-polar-products"])).rejects.toMatchObject({
                code: "cloud_provider_products_invalid",
                message: expect.stringContaining(`Polar Team product ${bindings.teamSeat} must set metadata.happier_kind = "team"`),
            });
            expect(fetchProduct).toHaveBeenCalledTimes(2 * products.size);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it("opens the API without reading or converting any historical turn pages", async () => {
        await startServerHarness.start("full", {
            SERVER_ROLE: "api",
            HAPPIER_DB_PROVIDER: "postgres",
        });

        expect(startServerDbMocks.sessionTurnFindMany).not.toHaveBeenCalled();
        expect(startServerDbMocks.sessionTurnUpdateMany).not.toHaveBeenCalled();
    });

    it("starts the identity backfill worker once for all and worker roles and never for the API role", async () => {
        await startServerHarness.start("full", {
            SERVER_ROLE: "all",
            HAPPIER_DB_PROVIDER: "postgres",
        });

        expect(startVoiceProviderIdentityBackfillWorkerMock).toHaveBeenCalledOnce();

        startVoiceProviderIdentityBackfillWorkerMock.mockClear();
        await startServerHarness.start("full", {
            SERVER_ROLE: "worker",
            HAPPIER_DB_PROVIDER: "postgres",
            REDIS_URL: "redis://localhost:6379",
            HAPPIER_SOCKET_ADAPTER: "redis-streams",
        });
        expect(startVoiceProviderIdentityBackfillWorkerMock).toHaveBeenCalledOnce();

        startVoiceProviderIdentityBackfillWorkerMock.mockClear();
        await startServerHarness.start("full", {
            SERVER_ROLE: "api",
            HAPPIER_DB_PROVIDER: "postgres",
        });
        expect(startVoiceProviderIdentityBackfillWorkerMock).not.toHaveBeenCalled();
    });

    it("uses SQLite when HAPPY_DB_PROVIDER=sqlite (light flavor)", async () => {
        await startServerHarness.start("light", {
            SERVER_ROLE: "api",
            HAPPY_DB_PROVIDER: "sqlite",
            HAPPY_SERVER_LIGHT_DATA_DIR: "/tmp/happy-server-light-test",
        });

        expect(initDbSqlite).toHaveBeenCalledTimes(1);
        expect(initDbPglite).not.toHaveBeenCalled();
    });

    it("defaults to SQLite when light flavor provider is unset", async () => {
        await startServerHarness.start("light", {
            SERVER_ROLE: "api",
            HAPPY_SERVER_LIGHT_DATA_DIR: "/tmp/happy-server-light-default",
        });

        expect(initDbSqlite).toHaveBeenCalledTimes(1);
        expect(initDbPglite).not.toHaveBeenCalled();
    });

    it("initializes the server identity cache after connecting to the database", async () => {
        await startServerHarness.start("full", {
            SERVER_ROLE: "api",
            HAPPIER_DB_PROVIDER: "mysql",
        });

        expect(initializeServerIdentityCache).toHaveBeenCalledTimes(1);
        expect(initializeServerIdentityCache.mock.invocationCallOrder[0]).toBeGreaterThan(
            startServerDbMocks.dbConnect.mock.invocationCallOrder[0],
        );
    });

    it.each([
        ["full", "postgres", "HAPPIER_DB_PROVIDER"],
        ["full", "mysql", "HAPPIER_DB_PROVIDER"],
        ["full", "pglite", "HAPPIER_DB_PROVIDER"],
        ["light", "sqlite", "HAPPY_DB_PROVIDER"],
    ] as const)("admits the %s/%s API without scanning Accounts or rebuilding Usage projections", async (flavor, provider, providerKey) => {
        startServerDbMocks.accountFindMany.mockResolvedValue(Array.from({ length: 64 }, (_, index) => ({ id: `account-${index}` })));
        await startServerHarness.start(flavor, {
            SERVER_ROLE: "api",
            [providerKey]: provider,
            ...(flavor === "light" ? { HAPPY_SERVER_LIGHT_DATA_DIR: "/tmp/happy-server-light-usage-test" } : {}),
        });
        const { startApi } = await import("@/app/api/api");
        expect(startApi).toHaveBeenCalledOnce();
        expect(startServerDbMocks.accountFindMany).not.toHaveBeenCalled();
        expect(startServerDbMocks.dbQueryRawUnsafe.mock.calls.every(call =>
            !/UsageEvent|UsageAccountingProjection/.test(String(call[0])))).toBe(true);
        expect(vi.mocked(startApi).mock.invocationCallOrder[0])
            .toBeGreaterThan(startServerDbMocks.dbConnect.mock.invocationCallOrder[0]);
    });

    it("preserves sqlite filesystem paths containing spaces in DATABASE_URL", async () => {
        await startServerHarness.start("light", {
            SERVER_ROLE: "api",
            HAPPY_DB_PROVIDER: "sqlite",
            HAPPY_SERVER_LIGHT_DATA_DIR: "/tmp/happy server light",
            DATABASE_URL: undefined,
        });

        expect(process.env.DATABASE_URL).toBe(
            `file:${join("/tmp/happy server light", "happier-server-light.sqlite")}?socket_timeout=30&connection_limit=1`,
        );
    });

    it("expands ~ in the sqlite light data dir before building DATABASE_URL", async () => {
        const home = await mkdtemp(join(tmpdir(), "happier-start-home-"));
        onTestFinished(() => rm(home, { recursive: true, force: true }));
        await startServerHarness.start("light", {
            SERVER_ROLE: "api",
            HAPPY_DB_PROVIDER: "sqlite",
            HAPPY_SERVER_LIGHT_DATA_DIR: "~/happy-server-light",
            HOME: home,
            DATABASE_URL: undefined,
        });

        expect(process.env.DATABASE_URL).toBe(
            `file:${join(home, "happy-server-light", "happier-server-light.sqlite")}?socket_timeout=30&connection_limit=1`,
        );
    });

    it("uses the same preferred light data dir for DATABASE_URL and sqlite migrations", async () => {
        await startServerHarness.start("light", {
            SERVER_ROLE: "api",
            HAPPY_DB_PROVIDER: "sqlite",
            HAPPIER_SERVER_LIGHT_DATA_DIR: "/tmp/happier-preferred-dir",
            HAPPY_SERVER_LIGHT_DATA_DIR: "/tmp/happy-legacy-dir",
            DATABASE_URL: undefined,
        });

        expect(process.env.DATABASE_URL).toBe(
            `file:${join("/tmp/happier-preferred-dir", "happier-server-light.sqlite")}?socket_timeout=30&connection_limit=1`,
        );
        expect(applySqliteMigrationsIfNeeded).toHaveBeenCalledWith(expect.objectContaining({
            dataDir: "/tmp/happier-preferred-dir",
        }));
    });

});
