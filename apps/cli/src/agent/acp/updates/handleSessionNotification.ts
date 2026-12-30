import type { SessionNotification } from '@agentclientprotocol/sdk/unstable';
import { isDeepStrictEqual } from 'node:util';
import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';

import type { AgentMessage } from '@/agent/core/AgentMessage';
import type { TransportHandler } from '@/agent/transport';
import { logger } from '@/ui/logger';
import { buildTokenCountAgentMessageFromUsageObservation } from '@/usage/legacy/legacyUsageTransport';
import type { AcpReplayCapture } from '../history/acpReplayCapture';
import type {
  HandlerContext,
  SessionUpdate,
} from '../sessionUpdateHandlers';
import {
  handleAgentMessageChunk,
  handleAgentThoughtChunk,
  handleAvailableCommandsUpdate,
  handleCurrentModeUpdate,
  handleLegacyMessageChunk,
  handlePlanUpdate,
  handleThinkingUpdate,
  handleToolCall,
  handleToolCallUpdate,
  handleUserMessageChunk,
} from '../sessionUpdateHandlers';
import type {
  SessionConfigOption,
  SessionModeState,
  SessionModelState,
} from '../sessionSettings/sessionSettingsState';
import {
  normalizeSessionConfigOptions,
} from '../sessionSettings/sessionSettingsState';
import {
  buildAcpSessionUpdateUsageObservation,
  buildAcpUsageUpdateObservation,
} from '../usage/buildAcpUsageObservation';
import {
  buildStructuredAgentMessageChunkMirrorSet,
  shouldSkipLegacyMessageChunkMirror,
} from './legacyMessageChunkMirrorDedup';
import { extractThinkingText, resolvePlanEntries } from './events';
import { extractTextFromContentBlock } from './content';
import type { AcpNativeChildUpdateContext } from './types';

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export function readAcpSessionUpdateCandidates(notification: SessionNotification): readonly unknown[] {
  const raw = asRecord(notification);
  const update = raw?.update;
  if (Array.isArray(update)) return update;
  if (update !== undefined) return [update];
  return Array.isArray(raw?.updates) ? raw.updates : [];
}

export function isPromptTurnSessionUpdate(value: unknown): boolean {
  const update = asRecord(value);
  if (!update) return false;
  const type = update.sessionUpdate;
  if (
    type === 'user_message_chunk'
    || type === 'agent_message_chunk'
    || type === 'agent_thought_chunk'
    || type === 'tool_call'
    || type === 'tool_call_update'
    || type === 'plan'
  ) return true;
  const legacyText = asRecord(update.messageChunk)?.textDelta;
  return (typeof legacyText === 'string' && legacyText.length > 0)
    || resolvePlanEntries(update) !== null
    || extractThinkingText(update.thinking) !== null;
}

export async function handleAcpSessionNotification(params: Readonly<{
  notification: SessionNotification;
  agentName: string;
  transport: TransportHandler;
  replayCapture: AcpReplayCapture | null;
  sessionUpdateShapeLogger?: Readonly<{ log?: (shape: string, payload: unknown) => void }> | null;
  waitingForResponse: boolean;
  onResponseTrafficObserved: (observedPromptTurnEffect: boolean) => void;
  onAssistantMessageObserved: (nativeMessageId: string | null) => void;
  observeAssistantHistory?: boolean;
  readMessageLaunchToolCallId?: (update: unknown) => string | null;
  nativeChildUpdates?: ReadonlyMap<unknown, AcpNativeChildUpdateContext>;
  prepareToolUpdate?: (
    update: SessionUpdate,
    context: Readonly<{ toolCallCountSincePrompt: number; nativeChild?: AcpNativeChildUpdateContext }>,
  ) => Promise<SessionUpdate | null>;
  createHandlerContext: () => HandlerContext;
  setToolCallCountSincePrompt: (count: number) => void;
  getToolCallCountSincePrompt?: () => number;
  emit: (message: AgentMessage) => void;
  /** The model the provider's records say ran, for usage reports that name none. */
  readExecutedModelId?: () => string | null;
  sessionModeState: SessionModeState | null;
  disableSessionModeUpdates?: boolean;
  observeRestrictedSessionMode?: (modeId: string) => void;
  setSessionModeState: (state: SessionModeState) => void;
  sessionModelState: SessionModelState | null;
  setSessionModelState: (state: SessionModelState | null) => void;
  projectModelId?: (input: Readonly<{
    modelId: string;
    modelState: Readonly<SessionModelState> | null;
  }>) => string;
  deriveSessionModelState?: (
    configOptions: ReadonlyArray<SessionConfigOption>,
  ) => SessionModelState | null | undefined;
  sessionConfigOptionsState: ReadonlyArray<SessionConfigOption> | null;
  setSessionConfigOptionsState: (state: ReadonlyArray<SessionConfigOption>) => void;
}>): Promise<void> {
  const updateCandidates = readAcpSessionUpdateCandidates(params.notification);
  let sessionModeState = params.sessionModeState;
  let sessionModelState = params.sessionModelState;
  let sessionConfigOptionsState = params.sessionConfigOptionsState;

  if (updateCandidates.length === 0) {
    logger.debug('[AcpBackend] Received session update without update field:', params.notification);
    return;
  }

  if (params.waitingForResponse) {
    const children = params.nativeChildUpdates;
    const currentUpdates = children ? updateCandidates.filter(update => {
      const child = children.get(update);
      return !child?.retained && !child?.distinctSession;
    }) : updateCandidates;
    if (currentUpdates.length > 0) params.onResponseTrafficObserved(currentUpdates.some(isPromptTurnSessionUpdate));
  }

  const handleOneUpdate = (rawUpdate: SessionUpdate, nativeChild?: AcpNativeChildUpdateContext): void => {
    const rawSessionUpdateType = typeof rawUpdate.sessionUpdate === 'string'
      ? rawUpdate.sessionUpdate
      : undefined;
    const update = rawSessionUpdateType === 'tool_call' || rawSessionUpdateType === 'tool_call_update'
      ? params.transport.sanitizeToolUpdateContent?.(rawUpdate) ?? rawUpdate
      : rawUpdate;
    const sessionUpdateType = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : undefined;
    params.sessionUpdateShapeLogger?.log?.(
      `inbound:${params.agentName}:${sessionUpdateType ?? 'unknown'}`,
      update,
    );
    const childLaunch = sessionUpdateType === 'agent_message_chunk' || sessionUpdateType === 'agent_thought_chunk'
      ? nativeChild?.launchToolCallId ?? readNonBlankOpaqueIdentifier(params.readMessageLaunchToolCallId?.(update))
      : null;
    if (!childLaunch && (
      sessionUpdateType === 'agent_message_chunk'
      || (update.messageChunk && typeof update.messageChunk.textDelta === 'string' && update.messageChunk.textDelta.length > 0)
    )) {
      params.onAssistantMessageObserved(readNonBlankOpaqueIdentifier(update.messageId));
    }

    if (params.replayCapture) {
      try {
        params.replayCapture.handleUpdate(update as SessionUpdate, params.transport);
      } catch (error) {
        logger.debug('[AcpBackend] Replay capture failed (non-fatal)', { error });
      }

      const suppress =
        sessionUpdateType === 'user_message_chunk'
        || sessionUpdateType === 'agent_message_chunk'
        || sessionUpdateType === 'agent_thought_chunk'
        || sessionUpdateType === 'tool_call'
        || sessionUpdateType === 'tool_call_update'
        || sessionUpdateType === 'plan';
      if (suppress) {
        return;
      }
    }

    if (childLaunch) {
      const text = extractTextFromContentBlock(update.content);
      if (text) params.emit({
        type: 'native-subagent-chunk',
        launchToolCallId: childLaunch,
        channel: sessionUpdateType === 'agent_message_chunk' ? 'assistant' : 'reasoning',
        text,
      });
      return;
    }

    if (sessionUpdateType !== 'agent_message_chunk') {
      logger.debug(`[AcpBackend] Received session update: ${sessionUpdateType}`, JSON.stringify({
        sessionUpdate: sessionUpdateType,
        toolCallId: update.toolCallId,
        status: update.status,
        kind: update.kind,
        hasContent: !!update.content,
        hasLocations: !!update.locations,
      }, null, 2));
    }

    if (
      (sessionUpdateType === 'tool_call_update' || sessionUpdateType === 'tool_call') &&
      (update.status === 'completed' || update.status === 'failed' || update.status === 'cancelled')
    ) {
      params.transport.logTerminalToolUpdate?.(update, {
        sessionUpdateType,
      });
    }

    if (sessionUpdateType === 'session_info_update') {
      params.emit({ type: 'event', name: 'session_info_update', payload: update });
      return;
    }

    const ctx = params.createHandlerContext();
    if (nativeChild?.retained && nativeChild.turnId && nativeChild.launchToolCallId
      && (sessionUpdateType === 'tool_call' || sessionUpdateType === 'tool_call_update')) {
      ctx.toolCalls.handleRawUpdate(update, nativeChild.turnId, ctx.emit);
      return;
    }

    if (sessionUpdateType === 'agent_message_chunk') {
      if (params.observeAssistantHistory) {
        params.emit({ type: 'event', name: 'agent_message_chunk_history', payload: update });
      }
      handleAgentMessageChunk(update, ctx);
      return;
    }

    if (sessionUpdateType === 'user_message_chunk') {
      handleUserMessageChunk(update, ctx);
      return;
    }

    if (sessionUpdateType === 'tool_call_update') {
      const result = handleToolCallUpdate(update, ctx);
      if (result.toolCallCountSincePrompt !== undefined) {
        params.setToolCallCountSincePrompt(result.toolCallCountSincePrompt);
      }
      return;
    }

    if (sessionUpdateType === 'agent_thought_chunk') {
      handleAgentThoughtChunk(update, ctx);
      return;
    }

    if (sessionUpdateType === 'tool_call') {
      const result = handleToolCall(update, ctx);
      if (result.toolCallCountSincePrompt !== undefined) {
        params.setToolCallCountSincePrompt(result.toolCallCountSincePrompt);
      }
      return;
    }

    if (sessionUpdateType === 'available_commands_update') {
      handleAvailableCommandsUpdate(update, ctx);
      return;
    }

    if (sessionUpdateType === 'current_mode_update') {
      const modeId = typeof update.currentModeId === 'string' ? update.currentModeId : null;
      if (params.observeRestrictedSessionMode) {
        if (modeId) params.observeRestrictedSessionMode(modeId);
        return;
      }
      if (params.disableSessionModeUpdates) return;
      if (modeId && modeId === sessionModeState?.currentModeId) return;
      if (modeId && sessionModeState) {
        sessionModeState = {
          ...sessionModeState,
          currentModeId: modeId,
        };
        params.setSessionModeState(sessionModeState);
      }
      handleCurrentModeUpdate(update, ctx);
      return;
    }

    if (sessionUpdateType === 'current_model_update') {
      const modelId =
        typeof (update as { currentModelId?: unknown }).currentModelId === 'string'
          ? (update as { currentModelId: string }).currentModelId
          : (typeof (update as { currentModel?: unknown }).currentModel === 'string'
            ? (update as { currentModel: string }).currentModel
            : null);
      const projectedModelId = modelId
        ? params.projectModelId?.({ modelId, modelState: sessionModelState }) ?? modelId
        : null;
      if (projectedModelId && projectedModelId === sessionModelState?.currentModelId
        && sessionModelState.currentModelEvidence !== 'request_ack') return;
      if (projectedModelId && sessionModelState) {
        const { currentModelEvidence: _previousEvidence, ...catalog } = sessionModelState;
        sessionModelState = { ...catalog, currentModelId: projectedModelId };
        params.setSessionModelState(sessionModelState);
      }
      params.emit({
        type: 'event',
        name: 'current_model_update',
        payload: { currentModelId: projectedModelId ?? '' },
      });
      return;
    }

    if (sessionUpdateType === 'config_option_update') {
      const configOptionsCandidate = (update as { configOptions?: unknown }).configOptions;
      const configOptionsRaw = Array.isArray(configOptionsCandidate) ? configOptionsCandidate : null;
      if (configOptionsRaw) {
        const next = normalizeSessionConfigOptions(
          configOptionsRaw,
          params.disableSessionModeUpdates || params.observeRestrictedSessionMode !== undefined,
          params.observeRestrictedSessionMode,
        );
        const projectedModelState = params.deriveSessionModelState?.(next);
        if (projectedModelState !== undefined && !isDeepStrictEqual(sessionModelState, projectedModelState)) {
          sessionModelState = projectedModelState;
          params.setSessionModelState(projectedModelState);
          params.emit({ type: 'event', name: 'session_models_state', payload: projectedModelState });
        }
        if (!isDeepStrictEqual(sessionConfigOptionsState, next)) {
          sessionConfigOptionsState = next;
          params.setSessionConfigOptionsState(next);
          params.emit({ type: 'event', name: 'config_options_update', payload: { configOptions: next } });
        }
      }
      return;
    }

    if (sessionUpdateType === 'plan') {
      handlePlanUpdate(update, ctx);
      return;
    }

    if (sessionUpdateType === 'usage_update') {
      const observation = buildAcpUsageUpdateObservation({
        provider: params.agentName,
        update,
        readExecutedModelId: params.readExecutedModelId,
      });
      const telemetry = observation ? buildTokenCountAgentMessageFromUsageObservation(observation) : null;
      if (telemetry) {
        // Only explicit delta keys identify inferences; cumulative/default report keys identify streams.
        const observationId = observation?.scope === 'turn_delta' ? readNonBlankOpaqueIdentifier(update.key) : null;
        params.emit({ ...telemetry, ...(observationId ? { observationId } : {}) });
      }
      return;
    }

    const usageCandidate = (update as { usage?: unknown }).usage;
    const usageObservation = usageCandidate
      ? buildAcpSessionUpdateUsageObservation({
          provider: params.agentName,
          usage: usageCandidate,
        })
      : null;
    const usageTelemetry = usageObservation ? buildTokenCountAgentMessageFromUsageObservation(usageObservation) : null;
    if (usageTelemetry) {
      params.emit(usageTelemetry);
    }

    handleLegacyMessageChunk(update, ctx);
    handlePlanUpdate(update, ctx);
    handleThinkingUpdate(update, ctx);

    const updateTypeStr = sessionUpdateType as string;
    const handledTypes = [
      'agent_message_chunk',
      'user_message_chunk',
      'tool_call_update',
      'agent_thought_chunk',
      'tool_call',
      'available_commands_update',
      'current_mode_update',
      'current_model_update',
      'config_option_update',
      'plan',
      'usage_update',
    ];
    if (
      updateTypeStr
      && !handledTypes.includes(updateTypeStr)
      && !update.messageChunk
      && !update.plan
      && !update.thinking
      && !update.availableCommands
      && !update.currentModeId
      && !update.entries
    ) {
      logger.debug(
        `[AcpBackend] Unhandled session update type: ${updateTypeStr}`,
        JSON.stringify({
          keys: Object.keys(update as unknown as Record<string, unknown>).slice(0, 50),
        }, null, 2),
      );
    }
  };

  const normalizedUpdates: SessionUpdate[] = [];
  for (const candidate of updateCandidates) {
    const update = (asRecord(candidate) ?? {}) as SessionUpdate;
    if (Object.keys(update).length === 0) continue;
    normalizedUpdates.push(update);
  }

  const mirroredStructuredChunkTexts = buildStructuredAgentMessageChunkMirrorSet(normalizedUpdates);

  for (const update of normalizedUpdates) {
    if (shouldSkipLegacyMessageChunkMirror(update, mirroredStructuredChunkTexts)) {
      continue;
    }
    const sessionUpdateType = typeof update.sessionUpdate === 'string'
      ? update.sessionUpdate
      : undefined;
    const nativeChild = params.nativeChildUpdates?.get(update);
    const prepared = params.prepareToolUpdate
      && (sessionUpdateType === 'tool_call' || sessionUpdateType === 'tool_call_update')
      ? await params.prepareToolUpdate(update, {
          toolCallCountSincePrompt: (params.getToolCallCountSincePrompt?.() ?? 0) + 1,
          nativeChild,
        })
      : update;
    if (prepared === null) continue;
    handleOneUpdate(prepared, nativeChild);
  }
}
