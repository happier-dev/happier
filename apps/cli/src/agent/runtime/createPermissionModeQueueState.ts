import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { Metadata, PermissionMode } from '@/api/types';
import { createTurnRequester, type TurnRequester } from '@/agent/runtime/session/turn/turnRequester';
import { applySessionMessageChoicesToMetadata, type SessionMessageChoices } from '@happier-dev/agents/session/state/metadataWriters';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { createManualCompactionQueue, type ManualCompactionQueue } from './queueSpecialCommands';
import { hashObject } from '@/utils/deterministicJson';
import { registerPermissionModeMessageQueueBinding, type InFlightSteerController } from '@/agent/runtime/permissions/bindModeQueue';
import {
  createUnsettledReplaySeedRetirement,
  type UnsettledReplaySeedRetirement,
} from '@/agent/runtime/replaySeed/unsettledReplaySeedRetirement';
import { resolveAppendSystemPromptQueueKeyValue } from '@/agent/runtime/permissions/appendSystemPrompt';
import { requiresReadOnlyPlanWorkspace, resolvePermissionIntentFromMetadataSnapshot } from '@/agent/runtime/permissions/modeFromMetadata';
import {
  combinePermissionModeQueuedPrompts,
  appendNextTurnContextToQueuedPrompt,
  isNextTurnContextQueuedPrompt,
  canRetainCollectedSessionMessage,
  type PermissionModeQueuedPromptMode,
  type PermissionModeQueuedPrompt,
} from '@/agent/runtime/permissions/queuedPrompt';

export function createPermissionModeQueueState(opts: {
  session: ApiSessionClient;
  agentTargetKey: string;
  /** Names the Agent whose Plan may need a read-only turn. */
  agentId?: string;
  initialPermissionMode: PermissionMode;
  inFlightSteer?: InFlightSteerController | null;
  readManualCompactionAvailable?: () => boolean;
  onPersonInput?: (localId?: string | null) => void;
  holdReturnedAnswer?: () => boolean;
  onReturnedAnswerHeld?: Parameters<typeof registerPermissionModeMessageQueueBinding>[0]['onReturnedAnswerHeld'];
  holdFollowDelivery?: Parameters<typeof registerPermissionModeMessageQueueBinding>[0]['holdFollowDelivery'];
  /**
   * Optional: provide a stable key used to batch messages and detect "effective" mode changes.
   *
   * This is useful when multiple permission modes map to the same backend configuration for a provider,
   * so toggling between them should not force a runtime restart.
   */
  resolvePermissionModeQueueKey?: (permissionMode: PermissionMode) => string;
}): {
  messageQueue: MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>;
  manualCompaction: ManualCompactionQueue<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>;
  rebindSession: (session: ApiSessionClient) => void;
  getCurrentPermissionMode: () => PermissionMode | undefined;
  setCurrentPermissionMode: (mode: PermissionMode | undefined) => void;
  getCurrentPermissionModeUpdatedAt: () => number;
  setCurrentPermissionModeUpdatedAt: (updatedAt: number) => void;
  /** The Session's metadata; without the owner facts, with the Mode and options its person's messages carried. */
  readConfigurationMetadata: (session: Pick<ApiSessionClient, 'getMetadataSnapshot' | 'hasOwnerMetadataAuthority'>) => Metadata | null;
  /**
   * Session-scoped hold for an accepted replay seed whose metadata retirement has not
   * succeeded. Shared by the prompt loop's queue admission and this binding's in-flight
   * steer admission; both retry the same idempotent settler at their admission boundaries
   * and admit no provider input until it succeeds.
   */
  replaySeedRetirement: UnsettledReplaySeedRetirement;
  turnRequester: TurnRequester;
} {
  const resolveQueueKey = opts.resolvePermissionModeQueueKey;
  const isStandaloneCommand = (text: string): boolean =>
    opts.inFlightSteer?.isProviderNativeCommand?.(text) === true
    || opts.inFlightSteer?.isLocallyAnsweredCommand?.(text) === true;
  const messageQueue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
    (mode) =>
      hashObject({
        permissionMode: resolveQueueKey ? resolveQueueKey(mode.permissionMode) : mode.permissionMode,
        appendSystemPrompt: resolveAppendSystemPromptQueueKeyValue(mode),
        modelSelection: mode.modelSelection ?? null,
        callerInputConstraints: mode.callerInputConstraints ?? null,
        suppressUserEcho: mode.suppressUserEcho === true,
        providerPromptAlreadyResolved: mode.providerPromptAlreadyResolved === true,
        causalPermissionAuthority: mode.causalPermissionAuthority ?? null,
        actionRequestAttributionV1: mode.actionRequestAttributionV1 ?? null,
        admittedUsageLimitRecoveryPreference: mode.admittedUsageLimitRecoveryPreference ?? null,
        discussionAddressing: mode.discussionAddressing ?? null,
        inputContextBlock: mode.inputContextBlock ?? '',
        inputProvenance: mode.inputProvenance ?? null,
        returnedAnswer: mode.returnedAnswer ?? null,
      }),
    {
      batcher: (messages) => combinePermissionModeQueuedPrompts(messages),
      isContextOnly: isNextTurnContextQueuedPrompt,
      withContext: appendNextTurnContextToQueuedPrompt,
      canRetainCollectionContext: (current, next, chain) => canRetainCollectedSessionMessage(current, next, chain)
        && !isStandaloneCommand(current.message.text) && !isStandaloneCommand(next.message.text),
      preserveOnClear: prompt => prompt.pendingSessionMessageCollection === true,
    },
  );

  const currentPermissionIntent = resolvePermissionIntentFromMetadataSnapshot({ metadata: opts.session.getMetadataSnapshot() });
  let currentPermissionMode: PermissionMode | undefined = currentPermissionIntent?.intent ?? opts.initialPermissionMode;
  let currentPermissionModeUpdatedAt = currentPermissionIntent?.updatedAt ?? 0;

  let messageChoices: SessionMessageChoices = {};

  let configurationSession = opts.session;
  // The message can bring the choice before this computer's copy of the Session has it.
  const planNeedsReadOnlyTurn = (): boolean => {
    const metadata = configurationSession.getMetadataSnapshot();
    return opts.agentId !== undefined && metadata !== null
      && requiresReadOnlyPlanWorkspace(opts.agentId, applySessionMessageChoicesToMetadata(metadata, messageChoices));
  };

  const replaySeedRetirement = createUnsettledReplaySeedRetirement();
  const manualCompaction = createManualCompactionQueue({
    queue: messageQueue,
    readText: (message: PermissionModeQueuedPrompt) => message.text,
    isAvailable: () => opts.readManualCompactionAvailable?.() === true,
  });

  const turnRequester = createTurnRequester(opts.session, opts.onPersonInput);
  const binding = registerPermissionModeMessageQueueBinding({
    session: opts.session,
    agentTargetKey: opts.agentTargetKey,
    queue: messageQueue,
    manualCompaction,
    getCurrentPermissionMode: () => currentPermissionMode,
    getCurrentPermissionModeUpdatedAt: () => currentPermissionModeUpdatedAt,
    setCurrentPermissionMode: (mode) => {
      currentPermissionMode = mode;
    },
    onSessionChoices: (choices) => { messageChoices = applySessionMessageChoicesToMetadata(messageChoices, choices); },
    planNeedsReadOnlyTurn,
    inFlightSteer: opts.inFlightSteer ?? null,
    turnRequester,
    holdReturnedAnswer: opts.holdReturnedAnswer,
    onReturnedAnswerHeld: opts.onReturnedAnswerHeld,
    holdFollowDelivery: opts.holdFollowDelivery,
    replaySeedRetirement,
  });

  return {
    messageQueue,
    manualCompaction,
    rebindSession: (session) => {
      configurationSession = session;
      turnRequester.bindSession(session);
      binding.bindSession(session);
    },
    getCurrentPermissionMode: () => currentPermissionMode,
    setCurrentPermissionMode: (mode) => {
      currentPermissionMode = mode;
    },
    getCurrentPermissionModeUpdatedAt: () => currentPermissionModeUpdatedAt,
    setCurrentPermissionModeUpdatedAt: (updatedAt) => {
      currentPermissionModeUpdatedAt = updatedAt;
    },
    readConfigurationMetadata: (session) => {
      const metadata = session.getMetadataSnapshot();
      return !metadata || session.hasOwnerMetadataAuthority() ? metadata
        : applySessionMessageChoicesToMetadata(metadata, messageChoices);
    },
    replaySeedRetirement,
    turnRequester,
  };
}
