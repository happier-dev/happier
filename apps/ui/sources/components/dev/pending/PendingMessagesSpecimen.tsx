import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { PendingMessagesTranscriptBlock } from '@/components/sessions/pending/PendingMessagesTranscriptBlock';
import { SessionDeliveryFailureContext, type SessionDeliveryFailureLine } from '@/components/sessions/pending/sessionDeliveryFailureContext';
import { SessionManagedRunContext, type SessionManagedRunPresentation } from '@/components/sessions/pending/ManagedRunTranscriptSurface';
import { presentManagedCreationRun } from '@/components/settings/machines/managed/managedCreationProgressPresentation';
import { ManagedPresetMark } from '@/components/settings/machines/managed/useManagedProvisionerPresentation';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { createReadOnlySessionTranscriptSource } from '@/components/sessions/transcript/source/readOnlySessionTranscriptSource';
import { SessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { t } from '@/text';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { writeSessionExplicitStopV1ToMetadata } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { buildTrustedHostSessionInputAdmissionV1, SESSION_INPUT_REQUEST_META_KEY, SESSION_MESSAGE_PROVENANCE_META_KEY } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { WORKER_UPDATE_META_KIND_V1 } from '@happier-dev/protocol/messages/structured/HappierMetaEnvelope';
import { renderWorkerUpdatePromptBlockV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import type { WorkerUpdateV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import {
  storage,
  useActiveServerAccountScope,
} from '@/sync/domains/state/storage';
import type {
  DiscardedPendingMessage,
  PendingMessage,
  Session,
} from '@/sync/domains/state/storageTypes';

/**
 * `queued`: two waiting messages. `held`: queued behind a withdrawn Machine grant. `stopped`: a person stopped
 * the Session and its message waits (menu: the way forward, then Remove). `notSent`: a message the Session refused
 * (a reset Team model connection). `blocked`: a message the Agent couldn't take now. `behindBlocked`: a message that waits behind one whose delivery is unclear. `firstRefused` / `firstUnknown`: a new Session's first message that wasn't sent,
 * or whose delivery nobody confirmed. `answer`: another Session's answer, waiting for the next turn. `workerReturn` / `workerFailed` / `workerSilent`: a started Session or Workflow came back, with a result, failed, or without one. `approvalResult`: a decided approval's failed result waiting to reach the Agent.
 * `signInNeeded` / `signInNeededTwice`: the Session needs its account signed in again, with the Session's step under the message; `longBlocked`: a long message folded so its step stays in view.
 * `startRefused`: the computer couldn't start the stopped Session for the first message; the next one waits behind it.
 * `collecting`: messages from other Sessions wait two minutes for a resting Session.
 * `run` / `runCopy` / `runFailed` / `wake` / `ready`: the Session's machine run above its queued message
 * (machine-pick-1204 group G), from the creation and wake projections at fixture progress.
 */
export const PENDING_MESSAGES_SCENES = ['queued', 'held', 'stopped', 'notSent', 'blocked', 'behindBlocked', 'signInNeeded', 'signInNeededTwice', 'longBlocked', 'startRefused', 'firstRefused', 'firstUnknown', 'answer', 'workerReturn', 'workerFailed', 'workerSilent', 'approvalResult',
  'collecting', 'run', 'runCopy', 'runFailed', 'wake', 'ready'] as const;
export type PendingMessagesScene = (typeof PENDING_MESSAGES_SCENES)[number];

const SESSION_ID = 'dev-pending-messages';
const PENDING_RUN_SCENES: ReadonlySet<PendingMessagesScene> = new Set(['run', 'runCopy', 'runFailed', 'wake', 'ready']);
const NO_DISCARDED = Object.freeze([]);

function queuedMessage(
  id: string,
  text: string,
  createdAt: number,
): PendingMessage {
  return {
    id,
    localId: id,
    text,
    createdAt,
    updatedAt: createdAt,
    source: 'server_pending',
    pendingDeliveryStatus: 'server_queued',
    rawRecord: {},
  } as PendingMessage;
}

const MESSAGES: readonly PendingMessage[] = [
  queuedMessage(
    'dev-pending-1',
    'Once the migration finishes, run the integration suite and tell me which tests still fail.',
    1,
  ),
  queuedMessage(
    'dev-pending-2',
    'Then draft the release notes for the billing fix.',
    2,
  ),
];

const NOT_SENT: readonly DiscardedPendingMessage[] = [{
  ...queuedMessage('dev-not-sent-1', 'Please make the checkout heading more concise.', 3),
  discardedAt: 4,
  discardedReason: 'team_credential_binding_not_current',
} as DiscardedPendingMessage];

const COLLECTING_FROM = [
  { id: 'dev-collecting-page', title: 'Page', text: 'On a phone the picture comes first now, then the amount.' },
  { id: 'dev-collecting-email', title: 'Email', text: 'The letter is right in every mail program but one. I’m on that one now.' },
  { id: 'dev-collecting-codes', title: 'Codes', text: 'A code has twelve characters, in three groups of four.' },
] as const;
const COLLECTING: readonly PendingMessage[] = COLLECTING_FROM.map((from, index) => ({
  ...queuedMessage(`${from.id}-message`, from.text, 12 + index),
  rawRecord: { meta: { [SESSION_MESSAGE_PROVENANCE_META_KEY]: { v: 1, kind: 'happierSession', sourceSessionId: from.id, via: 'action' } } },
} as PendingMessage));

const ANSWER_ADMISSION = buildTrustedHostSessionInputAdmissionV1('agent');
const ANSWER: readonly PendingMessage[] = [{
  ...queuedMessage('dev-answer', 'Yes, a manager should approve refunds over 500 euros. Say in the rule who stands in when the manager is away.', 9),
  rawRecord: { meta: { [SESSION_MESSAGE_PROVENANCE_META_KEY]: ANSWER_ADMISSION.provenance,
    [SESSION_INPUT_REQUEST_META_KEY]: { ...ANSWER_ADMISSION.request, returnedAnswer: { requestSessionId: 'dev-reviewer',
      requestLocalId: 'dev-question', outcome: 'answer', delivery: 'next_turn', senderSessionId: 'dev-reviewer' } } } },
} as PendingMessage];

const workerReturn = (update: WorkerUpdateV1): readonly PendingMessage[] => [{
  ...queuedMessage(`dev-worker-${update.workerId}`, renderWorkerUpdatePromptBlockV1(update), Date.now() - 60_000),
  rawRecord: { meta: { [SESSION_MESSAGE_PROVENANCE_META_KEY]: ANSWER_ADMISSION.provenance,
    [SESSION_INPUT_REQUEST_META_KEY]: ANSWER_ADMISSION.request,
    happier: { kind: WORKER_UPDATE_META_KIND_V1, payload: update } } },
} as PendingMessage];
const WORKER_RETURNS = {
  workerReturn: { v: 1, workerKind: 'session', workerId: 'delivery-times', ownerState: 'settled', wake: 'finished', headline: 'Delivery times',
    result: 'Orders placed before noon leave the same day.\n\n- **Vienna:** one day\n- **Everywhere else:** two to three days\n\nThe shop page still says five days. I changed nothing there.',
    engine: { agentId: 'claude' }, canInspect: true, transcriptPointer: { kind: 'session', sessionId: 'delivery-times' } },
  workerFailed: { v: 1, workerKind: 'workflow_run', workerId: 'release-check', ownerState: 'failed', wake: 'needs_you', headline: 'Workflow failed',
    result: 'The price list could not be read.', canInspect: true, transcriptPointer: { kind: 'workflow_run', runId: 'release-check' } },
  workerSilent: { v: 1, workerKind: 'workflow_run', workerId: 'nightly-tidy', ownerState: 'succeeded', wake: 'finished', headline: 'Workflow succeeded',
    canInspect: true, transcriptPointer: { kind: 'workflow_run', runId: 'nightly-tidy' } },
} satisfies Record<string, WorkerUpdateV1>;

const APPROVAL_RESULT: readonly PendingMessage[] = [{
  ...queuedMessage('dev-approval-result', JSON.stringify({ actionId: 'machines.list', status: 'executed',
    execution: { executedAtMs: 5, ok: false, errorCode: 'machine_unavailable' } }), 5),
  localId: 'approval-result:dev-approval',
  rawRecord: { meta: { [SESSION_MESSAGE_PROVENANCE_META_KEY]: buildTrustedHostSessionInputAdmissionV1('mcp').provenance } },
} as PendingMessage];

const firstMessage = (pendingLaunch: PendingMessage['pendingLaunch']): readonly PendingMessage[] => [{
  ...queuedMessage('dev-first-message', 'Fix the flaky checkout test and open a PR against main.', 7),
  source: 'local_outbound', sendState: 'failed', pendingLaunch,
}];

const BLOCKED: readonly PendingMessage[] = [{
  ...queuedMessage('dev-blocked', 'Also check the refund flow.', 8),
  pendingDeliveryStatus: 'blocked', pendingDeliveryBlockedReason: 'steering_unavailable',
}];
const BEHIND_BLOCKED: readonly PendingMessage[] = [{
  ...queuedMessage('dev-behind-blocked-1', 'Run the integration suite and tell me which tests still fail.', 8),
  pendingDeliveryStatus: 'blocked', pendingDeliveryBlockedReason: 'delivery_outcome_uncertain',
}, queuedMessage('dev-behind-blocked-2', 'Then draft the release notes for the billing fix.', 9)];
const SIGN_IN_NEEDED: readonly PendingMessage[] = ['Say hello and tell me the date.', 'Then draft the release notes for the billing fix.'].map((text, index) => ({
  ...queuedMessage(`dev-sign-in-needed-${index + 1}`, text, 10 + index),
  pendingDeliveryStatus: 'blocked', pendingDeliveryBlockedReason: 'runtime_config_blocked',
  pendingDeliveryRuntimeIssue: { v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error', code: 'connected_service_credential_reconnect_required', occurredAt: 9 },
} as PendingMessage));
const LONG_BLOCKED: readonly PendingMessage[] = [{
  ...BLOCKED[0]!, text: Array.from({ length: 12 }, (_, index) => `${index + 1}. Check the refund flow for order type ${index + 1}, note what the customer sees, and compare it with the policy page.`).join('\n'),
}];
const START_REFUSED: readonly PendingMessage[] = [{
  ...queuedMessage('dev-start-refused-1', 'Run the integration suite and tell me which tests still fail.', 8),
  pendingDeliveryStatus: 'blocked', pendingDeliveryBlockedReason: 'session_input_target_unavailable',
}, queuedMessage('dev-start-refused-2', 'Then draft the release notes for the billing fix.', 9)];
const STOPPED: readonly PendingMessage[] = MESSAGES.slice(0, 1);
const RUN_MESSAGES: readonly PendingMessage[] = [
  queuedMessage('dev-pending-run', 'Fix the flaky checkout test and open a PR against main.', 6),
];
const RUN_MACHINE = 'vercel-node22-7f3a';
const RUN_OPERATION: ActionOperationSnapshotV1 = {
  version: 1, operationId: 'dev-run', revision: 1, actionId: 'session.spawn_new', state: 'running',
  scope: { accountId: 'dev', machineId: 'dev-controller' }, title: 'Start Session', createdAt: 1, cancellation: 'supported',
};
const RUN_ADDRESS = { serverId: 'dev', machineId: 'dev-controller', operationId: RUN_OPERATION.operationId };
const NO_ACTION = () => {};
/** What the Session's composer hands to the message it refused. */
const SIGN_IN_NEEDED_LINE = (): SessionDeliveryFailureLine => ({ rowId: SIGN_IN_NEEDED[0]!.id,
  text: t('connectedServices.diagnostics.title.connected_service_credential_reconnect_required'),
  detail: t('connectedServices.diagnostics.body.connected_service_credential_reconnect_required'),
  action: { label: t('connectionStatus.summary.signInAgain'), onPress: NO_ACTION } });

/** The Session's run for a scene, built by the same projections the composer line reads. */
function sceneRun(scene: PendingMessagesScene, mark: React.ReactNode): SessionManagedRunPresentation | null {
  const rowId = RUN_MESSAGES[0]!.id;
  if (scene === 'wake') return { kind: 'line', rowId, label: t('managedMachines.creation.starting', { name: 'gpu-box' }),
    startedAtMs: Date.now() - 4_000, busy: false, onCancel: NO_ACTION };
  if (scene === 'ready') return { kind: 'ready', rowId, text: t('managedMachines.creation.readyIn', { name: RUN_MACHINE, time: '0:41' }) };
  const phase = scene === 'runCopy' ? 'project_files_copy' : scene === 'runFailed' ? 'machines.managed.acquire' : 'ssh.installCli';
  const run = presentManagedCreationRun(RUN_MACHINE, { kind: 'session_starting', operationAddress: RUN_ADDRESS,
    operation: { ...RUN_OPERATION, ...(scene === 'runFailed' ? { state: 'failed' as const,
      // Observed on repo-dev's Vercel acquire, 2026-12-04; retain the provider's typed refusal.
      error: { errorCode: 'target_unavailable', error: 'target_unavailable',
        failureCause: { phase: 'machines.managed.acquire', errorClass: 'Error',
          errorCode: 'provider_unavailable', httpStatus: null } } } : {}),
    progress: { kind: 'phase', phase, label: phase } } }, { projectFiles: scene === 'runCopy' });
  if (!run) return null;
  return { kind: 'run', rowId, title: run.title, mark, steps: run.steps, activeStepStartedAtMs: Date.now() - 9_000,
    failure: run.failure, busy: false,
    ...(scene === 'runFailed' ? { onRetry: NO_ACTION, onChooseAnother: NO_ACTION } : { onCancel: NO_ACTION }) };
}

function sceneMessages(scene: PendingMessagesScene): readonly PendingMessage[] {
  if (scene === 'notSent') return [];
  if (scene === 'stopped') return STOPPED;
  if (scene === 'blocked') return BLOCKED;
  if (scene === 'behindBlocked') return BEHIND_BLOCKED;
  if (scene === 'signInNeeded') return SIGN_IN_NEEDED.slice(0, 1);
  if (scene === 'signInNeededTwice') return SIGN_IN_NEEDED;
  if (scene === 'longBlocked') return LONG_BLOCKED;
  if (scene === 'startRefused') return START_REFUSED;
  if (scene === 'answer') return ANSWER;
  if (scene === 'workerReturn' || scene === 'workerFailed' || scene === 'workerSilent') return workerReturn(WORKER_RETURNS[scene]);
  if (scene === 'collecting') return COLLECTING;
  if (scene === 'approvalResult') return APPROVAL_RESULT;
  if (scene === 'firstRefused') return firstMessage({ state: 'failed', draftId: null,
    message: t('session.pendingMessages.admissionRejected.targetUnavailable') });
  if (scene === 'firstUnknown') return firstMessage({ state: 'unresolved' });
  if (PENDING_RUN_SCENES.has(scene)) return RUN_MESSAGES;
  return MESSAGES;
}

/**
 * The stopped Session this queue belongs to, client-local and removed on unmount. `held` carries the
 * withdrawal the access owner publishes when a person's Machine access is withdrawn.
 */
function useSeededSession(
  serverId: string | null,
  scene: PendingMessagesScene,
): boolean {
  const [seeded, setSeeded] = React.useState(false);
  React.useEffect(() => {
    if (!serverId) return;
    const metadata = {
      path: '/Users/dev/harbor-ledger',
      host: 'studio-runner',
      homeDir: '/Users/dev',
      machineId: 'dev-pending-machine',
      ...(scene === 'held'
        ? { lifecycleStateReason: 'machine_access_withdrawn' }
        : {}),
    };
    const session = createSessionFixture({
      id: SESSION_ID,
      serverId,
      active: false,
      metadata: (scene === 'stopped' || scene === 'startRefused'
        ? writeSessionExplicitStopV1ToMetadata(metadata, { v: 1, cause: 'explicit_stop', requestId: 'dev-stop', requestedAtMs: 1 })
        : metadata) as Session['metadata'],
      ...(scene === 'startRefused' ? { activeAt: 1,
        pendingActivationAuthorization: { requestId: START_REFUSED[0]!.id, requestedAt: 2, status: 'failed', failureCode: 'runtime_start_failed' },
        pendingActivationFailureDetails: { reason: 'identity-unavailable' } } as const : {}),
      ...(scene === 'collecting' ? { agentState: { collectUntilMs: Date.now() + 120_000 } } : {}),
    });
    const state = storage.getState();
    const seededSessions = [session, ...(scene === 'collecting' ? COLLECTING_FROM.map((from) => createSessionFixture({ id: from.id, serverId,
      active: false, metadata: { ...metadata, summary: { text: from.title, updatedAt: 1 } } as Session['metadata'] })) : [])];
    // Never replace an existing local entry, even in a dev specimen.
    if (state.sessions[SESSION_ID]) return;
    storage.setState({
      sessions: { ...state.sessions, ...Object.fromEntries(seededSessions.map((entry) => [entry.id, entry])) },
    });
    setSeeded(true);
    return () => {
      setSeeded(false);
      storage.setState((current) => {
        if (current.sessions[SESSION_ID] !== session) return current;
        const sessions = { ...current.sessions };
        for (const entry of seededSessions) if (sessions[entry.id] === entry) delete sessions[entry.id];
        return { sessions };
      });
    };
  }, [serverId, scene]);
  return seeded;
}

/** Dev-only: a Session's queued messages drawn by the real Pending block (`PENDING_MESSAGES_SCENES`). */
export function PendingMessagesSpecimen(
  props: Readonly<{ scene: PendingMessagesScene }>,
) {
  const scope = useActiveServerAccountScope();
  const seeded = useSeededSession(scope?.serverId ?? null, props.scene);
  const mark = React.useMemo(() => <ManagedPresetMark serverId={scope?.serverId ?? ''} size={16}
    preset={{ launch: { provider: { pluginId: 'happier.machine.vercel', localId: 'vercel' }, schemaVersion: 1,
      name: RUN_MACHINE, choices: {} } }} />, [scope?.serverId]);
  const run = React.useMemo(() => sceneRun(props.scene, mark), [props.scene, mark]);
  const refusal = React.useMemo(() => props.scene.startsWith('signInNeeded') ? SIGN_IN_NEEDED_LINE() : null, [props.scene]);
  const source = React.useMemo(() => createReadOnlySessionTranscriptSource({ sessionId: SESSION_ID, serverId: scope?.serverId ?? null,
    messages: [], agentState: null, metadata: null, reducerState: null }), [scope?.serverId]);
  if (!scope || !seeded) return null;
  return (
    <View style={styles.page} testID="dev-pending-messages">
      <View style={styles.column}>
        <SessionTranscriptSourceProvider source={source}>
        <SessionManagedRunContext.Provider value={run}>
        <SessionDeliveryFailureContext.Provider value={refusal}>
          <PendingMessagesTranscriptBlock
            sessionId={SESSION_ID}
            serverId={scope.serverId}
            pendingMessages={sceneMessages(props.scene)}
            discardedMessages={props.scene === 'notSent' ? NOT_SENT : NO_DISCARDED}
          />
        </SessionDeliveryFailureContext.Provider>
        </SessionManagedRunContext.Provider>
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
    // Vertical only: the block brings the transcript's own queue gutter, as it does in a Session.
    paddingVertical: theme.space.s16,
  },
  column: {
    width: '100%',
    maxWidth: PAGE_LIST_METRICS.columnMaxWidthPx.reading,
    alignSelf: 'center',
  },
}));
