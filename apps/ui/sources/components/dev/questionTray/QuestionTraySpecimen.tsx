import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { SEND_CHANNEL_ANSWER_ACTION_REF } from '@happier-dev/channels-protocol/v1';
import { AgentStateSchema } from '@happier-dev/session-core/state';

import { AgentInput } from '@/components/sessions/agentInput/AgentInput';
import { KeptAnswerPage, specimenCall } from '@/components/dev/keptAnswer/KeptAnswerPage';
import { AgentInputPermissionRequests } from '@/components/sessions/agentInput/components/AgentInputPermissionRequests';
import { SessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { createReadOnlySessionTranscriptSource } from '@/components/sessions/transcript/source/readOnlySessionTranscriptSource';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage, useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import type { PendingPermissionRequest } from '@/utils/sessions/sessionUtils';

const SESSION_ID = 'dev-question-tray';
const NO_PERMISSIONS = Object.freeze([]);
const NO_LOCATIONS = new Map<string, null>();
const noop = () => {};
const noSuggestions = async () => [];
const answerNowhere = async () => {};
const NO_KINDS = Object.freeze([]);

export const QUESTION_TRAY_SCENES = ['recommended', 'ownWords', 'note', 'parts', 'set', 'freeText', 'secret', 'replacement', 'closed', 'loading', 'waiting', 'waitingSet', 'taken', 'refused', 'asleep', 'asleepStays', 'answerConsent'] as const;
export type QuestionTrayScene = (typeof QUESTION_TRAY_SCENES)[number];

const question = (
  turnId: string,
  questionV1: Record<string, unknown>,
  questions: readonly unknown[],
) => ({
  tool: 'AskUserQuestion',
  kind: 'user_action',
  source: 'session.needs_you.raise',
  turnId,
  createdAt: 1,
  arguments: { questions },
  questionV1: { mode: 'wait', type: 'decision', lasting: false, ...questionV1 },
});

const INSTALL = [
  {
    header: 'Fresh install',
    multiSelect: false,
    question:
      'Check 7 needs a fresh install. Use the internal-track build, or sideload the APK?',
    options: [
      {
        label: 'Internal track',
        description:
          'Covers the real install path. Drafts are lost; I re-seed them from the fixture.',
      },
      {
        label: 'Sideload the APK',
        description:
          'Keeps the drafts. Check 7 won’t cover Play’s install path.',
      },
    ],
  },
];
const DEVICE = [
  {
    header: 'Device name',
    multiSelect: false,
    options: [],
    question: 'What should I call this device in the report?',
    freeform: {
      placeholder: 'Type your answer…',
      description: 'Shown in the report header and the TestFlight note.',
    },
  },
];

/** Each scene's waiting questions, as the daemon persists them (the needs-you request with its `questionV1`). */
const SCENES: Record<
  QuestionTrayScene,
  Readonly<Record<string, ReturnType<typeof question>>>
> = {
  recommended: {
    'dev-question-install': question(
      'dev-turn-1',
      { recommendation: 'Internal track' },
      INSTALL,
    ),
  },
  ownWords: {
    'dev-question-install': question(
      'dev-turn-1',
      { recommendation: 'Internal track' },
      [{ ...INSTALL[0], freeform: {} }],
    ),
  },
  note: {
    'dev-question-install': question(
      'dev-turn-1',
      {
        recommendation:
          'The internal track, unless the drafts matter more than check 7',
      },
      INSTALL,
    ),
  },
  parts: {
    'dev-question-parts': question('dev-turn-1', {}, [...INSTALL, ...DEVICE]),
  },
  loading: {
    'dev-question-install': question('dev-turn-1', {}, INSTALL),
  },
  waiting: {
    'dev-question-install': question('dev-turn-1', {}, INSTALL),
  },
  waitingSet: {
    'dev-question-install': question('dev-turn-1', {}, INSTALL),
    'dev-question-device': question('dev-turn-2', {}, DEVICE),
  },
  taken: {},
  closed: {},
  refused: {
    'dev-question-install': question('dev-turn-1', {}, INSTALL),
  },
  asleep: {
    'dev-question-install': question('dev-turn-1', {}, INSTALL),
  },
  asleepStays: {
    'dev-question-install': question('dev-turn-1', {}, INSTALL),
  },
  answerConsent: {
    'dev-question-answers': question(
      'dev-turn-1',
      { lasting: true, proposal: { actionRef: SEND_CHANNEL_ANSWER_ACTION_REF, sentence: 'Answers about delivery can go out without asking.',
        accountName: '@littlekiln', ownerName: 'Nora', people: 'Lena Berger', scope: { kind: 'plugin_target', targetKey: 'dev-conversation' } } },
      [],
    ),
  },
  set: {
    'dev-question-install': question(
      'dev-turn-1',
      { recommendation: 'Internal track' },
      INSTALL,
    ),
    'dev-question-device': question('dev-turn-2', {}, DEVICE),
  },
  freeText: {
    'dev-question-device': question('dev-turn-2', {}, DEVICE),
  },
  secret: {
    'dev-question-device': question('dev-turn-2', {}, [{ ...DEVICE[0], isSecret: true }]),
  },
  replacement: {
    'dev-question-device': question('dev-turn-3', {}, DEVICE),
  },
};

const ASLEEP = Object.freeze({ wakesOnAnswer: true });
const ASLEEP_STAYS = Object.freeze({ wakesOnAnswer: false });
const WAITING_ANSWER = {
  id: 'dev-question-install',
  turnId: 'dev-turn-1',
  approved: true,
  requestCreatedAt: 1,
  answers: { [INSTALL[0]!.question]: ['Internal track'] },
};

const WAITING_IDS = Object.freeze([WAITING_ANSWER.id]);
const NO_IDS: readonly string[] = Object.freeze([]);
const NO_REQUESTS = Object.freeze({});
const keepsAnswer = (scene: QuestionTrayScene) => scene === 'loading' || scene === 'waiting' || scene === 'waitingSet';
/** The scenes that need the question's own row beside the composer. */
const isKeptScene = (scene: QuestionTrayScene) => keepsAnswer(scene) || scene === 'taken' || scene === 'refused';
type AnswerQuestion = NonNullable<ReturnType<typeof createReadOnlySessionTranscriptSource>['actions']>['answerUserAction'];

/**
 * Dev-only: the composer's question tray drawn by the real tray, prompt card and question form. `recommended` marks the
 * choice the agent recommends, `ownWords` also takes the person's own answer, `note` shows a recommendation that names no choice, `parts` is one question with two parts, `set` is two waiting questions sent
 * with one Send, `loading` a kept answer that can't be read yet, `waiting` an answer the Home keeps until the computer is on (`waitingSet`: one of two questions),
 * `taken` that answer once the agent has it and `refused` once the agent did not accept it, `asleep` and `asleepStays` an open question whose
 * computer sleeps and is or isn't woken by the answer, `answerConsent` an agent asking to send some answers by itself. It docks on the real composer, or stands alone in a fixed room. Narrow windows page the tray as a phone
 * does. Answers go nowhere.
 */
export function QuestionTraySpecimen(
  props: Readonly<{
    scene: QuestionTrayScene;
    roomPx: number | null;
    /** Where answers go; by default nowhere, so a sent question stays waiting. */
    answerUserAction?: AnswerQuestion;
    onSend?: (text: string) => void;
    composerSendOptions?: Pick<React.ComponentProps<typeof AgentInput>, 'sendMenuModes' | 'newSessionAfterSendMode'>;
    sessionId?: string;
    /** The Home the tray belongs to; by default the active one. */
    serverId?: string;
  }>,
) {
  const sessionId = props.sessionId ?? SESSION_ID;
  const [draft, setDraft] = React.useState('');
  const [deviceAnswer, setDeviceAnswer] = React.useState<Parameters<AnswerQuestion>[0] | null>(null);
  const recordedDeviceAnswer = props.scene === 'freeText' ? deviceAnswer : null;
  const requests: (typeof SCENES)[QuestionTrayScene] = recordedDeviceAnswer ? NO_REQUESTS : SCENES[props.scene];
  const activeServerId = useActiveServerAccountScope()?.serverId ?? null;
  // The proposal is kept with its Session's Home, so its scene has one signed out too.
  const serverId = props.serverId ?? activeServerId ?? (props.scene === 'answerConsent' ? 'dev-home' : null);
  const { answerUserAction } = props;
  React.useEffect(() => {
    // Only the Session's owner is offered the Allow.
    if (props.scene === 'answerConsent' && serverId) storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId })]);
  }, [props.scene, serverId, sessionId]);
  const calls = React.useMemo(() => {
    if (recordedDeviceAnswer) {
      const { id, turnId, answers } = recordedDeviceAnswer;
      return [specimenCall({ id, tool: 'AskUserQuestion', input: { questions: DEVICE },
        permission: { id, status: 'approved', kind: 'user_action', turnId, questionAnswer: { id, answers } } as Parameters<typeof specimenCall>[0]['permission'] })];
    }
    if (!isKeptScene(props.scene)) return [];
    if (props.scene === 'taken') return [specimenCall({ id: WAITING_ANSWER.id, tool: 'AskUserQuestion', input: { questions: INSTALL },
      permission: { id: WAITING_ANSWER.id, status: 'approved', kind: 'user_action', turnId: WAITING_ANSWER.turnId,
        questionAnswer: { id: WAITING_ANSWER.id, answers: WAITING_ANSWER.answers } } as Parameters<typeof specimenCall>[0]['permission'] })];
    return Object.entries(requests).map(([id, request]) => specimenCall({ id, tool: request.tool, input: request.arguments,
      permission: { id, status: 'pending', kind: 'user_action', turnId: request.turnId } }));
  }, [props.scene, recordedDeviceAnswer, requests]);
  const source = React.useMemo(
    () => ({
      ...createReadOnlySessionTranscriptSource({
        sessionId,
        // The active Home, so the row and the tray share one form as they do in a Session.
        serverId,
        messages: calls,
        agentState: AgentStateSchema.parse({ requests }),
        metadata: null,
        reducerState: null,
        interaction: { canSendMessages: true, canApprovePermissions: true },
        actions: {
          respondToPermission: async () => {},
          answerUserAction: async (answer) => {
            const outcome = await (answerUserAction ?? answerNowhere)(answer);
            if (props.scene === 'freeText' && outcome !== 'waiting') setDeviceAnswer(answer);
            return outcome;
          },
          abort: async () => {},
          submitMessage: async () => {},
        },
      }),
      useWaitingAnswer: (request: Readonly<{ id: string }> | null) => keepsAnswer(props.scene) && request?.id === WAITING_ANSWER.id
        ? props.scene === 'loading' ? 'loading' as const : WAITING_ANSWER : null,
      useWaitingAnswerIds: () => keepsAnswer(props.scene) ? WAITING_IDS : NO_IDS,
      useSleepingComputer: (enabled: boolean) => !enabled ? null : props.scene === 'asleep' ? ASLEEP
        : props.scene === 'asleepStays' ? ASLEEP_STAYS : null,
    }),
    [calls, requests, answerUserAction, props.scene, serverId, sessionId],
  );
  const questionRequests = React.useMemo<readonly PendingPermissionRequest[]>(
    () =>
      Object.entries(requests).map(
        ([id, request]) => ({ id, ...request }) as PendingPermissionRequest,
      ),
    [requests],
  );
  return (
    <View style={styles.page} testID="dev-question-tray">
      <View style={styles.tray}>
        <SessionTranscriptSourceProvider source={source}>
          {props.roomPx === null ? (
            <KeptAnswerPage calls={calls} refusedId={props.scene === 'refused' ? WAITING_ANSWER.id : null}
              refusal="question_answer_mismatch">
            <AgentInput
              sessionId={sessionId}
              value={draft}
              onChangeText={setDraft}
              onSend={props.onSend ? () => props.onSend?.(draft) : noop}
              placeholder="Message the agent…"
              autocompleteKinds={NO_KINDS}
              autocompleteSuggestions={noSuggestions}
              messageHistory="none"
              voiceAffordance="none"
              engineControls="none"
              permissionRequests={NO_PERMISSIONS}
              questionRequests={questionRequests}
              {...props.composerSendOptions}
              questionReplyEnabled
              canApprovePermissions
            />
            </KeptAnswerPage>
          ) : (
            <AgentInputPermissionRequests
              sessionId={sessionId}
              serverId={serverId ?? undefined}
              permissionRequests={NO_PERMISSIONS}
              questionRequests={questionRequests}
              permissionLocationsById={NO_LOCATIONS}
              metadata={null}
              canApprovePermissions
              maxHeightPx={props.roomPx}
              maxHeightCeilingPx={props.roomPx}
              onContentSizeChange={noop}
              onLayout={noop}
              onScroll={noop}
            />
          )}
        </SessionTranscriptSourceProvider>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: theme.colors.background.canvas,
    padding: theme.space.s16,
  },
  tray: {
    width: '100%',
    maxWidth: PAGE_LIST_METRICS.columnMaxWidthPx.reading,
    alignSelf: 'center',
    paddingHorizontal: theme.space.s8,
  },
}));
