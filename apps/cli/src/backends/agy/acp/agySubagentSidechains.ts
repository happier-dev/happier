import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { AcpToolCallSidechainResolver } from '@/agent/acp/runtime/createAcpRuntime';
import { AGY_APP_DATA_DIR, resolveAgyLaunchProfileDir } from './agyAcpLaunch';
import { createAgyInboxReader } from './subagents/agyBrainRecords';
import { isAgySubagentLaunchInput, readAgyDeliveringCall } from './subagents/agySubagentWork';

/**
 * agy 1.5.18 streams a subagent's tool calls into its parent's ACP session with the subagent's
 * conversation id as the call id prefix (`<uuid>:call_<n>`); the main agent's own calls are bare
 * `call_<n>`. No `_meta` links them, and subagent text is never streamed.
 */
const SUBAGENT_CALL_ID_PATTERN = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):\S/i;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function readAgySubagentIdFromCallId(callId: string): string | null {
  return SUBAGENT_CALL_ID_PATTERN.exec(callId)?.[1]?.toLowerCase() ?? null;
}

function readInvokeSubagentRole(input: unknown): string | null {
  const record = asRecord(input);
  return readString(record?.Role) ?? readString(asRecord(asRecord(record?._acp)?.rawInput)?.Role);
}

/**
 * The launch call never names the subagent it starts. agy records each subagent under its parent
 * conversation (`brain/<parent>/.system_generated/subagents/<subagent>.json`) with the role the
 * launch call passed, which is the only link between the two.
 */
function readRecordedSubagentRole(profileDir: string, parentSessionId: string | null, subagentId: string): string | null {
  if (!parentSessionId || /[\\/]/.test(parentSessionId) || parentSessionId === '.' || parentSessionId === '..') return null;
  const recordPath = join(
    profileDir, AGY_APP_DATA_DIR, 'brain', parentSessionId, '.system_generated', 'subagents', `${subagentId}.json`,
  );
  try {
    const record = asRecord(JSON.parse(readFileSync(recordPath, 'utf8')));
    return readString(asRecord(record?.subagentDescriptor)?.role);
  } catch {
    return null;
  }
}

/** The session's profile, as its launch resolves it; an unresolvable selection leaves records unread. */
function resolveProfileDir(processEnv: NodeJS.ProcessEnv): string | null {
  try {
    return resolveAgyLaunchProfileDir(processEnv);
  } catch {
    return null;
  }
}

/**
 * Attributes each subagent's activity to the card of the work it is doing: the parent call named on the
 * newest message that handed it work in its own inbox (its launch, then each `send_message`), else the
 * role agy recorded for it, else the only launch still waiting for its subagent. When none identifies
 * the card, the subagent gets its own thread keyed by its conversation id, which still keeps its calls
 * out of the main reply.
 */
export function createAgySubagentSidechainResolver(context: Readonly<{ processEnv: NodeJS.ProcessEnv }>): AcpToolCallSidechainResolver {
  const profileDir = resolveProfileDir(context.processEnv);
  const unclaimedLaunches: Array<Readonly<{ callId: string; role: string | null }>> = [];
  const followed = new Map<string, { inbox: ReturnType<typeof createAgyInboxReader> | null; sidechainId: string | null }>();
  return ({ callId, input, sessionId }) => {
    const subagentId = readAgySubagentIdFromCallId(callId);
    if (!subagentId) {
      if (isAgySubagentLaunchInput(input) && !unclaimedLaunches.some((launch) => launch.callId === callId)) {
        unclaimedLaunches.push({ callId, role: readInvokeSubagentRole(input) });
      }
      return null;
    }
    const parentId = sessionId && !/[\\/]/.test(sessionId) ? sessionId : null;
    let subagent = followed.get(subagentId);
    if (!subagent) {
      subagent = { inbox: profileDir && parentId ? createAgyInboxReader(profileDir, subagentId) : null, sidechainId: null };
      followed.set(subagentId, subagent);
    }
    // Inbox messages are read once each; the newest delivering message names the card the subagent works for now.
    let delivered: Readonly<{ id: string; atMs: number }> | null = null;
    for (const message of parentId ? subagent.inbox?.readNew(0) ?? [] : []) {
      const call = readAgyDeliveringCall(message, parentId!);
      const atMs = message.timestampMs ?? 0;
      if (call && (!delivered || atMs >= delivered.atMs)) delivered = { id: call.id, atMs };
    }
    if (delivered) {
      const unclaimed = unclaimedLaunches.findIndex((launch) => launch.callId === delivered.id);
      if (unclaimed >= 0) unclaimedLaunches.splice(unclaimed, 1);
      subagent.sidechainId = delivered.id;
      return delivered.id;
    }
    if (subagent.sidechainId) return subagent.sidechainId;
    const role = profileDir ? readRecordedSubagentRole(profileDir, sessionId, subagentId) : null;
    let launchIndex = role ? unclaimedLaunches.findIndex((launch) => launch.role === role) : -1;
    if (launchIndex < 0 && unclaimedLaunches.length === 1) launchIndex = 0;
    const sidechainId = launchIndex >= 0 ? unclaimedLaunches.splice(launchIndex, 1)[0]!.callId : subagentId;
    subagent.sidechainId = sidechainId;
    return sidechainId;
  };
}
