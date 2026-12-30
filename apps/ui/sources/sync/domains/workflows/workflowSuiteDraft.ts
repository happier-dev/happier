import { collectWorkflowBlockIds, createWorkflowLeafBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';

import { createWorkflowEditorDraft, type WorkflowEditorDraft } from './workflowEditorDraft';
import { addSuiteTest } from './workflowSuiteStartingState';

/** A saved Workflow a suite runs as one of its tests, with the name it has now. */
export type WorkflowSuiteTestReference = Readonly<{ workflowRef: string; name?: string }>;

/** Adds a test under its own name, so every view of the suite calls it that. Unchanged where its tests can't be arranged. */
export function addWorkflowSuiteTest(draft: WorkflowEditorDraft, { workflowRef, name }: WorkflowSuiteTestReference): WorkflowEditorDraft {
    const leaf = createWorkflowLeafBlock({ kind: 'workflow', workflowRef }, collectWorkflowBlockIds(draft));
    if (leaf.kind !== 'workflow') return draft;
    const named = name?.trim();
    return addSuiteTest(draft, named ? { ...leaf, name: named } : leaf);
}

/** A new suite: nothing in it yet, or the tests it was made for. */
export function createWorkflowSuiteDraft(draftId: string, tests: readonly WorkflowSuiteTestReference[] = []): WorkflowEditorDraft {
    return tests.reduce(addWorkflowSuiteTest, { ...createWorkflowEditorDraft({ draftId, blocks: [] }), purpose: 'suite' as const });
}
