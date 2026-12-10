import { afterEach, describe, expect, it, vi } from "vitest";

describe("expandHomeDirPath W68 P0 zero-Zod cold-import cost contract", () => {
  afterEach(() => {
    vi.doUnmock("zod");
    vi.doUnmock("zod/mini");
    vi.doUnmock("@happier-dev/protocol/workspaces/workspaceRefResolutionV1");
    vi.resetModules();
  });

  it("imports expandHomeDirPath without Zod or workspaceRefResolutionV1 and preserves path semantics", async () => {
    vi.resetModules();
    vi.doMock("zod", () => {
      throw new Error("expandHomeDirPath must not eagerly load zod");
    });
    vi.doMock("zod/mini", () => {
      throw new Error("expandHomeDirPath must not eagerly load zod/mini");
    });
    vi.doMock("@happier-dev/protocol/workspaces/workspaceRefResolutionV1", () => {
      throw new Error("expandHomeDirPath must not import workspaceRefResolutionV1 (use workspacePathSpellingV1)");
    });

    const mod = await import("./expandHomeDirPath.js");
    expect(mod.expandHomeDirPath("~/repo", { HOME: "/Users/alice" }, "darwin")).toBe("/Users/alice/repo");
    expect(mod.resolveCanonicalAbsolutePath("  /tmp/work/  ", { platform: "linux" })).toEqual({
      path: "/tmp/work",
      comparisonKey: "/tmp/work",
    });
    expect(mod.resolveCanonicalAbsolutePath("/tmp/work ", { platform: "linux" })).toEqual({
      path: "/tmp/work ",
      comparisonKey: "/tmp/work ",
    });
    expect(mod.resolveCanonicalAbsolutePath("   ", { platform: "linux" })).toBeNull();
  });
});
