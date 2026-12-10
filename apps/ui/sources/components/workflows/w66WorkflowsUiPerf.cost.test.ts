import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { deriveResourceProposalTrashReceipt } from "@/components/approvals/resourceProposal/resourceProposalPresentation";
import { summarizeWorkflowInvocationCoverage } from "@/components/workflows/presentation/workflowLifecyclePresentation";
import { listWorkflowConditionValueOptions, resolveWorkflowConditionValueFacts } from "@/components/workflows/editor/workflowConditionValueOptions";

describe("W66-WORKFLOWS-ORCH-P5 workflows & approvals UI cost contracts", () => {
  it("T5a: WorkflowAddBlockMenu never JSON.stringify-serializes full catalog.specs", () => {
    const src = readFileSync(resolve(import.meta.dirname, "editor/WorkflowAddBlockMenu.tsx"), "utf8");
    expect(src).not.toMatch(/JSON\.stringify\(\s*catalog\.specs\s*\)/);
  });

  it("T5b: useWorkflowTestRunPresentation never JSON.stringify-scans occurrences inside .find()", () => {
    const src = readFileSync(resolve(import.meta.dirname, "editor/useWorkflowTestRunPresentation.tsx"), "utf8");
    expect(src).not.toMatch(/occurrences\.find\(\s*\([^)]*\)\s*=>\s*JSON\.stringify\(/);
  });

  it("T5c: workflowConditionValueOptions caches trigger_event schema walk and avoids O(I^2) input scans", () => {
    let propReads = 0;
    const properties: Record<string, any> = {};
    for (let i = 0; i < 20; i++) {
      properties[`field_${i}`] = { type: "string", title: `Field ${i}` };
    }
    const payloadSchema = new Proxy({ type: "object", properties } as any, {
      get(target, prop, receiver) {
        if (prop === "properties") propReads += 1;
        return Reflect.get(target, prop, receiver);
      },
    });
    const triggerEvents = [{
      event: { pluginId: "acme.ci", localId: "build" },
      payloadSchema,
    }] as any;
    const draft = {
      v: 1,
      name: "Test",
      inputs: Array.from({ length: 40 }, (_, i) => ({ name: `in_${i}`, valueType: "string" as const })),
      blocks: [{ id: "step-1", kind: "step" as const, prompt: "hi" }],
    } as any;

    // 20 repeated resolveWorkflowConditionValueFacts calls on the same schema should walk schema once (cached), not 20x.
    let readsAfterFirst = 0;
    for (let i = 0; i < 20; i++) {
      const facts = resolveWorkflowConditionValueFacts(
        draft,
        { kind: "trigger_event", event: { pluginId: "acme.ci", localId: "build" }, path: [`field_${i}`] },
        { triggerEvents },
      );
      expect(facts.type).toBe("text");
      if (i === 0) readsAfterFirst = propReads;
    }
    // Calls 2..20 must perform 0 additional walks of payloadSchema (before fix: 1,220 reads = 20x first call).
    expect(readsAfterFirst).toBeGreaterThan(0);
    expect(propReads).toBe(readsAfterFirst);

    // Input list cost contract: Proxy tracking draft.inputs indexing during listWorkflowConditionValueOptions.
    let inputArrayGets = 0;
    const trackedInputs = new Proxy(draft.inputs, {
      get(target, prop, receiver) {
        if (typeof prop === "string" && /^\d+$/.test(prop)) inputArrayGets += 1;
        return Reflect.get(target, prop, receiver);
      },
    });
    const options = listWorkflowConditionValueOptions({ ...draft, inputs: trackedInputs }, "step-1");
    expect(options.filter((o) => o.reference.kind === "input")).toHaveLength(40);
    // O(I^2) does ~40*20 = 800 indexed reads; O(I) does <= 120.
    expect(inputArrayGets).toBeLessThan(160);
  });

  it("T6a: deriveResourceProposalTrashReceipt indexes activity once in O(I + A) instead of O(I * A)", () => {
    const entryCount = 50;
    const activityCount = 200;
    const trashEntryIds = Array.from({ length: entryCount }, (_, i) => `e-${i}`);
    const outcomes = trashEntryIds.map((id) => ({ itemId: id, status: "moved" as const }));
    const rawActivity = Array.from({ length: activityCount }, (_, i) => ({
      id: i < entryCount ? `e-${i}-trash_emptied` : `other-${i}`,
      kind: i < entryCount ? ("trash_emptied" as const) : ("trash_moved" as const),
      outcome: "done" as const,
      freedBytes: i < entryCount ? 100 : undefined,
      undoneAt: undefined,
    }));
    let activityElementReads = 0;
    const trackedActivity = new Proxy(rawActivity, {
      get(target, prop, receiver) {
        if (typeof prop === "string" && /^\d+$/.test(prop)) activityElementReads += 1;
        return Reflect.get(target, prop, receiver);
      },
    });

    const receipt = deriveResourceProposalTrashReceipt(
      { batchId: "b1", mode: "trash", freedBytes: 0, trashEntryIds, outcomes } as any,
      [],
      trackedActivity as any,
    );
    expect(receipt.kind).toBe("ready");
    if (receipt.kind === "ready") {
      expect(receipt.deletedCount).toBe(entryCount);
      expect(receipt.freedBytes).toBe(entryCount * 100);
    }
    // O(I * A) scans activity 2x per entry (>10,000 reads); O(I + A) scans activity once (<= 400 reads).
    expect(activityElementReads).toBeLessThan(400);
  });

  it("T6b: WorkflowsColumn groups rows by section in single pass instead of O(S * R) sections.flatMap(rows.filter)", () => {
    const src = readFileSync(resolve(import.meta.dirname, "column/WorkflowsColumn.tsx"), "utf8");
    expect(src).not.toMatch(/workflowSections\.sections\.flatMap\(\s*section\s*=>\s*\{\s*const\s+members\s*=\s*rows\.filter\(/);
  });

  it("T6c: summarizeWorkflowInvocationCoverage avoids JSON.stringify per invocation while preserving exact counts", () => {
    const invocations = Array.from({ length: 100 }, (_, i) => ({
      id: `inv-${i}`,
      parentRecordId: i === 0 ? null : "root-1",
      memberOrdinal: String(i),
      attempt: "1",
      lifecycle: i % 3 === 0 ? ("completed" as const) : i % 3 === 1 ? ("failed" as const) : ("waiting_for_review" as const),
    }));
    const kindsByInvocationId = new Map(invocations.map((inv) => [inv.id, "executable" as const]));
    const spy = vi.spyOn(JSON, "stringify");
    try {
      const result = summarizeWorkflowInvocationCoverage(invocations, {
        kindsByInvocationId,
        historyComplete: true,
        runState: "running",
      });
      expect(spy).toHaveBeenCalledTimes(0);
      expect(result.observedLeafCounts.completed).toBe(34);
      expect(result.observedLeafCounts.failed).toBe(33);
      expect(result.observedLeafCounts.attention).toBe(33);
    } finally {
      spy.mockRestore();
    }
  });
});
