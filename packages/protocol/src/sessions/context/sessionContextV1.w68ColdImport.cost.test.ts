import { afterEach, describe, expect, it, vi } from "vitest";

describe("sessionContextV1 & sessionRolesSnapshot W68 zero-AJV cold-import cost contract", () => {
  afterEach(() => {
    vi.doUnmock("ajv");
    vi.doUnmock("../../prompts/library/skills/skillLibraryItemV1.js");
    vi.doUnmock("../../prompts/library/resolvePromptStackSystemAppendBlocksV1.js");
    vi.resetModules();
  }, 30_000);

  it("imports sessionContextV1 and sessionRolesSnapshot without AJV, skillLibraryItemV1, or resolvePromptStackSystemAppendBlocksV1", async () => {
    vi.resetModules();
    vi.doMock("ajv", () => {
      throw new Error("sessionContextV1 / sessionRolesSnapshot must not eagerly load ajv");
    });
    vi.doMock("../../prompts/library/skills/skillLibraryItemV1.js", () => {
      throw new Error("sessionContextV1 must not transitively load skillLibraryItemV1");
    });
    vi.doMock("../../prompts/library/resolvePromptStackSystemAppendBlocksV1.js", () => {
      throw new Error("sessionContextV1 must not eagerly load resolvePromptStackSystemAppendBlocksV1");
    });

    const [ctxMod, rolesMod] = await Promise.all([
      import("./sessionContextV1.js"),
      import("../../prompts/roles/sessionRolesSnapshot.js"),
    ]);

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
    expect(rolesMod.readSessionAnswersWorkerQuestionsV1({})).toBe(true);
  }, 30_000);
});
