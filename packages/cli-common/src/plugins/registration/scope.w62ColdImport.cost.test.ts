import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createPluginRegistrationScope } from "./scope.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI_COMMON_SRC = resolve(HERE, "../..");

function listProdTsFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) listProdTsFiles(full, out);
    else if (entry.name.endsWith(".ts") && !/\.(test|spec|test-d|testkit)\.ts$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe("W62-CLI-REG scope.ts & cli-common protocol root barrel cost contract", () => {
  it("has zero value imports from @happier-dev/protocol root barrel in scope.ts and across cli-common/src", () => {
    const scopeSrc = readFileSync(resolve(HERE, "scope.ts"), "utf8");
    expect(scopeSrc).toMatch(/from\s+["\x27]@happier-dev\/protocol\/plugins\/contributions\/agentExternalSessions["\x27]/);

    const offenders: string[] = [];
    const importRe = /(?:^|\n)[ \t]*(import|export)(?:[ \t]+type)?[ \t]+[^;]*?from[ \t]+["\x27]@happier-dev\/protocol["\x27]/g;
    for (const file of listProdTsFiles(CLI_COMMON_SRC)) {
      const src = readFileSync(file, "utf8");
      let match: RegExpExecArray | null;
      while ((match = importRe.exec(src)) !== null) {
        const stmt = match[0].trim();
        if (!/^(import|export)\s+type\b/.test(stmt)) {
          offenders.push(`${file.slice(CLI_COMMON_SRC.length + 1)}: ${stmt.replace(/\s+/g, " ")}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("preserves fail-closed acpHistory.requestMetadata validation in createPluginRegistrationScope", () => {
    const makeScope = () => createPluginRegistrationScope({
      pluginId: "sample.agent",
      target: { realm: "daemon" },
      rights: [{ family: "agents", localId: "agent", target: { realm: "daemon" } }],
    });
    const baseExternalSessions = {
      async resolveSource() { return { ok: true, value: { source: { kind: "s" } } }; },
      async listCandidates() { return { ok: true, value: { candidates: [], nextCursor: null } }; },
      async resolveLinkIdentity() { return { ok: true, value: { source: { kind: "s" }, remoteSessionId: "1", linkData: {} } }; },
      async resolveLinkedIdentity() { return { ok: true, value: { source: { kind: "s" }, remoteSessionId: "1", linkData: {} } }; },
      async pageTranscript() { return { ok: true, value: { items: [], nextCursor: null } }; },
      async readAfterTranscript() { return { ok: true, value: { outcome: "already_current" } }; },
    };

    const validScope = makeScope();
    if (!("agents" in validScope.api)) throw new Error("expected daemon api");
    validScope.api.agents.registerExternalSessions("agent", {
      ...baseExternalSessions,
      acpHistory: {
        sourceKind: "acp",
        transport: { kind: "webSocket", url: "ws://127.0.0.1:9000" },
        acceptsListedSession: () => true,
        requestMetadata: { account: "ok", nested: { count: 1 } },
      },
    });
    const committed = validScope.commit();
    expect(committed).toHaveLength(1);

    const invalidScope = makeScope();
    if (!("agents" in invalidScope.api)) throw new Error("expected daemon api");
    invalidScope.api.agents.registerExternalSessions("agent", {
      ...baseExternalSessions,
      acpHistory: {
        sourceKind: "acp",
        transport: { kind: "webSocket", url: "ws://127.0.0.1:9000" },
        acceptsListedSession: () => true,
        requestMetadata: "not-a-json-object",
      },
    });
    expect(() => invalidScope.commit()).toThrow(/invalid \x27agents\/agent\x27 runtime/);
  });
});
