import * as React from 'react';
import { afterEach, expect, it } from 'vitest';

import { getResolvedBackendCatalogEntries } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { AgentInputChipPickerPopover } from '@/components/sessions/agentInput/components/AgentInputChipPickerPopover';
import { Switch } from '@/components/ui/forms/Switch';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { buildWorkflowDefinitionCandidate, buildWorkflowEditorDraftFromDefinition } from '@/sync/domains/workflows/workflowAuthoring';
import { createWorkflowEditorDraft, type WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';

import { WorkflowSuitePullRequestSection } from '../suite/WorkflowSuitePullRequestSection';
import { createWorkflowEditorReadable } from './workflowEditorDraftStore';
import { WorkflowMoreSettings } from './WorkflowMoreSettings';
import { WORKFLOW_STACKED_LABEL_TRACK, WorkflowKindCardLabelTrack } from './WorkflowStepDataEditor';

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

const LABELS = { comment: 'workflowSuites.settings.comment', pictures: 'workflowSuites.settings.pictures' } as const;
const choice = (screen: Awaited<ReturnType<typeof open>>['screen'], key: keyof typeof LABELS) =>
    screen.findAllByType(SegmentedTabBar).find(node => node.props.accessibilityLabel === t(LABELS[key]));
type Policy = WorkflowEditorDraft['pullRequests'];

/** Opens a definition with this policy, presses one answer after the other, and reads what is saved. */
async function press(pullRequests: Policy, ...answers: readonly (readonly [keyof typeof LABELS, string])[]): Promise<Policy> {
    const { screen, store } = await open(suite({ pullRequests }));
    for (const [key, id] of answers) await act(async () => { choice(screen, key)!.props.onSelectTab(id); });
    return buildWorkflowDefinitionCandidate(store.get()).pullRequests;
}

it('looks for repairs until switched off, and keeps that through save and reopen', async () => {
    const { store, control, set } = await open(suite());
    const untouched = buildWorkflowDefinitionCandidate(store.get());
    expect(control('locator-repair')!.props.value).toBe(true);
    await set('locator-repair', false);
    const saved = buildWorkflowDefinitionCandidate(store.get());
    expect(saved).toMatchObject({ automaticLocatorRepair: false });
    const again = await open(buildWorkflowEditorDraftFromDefinition({ draftId: 'again', name: 'Shop tests', definition: saved }));
    expect(again.control('locator-repair')!.props.value).toBe(false);
    await again.set('locator-repair', true);
    expect(buildWorkflowDefinitionCandidate(again.store.get())).toEqual(untouched);
});

it('comments when something fails and sends no pictures until somebody chooses, and keeps each choice through save and reopen', async () => {
    const { screen, store } = await open(suite());
    const untouched = buildWorkflowDefinitionCandidate(store.get());
    const shown = (at: typeof screen) => [choice(at, 'comment')!.props.activeTabId, choice(at, 'pictures')!.props.activeTabId];
    expect(shown(screen)).toEqual(['on_failure', 'none']);
    // The answer says it all: no line repeats it.
    expect(screen.findByTestId('wf-more-settings-comment-note')).toBeNull();
    expect(screen.findByTestId('wf-more-settings-pictures-note')).toBeNull();
    await act(async () => { choice(screen, 'comment')!.props.onSelectTab('always'); });
    await act(async () => { choice(screen, 'pictures')!.props.onSelectTab('failed'); });
    // Who will see them is said once there are any.
    expect(screen.findByTestId('wf-more-settings-pictures-note')).not.toBeNull();
    const saved = buildWorkflowDefinitionCandidate(store.get());
    expect(saved.pullRequests).toEqual({ comment: 'always', pictures: 'failed' });

    const again = await open(buildWorkflowEditorDraftFromDefinition({ draftId: 'again', name: 'Shop tests', definition: saved }));
    expect(shown(again.screen)).toEqual(['always', 'failed']);
    await act(async () => { choice(again.screen, 'comment')!.props.onSelectTab('on_failure'); });
    await act(async () => { choice(again.screen, 'pictures')!.props.onSelectTab('none'); });
    // A None somebody chose stays one; nobody having chosen is something else.
    expect(buildWorkflowDefinitionCandidate(again.store.get())).toEqual({ ...untouched, pullRequests: { pictures: 'none' } });
});

it('takes the commit status along with Never, and gives back what the file said', async () => {
    expect(await press(undefined, ['comment', 'off'])).toEqual({ status: false, comment: 'off' });
    expect(await press({ status: false, comment: 'off' }, ['comment', 'on_failure'])).toBeUndefined();
    // A file that switched only the status off keeps that through every other choice, Never included.
    expect(await press({ status: false, comment: 'always' }, ['comment', 'on_failure'], ['pictures', 'all'])).toEqual({ status: false, pictures: 'all' });
    expect(await press({ status: false, comment: 'always' }, ['comment', 'off'], ['comment', 'always'])).toEqual({ status: false, comment: 'always' });
    expect(await press({ pictures: 'failed' }, ['comment', 'off'], ['comment', 'on_failure'])).toEqual({ pictures: 'failed' });
});

it('says that the status still shows where a file switches only the comment off, and offers no pictures without a comment', async () => {
    const { screen } = await open(suite({ pullRequests: { comment: 'off' } }));
    expect(screen.findByTestId('wf-more-settings-comment-note')?.props.children).toBe(t('workflowSuites.settings.statusOnly'));
    expect(choice(screen, 'pictures')!.props.disabled).toBe(true);
    expect((await open(suite({ pullRequests: { status: false, comment: 'off' } }))).screen.findByTestId('wf-more-settings-comment-note')).toBeNull();
});

it('shares the whole row between the answers once they stand under their label, and keeps their own width beside it', async () => {
    const store = createWorkflowEditorReadable(suite());
    const props = { draftStore: store, onChange: () => {}, editable: true };
    const sizing = (screen: Awaited<ReturnType<typeof open>>['screen']) => choice(screen, 'comment')!.props.segmentSizing;
    const settings = (stacked: boolean) => renderScreen(
        <WorkflowKindCardLabelTrack.Provider value={stacked ? WORKFLOW_STACKED_LABEL_TRACK : { width: 120, report: () => {} }}>
            <WorkflowMoreSettings {...props} documentEditable authoringFacts={FACTS} reveal={{ part: 'suite' }} testIDPrefix="wf" />
        </WorkflowKindCardLabelTrack.Provider>);
    expect(sizing(await settings(true))).toBe('equal-or-label');
    expect(sizing(await settings(false))).toBe('content');

    // The suite's page: its row decides by its own width.
    const page = await renderScreen(<WorkflowSuitePullRequestSection {...props} testIDPrefix="suite" />);
    const measure = (width: number) => act(async () => {
        // The row's own measured view is the outermost one in it.
        page.findHostByTestId('suite-comment-row')!.findAll(({ type, props: { onLayout } }) => typeof type === 'string' && typeof onLayout === 'function')[0]!
            .props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height: 44 } } });
    });
    await measure(350);
    expect(sizing(page)).toBe('equal-or-label');
    await measure(900);
    expect(sizing(page)).toBe('content');
});

it('offers a test only what a test does, and an ordinary Workflow nothing', async () => {
    const test = await open(suite({ purpose: 'test' }));
    expect(choice(test.screen, 'comment')).toBeDefined();
    expect(test.control('locator-repair')).toBeUndefined();
    const ordinary = await open(suite({ purpose: undefined }));
    expect(choice(ordinary.screen, 'comment')).toBeUndefined();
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
