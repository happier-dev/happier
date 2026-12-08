import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { ScopedTheme, StyleSheet, useUnistyles } from 'react-native-unistyles';

import { buildDesktopActivityOverlayModel } from '@/activity/adapters/desktop/presentation/buildDesktopActivityOverlayModel';
import type { DesktopActivityOverlaySnapshot } from '@/activity/adapters/desktop/presentation/buildDesktopActivityOverlaySnapshot';
import { DesktopActivityOverlayExpandedCards } from '@/activity/adapters/desktop/ui/cards/DesktopActivityOverlayExpandedCards';
import { DesktopActivityOverlaySessionRow } from '@/activity/adapters/desktop/ui/DesktopActivityOverlaySessionRow';
import { resolveNotchMetrics } from '@/activity/adapters/desktop/ui/notch/notchShapeGeometry';
import { NotchShape, useNotchPlanePaint } from '@/activity/adapters/desktop/ui/notch/NotchShape';
import type { NotchCameraBlock } from '@/activity/adapters/desktop/ui/notch/notchShapeGeometry';
import { DesktopActivityOverlayRowMarks } from '@/activity/adapters/desktop/ui/faces/DesktopActivityOverlayFaces';
import type { DesktopActivityOverlayAttentionMark } from '@/activity/adapters/desktop/presentation/model/desktopActivityOverlayModelTypes';
import type { DesktopActivityOverlayStatusWord } from '@/activity/adapters/desktop/ui/DesktopActivityOverlayCollapsed';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { resolveSessionPermissionChoices } from '@/sync/ops/sessionPermissionChoices';
import { Text } from '@/components/ui/text/Text';
import { DesktopActivityOverlayExpanded } from '@/activity/adapters/desktop/ui/DesktopActivityOverlayExpanded';
import { DesktopActivityOverlayCollapsed } from '@/activity/adapters/desktop/ui/DesktopActivityOverlayCollapsed';
import { DesktopActivityOverlayConversation } from '@/activity/adapters/desktop/ui/conversation/DesktopActivityOverlayConversation';
import type { DesktopActivityOverlayActionOutcome } from '@/activity/adapters/desktop/ui/shared/desktopActivityOverlayUiModel';
import type { ActivityAttentionItem } from '@/activity/attention/activityAttentionTypes';
import { buildActivitySurfaceViewModel } from '@/activity/presentation/buildActivitySurfaceViewModel';
import { buildWorkflowActivityItem } from '@/activity/source/buildWorkflowActivityItem';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { t } from '@/text';

/**
 * Dev-only: the desktop notch's open panel on its plane, built through the real model owner
 * (`buildDesktopActivityOverlayModel`) and drawn by the real cards and rows. `?only=list|ask|idle|bot`.
 */
const SERVER_ID = 'specimen-home';
const ACKNOWLEDGED: DesktopActivityOverlayActionOutcome = { ok: true };

type SessionSnapshot = DesktopActivityOverlaySnapshot['sessions'][number];

function session(
  sessionId: string,
  title: string,
  statusText: string,
  tone: SessionSnapshot['tone'],
  agentId: string,
  subtitle: string | null,
): SessionSnapshot {
  return {
    serverId: SERVER_ID,
    sessionId,
    title,
    subtitle,
    statusText,
    previewText: null,
    attentionState: tone === 'attention' ? 'action_required' : 'failed',
    active: true,
    updatedAt: 1,
    tone,
    agentId,
    machineId: null,
  };
}

const SESSIONS: readonly SessionSnapshot[] = [
  session(
    's-tests',
    'Flaky checkout tests',
    'Error',
    'danger',
    'codex',
    'happier/web',
  ),
  session(
    's-deploy',
    'Preview deploy for billing',
    'Error',
    'danger',
    'claude',
    'happier/server',
  ),
  session(
    's-search',
    'Index rebuild',
    'Error',
    'danger',
    'muse',
    'search-infra',
  ),
  // Waiting Sessions carry their ask and its start, as the request projection admits them at include_preview.
  { ...session('s-auth', 'Token refresh race', 'Action required', 'attention', 'claude', 'happier/server'),
    askHeadline: 'Allow a test run in happier/server?', askSinceMs: Date.now() - 2 * 60_000 - 8_000 },
  { ...session('s-docs', 'Release notes draft', 'Action required', 'attention', 'muse', 'happier/docs'),
    askHeadline: 'Edit CHANGELOG.md?', askSinceMs: Date.now() - 5 * 60_000 - 41_000 },
];

const MUSE_CHOICES = resolveSessionPermissionChoices({
  toolName: 'Bash',
  nativeChoices: {
    requirementId: 'specimen-muse',
    source: 'muse',
    choices: [
      {
        id: 'muse:allow_once',
        label: 'Allow once',
        decision: 'approved',
        scope: 'once',
        response: { approved: true, decision: 'approved' },
      },
      {
        id: 'muse:reject',
        label: 'Reject',
        decision: 'denied',
        scope: 'once',
        response: { approved: false, decision: 'denied' },
      },
    ],
  },
});

function snapshot(
  params: Readonly<{
    ask: boolean;
    state?: DesktopActivityOverlaySnapshot['state'];
  }>,
): DesktopActivityOverlaySnapshot {
  return {
    version: 1,
    generatedAt: 1,
    state: params.state ?? 'content',
    counts: {
      unread: 0,
      permissionRequired: 1,
      actionRequired: 2,
      thinking: 0,
      totalAttention: 3,
    },
    summaryCounts: { attentionCount: 3, runningCount: 0, permissionCount: 1 },
    primary: null,
    sessions:
      params.state === 'idle'
        ? []
        : [
            ...SESSIONS,
            session(
              's-ask',
              'Nightly import',
              'Permission required',
              'attention',
              'muse',
              'data-pipeline · build-box',
            ),
          ],
    bots: { faces: [], overflowCount: 0 },
    conversation: null,
    permissionRequests: params.ask
      ? [
          {
            activityInstanceId: 'specimen-ask',
            kind: 'permission_request',
            requestId: 'specimen-ask',
            serverId: SERVER_ID,
            sessionId: 's-ask',
            title: 'Run a command',
            askHeadline: 'Allow the nightly import to run?',
            askSinceMs: Date.now() - 46_000,
            summary: 'pnpm --filter importer run nightly --since 2026-11-18',
            toolLabel: 'Bash',
            questionText: null,
            count: 1,
            subject: {
              kind: 'command',
              text: 'pnpm --filter importer run nightly --since 2026-11-18', additions: null, deletions: null,
            },
            openActionIdentifier: 'open-session:s-ask',
            allowActionIdentifier: 'session.permission.respond',
            denyActionIdentifier: 'session.permission.respond',
            directOptions: [],
            permissionChoices: MUSE_CHOICES,
          },
        ]
      : [],
    userQuestions: [],
    quotaSummaries: [],
    completionStates: [],
    defaultTarget: 'open-inbox',
    labels: { sessionsTitle: 'Sessions', emptyTitle: 'No active sessions' },
  } as DesktopActivityOverlaySnapshot;
}

type ItemSnapshot = NonNullable<DesktopActivityOverlaySnapshot['items']>[number];

const NOW = Date.now();
const SCOPE = { serverId: SERVER_ID, accountId: 'specimen-account' };
const STEPS = ['Build', 'Test', 'Docs', 'Deploy', 'Notify'];

/** A Workflow Run through the real Run owner, named and stepped as a real one reads. */
function workflowItem(id: string, title: string, overrides: Partial<ActivityAttentionItem>, summary: Parameters<typeof createWorkflowRunSummaryFixture>[0] = {}): ActivityAttentionItem {
  const item = buildWorkflowActivityItem({ id, updatedAt: NOW, metadata: null,
    summary: createWorkflowRunSummaryFixture({ id, ...summary }) }, SCOPE)!;
  return { ...item, title, ...overrides };
}

/** A Review or Triage notice in the shape the notice owner produces (`buildAccountNoticeActivityItem`). */
function noticeItem(id: string, glyph: 'review' | 'triage', title: string, needsYou: boolean,
  facts: Pick<ActivityAttentionItem, 'review' | 'triage' | 'sinceMs'>): ActivityAttentionItem {
  return {
    kind: 'item', glyph, scope: SCOPE, subject: { kind: 'account_notice', artifactId: id, pluginId: 'triage', itemId: id },
    sourceKey: id, occurrenceKey: id, activityInstanceKey: id, meaningfulActivityAt: NOW, active: true, hasAttention: needsYou,
    priority: needsYou ? 3 : 1, attentionState: needsYou ? 'action_required' : 'ready',
    // A Review that reported a result is finished, as the notice owner says it; any other notice at rest is an update.
    workStatus: { state: needsYou ? 'decision' : 'update',
      bucket: needsYou ? 'needs_you' : facts.review?.result ? 'finished' : 'idle', tone: needsYou ? 'attention' : 'neutral',
      glyph: needsYou ? 'attention' : facts.review?.result ? 'check' : 'waiting',
      word: needsYou ? t('reviewWalkthrough.collection.needsYourDecision') : facts.review?.result ? t('workStatus.buckets.finished') : t('inbox.updates'),
      attentionType: needsYou ? 'decision' : 'update' },
    title, subtitle: glyph === 'triage' ? 'GitHub · happier/web' : null,
    openTarget: { kind: 'notice', id, serverId: SERVER_ID }, openRoute: `/inbox/${id}`, template: needsYou ? 'needs_you' : 'status',
    ...facts,
  } as ActivityAttentionItem;
}

const HELD = workflowItem('run-release', 'Nightly release', {
  workflow: { stepNames: STEPS, currentStepIndex: 3, heldStepIndex: 3 },
}, { state: 'waiting_for_review', attentionRequired: true, invocationAttentionRequired: true,
  heldStep: { invocationId: '018f9427-ce27-4182-8f02-941f590b88ef', label: 'Approve the production deploy?' },
  stepProgress: { completed: 3, total: 5 } });
const RUNNING = workflowItem('run-docs', 'Docs site rebuild', {
  subtitle: 'Docs', workflow: { stepNames: STEPS, currentStepIndex: 2 },
}, { stepProgress: { completed: 2, total: 5 } });
const FAILED = workflowItem('run-migrate', 'Billing migration', {
  workflow: { stepNames: ['Plan', 'Migrate', 'Verify'], currentStepIndex: 1, failedStepIndex: 1 },
}, { state: 'failed', stepProgress: { completed: 1, total: 3 }, finishedAt: '2026-09-08T10:04:00.000Z' });
const REVIEW_OWED = noticeItem('review-charges', 'review', 'Retry failed card charges', true, {
  sinceMs: NOW - 12 * 60_000 - 4_000, review: { verdictOwed: true, findingsBySeverity: { blocker: 1, medium: 2 }, blockingCount: 1 } });
const REVIEW_REPORTED = noticeItem('review-auth', 'review', 'Session token rotation', false, {
  review: { verdictOwed: false, findingsBySeverity: { low: 3, nit: 1 }, result: 'reported' } });
const REVIEW_SETTLED = noticeItem('review-cache', 'review', 'Cache warm-up on deploy', false, {
  review: { verdictOwed: false, findingsBySeverity: { low: 1 }, result: 'settled' } });
const TRIAGE_WAITING = noticeItem('triage-safari', 'triage', 'Checkout fails on Safari 18', true, {
  sinceMs: NOW - 14 * 60_000 - 5_000,
  triage: { outstanding: 4, tailTitles: ['Login loops on Firefox', 'Billing page 500 for EU accounts'] } });
const TRIAGE_REST = noticeItem('triage-queue', 'triage', 'Webhook retries pile up', false, { triage: { outstanding: 25, partial: true } });

function itemView(candidate: ActivityAttentionItem, privacyMode: 'include_preview' | 'title_only' | 'status_only' = 'include_preview'): ItemSnapshot {
  return { ...buildActivitySurfaceViewModel({ candidate, privacyMode }), key: `${candidate.activityInstanceKey}:${privacyMode}`, sessionsBefore: 1 };
}

/** Workflow Runs and Account notices beside Sessions: a hold, a Review asked of you, a run mid-way, a counted queue. */
const ITEMS: readonly ItemSnapshot[] = [
  itemView(HELD),
  itemView(REVIEW_OWED),
  { ...itemView(RUNNING), sessionsBefore: 2 },
  { ...itemView(TRIAGE_REST), sessionsBefore: 3 },
];

/** Every kind in every state the notch draws, each through the real view-model owner. */
const FORM_STATES: readonly ItemSnapshot[] = [
  itemView(HELD), itemView(HELD, 'title_only'), itemView(HELD, 'status_only'),
  itemView(RUNNING), itemView(FAILED),
  itemView(REVIEW_OWED), itemView(REVIEW_OWED, 'status_only'), itemView(REVIEW_REPORTED), itemView(REVIEW_SETTLED),
  itemView(TRIAGE_WAITING), itemView(TRIAGE_WAITING, 'status_only'), itemView(TRIAGE_REST),
].map(item => ({ ...item, sessionsBefore: 0 }));

const ITEM_SESSIONS: readonly SessionSnapshot[] = [
  { ...session('s-auth', 'Token refresh race', 'Action required', 'attention', 'claude', 'happier/server'),
    askHeadline: 'Allow a test run in happier/server?', askSinceMs: Date.now() - 3 * 60_000 - 12_000,
    // Its background runs hang under it: two done, one waiting on you.
    executionRun: { subagentCount: 3, waiting: true, children: [{ state: 'done' }, { state: 'done' }, { state: 'waiting' }] } },
  { ...session('s-docs', 'Release notes draft', 'Working', 'neutral', 'muse', 'happier/docs'), attentionState: 'thinking' },
  { ...session('s-tests', 'Flaky checkout tests', 'Working', 'neutral', 'codex', 'happier/web'), attentionState: 'thinking' },
];

const entry = (sessionId: string) => ({
  id: sessionAddressKey({ serverId: SERVER_ID, sessionId }),
  dismissKey: sessionId,
  address: { serverId: SERVER_ID, sessionId },
  sessionId,
  activity: 'needsYou' as const,
  title: sessionId,
  subtitle: null,
  contextLine: null,
  accessibilityContext: null,
});
const SHARED = {
  visible: true,
  activity: 'needsYou' as const,
  word: 'Needs you',
  entries: [entry('s-ask'), entry('s-auth'), entry('s-docs')],
  tray: [],
};
const POLICY = { enabled: true } as Parameters<
  typeof buildDesktopActivityOverlayModel
>[0]['policy'];

export function NotchPanelSpecimen(props: Readonly<{ only: string | null; capture?: boolean }>) {
  const show = (id: string) => props.only === null || props.only === id;
  const list = React.useMemo(
    () =>
      buildDesktopActivityOverlayModel({
        snapshot: snapshot({ ask: true }),
        policy: POLICY,
        sharedActivity: SHARED,
      }),
    [],
  );
  const items = React.useMemo(
    () =>
      buildDesktopActivityOverlayModel({
        snapshot: { ...snapshot({ ask: false }), sessions: ITEM_SESSIONS, items: ITEMS },
        policy: POLICY,
        sharedActivity: { ...SHARED, entries: [entry('s-auth')] },
      }),
    [],
  );
  const forms = React.useMemo(
    () =>
      buildDesktopActivityOverlayModel({
        snapshot: { ...snapshot({ ask: false }), sessions: [
          { ...ITEM_SESSIONS[0]! },
          { ...session('s-index', 'Index rebuild', 'Working', 'neutral', 'codex', 'search-infra'), attentionState: 'thinking',
            executionRun: { subagentCount: 2, children: [{ state: 'done' }, { state: 'running' }] } },
        ], items: FORM_STATES },
        policy: POLICY,
        sharedActivity: { ...SHARED, entries: [entry('s-auth')] },
      }),
    [],
  );
  const idle = React.useMemo(
    () =>
      buildDesktopActivityOverlayModel({
        snapshot: snapshot({ ask: false, state: 'idle' }),
        policy: POLICY,
        sharedActivity: SHARED,
      }),
    [],
  );
  const asks = React.useMemo(
    () => ({
      expanded: {
        title: '',
        rows: [],
        cards:
          list.expanded.cards?.filter(
            (card) => card.kind === 'permission_request',
          ) ?? [],
      },
    }),
    [list],
  );
  return (
    <ScrollView contentContainerStyle={[styles.page, props.capture && styles.capture]}>
      {show('list') ? (
        <Panel title={props.capture ? undefined : 'Open list: an ask, then the Sessions that need you, then the rest'}>
          <DesktopActivityOverlayExpandedCards
            model={list}
            visualMode="notch_integrated"
            onOpenSession={() => {}}
            onAction={() => ACKNOWLEDGED}
          />
        </Panel>
      ) : null}
      {show('items') ? (
        <Panel title="Workflow Runs, Reviews and Triage beside Sessions, as one list">
          <DesktopActivityOverlayExpandedCards
            model={items}
            visualMode="notch_integrated"
            onOpenSession={() => {}}
            onAction={() => ACKNOWLEDGED}
          />
        </Panel>
      ) : null}
      {show('rest') ? (
        <View style={styles.section}>
          {props.capture ? null : <Text variant="meta" style={styles.note}>
            At rest: who needs you on the leading shoulder, the first ask's wait on the trailing one (camera notch, then an
            external display); under and over ten minutes; calm
          </Text>}
          {REST_STATES.map((state) => <RestNotch key={state.key} camera={state.camera} attention={state.attention} word={state.word} />)}
        </View>
      ) : null}
      {show('forms') ? (
        <Panel title="Every kind in every state: rail, seal, queue, branch; include preview, title only, status only">
          <DesktopActivityOverlayExpandedCards
            model={forms}
            visualMode="notch_integrated"
            onOpenSession={() => {}}
            onAction={() => ACKNOWLEDGED}
          />
        </Panel>
      ) : null}
      {show('answer') ? (
        <Panel title="Answering: press a choice to see it send (it never settles here), or answered (it settles)">
          <DesktopActivityOverlayExpandedCards
            model={asks}
            askerShown
            visualMode="notch_integrated"
            onOpenSession={() => {}}
            onAction={(action) => action.label === 'Allow once'
              ? new Promise<DesktopActivityOverlayActionOutcome>(() => {}) : ACKNOWLEDGED}
          />
        </Panel>
      ) : null}
      {show('ask') ? (
        <Panel title="Pinned conversation's ask: the header names the asker, so the ask stands alone">
          <DesktopActivityOverlayExpandedCards
            model={asks}
            askerShown
            visualMode="notch_integrated"
            onOpenSession={() => {}}
            onAction={() => ACKNOWLEDGED}
          />
        </Panel>
      ) : null}
      {show('bot') ? (
        <Panel title="A row with meta: the age ends the name's line">
          <DesktopActivityOverlaySessionRow
            visualMode="notch_integrated"
            title="Nightly import"
            subtitle={null}
            statusText="Needs you"
            previewText="Waiting to run the import"
            tone="attention"
            agentId="muse"
            meta="3m ago"
            onPress={() => {}}
          />
          <DesktopActivityOverlaySessionRow
            visualMode="notch_integrated"
            title="Release notes draft"
            subtitle={null}
            statusText="Working"
            previewText="Summarising 14 merged changes"
            agentId="claude"
            meta="12m ago"
            onPress={() => {}}
          />
        </Panel>
      ) : null}
      {show('conversation') ? <ConversationSpecimen room={640} /> : null}
      {show('conversation') ? <ConversationSpecimen room={360} /> : null}
      {show('sending') ? <ConversationSpecimen room={360} sending /> : null}
      {show('idle') ? (
        <Panel title="Nothing selected">
          <DesktopActivityOverlayExpandedCards
            model={idle}
            visualMode="notch_integrated"
            onOpenSession={() => {}}
          />
        </Panel>
      ) : null}
    </ScrollView>
  );
}

/** A MacBook camera housing, as native measures it (`physicalNotchSize`). */
const CAMERA: NotchCameraBlock = { width: 185, height: 32 };
const ASKER: DesktopActivityOverlayAttentionMark = { serverId: SERVER_ID, sessionId: 's-ask', agentId: 'muse', machineId: null, botFace: null };
const REST_STATES: readonly Readonly<{ key: string; camera: NotchCameraBlock | null; attention: readonly DesktopActivityOverlayAttentionMark[];
  word: DesktopActivityOverlayStatusWord }>[] = [
  { key: 'camera-needs-you', camera: CAMERA, attention: [ASKER], word: { text: 'Needs you', needsYou: true, waitSinceMs: NOW - 46_000 } },
  { key: 'camera-long-wait', camera: CAMERA, attention: [ASKER, { ...ASKER, sessionId: 's-auth', agentId: 'claude' }],
    word: { text: 'Needs you', needsYou: true, waitSinceMs: NOW - 10 * 60_000 - 4_000 } },
  { key: 'display-needs-you', camera: null, attention: [{ ...ASKER, agentId: 'claude' }],
    word: { text: 'Needs you', needsYou: true, waitSinceMs: NOW - 9 * 60_000 - 40_000 } },
  { key: 'camera-calm', camera: CAMERA, attention: [], word: { text: '2 working', needsYou: false } },
];
const NO_HANDLERS = { onOpen: () => {}, onOpenIn: () => {} };

/** The resting island in its real shape (`NotchShape`, Top dock), drawn by the route's own wings, under a menu bar. */
function RestNotch(props: Readonly<{ camera: NotchCameraBlock | null; attention: readonly DesktopActivityOverlayAttentionMark[];
  word: DesktopActivityOverlayStatusWord }>) {
  const { theme } = useUnistyles();
  const slots = React.useMemo(() => ({
    faces: props.attention.length > 0
      ? () => <DesktopActivityOverlayRowMarks faces={null} attention={props.attention} handlers={NO_HANDLERS} onMore={() => {}} />
      : null,
    word: props.word,
  }), [props.attention, props.word]);
  return (
    <View testID="notch-panel-plane" style={[styles.menuBar, { width: resolveNotchMetrics(theme).openWidth }]}>
      {/* The island is one dark material in every app theme, as the overlay route scopes it; the desktop is the app's. */}
      <ScopedTheme name="dark">
      <NotchShape dock="top" form="standard" growth={{ x: null, y: 'down' }} anchorOffset={{ x: 0, y: 0 }} camera={props.camera}
        tipAccessibilityLabel={props.word.text} onTipPress={() => {}} onPresent={() => {}} renderOpen={() => null}
        renderStandard={(onLayout) => (
          <DesktopActivityOverlayCollapsed orientation="row" cameraGap={props.camera ? props.camera.width : null} slots={slots}
            accessibilityLabel={props.word.text} onPress={() => {}} onLayout={onLayout} />
        )} />
      </ScopedTheme>
    </View>
  );
}

const TURNS = [
  'Can you trace why the nightly import stalls after the first batch?',
  'The importer holds one connection per shard and never releases it when a batch ends early, so the pool runs dry around batch 40 and every later batch waits on its acquire timeout.',
  'Release it in the finally block and add a test for the early end.',
  'Done. The connection now returns to the pool in a finally block, and importer.test.ts covers a batch that ends early. All 214 tests pass.',
  'Run it once against staging with --since 2026-11-18.',
  'Running it now. Batches 1 to 62 completed in 3m 40s with no waits on the pool; the import finished cleanly.',
  'Great. Open a PR with a short summary.',
  'Opened #482: "Release importer connections when a batch ends early", with the test and the staging run in the description.',
].map((text, index) => ({ id: `t${index}`, role: index % 2 === 0 ? 'user' as const : 'agent' as const, text }));

/** The pinned conversation at a tall island's room: it grows with its turns and scrolls only past it. */
function ConversationSpecimen(props: Readonly<{ room: number; sending?: boolean }>) {
  const [natural, setNatural] = React.useState(0);
  const conversation = React.useMemo(() => ({ serverId: SERVER_ID, sessionId: 's-ask', accountId: 'specimen',
    reply: { state: 'ready' as const, messages: TURNS }, refreshing: false, reachable: true }), []);
  const row = React.useMemo(() => buildDesktopActivityOverlayModel({ snapshot: snapshot({ ask: false }), policy: POLICY, sharedActivity: SHARED })
    .expanded.rows.find((candidate) => candidate.sessionId === 's-ask') ?? null, []);
  return (
    <Panel title={`Pinned conversation in a ${props.room} pt island: asks the planner for ${Math.round(natural)} pt`} bare>
      <DesktopActivityOverlayExpanded visualMode="notch_integrated" maxHeight={props.room} onNaturalHeight={setNatural}
        onOpenSession={() => {}} model={{ expanded: { title: '', rows: [], cards: [] } }}
        content={<DesktopActivityOverlayConversation conversation={conversation} face={null} row={row} cards={[]}
          phrases={['Continue', 'OK']} draft={props.sending ? 'Ship it once CI is green' : ''} draftWriteError={null} onRetryDraft={() => {}}
          onDraftChange={() => {}} onSend={props.sending ? () => new Promise<DesktopActivityOverlayActionOutcome>(() => {}) : async () => ACKNOWLEDGED} onBack={() => {}} onUnpin={() => {}}
          onExtract={async () => true} onAction={() => ACKNOWLEDGED} onDismissKey={() => {}} />} />
    </Panel>
  );
}

function Panel(props: React.PropsWithChildren<Readonly<{ title?: string; bare?: boolean }>>) {
  return (
    <View style={styles.section}>
      {props.title ? <Text variant="meta" style={styles.note}>
        {props.title}
      </Text> : null}
      {/* The island is one dark material in every app theme, as the overlay route scopes it. */}
      <ScopedTheme name="dark">
        <Plane bare={props.bare}>{props.children}</Plane>
      </ScopedTheme>
    </View>
  );
}

function Plane(props: React.PropsWithChildren<Readonly<{ bare?: boolean }>>) {
  const { theme } = useUnistyles();
  const plane = useNotchPlanePaint();
  return (
    <View testID="notch-panel-plane" style={[props.bare ? styles.planeBare : styles.plane, { backgroundColor: plane, width: resolveNotchMetrics(theme).openWidth }]}>
      {props.children}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: {
    padding: theme.space.s24,
    gap: theme.space.s32,
  },
  section: { gap: theme.space.s8 },
  capture: { alignItems: 'center' },
  note: { color: theme.colors.text.secondary },
  planeBare: { borderRadius: theme.borderRadius.lg, overflow: 'hidden' },
  // A strip of desktop under the menu bar: the island hangs from its top edge, shoulders and all.
  menuBar: { height: theme.space.s48 + theme.space.s24, backgroundColor: theme.colors.surface.base, overflow: 'hidden' },
  plane: { padding: theme.space.s12, borderRadius: theme.borderRadius.lg },
}));
