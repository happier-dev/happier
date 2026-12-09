import type { AgentAcpRuntimeDefinition, AgentAcpToolNameResolver } from '@happier-dev/plugin-sdk/agents/runtime';

import { createAntigravityInboxReader, readAntigravitySubagentRecord, resolveAntigravityProfileDir } from './subagents/brainRecords.js';
import { isAntigravitySubagentLaunchInput, isAntigravitySubagentWorkInput, readAntigravityDeliveringCall } from './subagents/subagentWork.js';

type SubagentActivity = NonNullable<AgentAcpRuntimeDefinition['subagentActivity']>;

/**
 * agy 1.5.18 streams a subagent's tool calls into its parent's ACP session with the subagent's
 * conversation id as the call id prefix (`<uuid>:call_<n>`); the parent's own calls are bare
 * `call_<n>`. No `_meta` links them, and subagent text is never streamed.
 */
const SUBAGENT_CALL_ID_PATTERN = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):\S/iu;

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : null;
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function readSubagentId(toolCallId: string): string | null {
  return SUBAGENT_CALL_ID_PATTERN.exec(toolCallId)?.[1]?.toLowerCase() ?? null;
}

function readLaunchRole(input: unknown): string | null {
  const record = asRecord(input);
  return readString(record?.Role) ?? readString(asRecord(asRecord(record?._acp)?.rawInput)?.Role);
}

/**
 * agy reports the calls that hand subagents work (`invoke_subagent`, a `swarm` that adds workers, a
 * `send_message` to a subagent, a board post calling on a worker) as generic `other` calls; each is the
 * sub-agent card of that work.
 */
export const resolveAntigravitySubagentLaunchToolName: AgentAcpToolNameResolver = ({ input }) => (
  isAntigravitySubagentWorkInput(input) ? 'SubAgent' : null
);

/**
 * Attributes each subagent's activity to the card of the work it is doing. The launch call never names the
 * subagent it starts; the subagent's own inbox holds each parent message that handed it work (its launch,
 * then each `send_message`), carrying that call's id (several swarm workers share one launch). The newest
 * such message names the current card. Without one: the role agy recorded under the parent
 * (`subagents/<subagent>.json`), else the only launch still waiting for its subagent. Otherwise the
 * subagent keeps its own thread, which still keeps its calls out of the parent's reply.
 */
export function createAntigravitySubagentActivity(input: Readonly<{ geminiDir: string | null }>): SubagentActivity {
  const geminiDir = resolveAntigravityProfileDir(input.geminiDir);
  return {
    createToolCallAttribution() {
      const unclaimedLaunches: Array<Readonly<{ toolCallId: string; role: string | null }>> = [];
      const followed = new Map<string, { inbox: ReturnType<typeof createAntigravityInboxReader>; launchToolCallId: string | null; resolved: boolean }>();
      return ({ toolCallId, input: callInput, providerSessionId }) => {
        const subagentId = readSubagentId(toolCallId);
        if (!subagentId) {
          if (isAntigravitySubagentLaunchInput(callInput) && !unclaimedLaunches.some(launch => launch.toolCallId === toolCallId)) {
            unclaimedLaunches.push({ toolCallId, role: readLaunchRole(callInput) });
          }
          return null;
        }
        let subagent = followed.get(subagentId);
        if (!subagent) {
          subagent = { inbox: createAntigravityInboxReader(geminiDir, subagentId), launchToolCallId: null, resolved: false };
          followed.set(subagentId, subagent);
        }
        // Inbox messages are read once each; the newest delivering message names the card the subagent works for now.
        let delivered: Readonly<{ id: string; atMs: number }> | null = null;
        for (const message of providerSessionId ? subagent.inbox.readNew(0) : []) {
          const call = readAntigravityDeliveringCall(message, providerSessionId!);
          const atMs = message.timestampMs ?? 0;
          if (call && (!delivered || atMs >= delivered.atMs)) delivered = { id: call.id, atMs };
        }
        if (delivered) {
          const unclaimed = unclaimedLaunches.findIndex(launch => launch.toolCallId === delivered.id);
          if (unclaimed >= 0) unclaimedLaunches.splice(unclaimed, 1);
          subagent.launchToolCallId = delivered.id;
          subagent.resolved = true;
        } else if (!subagent.resolved) {
          const role = providerSessionId ? readAntigravitySubagentRecord(geminiDir, providerSessionId, subagentId)?.role ?? null : null;
          let index = role ? unclaimedLaunches.findIndex(launch => launch.role === role) : -1;
          if (index < 0 && unclaimedLaunches.length === 1) index = 0;
          subagent.launchToolCallId = index >= 0 ? unclaimedLaunches.splice(index, 1)[0]!.toolCallId : null;
          subagent.resolved = true;
        }
        return { subagentId, launchToolCallId: subagent.launchToolCallId };
      };
    },
  };
}
