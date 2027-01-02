import type { WorkflowSuiteMemberResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { WORKFLOW_BROWSER_SIZE_INPUT_V1 } from '@happier-dev/protocol/workflows/workflowReviewCaptureV1';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';
import * as React from 'react';
import { ScrollView, View } from 'react-native';

import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { useControlledWorkflowEditorDraftStore } from '@/components/workflows/editor/workflowEditorDraftStore';
import type { WorkflowRunWindow } from '@/components/workflows/library/workflowLibraryReads';
import { WorkflowEditorBody, type WorkflowEditorView } from '@/components/workflows/screens/WorkflowEditorBody';
import { WorkflowSuiteLastRuns } from '@/components/workflows/suite/WorkflowSuiteLastRuns';
import { createWorkflowPullRequestPreviewSource } from '@/components/workflows/suite/workflowPullRequestPreviewSource';
import { WorkflowSuitePullRequestSection } from '@/components/workflows/suite/WorkflowSuitePullRequestSection';
import { WorkflowSuiteTests } from '@/components/workflows/suite/WorkflowSuiteTests';
import { projectAccountTriggerRows } from '@/components/workflows/triggers/accountTriggerRows';
import { formatTriggerSetSentence } from '@/components/workflows/triggers/formatTriggerSummary';
import { SubjectTriggersSectionContent } from '@/components/workflows/triggers/SubjectTriggersSection';
import { WorkflowPullRequestRepositoriesContext } from '@/components/workflows/triggers/WorkflowTriggerTestsRow';
import { WorkflowTriggerSection } from '@/components/workflows/triggers/WorkflowTriggerSection';
import { EMPTY_WORKFLOW_TRIGGER_DRAFT, type WorkflowTriggerDraft } from '@/components/workflows/triggers/workflowTriggerDraft';
import { createMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createWorkflowSuiteRunFixture } from '@/dev/testkit/fixtures/workflowSuiteRunFixtures';
import { answerWorkflowSuiteRunReads, KEPT_TEST_FILM, SUITE_RUN_LIFETIME } from '@/dev/testkit/fixtures/workflowSuiteRunReadsFixture';
import { createWorkflowEditorDraft, type WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { setWorkflowSuiteBrowserSizes } from '@/sync/domains/workflows/workflowSuiteDraft';

const SCENES = ['nightly', 'new', 'readonly', 'ended', 'dates', 'sixty', 'loop', 'broken', 'runs', 'sizes', 'preview-failed', 'preview-passed', 'preview-none', 'preview-unmatched', 'preview-unchanged', 'preview-chosen', 'preview-viewer', 'schedules', 'project'] as const;
type Scene = (typeof SCENES)[number];
export const isWorkflowSuitePageScene = (scene: string | undefined): scene is Scene => SCENES.some((known) => known === scene);

const REF = '11111111-1111-4111-8111-111111111111';
const NAMES = ['Sign up', 'Sign in', 'Search', 'Product page', 'Checkout', 'Order history', 'Profile', 'Address book', 'Gift cards', 'Returns', 'Wish list',
    'Newsletter', 'Refunds', 'Sign out'];
const MACHINE = createMachineFixture({ id: 'mac', metadata: createMachineMetadataFixture({ host: 'macbook-pro', displayName: 'MacBook Pro', homeDir: '/Users/sam' }) });
const WHERE = { machineId: MACHINE.id, directory: '/Users/sam/shop' };
const NIGHTLY = { automationId: 'set', revision: 1, enabled: true, health: 'available', project: WHERE, target: { kind: 'workflow', ref: REF },
    triggers: [{ id: 'nightly', revision: 1, enabled: true, createdAt: 1, updatedAt: 1, nextRunAt: null, triggerDefinitionEnvelope: null,
        kind: 'schedule', schedule: { kind: 'cron', scheduleExpr: '0 2 * * *', everyMs: null, timezone: null } }] } as unknown as WorkflowTriggerSetV1;

const PROJECT_SUBJECT = { kind: 'project', serverId: 'home', projectKey: 'shop' } as const;
/** Two schedules of one suite: every night, and in the morning of each workday. */
const SCHEDULES = { ...NIGHTLY, triggers: [...NIGHTLY.triggers, { ...NIGHTLY.triggers[0], id: 'workdays',
    schedule: { kind: 'cron', scheduleExpr: '30 8 * * 1-5', everyMs: null, timezone: null } }] } as unknown as WorkflowTriggerSetV1;

/** One-time starts: `ended`, each in its own way, or `dates`, all still to come. */
const onceSet = (starts: readonly Readonly<Record<string, unknown>>[]) => ({ ...NIGHTLY, triggers: starts.map((start, index) => ({ ...NIGHTLY.triggers[0], id: `once-${index}`, ...start })) }) as unknown as WorkflowTriggerSetV1;
const onceAt = (scheduledAt: number) => ({ schedule: { kind: 'once', scheduledAt } });
const ENDED = onceSet([
    { ...onceAt(Date.now() - 5 * 3_600_000), remainingOccurrences: 0, nextRunAt: null },
    { ...onceAt(Date.now() - 4 * 3_600_000), remainingOccurrences: 0, nextRunAt: null, spentOnceRun: { runState: 'succeeded', startedAt: Date.now() - 4 * 3_600_000 } },
    { ...onceAt(Date.now() - 3 * 3_600_000), remainingOccurrences: 0, nextRunAt: null, spentOnceRun: { runState: 'cancelled', startedAt: null } }]);
const DATES = onceSet([...ENDED.triggers, ...[1, 2, 3, 4, 5].map(day => {
    const scheduledAt = Date.now() + day * 86_400_000;
    return { ...onceAt(scheduledAt), remainingOccurrences: 1, nextRunAt: scheduledAt };
})] as never);
const setOf = (scene: Scene) => scene === 'new' ? null : scene === 'ended' ? ENDED : scene === 'dates' ? DATES : scene === 'schedules' ? SCHEDULES : NIGHTLY;

const test = (id: string, name: string | undefined, workflowRef = 'builtin:keep-going'): WorkflowBlock =>
    ({ kind: 'workflow', id, ...(name === undefined ? {} : { name }), workflowRef, input: {} });
const command = (id: string, name: string) => ({ kind: 'action', id, name, actionId: 'machine.command.run', input: { command: { kind: 'literal', value: name } } }) as WorkflowBlock;
const SETUP = { kind: 'group', id: 'setup', purpose: 'setup', body: [command('seed', 'Seed the shop'), command('start', 'Start the app')] } as WorkflowBlock;

function blocksOf(scene: Scene): WorkflowBlock[] {
    if (scene === 'new') return [];
    if (scene === 'ended') return [test('t0', 'Checkout')];
    if (scene === 'sixty') return Array.from({ length: 60 }, (_, index) => test(`t${index}`, `${NAMES[index % NAMES.length]} ${index + 1}`));
    if (scene === 'loop') return [test('t0', 'Sign in'), { kind: 'loop', id: 'shops', name: 'Each shop', repetition: { kind: 'items',
        items: { kind: 'literal', value: ['Berlin', 'Paris'] }, execution: 'sequential', failurePolicy: 'collect_outcomes' }, body: [test('t1', 'Checkout'), command('clean', 'Empty the basket')] } as unknown as WorkflowBlock,
    command('report', 'Collect the report')];
    if (scene === 'broken') return [test('t0', 'A checkout with two vouchers, a gift card and an address outside the delivery area that has to be refused with a reason'),
        test('t1', undefined, '22222222-2222-4222-8222-222222222222'), test('t2', undefined, ''), test('t3', 'Checkout'), test('t4', 'Checkout')];
    return [SETUP, ...NAMES.map((name, index) => test(`t${index}`, name)), command('report', 'Collect the report')];
}

/** The suite as its "Runs on" chip leaves it once Phone and Tablet are ticked. */
const atSizes = (draft: WorkflowEditorDraft) => setWorkflowSuiteBrowserSizes(draft, [{ name: 'Phone', width: 412, height: 839 }, { name: 'Tablet', width: 712, height: 1138 }],
    { 'builtin:keep-going': [{ name: WORKFLOW_BROWSER_SIZE_INPUT_V1, valueType: 'json', required: false, default: { kind: 'preset', presetId: 'laptop' } }] }).draft;

const HOUR = 3_600_000;
/** Finished Runs with their outcomes, one that ran the failed tests again, and one that goes on: only the list and the rows, since their reads need a Home. */
function RunsScene() {
    const [expanded, setExpanded] = React.useState(false);
    const [draft, setDraft] = React.useState(() => ({ ...createWorkflowEditorDraft({ draftId: 'suite-runs', name: 'Shop tests', blocks: blocksOf('nightly') }), purpose: 'suite' as const }));
    const draftStore = useControlledWorkflowEditorDraftStore(draft);
    const { rows, results } = React.useMemo(() => {
        const made = ([['r0', 'running', []], ['again', 'failed', ['passed', 'not_set_up']], ['r1', 'failed', ['failed', 'not_set_up']], ['r2', 'succeeded', []], ['r3', 'failed', ['not_set_up', 'not_set_up']], ['r4', 'cancelled', ['not_run', 'not_run', 'not_run']]] as const).map(([id, state, odd], index) => {
            const run = createWorkflowSuiteRunFixture({ id, state, tests: NAMES.map((name, at) => ({ id: `t${at}`, name, outcome: odd[at] ?? (id === 'again' ? 'not_chosen' : at === 5 && id === 'r1' ? 'flaky' : 'passed') })) });
            const createdAt = new Date(Date.now() - (index * 21 + 1) * HOUR);
            return { id, results: run.memberResults, summary: { ...run.run, createdAt: createdAt.toISOString(),
                finishedAt: state === 'running' ? null : new Date(createdAt.getTime() + 108_000).toISOString() } };
        });
        return { rows: made.map(({ id, summary }) => ({ id, summary, automation: null })),
            results: new Map<string, readonly WorkflowSuiteMemberResultV1[]>(made.filter((run) => run.summary.finishedAt !== null).map((run) => [run.id, run.results])) };
    }, []);
    const runs = { rows, status: 'loaded', hasMore: false, loadingMore: false, serverId: null, accountLifetime: null } as unknown as WorkflowRunWindow;
    return (
        <ScrollView contentContainerStyle={{ padding: 24 }}>
            <View testID="workflow-editor-suite" style={{ width: '100%', maxWidth: 760, alignSelf: 'center' }}>
                <ListPresentationProvider value="page" pageInsets="contained">
                    <WorkflowSuiteLastRuns runs={runs} results={results} expanded={expanded} onChangeExpanded={setExpanded} testIDPrefix="suite" />
                    <WorkflowSuiteTests draftStore={draftStore} onChange={(next) => setDraft(next as never)} onBlockRemoved={undefined} onSelect={() => {}} onOpenStep={() => {}} onEditSteps={() => {}}
                        editable runs={rows} results={results} issues={new Map()} composerScope={{ kind: 'machine', machineId: MACHINE.id }}
                        currentWorkflowRef={null} accountLifetime={null} testIDPrefix="suite-tests" />
                </ListPresentationProvider>
            </View>
        </ScrollView>
    );
}

/** "On the pull request" and its preview, over Runs the specimen answers itself. A film's bytes come from an address no Home answers: a capture answers it. */
function PreviewScene({ scene }: Readonly<{ scene: PreviewSceneName }>) {
    const [draft, setDraft] = React.useState(() => ({ ...createWorkflowEditorDraft({ draftId: scene, name: 'Shop tests', blocks: blocksOf('nightly') }), purpose: 'suite' as const,
        ...(scene === 'preview-chosen' ? { pullRequests: { pictures: 'none' as const } } : {}) }));
    const draftStore = useControlledWorkflowEditorDraftStore(draft);
    const { runs, createSource } = React.useMemo(() => {
        const skippedReason = scene === 'preview-unmatched' ? 'no_matching_tests' : scene === 'preview-unchanged' ? 'unchanged' : null;
        const red = scene !== 'preview-passed' && skippedReason === null;
        const suite = createWorkflowSuiteRunFixture({ id: 'run-last', state: skippedReason !== null ? 'skipped' : red ? 'failed' : 'succeeded', ...(skippedReason !== null ? { skippedReason } : red ? { errorCode: 'workflow_tests_failed' } : {}),
            tests: NAMES.map((name, at) => ({ id: `t${at}`, name, outcome: skippedReason !== null ? 'skipped' : !red ? 'passed' : at === 4 || at === 12 ? 'failed' : at === 5 ? 'flaky' : 'passed' })) });
        const createdAt = new Date(Date.now() - 2 * HOUR).toISOString();
        const actions = answerWorkflowSuiteRunReads(suite, { title: 'Shop tests', noneSelected: scene === 'preview-unmatched', film: (id) => id === 'test-t4' ? KEPT_TEST_FILM
            : id === 'test-t12' ? { status: 'not_kept', reason: 'quota_exceeded' } : { status: 'dropped', reason: 'passed' } });
        return {
            runs: { rows: scene === 'preview-none' ? [] : [{ id: suite.run.id, summary: { ...suite.run, createdAt }, automation: null }], status: 'loaded', hasMore: false, loadingMore: false,
                retry: async () => undefined, serverId: 'home', accountLifetime: SUITE_RUN_LIFETIME } as unknown as WorkflowRunWindow,
            createSource: (input: Parameters<typeof createWorkflowPullRequestPreviewSource>[0]) => createWorkflowPullRequestPreviewSource({ ...input, actions,
                readRepository: async () => scene === 'preview-failed' ? { success: true, kind: 'private' } : scene === 'preview-viewer' ? { success: true, kind: 'not_found' }
                    : { success: true, kind: 'public', repository: { label: 'acme/shop', url: 'https://github.com/acme/shop' } },
                readFile: async (_reference, signal) => new Uint8Array(await (await fetch('/dev/specimen-film.mp4', { signal })).arrayBuffer()) }),
        };
    }, [scene]);
    return (
        <ScrollView contentContainerStyle={{ padding: 24 }}>
            <View testID="workflow-editor-suite" style={{ width: '100%', maxWidth: 760, alignSelf: 'center' }}>
                <ListPresentationProvider value="page" pageInsets="contained">
                    <WorkflowSuiteLastRuns runs={runs} results={NO_RESULTS} expanded={false} onChangeExpanded={() => {}} testIDPrefix="suite" />
                    <WorkflowPullRequestRepositoriesContext.Provider value={scene === 'preview-viewer' ? SHOP_AND_UNNAMED : SHOP}>
                        <WorkflowSuitePullRequestSection draftStore={draftStore} onChange={(next) => setDraft(next as never)} editable={scene !== 'preview-viewer'} runs={runs} createSource={createSource}
                            onRunNow={() => {}} testIDPrefix="suite-pull-request" />
                    </WorkflowPullRequestRepositoriesContext.Provider>
                </ListPresentationProvider>
            </View>
        </ScrollView>
    );
}
type PreviewSceneName = Extract<Scene, `preview-${string}`>;
const isPreviewScene = (scene: Scene): scene is PreviewSceneName => scene.startsWith('preview-');
const SHOP = ['acme/shop'];
const SHOP_AND_UNNAMED = ['acme/shop', null];
const NO_RESULTS: ReadonlyMap<string, readonly WorkflowSuiteMemberResultV1[]> = new Map();

/** Dev-only: a suite as its editor opens it. No RPC is issued, so a suite here has no Runs of its own. */
export function WorkflowSuitePageSpecimen(props: Readonly<{ scene: Scene }>) {
    const { scene } = props;
    if (isPreviewScene(scene)) return <PreviewScene key={scene} scene={scene} />;
    if (scene === 'project') return <ProjectScene />;
    return scene === 'runs' ? <RunsScene /> : <EditorScene key={scene} scene={scene} />;
}

/** The Project's Automations list with a suite's two schedules, a suite with a long name and another Workflow. */
function ProjectScene() {
    const automations = React.useMemo(() => {
        const named = (automationId: string, ref: string, trigger: object) => ({ ...NIGHTLY, automationId, target: { kind: 'workflow', ref },
            triggers: [{ ...NIGHTLY.triggers[0], id: automationId, ...trigger }] }) as unknown as WorkflowTriggerSetV1;
        const names = new Map([[REF, 'Shop tests'], ['long', 'Every test that has to pass before a new version of the shop goes out to all customers'], ['tidy', 'Tidy the catalogue']]);
        const rows = projectAccountTriggerRows({ sets: [SCHEDULES, named('long', 'long', { enabled: false }),
            named('tidy', 'tidy', { schedule: { kind: 'cron', scheduleExpr: '0 9 * * 1', everyMs: null, timezone: null } })],
            resolveWorkflowTitle: (ref) => names.get(ref) ?? null });
        const keep = () => {};
        // The list's reads and writes need a Home: here it only shows its rows.
        return { accountLifetime: SUITE_RUN_LIFETIME, read: { status: 'ready', retry: async () => undefined }, rows, selectedRows: rows, also: [], skippedNotSharedCount: 0,
            editor: { open: keep, toggle: keep, remove: keep, withdraw: keep, pending: new Set(), popover: null }, link: { setOpen: keep },
            project: WHERE, machineId: MACHINE.id, session: null } as unknown as React.ComponentProps<typeof SubjectTriggersSectionContent>['automations'];
    }, []);
    return (
        <ScrollView contentContainerStyle={{ padding: 24 }}>
            <View testID="project-automations" style={{ width: '100%', maxWidth: 760, alignSelf: 'center' }}>
                <ListPresentationProvider value="page" pageInsets="contained">
                    <SubjectTriggersSectionContent subject={PROJECT_SUBJECT} subjectName="shop" executionContext={WHERE} automations={automations} />
                </ListPresentationProvider>
            </View>
        </ScrollView>
    );
}

function EditorScene({ scene }: Readonly<{ scene: Scene }>) {
    const [draft, setDraft] = React.useState(() => (scene === 'sizes' ? atSizes : (own: WorkflowEditorDraft) => own)({
        ...createWorkflowEditorDraft({ draftId: `suite-page-${scene}`, name: scene === 'new' ? ''
            : scene === 'broken' ? 'Every test that has to pass before a new version of the shop goes out to all customers' : 'Shop tests', blocks: blocksOf(scene) }),
        purpose: 'suite' as const,
        ...(scene === 'nightly' ? { alwaysAtEnd: [command('stop', 'Stop the app')] } : {}),
    }));
    const draftStore = useControlledWorkflowEditorDraftStore(draft);
    const [triggers, setTriggers] = React.useState<WorkflowTriggerDraft>(EMPTY_WORKFLOW_TRIGGER_DRAFT);
    const [view, setView] = React.useState<WorkflowEditorView>('steps');
    const editable = scene !== 'readonly';
    const section = { testIDPrefix: 'workflow-editor', set: setOf(scene), draft: triggers, onChangeDraft: setTriggers, status: 'ready', onRetry: () => {},
        whereTarget: WHERE, whereSummary: null, inputs: [], definitionSource: draftStore } as const;
    return (
        <WorkflowEditorBody draftStore={draftStore} onChange={setDraft as never} machineName="MacBook Pro" projectTarget={scene === 'new' ? null : WHERE}
            {...(scene === 'ended' ? {} : { projectMachines: [MACHINE], onChangeProjectTarget: () => {} })} composerScope={{ kind: 'machine', machineId: MACHINE.id, machineHomeDir: '/Users/sam' }}
            selectedBlockId={null} onSelectBlock={() => {}} onCustomizeBlock={() => {}} view={view} onChangeView={setView}
            {...(editable ? { onSave: () => {} } : { documentPresentation: { editable: false } })} onRunNow={() => {}}
            onEditWithAgent={editable ? () => {} : undefined} triggersSummary={formatTriggerSetSentence(setOf(scene)?.triggers ?? [])}
            triggersSection={<WorkflowTriggerSection {...section} />}
            triggersSentence={<WorkflowTriggerSection {...section} presentation="sentence" />} />
    );
}
