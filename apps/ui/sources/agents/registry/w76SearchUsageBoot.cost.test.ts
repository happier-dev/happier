import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const UI_ROOT = process.cwd();

const STANDALONE_COLD_BOOT_TARGETS = [
    { rel: "sources/agents/catalog/resolveBundledAgentIdFromContributionIdentity.ts", maxModules: 250 },
    { rel: "sources/agents/catalog/agentSettingsRoutes.ts", maxModules: 250 },
    { rel: "sources/sync/domains/permissions/permissionTypes.ts", maxModules: 250 },
    { rel: "sources/sync/domains/session/presentation/readSessionPresentationAgentId.ts", maxModules: null },
] as const;

const MIGRATED_COLD_BOOT_FILES = [
    "sources/agents/registry/registryCore.ts",
    "sources/agents/catalog/enabled.ts",
    "sources/agents/catalog/agentSettingsRoutes.ts",
    "sources/agents/catalog/resolveBundledAgentIdFromContributionIdentity.ts",
    "sources/sync/domains/permissions/permissionTypes.ts",
    "sources/sync/domains/permissions/permissionModeOverride.ts",
    "sources/sync/domains/session/presentation/readSessionPresentationAgentId.ts",
    "sources/sync/domains/session/preserveSessionRuntimeLocalMetadata.ts",
    "sources/sync/domains/session/listing/sessionListRenderable.ts",
    "sources/sync/domains/session/listing/sessionListWorkFilter.ts",
    "sources/sync/domains/settings/parse/accountSettingsCompatibilityMigrations.ts",
    "sources/sync/domains/connectedServices/accountUsage/providerAccountUsageSelectors.ts",
    "sources/sync/domains/models/resolveSessionModelSelectionDisposition.ts",
    "sources/sync/state/engine.ts",
    "sources/sync/store/domains/sessions.ts",
    "sources/sync/store/domains/resolveSessionInputModes.ts",
    "sources/components/settings/usage/usageAccent.ts",
    "sources/components/settings/usage/widgets/UsageSourcePanels.tsx",
] as const;

const PROBE_SCRIPT = `
import module from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const loaded = new Set();
let agentsIndexHits = 0;
module.registerHooks({
  resolve(specifier, context, nextResolve) {
    const res = nextResolve(specifier, context);
    if (res?.url) {
      loaded.add(res.url);
      if (res.url.endsWith("/packages/agents/src/index.ts") || res.url.endsWith("/packages/agents/dist/index.js")) {
        agentsIndexHits += 1;
      }
    }
    return res;
  },
});

const target = process.argv[1];
await import(pathToFileURL(path.resolve(target)).href);
console.log(JSON.stringify({ loadedModules: loaded.size, agentsIndexHits }));
`;

function probeColdImport(uiRelPath: string): { loadedModules: number; agentsIndexHits: number } {
    const out = execFileSync(
        process.execPath,
        ["--conditions=happier-source", "--import", "tsx", "--input-type=module", "-e", PROBE_SCRIPT, uiRelPath],
        { cwd: UI_ROOT, encoding: "utf8", timeout: 90_000 },
    );
    const lines = out.trim().split("\n");
    return JSON.parse(lines[lines.length - 1]!) as { loadedModules: number; agentsIndexHits: number };
}

describe("W76 J1 Cold-Boot @happier-dev/agents root barrel elimination", () => {
    it("loads 0 modules from packages/agents/src/index.ts when cold-importing standalone UI cold-boot helpers", () => {
        for (const { rel, maxModules } of STANDALONE_COLD_BOOT_TARGETS) {
            const result = probeColdImport(rel);
            expect(result.agentsIndexHits, `${rel} must not load packages/agents/src/index.ts`).toBe(0);
            if (maxModules !== null) {
                expect(result.loadedModules, `${rel} module graph should stay compact`).toBeLessThan(maxModules);
            }
        }
    });

    it("keeps zero direct @happier-dev/agents root barrel imports in migrated cold-boot UI modules", () => {
        const rootImportRe = /from\s+["\x27]@happier-dev\/agents["\x27]/;
        const offenders: string[] = [];
        for (const rel of MIGRATED_COLD_BOOT_FILES) {
            const src = fs.readFileSync(path.resolve(UI_ROOT, rel), "utf8");
            if (rootImportRe.test(src)) offenders.push(rel);
        }
        expect(offenders).toEqual([]);
    });
});
