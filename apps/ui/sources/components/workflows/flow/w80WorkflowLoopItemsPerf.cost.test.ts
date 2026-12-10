import { describe, expect, it } from "vitest";
import type { WorkflowDefinitionV1 } from "@happier-dev/protocol/workflows/workflowV1";
import { projectWorkflowFlow, type WorkflowFlowNodeRunState } from "./workflowFlowProjection";
import { resolveWorkflowFlowLoopScope, type WorkflowFlowLoopItemStatus } from "./workflowFlowLoopItems";

describe("W80 Corridor 2 UI — resolveWorkflowFlowLoopScope zero per-occurrence find/map churn", () => {
    it("avoids repetitions.find() and repetitions.map() per occurrence across large loop runs", () => {
        const def = {
            version: 1,
            inputs: [],
            defaults: {},
            blocks: [{
                kind: "loop",
                id: "issues",
                repetition: { kind: "items", items: { kind: "literal", value: [] }, execution: "parallel", failurePolicy: "collect_outcomes" },
                body: [
                    { kind: "step", id: "s1", document: { text: "s1", references: [], attachments: [] }, input: [], result: { kind: "text" } },
                    { kind: "step", id: "s2", document: { text: "s2", references: [], attachments: [] }, input: [], result: { kind: "text" } },
                ],
            }],
        } as unknown as WorkflowDefinitionV1;
        const projection = projectWorkflowFlow(def);

        let findCalls = 0;
        let mapCalls = 0;
        const wrapReps = (reps: NonNullable<WorkflowFlowNodeRunState["repetitions"]>) =>
            new Proxy(reps, {
                get(target, prop, receiver) {
                    if (prop === "find") {
                        return (...args: any[]) => {
                            findCalls += 1;
                            return (Array.prototype.find as any).apply(target, args);
                        };
                    }
                    if (prop === "map") {
                        return (...args: any[]) => {
                            mapCalls += 1;
                            return (Array.prototype.map as any).apply(target, args);
                        };
                    }
                    return Reflect.get(target, prop, receiver);
                },
            });

        const s1: WorkflowFlowNodeRunState[] = [];
        const s2: WorkflowFlowNodeRunState[] = [];
        for (let i = 0; i < 80; i += 1) {
            s1.push({
                nodeId: "s1",
                invocationId: `s1-${i}`,
                lifecycle: i === 42 ? "running" : "completed",
                attempt: "0",
                repetitions: wrapReps([{ loopNodeId: "issues", index: i, label: `Item ${i}` }]),
            });
            s2.push({
                nodeId: "s2",
                invocationId: `s2-${i}`,
                lifecycle: "completed",
                attempt: "0",
                repetitions: wrapReps([{ loopNodeId: "issues", index: i, label: `Item ${i}` }]),
            });
        }
        const runStates = new Map<string, readonly WorkflowFlowNodeRunState[]>([["s1", s1], ["s2", s2]]);
        const classify = (entry: WorkflowFlowNodeRunState): WorkflowFlowLoopItemStatus =>
            entry.lifecycle === "running" ? "running" : null;

        const scope = resolveWorkflowFlowLoopScope({
            projection,
            runStates,
            picks: new Map(),
            filters: new Map(),
            classify,
        });

        expect(scope.loops.get("issues")?.items).toHaveLength(80);
        expect(scope.loops.get("issues")?.selectedIndex).toBe(42);
        expect(findCalls).toBe(0);
        expect(mapCalls).toBe(0);
    });
});
