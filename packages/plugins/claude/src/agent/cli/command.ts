import { CLAUDE_CLI_DIRECTORY_FLAGS } from '@happier-dev/agents/cli/claude-argv';

export type ClaudeCliSessionParsedArgs = Readonly<{
  startingMode?: string;
  directory?: string;
}>;

export type ClaudeCliSessionOptions = Readonly<{
  startingMode?: 'terminal' | 'remote';
  directory?: string;
}>;

export type ClaudeCliSessionOptionsResult =
  | Readonly<{ ok: true; options: ClaudeCliSessionOptions }>
  | Readonly<{ ok: false; errorMessage: string }>;

export const claudeCliSessionCommandConfig = {
  sessionRuntimeId: 'claude',
  accountSettingsAgentId: 'claude',
  implicitResumeDelegation: {
    resumeFlags: ['--resume', '-r'],
  },
  directoryFlags: CLAUDE_CLI_DIRECTORY_FLAGS,
  forwardModelFlag: true,
  yoloAgentArgs: ['--dangerously-skip-permissions'],
  versionFlags: ['-v', '--version'],
} as const;

function normalizeStartingMode(value: string | undefined): 'terminal' | 'remote' | undefined {
  if (value === undefined) return undefined;
  if (value === 'remote') return 'remote';
  if (value === 'terminal' || value === 'local') return 'terminal';
  return undefined;
}

export function resolveClaudeCliSessionOptions(input: Readonly<{
  parsed: ClaudeCliSessionParsedArgs;
}>): ClaudeCliSessionOptionsResult {
  const startingMode = normalizeStartingMode(input.parsed.startingMode);
  if (input.parsed.startingMode && !startingMode) {
    return {
      ok: false,
      errorMessage: `Invalid --happy-starting-mode: ${input.parsed.startingMode}. Use "terminal" or "remote".`,
    };
  }

  return {
    ok: true,
    options: {
      ...(startingMode ? { startingMode } : {}),
      ...(input.parsed.directory ? { directory: input.parsed.directory } : {}),
    },
  };
}
