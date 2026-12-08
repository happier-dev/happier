import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { HomeBotFacesRowView } from '@/components/hub/HomeBotFaces';
import { AgentInput } from '@/components/sessions/agentInput/AgentInput';
import type { OrderedBot } from '@/components/sessions/bots/botActivity';
import type { SessionBotFaceFacts } from '@/components/sessions/bots/face/sessionBotFaceFacts';
import { SessionItem } from '@/components/sessions/shell/SessionItem';
import { SessionListOlderSessionsRow } from '@/components/sessions/shell/SessionListOlderSessionsRow';
import { createSessionItemRowViewModel } from '@/components/sessions/shell/sessionItemRowViewModelTestFixture';
import { SessionBotFace } from '@/components/sessions/bots/face/SessionBotFace';
import { SessionWorkStatePopover } from '@/components/sessions/workState/SessionWorkStatePopover';
import { groupWorkByState, projectWork, type WorkReportSessionSource } from '@/components/sessions/work/workProjection';
import { readSessionWorkStatusFacts } from '@/components/work/status/sessionWorkStatusFacts';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { Text } from '@/components/ui/text/Text';
import { createReadOnlySessionTranscriptSource } from '@/components/sessions/transcript/source/readOnlySessionTranscriptSource';
import { SessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { WORK_STATE_SECTIONS, WorkStateSection, type WorkRoster } from '@/components/sessions/work/SessionWorkView';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage, useActiveServerAccountScope } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';

/**
 * Dev-only specimen of the Bots shell surfaces against lab session-orchestration-1126: the Bots rail (`list-L1`),
 * the lead tree (`list-L1`, `list-FOLD`), the Work state popover (`strip-S2-run`) and the composer's status strip.
 * Real owner components with fixture facts; no RPC. `?scene=rail|tree|popover|composer|work` picks one scene,
 * `?phone=1` draws the phone width. The `work` scene seeds its two worker Sessions client-locally (removed on unmount)
 * so Work › Needs you reads their requests through the real prompt owners.
 */

const NOW = Date.now();
const MINUTE = 60_000;
const SERVER_ID = 'bots-shell-specimen';
const noop = () => {};

type FixtureBot = Readonly<{
  key: string;
  name: string;
  face: SessionBotFaceFacts;
  activity: OrderedBot['activity'];
}>;

const BOTS: readonly FixtureBot[] = [
  {
    key: 'rc',
    name: 'Release captain',
    face: {
      seed: 'release-captain',
      face: { pet: { kind: 'builtIn', petId: 'milo' } },
    },
    activity: 'needsYou',
  },
  {
    key: 'sd',
    name: 'Support desk',
    face: {
      seed: 'support-desk',
      face: { pet: { kind: 'builtIn', petId: 'oli' } },
    },
    activity: 'needsYou',
  },
  {
    key: 'pr',
    name: 'PR reviewer',
    face: {
      seed: 'pr-reviewer',
      face: { style: 'pixel', body: 'crab', palette: 'indigo' },
    },
    activity: 'working',
  },
  {
    key: 'ci',
    name: 'CI fixer',
    face: {
      seed: 'ci-fixer',
      face: { style: 'pixel', body: 'robot', palette: 'lagoon' },
    },
    activity: 'quiet',
  },
  {
    key: 'td',
    name: 'Triage desk',
    face: {
      seed: 'triage-desk',
      face: { style: 'pixel', body: 'cat', palette: 'ink' },
    },
    activity: 'quiet',
  },
  {
    key: 'dk',
    name: 'Dependency keeper',
    face: {
      seed: 'dependency-keeper',
      face: { style: 'dither', body: 'squid', palette: 'glacier' },
    },
    activity: 'quiet',
  },
  {
    key: 'sw',
    name: 'Security watch',
    face: {
      seed: 'security-watch',
      face: { style: 'dither', body: 'specter', palette: 'moss' },
      monochrome: true,
    },
    activity: 'quiet',
  },
];

const ORDERED: readonly OrderedBot[] = BOTS.map((bot, index) => ({
  serverId: SERVER_ID,
  sessionId: `bot-${bot.key}`,
  key: bot.key,
  face: bot.face,
  activity: bot.activity,
  meaningfulActivityAt: NOW - index * MINUTE,
}));
const NAMES = BOTS.map((bot) => bot.name);

function RailScene(props: Readonly<{ phone: boolean }>) {
  return (
    <View
      style={props.phone ? styles.phoneColumn : styles.column}
      testID="bots-shell.rail"
    >
      <HomeBotFacesRowView
        bots={ORDERED}
        names={NAMES}
        visible
        presentation={props.phone ? 'phoneList' : 'column'}
        onOpenBot={noop}
        onOpenRoster={noop}
      />
    </View>
  );
}

type RowFixture = Readonly<{
  id: string;
  name: string;
  flavor: 'claude' | 'codex';
  depth: number;
  bot?: FixtureBot;
  needsYou?: boolean;
  working?: boolean;
  minutesAgo?: number;
  lead?: boolean;
  paused?: boolean;
}>;

const ROWS: readonly RowFixture[] = [
  {
    id: 'rc',
    name: 'Release captain',
    flavor: 'claude',
    depth: 0,
    bot: BOTS[0],
    needsYou: true,
    lead: true,
  },
  {
    id: 'smoke',
    name: 'Smoke test on Pixel 8',
    flavor: 'codex',
    depth: 1,
    needsYou: true,
  },
  {
    id: 'notes',
    name: 'Release notes for 0.3',
    flavor: 'claude',
    depth: 1,
    needsYou: true,
  },
  {
    id: 'shots',
    name: 'Store screenshots for 0.3',
    flavor: 'claude',
    depth: 1,
    working: true,
  },
  {
    id: 'review',
    name: 'App Store review for rc.2',
    flavor: 'codex',
    depth: 1,
    minutesAgo: 3,
  },
  {
    id: 'build',
    name: 'Build iOS 0.3.0-rc.2',
    flavor: 'codex',
    depth: 1,
    minutesAgo: 18,
  },
  {
    id: 'changelog',
    name: 'Changelog from merged PRs',
    flavor: 'claude',
    depth: 1,
    minutesAgo: 60,
  },
  {
    id: 'fix',
    name: 'Fix settings modal remount',
    flavor: 'codex',
    depth: 0,
    working: true,
  },
  {
    id: 'sd',
    name: 'Support desk',
    flavor: 'claude',
    depth: 0,
    bot: BOTS[1],
    needsYou: true,
  },
  {
    id: 'sw',
    name: 'Security watch',
    flavor: 'claude',
    depth: 0,
    bot: BOTS[6],
    paused: true,
    minutesAgo: 600,
  },
];

function buildRow(
  row: RowFixture,
): Readonly<{ session: Session; depth: number; lead: boolean }> {
  const activeAt = NOW - (row.minutesAgo ?? 0) * MINUTE;
  const session = createSessionFixture({
    id: `bots-shell-${row.id}`,
    active: row.working === true || row.needsYou === true,
    activeAt,
    updatedAt: activeAt,
    thinking: row.working === true,
    thinkingAt: row.working === true ? NOW : 0,
    presence: 'online',
    ...(row.paused ? { botPausedAt: NOW - 600 * MINUTE } : {}),
    metadata: {
      path: '/src/happier',
      host: 'mac.local',
      homeDir: '/Users/lee',
      machineId: 'machine-1',
      name: row.name,
      flavor: row.flavor,
      ...(row.bot
        ? { bot: { kind: 'bot' }, botFace: row.bot.face.face ?? undefined }
        : {}),
    },
    ...(row.needsYou
      ? {
          agentState: {
            requests: {
              'request-1': {
                tool: 'AskUserQuestion',
                arguments: {},
                createdAt: NOW - 2 * MINUTE,
              },
            },
          },
        }
      : {}),
  } as Partial<Session>);
  return { session, depth: row.depth, lead: row.lead === true };
}

function TreeScene(props: Readonly<{ phone: boolean }>) {
  const rows = React.useMemo(() => ROWS.map(buildRow), []);
  return (
    <View
      style={props.phone ? styles.phoneColumn : styles.column}
      testID="bots-shell.tree"
    >
      <HomeBotFacesRowView
        bots={ORDERED}
        names={NAMES}
        visible
        presentation={props.phone ? 'phoneList' : 'column'}
        onOpenBot={noop}
        onOpenRoster={noop}
      />
      {rows.map(({ session, depth, lead }) => (
        <SessionItem
          key={session.id}
          session={session}
          serverId={SERVER_ID}
          rowViewModel={createSessionItemRowViewModel({
            session,
            serverId: SERVER_ID,
          })}
          compact
          compactMinimal={false}
          reportsDepth={depth}
          {...(lead ? { reportsDisclosure: 'expanded' as const } : {})}
          selected={lead}
        />
      ))}
      {/* The group's older-work disclosure (lab `list-FOLD`), as the list draws it. */}
      <SessionListOlderSessionsRow groupKey="happier" count={6} expanded={false} onToggle={noop} />
    </View>
  );
}

function workReport(
    sessionId: string,
    title: string,
    agentId: 'claude' | 'codex',
    turn: 'in_progress' | 'completed' | 'needs_you',
    facts: readonly string[] = [],
): WorkReportSessionSource {
    return {
        sessionId,
        managerSessionId: 'bot-rc',
        title,
        agentId,
        facts,
        atMs: NOW,
        statusFacts: readSessionWorkStatusFacts(createSessionListRenderableSessionFixture({
            id: sessionId,
            active: true,
            activeAt: NOW,
            ...(turn === 'needs_you'
                ? { latestTurnStatus: undefined, updatedAt: NOW, hasPendingPermissionRequests: true, pendingRequestObservedAt: NOW }
                : { latestTurnStatus: turn, latestTurnStatusObservedAt: NOW }),
        }), NOW),
        stalled: false,
        archived: false,
    };
}

// Release captain's workers as Work projects them (lab S2: two need you, two still running).
const WORK_GROUPS = groupWorkByState(projectWork({
    sessionId: 'bot-rc',
    reportSessions: [
        workReport('smoke', 'Smoke test on Pixel 8', 'codex', 'needs_you'),
        workReport('notes', 'Release notes for 0.3', 'claude', 'needs_you'),
        workReport('shots', 'Store screenshots for 0.3', 'claude', 'in_progress', ['Rendering 12 of 30']),
        workReport('review', 'App Store review for rc.2', 'codex', 'in_progress', ['Checks back at 14:00']),
        workReport('build', 'Build iOS 0.3.0-rc.2', 'codex', 'completed'),
    ],
    agentEntries: [],
    workflowHeadlineRuns: [],
    managedRuns: [],
    ownTriggerRunIds: new Set(),
    describeAgentStatus: () => 'Running',
    describeProgress: ({ completed, total }) => `${completed} of ${total}`,
}));

function PopoverScene() {
  const anchorRef = React.useRef<View>(null);
  const [open, setOpen] = React.useState(false);
  // The popover measures its anchor, so it opens after the anchor has laid out.
  React.useEffect(() => {
    const id = setTimeout(() => setOpen(true), 300);
    return () => clearTimeout(id);
  }, []);
  return (
    <View style={styles.popoverStage} testID="bots-shell.popover">
      <View ref={anchorRef} style={styles.anchor} collapsable={false}>
        <SessionBotFace facts={BOTS[0]!.face} size={16} motion={false} />
        <Text variant="meta" style={styles.anchorText}>Working… · 2 need you · 2 still working</Text>
      </View>
      <SessionWorkStatePopover
        open={open}
        anchorRef={anchorRef}
        snapshot={null}
        bot={{
          name: 'Release captain',
          purpose:
            'Gets each release out the door: notes, checks, builds and the go/no-go call with you.',
          face: BOTS[0]!.face,
          paused: false,
          onTogglePause: noop,
          onOpenWork: noop,
        }}
        work={{ needsYou: WORK_GROUPS.needsYou, running: WORK_GROUPS.working, onOpenWork: noop }}
        onRequestClose={noop}
      />
    </View>
  );
}

// Release captain's two workers that need you (lab `work-W1`): a permission and a question, then two questions.
const WORKER_REQUESTS: Readonly<Record<'smoke' | 'notes', Record<string, unknown>>> = {
  smoke: {
    'perm-adb': {
      tool: 'Bash',
      arguments: { command: 'adb shell pm clear dev.happier.app', description: 'Clears the app’s data before checks 7–9.' },
      createdAt: NOW - 9 * MINUTE,
    },
    'ask-install': {
      tool: 'AskUserQuestion',
      arguments: { questions: [{
        header: 'Fresh install',
        question: 'Check 7 needs a fresh install. Use the internal track, or sideload the APK?',
        multiSelect: false,
        options: [
          { label: 'Internal track', description: 'Covers Play’s real install path. The test account’s drafts are wiped; I re-seed them.' },
          { label: 'Sideload the APK', description: 'Keeps the drafts. Check 7 won’t cover Play’s install path.' },
        ],
      }] },
      createdAt: NOW - 9 * MINUTE,
    },
  },
  notes: {
    'ask-notes': {
      tool: 'AskUserQuestion',
      arguments: { questions: [{
        header: 'What’s new',
        question: 'Channels ships behind a flag in rc.2. Mention it in “What’s new”?',
        multiSelect: false,
        options: [
          { label: 'Mention it', description: 'One line, with how to turn it on.' },
          { label: 'Leave it out', description: 'It stays a quiet beta until rc.3.' },
        ],
      }, {
        header: 'Known issues',
        question: 'List the Pixel 8 install bug under known issues?',
        multiSelect: false,
        options: [
          { label: 'List it', description: 'Testers know before they hit it.' },
          { label: 'Not yet', description: 'Wait until the smoke test confirms it.' },
        ],
      }] },
      createdAt: NOW - 4 * MINUTE,
    },
  },
};

/** The workers' Sessions, client-local and removed on unmount, so the real prompt owners read their requests. */
function useSeededWorkerSessions(serverId: string): boolean {
  const [seeded, setSeeded] = React.useState(false);
  React.useEffect(() => {
    const seededSessions = (['smoke', 'notes'] as const).map((id) => createSessionFixture({
      id,
      serverId,
      active: true,
      presence: 'online',
      metadata: {
        path: '/src/happier',
        host: 'pixel-lab',
        homeDir: '/Users/lee',
        machineId: 'machine-1',
        name: id === 'smoke' ? 'Smoke test on Pixel 8' : 'Release notes for 0.3',
        flavor: id === 'smoke' ? 'codex' : 'claude',
      },
      agentState: { requests: WORKER_REQUESTS[id] },
    } as Partial<Session>));
    const state = storage.getState();
    // Never replace an existing local entry, even in a dev specimen.
    if (seededSessions.some((session) => state.sessions[session.id])) return;
    storage.setState({ sessions: { ...state.sessions, ...Object.fromEntries(seededSessions.map((session) => [session.id, session])) } });
    setSeeded(true);
    return () => {
      storage.setState((current) => {
        const sessions = { ...current.sessions };
        for (const session of seededSessions) {
          if (sessions[session.id] === session) delete sessions[session.id];
        }
        return { sessions };
      });
    };
  }, [serverId]);
  return seeded;
}

const NO_TITLE_TAILS: ReadonlyMap<string, number> = new Map();
const NO_ROWS: ReadonlyMap<never, never> = new Map<never, never>();

/** Work › Needs you and Working (lab `work-W1`) through Work's own state sections, in a Work-pane-wide column. */
function WorkScene(props: Readonly<{ phone: boolean }>) {
  const accountScope = useActiveServerAccountScope();
  const serverId = accountScope?.serverId ?? getActiveServerSnapshot().serverId;
  const seeded = useSeededWorkerSessions(serverId);
  const roster = React.useMemo<WorkRoster>(() => ({
    sessionId: 'bot-rc',
    serverId,
    session: null,
    sessionAgentId: 'claude',
    rowByEntryId: NO_ROWS,
    activityPreviewById: NO_ROWS,
    originLabelById: NO_ROWS,
    onOpenItem: noop,
    onShowItemInTranscript: noop,
    onOpenPreview: noop,
    onOpenFull: noop,
    onOpenAdvanced: noop,
    onLaunchTeammate: null,
  }), [serverId]);
  if (!seeded) return null;
  return (
    <View style={props.phone ? styles.phoneColumn : styles.workPane} testID="bots-shell.work">
      {WORK_STATE_SECTIONS.filter((section) => section.key === 'needsYou' || section.key === 'working').map((section) => (
        <WorkStateSection
          key={section.key}
          section={section}
          items={section.key === 'needsYou' ? WORK_GROUPS.needsYou : WORK_GROUPS.working}
          loading={false}
          titleTailStartByKey={NO_TITLE_TAILS}
          roster={roster}
        />
      ))}
    </View>
  );
}

const NO_SUGGESTIONS = async () => [];

// The Bot's work line as the composer controller builds it (lab S2): its face, then Work's line.
const COMPOSER_BADGES: React.ComponentProps<typeof AgentInput>['statusBadges'] = [{
  key: 'session-work-state',
  placement: 'withStatus',
  label: '2 need you · 2 still working',
  labelSegments: [{ text: '2 need you', attention: true }, '2 still working'],
  emphasis: 'quiet',
  testID: 'session-work-state-status-badge',
  icon: () => <SessionBotFace facts={BOTS[0]!.face} size={16} motion={false} />,
}];

// Release captain's blocking question (lab `ask-A1`).
const COMPOSER_QUESTIONS: React.ComponentProps<typeof AgentInput>['questionRequests'] = [{
  id: 'question-testflight',
  kind: 'user_action',
  tool: 'AskUserQuestion',
  arguments: {
    questions: [{
      header: 'TestFlight group',
      question: 'Who gets 0.3.0-rc.2 (build 412) on TestFlight?',
      multiSelect: false,
      options: [
        { label: 'All 38 testers', description: 'The external group. It reaches everyone tonight.' },
        { label: 'Internal team only', description: '6 people. External testers wait for rc.3.' },
      ],
    }],
  },
  createdAt: NOW - 2 * MINUTE,
} as NonNullable<React.ComponentProps<typeof AgentInput>['questionRequests']>[number]];

// A read-only transcript source for the Bot's Session, as the Session screen mounts above its composer.
const COMPOSER_READ_SOURCE = createReadOnlySessionTranscriptSource({ sessionId: 'bot-rc', serverId: SERVER_ID, messages: [], agentState: null, metadata: null, reducerState: null });
const COMPOSER_INTERACTION = { canSendMessages: true, canApprovePermissions: true } as const;
// The person owns this Session, so the question is answerable (the read-only source alone would disable it).
const COMPOSER_TRANSCRIPT = { ...COMPOSER_READ_SOURCE, useInteraction: () => COMPOSER_INTERACTION };

function ComposerScene() {
  const [value, setValue] = React.useState('');
  return (
    <SessionTranscriptSourceProvider source={COMPOSER_TRANSCRIPT}>
    <View style={styles.composerStage} testID="bots-shell.composer">
      <AgentInput
        value={value}
        onChangeText={setValue}
        placeholder="Message Release captain…"
        autocompleteKinds={[]}
        autocompleteSuggestions={NO_SUGGESTIONS}
        agentType="claude"
        onAgentClick={noop}
        permissionMode="default"
        onPermissionModeChange={noop}
        machineName="MacBook Pro"
        messageHistory="none"
        statusBadges={COMPOSER_BADGES}
        sessionId="bot-rc"
        questionRequests={COMPOSER_QUESTIONS}
        canApprovePermissions
        onSend={noop}
      />
    </View>
    </SessionTranscriptSourceProvider>
  );
}

export default function BotsShellSpecimen() {
  const params = useLocalSearchParams<{ scene?: string; phone?: string }>();
  const scene = params.scene ?? 'rail';
  const phone = params.phone === '1';
  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.pageContent}>
      {scene === 'rail' ? <RailScene phone={phone} /> : null}
      {scene === 'tree' ? <TreeScene phone={phone} /> : null}
      {scene === 'popover' ? <PopoverScene /> : null}
      {scene === 'composer' ? <ComposerScene /> : null}
      {scene === 'work' ? <WorkScene phone={phone} /> : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: { flex: 1, backgroundColor: theme.colors.surface.base },
  pageContent: { padding: theme.space.s24, minHeight: '100%' },
  column: { width: 300, paddingTop: theme.space.s8 },
  phoneColumn: { width: '100%', maxWidth: 390, paddingTop: theme.space.s8 },
  // The Work pane's width beside a Session at 1440 (lab `work-W1`).
  workPane: { width: 424, paddingTop: theme.space.s8 },
  popoverStage: {
    minHeight: 620,
    justifyContent: 'flex-end',
    paddingBottom: theme.space.s32,
    maxWidth: 680,
  },
  anchor: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
    alignSelf: 'flex-start',
  },
  composerStage: { maxWidth: 660, minHeight: 620, justifyContent: "flex-end" },
  anchorText: { color: theme.colors.text.secondary },
}));
