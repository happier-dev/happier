import { describe, expect, it, vi } from "vitest";
import { PluginManifestV2Schema } from "@happier-dev/protocol/plugins/manifest/v2";
import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiProjectionModel } from "./projection";
import { unionPluginUiProjections, type PluginUiProjectionUnionMember } from "./projectionUnion";
import { createPluginAccountAvailabilityReaderStore, type PluginHostBundledUiDeclaration } from "../availability/reader";

describe("W84-PLUGINS-P3 UI plugin projectionUnion & availability reader cost contracts", () => {
  it("T7a unionPluginUiProjections resolves selectedMembersByPluginId in O(machines) map scans instead of O(plugins * machines * maps)", () => {
    const pluginCount = 30;
    const machineCount = 4;
    let actionMapEnumerations = 0;

    const makeMember = (machineIdx: number): PluginUiProjectionUnionMember => {
      const machineId = `mach-${machineIdx}`;
      const rawActions: Record<string, unknown> = {};
      const installedPackagesById: Record<string, unknown> = {};
      for (let p = 0; p < pluginCount; p += 1) {
        const pluginId = `acme.p${p}`;
        const origin = Object.freeze({
          serverIdentityId: "srv-1",
          materializationRef: Object.freeze({
            machineId,
            machineInstallationId: `inst-${machineIdx}`,
            materializationId: `mat-${machineIdx}-${p}`,
            pluginId,
            version: "1.0.0",
          }),
        });
        rawActions[`${pluginId}/run`] = Object.freeze({
          id: "run",
          pluginId,
          pluginVersion: "1.0.0",
          occurrenceId: `occ-${machineIdx}-${p}`,
          title: `Run ${pluginId}`,
          scopes: Object.freeze(["global"]),
          surfaces: Object.freeze(["ui"]),
          execution: Object.freeze({ target: "daemon" }),
          placementBindings: Object.freeze([]),
          dangerLevel: "safe",
          available: true,
          executionOrigin: origin,
        });
        installedPackagesById[pluginId] = Object.freeze({
          id: pluginId,
          displayName: pluginId,
          version: "1.0.0",
          enabled: true,
          source: Object.freeze({ kind: "bundled", locator: `@acme/${pluginId}` }),
          executionOrigin: origin,
        });
      }
      const actionsById = new Proxy(rawActions, {
        ownKeys(target) {
          actionMapEnumerations += 1;
          return Reflect.ownKeys(target);
        },
      });
      const projection = Object.freeze({
        ...EMPTY_PLUGIN_UI_PROJECTION,
        actionsById,
        installedPackagesById: Object.freeze(installedPackagesById),
      }) as unknown as PluginUiProjectionModel;
      return {
        machineId,
        serverId: "srv-1",
        serverIdentityId: "srv-1",
        phase: "current",
        interactionEnabled: true,
        projection,
      };
    };

    const members = Array.from({ length: machineCount }, (_, i) => makeMember(i));
    const selectedOriginsByPluginId = new Map(
      Array.from({ length: pluginCount }, (_, p) => {
        const machineIdx = p % machineCount;
        return [
          `acme.p${p}`,
          Object.freeze({
            serverIdentityId: "srv-1",
            materializationRef: Object.freeze({
              machineId: `mach-${machineIdx}`,
              machineInstallationId: `inst-${machineIdx}`,
              materializationId: `mat-${machineIdx}-${p}`,
              pluginId: `acme.p${p}`,
              version: "1.0.0",
            }),
          }),
        ] as const;
      }),
    );

    actionMapEnumerations = 0;
    const union = unionPluginUiProjections(members, selectedOriginsByPluginId);
    expect(union.pluginUiProjection).not.toBeNull();
    expect(Object.keys(union.pluginUiProjection!.actionsById)).toHaveLength(pluginCount);
    // BEFORE: selectedMembersByPluginId scans every member\x27s declarationMaps per plugin -> 80+ ownKeys on actionsById.
    // AFTER: direct selected-machine lookup -> <= 24 ownKeys total across the entire union build.
    expect(actionMapEnumerations).toBeLessThanOrEqual(24);
  });

  it("T8 availability reader indexes reactNative artifact graphs by (artifactId, exportName) instead of linear exports scans", () => {
    const actionCount = 20;
    const graphCount = 15;
    let exportArrayReads = 0;

    const actions = Array.from({ length: actionCount }, (_, i) => ({
      id: `act-${i}`,
      title: `Action ${i}`,
      scopes: ["global"],
      surfaces: ["agent"],
      dangerLevel: "safe",
      execution: { target: "account", account: { artifactId: "shared-bundle", exportName: `exp_${i % graphCount}_0` } },
    }));
    const manifest = PluginManifestV2Schema.parse({
      schemaVersion: 2,
      id: "acme.w84.reader",
      version: "1.0.0",
      displayName: "W84 Reader",
      engines: { happier: ">=0.3.0" },
      runtime: { apiVersion: 1 },
      hostAccess: { required: [], optional: [] },
      contributes: { actions },
    });

    const uiArtifacts = Array.from({ length: graphCount }, (_, g) => {
      const exportsList = Array.from({ length: 10 }, (_, e) => `exp_${g}_${e}`);
      const executable = {
        entryRelativePath: `entry-${g}.js`,
        exports: exportsList,
      };
      return {
        artifactId: "shared-bundle",
        tier: "reactNative" as const,
        format: "commonJs" as const,
        digest: `sha256:${String((g % 9) + 1).repeat(64)}` as `sha256:${string}`,
        hostApiVersion: 1,
        requiredHostMethods: [],
        files: [{ relativePath: `entry-${g}.js`, digest: `sha256:${String((g % 9) + 1).repeat(64)}` as `sha256:${string}`, byteSize: 16 }],
        executable,
      };
    });

    const bundled: PluginHostBundledUiDeclaration = {
      pluginId: manifest.id,
      pluginVersion: manifest.version,
      packageName: "@acme/w84-reader",
      displayName: "W84 Reader",
      normalizedManifest: manifest,
      entriesById: {},
      artifactGraphs: uiArtifacts as unknown as PluginHostBundledUiDeclaration["artifactGraphs"],
    };

    const origIncludes = Array.prototype.includes;
    const includesSpy = vi.spyOn(Array.prototype, "includes").mockImplementation(function (this: unknown[], search: unknown, fromIndex?: number) {
      if (typeof search === "string" && search.startsWith("exp_")) exportArrayReads += 1;
      return origIncludes.call(this, search, fromIndex);
    });
    const store = createPluginAccountAvailabilityReaderStore({
      hostBundledUi: [bundled],
    });
    const scope = { serverId: "srv-1", accountId: "acct-1" };
    store.replace({
      scope,
      snapshot: { availabilityCursor: 1, snapshots: [], releases: [], intentReads: [], materializations: [] },
    });
    const projected = store.bind(scope).readUiProjectionInputs()?.accountUiProjection;
    expect(projected).toBeDefined();
    expect(Object.keys(projected!.actionsById)).toHaveLength(actionCount);
    // BEFORE: 20 * 15 = 300+ reads in prepareBundledUiDeclaration + another 300+ in projectAccountArtifact = 600+ reads!
    // AFTER: indexed once per graph -> <= 35 reads total.
    includesSpy.mockRestore();
    // BEFORE: 20 * 15 = 300 in prepareBundledUiDeclaration + 20 * 15 = 300 in projectAccountArtifact = 600 linear exports.includes() scans!
    // AFTER: indexed once by (artifactId, exportName) -> 0 linear exports.includes() scans!
    expect(exportArrayReads).toBe(0);
  });
});
