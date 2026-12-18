import {
  createVoiceToolHandlers,
  type VoiceToolHandler,
} from '@/voice/tools/handlers';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { resolveToolSessionId } from '@/voice/tools/resolveToolSessionId';
import type { VoiceCurrentUiToolPort } from '@/voice/tools/currentUiContextToolPort';
import { resolveVoiceActionExecution, VOICE_ACTION_EXECUTE_TOOL_NAME } from '@/voice/tools/voiceActionExecution';
import {
  isVoiceSdkSafeActionSpec,
  listVoiceClientToolNames,
  listVoiceSdkSafeToolActionSpecs,
} from '@happier-dev/protocol/actions/actionSpecs';

/**
 * Builds the client-tool map for one composed realtime Voice host.
 *
 * This module must not construct handlers at module evaluation time: the
 * default Action executor reaches the Voice runtime assembly, so a static map
 * here would re-enter that assembly before its imports have initialized. The
 * bundled runtime host is the sole production composition owner and supplies
 * the attempt-local current-UI port when it creates this map.
 */
type RealtimeClientTools = Readonly<Record<string, VoiceToolHandler>>;

type RealtimeClientToolContext = Readonly<{
  currentUiContext?: VoiceCurrentUiToolPort;
  currentServerId?: string;
  resolveCurrentSessionAddress?: () => Promise<SessionAddress | null>;
}>;

function createRealtimeClientToolHandlers(input: RealtimeClientToolContext): RealtimeClientTools {
  return createVoiceToolHandlers({
    currentServerId: input.currentServerId,
    resolveCurrentSessionAddress: input.resolveCurrentSessionAddress,
    resolveSessionId: async (explicitSessionId) =>
      await resolveToolSessionId({
        explicitSessionId,
        currentSessionId: null,
      }),
    ...(input.currentUiContext ? { currentUiContext: input.currentUiContext } : {}),
  });
}

export function createRealtimeClientTools(input: RealtimeClientToolContext = {}): RealtimeClientTools {
  const allTools = createRealtimeClientToolHandlers(input);
  const tools: Record<string, VoiceToolHandler> = {};
  for (const toolName of listVoiceClientToolNames()) {
    const handler = allTools[toolName];
    if (handler) tools[toolName] = handler;
  }
  return Object.freeze(tools);
}

/**
 * Direct SDK execute callbacks have no canonical call identity. Effects use
 * canonical tool calls and the Action barrier; these callbacks execute reads.
 */
export function createRealtimeReadOnlyClientTools(input: RealtimeClientToolContext = {}): RealtimeClientTools {
  const allTools = createRealtimeClientToolHandlers(input);
  const tools: Record<string, VoiceToolHandler> = {};
  for (const spec of listVoiceSdkSafeToolActionSpecs()) {
    const toolName = String(spec.bindings?.voiceClientToolName ?? '').trim();
    const handler = allTools[toolName];
    if (toolName && handler) tools[toolName] = handler;
  }
  tools[VOICE_ACTION_EXECUTE_TOOL_NAME] = async parameters => {
    const target = resolveVoiceActionExecution(parameters);
    if (!target || target.toolName || !isVoiceSdkSafeActionSpec(target.spec)) {
      throw new Error('voice_read_tool_unavailable');
    }
    return allTools[VOICE_ACTION_EXECUTE_TOOL_NAME]!(parameters);
  };
  return Object.freeze(tools);
}
