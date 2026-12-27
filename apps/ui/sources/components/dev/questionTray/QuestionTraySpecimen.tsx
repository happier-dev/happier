import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { AgentStateSchema } from '@happier-dev/session-core/state';

import { AgentInput } from '@/components/sessions/agentInput/AgentInput';
import { AgentInputPermissionRequests } from '@/components/sessions/agentInput/components/AgentInputPermissionRequests';
import { SessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { createReadOnlySessionTranscriptSource } from '@/components/sessions/transcript/source/readOnlySessionTranscriptSource';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import type { PendingPermissionRequest } from '@/utils/sessions/sessionUtils';

const SESSION_ID = 'dev-question-tray';
const NO_PERMISSIONS = Object.freeze([]);
const NO_LOCATIONS = new Map<string, null>();
const noop = () => {};
const noSuggestions = async () => [];
const answerNowhere = async () => {};
const NO_KINDS = Object.freeze([]);

export const QUESTION_TRAY_SCENES = ['recommended', 'note', 'set', 'waiting', 'asleep', 'asleepStays'] as const;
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
  waiting: {
    'dev-question-install': question('dev-turn-1', {}, INSTALL),
  },
  asleep: {
    'dev-question-install': question('dev-turn-1', {}, INSTALL),
  },
  asleepStays: {
    'dev-question-install': question('dev-turn-1', {}, INSTALL),
  },
  set: {
    'dev-question-install': question(
      'dev-turn-1',
      { recommendation: 'Internal track' },
      INSTALL,
    ),
    'dev-question-device': question('dev-turn-2', {}, DEVICE),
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

/**
 * Dev-only: the composer's question tray drawn by the real tray, prompt card and question form. `recommended` marks the
 * choice the agent recommends, `note` shows a recommendation that names no choice, `set` is two waiting questions sent
 * with one Send, `waiting` an answer the Home keeps until the computer is on, `asleep` and `asleepStays` an open question whose
 * computer sleeps and is or isn't woken by the answer. It docks on the real composer, or stands alone in a fixed room. Narrow windows page the tray as a phone
 * does. Answers go nowhere.
 */
export function QuestionTraySpecimen(
  props: Readonly<{
    scene: QuestionTrayScene;
    roomPx: number | null;
    /** Where answers go; by default nowhere, so a sent question stays waiting. */
    answerUserAction?: () => Promise<void>;
  }>,
) {
  const [draft, setDraft] = React.useState('');
  const requests = SCENES[props.scene];
  const { answerUserAction } = props;
  const source = React.useMemo(
    () => ({
      ...createReadOnlySessionTranscriptSource({
        sessionId: SESSION_ID,
        messages: [],
        agentState: AgentStateSchema.parse({ requests }),
        metadata: null,
        reducerState: null,
        interaction: { canSendMessages: true, canApprovePermissions: true },
        actions: {
          respondToPermission: async () => {},
          answerUserAction: answerUserAction ?? answerNowhere,
          abort: async () => {},
          submitMessage: async () => {},
        },
      }),
      useWaitingAnswer: () => props.scene === 'waiting' ? WAITING_ANSWER : null,
      useSleepingComputer: (enabled: boolean) => !enabled ? null : props.scene === 'asleep' ? ASLEEP
        : props.scene === 'asleepStays' ? ASLEEP_STAYS : null,
    }),
    [requests, answerUserAction, props.scene],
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
            <AgentInput
              sessionId={SESSION_ID}
              value={draft}
              onChangeText={setDraft}
              onSend={noop}
              placeholder="Message the agent…"
              autocompleteKinds={NO_KINDS}
              autocompleteSuggestions={noSuggestions}
              messageHistory="none"
              voiceAffordance="none"
              engineControls="none"
              permissionRequests={NO_PERMISSIONS}
              questionRequests={questionRequests}
              canApprovePermissions
            />
          ) : (
            <AgentInputPermissionRequests
              sessionId={SESSION_ID}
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
