import { randomUUID } from 'node:crypto';

import type { AgentMessage } from '@/agent';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { StreamedTranscriptWriter } from '@/api/session/streamedTranscriptWriter';
import {
  handleAcpModelOutputDelta,
  handleAcpStatusRunning,
} from '@/agent/acp/bridge/acpCommonHandlers';
import { createAcpAgentMessageForwarder } from '@/agent/acp/bridge/createAcpAgentMessageForwarder';
import { publishAcpSessionModelsState } from '@/agent/acp/runtime/sessionModelsState';
import { isChangeTitleToolNameAlias } from '@happier-dev/protocol/tools/v2';
import { logger } from '@/ui/logger';
import { MessageBuffer } from '@/ui/ink/messageBuffer';
import { createEventShapeLoggerForLog } from '@/diagnostics/eventShapeForLog';
import type { TurnAssistantPreviewTracker } from '@/agent/runtime/turnAssistantPreviewTracker';
import { surfacePrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/surfacePrimarySessionRuntimeIssue';

import { normalizeAvailableCommands, publishSlashCommandsToMetadata } from '@/agent/acp/commands/publishSlashCommands';
import { GEMINI_PROVIDER_RUNTIME_ERROR_EVENT } from '../acp/transport';
import { reportGeminiConnectedServiceRuntimeAuthFailureBestEffort } from '../connectedServices/surfaceGeminiConnectedServiceRuntimeAuthFailure';
import { GeminiDiffProcessor } from '../utils/diffProcessor';
import { buildGeminiWorkspaceProjectAuthenticationMessage } from '../utils/buildGeminiWorkspaceProjectGuidance';
import { GeminiTurnMessageState } from './geminiTurnMessageState';

export function createGeminiBackendMessageHandler(params: {
  session: ApiSessionClient;
  messageBuffer: MessageBuffer;
  state: GeminiTurnMessageState;
  diffProcessor: GeminiDiffProcessor;
  transcriptStream?: Pick<StreamedTranscriptWriter, 'appendThinkingDelta' | 'flushAll'>;
  turnAssistantPreviewTracker?: TurnAssistantPreviewTracker;
}): (msg: AgentMessage) => void {
  const forwarder = createAcpAgentMessageForwarder({
    sendAcp: (provider, body, options) => params.session.sendAgentMessage(provider, body, options),
    provider: 'gemini',
    makeId: () => randomUUID(),
  });
  const shapeLogger = createEventShapeLoggerForLog({ logger, scope: 'gemini' });

  return (msg: AgentMessage): void => {
    shapeLogger.log(msg.type, msg);
    switch (msg.type) {
      case 'model-output':
        if (msg.textDelta) {
          const delta = msg.textDelta;
          const wasInProgress = params.state.isResponseInProgress;
          handleAcpModelOutputDelta({
            delta,
            messageBuffer: params.messageBuffer,
            getIsResponseInProgress: () => params.state.isResponseInProgress,
            setIsResponseInProgress: (value) => { params.state.isResponseInProgress = value; },
            appendToAccumulatedResponse: (value) => { params.state.accumulatedResponse += value; },
          });
          if (!wasInProgress) {
            logger.debug(`[gemini] Started new response, first chunk length: ${delta.length}`);
          } else {
            logger.debug(`[gemini] Updated response, chunk length: ${delta.length}, total accumulated: ${params.state.accumulatedResponse.length}`);
          }
          params.turnAssistantPreviewTracker?.replace(params.state.accumulatedResponse);
        }
        break;

      case 'status': {
        const statusDetail = msg.detail
          ? (typeof msg.detail === 'object' ? JSON.stringify(msg.detail) : String(msg.detail))
          : '';
        logger.debug(`[gemini] Status changed: ${msg.status}${statusDetail ? ` - ${statusDetail}` : ''}`);

        if (msg.status === 'error') {
          logger.debug(`[gemini] ⚠️ Error status received: ${statusDetail || 'Unknown error'}`);
        }

        if (msg.status === 'running') {
          params.state.thinking = true;
          params.session.keepAlive(params.state.thinking, 'remote');
          handleAcpStatusRunning({
            session: params.session,
            agent: 'gemini',
            getTaskStartedSent: () => params.state.taskStartedSent,
            setTaskStartedSent: (value: boolean) => { params.state.taskStartedSent = value; },
            makeId: () => randomUUID(),
          });
        } else if (msg.status === 'idle') {
          params.state.thinking = false;
          params.session.keepAlive(params.state.thinking, 'remote');
        } else if (msg.status === 'error') {
          const hadActiveTurn =
            params.state.thinking ||
            params.state.taskStartedSent ||
            params.state.isResponseInProgress ||
            params.state.hadToolCallInTurn ||
            params.state.hadThinkingInTurn ||
            params.state.hadPermissionInTurn;
          params.state.thinking = false;
          params.session.keepAlive(params.state.thinking, 'remote');
          params.state.accumulatedResponse = '';
          params.state.isResponseInProgress = false;

          let errorMessage = 'Unknown error';
          if (msg.detail) {
            if (typeof msg.detail === 'object') {
              const detailObj = msg.detail as Record<string, unknown>;
              errorMessage =
                (detailObj.message as string) ||
                (detailObj.details as string) ||
                JSON.stringify(detailObj);
            } else {
              errorMessage = String(msg.detail);
            }
          }

          if (errorMessage.includes('Authentication required')) {
            errorMessage = buildGeminiWorkspaceProjectAuthenticationMessage();
          }

          // Connected-services producer: await the STRUCTURED daemon recovery result before
          // deciding whether the existing sanitized raw-error fallback is still needed.
          void (async () => {
            if (hadActiveTurn && !params.state.taskStartedSent && params.session.sessionTurnLifecycle) {
              void params.session.sessionTurnLifecycle.beginTurn({ provider: 'gemini' }).catch((error) => {
                logger.debug('[gemini] Failed to persist accepted turn start (non-fatal)', error);
              });
            }
            const runtimeAuthResult = await reportGeminiConnectedServiceRuntimeAuthFailureBestEffort({
              session: params.session,
              error: msg.detail && typeof msg.detail === 'object' ? msg.detail : errorMessage,
              logPrefix: '[gemini]',
              failedTurn: { sessionSeq: params.session.getLastObservedMessageSeq?.() ?? null },
            });
            if (runtimeAuthResult?.recoveryReport?.handled === true) return;

            params.messageBuffer.addMessage(`Error: ${errorMessage}`, 'status');
            try {
              if (!runtimeAuthResult) await surfacePrimarySessionRuntimeIssue({
                cause: 'status_error',
                provider: 'gemini',
                error: errorMessage,
                sessionSeq: params.session.getLastObservedMessageSeq?.() ?? null,
                session: params.session,
              });
            } finally {
              params.session.sendAgentMessage('gemini', {
                type: 'message',
                message: `Error: ${errorMessage}`,
              });
            }
          })().catch((error) => {
            logger.debug('[gemini] Failed to persist primary session runtime issue (non-fatal)', error);
          });
        }
        break;
      }

      case 'tool-call': {
        params.state.hadToolCallInTurn = true;
        if (params.transcriptStream) {
          void Promise.resolve(params.transcriptStream.flushAll({ reason: 'tool-call-boundary' })).catch((error) => {
            logger.debug('[gemini] Failed to flush streamed thinking at tool-call boundary', error);
          });
        }
        const toolArgs = msg.args ? JSON.stringify(msg.args).substring(0, 100) : '';
        const isInvestigationTool =
          msg.toolName === 'codebase_investigator' ||
          (typeof msg.toolName === 'string' && msg.toolName.includes('investigator'));

        logger.debug(`[gemini] 🔧 Tool call received: ${msg.toolName} (${msg.callId})${isInvestigationTool ? ' [INVESTIGATION]' : ''}`);
        if (isInvestigationTool && msg.args && typeof msg.args === 'object' && 'objective' in msg.args) {
          const objectiveText = String((msg.args as any).objective);
          logger.debug('[gemini] 🔍 Investigation objective received', { length: objectiveText.length });
        }

        params.messageBuffer.addMessage(
          `Executing: ${msg.toolName}${toolArgs ? ` ${toolArgs}${toolArgs.length >= 100 ? '...' : ''}` : ''}`,
          'tool',
        );
        forwarder.forward(msg);
        break;
      }

      case 'tool-result': {
        const isChangeTitleToolResult =
          (typeof msg.toolName === 'string' && isChangeTitleToolNameAlias(msg.toolName.toLowerCase())) ||
          (typeof msg.callId === 'string' && msg.callId.toLowerCase().includes('change_title'));
        if (
          isChangeTitleToolResult
        ) {
          params.state.changeTitleCompleted = true;
          logger.debug('[gemini] change_title completed');
        }

        const isStreamingChunk =
          !!msg.result &&
          typeof msg.result === 'object' &&
          (msg.result as any)._stream === true &&
          (typeof (msg.result as any).stdoutChunk === 'string' || typeof (msg.result as any).stderrChunk === 'string');
        const isError = msg.result && typeof msg.result === 'object' && 'error' in msg.result;
        const resultText =
          msg.result == null
            ? '(no output)'
            : typeof msg.result === 'string'
              ? msg.result.substring(0, 200)
              : JSON.stringify(msg.result).substring(0, 200);
        const truncatedResult =
          resultText + (typeof msg.result === 'string' && msg.result.length > 200 ? '...' : '');
        const resultSize =
          typeof msg.result === 'string'
            ? msg.result.length
            : msg.result == null
              ? 0
              : JSON.stringify(msg.result).length;

        logger.debug(`[gemini] ${isError ? '❌' : '✅'} Tool result received: ${msg.toolName} (${msg.callId}) - Size: ${resultSize} bytes${isError ? ' [ERROR]' : ''}`);

        if (!isError && !isStreamingChunk) {
          params.diffProcessor.processToolResult(msg.toolName, msg.result, msg.callId);
        }

        if (isStreamingChunk) {
          // Intentionally skip terminal spam for streaming chunks.
        } else if (isError) {
          const errorMsg = (msg.result as any).error || 'Tool call failed';
          logger.debug('[gemini] ❌ Tool call error received', { length: String(errorMsg).length });
          params.messageBuffer.addMessage(`Error: ${errorMsg}`, 'status');
        } else {
          if (resultSize > 1000) {
            logger.debug(`[gemini] ✅ Large tool result received (${resultSize} bytes)`);
          }
          params.messageBuffer.addMessage(`Result: ${truncatedResult}`, 'result');
        }

        forwarder.forward(msg);
        break;
      }

      case 'fs-edit':
        params.messageBuffer.addMessage(`File edit: ${msg.description}`, 'tool');
        params.diffProcessor.processFsEdit(msg.path || '', msg.description, msg.diff);
        forwarder.forward(msg);
        break;

      case 'terminal-output':
        if (typeof (msg as any).data === 'string' && String((msg as any).data)) {
          params.messageBuffer.addMessage(String((msg as any).data), 'result');
        }
        forwarder.forward(msg);
        break;

      case 'permission-request':
        params.state.hadPermissionInTurn = true;
        forwarder.forward(msg);
        break;

      case 'permission-response':
        params.state.hadPermissionInTurn = true;
        forwarder.forward(msg);
        break;

      case 'exec-approval-request': {
        const execApprovalMsg = msg as any;
        const callId = execApprovalMsg.call_id || execApprovalMsg.callId || randomUUID();

        logger.debug(`[gemini] Exec approval request received: ${callId}`);
        params.messageBuffer.addMessage(`Exec approval requested: ${callId}`, 'tool');
        forwarder.forward(msg);
        break;
      }

      case 'patch-apply-begin': {
        const patchBeginMsg = msg as any;
        const patchCallId = patchBeginMsg.call_id || patchBeginMsg.callId || randomUUID();
        const changes = patchBeginMsg.changes;

        const changeCount = changes ? Object.keys(changes).length : 0;
        const filesMsg = changeCount === 1 ? '1 file' : `${changeCount} files`;
        params.messageBuffer.addMessage(`Modifying ${filesMsg}...`, 'tool');
        logger.debug(`[gemini] Patch apply begin: ${patchCallId}, files: ${changeCount}`);
        forwarder.forward(msg);
        break;
      }

      case 'patch-apply-end': {
        const patchEndMsg = msg as any;
        const patchEndCallId = patchEndMsg.call_id || patchEndMsg.callId || randomUUID();
        const { stdout, stderr, success } = patchEndMsg;

        if (success) {
          const message = stdout || 'Files modified successfully';
          params.messageBuffer.addMessage(message.substring(0, 200), 'result');
        } else {
          const errorMsg = stderr || 'Failed to modify files';
          params.messageBuffer.addMessage(`Error: ${errorMsg.substring(0, 200)}`, 'result');
        }
        logger.debug(`[gemini] Patch apply end: ${patchEndCallId}, success: ${success}`);
        forwarder.forward(msg);
        break;
      }

      case 'event':
        if (msg.name === GEMINI_PROVIDER_RUNTIME_ERROR_EVENT) {
          // Structured provider runtime errors from the ACP transport (429 / RESOURCE_EXHAUSTED
          // stderr). The raw payload is suppressed from the transcript by contract — Gemini CLI
          // retries these internally — and only the structured daemon report may surface
          // recovery projections.
          void reportGeminiConnectedServiceRuntimeAuthFailureBestEffort({
            session: params.session,
            error: msg.payload,
            logPrefix: '[gemini]',
          });
          break;
        }
        if (msg.name === 'available_commands_update') {
          const payload = msg.payload as any;
          const details = normalizeAvailableCommands(payload?.availableCommands ?? payload);
          publishSlashCommandsToMetadata({ session: params.session, details });
        }
        if (msg.name === 'session_models_state' || msg.name === 'current_model_update') {
          publishAcpSessionModelsState({
            session: params.session,
            provider: 'gemini',
            payload: msg.payload,
            logPrefix: '[gemini]',
            reason: msg.name,
          });
        }
        if (msg.name === 'thinking') {
          const thinkingPayload = msg.payload as { text?: string } | undefined;
          const thinkingText =
            thinkingPayload && typeof thinkingPayload === 'object' && 'text' in thinkingPayload
              ? String(thinkingPayload.text || '')
              : '';
          if (thinkingText) {
            params.state.hadThinkingInTurn = true;
            logger.debug(`[gemini] 💭 Thinking chunk received (${thinkingText.length} chars)`);
            if (!thinkingText.startsWith('**')) {
              const thinkingPreview = thinkingText.substring(0, 100);
              params.messageBuffer.updateLastMessage(`[Thinking] ${thinkingPreview}...`, 'system');
            }
          }
          if (params.transcriptStream) {
            params.transcriptStream.appendThinkingDelta(thinkingText);
          } else {
            params.session.sendAgentMessage('gemini', {
              type: 'thinking',
              text: thinkingText,
            });
          }
        }
        break;

      default:
        if ((msg as any).type === 'token-count') {
          const { type: _internalType, ...tokenCountMessage } = msg as any;
          params.session.sendAgentMessage('gemini', {
            ...tokenCountMessage,
            type: 'token_count',
            id: randomUUID(),
          });
        }
        break;
    }
  };
}
