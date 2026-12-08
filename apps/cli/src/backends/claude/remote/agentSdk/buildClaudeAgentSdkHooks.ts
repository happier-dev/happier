import { join } from 'node:path';

import { getProjectPath } from '@/backends/claude/utils/path';

export function buildClaudeAgentSdkHooks(params: Readonly<{
  cwd: string;
  claudeConfigDir: string | null;
  onSessionFound: (sessionId: string, data: {
    transcript_path: string;
    transcriptPath: string;
    hook_event_name?: string;
    source?: string;
  }) => void;
  onSessionHook: (data: Record<string, unknown>) => void;
}>): Readonly<{
  hooks: Record<string, unknown>;
}> {
  const buildObservationHook = () => ({
    hooks: [
      async (input: any) => {
        if (input && typeof input === 'object' && !Array.isArray(input)) {
          params.onSessionHook(input as Record<string, unknown>);
        }
        return { continue: true, suppressOutput: true };
      },
    ],
  });
  const hooks = {
    SessionStart: [
      {
        hooks: [
          async (input: any) => {
            const sessionId =
              input && typeof input.session_id === 'string'
                ? input.session_id
                : input && typeof input.sessionId === 'string'
                  ? input.sessionId
                  : undefined;
            if (sessionId) {
              const transcriptRaw =
                typeof input.transcript_path === 'string'
                  ? input.transcript_path
                  : typeof input.transcriptPath === 'string'
                    ? input.transcriptPath
                    : undefined;
              const transcriptPathFallback =
                transcriptRaw ?? join(getProjectPath(params.cwd, params.claudeConfigDir), `${sessionId}.jsonl`);
              const hookEventName = typeof input.hook_event_name === 'string'
                ? input.hook_event_name
                : typeof input.hookEventName === 'string'
                  ? input.hookEventName
                  : undefined;
              const source = typeof input.source === 'string' ? input.source : undefined;
              params.onSessionFound(sessionId, {
                transcript_path: transcriptPathFallback,
                transcriptPath: transcriptPathFallback,
                ...(hookEventName ? { hook_event_name: hookEventName } : {}),
                ...(source ? { source } : {}),
              });
            }
            return { continue: true };
          },
        ],
      },
    ],
    PostToolUse: [buildObservationHook()],
    SubagentStart: [buildObservationHook()],
    SubagentStop: [buildObservationHook()],
  };

  return { hooks };
}
