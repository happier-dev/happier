import { afterEach, describe, expect, it, vi } from "vitest";

describe("W68 cold-import cost contracts", () => {
  afterEach(() => {
    vi.doUnmock("ajv");
    vi.doUnmock("../../actions/externalActionApi.js");
    vi.doUnmock("../../prompts/library/skills/skillLibraryItemV1.js");
    vi.doUnmock("../../prompts/library/resolvePromptStackSystemAppendBlocksV1.js");
    vi.resetModules();
  }, 30_000);

  it("imports sessionContextV1 without AJV, skillLibraryItemV1, or resolvePromptStackSystemAppendBlocksV1", async () => {
    vi.resetModules();
    vi.doMock("ajv", () => {
      throw new Error("sessionContextV1 must not eagerly load ajv");
    });
    vi.doMock("../../prompts/library/skills/skillLibraryItemV1.js", () => {
      throw new Error("sessionContextV1 must not transitively load skillLibraryItemV1");
    });
    vi.doMock("../../prompts/library/resolvePromptStackSystemAppendBlocksV1.js", () => {
      throw new Error("sessionContextV1 must not eagerly load resolvePromptStackSystemAppendBlocksV1");
    });

    // The Roles snapshot isn't held to this: a Role carries automations, and reading one checks its filters with AJV.
    const ctxMod = await import("./sessionContextV1.js");

    expect(ctxMod.readSessionMemoryEnabledV1({ work: { memoryEnabled: true } })).toBe(true);
    const admitted = await ctxMod.admitSessionContextIntentV1(
      {
        kind: "attach",
        entry: {
          id: "doc-1",
          ref: { kind: "doc", artifactId: "art-1" },
          enabled: true,
          placement: "system_append",
        },
      },
      async () => ({ header: { v: 1, kind: "prompt_doc.v2", title: "Spec" } }),
    );
    expect(admitted.kind).toBe("attach");
  }, 30_000);

  it("reads a Roles snapshot with lifecycle filters outside the Action API", async () => {
    vi.resetModules();
    vi.doMock("../../actions/externalActionApi.js", () => {
      throw new Error("Roles snapshots must not load the external Action API");
    });

    const { ResolvedRolesSnapshotV1Schema } = await import("../../prompts/roles/rolesV1.js");
    const role = {
      roleId: "reviewer",
      name: "Reviewer",
      instructions: [],
      runsAs: { kind: "session" },
      workspaceWrites: "deny",
      secondOpinion: "off",
      enabled: true,
    };
    const snapshotWithFilter = (value: string) => ({
      reviewer: {
        ...role,
        automations: [{
          target: { kind: "workflow", ref: "builtin:review" },
          trigger: {
            kind: "sessionLifecycle",
            enabled: true,
            events: ["userActionRequired"],
            policy: { kind: "everyMatch" },
            filter: { v: 1, all: [{ field: "/attentionKind", op: "eq", value }] },
          },
        }],
      },
    });

    const valid = snapshotWithFilter("blocked");
    expect(ResolvedRolesSnapshotV1Schema.parse(valid)).toEqual(valid);
    expect(ResolvedRolesSnapshotV1Schema.safeParse(snapshotWithFilter("unknown")).success).toBe(false);
  }, 30_000);
});
