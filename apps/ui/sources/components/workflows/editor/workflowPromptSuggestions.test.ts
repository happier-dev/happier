import { describe, expect, it, vi } from 'vitest';
import type { WorkflowStep } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowValueReference } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { createWorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { resolveWorkflowSaveBlockedReason, validateWorkflowEditorDraft } from '@/sync/domains/workflows/workflowAuthoring';
import { createWorkflowPromptSuggestions, resolveWorkflowPromptReferenceStates } from './workflowPromptSuggestions';

vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

describe('workflow prompt picker', () => {
    it('renders a missing Event token as removed while allowing the draft to save', () => {
        const step: WorkflowStep = { kind: 'step', id: 'review',
            document: { text: 'Review @number', references: [{ kind: 'happier.workflowInput', ref: 'workflowInput:0', token: '@number' }], attachments: [] },
            input: [{ kind: 'trigger_event', event: { pluginId: 'com.acme.events', localId: 'pull-request' }, path: ['number'] }],
            result: { kind: 'text' } };
        const draft = createWorkflowEditorDraft({ draftId: 'removed-event-token', name: 'Review', blocks: [step],
            defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } });
        const validation = validateWorkflowEditorDraft(draft, { triggerEvents: [] });
        expect(validation.issues).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'missing_reference', severity: 'warning' })]));
        expect(resolveWorkflowPromptReferenceStates(step, validation.issues)?.get('workflowInput:0')).toBe('removed');
        expect(resolveWorkflowSaveBlockedReason({ draft, validation })).toBeNull();
    });

    it('projects the validator’s moved and removed producer facts onto the same prompt token', () => {
        const previous: WorkflowStep = { kind: 'step', id: 'analyze', name: 'Analysis',
            document: { text: 'Analyze', references: [], attachments: [] }, input: [], result: { kind: 'text' } };
        const step: WorkflowStep = { kind: 'step', id: 'review',
            document: { text: 'Review @analysis', references: [{ kind: 'happier.workflowInput', ref: 'workflowInput:0', token: '@analysis' }], attachments: [] },
            input: [{ kind: 'result', producer: { blockId: 'analyze', scope: { kind: 'current' } }, path: [] }], result: { kind: 'text' } };
        const statesFor = (blocks: WorkflowStep[]) => {
            const draft = createWorkflowEditorDraft({ draftId: 'token-state', blocks });
            return resolveWorkflowPromptReferenceStates(step, validateWorkflowEditorDraft(draft).issues);
        };
        expect(statesFor([previous, step])).toBeUndefined();
        expect(statesFor([step, previous])?.get('workflowInput:0')).toBe('unavailable');
        expect(statesFor([step])?.get('workflowInput:0')).toBe('removed');
    });
    /** Only a reference mention carries an open ref; skill and vendor mentions do not. */
    const refOf = (input: Readonly<object> | undefined) => input && 'ref' in input ? input.ref : undefined;
    it('binds a prior result on selection and reuses the same binding for another token', async () => {
        const previous: WorkflowStep = { kind: 'step', id: 'analyze', name: 'Analysis',
            document: { text: 'Analyze', references: [], attachments: [] }, input: [], result: { kind: 'text' } };
        const step: WorkflowStep = { ...previous, id: 'review', name: 'Review', input: [] };
        const draft = createWorkflowEditorDraft({ draftId: 'tokens', blocks: [previous, step] });
        const change = vi.fn();
        const suggestions = createWorkflowPromptSuggestions({ draft, step, query: '@', onChangeInput: change });
        const result = suggestions.find(row => refOf(row.structuredInput) === 'workflowInput:0');
        expect(result?.label).toContain('Analysis');
        expect(result?.structuredInput?.kind).toBe('happier.workflowInput');
        expect(change).not.toHaveBeenCalled();
        await expect(result?.selectionEffect?.()).resolves.toEqual({ ok: true });
        const binding = { kind: 'result', producer: { blockId: 'analyze', scope: { kind: 'current' } }, path: [] } satisfies WorkflowValueReference;
        expect(change).toHaveBeenCalledWith([binding]);
        change.mockClear();
        const existing = createWorkflowPromptSuggestions({ draft, step: { ...step, input: [binding] }, query: '@analysis', onChangeInput: change });
        expect(refOf(existing[0]?.structuredInput)).toBe('workflowInput:0');
        await existing[0]?.selectionEffect?.();
        expect(change).not.toHaveBeenCalled();
    });
    it('offers the previous item result only when the loop runs sequentially', async () => {
        const first: WorkflowStep = { kind: 'step', id: 'review', name: 'Review',
            document: { text: 'Review', references: [], attachments: [] }, input: [], result: { kind: 'text' } };
        const last: WorkflowStep = { ...first, id: 'summarize', name: 'Summarize' };
        const draftWith = (execution: 'parallel' | 'sequential', step = first) => createWorkflowEditorDraft({
            draftId: 'item-loop', name: 'Review items',
            defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            blocks: [{ kind: 'loop', id: 'items', body: [step, last],
                repetition: { kind: 'items', items: { kind: 'literal', value: ['a', 'b'] },
                    execution, failurePolicy: 'fail_stop', ...(execution === 'parallel' ? { maxConcurrent: 1 } : {}) },
            }],
        });
        const change = vi.fn<(input: WorkflowValueReference[]) => void>();
        const previousResult = (execution: 'parallel' | 'sequential') => createWorkflowPromptSuggestions({
            draft: draftWith(execution), step: first, query: '@summarize', onChangeInput: change,
        }).find(row => row.kind === 'composerReference' && row.selectionEffect !== undefined);
        expect(previousResult('parallel')).toBeUndefined();
        await expect(previousResult('sequential')?.selectionEffect?.()).resolves.toEqual({ ok: true });
        expect(change).toHaveBeenCalledWith([{
            kind: 'result', producer: { blockId: 'summarize', scope: { kind: 'previous_iteration', loopBlockId: 'items' } }, path: [],
        }]);
        const saved = draftWith('sequential', { ...first, input: change.mock.calls[0]![0] });
        expect(resolveWorkflowSaveBlockedReason({ draft: saved, validation: validateWorkflowEditorDraft(saved) })).toBeNull();
    });

    // Insert on a prompt (WF-P2-STEP-1116): a bare '@' leads with the workflow's own values, inputs first.
    it('lists the workflow inputs, then earlier results, for Insert’s empty query', () => {
        const find: WorkflowStep = { kind: 'step', id: 'find', name: 'Find the cause',
            document: { text: 'Find', references: [], attachments: [] }, input: [], result: { kind: 'text' } };
        const check: WorkflowStep = { ...find, id: 'check', name: 'Check the fix' };
        const draft = { ...createWorkflowEditorDraft({ draftId: 'insert', blocks: [find, check] }),
            inputs: [{ name: 'branch', valueType: 'string' as const, required: true }] };
        const rows = createWorkflowPromptSuggestions({ draft, step: check, query: '@', onChangeInput: () => {} });
        expect(rows.slice(0, 2).map(row => [row.group, row.kind === 'composerReference' ? row.label : null])).toEqual([
            ['workflows.inputs.title', 'Branch'],
            ['workflows.input.stepResults', 'Find the cause'],
        ]);
    });
});
