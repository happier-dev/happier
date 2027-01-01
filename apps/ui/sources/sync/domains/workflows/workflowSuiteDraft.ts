import { readWorkflowBrowserSizeInputV1, WORKFLOW_BROWSER_SIZE_INPUT_V1, type WorkflowBrowserSizeV1 } from '@happier-dev/protocol/workflows/workflowReviewCaptureV1';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { resolveBuiltinWorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/builtins/catalog';
import { collectWorkflowBlockIds, createWorkflowLeafBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { parseWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { validateWorkflowEditorDraft } from './workflowAuthoring';
import { getWorkflowDefinition } from './workflowDefinitionActions';
import { createWorkflowEditorDraft, type WorkflowEditorDraft } from './workflowEditorDraft';
import { getRepositoryWorkflow } from './workflowRepositoryActions';
import { refreshSuiteBrowserSizeExecution, restoreSuiteTest } from './workflowSuiteStartingState';
import { addSuiteTest, prepareSuiteBrowserSizeItems, readSuiteTestRows, replaceSuiteBrowserSizes, type WorkflowSuiteTestRemoval } from './workflowSuiteTestGroups';

export { readWorkflowSuiteBrowserSizes } from './workflowSuiteTestGroups';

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

type SuiteTestSizeRefusal = Readonly<{
    kind: 'unavailable';
    reason: 'test_has_no_browser_size' | 'test_has_browser_size_binding';
    workflowRef: string;
    draft: WorkflowEditorDraft;
}>;

function readSuiteTestSizeRefusal(
    draft: WorkflowEditorDraft, workflowRef: string, inputs: readonly Input[], hasSizeBinding: boolean,
): SuiteTestSizeRefusal | undefined {
    const reason = !readWorkflowBrowserSizeInputV1(inputs) ? 'test_has_no_browser_size'
        : hasSizeBinding ? 'test_has_browser_size_binding' : undefined;
    return reason ? { kind: 'unavailable', reason, workflowRef, draft } : undefined;
}

export type WorkflowSuiteTestAddResult =
    | Readonly<{ kind: 'updated'; draft: WorkflowEditorDraft }>
    | SuiteTestSizeRefusal
    | Readonly<{ kind: 'unavailable'; reason: 'unsupported_suite_layout'; draft: WorkflowEditorDraft }>;

/**
 * Adds a test under its own name, asking in the suite for what the test needs. The other tests still run when it fails.
 */
export function addWorkflowSuiteTest(draft: WorkflowEditorDraft, { workflowRef, name, inputs: wanted }: WorkflowSuiteTestReference): WorkflowSuiteTestAddResult {
    if (readSuiteTestRows(draft).sizes) {
        const refusal = readSuiteTestSizeRefusal(draft, workflowRef, wanted, false);
        if (refusal) return refusal;
    }
    const leaf = createWorkflowLeafBlock({ kind: 'workflow', workflowRef }, collectWorkflowBlockIds(draft));
    if (leaf.kind !== 'workflow') return { kind: 'unavailable', reason: 'unsupported_suite_layout', draft };
    let inputs = draft.inputs;
    const input = { ...leaf.input };
    for (const need of wanted.filter(mustBeAsked)) {
        const asked = askInSuite(inputs, need);
        inputs = asked.inputs;
        input[need.name] = { kind: 'input', name: asked.name };
    }
    const named = name?.trim();
    const next = addSuiteTest(draft, { ...leaf, input, onFailure: { then: 'continue' }, ...(named ? { name: named } : {}) });
    if (next === draft) return { kind: 'unavailable', reason: 'unsupported_suite_layout', draft };
    return { kind: 'updated', draft: inputs === draft.inputs ? next : { ...next, inputs } };
}

type SuiteResultReader = Readonly<{ kind: 'block'; blockId: string }>
    | Readonly<{ kind: 'finalOutput' | 'observationFingerprint' }>;

type ValidationIssue = ReturnType<typeof validateWorkflowEditorDraft>['issues'][number];

function resultScopeIssueReader(issue: ValidationIssue): SuiteResultReader | undefined {
    if (issue.code !== 'invalid_reference_scope' || issue.severity !== 'error') return undefined;
    if (issue.blockId !== undefined) return { kind: 'block', blockId: issue.blockId };
    const field = issue.path.split('/')[1];
    if (field === 'finalOutput' || field === 'observationFingerprint') return { kind: field };
    return undefined;
}

function readNewResultScopeIssue(before: WorkflowEditorDraft, after: WorkflowEditorDraft): SuiteResultReader | undefined {
    // Wrapping rows can change validator paths even for existing issues. Compare by reader and diagnostic.
    const counts = new Map<string, number>();
    const keyOf = (reader: SuiteResultReader, issue: ValidationIssue) => JSON.stringify([reader, issue.message]);
    for (const issue of validateWorkflowEditorDraft(before).issues) {
        const reader = resultScopeIssueReader(issue);
        if (!reader) continue;
        const key = keyOf(reader, issue);
        counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    for (const issue of validateWorkflowEditorDraft(after).issues) {
        const reader = resultScopeIssueReader(issue);
        if (!reader) continue;
        const key = keyOf(reader, issue);
        const count = counts.get(key) ?? 0;
        if (count === 0) return reader;
        counts.set(key, count - 1);
    }
    return undefined;
}

export type WorkflowSuiteBrowserSizesWriteResult =
    | Readonly<{ kind: 'updated'; draft: WorkflowEditorDraft }>
    | Readonly<{ kind: 'unavailable'; reason: 'unsupported_suite_layout' | 'invalid_browser_size'; draft: WorkflowEditorDraft }>
    | Readonly<{ kind: 'unavailable'; reason: 'test_result_used_outside'; reader: SuiteResultReader; draft: WorkflowEditorDraft }>
    | SuiteTestSizeRefusal;

/** Test input definitions come from the same reference reader used by Add test. */
export function setWorkflowSuiteBrowserSizes(
    draft: WorkflowEditorDraft,
    sizes: readonly WorkflowBrowserSizeV1[],
    inputsByRef: Readonly<Record<string, readonly Input[]>>,
): WorkflowSuiteBrowserSizesWriteResult {
    const layout = readSuiteTestRows(draft);
    if (sizes.length < 1) {
        return { kind: 'updated', draft: replaceSuiteBrowserSizes(draft, layout, []) };
    }
    const items = prepareSuiteBrowserSizeItems(sizes);
    if (!items) return { kind: 'unavailable', reason: 'invalid_browser_size', draft };
    const { rows } = layout;
    if (!layout.plain || rows.length === 0 || rows.some((row, index) => row.index !== rows[0]!.index + index)) {
        return { kind: 'unavailable', reason: 'unsupported_suite_layout', draft };
    }
    for (const { leaf: { workflowRef, input } } of rows) {
        const refusal = readSuiteTestSizeRefusal(draft, workflowRef, inputsByRef[workflowRef] ?? [],
            !layout.sizes && Object.hasOwn(input, WORKFLOW_BROWSER_SIZE_INPUT_V1));
        if (refusal) return refusal;
    }
    const next = replaceSuiteBrowserSizes(draft, layout, items);
    const reader = layout.sizes ? undefined : readNewResultScopeIssue(draft, next);
    if (reader) return { kind: 'unavailable', reason: 'test_result_used_outside', reader, draft };
    return { kind: 'updated', draft: refreshSuiteBrowserSizeExecution(next) };
}

/** A new suite: nothing in it yet, or the tests it was made for. */
export function createWorkflowSuiteDraft(draftId: string, tests: readonly WorkflowSuiteTestReference[] = []): WorkflowEditorDraft {
    return tests.reduce<WorkflowEditorDraft>((draft, test) => addWorkflowSuiteTest(draft, test).draft,
        { ...createWorkflowEditorDraft({ draftId, blocks: [] }), purpose: 'suite' });
}

export type WorkflowSuiteTestUndoResult =
    | Readonly<{ kind: 'updated'; draft: WorkflowEditorDraft }>
    | SuiteTestSizeRefusal
    | Readonly<{ kind: 'unavailable'; reason: 'unreadable'; workflowRef: string; draft: WorkflowEditorDraft }>
    | Readonly<{ kind: 'inactive' }>;

/** Undo only needs the saved test when restoring an unsized row into a size Loop. */
export function undoWorkflowSuiteTest(
    readDraft: () => WorkflowEditorDraft | null,
    removal: WorkflowSuiteTestRemoval,
    readTestInputs: (workflowRef: string) => Promise<readonly Input[]>,
): WorkflowSuiteTestUndoResult | Promise<WorkflowSuiteTestUndoResult> {
    const draft = readDraft();
    if (!draft) return { kind: 'inactive' };
    const needsAdmission = (current: WorkflowEditorDraft) => !removal.wasSized && readSuiteTestRows(current).sizes !== undefined;
    if (!needsAdmission(draft)) return { kind: 'updated', draft: restoreSuiteTest(draft, removal) };

    const { workflowRef, input } = removal.leaf;
    return readTestInputs(workflowRef).then<WorkflowSuiteTestUndoResult, WorkflowSuiteTestUndoResult>(inputs => {
        const current = readDraft();
        if (!current) return { kind: 'inactive' };
        if (needsAdmission(current)) {
            const refusal = readSuiteTestSizeRefusal(current, workflowRef, inputs, Object.hasOwn(input, WORKFLOW_BROWSER_SIZE_INPUT_V1));
            if (refusal) return refusal;
        }
        return { kind: 'updated', draft: restoreSuiteTest(current, removal) };
    }, () => {
        const current = readDraft();
        return current ? { kind: 'unavailable', reason: 'unreadable', workflowRef, draft: current } : { kind: 'inactive' };
    });
}
