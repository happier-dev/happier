import * as React from 'react';
import { afterEach, expect, it } from 'vitest';

import { TextInput } from 'react-native';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { buildWorkflowDefinitionCandidate, buildWorkflowEditorDraftFromDefinition } from '@/sync/domains/workflows/workflowAuthoring';
import { createWorkflowEditorDraft, type WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';

import { createWorkflowEditorReadable } from './workflowEditorDraftStore';
import { WorkflowMoreSettings } from './WorkflowMoreSettings';

afterEach(standardCleanup);

async function open(draft: WorkflowEditorDraft) {
    const store = createWorkflowEditorReadable(draft);
    const screen = await renderScreen(<WorkflowMoreSettings draftStore={store} onChange={(next) => store.set(next)} documentEditable
        authoringFacts={undefined} testIDPrefix="wf" />);
    await screen.pressByTestIdAsync('wf-more-settings-toggle');
    const field = () => screen.findAllByType(TextInput).find(node => node.props.testID === 'wf-more-settings-test-files');
    return { store, field, type: (text: string) => act(async () => { field()!.props.onChangeText(text); }) };
}

it('takes a test\'s files line by line and saves them with the Workflow', async () => {
    const { store, field, type } = await open({ ...createWorkflowEditorDraft({ draftId: 'test' }), purpose: 'test' });
    await type('apps/shop/**');
    await type('apps/shop/**\n');
    // The new line stays while the next pattern is typed.
    expect(field()!.props.value).toBe('apps/shop/**\n');
    await type('apps/shop/**\n!apps/shop/docs/** ');
    const saved = buildWorkflowDefinitionCandidate(store.get());
    expect(saved.pathPatterns).toEqual(['apps/shop/**', '!apps/shop/docs/**']);

    const again = await open(buildWorkflowEditorDraftFromDefinition({ draftId: 'again', name: 'Checkout', definition: saved }));
    expect(again.field()!.props.value).toBe('apps/shop/**\n!apps/shop/docs/**');
    await again.type('');
    expect(buildWorkflowDefinitionCandidate(again.store.get())).not.toHaveProperty('pathPatterns');
    // Undo replaces what was typed.
    await act(async () => { again.store.set({ ...again.store.get(), pathPatterns: ['src/**'] }); });
    expect(again.field()!.props.value).toBe('src/**');
});

it.each([undefined, 'suite'] as const)('asks no files of a Workflow that is not a test (%s)', async (purpose) => {
    const { field } = await open({ ...createWorkflowEditorDraft({ draftId: 'other' }), ...(purpose ? { purpose } : {}) });
    expect(field()).toBeUndefined();
});
