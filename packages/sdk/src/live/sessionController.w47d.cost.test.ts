import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../../..");

describe("sessionController & session-core narrow cold-import contract (W47-D)", () => {
  it("imports narrow @happier-dev/session-core subpaths and defers heavy protocol contract/turn modules", () => {
    const src = readFileSync(resolve(here, "sessionController.ts"), "utf8");
    expect(src).not.toMatch(/from\s+["']@happier-dev\/session-core["']/);
    expect(src).toMatch(/from\s+["']@happier-dev\/session-core\/state\/metadata["']/);
    expect(src).toMatch(/from\s+["']@happier-dev\/session-core\/state\/agentState["']/);
    expect(src).toMatch(/from\s+["']@happier-dev\/session-core\/transcript\/currentness["']/);
    expect(src).toMatch(/from\s+["']@happier-dev\/session-core\/transcript\/orderedMessages["']/);
    expect(src).not.toMatch(/^\s*import\s+(?!type\b).*from\s+["']@happier-dev\/protocol\/sessions\/control\/contract["']/mu);
    expect(src).not.toMatch(/^\s*import\s+(?!type\b).*from\s+["']@happier-dev\/protocol\/sessions\/turns\/sessionTurnV1["']/mu);
    expect(src).toContain("import(\x27@happier-dev/protocol/sessions/control/contract\x27)");
    expect(src).toContain("import(\x27@happier-dev/protocol/sessions/turns/sessionTurnV1\x27)");
  });

  it("reads createSessionSystemSessionV1Schema from its canonical systemSessionV1 leaf in session-core/state/metadata", () => {
    const src = readFileSync(resolve(repoRoot, "packages/session-core/src/state/metadata.ts"), "utf8");
    expect(src).not.toMatch(/from\s+["']@happier-dev\/protocol\/sessions\/control\/contract["']/);
    expect(src).toMatch(/from\s+["']@happier-dev\/protocol\/sessions\/metadata\/systemSessionV1["']/);
  });
});
