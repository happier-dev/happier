import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { NavigationTitleChromeProvider } from '@/components/ui/layout/navigationTitleChrome';
import type { WorkflowLocatorRepairController, WorkflowLocatorRepairState } from '@/components/workflows/run/useWorkflowLocatorRepair';
import { WorkflowLocatorRepairView, type WorkflowLocatorRepairSearchAgent } from '@/components/workflows/run/WorkflowLocatorRepairCard';
import { createTryItPlayback } from '@/components/reviews/tryIt/tryItPlayback';
import { projectWorkflowFlow } from '@/components/workflows/flow/workflowFlowProjection';
import { readWorkflowMissingControl, type WorkflowFailedStepsRead } from '@/components/workflows/run/workflowLocatorRepair';
import { readWorkflowTestFilmParts, type WorkflowTestFilm } from '@/components/workflows/run/workflowTestFilm';
import { WorkflowRunContent, type WorkflowRunDetailView } from '@/components/workflows/run/WorkflowRunContent';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createWorkflowSuiteRunFixture } from '@/dev/testkit/fixtures/workflowSuiteRunFixtures';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getStorage, useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { useDeviceType } from '@/utils/platform/responsive';

type Block = NonNullable<Parameters<typeof createWorkflowSuiteRunFixture>[0]['tests'][number]['check']>;
const clickOn = (locator: string) => ({ kind: 'action', id: 'check', name: 'Click “Save filter”', actionId: 'browser.automation.click', input: {
    payload: { kind: 'literal', value: { locator, button: 'left' } } } }) as unknown as Block;
const click = clickOn('role=button[name="Save filter"]');
const stop = { code: 'selector_not_found', message: 'No element matches the locator.' };

const STOPS = ['test-filter-check', 'test-rename-check'];
const verified = { proposals: [{ locator: 'role=button[name="Save view"]', reason: 'It is in the same place in the filter bar and opens the same dialog.', stops: 2 }],
    accepted: STOPS, unresolved: [] };
/** Two of three: the third test's page changed while QA looked. */
const partly = { ...verified, unresolved: [{ kind: 'no_repair' as const, occurrence: 'test-share-check', reason: 'browser_proof_stale' as const }] };
/** Nine tests: seven change, somebody edited one meanwhile, and the search never looked at another. */
const MANY = [['filter', 'Save a filter'], ['rename', 'Rename a filter'], ['share', 'Share a filter with the team'], ['empty', 'An empty name can’t be saved'],
    ['same', 'Two filters can’t share a name'], ['order', 'Saved filters keep their order'], ['escape', 'Esc closes the dialog without saving'],
    ['delete', 'Delete a filter'], ['import', 'Import filters from a file']] as const;
const many = { ...verified, accepted: MANY.slice(0, 7).map(([id]) => `test-${id}-check`),
    unresolved: [{ kind: 'no_repair' as const, occurrence: 'test-delete-check',
        oldLocator: 'role=button[name="Save filter"]', reason: 'source_refused' as const, errorCode: 'currentness_conflict' }] };
const newRun = (state: 'running' | 'succeeded' | 'failed') => ({ kind: 'accepted' as const, findings: verified,
    run: createWorkflowRunSummaryFixture({ id: 'run-new', state, workflowCustodyState: state === 'running' ? 'pending' : 'settled', origin: { kind: 'direct' } }) });
const noAgent = { during: 'search' as const, saved: null, error: new WorkflowActionError({ message: 'target_unavailable', rawCode: 'target_unavailable',
    rawDetails: { code: 'target_unavailable', reason: 'selection_unavailable' } }) };
const refused = (errorCode: 'currentness_conflict' | 'artifact_write_unavailable', saved: NonNullable<WorkflowLocatorRepairController['problem']>['saved']) => ({
    during: 'accept' as const, saved, error: new WorkflowActionError({ message: errorCode, rawCode: errorCode,
        actionFailure: { ok: false, errorCode, error: errorCode } }) });

/** The film of the open test. Its bytes come from an address no Home answers: a capture answers it with a recording. */
const CHAPTERS = [1_200, 5_400, 9_800, 14_600, 19_000].map((startOffsetMs, index, all) => ({ v: 1 as const, chapterId: `chapter-${index}`,
    actionId: 'browser.automation.click' as const, actionKind: 'click' as const, startOffsetMs, endOffsetMs: startOffsetMs + 700, status: index === all.length - 1 ? 'failed' as const : 'succeeded' as const,
    requesterClass: 'agent' as const, diagnosticsRefs: [] }));
const FILM = { status: 'kept' as const, chapters: CHAPTERS, download: { blobId: 'specimen-film', mime: 'video/mp4', sizeBytes: 1, sha256: '0'.repeat(64) } };
const LIFETIME: ServerAccountScopeLifetime = { scope: { serverId: 'home', accountId: 'specimen' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
const readSpecimenFilm = async (_reference: unknown, signal: AbortSignal) => new Uint8Array(await (await fetch('/dev/specimen-film.mp4', { signal })).arrayBuffer());

const FOUND: WorkflowLocatorRepairState = { kind: 'found', searchRunId: 'run-search', findings: verified };
type Scene = Readonly<{ state: WorkflowLocatorRepairState }> & Partial<Pick<WorkflowLocatorRepairController, 'pending' | 'waiting' | 'problem'>>
    & Readonly<{ mayRepair?: false; offline?: true; searchRefusal?: string; searchAgent?: WorkflowLocatorRepairSearchAgent; tests?: typeof MANY | readonly (typeof MANY)[number][];
        read?: WorkflowFailedStepsRead; film?: WorkflowTestFilm; check?: Block }>;
const SCENES = {
    unsearched: { state: { kind: 'unsearched' } },
    'not-started': { state: { kind: 'unsearched' }, searchRefusal: 'encryption_material_unavailable' },
    looking: { state: { kind: 'looking', searchRunId: 'run-search' } },
    stopped: { state: { kind: 'search_stopped', searchRunId: 'run-search', errorCode: 'agent_signed_out', agentTarget: null, machineId: null }, searchAgent: { name: 'Codex', onSignIn: () => {} } },
    'stopped-other': { state: { kind: 'search_stopped', searchRunId: 'run-search', errorCode: 'step_timeout', agentTarget: null, machineId: null }, searchAgent: { name: 'Codex', onSignIn: null } },
    found: { state: FOUND },
    one: { state: { kind: 'found', searchRunId: 'run-search', findings: { ...verified, accepted: STOPS.slice(0, 1) } }, tests: MANY.slice(0, 1) },
    partly: { state: { kind: 'found', searchRunId: 'run-search', findings: partly }, tests: MANY.slice(0, 3) },
    many: { state: { kind: 'found', searchRunId: 'run-search', findings: many }, tests: MANY },
    reading: { state: FOUND, read: 'loading' },
    'tests-unread': { state: { kind: 'found', searchRunId: 'run-search', findings: many }, read: 'unreadable' },
    more: { state: { kind: 'unsearched' }, read: 'more' },
    'more-unread': { state: { kind: 'looking', searchRunId: 'run-search' }, tests: MANY.slice(0, 1), read: 'unreadable' },
    nothing: { state: { kind: 'nothing', searchRunId: 'run-search', findings: { proposals: [], accepted: [], unresolved: STOPS.map((occurrence) => (
        { kind: 'no_repair' as const, occurrence, source: undefined as never, reason: 'no_replacement' as const, explanation: 'The filter bar no longer has a control that saves.' })) } } },
    running: { state: newRun('running') },
    passed: { state: newRun('succeeded') },
    red: { state: newRun('failed') },
    'no-agent': { state: { kind: 'unsearched' }, problem: noAgent },
    changed: { state: FOUND, problem: refused('currentness_conflict', null) },
    half: { state: FOUND, problem: refused('artifact_write_unavailable', { done: 1, total: 2 }) },
    approval: { state: FOUND, pending: 'accept', waiting: { artifactId: 'approval', serverId: 'home' } },
    reader: { state: FOUND, mayRepair: false },
    offline: { state: { kind: 'unsearched' }, offline: true },
    /** The test knows the control only by the page's code, before and after. */
    unnamed: { check: clickOn('#save-filter'), film: FILM, state: { kind: 'found', searchRunId: 'run-search', findings: { ...verified,
        proposals: [{ locator: '#keep-filter', reason: 'The button is now called “Keep filter”.', stops: 2 }] } } },
    'found-film': { state: FOUND, film: FILM },
    film: { state: { kind: 'unsearched' }, film: FILM },
    'film-saving': { state: { kind: 'unsearched' }, film: { status: 'saving' } },
    'film-missing': { state: { kind: 'unsearched' }, film: { status: 'not_kept', reason: 'quota_exceeded' } },
} satisfies Readonly<Record<string, Scene>>;

export type WorkflowLocatorRepairScene = keyof typeof SCENES;
export const isWorkflowLocatorRepairScene = (scene: string | undefined): scene is WorkflowLocatorRepairScene => scene !== undefined && scene in SCENES;

/** Dev-only: a red suite's stopped step in each state of its repair (QA lab `qbroke`), through the real Run page. No Action is called. */
export function WorkflowLocatorRepairSpecimen(props: Readonly<{ scene: WorkflowLocatorRepairScene }>) {
    const scene: Scene = SCENES[props.scene];
    const data = React.useMemo(() => createWorkflowSuiteRunFixture({ id: 'run-broke', state: 'failed', errorCode: 'workflow_tests_failed', tests: [
        { id: 'signin', name: 'Sign in', outcome: 'passed', seconds: 9 },
        ...(scene.tests ?? MANY.slice(0, 2)).map(([id, name]) => ({ id, name, outcome: 'failed' as const, check: scene.check ?? click, stop, seconds: 22 })),
        { id: 'export', name: 'Export the list', outcome: 'passed', seconds: 14 },
    ] }), [scene]);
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
        invocations: data.invocations, progressById: data.progressById, selectedInvocationId: selected, read: scene.read ?? 'all',
        names: { run: 'Nightly', nodesById: projectWorkflowFlow(data.definition, data.frozenChildren).nodesById } });
    const repair: WorkflowLocatorRepairController = { pending: null, waiting: null, problem: null, search: () => {}, accept: () => {}, retryRead: () => {}, ...scene };
    const { film } = scene;
    const testFilm = React.useMemo(() => {
        if (film === undefined) return null;
        const playback = createTryItPlayback();
        const steps = new Map(selected === null ? [] : [[selected, CHAPTERS.at(-1)!] as const]);
        playback.open(CHAPTERS.at(-1)!.startOffsetMs - 2_000, { play: false });
        return { reading: { film, playback, steps, parts: film.status === 'kept' ? readWorkflowTestFilmParts(film, steps, data.invocations) : [] },
            lifetime: LIFETIME, readFile: readSpecimenFilm, address: 'preview.shop.example', isActive: true };
    }, [data, film, selected]);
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
                testFilm={testFilm}
                locatorRepair={control === null ? null : <WorkflowLocatorRepairView
                    subject={{ runId: data.run.id, control, mayRepair: scene.mayRepair !== false, offlineMachine: scene.offline === true ? 'MacBook Pro' : null,
                        searchRefusal: scene.searchRefusal ?? null, onOpenRun: () => {}, onReadFailedSteps: async () => null }}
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
