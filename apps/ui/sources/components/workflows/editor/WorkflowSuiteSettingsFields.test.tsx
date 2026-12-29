import * as React from 'react';
import { afterEach, expect, it } from 'vitest';

import { Switch } from '@/components/ui/forms/Switch';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { buildWorkflowDefinitionCandidate, buildWorkflowEditorDraftFromDefinition } from '@/sync/domains/workflows/workflowAuthoring';
import { createWorkflowEditorDraft, type WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';

import { createWorkflowEditorReadable } from './workflowEditorDraftStore';
import { WorkflowMoreSettings } from './WorkflowMoreSettings';

afterEach(standardCleanup);

async function open(draft: WorkflowEditorDraft) {
    const store = createWorkflowEditorReadable(draft);
    // Opened by the press beside a trigger, not by the group's own toggle.
    const screen = await renderScreen(<WorkflowMoreSettings draftStore={store} onChange={(next) => store.set(next)} documentEditable
        authoringFacts={undefined} reveal={{ part: 'suite' }} testIDPrefix="wf" />);
    const control = (key: string) => screen.findAllByType(Switch).find(node => node.props.testID === `wf-more-settings-${key}`);
    return { store, control, set: (key: string, on: boolean) => act(async () => { control(key)!.props.onValueChange(on); }) };
}
const suite = (fields: Partial<WorkflowEditorDraft> = {}) => ({ ...createWorkflowEditorDraft({ draftId: 'suite' }), purpose: 'suite' as const, ...fields });

it('shows both on for a suite that says nothing, and keeps each choice through save and reopen', async () => {
    const { store, control, set } = await open(suite());
    const untouched = buildWorkflowDefinitionCandidate(store.get());
    expect([control('pull-requests')!.props.value, control('locator-repair')!.props.value]).toEqual([true, true]);
    await set('pull-requests', false);
    await set('locator-repair', false);
    const saved = buildWorkflowDefinitionCandidate(store.get());
    expect(saved).toMatchObject({ pullRequests: { status: false, comment: 'off' }, automaticLocatorRepair: false });

    const again = await open(buildWorkflowEditorDraftFromDefinition({ draftId: 'again', name: 'Shop tests', definition: saved }));
    expect([again.control('pull-requests')!.props.value, again.control('locator-repair')!.props.value]).toEqual([false, false]);
    await again.set('pull-requests', true);
    await again.set('locator-repair', true);
    expect(buildWorkflowDefinitionCandidate(again.store.get())).toEqual(untouched);
});

it('stays on while a file still posts a status or a comment', async () => {
    const { control } = await open(suite({ pullRequests: { status: false } }));
    expect(control('pull-requests')!.props.value).toBe(true);
});

it('offers a test only what a test does, and an ordinary Workflow nothing', async () => {
    const test = await open(suite({ purpose: 'test' }));
    expect(test.control('pull-requests')).toBeDefined();
    expect(test.control('locator-repair')).toBeUndefined();
    const ordinary = await open(suite({ purpose: undefined }));
    expect(ordinary.control('pull-requests')).toBeUndefined();
});
