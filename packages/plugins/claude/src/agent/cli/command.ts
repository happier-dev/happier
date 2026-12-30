import { CLAUDE_CLI_DIRECTORY_FLAGS } from '@happier-dev/plugin-sdk/agents/claude-argv';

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

const claudeExistingConversationFlags = new Set([
  '-c', '--continue', '-r', '--resume', '--session-id', '--fork-session', '--from-pr',
]);

export const claudeCliNativeOptions = {
  isExistingConversationFlag: (flag: string) => claudeExistingConversationFlags.has(flag),
  isInitialPromptFlag: (flag: string) => flag === '-p' || flag === '--print',
  refusal(flag: string): string | undefined {
    switch (flag) {
      case '--input-format':
      case '--output-format':
        return `Nothing was started. Happier manages Claude's input and output formats and cannot use ${flag} in a Session.`;
      case '--init-only':
      case '--maintenance':
        return `Nothing was started. Claude's ${flag} exits instead of opening a Session. Run it with Claude directly.`;
      default:
        return undefined;
    }
  },
};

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
