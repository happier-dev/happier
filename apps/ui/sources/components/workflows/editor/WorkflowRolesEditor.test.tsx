import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { applyWorkflowDefinitionEditsV1, WorkflowDefinitionEditOpV1Schema, type WorkflowDefinitionEditOpV1 } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createWorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { WorkflowMoreSettings } from './WorkflowMoreSettings';
import { WorkflowRolesEditor } from './WorkflowRolesEditor';
import { createWorkflowEditorReadable } from './workflowEditorDraftStore';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

afterEach(standardCleanup);

it('dispatches canonical role edits for the controlled editor and preserves the rest of the draft', async () => {
    const batches: Array<readonly WorkflowDefinitionEditOpV1[]> = [];
    const original = createWorkflowEditorDraft({ draftId: 'roles-draft', name: 'Review' });
    let current = original;
    function Editor() {
        const [draft, setDraft] = React.useState(original);
        return <WorkflowRolesEditor draft={draft} prefix="roles" onEdit={(ops) => {
            batches.push(ops);
            const result = applyWorkflowDefinitionEditsV1(draft, ops.map(op => WorkflowDefinitionEditOpV1Schema.parse(op)));
            if (!result.ok) throw new Error('Expected role edit');
            current = result.draft;
            setDraft(result.draft);
        }} />;
    }
    const screen = await renderScreen(<Editor />);
    await act(async () => { screen.tree.root.findByType(DropdownMenu).props.onSelect('new-inline-role'); });
    expect(batches[0]).toMatchObject([{ kind: 'upsert_role', role: { roleId: 'workflow_role_1', instructions: [], runsAs: { kind: 'session' } } }]);
    await act(async () => { screen.changeTextByTestId('roles-role-workflow_role_1-name', 'Security reviewer'); });
    expect(batches[1]).toMatchObject([{ kind: 'upsert_role', role: { roleId: 'workflow_role_1', name: 'Security reviewer' } }]);
    await act(async () => { screen.changeTextByTestId('roles-role-workflow_role_1-instructions', 'Check the work'); });
    expect(current.roles).toMatchObject([{ roleId: 'workflow_role_1', name: 'Security reviewer',
        instructions: roleInstructionsFromTextV1('Check the work') }]);
    expect(screen.findByTestId('roles-role-workflow_role_1-instructions')?.props.value).toBe('Check the work');
    expect(current.blocks).toBe(original.blocks);
    expect(current.defaults).toBe(original.defaults);
    await act(async () => { await screen.pressByTestIdAsync('roles-role-workflow_role_1-reset'); });
    expect(batches.at(-1)).toEqual([{ kind: 'remove_role', roleId: 'workflow_role_1' }]);
    expect(current.roles).toEqual([]);
});

it('names a second_opinion role through the shared role display name', async () => {
    const draft = { ...createWorkflowEditorDraft({ draftId: 'roles-review', name: 'Review' }), roles: [{
        roleId: 'second_opinion', name: 'Second opinion', instructions: roleInstructionsFromTextV1('Check the work'), runsAs: { kind: 'session' as const },
    }] };
    const screen = await renderScreen(<WorkflowRolesEditor draft={draft} prefix="roles" onEdit={() => {}} />);
    expect(screen.getTextContent()).toContain('Independent check');
    expect(screen.getTextContent()).not.toContain('Second opinion');
});

it('never names a Role this person cannot read by its id', async () => {
    const roleId = 'f61f01a0-e8b7-4197-9ce1-98c481022e6c';
    const draft = { ...createWorkflowEditorDraft({ draftId: 'roles-shared', name: 'Review' }), roles: [{ roleId }] };
    const sheet = await renderScreen(<WorkflowRolesEditor draft={draft} prefix="roles" onEdit={() => {}} />);
    expect(sheet.getTextContent()).not.toContain(roleId);
    // The person can still take it out of the workflow.
    expect(sheet.findByTestId(`roles-role-${roleId}-reset`)).not.toBeNull();

    const settings = await renderScreen(<WorkflowMoreSettings draftStore={createWorkflowEditorReadable(draft)} onChange={() => {}}
        documentEditable authoringFacts={undefined} testIDPrefix="wf" />);
    expect(settings.getTextContent()).not.toContain(roleId);
    await settings.pressByTestIdAsync('wf-more-settings-toggle');
    expect(settings.getTextContent()).not.toContain(roleId);
});
