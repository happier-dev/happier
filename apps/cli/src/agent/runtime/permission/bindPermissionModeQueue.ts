import type { AgentState, Metadata, PermissionMode, UserMessage } from '@/api/types';

import { pushMessageToQueueWithSpecialCommands, type SpecialCommandQueue } from '@/agent/runtime/queueSpecialCommands';
import { resolveAppendSystemPromptModeOverride } from '@/agent/runtime/permission/appendSystemPromptField';
import { resolveProviderPromptForDispatch } from '@/agent/runtime/prompt/resolveProviderPromptForDispatch';
import type { StructuredInputCatalogReaders } from '@/agent/runtime/prompt/resolveStructuredInputProviderContext';
import { createProviderPromptAcceptanceSettlement } from '@/agent/runtime/prompt/createProviderPromptAcceptanceSettlement';
import {
  ProviderPromptSubmissionRejectedBeforeEffectError,
  ProviderPromptSubmissionUnconfirmedError,
} from '@/agent/runtime/providerPromptSubmission';
import { isNonSteerablePromptPayload } from '@/cli/parsers/specialCommands';

import { resolvePermissionModeUpdatedAtFromMessage } from './permissionModeCanonical';
import { resolvePermissionModeForQueueingUserMessage } from './permissionModeFromUserMessage';
import { updateAgentStateBestEffort, updateMetadataBestEffort } from '@/api/session/sessionWritesBestEffort';
import type { PermissionModeQueuedPrompt } from '@/agent/runtime/permission/permissionModeQueuedPrompt';
import type { PendingProviderAction } from '@/agent/runtime/modeMessageQueue';
import { readNonBlankOpaqueIdentifier } from '@/utils/opaqueIdentifiers';
import type { SessionUserMessageDeliveryInfo } from '@/api/session/sessionClientPort';
import type { PendingQueueDeliveryBlockedReason } from '@/api/session/pendingQueueV2Transport';
import { logger } from '@/ui/logger';
import { isConditionalPendingSteerClaim } from '@happier-dev/protocol';

/**
 * Config change carried by a steered message that the backend must own BEFORE the text joins the
 * active turn (lane Q). Today this is the permission mode only; new members must stay optional so
 * existing capability implementations keep compiling.
 */
export type SteerConfigDelta = Readonly<{
  permissionMode: PermissionMode;
}>;

/**
 * Outcome of an in-flight config-delta application (lane Q):
 * - `applied`: the backend verified the config is effective for the running turn.
 * - `scheduled_in_turn`: the backend owns the delta and will apply it at the next safe point
 *   DURING the current turn (still before/independent of the steered text's effect window).
 * - `unsupported` / `failed`: the backend cannot own the delta mid-turn — the message must take
 *   the legacy queue path (config applies when the queue drains at turn end).
 */
export type InFlightConfigApplyOutcome = Readonly<
  | { status: 'applied' }
  | { status: 'scheduled_in_turn' }
  | { status: 'unsupported'; reason?: string | undefined }
  | { status: 'failed'; reason?: string | undefined }
>;

export type InFlightSteerController = StructuredInputCatalogReaders & Readonly<{
  /**
   * Whether the runtime is currently processing a turn (i.e. can accept steer input).
   */
  isTurnInFlight: () => boolean;
  /**
   * Whether the runtime/backend combination supports steering input into an active turn.
   */
  supportsInFlightSteer: () => boolean;
  /**
   * Optional: whether steering into the active turn is safe right now (e.g. false before the
   * initial prompt is dispatched or while waiting on a permission/question prompt).
   */
  canSteerPrompt?: (() => boolean) | undefined;
  /**
   * Optional: opaque identity token of the currently steerable turn instance.
   */
  getActiveTurnToken?: (() => unknown) | undefined;
  /**
   * Optional: opaque identity token of the turn on whose behalf an active-turn drain claimed input.
   */
  getClaimedSteerTurnToken?: (() => unknown) | undefined;
  isProviderNativeCommand?: (text: string) => boolean | Promise<boolean>;
  /**
   * Optional: whether provider-native slash commands may be steered in-flight (defaults to true).
   * Backends whose native command endpoint cannot safely correlate or settle mid-turn (e.g.
   * OpenCode V2 `/command`) return false so commands wait for the turn boundary without bouncing.
   */
  supportsNativeCommandInFlightSteer?: (() => boolean) | undefined;
  /** Text the prompt loop answers itself (e.g. the agent's own sign-in commands); it is never steered. */
  isLocallyAnsweredCommand?: (text: string) => boolean;
  /**
   * Send additional user text to the in-flight turn.
   *
   * This should NOT abort the current turn.
   */
  steerText: (
    text: string,
    options?: InFlightSteerPromptOptions,
    callbacks?: Readonly<{ onProviderPromptAccepted?: () => void }>,
  ) => Promise<void>;
  /** Cancel the active provider turn before executing an `interrupt_and_send` Pending action. */
  cancelActiveTurn?: ((opts?: Readonly<{ expectedTurnToken?: unknown }>) => Promise<void>) | undefined;
  /**
   * OPTIONAL capability (lane Q): apply a config delta to the RUNNING turn so a config-carrying
   * message can still steer. Backends that cannot own mid-turn config changes (e.g. Codex —
   * turn-boundary protocol) simply do not implement this; their messages keep the queue path.
   */
  applyConfigDeltaInFlight?: ((delta: SteerConfigDelta) => Promise<InFlightConfigApplyOutcome>) | undefined;
}>;

export type InFlightSteerDeliveryIdentity = Readonly<{
  localId?: string | null;
  localIds?: readonly string[];
  userMessageSeq?: number | null;
  userMessageSeqs?: readonly number[];
}>;

export type InFlightSteerPromptOptions = InFlightSteerDeliveryIdentity & Readonly<{
  metadata?: unknown;
  expectedTurnToken?: unknown;
  allowNativeCommandSteer?: boolean;
}>;

export function registerPermissionModeMessageQueueBinding(opts: {
  session: PermissionModeQueueSessionBinding;
  queue: SpecialCommandQueue<{ permissionMode: PermissionMode; appendSystemPrompt?: string | null }, PermissionModeQueuedPrompt>;
  getCurrentPermissionMode: () => PermissionMode | undefined;
  setCurrentPermissionMode: (mode: PermissionMode | undefined) => void;
  acceptPermissionMode?: (mode: PermissionMode) => boolean;
  inFlightSteer?: InFlightSteerController | null;
}): { bindSession: (session: PermissionModeQueueSessionBinding) => void } {
  let steerSequence: Promise<void> = Promise.resolve();
  const steerReplaySeedRetirement = createProviderPromptAcceptanceSettlement();
  let didReplaySeedBootstrapForSteer = false;
  let currentSession = opts.session;
  let bindingGeneration = 0;

  const isCurrentBinding = (session: PermissionModeQueueSessionBinding, generation: number): boolean =>
    currentSession === session && bindingGeneration === generation;

  const handleMessage = (
    session: PermissionModeQueueSessionBinding,
    message: UserMessage,
    deliveryInfo?: SessionUserMessageDeliveryInfo,
  ): void | Promise<void> => {
    const messageBindingGeneration = bindingGeneration;
    if (!isCurrentBinding(session, messageBindingGeneration)) {
      return;
    }

    const previousPermissionMode = opts.getCurrentPermissionMode();
    const resolvedMode = resolvePermissionModeForQueueingUserMessage({
      currentPermissionMode: previousPermissionMode,
      messagePermissionModeRaw: message.meta?.permissionMode,
      acceptPermissionMode: opts.acceptPermissionMode,
      updateMetadata: (updater) => {
        if (!isCurrentBinding(session, messageBindingGeneration)) return;
        updateMetadataBestEffort(
          session,
          (current) => (isCurrentBinding(session, messageBindingGeneration) ? updater(current) : current),
          '[permissionMode]',
          'permission_mode_from_user_message',
        );
      },
      nowMs: () => resolvePermissionModeUpdatedAtFromMessage(message),
    });

    opts.setCurrentPermissionMode(resolvedMode.currentPermissionMode);

    const text = message.content.text;
    const didChangePermissionMode = previousPermissionMode !== resolvedMode.currentPermissionMode;
    const deliveryIdentity = resolveInFlightSteerDeliveryIdentity(session, message, deliveryInfo);

    // In-flight steer is only valid when:
    // - the runtime is currently processing a turn,
    // - steering is supported,
    // - the message is not a control command like /clear or /compact,
    // - and the message either does NOT alter permission mode, or the backend exposes the
    //   `applyConfigDeltaInFlight` capability (lane Q) so it can own the mode change mid-turn.
    //   Without the capability, mode changes keep the queue path (handled by the main loop).
    const steer = opts.inFlightSteer;
    const pushToQueue = (pendingProviderAction?: PendingProviderAction) => {
      if (!isCurrentBinding(session, messageBindingGeneration)) return;
      pushMessageToQueueWithSpecialCommands({
        queue: opts.queue,
        message: { text, localId: deliveryIdentity.localId },
        providerPromptMeta: message.meta,
        text,
        mode: {
          permissionMode: resolvedMode.queuePermissionMode,
          ...resolveAppendSystemPromptModeOverride(message.meta),
        },
        ...deliveryIdentity.queueOptions,
        ...(pendingProviderAction ? { pendingProviderAction } : {}),
      });
    };
    const pushToQueueBestEffort = (pendingProviderAction?: PendingProviderAction) => {
      try {
        pushToQueue(pendingProviderAction);
      } catch (error) {
        logger.infoFile('[permissionMode] Failed to queue non-interrupting provider input', {
          error, localId: deliveryIdentity.localId,
        });
      }
    };
    const blockPendingDelivery = async (
      reason: PendingQueueDeliveryBlockedReason,
      providerEffect?: 'none',
    ) => {
      if (!isCurrentBinding(session, messageBindingGeneration)) return;
      await session.blockPendingMessageDelivery?.({
        localIds: deliveryIdentity.queueOptions.userMessageLocalIds,
        reason,
        ...(providerEffect ? { providerEffect } : {}),
      });
    };
    const claimedProviderAction = deliveryInfo?.pendingProviderAction;

    if (claimedProviderAction === 'send') {
      pushToQueueBestEffort('send');
      return;
    }

    if (claimedProviderAction === 'interrupt_and_send') {
      const claimedInterruptTurnToken = steer?.getClaimedSteerTurnToken?.();
      steerSequence = steerSequence.then(async () => {
        if (!isCurrentBinding(session, messageBindingGeneration)) return;
        try {
          if (claimedInterruptTurnToken !== undefined && steer?.getActiveTurnToken) {
            const activeTurnToken = steer.getActiveTurnToken();
            if (activeTurnToken === null) {
              // The targeted turn already ended and no successor turn is active; enqueue directly
              // without issuing a spurious cancel.
              pushToQueueBestEffort('send');
              return;
            }
            if (claimedInterruptTurnToken === null || activeTurnToken !== claimedInterruptTurnToken) {
              // A different successor turn is now active; settle pre-effect without cancelling it.
              await blockPendingDelivery('provider_rejected_before_acceptance');
              return;
            }
          }
          if (!steer?.cancelActiveTurn) {
            throw new Error('active-turn cancellation is unavailable');
          }
          if (claimedInterruptTurnToken !== undefined) {
            await steer.cancelActiveTurn({ expectedTurnToken: claimedInterruptTurnToken });
          } else {
            await steer.cancelActiveTurn();
          }
          if (!isCurrentBinding(session, messageBindingGeneration)) return;
          pushToQueueBestEffort('send');
        } catch {
          if (!isCurrentBinding(session, messageBindingGeneration)) return;
          await blockPendingDelivery('provider_rejected_before_acceptance');
        }
      });
      return steerSequence;
    }

    const isClaimedSteer = claimedProviderAction === 'steer';
    const claimedSteerTurnToken = isClaimedSteer ? steer?.getClaimedSteerTurnToken?.() : undefined;
    const turnTokenMatchesActive = () => {
      if (claimedSteerTurnToken === undefined || !steer?.getActiveTurnToken) return true;
      const activeTurnToken = steer.getActiveTurnToken();
      return claimedSteerTurnToken !== null && activeTurnToken !== null && activeTurnToken === claimedSteerTurnToken;
    };
    const queueUnavailableSteer = async () => {
      if (isConditionalPendingSteerClaim({
        requestedAction: deliveryInfo?.pendingRequestedAction,
        providerAction: claimedProviderAction,
      })) {
        await blockPendingDelivery('steering_unavailable', 'none');
      } else {
        pushToQueueBestEffort(isClaimedSteer ? 'send' : undefined);
      }
    };
    const canSteerNow = () => Boolean(
      steer
      && (steer.canSteerPrompt ? steer.canSteerPrompt() : (steer.supportsInFlightSteer() && steer.isTurnInFlight()))
      && turnTokenMatchesActive()
      && !isNonSteerablePromptPayload(text)
      && steer.isLocallyAnsweredCommand?.(text) !== true
      && (!didChangePermissionMode || typeof steer.applyConfigDeltaInFlight === 'function'),
    );

    if (isClaimedSteer && !canSteerNow()) {
      steerSequence = steerSequence.then(queueUnavailableSteer);
      return steerSequence;
    }
    if (
      steer && canSteerNow()
    ) {
      const applyConfigDelta = didChangePermissionMode ? steer.applyConfigDeltaInFlight : undefined;
      steerSequence = steerSequence.then(async () => {
        if (!isCurrentBinding(session, messageBindingGeneration)) return;
        let dispatchTurnToken: unknown = claimedSteerTurnToken !== undefined
          ? claimedSteerTurnToken
          : steer.getActiveTurnToken?.();
        if (!canSteerNow()) {
          await queueUnavailableSteer();
          return;
        }
        let cachedProviderNativeCommand: boolean | undefined;
        if (steer.supportsNativeCommandInFlightSteer?.() === false && typeof steer.isProviderNativeCommand === 'function') {
          try {
            cachedProviderNativeCommand = await steer.isProviderNativeCommand(text) === true;
          } catch {
            // Could not verify native command classification before any provider effect; defer to turn boundary
            // without falsely marking the session steer window as unsafe.
            if (!isCurrentBinding(session, messageBindingGeneration)) return;
            await queueUnavailableSteer();
            return;
          }
          if (!isCurrentBinding(session, messageBindingGeneration)) return;
          if (cachedProviderNativeCommand) {
            await queueUnavailableSteer();
            return;
          }
          if (!canSteerNow()) {
            await queueUnavailableSteer();
            return;
          }
        }
        if (applyConfigDelta) {
          let configOutcome: InFlightConfigApplyOutcome;
          try {
            if (!isCurrentBinding(session, messageBindingGeneration)) return;
            configOutcome = await applyConfigDelta({ permissionMode: resolvedMode.queuePermissionMode });
          } catch {
            configOutcome = { status: 'failed', reason: 'config_apply_threw' };
          }
          if (!isCurrentBinding(session, messageBindingGeneration)) return;
          if (configOutcome.status !== 'applied' && configOutcome.status !== 'scheduled_in_turn') {
            // The backend cannot own the config mid-turn: legacy queue path (the mode applies when
            // the queue drains). Not a bounce — the steer was never accepted — so no corrective
            // unsafe_window publish (the UI already routes known-refused payloads honestly).
            await queueUnavailableSteer();
            return;
          }
        }
        let didInvokeSteerText = false;
        try {
          if (!isCurrentBinding(session, messageBindingGeneration)) return;
          await steerReplaySeedRetirement.drain();
          if (!isCurrentBinding(session, messageBindingGeneration)) return;
          let providerText = text;
          let providerMetadata: unknown = message.meta;
          let settleReplaySeedOnProviderAcceptance: (() => Promise<unknown>) | null = null;
          if (typeof session.getMetadataSnapshot === 'function') {
            if (!isCurrentBinding(session, messageBindingGeneration)) return;
            const providerNativeCommand = cachedProviderNativeCommand !== undefined
              ? cachedProviderNativeCommand
              : await steer.isProviderNativeCommand?.(text) === true;
            if (!isCurrentBinding(session, messageBindingGeneration)) return;
            // Send and steer share finalization and live catalog resolution. Provider
            // adapters project the resolved metadata according to their native contract.
            const seedResolution = await resolveProviderPromptForDispatch({
              session: {
                getMetadataSnapshot: () =>
                  isCurrentBinding(session, messageBindingGeneration) ? session.getMetadataSnapshot?.() : {},
                // Resolution is generation-guarded above and below. This writer is retained
                // only by the exact provider-acceptance settlement, which must still retire
                // the seed on its original Session after the queue binding moves elsewhere.
                updateMetadata: (updater) => session.updateMetadata(updater),
                ...(typeof session.refreshSessionSnapshotFromServerBestEffort === 'function'
                  ? {
                      refreshSessionSnapshotFromServerBestEffort: (refreshOpts?: {
                        reason: 'connect' | 'waitForMetadataUpdate';
                      }) => {
                        if (!isCurrentBinding(session, messageBindingGeneration)) return Promise.resolve();
                        return session.refreshSessionSnapshotFromServerBestEffort?.(refreshOpts) ?? Promise.resolve();
                      },
                    }
                  : {}),
              },
              userText: text,
              allowSeed: !providerNativeCommand,
              localId: deliveryIdentity.localId,
              nowMs: Date.now(),
              refreshMetadataBeforeRead: !didReplaySeedBootstrapForSteer,
              ...(message.meta ? { meta: message.meta } : {}),
              catalogs: steer,
            });
            if (!isCurrentBinding(session, messageBindingGeneration)) return;
            didReplaySeedBootstrapForSteer = true;
            providerText = seedResolution.providerPrompt;
            providerMetadata = seedResolution.meta;
            if (seedResolution.seedApplied) {
              settleReplaySeedOnProviderAcceptance = seedResolution.settleReplaySeedOnProviderAcceptance;
            }
          }

          if (!isCurrentBinding(session, messageBindingGeneration)) return;
          if (!canSteerNow()) {
            await queueUnavailableSteer();
            return;
          }
          steerReplaySeedRetirement.register(
            deliveryIdentity.localId,
            settleReplaySeedOnProviderAcceptance,
          );
          const acceptedLocalId = deliveryIdentity.localId;
          const onProviderPromptAccepted = settleReplaySeedOnProviderAcceptance
            ? acceptedLocalId
              ? () => steerReplaySeedRetirement.confirmProviderAccepted([acceptedLocalId])
              : steerReplaySeedRetirement.createPromptLocalAcceptanceCallback(
                  settleReplaySeedOnProviderAcceptance,
                )
            : null;
          const baseSteerOptions = {
            ...(deliveryIdentity.steerOptions ?? {}),
            ...(providerMetadata && typeof providerMetadata === 'object' && Object.keys(providerMetadata).length > 0
              ? { metadata: providerMetadata }
              : {}),
            ...(claimedSteerTurnToken !== undefined ? { expectedTurnToken: claimedSteerTurnToken } : {}),
            ...(steer.supportsNativeCommandInFlightSteer?.() === false ? { allowNativeCommandSteer: false } : {}),
          };
          const steerOptions = Object.keys(baseSteerOptions).length > 0 ? baseSteerOptions : undefined;
          if (claimedSteerTurnToken === undefined) {
            // Refresh to the turn that `steerText` actually targets if an unclaimed steer crossed
            // a turn boundary during preparation, while keeping the pre-prep token for prep errors.
            dispatchTurnToken = steer.getActiveTurnToken?.();
          }
          didInvokeSteerText = true;
          if (steerOptions === undefined) {
            if (onProviderPromptAccepted) {
              await steer.steerText(providerText, undefined, { onProviderPromptAccepted });
            } else {
              await steer.steerText(providerText);
            }
          } else if (onProviderPromptAccepted) {
            await steer.steerText(
              providerText,
              steerOptions,
              { onProviderPromptAccepted },
            );
          } else {
            await steer.steerText(providerText, steerOptions);
          }
          // Exact runtimes confirm before returning and are drained here. A runtime that returns
          // at transport custody confirms later. Each callback closes over its own settler so a
          // late ACK cannot retire context for a newer steer; the next serialized steer drains any
          // settlement that has begun before it reads replaySeedV1 again.
          if (onProviderPromptAccepted) {
            await steerReplaySeedRetirement.drain();
          }
          if (!isCurrentBinding(session, messageBindingGeneration)) return;
          return;
        } catch (error) {
          if (!isCurrentBinding(session, messageBindingGeneration)) return;
          if (error instanceof ProviderPromptSubmissionUnconfirmedError) {
            logger.infoFile('[permissionMode] In-flight provider input delivery outcome is uncertain', { error, localId: deliveryIdentity.localId });
            if (isClaimedSteer && !error.reportedToOutcomeObserver) {
              await blockPendingDelivery('delivery_outcome_uncertain');
            }
            return;
          }
          const isPreEffectRejection = !didInvokeSteerText || error instanceof ProviderPromptSubmissionRejectedBeforeEffectError;
          const bounceTurnTokenMatchesActive = () => {
            if (dispatchTurnToken === undefined || !steer.getActiveTurnToken) return true;
            const activeTurnToken = steer.getActiveTurnToken();
            return dispatchTurnToken !== null && activeTurnToken !== null && activeTurnToken === dispatchTurnToken;
          };
          const canPublishBounceForThisTurn = () => (
            isCurrentBinding(session, messageBindingGeneration) && bounceTurnTokenMatchesActive()
          );
          if (isClaimedSteer) {
            logger.infoFile('[permissionMode] In-flight provider input was rejected', { error, localId: deliveryIdentity.localId });
            await blockPendingDelivery('steering_unavailable', isPreEffectRejection ? 'none' : undefined);
            if (!canPublishBounceForThisTurn()) return;
            publishSteerBounceUnavailable(session, canPublishBounceForThisTurn);
            return;
          }
          logger.infoFile('[permissionMode] In-flight provider input returned to the queue', { error, localId: deliveryIdentity.localId });
          pushToQueueBestEffort();
          if (!canPublishBounceForThisTurn()) return;
          // Lane P (O-design Seam A corrective): a steer the runner accepted just BOUNCED to the
          // queue — tell the UI the window is unsafe so the demotion is not silent.
          publishSteerBounceUnavailable(session, canPublishBounceForThisTurn);
        }
      });
      return steerSequence;
    }

    if (!isCurrentBinding(session, messageBindingGeneration)) return;
    pushToQueue();
  };

  const bindSession = (session: PermissionModeQueueSessionBinding) => {
    bindingGeneration += 1;
    currentSession = session;
    session.onUserMessage((message, deliveryInfo) => handleMessage(session, message, deliveryInfo));
  };

  bindSession(opts.session);

  return { bindSession };
}

function publishSteerBounceUnavailable(
  session: PermissionModeQueueSessionBinding,
  shouldPublish?: () => boolean,
): void {
  const updateAgentState = session.updateAgentState;
  if (typeof updateAgentState !== 'function') return;
  updateAgentStateBestEffort(
    { updateAgentState: updateAgentState.bind(session) },
    (current) => {
      if (shouldPublish && !shouldPublish()) {
        return current;
      }
      return {
        ...current,
        capabilities: {
          ...(current.capabilities && typeof current.capabilities === 'object' ? current.capabilities : {}),
          inFlightSteerAvailable: false,
          inFlightSteerUnavailableReason: 'unsafe_window',
          inFlightSteerStateAt: Date.now(),
        },
      };
    },
    '[permissionMode]',
    'in_flight_steer_bounce',
  );
}

type PermissionModeQueueSessionBinding = {
  onUserMessage: (handler: (message: UserMessage, info?: SessionUserMessageDeliveryInfo) => void | Promise<void>) => void;
  updateMetadata: (updater: (current: Metadata) => Metadata) => Promise<void> | void;
  updateAgentState?: (updater: (current: AgentState) => AgentState) => Promise<void> | void;
  getCommittedUserMessageSeq?: (localId: string) => number | null;
  getMetadataSnapshot?: () => unknown;
  refreshSessionSnapshotFromServerBestEffort?: (opts?: { reason: 'connect' | 'waitForMetadataUpdate' }) => Promise<void>;
  blockPendingMessageDelivery?: (params: Readonly<{
    localIds: readonly string[] | null | undefined;
    reason: PendingQueueDeliveryBlockedReason;
    providerEffect?: 'none';
  }>) => Promise<boolean>;
};

function resolveInFlightSteerDeliveryIdentity(
  session: PermissionModeQueueSessionBinding,
  message: UserMessage,
  deliveryInfo?: SessionUserMessageDeliveryInfo,
): Readonly<{
  localId: string | null;
  userMessageSeq: number | null;
  queueOptions: {
    userMessageSeq: number | null;
    userMessageLocalId: string | null;
    userMessageLocalIds: readonly string[] | null;
    providerAcceptancePending?: boolean;
    pendingProviderAction?: PendingProviderAction;
    pendingRequestedAction?: import('@happier-dev/protocol').PendingRequestedActionV1;
  };
  steerOptions: InFlightSteerDeliveryIdentity | undefined;
}> {
  const localId = normalizeDeliveryLocalId(message.localId);
  const localIds = localId === null ? [] : [localId];
  const userMessageSeq = localId === null || typeof session.getCommittedUserMessageSeq !== 'function'
    ? null
    : normalizeDeliverySeq(session.getCommittedUserMessageSeq(localId));
  const userMessageSeqs = userMessageSeq === null ? [] : [userMessageSeq];
  const hasSteerIdentity = localIds.length > 0 || userMessageSeqs.length > 0;

  return {
    localId,
    userMessageSeq,
    queueOptions: {
      userMessageSeq,
      userMessageLocalId: localId,
      userMessageLocalIds: localIds.length === 0 ? null : localIds,
      ...(deliveryInfo?.providerAcceptancePending === true ? { providerAcceptancePending: true } : {}),
      ...(deliveryInfo?.pendingProviderAction ? { pendingProviderAction: deliveryInfo.pendingProviderAction } : {}),
      ...(deliveryInfo?.pendingRequestedAction ? { pendingRequestedAction: deliveryInfo.pendingRequestedAction } : {}),
    },
    steerOptions: hasSteerIdentity
      ? {
          ...(localId === null ? {} : { localId, localIds }),
          ...(userMessageSeq === null ? {} : { userMessageSeq, userMessageSeqs }),
        }
      : undefined,
  };
}

function normalizeDeliveryLocalId(value: unknown): string | null {
  return readNonBlankOpaqueIdentifier(value);
}

function normalizeDeliverySeq(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}
