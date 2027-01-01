import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/automationRunCause';
import { WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';

import { resolveSessionRowLayout } from '@/components/ui/lists/collection/collectionDisplaySettings';
import { MachineSelector } from '@/components/sessions/new/components/MachineSelector';
import { buildCloudComputerOffers } from '@/components/sessions/new/components/machineSelection/cloudComputerOffers';
import type { ManagedMachineSelectionOffer } from '@/components/sessions/new/components/machineSelection/managedMachineSelection';
import { CloudComputerMark, MANAGED_PROVISIONER_MARK_SIZE } from '@/components/settings/machines/managed/useManagedProvisionerPresentation';
import { SessionItem } from '@/components/sessions/shell/SessionItem';
import { createSessionItemRowViewModel } from '@/components/sessions/shell/sessionItemRowViewModelTestFixture';
import type { SessionListRowContextPresentation, SessionListRowViewModel } from '@/components/sessions/shell/sessionListRowViewModels';
import type { SessionListRowDraftPreviewSource } from '@/components/sessions/shell/useSessionListRowExistingDraft';
import { Text } from '@/components/ui/text/Text';
import { createAnsweredMachineFixture, createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { WorkflowRunItemBody } from '@/components/sessions/shell/row/WorkflowRunItemBody';
import { HomeWaitingDateRow } from '@/components/hub/HomeWaitingDates';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { WaitingScheduleRow } from '@/components/workflows/library/WorkflowsWaitingDates';
import type { WaitingDate } from '@/components/workflows/run/useWaitingDates';
import { BotWaitingDateRow, MovedDateRow } from '@/components/workflows/run/WaitingDateRow';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { storage, useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { workflowRunRowFromSummary } from '@/sync/store/domains/workflowRuns';
import type { Session } from '@/sync/domains/state/storageTypes';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { t } from '@/text';
import { ALWAYS_ACTIVE } from '@/utils/react/activeGatedExternalStore';

/**
 * Dev-only specimen of Session row status (lab ideas-1118-shell scene 7): the real `SessionItem` at Lines 1, 2 and 3
 * in a 300 px column, one row per lab state. Row facts come from the session fixtures and the real awareness owner;
 * the now line, count and note age are the owner's projected fields, set as fixture data. `?only=phone` draws the
 * Lines 2 column alone at phone width, `?only=runs` finished Runs as the page of Runs lists them, and
 * `?only=dates` a schedule's dates where a person meets them: on the Workflows page, in its History, on a Bot's page and on Home,
 * then what "Run somewhere else" opens and what a refused move says.
 */
type RowState = Readonly<{
    id: string;
    name: string;
    flavor: 'claude' | 'codex' | 'gemini';
    working?: boolean;
    needsYou?: boolean;
    unread?: boolean;
    activityMinutesAgo?: number;
    nowLine?: string;
    nowLineKind?: 'note' | 'task' | 'goal';
    draft?: string;
    noteSetDaysAgo?: number;
    progress?: Readonly<{ done: number; total: number; label?: string; dim: boolean; complete: boolean }>;
    reports?: NonNullable<Session['managedSessions']>;
    branch?: string;
    machine?: string;
    pullRequest?: NonNullable<SessionListRowContextPresentation['pullRequest']>;
    changes?: readonly [number, number];
}>;

const NOW = Date.now();
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const STATES: readonly RowState[] = [
    { id: 'task', name: 'Fix settings modal remount when switching tabs', flavor: 'claude', working: true, nowLine: 'Lift the draft into useSettingsDraft and key the sheet by route', nowLineKind: 'task', progress: { done: 3, total: 7, dim: false, complete: false }, branch: 'fix/settings-remount', pullRequest: { number: 2490, state: 'draft', checks: 'pending' }, changes: [118, 21] },
    { id: 'explicit', name: 'QA sweep: checkout flows', flavor: 'codex', working: true, nowLine: 'Scenario 2: guest checkout with a saved card', nowLineKind: 'note', progress: { done: 1, total: 24, label: 'QA', dim: false, complete: false }, branch: 'qa/checkout' },
    { id: 'needs', name: 'Retry reconnect with exponential backoff', flavor: 'codex', needsYou: true, activityMinutesAgo: 4, nowLine: 'Scenario 7: reset the test account', nowLineKind: 'note', progress: { done: 9, total: 24, label: 'QA', dim: true, complete: false }, branch: 'fix/reconnect-backoff', pullRequest: { number: 2481, state: 'open', checks: 'failure' }, changes: [64, 12] },
    { id: 'aged', name: 'Migrate invoices to the new API', flavor: 'claude', activityMinutesAgo: 20, nowLine: 'Waiting on the staging deploy', nowLineKind: 'note', noteSetDaysAgo: 1, progress: { done: 9, total: 24, dim: true, complete: false }, branch: 'feat/invoices-api-v2', machine: 'build-box', changes: [342, 97] },
    { id: 'plugin', name: 'Pricing page copy', flavor: 'claude', unread: true, activityMinutesAgo: 12, nowLine: 'Preview ready', nowLineKind: 'note' },
    { id: 'complete', name: 'Release notes draft for 0.3', flavor: 'claude', unread: true, activityMinutesAgo: 60, progress: { done: 12, total: 12, dim: true, complete: true }, branch: 'docs/release-0.3-notes', pullRequest: { number: 2466, state: 'merged', checks: 'success' }, changes: [210, 4] },
    { id: 'opened', name: 'Release notes draft', flavor: 'claude', activityMinutesAgo: 60 },
    { id: 'lead', name: 'Ship reconnect backoff', flavor: 'claude', working: true, nowLine: 'Merge the jitter branch into main', nowLineKind: 'task', progress: { done: 3, total: 5, dim: false, complete: false }, reports: { total: 5, finished: 3, working: 1, needsYou: 1, stalled: 0, attentionPrimary: 'permission_required' } },
    { id: 'goal', name: 'Docs search index', flavor: 'gemini', activityMinutesAgo: 35, nowLine: 'rebuild the index without downtime', nowLineKind: 'goal' },
    { id: 'draft', name: 'Project handoff for the release week', flavor: 'codex', activityMinutesAgo: 3, draft: 'Please summarise the open points of the handoff and name who owns each' },
    { id: 'calm', name: 'Dark mode toggle', flavor: 'gemini', activityMinutesAgo: 24 * 60, branch: 'feat/dark-toggle' },
];

function buildRow(state: RowState): Readonly<{ session: Session; rowViewModel: SessionListRowViewModel; draftPreview?: SessionListRowDraftPreviewSource }> {
    const activeAt = NOW - (state.activityMinutesAgo ?? 0) * MINUTE;
    const session = createSessionFixture({
        id: `row-status-${state.id}`,
        active: state.working === true || state.needsYou === true,
        activeAt,
        updatedAt: activeAt,
        thinking: state.working === true,
        thinkingAt: state.working === true ? NOW : 0,
        presence: 'online',
        metadata: { path: '/src/happier', host: 'mac.local', homeDir: '/Users/lee', machineId: 'machine-1', name: state.name, flavor: state.flavor },
        ...(state.needsYou ? { agentState: { requests: { 'request-1': { tool: 'Bash', arguments: { command: 'pnpm reset:test-account' }, createdAt: NOW - 4 * MINUTE } } } } : {}),
        ...(state.reports ? { managedSessions: state.reports } : {}),
    } as Partial<Session>);
    const base = createSessionItemRowViewModel({ session, serverId: 'row-status-specimen' });
    const awareness = {
        ...base.sessionStatus!.awareness,
        ...(state.nowLine ? { nowLine: state.nowLine, nowLineKind: state.nowLineKind ?? 'task' } : {}),
        ...(state.noteSetDaysAgo ? { statusReasonSetAt: NOW - state.noteSetDaysAgo * DAY } : {}),
        ...(state.progress ? { progress: state.progress } : {}),
    };
    return {
        session,
        ...(state.draft ? { draftPreview: { gate: ALWAYS_ACTIVE, subscribe: () => () => undefined, getPreview: () => state.draft! } } : {}),
        rowViewModel: {
            ...base,
            ...(state.draft ? { draft: { hasPreview: true } } : {}),
            sessionStatus: { ...base.sessionStatus!, awareness },
            hasUnreadMessages: state.unread === true,
            activityAt: activeAt,
            identityDisplay: 'agentLogo',
            rowContext: state.branch ? {
                leadingMark: 'agent', leadingMarkShowsProject: false, projectPlacement: 'none', project: null, projectFaviconSource: null,
                checkout: { kind: 'branch', label: state.branch }, machine: state.machine ?? null,
                pullRequest: state.pullRequest ?? null,
                changes: state.changes ? { changedFiles: 1, linesAdded: state.changes[0], linesRemoved: state.changes[1] } : null,
                pluginContext: null, pluginMark: null,
                accessibleLabel: [state.branch, state.machine].filter(Boolean).join(', '), statusWords: false,
                currentWork: true, progress: true,
            } : null,
        },
    };
}

// A Home of this specimen only: its Runs never meet a real Account's.
const RUN_LIFETIME: ServerAccountScopeLifetime = {
    scope: { serverId: 'row-status-specimen', accountId: 'row-status-specimen' },
    isCurrent: () => true, onRetire: () => ({ dispose: () => {} }),
};
const finishedRun = (id: string, title: string, overrides: Parameters<typeof createWorkflowRunSummaryFixture>[0]) => {
    const finishedAt = new Date(NOW - 5 * MINUTE).toISOString();
    return workflowRunRowFromSummary(createWorkflowRunSummaryFixture({ id, state: 'succeeded', machineId: null,
        createdAt: finishedAt, updatedAt: finishedAt, finishedAt, stepProgress: { completed: 3, total: 3 }, ...overrides,
    }), { kind: 'available', value: { title } });
};
const RUNS = [
    finishedRun('row-status-run-done', 'Answer the pricing question', {}),
    finishedRun('row-status-run-undelivered', 'Answer the refund question', { answerUndelivered: true }),
    finishedRun('row-status-run-failed', 'Nightly dependency check', { state: 'failed', errorCode: 'workflow_machine_ended', stepProgress: { completed: 1, total: 3 } }),
];

// Dates of a schedule: waiting for a computer that is off, asleep but waking by itself, moved to another one, skipped,
// and given back by a computer without the Project.
const scheduledDate = (id: string, title: string, daysAgo: number, overrides: Parameters<typeof createWorkflowRunSummaryFixture>[0]) => {
    const at = NOW - daysAgo * DAY;
    return workflowRunRowFromSummary(createWorkflowRunSummaryFixture({ id, state: 'queued', machineId: 'row-status-shop',
        createdAt: new Date(at).toISOString(), updatedAt: new Date(at).toISOString(), finishedAt: null,
        origin: { kind: 'automation', automationId: 'row-status-schedule', cause: AutomationRunCauseSchema.parse({ kind: 'trigger',
            triggerId: 'row-status-trigger', triggerRevision: 1, triggerKind: 'schedule', occurrenceKey: 'A'.repeat(43), occurredAt: at,
            evidence: { scheduledFor: at } }) }, ...overrides,
    }), { kind: 'available', value: { title } });
};
const DATES = [
    scheduledDate('row-status-date-waiting', 'Weekly stock check', 2, {}),
    scheduledDate('row-status-date-bot', 'Weekly stock check of a Bot', 2, { automationScopeSessionId: 'row-status-bot' }),
    scheduledDate('row-status-date-moved', 'Weekly stock check', 3, { state: 'running', machineId: 'row-status-studio' }),
    scheduledDate('row-status-date-asleep', 'Morning price list', 0, { machineId: 'row-status-cloud' }),
    scheduledDate('row-status-date-skipped', 'Weekly stock check', 9, { state: 'cancelled', finishedAt: new Date(NOW - 8 * DAY).toISOString() }),
    scheduledDate('row-status-date-project', 'Release notes', 1, { machineId: 'row-status-studio', state: 'failed',
        errorCode: WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1, finishedAt: new Date(NOW - DAY).toISOString(),
        availability: { cancel: false } }),
];
const DATE_MACHINES = [
    createMachineFixture({ id: 'row-status-shop', active: false, activeAt: NOW - 2 * DAY, metadata: { ...createMachineFixture().metadata!, displayName: 'Shop computer' } }),
    createMachineFixture({ id: 'row-status-studio', active: true, activeAt: NOW, metadata: { ...createMachineFixture().metadata!, displayName: 'Studio Mac' } }),
    createMachineFixture({ id: 'row-status-cloud', active: false, activeAt: NOW - DAY, metadata: { ...createMachineFixture().metadata!, displayName: 'Cloud computer' },
        managedInputRuntime: { state: 'asleep', nativeReady: false, wakeState: 'asleep', asleepWake: 'onSend' } }),
];

function RunRows() {
    const [ready, setReady] = React.useState(false);
    React.useEffect(() => {
        storage.getState().upsertWorkflowRuns([...RUNS, ...DATES], RUN_LIFETIME.scope);
        storage.getState().applyMachines(DATE_MACHINES, true, { sourceServerId: RUN_LIFETIME.scope.serverId, sourceAccountId: RUN_LIFETIME.scope.accountId });
        setReady(true);
    }, []);
    return ready ? <ListPresentationProvider value="page">{RUNS.map(run => <WorkflowRunItemBody key={run.id} kind="workflow_run"
        runId={run.id} serverId={RUN_LIFETIME.scope.serverId} accountLifetime={RUN_LIFETIME} />)}
        {dateRows(DATES, true)}</ListPresentationProvider> : null;
}

const dateRows = (dates: typeof DATES, inTriggerHistory: boolean) => dates.map(run => <WorkflowRunItemBody key={run.id} kind="workflow_run" runId={run.id}
    inTriggerHistory={inTriggerHistory} offersWaitingChoices serverId={RUN_LIFETIME.scope.serverId} accountLifetime={RUN_LIFETIME} />);
const pickDates = (...ids: readonly string[]) => DATES.filter(run => ids.includes(run.id));
const WAITING = pickDates('row-status-date-waiting');
const DATE_WORDS = { title: 'Waiting for Shop computer', since: 'Waiting since Monday', day: 'Since Monday', detail: 'For Shop computer. It starts when that’s on', sinceMs: NOW };
const BOT_DATE = pickDates('row-status-date-bot')[0]!;
const HOME_DATE = { row: WAITING[0]!, waiting: { ...DATE_WORDS, movable: true } } satisfies WaitingDate;
const DATE_CAUSE = WAITING[0]!.summary?.origin;
const DATE_TRIGGER = DATE_CAUSE?.kind === 'automation' && DATE_CAUSE.cause?.kind === 'trigger' ? DATE_CAUSE.cause.triggerId : '';
const NEXT_DATE = NOW + 5 * DAY;
const SCHEDULE_SET = { automationId: 'row-status-schedule', revision: 1, enabled: true, health: 'available', target: { kind: 'workflow', ref: 'row-status' },
    triggers: [{ id: DATE_TRIGGER, kind: 'schedule', enabled: true, revision: 1, nextRunAt: NEXT_DATE, schedule: { kind: 'cron', scheduleExpr: '0 9 * * 1', everyMs: null, timezone: 'UTC' } }] } as never;
const NO_EDITOR = { open: async () => {}, toggle: async () => {}, pending: new Set<string>() } as never;
const DATE_HOME = 'row-status-home';
/** One saved cloud computer with hours, through the picker's own rows. */
const DATE_CLOUD_OFFERS = buildCloudComputerOffers({
    homeId: DATE_HOME, homeName: 'Happier Cloud', accountId: RUN_LIFETIME.scope.accountId, separatesFreshPreset: true, projectTeamId: null, nowMs: NOW,
    offer: { sizes: ['small'], encrypted: false, sources: [{ includedMillicredits: 30_000, availableMillicredits: 24_500 }] },
    presets: [createPlainManagedMachinePresetFixture({ id: 'office', homeId: DATE_HOME, revision: 1, name: 'Office cloud',
        owner: { kind: 'account', accountId: RUN_LIFETIME.scope.accountId }, funding: { kind: 'home', size: 'small' } }).opened],
    partsFor: () => ({ mark: <CloudComputerMark size={MANAGED_PROVISIONER_MARK_SIZE.rail} /> }), onChoose: () => {},
}).filter(offer => offer.presetId !== undefined);

const DATE_OWN_MACHINES = [createAnsweredMachineFixture({ id: 'row-status-studio', active: true, activeAt: NOW, metadata: { ...createMachineFixture().metadata!, displayName: 'Studio Mac' } })];

/** What "Run somewhere else" opens, with a saved cloud computer and without one. */
function DateDestinations(props: Readonly<{ testID: string; offers: readonly ManagedMachineSelectionOffer[] }>) {
    // The signed-in Home, so the computer reads as on.
    const home = useActiveServerAccountScope();
    return <View style={styles.menu} testID={props.testID}><MachineSelector presentation="list" purpose="workflow" machines={DATE_OWN_MACHINES} selectedMachine={null}
        serverId={home?.serverId ?? RUN_LIFETIME.scope.serverId} onSelect={() => {}} managedMachines={props.offers} showFavorites={false} showRecent={false} showSearch={false}
        showCliGlyphs={false} allSectionTitle={t('workflows.waiting.runThisOneOn')} testIdPrefix={props.testID} /></View>;
}

function WaitingDatePlaces() {
    const [ready, setReady] = React.useState(false);
    React.useEffect(() => {
        const { scope } = RUN_LIFETIME;
        storage.getState().upsertWorkflowRuns(DATES, scope);
        storage.getState().applyMachines(DATE_MACHINES, true, { sourceServerId: scope.serverId, sourceAccountId: scope.accountId });
        storage.setState({ automations: { 'row-status-schedule': { id: 'row-status-schedule', name: 'Weekly stock check', enabled: true, triggers: [],
            assignments: [{ machineId: 'row-status-shop', enabled: true, priority: 0 }] } as never } });
        setReady(true);
    }, []);
    if (!ready) return null;
    return <View style={styles.places}>
        <ListPresentationProvider value="page"><ItemGroup title="Automations" surface="none">
            <WaitingScheduleRow automationId="row-status-schedule" row={WAITING[0]!} set={SCHEDULE_SET} accountLifetime={RUN_LIFETIME} editor={NO_EDITOR} />
            {dateRows(WAITING, false)}
            <MovedDateRow summary={pickDates('row-status-date-moved')[0]!.summary!} serverId={RUN_LIFETIME.scope.serverId} accountLifetime={RUN_LIFETIME}
                href="/dev" onPress={() => {}} mark={<ActivitySpinner size="small" />}
                moved={{ title: 'Works on Studio Mac now', detail: 'Only this one. The next stays on Shop computer' }} />
            <MovedDateRow summary={pickDates('row-status-date-moved')[0]!.summary!} serverId={RUN_LIFETIME.scope.serverId} accountLifetime={RUN_LIFETIME}
                href="/dev" onPress={() => {}} mark={<ActivitySpinner size="small" />}
                moved={{ title: t('workflows.waiting.worksInCloud'), detail: 'Only this one. The next stays on Shop computer' }} />
        </ItemGroup></ListPresentationProvider>
        <View style={styles.popover}><ListPresentationProvider value="page" pageInsets="contained"><ItemGroup title="History" surface="none">
            {dateRows(pickDates('row-status-date-waiting', 'row-status-date-project', 'row-status-date-skipped'), true)}
        </ItemGroup></ListPresentationProvider></View>
        <View style={styles.popover}><ItemGroup>
            <Item title="Automations" icon={<Icon name="calendar" />} detail="1 on" onPress={() => {}} />
            <BotWaitingDateRow summary={BOT_DATE.summary!} waiting={{ ...DATE_WORDS, movable: false }} serverId={RUN_LIFETIME.scope.serverId}
                accountLifetime={RUN_LIFETIME} href="/dev" onPress={() => {}} />
        </ItemGroup></View>
        <ItemGroup><HomeWaitingDateRow date={HOME_DATE} serverId={RUN_LIFETIME.scope.serverId} onOpen={() => {}} /></ItemGroup>
        <View style={styles.menus}>
            <DateDestinations testID="waiting-date-menu-cloud" offers={DATE_CLOUD_OFFERS} />
            <DateDestinations testID="waiting-date-menu-own" offers={[]} />
            <View style={styles.menu} testID="waiting-date-refused">
                <SurfaceFreshnessLine presentation="inline" reason={t('workflows.triggers.composerSentence.needsCloudRuns')} />
                <SurfaceFreshnessLine presentation="inline" reason={t('workflows.waiting.refused.cloud')} />
            </View>
        </View>
    </View>;
}

const LINES = [
    { lines: 1, preset: 'compact', label: '1 line' },
    { lines: 2, preset: 'calm', label: '2 lines' },
    { lines: 3, preset: 'detailed', label: '3 lines' },
] as const;

export function SessionRowStatusSpecimen(props: Readonly<{ only: string | null }>) {
    const rows = React.useMemo(() => STATES.map(buildRow), []);
    if (props.only === 'runs') return <ScrollView contentContainerStyle={styles.page}><RunRows /></ScrollView>;
    if (props.only === 'dates') return <ScrollView contentContainerStyle={styles.dates}><WaitingDatePlaces /></ScrollView>;
    const columns = props.only === 'phone' ? LINES.filter((column) => column.lines === 2) : LINES;
    return (
        <ScrollView contentContainerStyle={styles.page}>
            <View style={styles.columns}>
                {columns.map((column) => (
                    <View key={column.lines} style={props.only === 'phone' ? styles.phoneColumn : styles.column} testID={`row-status-lines-${column.lines}`}>
                        <Text variant="label" style={styles.heading}>{column.label}</Text>
                        {rows.map(({ session, rowViewModel, draftPreview }) => (
                            <SessionItem
                                key={session.id}
                                session={session}
                                rowViewModel={rowViewModel}
                                {...(draftPreview ? { draftPreview } : {})}
                                serverId="row-status-specimen"
                                rowLayout={resolveSessionRowLayout({ preset: column.preset })}
                                sidebarRow
                            />
                        ))}
                    </View>
                ))}
            </View>
        </ScrollView>
    );
}

const styles = StyleSheet.create((theme) => ({
    page: { padding: theme.space.s24, backgroundColor: theme.colors.surface.base },
    columns: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s32, alignItems: 'flex-start' },
    column: { width: 300 },
    phoneColumn: { width: '100%', maxWidth: 390 },
    dates: { paddingVertical: theme.space.s16, backgroundColor: theme.colors.surface.base },
    places: { gap: theme.space.s32, width: '100%', maxWidth: 904, alignSelf: 'center' },
    // The History popover's own width and inset.
    popover: { width: 412, maxWidth: '100%', padding: theme.space.s16 },
    menus: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s32, padding: theme.space.s16 },
    // The width the menu opens with.
    menu: { width: 300, maxWidth: '100%', gap: theme.space.s12 },
    heading: { marginBottom: theme.space.s8, color: theme.colors.text.primary },
}));
