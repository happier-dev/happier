import * as React from 'react';
import { KeptAnswerPage, specimenCall } from '@/components/dev/keptAnswer/KeptAnswerPage';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type {
  NativePermissionChoiceAvailabilityV1,
  NativePermissionChoicesV1,
} from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';

import { SessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { createReadOnlySessionTranscriptSource } from '@/components/sessions/transcript/source/readOnlySessionTranscriptSource';
import { PermissionPromptCard } from '@/components/tools/shell/permissions/PermissionPromptCard';
import { AgentInput } from '@/components/sessions/agentInput/AgentInput';
import { PermissionComposerPlacementContext, type MountedPermissionComposer } from '@/components/sessions/composer/sessionPermissionComposer';
import { t } from '@/text';
import { PermissionAnswerOutcomeStatus } from '@/components/tools/shell/presentation/ToolOutcomeStatus';
import type { PendingPermissionRequest } from '@/utils/sessions/sessionUtils';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import type { Session } from '@/sync/domains/state/storageTypes';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage, useActiveServerAccountScope } from '@/sync/domains/state/storage';

export type NativeApprovalSpecimenState =
  | 'two'
  | 'four'
  | 'six'
  | 'long'
  | 'shared'
  | 'child'
  | 'push'
  | 'script'
  | 'scriptUntold'
  | 'waiting'
  | 'waitingOffline'
  | 'taken'
  | 'refused'
  | 'asleep'
  | 'asleepStays'
  | 'answered';

/** `card`: the card alone, as the Inbox and transcript draw it. `composer`: the real composer with the request in its tray. */
export type NativeApprovalSpecimenSurface = 'card' | 'composer';

const SESSION_ID = 'dev-native-approvals';
const once = (id: string, label: string) => ({
  id,
  label,
  decision: 'approved' as const,
  scope: 'once' as const,
  response: { approved: true },
});
const session = (id: string, label: string, rulePreview?: string) => ({
  id,
  label,
  decision: 'approved_for_session' as const,
  scope: 'session' as const,
  ...(rulePreview ? { rulePreview } : {}),
  response: { approved: true },
});
const always = (id: string, label: string, rulePreview?: string) => ({
  id,
  label,
  decision: 'approved' as const,
  scope: 'localPersistent' as const,
  ...(rulePreview ? { rulePreview } : {}),
  response: { approved: true },
});
const reject = (id: string, label: string, rulePreview?: string) => ({
  id,
  label,
  decision: 'denied' as const,
  scope: 'once' as const,
  ...(rulePreview ? { rulePreview } : {}),
  response: { approved: false },
});

const EDIT = {
  tool: 'Edit',
  arguments: {
    file_path: 'src/billing/webhooks.ts',
    old_string: 'await db.payments.insert(event)',
    new_string:
      'await db.payments.upsert(event, { onConflict: "stripe_event_id" })',
  },
};
// Several commands in one call, as an agent sends them when it finishes a piece of work.
const SCRIPT = `sed -i 's|<meta charset="utf-8">|&<meta name="viewport" content="width=device-width, initial-scale=1">|' index.html sale.html
sed -i 's|<a href="index.html">|<a href="index.html" aria-current="page">|' index.html
printf '%s\\n' 'nav a[aria-current="page"]{font-weight:bold;text-decoration:none}' >> style.css
git diff; cat style.css`;
const SCRIPT_CHOICES = [once('once', 'Allow once'), reject('reject', 'Deny'), { ...reject('stop', 'Stop'), decision: 'abort' as const }];

const OFFERS: Readonly<
  Record<
    Exclude<NativeApprovalSpecimenState, 'answered'>,
    Readonly<{
      request: typeof EDIT;
      choices: NativePermissionChoicesV1['choices'];
      availability?: NativePermissionChoiceAvailabilityV1[];
      origin?: NativePermissionChoicesV1['origin'];
    }>
  >
> = {
  two: {
    request: EDIT,
    // The refusal accepts feedback, as an agent's "No, and say what to do instead" does (D21).
    choices: [once('once', 'Allow once'), { ...reject('reject', 'Reject'), allowsFeedback: true }],
  },
  four: {
    request: EDIT,
    choices: [
      once('once', 'Allow once'),
      session('session', 'Allow edits this session'),
      always('always', 'Always allow edits'),
      reject('reject', 'Reject'),
    ],
  },
  six: {
    request: {
      tool: 'WebFetch',
      arguments: {
        url: 'https://docs.stripe.com/webhooks/best-practices',
        prompt: 'Check how Stripe retries and orders events',
      },
    } as unknown as typeof EDIT,
    choices: [
      once('once', 'Allow once'),
      session('session', 'Allow docs.stripe.com for this session'),
      always('always', 'Always allow docs.stripe.com'),
      always(
        'readonly',
        'Always allow read-only fetches',
        'Any page, read only',
      ),
      reject('reject', 'Reject'),
      {
        ...reject(
          'stop',
          'Reject and stop this turn',
          'Stops and waits for you',
        ),
        decision: 'abort' as const,
      },
    ],
  },
  long: {
    request: {
      tool: 'Bash',
      arguments: { command: 'pnpm test --filter @harbor/billing' },
    } as unknown as typeof EDIT,
    choices: [
      session(
        'session',
        'Allow, and let the agent run any pnpm script in harbor-ledger for this session',
      ),
      once('once', 'Allow this command once'),
      reject('reject', 'Reject'),
    ],
  },
  shared: {
    request: EDIT,
    choices: [
      once('once', 'Allow once'),
      session('session', 'Allow edits this session'),
      always('always', 'Always allow edits'),
      reject('reject', 'Reject'),
    ],
    availability: [
      { choiceId: 'always', allowed: false, reason: 'owner_required' },
    ],
  },
  // A force push with the provider's three lasting grants, a refusal that takes feedback and Stop (the composer lab's request).
  push: {
    request: {
      tool: 'Bash',
      arguments: { command: 'git push --force-with-lease origin feat/composer-drafts' },
    } as unknown as typeof EDIT,
    choices: [
      once('once', 'Yes'),
      always('tool', "Don't ask again for this tool", 'Every Bash call in this Session'),
      always('subcommand', "Don't ask again for this subcommand", 'git push with any arguments'),
      session('matching', 'Allow any matching command this session', 'Any git command until the Session ends'),
      { ...reject('reject', 'No, and provide feedback'), allowsFeedback: true },
      { ...reject('stop', 'Stop'), decision: 'abort' as const },
    ],
  },
  script: {
    request: { tool: 'Bash', arguments: { command: SCRIPT,
      description: 'Apply the headline and three accessibility fixes, then show the changes' } } as unknown as typeof EDIT,
    choices: SCRIPT_CHOICES,
  },
  scriptUntold: {
    request: { tool: 'Bash', arguments: { command: SCRIPT } } as unknown as typeof EDIT,
    choices: SCRIPT_CHOICES,
  },
  // Answered while the Session's computer was off: the Home keeps the answer.
  waiting: {
    request: EDIT,
    choices: [
      once('once', 'Allow once'),
      session('session', 'Allow edits this session'),
      reject('reject', 'Reject'),
    ],
  },
  // A while later: the Session reads as inactive, and its calls keep their answers.
  waitingOffline: {
    request: EDIT,
    choices: [
      once('once', 'Allow once'),
      session('session', 'Allow edits this session'),
      reject('reject', 'Reject'),
    ],
  },
  // The same answer once the agent has it, and once the agent did not accept it.
  taken: {
    request: EDIT,
    choices: [
      once('once', 'Allow once'),
      session('session', 'Allow edits this session'),
      reject('reject', 'Reject'),
    ],
  },
  refused: {
    request: EDIT,
    choices: [
      once('once', 'Allow once'),
      session('session', 'Allow edits this session'),
      reject('reject', 'Reject'),
    ],
  },
  // Open while the Session's computer sleeps: the answer wakes it, or waits until it is on.
  asleep: {
    request: EDIT,
    choices: [once('once', 'Allow once'), reject('reject', 'Reject')],
  },
  asleepStays: {
    request: EDIT,
    choices: [once('once', 'Allow once'), reject('reject', 'Reject')],
  },
  child: {
    request: EDIT,
    origin: { sessionId: 'dev-child-session', subagentId: 'schema-reviewer' },
    choices: [
      once('once', 'Allow once'),
      session('session', 'Allow edits this session'),
      reject('reject', 'Reject'),
    ],
  },
};

function buildRequest(
  state: Exclude<NativeApprovalSpecimenState, 'answered'>,
): PendingPermissionRequest {
  const offer = OFFERS[state];
  return {
    id: `dev-${state}`,
    turnId: 'dev-turn',
    tool: offer.request.tool,
    kind: 'permission',
    arguments: offer.request.arguments,
    createdAt: Date.UTC(2026, 10, 9, 13, 30),
    nativeChoices: {
      requirementId: `dev-${state}`,
      source: 'dev',
      ...(offer.origin ? { origin: offer.origin } : {}),
      choices: offer.choices,
    },
    ...(offer.availability
      ? { nativeChoiceAvailability: offer.availability }
      : {}),
  };
}

const ASLEEP = Object.freeze({ wakesOnAnswer: true });
const ASLEEP_STAYS = Object.freeze({ wakesOnAnswer: false });
const WAITING_ANSWER = {
  id: 'dev-waiting',
  turnId: 'dev-turn',
  nativeChoice: { requirementId: 'dev-waiting', choiceId: 'session' },
};

const WAITING_IDS = Object.freeze([WAITING_ANSWER.id]);
const APPROVED_ANSWER = { turnId: 'dev-turn', approved: true };
const OFFLINE_CALLS = [
  specimenCall({ id: 'dev-plan', tool: 'ExitPlanMode', input: { plan: 'Move the ledger import to its own job, then delete the old one.' },
    permission: { id: 'dev-plan', status: 'pending', kind: 'user_action', turnId: 'dev-turn' } }),
  specimenCall({ id: 'dev-confirmation', tool: 'Happier Action confirmation',
    input: { actionId: 'session.title.set', preview: { summary: 'Rename this session to Ledger import' }, sessionId: SESSION_ID, turnId: 'dev-turn' },
    permission: { id: 'dev-confirmation', status: 'pending', kind: 'user_action', source: 'happier_action', turnId: 'dev-turn' } }),
];
const NO_IDS: readonly string[] = Object.freeze([]);

const ANSWERED = [
  {
    choiceId: 'once',
    status: 'approved' as const,
    choices: OFFERS.four.choices,
  },
  {
    choiceId: 'always',
    status: 'approved' as const,
    choices: OFFERS.six.choices,
  },
  {
    choiceId: 'reject',
    status: 'denied' as const,
    choices: OFFERS.four.choices,
  },
];

/**
 * The asking Session, client-local and removed on unmount, so the real card names who asks and where
 * ("Codex · nl2") exactly as it does in a live Session. It never becomes a server Session.
 */
function useSeededAskingSession(serverId: string, claude: boolean): boolean {
  const [seeded, setSeeded] = React.useState(false);
  React.useEffect(() => {
    const session = createSessionFixture({
      id: SESSION_ID,
      serverId,
      active: true,
      metadata: {
        path: '/Users/dev/harbor-ledger',
        host: claude ? 'dev-box-2' : 'nl2',
        homeDir: '/Users/dev',
        machineId: 'dev-native-approvals',
        flavor: claude ? 'claude' : 'codex',
      } as Session['metadata'],
    });
    const state = storage.getState();
    // Never replace an existing local entry, even in a dev specimen.
    if (state.sessions[SESSION_ID]) return;
    storage.setState({ sessions: { ...state.sessions, [SESSION_ID]: session } });
    setSeeded(true);
    return () => {
      storage.setState((current) => {
        if (current.sessions[SESSION_ID] !== session) return current;
        const sessions = { ...current.sessions };
        delete sessions[SESSION_ID];
        return { sessions };
      });
    };
  }, [claude, serverId]);
  return seeded;
}

/** Dev-only: the native-choice approval card and its answered line, credential-free for side-by-side lab QA. */
export function NativeApprovalSpecimen(
  props: Readonly<{ state: NativeApprovalSpecimenState; surface?: NativeApprovalSpecimenSurface }>,
) {
  const accountScope = useActiveServerAccountScope();
  const serverId = accountScope?.serverId ?? getActiveServerSnapshot().serverId;
  useSeededAskingSession(serverId, props.state === 'push');
  const { state } = props;
  // The call's own row beside the composer, for the states an answer the Home keeps goes through.
  const calls = React.useMemo(() => {
    if (state !== 'waiting' && state !== 'waitingOffline' && state !== 'taken' && state !== 'refused') return [];
    const { id, turnId, tool, arguments: input, nativeChoices } = buildRequest(state);
    return [specimenCall({ id, tool, input, permission: { id, status: state === 'taken' ? 'approved' : 'pending', kind: 'permission', turnId, nativeChoices,
      ...(state === 'taken' ? { nativeChoice: { requirementId: id, choiceId: 'session' } } : {}) } }), ...(state === 'waitingOffline' ? OFFLINE_CALLS : [])];
  }, [state]);
  const source = React.useMemo(
    () => ({
      ...createReadOnlySessionTranscriptSource({
        sessionId: SESSION_ID,
        serverId,
        messages: calls,
        agentState: null,
        metadata: null,
        reducerState: null,
        interaction: state === 'waitingOffline'
          ? { canSendMessages: true, canApprovePermissions: true, machineOffline: true }
          : { canSendMessages: true, canApprovePermissions: true },
        actions: {
          respondToPermission: () =>
            new Promise((resolve) => setTimeout(resolve, 1200)),
          answerUserAction: async () => {},
          abort: async () => {},
          submitMessage: async () => {},
        },
      }),
      useWaitingAnswer: (request: Readonly<{ id: string }> | null) => !request ? null
        : state === 'waitingOffline' && request.id !== 'dev-waitingOffline' ? { ...APPROVED_ANSWER, id: request.id }
        : state === 'waiting' || state === 'waitingOffline' ? WAITING_ANSWER : null,
      useWaitingAnswerIds: () => props.state === 'waiting' ? WAITING_IDS : NO_IDS,
      useSleepingComputer: (enabled: boolean) => !enabled ? null : props.state === 'asleep' ? ASLEEP
        : props.state === 'asleepStays' ? ASLEEP_STAYS : null,
    }),
    [calls, serverId, state, props.state],
  );
  // In the composer the tray reads as a Session's own (the answers still go nowhere).
  const composerSource = React.useMemo(() => ({ ...source, kind: 'app' as const }), [source]);
  if (props.state === 'answered') {
    return (
      <View style={styles.answered}>
        {ANSWERED.map((answer) => (
          <PermissionAnswerOutcomeStatus
            key={answer.choiceId}
            permission={{
              id: `dev-answer-${answer.choiceId}`,
              status: answer.status,
              date: Date.UTC(2026, 10, 9, 13, 32),
              nativeChoices: {
                requirementId: 'dev',
                source: 'dev',
                choices: answer.choices,
              },
              nativeChoice: { requirementId: 'dev', choiceId: answer.choiceId },
            }}
          />
        ))}
      </View>
    );
  }
  if (props.surface === 'composer') {
    return (
      <SessionTranscriptSourceProvider source={composerSource}>
        <KeptAnswerPage calls={calls} refusedId={state === 'refused' ? calls[0]?.id : null}>
          <SpecimenComposer request={state === 'taken' || state === 'waitingOffline' ? null : buildRequest(props.state)} />
        </KeptAnswerPage>
      </SessionTranscriptSourceProvider>
    );
  }
  return (
    <SessionTranscriptSourceProvider source={source}>
      <PermissionPromptCard
        key={props.state}
        request={buildRequest(props.state)}
        location={null}
        metadata={null}
        sessionId={SESSION_ID}
        serverId={serverId}
        canApprovePermissions
      />
    </SessionTranscriptSourceProvider>
  );
}

const noSuggestions = async () => [];
const noop = () => {};

// The composer's placement as a Session provides it (an empty draft): feedback is written in the composer.
const MOUNTED_COMPOSER: MountedPermissionComposer = {
  kind: 'mounted',
  sessionId: SESSION_ID,
  targets: [],
  textSource: { subscribe: () => noop },
  readRedirectDraftPresent: () => false,
  attachmentState: 'ready',
  uploadingAttachmentCount: 0,
  recoveringDelivery: false,
  redirect: noop,
};

/** The real composer with the request waiting in its attention tray, as a Session shows it. */
function SpecimenComposer(props: Readonly<{ request: PendingPermissionRequest | null }>) {
  const [value, setValue] = React.useState('');
  const requests = React.useMemo(() => props.request ? [props.request] : [], [props.request]);
  return (
    <PermissionComposerPlacementContext.Provider value={MOUNTED_COMPOSER}>
    <AgentInput
      value={value}
      onChangeText={setValue}
      placeholder={t('session.inputPlaceholder')}
      autocompleteKinds={[]}
      autocompleteSuggestions={noSuggestions}
      agentType="claude"
      onAgentClick={noop}
      permissionMode="default"
      onPermissionModeChange={noop}
      machineName="dev-box-2"
      messageHistory="none"
      sessionId={SESSION_ID}
      permissionRequests={requests}
      canApprovePermissions
      onSend={noop}
    />
    </PermissionComposerPlacementContext.Provider>
  );
}

const styles = StyleSheet.create((theme) => ({
  answered: {
    alignItems: 'flex-start',
    gap: theme.space.s12,
  },
}));
