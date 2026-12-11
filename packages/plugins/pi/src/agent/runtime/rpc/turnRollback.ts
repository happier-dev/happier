import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { isRecord, type PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import {
  projectAgentSessionRollbackReceipt,
  type AgentSessionConversationRollbackControl,
  type AgentSessionConversationRollbackRequest,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { writeAtomicTextFile } from '@happier-dev/plugin-sdk/fs';

import type { PiJsonStreamRpcClient } from './client.js';
import { hasPiOwnedExtensionCommand, readPiTurnCheckpoint } from './turnFork.js';

export const PI_TURN_ROLLBACK_COMMAND = 'happier-rewind-native-turn';
export const PI_TURN_ROLLBACK_RESULT_TYPE = 'happier-pi-native-rewind';
const REQUEST_FILENAME = 'conversation-rollback.json';

export function readPiTurnRollbackResult(record: unknown) {
  if (!isRecord(record) || typeof record.operationId !== 'string') return null;
  const { operationId, status } = record;
  switch (status) {
    case 'applied':
    case 'notApplied':
    case 'checkpoint_missing':
    case 'outcomeUnknown':
      return { operationId, status };
    default:
      return null;
  }
}

function rollbackDiagnostic(code: string, message: string): PluginDiagnosticData {
  return { code, severity: 'error', message };
}

const CHECKPOINT_MISSING = rollbackDiagnostic('pi_rollback_checkpoint_missing', 'Pi could not prove the selected prompt in this session history.');
const COMMAND_UNAVAILABLE = rollbackDiagnostic('pi_rollback_unavailable', 'The selected Pi session cannot run the native rollback command.');
const CANCELLED = rollbackDiagnostic('pi_rollback_cancelled', 'Pi cancelled the native rollback.');
const OUTCOME_UNKNOWN = rollbackDiagnostic('pi_rollback_outcome_unknown', 'Pi did not confirm the retained conversation in the selected session.');
const WORKSPACE_UNSUPPORTED = rollbackDiagnostic('pi_rollback_workspace_unsupported', 'Pi can rewind its conversation history only.');

export function createPiTurnRollbackControl(params: Readonly<{
  rpc: Pick<PiJsonStreamRpcClient, 'send'>;
  configPath: string;
  extensionPath: string;
  readSessionId(): string | null;
  takeResult(): ReturnType<typeof readPiTurnRollbackResult>;
  onCleanupError(error: unknown): void;
}>): AgentSessionConversationRollbackControl {
  const requestPath = join(dirname(params.configPath), REQUEST_FILENAME);

  async function run(request: AgentSessionConversationRollbackRequest, reconcile: boolean, signal?: AbortSignal) {
    const checkpoint = readPiTurnCheckpoint(request.affectedTurns[0].providerCheckpoint);
    if (!checkpoint?.userEntryId) return 'checkpoint_missing';
    if (signal?.aborted || params.readSessionId() !== request.providerSessionId) {
      return 'unavailable';
    }
    try {
      const catalog = await params.rpc.send({ type: 'get_commands' });
      if (!hasPiOwnedExtensionCommand(catalog.data, PI_TURN_ROLLBACK_COMMAND, params.extensionPath)) return 'unavailable';
      await writeAtomicTextFile({
        path: requestPath,
        mode: 0o600,
        contents: JSON.stringify({
          operationId: request.operationId,
          providerSessionId: request.providerSessionId,
          entryId: checkpoint.entryId,
          userEntryId: checkpoint.userEntryId,
          reconcile,
        }),
      });
    } catch {
      return 'unavailable';
    }
    try {
      if (signal?.aborted) return 'unavailable';
      // Pi settles its extension command before acknowledging the RPC prompt.
      params.takeResult();
      await params.rpc.send({ type: 'prompt', message: `/${PI_TURN_ROLLBACK_COMMAND}` });
      const result = params.takeResult();
      return result?.operationId === request.operationId ? result.status : 'outcomeUnknown';
    } catch {
      return 'outcomeUnknown';
    } finally {
      try {
        await rm(requestPath, { force: true });
      } catch (error) {
        params.onCleanupError(error);
      }
    }
  }

  return {
    supportedModes: ['conversation_only'],
    async rollback(request, options) {
      const { mode } = request;
      if (mode && mode !== 'conversation_only') return { status: 'unsupported', diagnostic: WORKSPACE_UNSUPPORTED };
      const status = await run(request, false, options?.signal);
      if (status === 'applied') return projectAgentSessionRollbackReceipt(mode, WORKSPACE_UNSUPPORTED);
      if (status === 'checkpoint_missing') return { status: 'unavailable', diagnostic: CHECKPOINT_MISSING, retryable: false };
      if (status === 'unavailable') return { status, diagnostic: COMMAND_UNAVAILABLE, retryable: true };
      if (status === 'notApplied') return { status: 'rejected', diagnostic: CANCELLED, retryable: false };
      return { status: 'outcomeUnknown', diagnostic: OUTCOME_UNKNOWN };
    },
    async reconcile(request, options) {
      const { mode } = request;
      if (mode && mode !== 'conversation_only') return { status: 'notApplied' };
      const status = await run(request, true, options?.signal);
      if (status === 'applied') return projectAgentSessionRollbackReceipt(mode, WORKSPACE_UNSUPPORTED);
      if (status === 'notApplied') return { status };
      if (status === 'unavailable') return { status, diagnostic: COMMAND_UNAVAILABLE, retryable: true };
      return { status: 'outcomeUnknown', diagnostic: OUTCOME_UNKNOWN };
    },
  };
}

export function buildPiNativeTurnRollbackCommandSource(): string {
  return `
function registerNativeTurnRollback(pi, configPath) {
  const command = ${JSON.stringify(PI_TURN_ROLLBACK_COMMAND)};
  const marker = ${JSON.stringify(PI_TURN_ROLLBACK_RESULT_TYPE)};
  const requestPath = join(dirname(configPath), ${JSON.stringify(REQUEST_FILENAME)});
  pi.registerCommand(command, {
    description: "Rewind an admitted native turn",
    async handler(args, ctx) {
      if (args) return;
      let request;
      try {
        request = JSON.parse(readFileSync(requestPath, "utf8"));
        fs.unlinkSync(requestPath);
      } catch { return; }
      const report = status => fs.writeSync(1, JSON.stringify({ type: marker, operationId: request.operationId, status }) + "\\n");
      const manager = ctx.sessionManager;
      if (!manager.getSessionFile() || manager.getSessionId() !== request.providerSessionId) {
        report("checkpoint_missing");
        return;
      }
      const user = manager.getEntry(request.userEntryId);
      const assistant = manager.getEntry(request.entryId);
      if (user?.type !== "message" || user.message.role !== "user"
        || assistant?.type !== "message" || assistant.message.role !== "assistant") {
        report("checkpoint_missing");
        return;
      }
      let sawAssistant = false;
      for (let entry = manager.getLeafEntry(); entry;
        entry = entry.parentId ? manager.getEntry(entry.parentId) : undefined) {
        if (entry.type === "custom" && entry.customType === marker && entry.parentId === user.parentId
          && entry.data?.operationId === request.operationId && entry.data?.userEntryId === user.id) {
          report("applied");
          return;
        }
        if (entry.id === assistant.id) sawAssistant = true;
        if (entry.id !== user.id) continue;
        if (!sawAssistant || request.reconcile) {
          report(sawAssistant ? "notApplied" : "checkpoint_missing");
          return;
        }
        try {
          const result = await ctx.navigateTree(user.id, { summarize: false });
          if (result.cancelled) {
            report("notApplied");
            return;
          }
          if ((manager.getLeafId() ?? null) !== user.parentId) {
            report("outcomeUnknown");
            return;
          }
          // A navigation alone is volatile. A custom entry persists the new leaf
          // without adding anything to the model's conversation.
          pi.appendEntry(marker, { operationId: request.operationId, userEntryId: user.id });
          report("applied");
        } catch { report("outcomeUnknown"); }
        return;
      }
      report(request.reconcile ? "outcomeUnknown" : "checkpoint_missing");
    },
  });
}
`;
}
