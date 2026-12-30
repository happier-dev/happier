import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { createWorkflowSuiteRunFixture } from '@/dev/testkit/fixtures/workflowSuiteRunFixtures';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { createWorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';

import { useControlledWorkflowEditorDraftStore } from '../editor/workflowEditorDraftStore';
import { WorkflowSuiteTests } from './WorkflowSuiteTests';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/workflows' }).module);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

type SuiteRun = Parameters<typeof createWorkflowSuiteRunFixture>[0];
const DRAFT = { ...createWorkflowEditorDraft({ draftId: 'suite', name: 'Shop', blocks: ['signIn', 'search', 'checkout'].map((id) =>
    ({ kind: 'workflow', id, name: id, workflowRef: 'builtin:keep-going', input: {} })) }), purpose: 'suite' as const };

/** `runs`: newest first, as the list of last Runs hands them over. */
function Suite(props: Readonly<{ runs: readonly SuiteRun[] }>) {
    const made = props.runs.map((run) => createWorkflowSuiteRunFixture(run));
    return <WorkflowSuiteTests draftStore={useControlledWorkflowEditorDraftStore(DRAFT)} onChange={() => {}} onBlockRemoved={undefined} onSelect={() => {}}
        onOpenStep={() => {}} onEditSteps={() => {}} editable={false} issues={new Map()} composerScope={{ kind: 'machine', machineId: 'm1' }}
        runs={made.map(({ run }) => ({ id: run.id, summary: run }))} results={new Map(made.map(({ run, memberResults }) => [run.id, memberResults]))}
        currentWorkflowRef={null} accountLifetime={null} testIDPrefix="tests" />;
}
const FULL: SuiteRun = { id: 'full', state: 'failed', tests: [{ id: 'signIn', outcome: 'passed' }, { id: 'search', outcome: 'flaky' }, { id: 'checkout', outcome: 'failed' }] };

async function readLines(runs: readonly SuiteRun[]) {
    const screen = await renderScreen(<Suite runs={runs} />);
    return ['signIn', 'search', 'checkout'].map((id) => String(screen.findHostByTestId(`tests-line-${id}`)?.props.accessibilityLabel).split(' · '));
}

afterEach(() => standardCleanup());

it('keeps what a test last came to when the newest Run left it out', async () => {
    const full = await readLines([FULL]);
    expect(full.map((words) => words.length)).toEqual([2, 2, 2]);
    // "Run failed tests again": the two others are skipped there, and so is a Run stopped before its first test.
    const again = await readLines([
        { id: 'stopped', state: 'cancelled', tests: [{ id: 'signIn', outcome: 'not_run' }, { id: 'search', outcome: 'not_run' }, { id: 'checkout', outcome: 'not_run' }] },
        { id: 'again', state: 'succeeded', tests: [{ id: 'signIn', outcome: 'not_chosen' }, { id: 'search', outcome: 'not_chosen' }, { id: 'checkout', outcome: 'passed' }] },
        FULL,
    ]);
    const [passed, flaky] = [full[0]![1], full[1]![1]];
    expect(again.map((words) => words[1])).toEqual([passed, flaky, passed]);
    // Only the spoken name says the result is older; the row keeps its few words.
    expect(again.map((words) => words.length)).toEqual([3, 3, 3]);
});

it('shows one chosen test beside the older results, and an empty ring where a test never ran', async () => {
    const [signIn, search, checkout] = await readLines([
        { id: 'one', state: 'failed', tests: [{ id: 'search', outcome: 'failed' }] },
        { id: 'before', state: 'succeeded', tests: [{ id: 'signIn', outcome: 'passed' }, { id: 'search', outcome: 'passed' }, { id: 'checkout', outcome: 'not_chosen' }] },
    ]);
    const failed = (await readLines([FULL]))[2]![1];
    expect([signIn!.length, search, checkout]).toEqual([3, ['search', failed], ['checkout']]);
});
