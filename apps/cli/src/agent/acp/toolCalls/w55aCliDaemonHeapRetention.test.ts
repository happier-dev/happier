import { describe, expect, it } from "vitest";

import { AcpToolCallAccumulator } from "./AcpToolCallAccumulator";
import type { AcpToolObservation } from "./types";
import { resolveBuiltInContributions } from "@/plugins/projection/registry/resolveBuiltInContributions";
import { projectLoadedPluginContributes } from "@/plugins/projection/registry/fullProjection";
import { normalizePluginManifestV2 } from "@/plugins/manifest/normalize";
import type { LoadedPlugin } from "@/plugins/discovery/load/installed";

function obs(
  revision: number,
  patch: AcpToolObservation["patch"],
  overrides: Partial<Omit<AcpToolObservation, "patch" | "revision">> = {},
): AcpToolObservation {
  return {
    sessionId: "sess-w55a",
    turnId: "turn-1",
    sidechainId: null,
    toolCallId: "call-1",
    revision,
    observedAtMs: 10_000 + revision,
    source: "tool_call_update",
    patch,
    ...overrides,
  };
}

describe("W55-A H3 CLI & Daemon Heap Retention Cost Contracts", () => {
  it("H3.1: evicts rawInput/rawOutput/content/locations/publishedResultOutput payloads on finalized prior-turn tombstones while preserving dedup, stale rejection, and late enrichment", () => {
    const accumulator = new AcpToolCallAccumulator();
    const bigInput = { file: "src/app.ts", content: "I".repeat(16_384) };
    const bigOutput = { stdout: "O".repeat(16_384) };
    const bigContent = [{ type: "content", content: { type: "text", text: "C".repeat(16_384) } }];
    const locations = [{ path: "src/app.ts", line: 42 }];

    let rev = 1;
    for (let turn = 1; turn <= 10; turn += 1) {
      const turnId = `turn-${turn}`;
      for (let c = 0; c < 5; c += 1) {
        const toolCallId = `call-${turn}-${c}`;
        accumulator.observe(
          obs(
            rev++,
            {
              status: "completed",
              name: "write_file",
              title: `Edit ${c}`,
              rawInput: { ...bigInput, idx: c },
              rawOutput: { ...bigOutput, idx: c },
              content: bigContent,
              locations,
            },
            { turnId, toolCallId },
          ),
        );
      }
      accumulator.terminalizeTurn({
        sessionId: "sess-w55a",
        turnId,
        status: "completed",
        revision: rev++,
        observedAtMs: 20_000 + turn,
      });
    }

    expect(accumulator.tombstoneSize).toBe(50);

    // Inspect internal tombstone records across all prior closed turns (turns 1..9 = 45 calls)
    const tombstonesMap = (
      accumulator as unknown as {
        tombstones: Map<string, Map<string, Readonly<{ record: Record<string, unknown>; finalizedAtMs: number }>>>;
      }
    ).tombstones;

    let priorTurnTombstonesChecked = 0;
    let retainedPriorPayloads = 0;
    let retainedPublishedOutputRefs = 0;
    for (const byTurn of tombstonesMap.values()) {
      for (const [turnId, entry] of byTurn.entries()) {
        if (entry.record.publishedResultOutput !== undefined) {
          retainedPublishedOutputRefs += 1;
        }
        if (turnId !== "turn-10") {
          priorTurnTombstonesChecked += 1;
          if (
            entry.record.rawInput !== undefined
            || entry.record.rawOutput !== undefined
            || entry.record.content !== undefined
            || entry.record.locations !== undefined
            || entry.record.error !== undefined
          ) {
            retainedPriorPayloads += 1;
          }
        }
      }
    }

    expect(priorTurnTombstonesChecked).toBe(45);
    expect(retainedPublishedOutputRefs).toBe(0);
    expect(retainedPriorPayloads).toBe(0);

    // Turn lookup still resolves compacted tombstones
    expect(
      accumulator.findNewestRetainedTurnId({
        sessionId: "sess-w55a",
        sidechainId: null,
        toolCallId: "call-1-0",
      }),
    ).toBe("turn-1");

    // Duplicate observation with identical payload is still ignored as duplicate
    expect(
      accumulator.observe(
        obs(
          rev++,
          {
            status: "completed",
            rawOutput: { ...bigOutput, idx: 0 },
          },
          { turnId: "turn-1", toolCallId: "call-1-0" },
        ),
      ),
    ).toEqual({ kind: "ignored", reason: "duplicate" });

    // Stale revision is still rejected
    expect(
      accumulator.observe(
        obs(1, { title: "stale" }, { turnId: "turn-1", toolCallId: "call-1-0" }),
      ),
    ).toEqual({ kind: "ignored", reason: "stale" });

    // Materially changed late enrichment still emits and re-compacts immediately
    const enriched = accumulator.observe(
      obs(
        rev++,
        { rawOutput: { stdout: "R".repeat(8_192), detail: "richer" } },
        { turnId: "turn-1", toolCallId: "call-1-0" },
      ),
    );
    expect(enriched).toMatchObject({
      kind: "late-enrichment",
      publishResult: true,
      result: { rawOutput: { stdout: "R".repeat(8_192), detail: "richer" } },
    });

    // After late-enrichment emission, compacted tombstone does not retain the new heavy payload either
    let enrichedRecord: Record<string, unknown> | undefined;
    for (const byTurn of tombstonesMap.values()) {
      const candidate = byTurn.get("turn-1");
      if (candidate?.record.toolCallId === "call-1-0") enrichedRecord = candidate.record;
    }
    expect(enrichedRecord?.rawOutput).toBeUndefined();
    expect(enrichedRecord?.publishedResultOutput).toBeUndefined();
  });

  it("H3.3: defers bundled workflow normalization until definition is read while keeping external plugin workflow validation eager and fail-closed", () => {
    const builtIn = resolveBuiltInContributions();
    const workflows = builtIn.workflows ?? [];
    expect(workflows.length).toBeGreaterThan(0);

    // Every bundled workflow definition field stays deferred on initial resolution (avoiding eager ACTION_SPECS materialization)
    for (const entry of workflows) {
      const desc = Object.getOwnPropertyDescriptor(entry.definition, "definition");
      expect(typeof desc?.get).toBe("function");
    }

    // Reading definition lazily normalizes and caches in place
    const first = workflows[0]!;
    const materialized = first.definition.definition;
    expect(materialized.version).toBe(1);
    expect(Array.isArray(materialized.blocks)).toBe(true);
    expect(first.definition.definition).toBe(materialized);

    // Non-bundled external plugins still validate eagerly (fail-closed)
    const invalidExternal: LoadedPlugin = {
      pluginId: "com.acme.bad-workflow",
      pluginRootPath: "/plugins/bad-workflow",
      manifestPath: "/plugins/bad-workflow/plugin.json",
      daemonEntryPath: null,
      devDaemonEntryPath: null,
      sourceSpec: { kind: "path", locator: "/plugins/bad-workflow", trustPolicy: "local_trusted", installPolicy: "link" },
      manifest: normalizePluginManifestV2({
        schemaVersion: 2,
        id: "com.acme.bad-workflow",
        version: "1.0.0",
        displayName: "Bad Workflow",
        runtime: { apiVersion: 1 },
        contributes: {
          workflows: [{
            id: "broken",
            title: "Broken",
            definition: {
              version: 1,
              blocks: [{ kind: "wait", id: "dup", document: { text: "a", references: [], attachments: [] }, result: { kind: "text" } },
                { kind: "wait", id: "dup", document: { text: "b", references: [], attachments: [] }, result: { kind: "text" } }],
            },
          }],
        },
      }),
    };
    expect(() =>
      projectLoadedPluginContributes({
        loadResult: { loadedPlugins: [invalidExternal], diagnosticsByPluginId: {} },
        provenance: "external",
      }),
    ).toThrow();
  });
});
