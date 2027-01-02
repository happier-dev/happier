import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { WorkflowTriggerTestSelectionV1 } from '@happier-dev/protocol/workflows/workflowTestSelectionV1';
import { WorkflowDefinitionV1Schema, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import * as React from 'react';
import { StyleSheet } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';

import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Text } from '@/components/ui/text/Text';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';

import { WorkflowSettingsOpenerContext } from '../editor/workflowSettingsReveal';
import { WorkflowPullRequestRepositoriesContext, WorkflowPullRequestStartContext } from './WorkflowTriggerTestsRow';
import { WorkflowTriggerSection } from './WorkflowTriggerSection';
import { EMPTY_WORKFLOW_TRIGGER_DRAFT, projectWorkflowTriggerRows, readWorkflowTriggerTestSelection, type WorkflowTriggerDraft } from './workflowTriggerDraft';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
afterEach(standardCleanup);

const ref = '11111111-1111-4111-8111-111111111111';
const suite = (purpose: WorkflowDefinitionV1['purpose'], names = ['Checkout', 'Sign in', 'Search']) => WorkflowDefinitionV1Schema.parse({
    version: 1, ...(purpose ? { purpose } : {}), inputs: [], defaults: {},
    blocks: names.map(name => ({ kind: 'workflow', id: name.toLowerCase().replace(' ', '-'), name, workflowRef: ref, input: {} })),
});
const nightly = { kind: 'schedule', schedule: { kind: 'cron', scheduleExpr: '0 2 * * *', everyMs: null, timezone: 'Europe/Zurich' } } as const;
const project = { machineId: 'machine-1', directory: '/src' };
const savedSet = (testSelection?: WorkflowTriggerTestSelectionV1) => ({ automationId: 'set-1', revision: 3, enabled: true, health: 'available',
    project, target: { kind: 'workflow', ref, ...(testSelection ? { testSelection } : {}) },
    triggers: [{ id: AutomationTriggerIdSchema.parse('nightly'), revision: 1, enabled: true, createdAt: 1, updatedAt: 1, nextRunAt: null,
        triggerDefinitionEnvelope: null, ...nightly }] }) as unknown as WorkflowTriggerSetV1;
const pullRequest: WorkflowTriggerDraft['adds'][number] = { clientId: 'pr', trigger: { kind: 'pluginEvent', enabled: true, sourceInstanceId: 'shop', displayLabel: 'acme/shop', observationTransport: { kind: 'durablePush', endpointMaterializationRef: { machineId: 'machine-1' } },
    eventRef: { pluginId: 'happier.scm.forge.github', localId: 'automation/pull-request-opened-v1' } } as never };

async function open(params: Readonly<{ definition: WorkflowDefinitionV1; set?: WorkflowTriggerSetV1; draft?: WorkflowTriggerDraft; presentation?: 'sentence' }>) {
    let draft = params.draft ?? EMPTY_WORKFLOW_TRIGGER_DRAFT;
    const set = params.set ?? savedSet();
    const element = () => <WorkflowTriggerSection testIDPrefix="p" set={set} draft={draft} status="ready" onRetry={() => {}}
        onChangeDraft={(next) => { draft = next; }} whereSummary={null} whereTarget={project} inputs={[]} definition={params.definition}
        {...(params.presentation ? { presentation: params.presentation } : {})} />;
    const screen = await renderScreen(element());
    const menu = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'p-trigger-tests');
    return {
        menu,
        value: () => screen.findByTestId('p-trigger-tests.trigger')!.props.accessibilityLabel as string,
        note: () => screen.findByTestId('p-trigger-tests-note')?.props.children as string | undefined,
        titles: () => menu()!.props.items.map((item: { title: string }) => item.title) as string[],
        checked: () => menu()!.props.items.filter((item: { checked?: boolean }) => item.checked).map((item: { title: string }) => item.title) as string[],
        choose: async (title: string) => {
            await act(async () => menu()!.props.onSelect(menu()!.props.items.find((item: { title: string }) => item.title === title).id));
            await screen.update(element());
        },
        selection: () => readWorkflowTriggerTestSelection(set, draft),
    };
}

const all = t('workflows.start.tests.all', { count: 3 });
const labelled = (value: string) => `${t('workflows.start.tests.title')}: ${value}`;
const changed = t('workflows.start.tests.changedFiles');

it.each([undefined, 'report-bot'] as const)('clears the monthly limit through the saved schedule’s Options (Session %s)', async (scopeSessionId) => {
    const limit = { basis: 'money_billed', unit: 'cost_usd', amount: '20',
        period: { kind: 'month', timeZoneOffsetMinutes: 0 }, response: 'pause' } as const;
    const set = { ...savedSet(), scopeSessionId,
        context: { executionTarget: { kind: 'detached_run' as const }, workspace: { directory: project.directory },
            spendingLimits: { nightly: limit } } };
    let draft = EMPTY_WORKFLOW_TRIGGER_DRAFT;
    const screen = await renderScreen(<WorkflowTriggerSection testIDPrefix="p" set={set} draft={draft} status="ready"
        accountLifetime={null} onRetry={() => {}} onChangeDraft={next => { draft = next; }}
        whereSummary={null} whereTarget={project} inputs={[]} definition={suite(undefined)} workflowDefinitionId={ref} />);
    await screen.pressByTestIdAsync('p-trigger:saved:nightly.options');
    const menu = screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'p-trigger:saved:nightly-limit');
    expect(menu).toBeDefined();
    expect(menu?.props.selectedId).toBe(limit.basis);
    await act(async () => menu?.props.onSelect('none'));
    expect(projectWorkflowTriggerRows(set, draft)[0]?.spendingLimit).toBeNull();
});

it.each([undefined, 'sentence'] as const)('chooses a saved schedule\'s tests by name and goes back to all of them (%s)', async (presentation) => {
    const row = await open({ definition: suite('suite'), presentation });
    expect(row.value()).toBe(labelled(all));
    // A schedule has no changed files to go by.
    expect(row.titles()).toEqual([all, 'Checkout', 'Sign in', 'Search']);
    await row.choose('Sign in');
    await row.choose('Search');
    expect(row.value()).toBe(labelled(t('workflows.start.tests.chosen', { chosen: 2, total: 3 })));
    expect(row.checked()).toEqual(['Sign in', 'Search']);
    await row.choose('Search');
    expect(row.selection()).toEqual({ kind: 'exact', tests: [{ blockId: 'sign-in' }] });
    // Nothing left to run is all of them again, never an empty choice.
    await row.choose('Sign in');
    expect(row.checked()).toEqual([all]);
    await row.choose('Checkout');
    await row.choose(all);
    expect(row.selection()).toBeUndefined();
});

it('offers the tests for the changed files with a pull request, and says what the schedule beside it runs', async () => {
    const row = await open({ definition: suite('suite'), draft: { ...EMPTY_WORKFLOW_TRIGGER_DRAFT, adds: [pullRequest] } });
    expect(row.note()).toBe(t('workflows.triggers.editor.sameForAllTriggers'));
    await row.choose(changed);
    expect(row.selection()).toEqual({ kind: 'changed_files' });
    expect(row.value()).toBe(labelled(changed));
    expect(row.note()).toBe(t('workflows.start.tests.changedFilesNote'));
});

it('reopens the changed-files choice of a saved pull request trigger', async () => {
    const { eventRef } = pullRequest.trigger as { eventRef: unknown };
    const saved = savedSet({ kind: 'changed_files' });
    const { schedule: _schedule, ...trigger } = saved.triggers[0] as unknown as Record<string, unknown>;
    const row = await open({ definition: suite('suite'), set: { ...saved, triggers: [{ ...trigger, kind: 'pluginEvent', eventRef }] } as never });
    expect(row.value()).toBe(labelled(changed));
    expect(row.titles()).toEqual([all, changed, 'Checkout', 'Sign in', 'Search']);
    // Nothing else starts it, so nothing needs saying about other starts.
    expect(row.note()).toBeUndefined();
    await row.choose('Checkout');
    expect(row.selection()).toEqual({ kind: 'exact', tests: [{ blockId: 'checkout' }] });
});

it('says that a chosen test is gone, and forgets it with the next choice', async () => {
    const set = savedSet({ kind: 'exact', tests: [{ blockId: 'deleted' }, { blockId: 'checkout' }] });
    const row = await open({ definition: suite('suite'), set });
    expect(row.value()).toBe(labelled(t('workflows.start.tests.chosen', { chosen: 1, total: 3 })));
    expect(row.note()).toBe(t('workflowSuites.basis.gone', { count: 1 }));
    await row.choose('Search');
    expect(row.selection()).toEqual({ kind: 'exact', tests: [{ blockId: 'checkout' }, { blockId: 'search' }] });
    expect(row.note()).toBeUndefined();
});

it.each([['an ordinary Workflow', suite(undefined)], ['a single test', suite('suite', ['Checkout'])]] as const)('asks nothing for %s', async (_name, definition) => {
    expect((await open({ definition })).menu()).toBeUndefined();
});

it('names a start by itself with nothing under it, where its one test leaves nothing to choose', async () => {
    const weekly: WorkflowTriggerDraft['adds'][number] = { clientId: 'weekly', trigger: { ...nightly, enabled: true, schedule: { ...nightly.schedule, scheduleExpr: '0 8 * * 1' } } as never };
    const lines = async (names: string[]) => {
        const screen = await renderScreen(<WorkflowTriggerSection testIDPrefix="p" set={savedSet()} draft={{ ...EMPTY_WORKFLOW_TRIGGER_DRAFT, adds: [weekly] }} status="ready" onRetry={() => {}}
            onChangeDraft={() => {}} whereSummary={null} whereTarget={project} inputs={[]} definition={suite('suite', names)} presentation="sentence" />);
        return screen.findAll(node => typeof node.type === 'string' && StyleSheet.flatten(node.props.style)?.borderTopWidth === StyleSheet.hairlineWidth).length;
    };
    expect(await lines(['Checkout', 'Sign in']) - await lines(['Checkout'])).toBe(1);
});

const readText = (screen: Awaited<ReturnType<typeof renderScreen>>) => screen.findByTestId('p-trigger-result')?.props.children as string | undefined;
async function openResult(params: Readonly<{ definition: WorkflowDefinitionV1; draft?: WorkflowTriggerDraft; presentation?: 'sentence'; openSettings?: (part: string) => void }>) {
    const set = savedSet();
    return renderScreen(<WorkflowSettingsOpenerContext.Provider value={params.openSettings ?? null}>
        <WorkflowTriggerSection testIDPrefix="p" set={set} draft={params.draft ?? { ...EMPTY_WORKFLOW_TRIGGER_DRAFT, adds: [pullRequest] }} status="ready"
            onRetry={() => {}} onChangeDraft={() => {}} whereSummary={null} whereTarget={project} inputs={[]} definition={params.definition}
            {...(params.presentation ? { presentation: params.presentation } : {})} />
    </WorkflowSettingsOpenerContext.Provider>);
}

it.each([undefined, 'sentence'] as const)('says beside a pull request trigger that the result appears there, and leads to the setting (%s)', async (presentation) => {
    const openSettings = vi.fn();
    const screen = await openResult({ definition: suite('suite'), presentation, openSettings });
    expect(readText(screen)).toBe(t('workflowSuites.settings.postedWithNames'));
    await screen.pressByTestIdAsync('p-trigger-result-change');
    expect(openSettings).toHaveBeenCalledWith('suite');
});

it('says nothing about the result for a schedule, an ordinary Workflow or a suite that posts nothing', async () => {
    const off = { ...suite('suite'), pullRequests: { status: false, comment: 'off' as const } };
    expect(readText(await openResult({ definition: off }))).toBeUndefined();
    expect(readText(await openResult({ definition: suite(undefined) }))).toBeUndefined();
    expect(readText(await openResult({ definition: suite('suite'), draft: EMPTY_WORKFLOW_TRIGGER_DRAFT }))).toBeUndefined();
    expect(readText(await openResult({ definition: suite('test') }))).toBe(t('workflowSuites.settings.postedWithNames'));
    // Only the status: no names appear.
    expect(readText(await openResult({ definition: { ...suite('suite'), pullRequests: { comment: 'off' } } }))).toBe(t('workflowSuites.settings.posted'));
});

it('shows what the page puts under a pull request start, instead of the line about the result, and only for such a start', async () => {
    const show = async (draft: WorkflowTriggerDraft) => renderScreen(<WorkflowPullRequestStartContext.Provider value={<Text testID="choices">x</Text>}>
        <WorkflowTriggerSection testIDPrefix="p" set={savedSet()} draft={draft} status="ready" presentation="sentence"
            onRetry={() => {}} onChangeDraft={() => {}} whereSummary={null} whereTarget={project} inputs={[]} definition={suite('suite')} />
    </WorkflowPullRequestStartContext.Provider>);
    const started = await show({ ...EMPTY_WORKFLOW_TRIGGER_DRAFT, adds: [pullRequest] });
    expect(started.findByTestId('choices')).not.toBeNull();
    expect(readText(started)).toBeUndefined();
    expect((await show(EMPTY_WORKFLOW_TRIGGER_DRAFT)).findByTestId('choices')).toBeNull();
});

it('tells what stands there which repositories the pull requests are in', async () => {
    const Names = () => <Text testID="repositories">{JSON.stringify(React.useContext(WorkflowPullRequestRepositoriesContext))}</Text>;
    const show = async (adds: WorkflowTriggerDraft['adds'], githubRepository?: string) => (await renderScreen(<WorkflowPullRequestStartContext.Provider value={<Names />}>
        <WorkflowTriggerSection testIDPrefix="p" set={savedSet()} draft={{ ...EMPTY_WORKFLOW_TRIGGER_DRAFT, adds }} status="ready" presentation="sentence"
            {...(githubRepository === undefined ? {} : { startContext: { repositoryFile: { githubRepository } } as never })}
            onRetry={() => {}} onChangeDraft={() => {}} whereSummary={null} whereTarget={project} inputs={[]} definition={suite('suite')} />
    </WorkflowPullRequestStartContext.Provider>)).findByTestId('repositories')?.props.children as string | undefined;
    const from = (clientId: string, nameWithOwner: string) => ({ clientId, trigger: { ...pullRequest.trigger, sourceInstanceId: clientId,
        sourceConfig: { v: 1, repository: { nameWithOwner } } } as never });
    expect(await show([from('a', 'acme/shop'), from('b', 'acme/shop'), from('c', 'acme/docs')])).toBe('["acme/shop","acme/docs"]');
    // A source that doesn't say its repository leaves it open, except in a file: its pull requests are its own repository's.
    expect(await show([pullRequest])).toBe('[null]');
    expect(await show([pullRequest], 'acme/site')).toBe('["acme/site"]');
});
