import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { readCurrentContributionRegistry } from "@/agent/catalog/snapshot";
import { createCapabilityChecklists } from "@/capabilities/checklists";
import { getResolvedContributionRegistry } from "./builtIn/snapshot";

const STRIPPED_UI_ONLY_FIELDS = [
  "uiViewsV2",
  "uiRenderersV2",
  "uiSettingsGroupsV2",
  "uiSettingsPagesV2",
  "uiListExtensionsV1",
  "uiTranslationsV2",
  "openableContentViewers",
  "searchProviders",
  "mediaSource",
  "composerControls",
  "composerRegions",
  "sessionHeaderActions",
  "transcriptActivities",
  "sessionInfoSections",
  "atmospherePictures",
  "sounds",
  "themes",
] as const;

describe("W82 M5 Daemon registry UI-only declaration strip & lazy workflow normalization", () => {
  it("keeps static workflowPluginSourceV1 import out of normalize/package.ts", () => {
    const source = readFileSync(resolve(import.meta.dirname, "normalize/package.ts"), "utf8");
    expect(source).not.toMatch(/^\s*import\s+(?!type\b)[^;\n]*from\s+["\x27]@happier-dev\/protocol\/workflows\/workflowPluginSourceV1["\x27]/m);
  });

  it("strips proven UI-only contribution families from readCurrentContributionRegistry() while preserving 100% of daemon runtime declarations", () => {
    const daemonReg = readCurrentContributionRegistry();
    const fullReg = getResolvedContributionRegistry();

    // Full registry retains UI declarations for daemonContributionRegistryProjection / UI clients
    expect((fullReg.uiViewsV2 ?? []).length).toBeGreaterThan(0);
    expect((fullReg.uiRenderersV2 ?? []).length).toBeGreaterThan(0);
    expect((fullReg.uiTranslationsV2 ?? []).length).toBeGreaterThan(0);

    // Daemon runtime registry strips all 17 proven UI-only contribution families
    for (const field of STRIPPED_UI_ONLY_FIELDS) {
      expect((daemonReg[field] ?? []).length, `expected daemon registry ${field} to be empty`).toBe(0);
    }

    // 100% of daemon/CLI runtime declarations remain identical in count & identity
    expect(daemonReg.actions.length).toBe(fullReg.actions.length);
    expect(daemonReg.actions.length).toBeGreaterThan(1000);
    expect(daemonReg.resources.length).toBe(fullReg.resources.length);
    expect(daemonReg.agents.length).toBe(fullReg.agents.length);
    expect((daemonReg.providers ?? []).length).toBe((fullReg.providers ?? []).length);
    expect((daemonReg.settings ?? []).length).toBe((fullReg.settings ?? []).length);
    expect((daemonReg.events ?? []).length).toBe((fullReg.events ?? []).length);
    expect((daemonReg.mcpServers ?? []).length).toBe((fullReg.mcpServers ?? []).length);
    expect((daemonReg.managedDependencies ?? []).length).toBe((fullReg.managedDependencies ?? []).length);
    expect((daemonReg.systemTools ?? []).length).toBe((fullReg.systemTools ?? []).length);
    expect((daemonReg.workflows ?? []).length).toBe((fullReg.workflows ?? []).length);
    expect((daemonReg.activationTargets ?? []).length).toBe((fullReg.activationTargets ?? []).length);
    expect((daemonReg.composerReferences ?? []).length).toBe((fullReg.composerReferences ?? []).length);
    expect((daemonReg.composerAttachments ?? []).length).toBe((fullReg.composerAttachments ?? []).length);
    expect((daemonReg.dragSources ?? []).length).toBe((fullReg.dragSources ?? []).length);
    expect((daemonReg.dropTargets ?? []).length).toBe((fullReg.dropTargets ?? []).length);
    expect((daemonReg.inputTypes ?? []).length).toBe((fullReg.inputTypes ?? []).length);
    expect((daemonReg.botTemplates ?? []).length).toBe((fullReg.botTemplates ?? []).length);
    expect((daemonReg.pluginContributionPoints ?? []).length).toBe((fullReg.pluginContributionPoints ?? []).length);
    expect((daemonReg.targetedPluginContributions ?? []).length).toBe((fullReg.targetedPluginContributions ?? []).length);

    // UI-only introspection entries are stripped from daemon runtime registry
    expect((daemonReg.introspectionContributions ?? []).length).toBeLessThan((fullReg.introspectionContributions ?? []).length);

    // Checklists remain 100% identical
    const checklistsDefault = createCapabilityChecklists();
    const checklistsFull = createCapabilityChecklists(undefined, fullReg);
    expect(checklistsDefault).toEqual(checklistsFull);
  });

  it("preserves lazy bundled workflow normalization when a workflow definition is accessed", () => {
    const daemonReg = readCurrentContributionRegistry();
    expect((daemonReg.workflows ?? []).length).toBeGreaterThan(0);
    const firstWorkflow = (daemonReg.workflows ?? [])[0]!;
    expect(firstWorkflow.definition).toBeDefined();
    expect(firstWorkflow.definition.definition).toBeDefined();
    expect(Array.isArray(firstWorkflow.definition.definition.blocks)).toBe(true);
  });
});
