import { HAPPIER_WORK_PANE_METRICS } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { publishMakeCoordinatorNotice } from '@/components/sessions/coordinator/MakeCoordinatorDialog';
import { SessionWorkDigestContent } from '@/components/sessions/work/SessionWorkDigest';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SessionGoalValueItem } from '@/components/sessions/workState/SessionGoalControlContent';
import { WorkFlatSheet } from '@/components/sessions/work/WorkSection';
import { Item } from '@/components/ui/lists/Item';
import type { SessionWorkStateItem } from '@/sync/domains/session/workState/sessionWorkStateTypes';
import { SessionWorkMapDetailsView } from '@/components/sessions/work/SessionWorkMapDetailsView';
import { SessionWorkMapView } from '@/components/sessions/work/SessionWorkMapView';
import { WorkItemRow } from '@/components/sessions/work/WorkItemRow';
import { WorkSection } from '@/components/sessions/work/WorkSection';
import { SessionWorkSourcesProvider, type SessionWorkSources } from '@/components/sessions/work/sessionWorkSources';
import { projectSessionWorkMap } from '@/components/sessions/work/workMapProducer';
import { SessionWorkProgress } from '@/components/sessions/work/SessionWorkProgress';
import { useWorkJobPause } from '@/components/sessions/work/useWorkJobPause';
import { PaneHeader } from '@/components/appShell/panes/PaneHeader';
import { PaneHeaderActions } from '@/components/appShell/panes/PaneHeaderActions';
import { buildWorkBoardItemKeyV1 } from '@happier-dev/protocol/boards/workBoardV1';
import {
  groupWorkByState,
  projectWork,
  type WorkItem,
  type WorkReportSessionSource,
} from '@/components/sessions/work/workProjection';
import type { SessionRecapState } from '@/components/sessions/companion/summary/useSessionRecap';
import { readSessionWorkStatusFacts } from '@/components/work/status/sessionWorkStatusFacts';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { NO_SESSION_AGENT_ACTIVITY_ATTENTION } from '@/sync/domains/session/agentActivity';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

/**
 * Dev-only specimen of a coordinator's Work states (coordination lab V3 P1-C, orchestration `session-A2`):
 * the Work rows and Map drawn from the real projection producers (a working report, a running subagent and
 * teammate, a settled agent the Map folds away) and the digest drawn by its real content owner in each Recap
 * state — memory synopsis, delivered-update fallback with its sender row, loading, empty and unavailable.
 * Fixture facts only; no RPC, store or send.
 */

// The rows' own times read the app clock, so the fixture is dated from it.
const NOW = Date.now();
const noop = () => {};
const idleRefresh = { sending: false, send: noop };

function report(
  sessionId: string,
  title: string,
  turn: 'in_progress' | 'completed' | 'needs_you',
  minutesAgo: number,
): WorkReportSessionSource {
  const at = NOW - minutesAgo * 60_000;
  return {
    sessionId,
    managerSessionId: 'coordinator',
    title,
    agentId: 'claude',
    facts: [],
    atMs: at,
    statusFacts: readSessionWorkStatusFacts(
      createSessionListRenderableSessionFixture({
        id: sessionId,
        active: true,
        activeAt: at,
        // A Session waiting on a person's answer, as the Inbox and Work list see one.
        ...(turn === 'needs_you'
          ? { latestTurnStatus: undefined, updatedAt: at, hasPendingPermissionRequests: true, pendingRequestObservedAt: at }
          : { latestTurnStatus: turn, latestTurnStatusObservedAt: at }),
      }),
      NOW,
    ),
    stalled: false,
    archived: false,
  };
}

function agent(
  id: string,
  title: string,
  kind: 'subagent' | 'agent_team_member',
  status: 'running' | 'succeeded',
) {
  return {
    id,
    kind,
    status,
    title,
    metaDetail: null,
    startedAtMs: NOW - 6 * 60_000,
    endedAtMs: status === 'succeeded' ? NOW - 60_000 : null,
    provenance: 'local' as const,
    detailState: 'loaded' as const,
    parentId: null,
    runId: null,
    sidechainId: null,
    subagentId: id,
    attentionKinds: NO_SESSION_AGENT_ACTIVITY_ATTENTION,
  };
}

const projection = projectWork({
  sessionId: 'coordinator',
  reportSessions: [
    report('triage', 'Triage overnight CI failures', 'in_progress', 4),
    report('faq', 'Draft the pricing FAQ', 'needs_you', 18),
  ],
  agentEntries: [
    agent('scout', 'Scout the webkit flakes', 'subagent', 'running'),
    agent('mira', 'Mira · checkout copy', 'agent_team_member', 'running'),
    agent('runbook', 'Support runbook pass', 'subagent', 'succeeded'),
  ],
  workflowHeadlineRuns: [],
  managedRuns: [],
  ownTriggerRunIds: new Set(),
  describeAgentStatus: (entry) =>
    entry.status === 'running' ? 'Running' : 'Done',
  describeProgress: ({ completed, total }) => `${completed} of ${total}`,
});
/** A helper of the gift card job whose new work somebody paused until Sam has read the letter (lab s=12, Pause one part). */
const EMAIL_PIECES = [['The words', 'completed'], ['The code at the top', 'completed'], ['Every mail program', 'unstarted'], ['The reminder', 'unstarted']] as const;
const pausedJob = projectWork({
  sessionId: 'coordinator',
  reportSessions: [report('email', 'Email', 'completed', 12)],
  pieceSources: EMAIL_PIECES.map(([title, state], index) => ({
    ref: { kind: 'task', ownerAccountId: 'nora', taskId: `email-${index}` }, title, href: '/dev/work-sections',
    classification: { state, readiness: { ready: false, reason: 'task_terminal' } }, workerKeys: ['session:email'],
    ...(state === 'unstarted' ? { pause: 'held', pauseReason: 'Until Sam has read the letter', pausedByMe: true } : {}),
  })),
  agentEntries: [], workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
  describeAgentStatus: (entry) => entry.status,
  describeProgress: ({ completed, total }) => `${completed} of ${total}`,
});
const pausedSources = { sessionId: 'coordinator', serverId: 'specimen', projection: pausedJob,
  operationBinding: { scope: { serverId: 'specimen', accountId: 'nora' }, isCurrent: () => true } } as unknown as SessionWorkSources;
/** The same job saved as Tasks and led by this chat, with its new work open or held (the Work menu after Save as tasks). */
const savedJobSources = (hold: object | null): SessionWorkSources => {
  const ref = { kind: 'task', pluginId: 'happier.triage', qualifiedId: { serverId: 'specimen', id: 'job' } } as const;
  const readiness = hold ? { ready: false, reason: 'on_hold', taskId: 'job', hold } : { ready: false, reason: 'task_group' };
  return { ...pausedSources, taskItems: { sessionId: 'coordinator', scope: { serverId: 'specimen', accountId: 'nora' }, items: { linkedRefs: [ref],
    items: new Map([[buildWorkBoardItemKeyV1(ref), { title: 'Gift cards', task: { address: { ownerAccountId: 'nora', taskId: 'job' }, readiness,
      savedTaskHandover: { leadSessionId: 'coordinator', expectedVersion: 1 } } }]]) } } as unknown as SessionWorkSources['taskItems'] };
};
const openJob = savedJobSources(null);
const heldJob = savedJobSources({ at: 1, by: { kind: 'person', accountId: 'nora' }, reason: 'Until Sam has read it' });
/** The same job over the whole page (lab s=7): its menu, and the pause beside its number. */
const WIDE_PIECES = ['Code field', 'The amount', 'Two pages', 'The letter', 'The reminder', 'Remaining money', 'Hours', 'Holidays', 'Prices'] as const;
const wideJob = projectWork({
  sessionId: 'coordinator', reportSessions: [report('checkout', 'Checkout', 'in_progress', 4), report('page', 'Page', 'in_progress', 9)],
  pieceSources: WIDE_PIECES.map((title, index) => ({
    ref: { kind: 'task', ownerAccountId: 'nora', taskId: `wide-${index}` }, title, href: '/dev/work-sections',
    classification: { state: index < 4 ? 'completed' : index < 6 ? 'started' : 'unstarted', readiness: { ready: false, reason: 'task_terminal' } },
    workerKeys: index < 6 ? [index % 2 ? 'session:page' : 'session:checkout'] : [], ...(index < 6 ? {} : { pause: 'held' }),
  })),
  agentEntries: [], workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
  describeAgentStatus: (entry) => entry.status, describeProgress: ({ completed, total }) => `${completed} of ${total}`,
});
const wideSources = { ...heldJob, projection: wideJob, agentActivity: { subagents: [] } } as unknown as SessionWorkSources;
function SavedJobHead(props: Readonly<{ id: string; sources: SessionWorkSources }>) {
  const { action, line } = useWorkJobPause(props.sources);
  return (
    <View testID={`specimen-work-job-${props.id}`}>
      <PaneHeader size="large" title="Work" actions={<PaneHeaderActions title="Work" testID={`specimen-work-job-menu-${props.id}`}
        published={{ line: { segments: [] }, menuActions: action ? [action] : [] }} />} />
      <SessionWorkProgress projection={props.sources.projection} crew={false} rowKeys={null} />
      {line}
    </View>
  );
}
const groups = groupWorkByState(projection);
const map = projectSessionWorkMap({
  managerSessionId: 'coordinator',
  leadTitle: 'Daily coordinator',
  leadAgentId: 'claude',
  projection,
});
const sessionItemById = new Map<string, WorkItem>(
  projection.sessions.flatMap((item) =>
    item.open.kind === 'session' ? [[item.open.sessionId, item] as const] : [],
  ),
);
const NOTHING_LISTED: ReadonlySet<string> = new Set();

const RECAP_STATES: ReadonlyArray<
  Readonly<{ id: string; label: string; state: SessionRecapState }>
> = [
  {
    id: 'synopsis',
    label: 'From memory',
    state: {
      status: 'ready',
      recap: {
        source: 'synopsis',
        atMs: NOW - 18 * 60_000,
        text: 'Two things need you. Four sessions moved overnight; the rest are quiet. The pricing FAQ asks whether to mention refunds.',
      },
    },
  },
  {
    id: 'update',
    label: 'Delivered update, with its sender',
    state: {
      status: 'ready',
      recap: {
        source: 'worker_update',
        atMs: NOW - 12 * 60_000,
        text: 'needs you · asks whether to mention refunds',
        workerSessionId: 'faq',
      },
    },
  },
  {
    id: 'update-body',
    label: 'Delivered update with a body',
    state: {
      status: 'ready',
      recap: {
        source: 'worker_update',
        atMs: NOW - 3 * 60_000,
        text: 'finished',
        body: 'The support runbook converged in one round; overnight triage found 3 flaky tests, all in webkit.',
      },
    },
  },
  {
    id: 'loading',
    label: 'Loading',
    state: { status: 'loading', recap: null },
  },
  {
    id: 'empty',
    label: 'Nothing yet',
    state: { status: 'empty', recap: null },
  },
  {
    id: 'unavailable',
    label: 'Locked or unavailable',
    state: { status: 'unavailable', recap: null },
  },
];

const styles = StyleSheet.create((theme) => ({
  root: { flex: 1, backgroundColor: theme.colors.surface.inset },
  content: {
    padding: theme.space.s24,
    gap: theme.space.s24,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-start',
  },
  // The Work pane's own surface, as the live pane draws it: a column, not a bordered card, so the Map's
  // lead and child cards are never read as cards inside a card.
  pane: {
    width: 360,
    maxWidth: '100%',
    backgroundColor: theme.colors.surface.base,
  },
  paneWide: { width: 500 },
  widePage: { alignSelf: 'stretch', height: 620 },
  paneBody: {
    paddingHorizontal: HAPPIER_WORK_PANE_METRICS.contentInsetPx,
    paddingTop: theme.space.s8,
    paddingBottom: theme.space.s16,
    gap: 18,
  },
  caption: { ...Typography.variant('meta'), color: theme.colors.text.tertiary },
}));

/** The Goal value row through its real owner: not set, active, and owner-only blocked work. */
const GOAL_ENTRY = { available: true, open: noop };
function goal(status: SessionWorkStateItem['status']): SessionWorkStateItem {
  return { id: `goal-${status}`, kind: 'goal', origin: 'happier', status, title: 'Keep my sessions moving', updatedAt: NOW };
}
const GOALS: ReadonlyArray<Readonly<{ id: string; goal: SessionWorkStateItem | null }>> = [
  { id: 'not-set', goal: null },
  { id: 'active', goal: goal('active') },
  { id: 'blocked', goal: goal('blocked') },
];

function TopRows() {
  return (
    <WorkFlatSheet testID="specimen-work-top">
      <Item title="Managed by" detail="Top level" density="compact" onPress={noop} />
      {GOALS.map((entry) => (
        <SessionGoalValueItem key={entry.id} goal={entry.goal} entry={GOAL_ENTRY} testID={`specimen-goal-${entry.id}`} />
      ))}
    </WorkFlatSheet>
  );
}

function WidePausedJob() {
  return (
    <View testID="specimen-work-job-wide" style={styles.widePage}>
      <SessionWorkSourcesProvider value={wideSources}>
        <SessionWorkMapDetailsView sessionId="coordinator" serverId="specimen" scopeId="specimen" />
      </SessionWorkSourcesProvider>
    </View>
  );
}

function WorkPane(props: Readonly<{ wide?: boolean }>) {
  return (
    <View style={[styles.pane, props.wide ? styles.paneWide : null]}>
      <View style={styles.paneBody}>
        <TopRows />
        <SavedJobHead id="open" sources={openJob} />
        <SavedJobHead id="held" sources={heldJob} />
        <SessionWorkSourcesProvider value={pausedSources}>
          <WorkSection testID="specimen-work-paused" title="Paused" count={1} countMode="quiet">
            {pausedJob.sessions.map((item) => <WorkItemRow key={item.key} item={item} onOpen={noop} />)}
          </WorkSection>
        </SessionWorkSourcesProvider>
        {groups.working.length > 0 ? (
          <WorkSection
            testID="specimen-work-working"
            title="Working"
            count={groups.working.length}
            countMode="quiet"
          >
            {groups.working
              .filter((item) => item.kind === 'session')
              .map((item) => (
                <WorkItemRow key={item.key} item={item} onOpen={noop} />
              ))}
          </WorkSection>
        ) : null}
        <SessionWorkMapView
          map={map}
          projection={projection}
          showFacts={props.wide === true}
          testIDPrefix="specimen-work-map"
          onOpenItem={noop}
        />
        {RECAP_STATES.map((entry) => (
          <View key={entry.id} testID={`specimen-recap-${entry.id}`}>
            <Text style={styles.caption}>{entry.label}</Text>
            <SessionWorkDigestContent
              state={entry.state}
              nowMs={NOW}
              refresh={idleRefresh}
              sessionItemById={sessionItemById}
              listedQuietSessionIds={NOTHING_LISTED}
              onOpenItem={noop}
            />
          </View>
        ))}
      </View>
    </View>
  );
}

/** The notice a finished Make coordinator leaves when no rule is on (lab V3 P3), through the dialog's own publisher. */
const showNoRuleNotice = () =>
  publishMakeCoordinatorNotice({ serverId: 'specimen', sessionId: 'coordinator', name: 'Daily coordinator', ruleOn: false });

export function WorkStatesSpecimen() {
  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <RoundButton testID="specimen-coordinator-notice" size="small" display="secondary"
        title="Show the no-rule coordinator notice" onPress={showNoRuleNotice} />
      <WorkPane />
      <WorkPane wide />
      <WidePausedJob />
    </ScrollView>
  );
}
