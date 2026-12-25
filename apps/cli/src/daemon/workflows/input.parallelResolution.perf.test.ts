import { describe, expect, it } from 'vitest';
import { buildMentionRefForKindV1, MENTION_KIND_V1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import type { WorkflowCoordinatorInvocation } from './coordinator';
import {
    resolveWorkflowActionFieldBinding,
    type WorkflowValueResolutionRuntime,
} from './input';
import { materializeWorkflowContainerResult } from './workflowContainerResult';

describe('Workflow input & container result parallel resolution perf contracts', () => {
    it('resolves text action field bindings concurrently while preserving rendered output', async () => {
        let active = 0;
        let peak = 0;
        let calls = 0;
        const runtime: WorkflowValueResolutionRuntime = {
            inputs: {},
            resolveResult: async (producer) => {
                active += 1;
                peak = Math.max(peak, active);
                calls += 1;
                await new Promise((resolve) => setTimeout(resolve, 15));
                active -= 1;
                return { value: `out-${producer.blockId}` };
            },
            resolveWorkspace: async () => {
                throw new Error('unused');
            },
        };

        const mentions = [0, 1, 2, 3].map((idx) => {
            const ref = buildMentionRefForKindV1(MENTION_KIND_V1.workflowInput, String(idx));
            const label = `S${idx}`;
            return {
                kind: MENTION_KIND_V1.workflowInput,
                ref,
                label,
                token: formatInlineReferenceTokenV1({ label, ref }),
            };
        });

        const rendered = await resolveWorkflowActionFieldBinding(
            {
                kind: 'text',
                document: {
                    text: `A=${mentions[0]!.token} B=${mentions[1]!.token} C=${mentions[2]!.token} D=${mentions[3]!.token}`,
                    references: mentions,
                },
                input: [
                    { kind: 'result', producer: { blockId: 's0', scope: { kind: 'current' } }, path: ['value'] },
                    { kind: 'result', producer: { blockId: 's1', scope: { kind: 'current' } }, path: ['value'] },
                    { kind: 'result', producer: { blockId: 's2', scope: { kind: 'current' } }, path: ['value'] },
                    { kind: 'result', producer: { blockId: 's3', scope: { kind: 'current' } }, path: ['value'] },
                ],
            },
            runtime,
            undefined,
            'plain',
        );

        expect(rendered).toBe('A=out-s0 B=out-s1 C=out-s2 D=out-s3');
        // Before fix: 4 serial calls (peak === 1) awaited in a for-loop.
        // After fix: 4 concurrent calls (peak === 4).
        expect(calls).toBe(4);
        expect(peak).toBe(4);
    });

    it('materializes non-parallel container children concurrently in materializeWorkflowContainerResult', async () => {
        let active = 0;
        let peak = 0;

        const root: WorkflowCoordinatorInvocation = {
            key: 'root-key',
            recordId: 'root-id',
            runId: 'run-1',
            blockId: '$root',
            path: { blockId: '$root', scope: [] },
            attempt: 0,
            memberOrdinal: '0',
            lifecycle: 'completed',
            acceptedAtMs: 0,
            blockKind: 'group',
            containerResult: { kind: 'container', containerRecordId: 'root-id' },
        };

        const childCount = 6;
        const children: WorkflowCoordinatorInvocation[] = Array.from({ length: childCount }, (_, i) => ({
            key: `child-key-${i}`,
            recordId: `child-id-${i}`,
            runId: 'run-1',
            blockId: `subflow-${i}`,
            path: { blockId: `subflow-${i}`, scope: [] },
            attempt: 0,
            memberOrdinal: String(i),
            lifecycle: 'completed',
            acceptedAtMs: 0,
            blockKind: 'workflow',
            containerResult: { kind: 'container', containerRecordId: `child-id-${i}` },
        }));

        const byId = new Map(children.map((c) => [c.recordId, c]));
        const result = await materializeWorkflowContainerResult(
            root,
            {
                listCurrentMembers: async () =>
                    children.map((c, index) => ({
                        id: c.recordId,
                        runId: c.runId,
                        parentRecordId: root.recordId,
                        memberOrdinal: String(index),
                        attempt: '0',
                        contentRevision: '1',
                        sequence: String(index),
                        createdAt: '',
                        updatedAt: '',
                        lifecycle: 'completed',
                    })),
                readByLogicalInvocation: async (id) => byId.get(id),
            },
            async (record) => {
                active += 1;
                peak = Math.max(peak, active);
                await new Promise((resolve) => setTimeout(resolve, 15));
                active -= 1;
                return { from: record.blockId };
            },
        );

        expect(result).toEqual({
            'subflow-0': { from: 'subflow-0' },
            'subflow-1': { from: 'subflow-1' },
            'subflow-2': { from: 'subflow-2' },
            'subflow-3': { from: 'subflow-3' },
            'subflow-4': { from: 'subflow-4' },
            'subflow-5': { from: 'subflow-5' },
        });
        expect(Object.keys(result as Record<string, unknown>)).toEqual([
            'subflow-0',
            'subflow-1',
            'subflow-2',
            'subflow-3',
            'subflow-4',
            'subflow-5',
        ]);
        // Before fix: peak === 1 (6 sequential awaits in for-loop).
        // After fix: peak === 6 (1 parallel wave).
        expect(peak).toBe(6);
    });
});
