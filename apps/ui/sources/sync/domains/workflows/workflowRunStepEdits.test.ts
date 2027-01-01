import { describe, expect, it } from 'vitest';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows/workflowV1';

import { buildWorkflowDefinitionCandidate, buildWorkflowEditorDraftFromDefinition } from './workflowAuthoring';
import { projectWorkflowRunStepEdits, readWorkflowRunShownSteps } from './workflowRunStepEdits';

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
        const shown = readWorkflowRunShownSteps({ definition: started, editor: { kind: 'available', revision: 2, definition: now, steps: [] } });
        expect(shown.blocks.map(({ id }) => id)).toEqual(['ask', write!.id, 'check']);
        // Once it ended there is no editor any more, and what the Run came to says it.
        expect(readWorkflowRunShownSteps({ definition: started, editor: { kind: 'unavailable', reason: 'ineligible_state' }, revisedDefinition: now })).toEqual(shown);
        // A Run nobody added to keeps the very definition it was started with.
        expect(readWorkflowRunShownSteps({ definition: started, editor: { kind: 'available', revision: 2, definition: definition('Shorter', 'Check every link'), steps: [] } })).toBe(started);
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
