import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { projectPath } from "@/projectPath";

const cliRoot = projectPath();
const repoRoot = resolve(cliRoot, "../..");

const MIGRATED_CLI_FILES = [
  "src/integrations/terminal/host/errors.ts",
  "src/integrations/terminalHost/promptImageStaging.ts",
  "src/integrations/tmux/control.ts",
  "src/integrations/zellij/control.ts",
  "src/session/attach/evaluateCliSessionAttachEligibility.ts",
  "src/terminal/attachment/terminalAttachmentInfo.ts",
  "src/agent/runtime/bridges/executionRun/ExecutionRunHostBridge.ts",
  "src/agent/runtime/bridges/executionRun/backendTargets.ts",
  "src/agent/runtime/bridges/executionRun/retainedState.ts",
  "src/agent/runtime/bridges/executionRun/sessionStateDelivery.ts",
  "src/agent/runtime/bridges/executionRun/structuredOutputAdmission.ts",
  "src/agent/runtime/permissions/modeCanonical.ts",
  "src/providers/registry/contributions.ts",
  "src/session/services/spawnConnectedServicesDefaults.ts",
  "src/session/services/sessionLaunchCredentialReadiness.ts",
  "src/session/services/updateSessionStateFieldForTarget.ts",
  "src/agent/runtime/identity/metadata/updater.ts",
  "src/agent/runtime/identity/publication/runtimeDescriptor.ts",
  "src/agent/runtime/state/bridge.ts",
  "src/agent/runtime/state/registeredFieldDurability.ts",
  "src/agent/runtime/state/writeSessionStateFieldWithMetadataPort.ts",
  "src/api/session/client/transport/mutations/sessionClientDurableMutationDurabilityPolicy.ts",
  "src/api/session/client/transport/mutations/sessionClientDurableMutationPersistence.ts",
] as const;

const ROOT_VALUE_IMPORT_RE = /^[ \t]*(?:import|export)\s+(?!type\b)[^;]*?\s+from\s+["']@happier-dev\/agents["'];?/gm;

describe("W68 @happier-dev/agents leaf import & metadataWriters contracts", () => {
  it("has zero static value imports/re-exports from @happier-dev/agents root barrel in migrated CLI files", async () => {
    const violations: string[] = [];
    for (const rel of MIGRATED_CLI_FILES) {
      const src = await readFile(join(cliRoot, rel), "utf8");
      for (const m of src.matchAll(ROOT_VALUE_IMPORT_RE)) {
        violations.push(`${rel}: ${m[0].trim()}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("has zero static value imports from @happier-dev/agents root barrel in plugin-sdk agentRuntime/controls.ts", async () => {
    const src = await readFile(join(repoRoot, "packages/plugin-sdk/src/agentRuntime/controls.ts"), "utf8");
    const hits = [...src.matchAll(ROOT_VALUE_IMPORT_RE)].map((m) => m[0].trim());
    expect(hits).toEqual([]);
  });

  it("keeps @happier-dev/agents metadataWriters off sessionSpawnNewInputV2", async () => {
    const src = await readFile(join(repoRoot, "packages/agents/src/session/state/metadataWriters.ts"), "utf8");
    expect(src).not.toContain("@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2");
    expect(src).toContain("@happier-dev/protocol/sessions/creation/sessionAttestedContextV1");
  });
});
