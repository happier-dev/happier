import { afterEach, describe, expect, it, vi } from "vitest";
import { selectPullRequestReviewPaths } from "./actions/pullRequestReviewRules.js";
import { decodeTriageSessionLinksResource } from "./sessions/sessionLinksResource.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("W68-PLUGINS-CHAN-P7 Triage performance cost contracts", () => {
  it("selectPullRequestReviewPaths caches compiled glob RegExps across repeated calls", () => {
    const OrigRegExp = globalThis.RegExp;
    let regexpCalls = 0;
    vi.stubGlobal("RegExp", vi.fn(function (this: unknown, pattern: string | RegExp, flags?: string) {
      regexpCalls += 1;
      return new OrigRegExp(pattern, flags);
    }));

    const ignorePaths = ["**/*.generated.ts", "dist/**", "docs/*.md"];
    const paths = ["src/app.ts", "src/schema.generated.ts", "dist/index.js", "docs/readme.md"];
    for (let i = 0; i < 40; i += 1) {
      expect(selectPullRequestReviewPaths(paths, ignorePaths)).toEqual(["src/app.ts"]);
    }
    // On HEAD: compiles 120 RegExp instances (3 * 40); cached compiles at most 3.
    expect(regexpCalls).toBeLessThanOrEqual(3);
  });

  it("decodeTriageSessionLinksResource reuses module-level TextDecoder", () => {
    const OrigDecoder = globalThis.TextDecoder;
    const bytes = new TextEncoder().encode(JSON.stringify({
      kind: "complete", lanes: [],
      links: [],

    }));
    let decoderCalls = 0;
    vi.stubGlobal("TextDecoder", vi.fn(function (this: unknown, ...args: ConstructorParameters<typeof TextDecoder>) {
      decoderCalls += 1;
      return new OrigDecoder(...args);
    }));

    for (let i = 0; i < 30; i += 1) {
      const decoded = decodeTriageSessionLinksResource(bytes);
      expect(decoded.links).toEqual([]);
    }
    // On HEAD: constructs 30 TextDecoder instances.
    expect(decoderCalls).toBe(0);
  });
});
