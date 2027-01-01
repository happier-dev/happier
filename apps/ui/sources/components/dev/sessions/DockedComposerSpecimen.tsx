import * as React from 'react';
import { ScrollView, useWindowDimensions, View } from 'react-native';
import { useSharedValue } from 'react-native-reanimated';
import { ScopedTheme, StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { Message } from '@happier-dev/session-core/messages';

import { NewBotDraftHeader } from '@/components/sessions/bots/NewBotDraftHeader';
import { AllBotsAction } from '@/components/sessions/bots/draft/AllBotsAction';
import { BotDraftFootLine } from '@/components/sessions/bots/draft/BotDraftFootLine';
import { botDraftCardNotice, UndeliveredFirstMessageNotice } from '@/components/sessions/bots/draft/BotDraftNeedsStrip';
import { AgentInput } from '@/components/sessions/agentInput/AgentInput';
import { projectAgentInputAttachmentRowItem } from '@/components/sessions/agentInput/agentInputContracts';
import { createComposerTextStore } from '@/components/sessions/agentInput/composerTextStore';
import { COMPOSER_CONTENT_HORIZONTAL_INSET } from '@/components/sessions/agentInput/composerContentInset';
import { NewSessionDraftComposerActions } from '@/components/sessions/drafts/NewSessionDraftComposerActions';
import {
  DockedBackdrop,
  DockedHostActions,
  DockedWindowSurface,
  useDockedCardTop,
} from '@/components/sessions/new/components/NewSessionDockedHost';
import { NewSessionDockMoveFrame } from '@/components/sessions/new/components/NewSessionDockMoveFrame';
import { resolveNewSessionDockMoveGeometry, type NewSessionDockMove } from '@/components/sessions/new/components/newSessionDockMove';
import { isMobileLayoutWidth } from '@/components/sessions/layout/isMobileLayoutWidth';
import { presentAgentSessionStartBlockLine } from '@/components/machines/agents/agentSessionStartBlockLine';
import { buildRequesterDisclosureStatusBadge } from '@/components/machines/managed/managedComposerBadges';
import { useNewSessionBackgroundLaunchStatus } from '@/components/sessions/new/components/useNewSessionBackgroundLaunchStatus';
import { newSessionBackgroundLaunches } from '@/components/sessions/new/modules/newSessionBackgroundLaunches';
import { resolveSessionSpawnNewResultFailureMessage } from '@/sync/ops/actions/sessionSpawnFailurePresentation';
import { TurnView } from '@/components/sessions/transcript/turns/TurnView';
import { buildTranscriptTurnsCached } from '@/components/sessions/transcript/turnGrouping/buildTranscriptTurns';
import { SessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { useDemoMessages } from '@/hooks/session/useDemoMessages';
import { OverlayCapsuleButton } from '@/components/ui/overlays/OverlayCapsuleButton';
import { RetainedPanelSurface } from '@/components/ui/panels/RetainedPanelSurface';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Item } from '@/components/ui/lists/Item';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { useLayoutMaxWidth } from '@/components/ui/layout/layout';
import { Text } from '@/components/ui/text/Text';
import { WidgetFrame } from '@/components/widgets/frame/WidgetFrame';
import { t } from '@/text';

import { BOT_DRAFT_STARTS, BOT_DRAFT_STATES } from './botDraftStates';

/**
 * Dev-only: the docked new-session composer (a plain draft and a Bot draft) over a busy page, through its real owners:
 * the dock's band and card seat (`DockedBackdrop`, `useDockedCardTop`), the draft and dock actions, the Bot header and
 * `AgentInput` with an attachment chip. The dock moves, and folds to its pill as the retained real one does. No Account
 * reads or writes; every other action is inert.
 * `?kind=bot|session&page=home|transcript&theme=light|dark`; `&failure=short|refused|output|long` leaves a failed
 * background start above an empty composer on a shared computer; `&setup=reopened|arrives` shows an Agent that isn't set up there,
 * from the first frame or once the composer stands. A Bot made from a template takes `&state=` (`BOT_DRAFT_STATES`).
 */
export function DockedComposerSpecimen(
  props: Readonly<{
    kind: 'bot' | 'session';
    page: 'home' | 'transcript';
    theme: 'light' | 'dark';
    state?: string;
    failure?: string;
    setup?: string;
  }>,
) {
  return (
    <ScopedTheme name={props.theme}>
      <View style={styles.stage} testID="docked-composer-specimen">
        <ScrollView contentContainerStyle={styles.page}>
          {props.page === 'home' ? <HomePage /> : <TranscriptPage />}
        </ScrollView>
        <Dock kind={props.kind} state={props.state} failure={readLaunchFailure(props.failure)}
          setup={props.setup === 'reopened' || props.setup === 'arrives' ? props.setup : undefined} />
      </View>
    </ScopedTheme>
  );
}

/** The dock's seat above the window's bottom edge; the band reaches through it to the edge. */
const DOCK_BOTTOM_GAP = 12;
const noop = () => {};
const noDelete = async () => {};
const noSuggestions = async () => [];
const ATTACHMENTS = [
  projectAgentInputAttachmentRowItem({
    key: 'sessions-tab',
    label: 'Sessions tab',
    attachmentType: 'file',
    onRemove: noop,
  }),
];

const startFailed = (providerErrorMessage: string) => resolveSessionSpawnNewResultFailureMessage({
  type: 'error', code: 'spawn_failed', retryable: false, launchError: {
    kind: 'launch_error', code: 'agent_startup_failed', message: 'Session launch failed',
    failureCause: { code: 'agent_startup_failed', phase: 'client_start', failureReason: 'unknown', providerErrorMessage },
  },
}, undefined, 'details');
/** The reasons a start left to the background can come back with, in the words their presenter gives them. */
const LAUNCH_FAILURES = {
  short: () => t('newSession.noMachineSelected'),
  refused: () => 'This Agent cannot run as this member. Install its Happier-managed runtime.',
  output: () => startFailed('x Error\n  MCP execution cannot use the current requester transport'),
  long: () => startFailed(Array.from({ length: 12 }, (_, line) => `x Error\n  at step ${line + 1}: MCP execution cannot use the current requester transport`).join('\n')),
} as const;
type LaunchFailure = keyof typeof LAUNCH_FAILURES;
function readLaunchFailure(value: string | undefined): LaunchFailure | undefined {
  return (Object.keys(LAUNCH_FAILURES) as LaunchFailure[]).find((key) => key === value);
}
const NO_ACTIONS = { openSession: noop, openDraft: noop };

function Dock(props: Readonly<{ kind: 'bot' | 'session'; state?: string; failure?: LaunchFailure; setup?: 'reopened' | 'arrives' }>) {
  const { failure, setup } = props;
  React.useEffect(() => {
    if (!failure) return;
    newSessionBackgroundLaunches.failed(LAUNCH_FAILURES[failure](), 'specimen-draft', null, undefined, t('session.startFailure.title'));
    return () => newSessionBackgroundLaunches.dismiss();
  }, [failure]);
  const launchStatus = useNewSessionBackgroundLaunchStatus(NO_ACTIONS);
  const { theme } = useUnistyles();
  const [setupShown, setSetupShown] = React.useState(setup === 'reopened');
  React.useEffect(() => {
    if (setup !== 'arrives') return;
    const timer = setTimeout(() => setSetupShown(true), 500);
    return () => clearTimeout(timer);
  }, [setup]);
  const setupStatus = setupShown ? presentAgentSessionStartBlockLine({
    text: t('machineAgents.blockNotInstalledShort', { agent: 'Release captain' }),
    detail: t('machineAgents.blockNotInstalled', { agent: 'Release captain', machine: 'storefront-builder-2' }),
    action: { label: t('machineAgents.setUp'), onPress: noop, testID: 'new-session-agent-blocker.action' },
  }, theme.colors.state.warning) : undefined;
  const sharedComputer = React.useMemo(() => failure || setup
    ? [buildRequesterDisclosureStatusBadge(failure ? { owner: 'J6 Owner', machine: 't-1815bd97', signIn: 'full' }
      : { owner: 'Ada', machine: 'storefront-builder-2', signIn: 'full' })] : undefined, [failure, setup]);
  const { width, height } = useWindowDimensions();
  const [move, setMove] = React.useState<NewSessionDockMove | null>(null);
  const [lifted, setLifted] = React.useState(false);
  const [folded, setFolded] = React.useState(false);
  const [dockHeight, setDockHeight] = React.useState(0);
  const phone = isMobileLayoutWidth(width);
  const maxWidth = useLayoutMaxWidth('conversation');
  const dockWidth = phone
    ? width
    : Math.min(maxWidth, width - COMPOSER_CONTENT_HORIZONTAL_INSET * 2);
  const sideRoom = Math.max(0, (width - dockWidth) / 2);
  const progress = useSharedValue(1);
  const { dockRef, panelRef, cardTop, measureCardTop } = useDockedCardTop();
  const [state, setState] = React.useState(props.state);
  const template = props.kind === 'bot' && state ? BOT_DRAFT_STATES[state] ?? (BOT_DRAFT_STARTS[state] ? BOT_DRAFT_STATES.needs : undefined) : undefined;
  const [prompt, setPrompt] = React.useState(template ? 'Read the last failed checks on my branches and tell me why they failed.' : '');
  const [instructions, setInstructions] = React.useState('Find why a check failed before changing anything. Say it in one sentence, then propose the smallest fix.');
  const [upkeepSkipped, setUpkeepSkipped] = React.useState(false);
  const nameStore = React.useMemo(
    () => createComposerTextStore(template?.name ?? 'Release captain'),
    [template?.name],
  );
  const botCreation = React.useMemo(
    () => ({
      nameStore,
      onSessionNameChange: nameStore.setPrompt,
      face: { seed: 'release-captain' },
      onFaceChange: noop,
    }),
    [nameStore],
  );
  // The composer's trailing actions as a docked draft has them: the draft's own, then the dock's way out.
  const actions = (
    <>
      {failure ? null : (
        <NewSessionDraftComposerActions
          deleteDisabled={false}
          onStartAnother={noop}
          onDelete={noDelete}
        />
      )}
      <DockedHostActions phone={phone} onFold={() => setFolded(true)} onClose={noop} />
    </>
  );
  const bot = props.kind === 'bot';
  const seat = { x: (width - dockWidth) / 2, y: height - DOCK_BOTTOM_GAP - dockHeight, width: dockWidth, height: dockHeight };
  return (
    <>
      <View pointerEvents="box-none" style={[styles.seat, folded ? styles.folded : null]}>
        <RetainedPanelSurface testID="docked-specimen-surface" activePointerEvents="box-none" isActive={!folded} suspendWhenHidden>
          <View pointerEvents="box-none" style={styles.seatRow}>
            <NewSessionDockMoveFrame
              enabled={!phone}
              offset={move}
              onMove={setMove}
              onLifted={setLifted}
              cardRef={panelRef}
              seat={seat}
              geometry={resolveNewSessionDockMoveGeometry(seat, { x: 0, y: 0, width, height }, phone ? null : move)}
            >
              <View
                ref={dockRef}
                testID="docked-specimen-dock"
                onLayout={(event) => {
                  setDockHeight(event.nativeEvent.layout.height);
                  measureCardTop();
                }}
                style={[{ width: dockWidth }, phone ? styles.phoneDock : null]}
              >
                {move || lifted ? (
                  <DockedWindowSurface />
                ) : (
                  <DockedBackdrop
                    shown
                    progress={progress}
                    cardTop={cardTop}
                    reach={{ right: phone ? 0 : sideRoom, bottom: DOCK_BOTTOM_GAP }}
                  />
                )}
                {bot ? (
                  <NewBotDraftHeader botCreation={botCreation} actions={<><AllBotsAction />{actions}</>} />
                ) : null}
                <AgentInput
                  value={prompt}
                  onChangeText={setPrompt}
                  onSend={noop}
                  isSendDisabled={Boolean(state && BOT_DRAFT_STARTS[state]?.waiting)}
                  panelHostRef={panelRef}
                  placeholder={
                    bot ? t('bots.create.placeholder') : t('session.inputPlaceholder')
                  }
                  attachmentRowItems={template || failure || setup ? [] : ATTACHMENTS}
                  connectionStatus={failure ? launchStatus : setupStatus}
                  statusBadges={sharedComputer}
                  cardNotice={state === 'undelivered' ? <UndeliveredFirstMessageNotice /> : botDraftCardNotice({ template, start: state ? BOT_DRAFT_STARTS[state] : undefined })}
                  statusTrailingActions={bot ? undefined : actions}
                  collapseEmptyStatusRow={bot}
                  autocompleteKinds={[]}
                  autocompleteSuggestions={noSuggestions}
                  voiceAffordance="none"
                  messageHistory="none"
                  contentPaddingHorizontal={0}
                />
                {bot ? <BotDraftFootLine template={template} instructions={{ value: template ? instructions : '', onChange: setInstructions }}
                  upkeep={template?.upkeep === 'startsOff' ? undefined : { skipped: upkeepSkipped, onChange: setUpkeepSkipped }} /> : null}
              </View>
            </NewSessionDockMoveFrame>
          </View>
        </RetainedPanelSurface>
      </View>
      {props.kind === 'bot' && props.state ? (
        <View testID="docked-specimen-states" style={styles.states}>
          {[...Object.keys(BOT_DRAFT_STATES), ...Object.keys(BOT_DRAFT_STARTS), 'undelivered'].map((key) => (
            <TextLinkButton key={key} testID={`docked-specimen-state-${key}`} size="meta" label={key} tone={key === state ? 'strong' : 'quiet'}
              onPress={() => setState(key)} />
          ))}
        </View>
      ) : null}
      {folded ? (
        <View pointerEvents="box-none" style={styles.seat}>
          <OverlayCapsuleButton testID="docked-specimen-pill" icon="caret-up" label="Release captain"
            accessibilityLabel="Release captain" onPress={() => setFolded(false)} />
        </View>
      ) : null}
    </>
  );
}

const WIDGET_ROWS = [
  'Retry relay handshake',
  'Review the settings modal',
  'Ship the 0.3.2 notes',
  'Fix the iOS share sheet',
] as const;

function Widget(
  props: Readonly<{ title: string; id: string; source: string }>,
) {
  return (
    <WidgetFrame
      testID={`docked-specimen-widget-${props.id}`}
      frameStyle="card"
      placement="home"
      title={props.title}
      mark="git-pull-request"
      source={props.source}
      meta={<Text variant="meta">3 new</Text>}
      body={{
        kind: 'content',
        children: (
          <View>
            {WIDGET_ROWS.map((row, index) => (
              <Item
                key={row}
                title={row}
                detail={index === 0 ? '2m' : `${index}h`}
                showChevron={false}
              />
            ))}
          </View>
        ),
      }}
    />
  );
}

function HomePage() {
  return (
    <ListPresentationProvider value="grouped">
      <PageHeader
        title="Home"
        description="Everything running across your Machines, and what needs you."
      />
      <View style={styles.grid}>
        {[
          ['New for you', 'PRs & Issues'],
          ['Running', 'Sessions'],
          ['Latest runs', 'Workflows'],
          ['Projects', 'Projects'],
          ['Usage today', 'Usage'],
          ['Machines', 'Fleet'],
        ].map(([title, source]) => (
          <View key={title} style={styles.column}>
            <Widget title={title!} id={title!} source={source!} />
          </View>
        ))}
      </View>
    </ListPresentationProvider>
  );
}

const MESSAGE_TEXTS = [
  [
    'user',
    'Can you check why the relay handshake retries three times before it connects?',
  ],
  [
    'agent',
    'The first two attempts time out because the relay answers before its TLS session is ready. I moved the readiness check before the first attempt, so it now connects on the first try.\n\n- **relay/handshake.ts**: wait for `ready` before the first attempt\n- **relay/handshake.test.ts**: covers the slow-ready relay',
  ],
  ['user', 'Great. What are my sessions doing?'],
  [
    'agent',
    'You have one recent session titled "Release notes", but its runtime is offline. Would you like me to start a new session or check anything else?',
  ],
  ['user', 'Summarize what changed since yesterday for the next release.'],
  [
    'agent',
    'Two things need you before 0.3.2:\n\n- **#2490** is waiting on Ana’s review of the sync changes. The freeze starts Thursday at 18:00.\n- Last night’s iOS snapshot tests failed on the share sheet. Mac tester is on it; nothing to do yet.',
  ],
  ['user', 'Hi. Do you hear me?'],
] as const;
const MESSAGES: Message[] = MESSAGE_TEXTS.map(
  ([kind, text], index) =>
    ({
      kind: kind === 'user' ? 'user-text' : 'agent-text',
      id: `m${index}`,
      localId: null,
      createdAt: Date.UTC(2026, 11, 15, 17, index),
      text,
    }) as Message,
);
const BY_ID = Object.fromEntries(
  MESSAGES.map((message) => [message.id, message]),
);
const getMessageById = (id: string) => BY_ID[id] ?? null;
const { turns: TURNS } = buildTranscriptTurnsCached({
  cache: null,
  messageIdsOldestFirst: MESSAGES.map((message) => message.id),
  messagesById: BY_ID,
  groupToolCalls: false,
  toolCallsGroupStrategy: 'consecutive_tools',
});
const NO_EXPANDED = new Set<string>();

function TranscriptPage() {
  const source = useDemoMessages(MESSAGES);
  const interaction = source.useInteraction();
  return (
    <SessionTranscriptSourceProvider source={source}>
      <View style={styles.transcript}>
        {TURNS.map((turn) => (
          <TurnView
            key={turn.id}
            turn={turn}
            sessionId={source.sessionId}
            metadata={null}
            activeThinkingMessageId={null}
            getMessageById={getMessageById}
            interaction={interaction}
            expandedToolCallsAnchorMessageIds={NO_EXPANDED}
            setToolCallsGroupExpanded={noop}
          />
        ))}
      </View>
    </SessionTranscriptSourceProvider>
  );
}

const styles = StyleSheet.create((theme) => ({
  stage: { flex: 1, backgroundColor: theme.colors.surface.base },
  page: {
    gap: theme.space.s16,
    padding: theme.space.s20,
    paddingBottom: 120,
    maxWidth: 1100,
    width: '100%',
    alignSelf: 'center',
  },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s16 },
  column: { flexGrow: 1, flexBasis: 320, minWidth: 0 },
  transcript: {
    gap: theme.space.s8,
    maxWidth: 820,
    width: '100%',
    alignSelf: 'center',
    paddingTop: 220,
  },
  seat: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: DOCK_BOTTOM_GAP,
    alignItems: 'center',
  },
  states: { position: 'absolute', top: 0, left: 0, right: 0, flexDirection: 'row', flexWrap: 'wrap', gap: 12, padding: 12 },
  seatRow: { width: '100%', alignItems: 'center' },
  folded: { display: 'none' },
  phoneDock: { paddingHorizontal: COMPOSER_CONTENT_HORIZONTAL_INSET },
}));
