import { afterEach, describe, expect, it, vi } from "vitest";

describe("database-protocol W64 cold-import cost contracts", () => {
  afterEach(() => {
    vi.doUnmock("@happier-dev/plugin-sdk");
    vi.doUnmock("@happier-dev/plugin-sdk/actions");
    vi.doUnmock("@happier-dev/protocol/actions/actionSpecs");
    vi.resetModules();
  });

  it("imports root and /v1 entrypoints without @happier-dev/plugin-sdk root barrel or actionSpecs", async () => {
    vi.resetModules();
    vi.doMock("@happier-dev/plugin-sdk", () => {
      throw new Error("database-protocol must not eagerly import @happier-dev/plugin-sdk root barrel");
    });
    vi.doMock("@happier-dev/plugin-sdk/actions", () => {
      throw new Error("database-protocol must not eagerly import @happier-dev/plugin-sdk/actions");
    });
    vi.doMock("@happier-dev/protocol/actions/actionSpecs", () => {
      throw new Error("database-protocol must not eagerly import @happier-dev/protocol/actions/actionSpecs");
    });

    const [rootMod, v1Mod] = await Promise.all([
      import("./index.js"),
      import("./v1/index.js"),
    ]);

    expect(rootMod.DATABASE_PLUGIN_ID_V1).toBe("happier.database");
    expect(rootMod.DATABASE_CONNECTION_SAVED_SECRET_READ_ACTION_V1).toEqual({
      pluginId: "happier.database",
      localId: "connections/read-personal-secret",
    });
    expect(rootMod.isDatabaseActionIdV1(rootMod.DATABASE_TARGETS_LIST_ACTION_ID_V1)).toBe(true);
    expect(rootMod.isDatabaseActionIdV1("happier.other/actions/foo")).toBe(false);
    expect(rootMod.databaseActionLocalIdV1(rootMod.DATABASE_TARGETS_LIST_ACTION_ID_V1)).toBe("targets/list");
    expect(rootMod.databaseEndpointKey({
      engine: "postgres",
      hostname: "[::1]",
      port: 5432,
      database: "app",
    })).toBe(rootMod.databaseEndpointKey({
      engine: "postgres",
      hostname: "::1",
      port: 5432,
      database: "app",
    }));
    expect(v1Mod.computeSavedDatabaseQueryContentDigestV1({
      sql: "select $1 /* résumé */",
      parameters: [{ defaultValue: { value: "Montréal", type: "text" }, name: "city" }],
      connectionRef: { connectionId: "sales", ownerAccountId: "owner" },
    })).toBe("f8e95d443bf3f84aed5f6e34c51d2e96a398ac1ebb4e0ee7aef877eb4fdf90b6");
  }, 30_000);
});
