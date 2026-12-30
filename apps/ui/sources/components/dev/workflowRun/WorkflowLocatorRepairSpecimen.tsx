import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { NavigationTitleChromeProvider } from '@/components/ui/layout/navigationTitleChrome';
import type { WorkflowLocatorRepairController, WorkflowLocatorRepairState } from '@/components/workflows/run/useWorkflowLocatorRepair';
import { WorkflowLocatorRepairView, type WorkflowLocatorRepairSearchAgent } from '@/components/workflows/run/WorkflowLocatorRepairCard';
import { readWorkflowMissingControl } from '@/components/workflows/run/workflowLocatorRepair';
import { WorkflowRunContent, type WorkflowRunDetailView } from '@/components/workflows/run/WorkflowRunContent';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createWorkflowSuiteRunFixture } from '@/dev/testkit/fixtures/workflowSuiteRunFixtures';
import { getStorage, useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { useDeviceType } from '@/utils/platform/responsive';

type Block = NonNullable<Parameters<typeof createWorkflowSuiteRunFixture>[0]['tests'][number]['check']>;
const click = { kind: 'action', id: 'check', name: 'Click “Save filter”', actionId: 'browser.automation.click', input: {
    payload: { kind: 'literal', value: { locator: 'role=button[name="Save filter"]', button: 'left' } } } } as unknown as Block;
const stop = { code: 'selector_not_found', message: 'No element matches the locator.' };

const STOPS = ['test-filter-check', 'test-rename-check'];
const verified = { proposals: [{ locator: 'role=button[name="Save view"]', reason: 'It is in the same place in the filter bar and opens the same dialog.', stops: 2 }],
    accepted: STOPS, unresolved: [] };
const newRun = (state: 'running' | 'succeeded' | 'failed') => ({ kind: 'accepted' as const, findings: verified,
    run: createWorkflowRunSummaryFixture({ id: 'run-new', state, workflowCustodyState: state === 'running' ? 'pending' : 'settled', origin: { kind: 'direct' } }) });
const refused = (errorCode: 'currentness_conflict' | 'artifact_write_unavailable', saved: NonNullable<WorkflowLocatorRepairController['problem']>['saved']) => ({
    during: 'accept' as const, saved, error: new WorkflowActionError({ message: errorCode, rawCode: errorCode,
        actionFailure: { ok: false, errorCode, error: errorCode } }) });

const FOUND: WorkflowLocatorRepairState = { kind: 'found', searchRunId: 'run-search', findings: verified };
type Scene = Readonly<{ state: WorkflowLocatorRepairState }> & Partial<Pick<WorkflowLocatorRepairController, 'pending' | 'waiting' | 'problem'>>
    & Readonly<{ mayRepair?: false; offline?: true; searchAgent?: WorkflowLocatorRepairSearchAgent }>;
const SCENES = {
    unsearched: { state: { kind: 'unsearched' } },
    looking: { state: { kind: 'looking', searchRunId: 'run-search' } },
    stopped: { state: { kind: 'search_stopped', searchRunId: 'run-search', errorCode: 'agent_signed_out', agentTarget: null, machineId: null }, searchAgent: { name: 'Codex', onSignIn: () => {} } },
    'stopped-other': { state: { kind: 'search_stopped', searchRunId: 'run-search', errorCode: 'step_timeout', agentTarget: null, machineId: null }, searchAgent: { name: 'Codex', onSignIn: null } },
    found: { state: FOUND },
    nothing: { state: { kind: 'nothing', searchRunId: 'run-search', findings: { proposals: [], accepted: [], unresolved: STOPS.map((occurrence) => (
        { kind: 'no_repair' as const, occurrence, source: undefined as never, reason: 'no_replacement' as const, explanation: 'The filter bar no longer has a control that saves.' })) } } },
    running: { state: newRun('running') },
    passed: { state: newRun('succeeded') },
    red: { state: newRun('failed') },
    changed: { state: FOUND, problem: refused('currentness_conflict', null) },
    half: { state: FOUND, problem: refused('artifact_write_unavailable', { done: 1, total: 2 }) },
    approval: { state: FOUND, pending: 'accept', waiting: { artifactId: 'approval', serverId: 'home' } },
    reader: { state: FOUND, mayRepair: false },
    offline: { state: { kind: 'unsearched' }, offline: true },
} satisfies Readonly<Record<string, Scene>>;

export type WorkflowLocatorRepairScene = keyof typeof SCENES;
export const isWorkflowLocatorRepairScene = (scene: string | undefined): scene is WorkflowLocatorRepairScene => scene !== undefined && scene in SCENES;

/** Dev-only: a red suite's stopped step in each state of its repair (QA lab `qbroke`), through the real Run page. No Action is called. */
export function WorkflowLocatorRepairSpecimen(props: Readonly<{ scene: WorkflowLocatorRepairScene }>) {
    const scene: Scene = SCENES[props.scene];
    const data = React.useMemo(() => createWorkflowSuiteRunFixture({ id: 'run-broke', state: 'failed', errorCode: 'workflow_tests_failed', tests: [
        { id: 'signin', name: 'Sign in', outcome: 'passed', seconds: 9 },
        { id: 'filter', name: 'Save a filter', outcome: 'failed', check: click, stop, seconds: 22 },
        { id: 'rename', name: 'Rename a filter', outcome: 'failed', check: click, stop, seconds: 19 },
        { id: 'export', name: 'Export the list', outcome: 'passed', seconds: 14 },
    ] }), []);
    const phone = useDeviceType() === 'phone';
    const scope = useActiveServerAccountScope(null);
    React.useLayoutEffect(() => {
        getStorage().getState().applyWorkflowRunInvocationPage({ runId: data.run.id, scope,
            invocations: data.invocations.map((index) => {
                const progress = data.progressById.get(index.id);
                return progress === undefined ? index : { ...index, opened: { index, progress, parentRevision: data.run.revision } };
            }),
            mode: 'replace', nextCursor: null, parentRevision: data.run.revision });
    }, [data, scope]);
    const [selected, setSelected] = React.useState<string | null>(STOPS[0]!);
    const [view, setView] = React.useState<WorkflowRunDetailView>('flow');
    const control = selected === null ? null : readWorkflowMissingControl({ definition: data.definition, children: data.frozenChildren,
        invocations: data.invocations, progressById: data.progressById, selectedInvocationId: selected, allFailedPagesLoaded: true });
    const repair: WorkflowLocatorRepairController = { pending: null, waiting: null, problem: null, search: () => {}, accept: () => {}, retryRead: () => {}, ...scene };
    return (
        <NavigationTitleChromeProvider showsTitle={phone}>
        <View testID="workflow-locator-repair-specimen" style={styles.root}>
            <WorkflowRunContent
                active={false}
                // A phone opens the step as its own page.
                invocationPage={phone}
                run={data.run}
                title="Nightly"
                machineName="MacBook Pro"
                machineReachable={scene.offline !== true}
                definition={data.definition}
                frozenChildren={data.frozenChildren}
                suiteResults={{ results: data.memberResults }}
                testBasis={{ branch: 'checkout-redesign', commit: '9ae4f02', address: 'https://preview.shop.example' }}
                invocationProgressById={data.progressById}
                invocations={data.invocations}
                invocationsLoaded
                invocationHistoryComplete
                firstFailedInvocationId={data.firstFailedInvocationId}
                firstFailedInvocationResolution="resolved"
                selectedInvocationId={selected}
                selectedInvocationProgress={selected === null ? null : data.progressById.get(selected) ?? null}
                onSelectInvocation={setSelected}
                onDeselectInvocation={() => setSelected(null)}
                view={view}
                onChangeView={setView}
                onRunAgain={() => {}}
                onRunFailedTests={() => {}}
                onDebugInEditor={() => {}}
                locatorRepair={control === null ? null : <WorkflowLocatorRepairView
                    subject={{ runId: data.run.id, control, mayRepair: scene.mayRepair !== false, offlineMachine: scene.offline === true ? 'MacBook Pro' : null,
                        onOpenRun: () => {} }}
                    // Investigate reads this Account's Agents, which a signed-out dev page can't.
                    investigationSubject={null}
                    onDebugInEditor={() => {}}
                    testIDPrefix="workflow-run"
                    repair={repair}
                    searchAgent={scene.searchAgent ?? null}
                />}
            />
        </View>
        </NavigationTitleChromeProvider>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { flex: 1, backgroundColor: theme.colors.surface.base },
}));
