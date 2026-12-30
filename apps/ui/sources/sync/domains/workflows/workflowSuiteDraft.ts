import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { resolveBuiltinWorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/builtins/catalog';
import { collectWorkflowBlockIds, createWorkflowLeafBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { parseWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { getWorkflowDefinition } from './workflowDefinitionActions';
import { createWorkflowEditorDraft, type WorkflowEditorDraft } from './workflowEditorDraft';
import { getRepositoryWorkflow } from './workflowRepositoryActions';
import { addSuiteTest } from './workflowSuiteStartingState';

type Input = WorkflowDefinitionV1['inputs'][number];

/** A saved Workflow a suite runs as one of its tests, with the name it has now and what it asks for. */
export type WorkflowSuiteTestReference = Readonly<{ workflowRef: string; name?: string; inputs: WorkflowDefinitionV1['inputs'] }>;

/** What a test picked from a list asks for. */
export async function readSuiteTestInputs(workflowRef: string, place: Readonly<{
    accountLifetime?: ServerAccountScopeLifetime | null;
    /** The checkout the suite is a file of. */
    project?: WorkflowProjectTargetV1;
}>): Promise<WorkflowDefinitionV1['inputs']> {
    const ref = parseWorkflowDefinitionRefV1(workflowRef);
    const accountLifetime = place.accountLifetime ?? undefined;
    if (ref?.kind === 'artifact') return (await getWorkflowDefinition({ definitionId: ref.artifactId, accountLifetime })).definition.inputs;
    if (ref?.kind === 'repo' && place.project) return (await getRepositoryWorkflow({ project: place.project, workflow: workflowRef, accountLifetime })).document.definition.inputs;
    return ref?.kind === 'builtin' ? resolveBuiltinWorkflowDefinitionV1(workflowRef)?.definition.inputs ?? [] : [];
}

const mustBeAsked = (input: Input) => input.required && input.default === undefined && input.defaultFrom === undefined;
const answerOf = (input: Input) => ({
    valueType: input.valueType,
    multiple: input.multiple ?? false,
    choices: input.enum ?? null,
    inputType: input.inputType ?? null,
    optionsSourceId: input.optionsSourceId ?? null,
});
/** Tests that need the same thing, such as the app's address, share one question of the suite. */
const answers = (own: Input, wanted: Input) => pluginJsonValuesEqual(answerOf(own), answerOf(wanted))
    && (own.required || own.default !== undefined || own.defaultFrom !== undefined);

function askInSuite(suite: readonly Input[], wanted: Input): Readonly<{ name: string; inputs: readonly Input[] }> {
    let name = wanted.name;
    for (let suffix = 2; ; suffix += 1) {
        const own = suite.find(input => input.name === name);
        if (own === undefined) break;
        if (answers(own, wanted)) return { name, inputs: suite };
        name = `${wanted.name}_${suffix}`;
    }
    const { conflictsWith: _others, ...question } = wanted;
    return { name, inputs: [...suite, { ...question, name }] };
}

/**
 * Adds a test under its own name, so every view of the suite calls it that. What the test can't run without, the suite
 * asks for, and when it fails the tests after it still run. Unchanged where its tests can't be arranged.
 */
export function addWorkflowSuiteTest(draft: WorkflowEditorDraft, { workflowRef, name, inputs: wanted }: WorkflowSuiteTestReference): WorkflowEditorDraft {
    const leaf = createWorkflowLeafBlock({ kind: 'workflow', workflowRef }, collectWorkflowBlockIds(draft));
    if (leaf.kind !== 'workflow') return draft;
    let inputs = draft.inputs;
    const input = { ...leaf.input };
    for (const need of wanted.filter(mustBeAsked)) {
        const asked = askInSuite(inputs, need);
        inputs = asked.inputs;
        input[need.name] = { kind: 'input', name: asked.name };
    }
    const named = name?.trim();
    const next = addSuiteTest(draft, { ...leaf, input, onFailure: { then: 'continue' }, ...(named ? { name: named } : {}) });
    return next === draft || inputs === draft.inputs ? next : { ...next, inputs };
}

/** A new suite: nothing in it yet, or the tests it was made for. */
export function createWorkflowSuiteDraft(draftId: string, tests: readonly WorkflowSuiteTestReference[] = []): WorkflowEditorDraft {
    return tests.reduce(addWorkflowSuiteTest, { ...createWorkflowEditorDraft({ draftId, blocks: [] }), purpose: 'suite' as const });
}
