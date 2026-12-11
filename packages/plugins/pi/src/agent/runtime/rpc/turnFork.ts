import { isRecord, PluginError } from '@happier-dev/plugin-sdk';
import type { AgentSessionOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';

import type { PiJsonStreamRpcClient } from './client.js';

export const PI_TURN_CHECKPOINT_RECORD_TYPE = 'happier-pi-turn-boundary';
export const PI_TURN_FORK_RESULT_TYPE = 'happier-pi-native-fork';
const PI_TURN_FORK_COMMAND = 'happier-fork-native-turn';
const PI_SESSION_ENTRY_CHECKPOINT_KIND = 'pi_session_entry';

export type PiTurnEntryCheckpoint = Readonly<{
  kind: typeof PI_SESSION_ENTRY_CHECKPOINT_KIND;
  entryId: string;
  userEntryId?: string;
}>;

export type PiNativeTurnFork = Readonly<{
  providerSessionId: string;
  entryId: string;
}>;

type PiForkRequest = Extract<AgentSessionOpenRequest, { kind: 'fork' }>;

function exactId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function readPiTurnCheckpoint(value: unknown): PiTurnEntryCheckpoint | null {
  if (!isRecord(value) || value.kind !== PI_SESSION_ENTRY_CHECKPOINT_KIND || !exactId(value.entryId)) return null;
  return {
    kind: PI_SESSION_ENTRY_CHECKPOINT_KIND,
    entryId: value.entryId,
    ...(exactId(value.userEntryId) ? { userEntryId: value.userEntryId } : {}),
  };
}

export function readPiNativeTurnFork(source: PiForkRequest['source']): PiNativeTurnFork | null {
  if (!source.target) return null;
  const checkpoint = readPiTurnCheckpoint(source.target.providerCheckpoint);
  if (!checkpoint) {
    throw new PluginError({ code: 'agent_session_fork_unavailable', message: 'Pi requires a completed native entry checkpoint.', retryable: false });
  }
  return { providerSessionId: source.providerSessionId, entryId: checkpoint.entryId };
}

export function readPiTurnEntryCheckpoint(record: Readonly<Record<string, unknown>>, providerSessionId: string | null): PiTurnEntryCheckpoint | null {
  return providerSessionId && record.nativeSessionId === providerSessionId
    ? readPiTurnCheckpoint({ ...record, kind: PI_SESSION_ENTRY_CHECKPOINT_KIND })
    : null;
}

type PiTurnForkResult =
  | Readonly<{ status: 'forked'; providerSessionId: string }>
  | Readonly<{ status: 'checkpoint_missing' | 'cancelled' | 'failed' | 'child_unverified' }>;

export function readPiTurnForkResult(record: unknown): PiTurnForkResult | null {
  if (!isRecord(record)) return null;
  if (record.status === 'forked' && exactId(record.providerSessionId)) {
    return { status: 'forked', providerSessionId: record.providerSessionId };
  }
  switch (record.status) {
    case 'checkpoint_missing':
    case 'cancelled':
    case 'failed':
    case 'child_unverified':
      return { status: record.status };
    default:
      return null;
  }
}

export function hasPiOwnedExtensionCommand(data: unknown, name: string, extensionPath: string): boolean {
  return isRecord(data) && Array.isArray(data.commands) && data.commands.some((item: unknown) => (
    isRecord(item) && item.name === name && item.source === 'extension'
    && isRecord(item.sourceInfo) && item.sourceInfo.path === extensionPath
  ));
}

export async function forkPiNativeTurn(params: Readonly<{
  rpc: Pick<PiJsonStreamRpcClient, 'send'>;
  extensionPath: string;
  remainingMs(phase: string): number;
  readResult(): PiTurnForkResult | null;
}>): Promise<string> {
  const catalog = await params.rpc.send({ type: 'get_commands' }, params.remainingMs('native turn fork command discovery'));
  if (!hasPiOwnedExtensionCommand(catalog.data, PI_TURN_FORK_COMMAND, params.extensionPath)) {
    throw new PluginError({ code: 'agent_session_fork_unavailable', message: 'Pi did not expose its native turn fork command.', retryable: false });
  }
  // Pi handles the extension command before sending its prompt acknowledgment.
  await params.rpc.send({ type: 'prompt', message: `/${PI_TURN_FORK_COMMAND}` }, params.remainingMs('native turn fork'));
  const result = params.readResult();
  if (result?.status === 'forked') return result.providerSessionId;
  const status = result?.status ?? 'child_unverified';
  throw new PluginError({
    code: status === 'checkpoint_missing' ? 'agent_session_fork_unavailable' : 'agent_startup_failed',
    message: {
      checkpoint_missing: 'Pi could not find the selected native entry.',
      cancelled: 'Pi declined the native turn fork.',
      failed: 'Pi reported a failure while forking the selected turn.',
      child_unverified: 'Pi did not verify the new session at the selected native entry.',
    }[status],
    retryable: false,
  });
}

export function buildPiNativeTurnForkCommandSource(): string {
  return `
function registerNativeTurnFork(pi, fork, manager) {
  if (manager.getSessionId() !== fork.providerSessionId) return;
  pi.registerCommand(${JSON.stringify(PI_TURN_FORK_COMMAND)}, {
    description: "Fork the admitted native turn",
    async handler(args, ctx) {
      const source = ctx.sessionManager;
      const record = (value) => fs.writeSync(1, JSON.stringify({ type: ${JSON.stringify(PI_TURN_FORK_RESULT_TYPE)}, ...value }) + "\\n");
      const entry = source.getEntry(fork.entryId);
      if (args || entry?.type !== "message" || entry.message.role !== "assistant") {
        record({ status: "checkpoint_missing" });
        return;
      }
      let childId;
      try {
        const result = await ctx.fork(fork.entryId, {
          position: "at",
          withSession(child) {
            const manager = child.sessionManager;
            // Pi may reattach native labels after the retained transcript.
            let leaf = manager.getLeafEntry();
            while (leaf && leaf.type !== "message") leaf = leaf.parentId ? manager.getEntry(leaf.parentId) : undefined;
            if (leaf?.id === fork.entryId && manager.getSessionId() !== fork.providerSessionId && manager.getSessionFile()) {
              childId = manager.getSessionId();
            }
          },
        });
        if (result.cancelled) record({ status: "cancelled" });
        else if (childId) record({ status: "forked", providerSessionId: childId });
        else record({ status: "child_unverified" });
      } catch {
        record({ status: "failed" });
      }
    },
  });
}
`;
}
