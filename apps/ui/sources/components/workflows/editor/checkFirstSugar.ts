import {
    createWorkflowBlockId,
} from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowAuthoredResultReference } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import type { WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';

/**
 * Compiles the `"Check first"` quick-start sugar into ordinary Workflow blocks:
 * `Code (Check) -> If (outcome === 'no_work') -> Finish(no_work) / Agent`.
 *
 * Produces zero special runtime block kinds: once inserted, the author can inspect,
 * edit, or replace any block in the ordinary Canvas, List, or Step I/O overlay.
 */
export function buildCheckFirstSugar(
    takenIds: ReadonlySet<string>,
): Readonly<{ blocks: readonly WorkflowBlock[]; observationFingerprint: WorkflowAuthoredResultReference }> {
    const assigned = new Set(takenIds);
    const nextId = (prefix: string): string => {
        const id = createWorkflowBlockId(prefix, assigned);
        assigned.add(id);
        return id;
    };

    const checkId = nextId('check');
    const ifId = nextId('if-work');
    const finishId = nextId('finish');
    const agentId = nextId('agent');

    const blocks: readonly WorkflowBlock[] = [
        {
            kind: 'code',
            id: checkId,
            name: 'Check for work',
            code: `// Replace null with your real check, or with input when one findings-list input is selected.
const findings = null;
if (!Array.isArray(findings)) {
  throw Object.assign(new Error("Configure a check that returns the current findings"), { code: "source_unavailable" });
}
// The same findings count as unchanged, in whatever order a source lists their fields.
const fingerprint = JSON.stringify(findings, (_key, value) =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
return { outcome: findings.length ? "continue" : "no_work", fingerprint,
  summary: findings.length ? findings.length + " finding(s)" : "Nothing to do" };`,
            timeoutMs: 30_000,
            input: [],
            output: {
                kind: 'json',
                schema: {
                    type: 'object',
                    required: ['outcome', 'fingerprint', 'summary'],
                    properties: {
                        outcome: { type: 'string', enum: ['no_work', 'continue'] },
                        fingerprint: { type: 'string' },
                        summary: { type: 'string' },
                    },
                },
            },
        },
        {
            kind: 'if',
            id: ifId,
            name: 'If nothing to do',
            when: {
                kind: 'compare',
                operator: 'eq',
                left: { kind: 'result', producer: { blockId: checkId, scope: { kind: 'current' } }, path: ['outcome'] },
                right: { kind: 'literal', value: 'no_work' },
            },
            then: [
                {
                    kind: 'finish',
                    id: finishId,
                    name: 'Nothing to do',
                    outcome: 'no_work',
                    summary: {
                        kind: 'result',
                        producer: { blockId: checkId, scope: { kind: 'outer', levels: 1 } },
                        path: ['summary'],
                    },
                },
            ],
            otherwise: [
                {
                    kind: 'step',
                    id: agentId,
                    name: 'Handle finding',
                    document: {
                        text: 'Inspect the reported finding and propose a concise, reviewable next step.',
                        references: [],
                        attachments: [],
                    },
                    input: [
                        {
                            kind: 'result',
                            producer: { blockId: checkId, scope: { kind: 'outer', levels: 1 } },
                            path: [],
                        },
                    ],
                    result: { kind: 'text' },
                },
            ],
        },
    ];
    return {
        blocks,
        observationFingerprint: { kind: 'result', producer: { blockId: checkId, scope: { kind: 'current' } }, path: ['fingerprint'] },
    };
}
