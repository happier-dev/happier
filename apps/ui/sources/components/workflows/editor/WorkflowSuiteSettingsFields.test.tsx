import * as React from 'react';
import { afterEach, expect, it } from 'vitest';

import { getResolvedBackendCatalogEntries } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { AgentInputChipPickerPopover } from '@/components/sessions/agentInput/components/AgentInputChipPickerPopover';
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
        authoringFacts={FACTS} reveal={{ part: 'suite' }} testIDPrefix="wf" />);
    const control = (key: string) => screen.findAllByType(Switch).find(node => node.props.testID === `wf-more-settings-${key}`);
    return { screen, store, control, set: (key: string, on: boolean) => act(async () => { control(key)!.props.onValueChange(on); }) };
}
const agent = (id: string) => ({ kind: 'agent' as const, identity: { pluginId: `happier.agent.${id}`, localId: id } });
const FACTS = { agentTargets: getResolvedBackendCatalogEntries({ enabledAgentIds: ['claude', 'codex'] }).map((entry) => (
    { id: entry.backendTargetKey, label: entry.title, target: agent(entry.agentId!), agentId: entry.agentId!, pickerEntry: entry })) };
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

const REPAIR_AGENT = 'wf-more-settings-locator-repair-agent';
const savedTest = { kind: 'workflow' as const, id: 'sign-in', workflowRef: 'builtin:keep-going', input: {} };

it('lets a suite of saved tests choose who looks for repairs, beside the switch, and go back to the test’s own Agent', async () => {
    const { screen, store, set } = await open(suite({ blocks: [savedTest] }));
    const unchosen = buildWorkflowDefinitionCandidate(store.get());
    await screen.pressByTestIdAsync(`${REPAIR_AGENT}-agentTarget`);
    const picker = () => screen.findAllByType(AgentInputChipPickerPopover).find(node => node.props.open)!;
    // Not chosen is a choice of its own, and it is the one in force.
    const [own] = picker().props.options;
    expect(picker().props.selectedOptionId).toBe(own.id);
    const codex = picker().props.options.find(({ label }: { label: string }) => label === 'Codex')!;
    await act(async () => { picker().props.onSelect(codex.id); });
    expect(buildWorkflowDefinitionCandidate(store.get())).toMatchObject({ defaults: { agentTarget: agent('codex') } });
    await act(async () => { picker().props.onSelect(own.id); });
    expect(buildWorkflowDefinitionCandidate(store.get())).toEqual(unchosen);

    await set('locator-repair', false);
    expect(screen.findByTestId(`${REPAIR_AGENT}-agentTarget`)).toBeNull();
});

it('leaves the choice to “Who runs it” once the suite has an Agent step of its own', async () => {
    const { screen } = await open(suite({ blocks: [{ kind: 'step', id: 'report', name: 'Report', document: { text: 'Report', references: [], attachments: [] }, input: [], result: { kind: 'text' } }, savedTest] }));
    expect(screen.findByTestId(`${REPAIR_AGENT}-agentTarget`)).toBeNull();
    expect(screen.findByTestId('wf-more-settings-locator-repair-agent-note')).not.toBeNull();
});
