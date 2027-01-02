import { describe, expect, it } from 'vitest';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows/workflowV1';

import { buildWorkflowDefinitionCandidate, buildWorkflowEditorDraftFromDefinition } from './workflowAuthoring';
import type { WorkflowMaterializedLeafV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import type { WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { projectWorkflowRunStepEdits, putWorkflowRunStepChangeOn, readWorkflowRunMovedSteps, readWorkflowRunPieceLeaves, readWorkflowRunShownLeaves, readWorkflowRunShownSteps } from './workflowRunStepEdits';

const definition = (write: string, check: string, extra: Record<string, unknown> = {}) => WorkflowDefinitionV1Schema.parse({
    version: 1, defaults: {}, blocks: [
        { kind: 'step', id: 'write', document: { text: write }, retry: { maxAttempts: 2, allowSideEffects: true }, ...extra },
        { kind: 'step', id: 'check', document: { text: check } },
    ],
});
const texts = (value: ReturnType<typeof definition>) => value.blocks.map(block => block.kind === 'step' ? block.document.text : null);

describe('readWorkflowRunShownSteps', () => {
    it('puts a step added to the Run in its place, beside a step left out of it since', () => {
        const started = definition('Write the release notes', 'Check every link');
        const [write, check] = started.blocks;
        const added = { kind: 'wait' as const, id: 'ask', document: { text: 'Is it right?' } };
        const now = WorkflowDefinitionV1Schema.parse({ ...started, blocks: [added, check] });
        const shown = readWorkflowRunShownSteps({ definition: started, authoredDefinition: started, editor: { kind: 'available', revision: 2, definition: now, steps: [] } });
        expect(shown.blocks.map(({ id }) => id)).toEqual(['ask', write!.id, 'check']);
        // Once it ended there is no editor any more, and what the Run came to says it.
        expect(readWorkflowRunShownSteps({ definition: started, authoredDefinition: started, editor: { kind: 'unavailable', reason: 'ineligible_state' }, revisedDefinition: now })).toEqual(shown);
        // A Run nobody changed keeps the very definition it was started with.
        expect(readWorkflowRunShownSteps({ definition: started, authoredDefinition: started, editor: { kind: 'available', revision: 0, definition: started, steps: [] } })).toBe(started);
        expect(readWorkflowRunShownSteps({ definition: started, authoredDefinition: started, revisedDefinition: started })).toBe(started);
    });

    it('shows the words and limits a step has now, keeps the words of one left out since, and the Agent the start chose', () => {
        const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
        const authored = definition('Write the release notes', 'Check every link');
        // The start names the Agent of each step; a change of words is written against the step as it was authored.
        const started = definition('Write the release notes', 'Check every link', { execution: { agentTarget } });
        const [write, check] = definition('Write them in German', 'Check every link', { timeoutMs: 60_000 }).blocks;
        const now = { ...authored, blocks: [write!] };
        const shown = readWorkflowRunShownSteps({ definition: started, authoredDefinition: authored, revisedDefinition: now });
        expect(shown.blocks).toEqual([{ ...started.blocks[0], document: write!.kind === 'step' ? write!.document : undefined, timeoutMs: 60_000,
            execution: expect.objectContaining({ agentTarget }) }, check]);
        const other = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
        expect(readWorkflowRunShownSteps({ definition: started, authoredDefinition: authored,
            revisedDefinition: definition('Write the release notes', 'Check every link', { execution: { agentTarget: other } }) }).blocks[0])
            .toMatchObject({ execution: { agentTarget: other } });
    });
});

describe('readWorkflowRunPieceLeaves', () => {
    const leaf = (blockId: string, modelId: string) => ({ sourceKey: '$root', blockId, kind: 'step' as const, selection: { modelId } }) as unknown as WorkflowMaterializedLeafV1;
    const models = (leaves: readonly WorkflowMaterializedLeafV1[] | undefined) => leaves?.map(({ blockId, selection }) => [blockId, (selection as { modelId?: string }).modelId]);
    const piece = (definitionRevision?: number) => ({ invocationPath: { blockId: 'write', scope: [] }, blockKind: 'step', input: 'x',
        ...(definitionRevision === undefined ? {} : { definitionRevision }) }) as unknown as WorkflowProgressEnvelopeV1;
    const started = [leaf('write', 'first'), leaf('check', 'first')];
    const shown = readWorkflowRunShownLeaves(started, [leaf('write', 'now'), leaf('added', 'own')]);
    const history = [{ revision: 2, blockIds: ['write'] }, { revision: 3, blockIds: ['check'] }, { revision: 4, blockIds: ['write'] }];
    const read = (progress: WorkflowProgressEnvelopeV1 | null) =>
        models(readWorkflowRunPieceLeaves({ started, shown, history, progress, lifecycle: 'completed' }))?.find(([id]) => id === 'write')?.[1];

    it('names the Agent a step has now, and the one a piece began with', () => {
        expect(models(shown)).toEqual([['write', 'now'], ['check', 'first'], ['added', 'own']]);
        expect(readWorkflowRunShownLeaves(started, undefined)).toBe(started);
        expect(read(null)).toBe('now');
        expect(read(piece(4))).toBe('now');
        expect(read(piece())).toBe('first');
        expect(read(piece(1))).toBe('first');
        // Between two changes of the step nothing says which Agent it was.
        expect(read(piece(3))).toBeUndefined();
    });
});

describe('steps that changed places in a Run', () => {
    const wait = (id: string) => ({ kind: 'wait', id, document: { text: id } });
    const run = (...ids: string[]) => WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, blocks: ids.map(wait) });
    const none: ReadonlySet<string> = new Set();
    const ids = (value: ReturnType<typeof run>) => value.blocks.map(({ id }) => id);

    it('names the step the person moved, and none that is back in its place', () => {
        expect(readWorkflowRunMovedSteps(run('a', 'b', 'c'), run('b', 'a', 'c'), none, ['a'])).toEqual(['a']);
        expect(readWorkflowRunMovedSteps(run('a', 'b', 'c'), run('b', 'a', 'c'), none, ['b'])).toEqual(['b']);
        expect(readWorkflowRunMovedSteps(run('a', 'b', 'c'), run('c', 'a', 'b'), none, ['a', 'c'])).toEqual(['c']);
        expect(readWorkflowRunMovedSteps(run('a', 'b', 'c'), run('a', 'b', 'c'), none, ['c'])).toEqual([]);
        // Passing a step the Run does without changes nothing about the Run.
        expect(readWorkflowRunMovedSteps(run('a', 'b', 'c'), run('b', 'a', 'c'), new Set(['b']), ['a'])).toEqual([]);
    });

    it('shows a Run\'s page in the order it has now, with a step left out of it in its place', () => {
        const started = run('a', 'b', 'c', 'd');
        expect(ids(readWorkflowRunShownSteps({ definition: started, authoredDefinition: started, editor: { kind: 'available', revision: 3, definition: run('a', 'd', 'c'), steps: [] } })).filter(id => id !== 'b'))
            .toEqual(['a', 'd', 'c']);
        expect(ids(readWorkflowRunShownSteps({ definition: started, authoredDefinition: started, editor: { kind: 'unavailable', reason: 'ineligible_state' }, revisedDefinition: run('a', 'd', 'c') }))).toContain('b');
    });

    it('puts only the moved step in its new place on a version somebody else changed', () => {
        const now = { revision: 5, definition: run('a', 'x', 'b', 'c'), leftOut: none, displayDefinition: run('a', 'x', 'b', 'c') };
        const change = { seen: run('a', 'b', 'c'), edited: run('a', 'c', 'b'), leftOut: [], moved: ['c'] };
        const put = putWorkflowRunStepChangeOn(change, now);
        expect(put).toMatchObject({ blockIds: ['c'], moved: ['c'], added: [], settings: [] });
        expect(ids(put!.definition)).toEqual(['a', 'c', 'x', 'b']);
        // The Run has all of it by now.
        expect(putWorkflowRunStepChangeOn(change, { ...now, definition: run('a', 'c', 'b'), displayDefinition: run('a', 'c', 'b') })).toBeNull();
    });
});

describe('projectWorkflowRunStepEdits', () => {
    it('finds nothing changed when the editor only opened the Run', () => {
        const base = definition('Write the release notes', 'Check every link');
        const opened = buildWorkflowDefinitionCandidate(buildWorkflowEditorDraftFromDefinition({ draftId: 'd', name: 'Release notes', definition: base }));
        expect(projectWorkflowRunStepEdits(base, opened).blockIds).toEqual([]);
    });

    it('names each changed step and leaves out what a running Run does not take', () => {
        const base = definition('Write the release notes', 'Check every link');
        const edited = definition('Write the release notes in German', 'Check every link', { pauseForReview: true, retry: { maxAttempts: 4 } });
        const result = projectWorkflowRunStepEdits(base, edited);
        expect(result.blockIds).toEqual(['write']);
        expect(result.definition.blocks[0]).toMatchObject({ document: { text: 'Write the release notes in German' }, retry: { maxAttempts: 4, allowSideEffects: true } });
        expect(result.definition.blocks[0]).not.toHaveProperty('pauseForReview', true);
    });

    it('puts only the person\'s own steps on a newer version, so another person\'s change stays', () => {
        const mine = definition('Write the release notes in German', 'Check every link');
        const newer = definition('Write the release notes', 'Check every link and picture');
        expect(texts(projectWorkflowRunStepEdits(definition('Write the release notes', 'Check every link'), mine, newer).definition)).toEqual(['Write the release notes in German', 'Check every link and picture']);
    });

    it('puts only the setting the person changed on a newer version of the same step', () => {
        const tries = (maxAttempts: number) => ({ retry: { maxAttempts, allowSideEffects: true } });
        const base = definition('Write the release notes', 'Check every link', tries(2));
        const mine = definition('Write the release notes', 'Check every link', tries(4));
        const newer = definition('Write the release notes for Nora', 'Check every link', { ...tries(2), timeoutMs: 60_000 });
        const result = projectWorkflowRunStepEdits(base, mine, newer);
        expect(result.blockIds).toEqual(['write']);
        expect(result.definition.blocks[0]).toMatchObject({ document: { text: 'Write the release notes for Nora' }, timeoutMs: 60_000, retry: { maxAttempts: 4 } });
        // A limit the person took away stays away.
        const limited = definition('Write the release notes', 'Check every link', { ...tries(2), timeoutMs: 60_000 });
        expect(projectWorkflowRunStepEdits(limited, base, newer).definition.blocks[0]).not.toHaveProperty('timeoutMs');
    });
});
