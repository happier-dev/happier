import { CLAUDE_CLI_DIRECTORY_FLAGS, countClaudeCliOptionValues } from '@happier-dev/agents/cli/claude-argv';
import { inferPermissionIntentFromClaudeArgs } from '../runtime/permissionMode.js';

export type ClaudeCliSessionParsedArgs = Readonly<{
  startingMode?: string;
  directory?: string;
  resume?: string;
  agentArgs: readonly string[];
}>;

export type ClaudeCliSessionOptions = Readonly<{
  startingMode?: 'terminal' | 'remote';
  directory?: string;
  resume?: undefined;
  claudeArgs?: readonly string[];
  jsRuntime?: 'node' | 'bun';
  permissionMode?: NonNullable<ReturnType<typeof inferPermissionIntentFromClaudeArgs>>;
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

function appendExplicitResumeArg(params: Readonly<{
  claudeArgs: string[];
  isExplicitCliSubcommand: boolean;
  resume?: string;
}>): boolean {
  if (!params.isExplicitCliSubcommand) return false;
  if (!params.resume) return false;
  params.claudeArgs.push('--resume', params.resume);
  return true;
}

function readInlineFlagValue(arg: string, flag: string): string | undefined {
  const prefix = `${flag}=`;
  return arg.startsWith(prefix) ? arg.slice(prefix.length) : undefined;
}

function normalizeJsRuntime(value: string | undefined): 'node' | 'bun' | null {
  if (value === 'node' || value === 'bun') return value;
  return null;
}

function consumeClaudeAgentArgs(agentArgs: readonly string[]): Readonly<{
  claudeArgs: string[];
  jsRuntime?: 'node' | 'bun';
  errorMessage?: string;
}> {
  const claudeArgs: string[] = [];
  let jsRuntime: 'node' | 'bun' | undefined;

  for (let index = 0; index < agentArgs.length; index += 1) {
    const arg = agentArgs[index];
    if (arg === '--') {
      claudeArgs.push(...agentArgs.slice(index));
      break;
    }
    const valueCount = countClaudeCliOptionValues(agentArgs, index);

    const inlineJsRuntime = readInlineFlagValue(arg, '--js-runtime');
    if (inlineJsRuntime !== undefined) {
      const normalized = normalizeJsRuntime(inlineJsRuntime);
      if (!normalized) {
        return { claudeArgs, errorMessage: `Invalid --js-runtime value: ${inlineJsRuntime}. Must be 'node' or 'bun'.` };
      }
      jsRuntime = normalized;
      continue;
    }

    if (arg === '--js-runtime') {
      const raw = agentArgs[index + 1];
      if (raw !== 'node' && raw !== 'bun') {
        return { claudeArgs, errorMessage: "Missing value for --js-runtime. Must be 'node' or 'bun'." };
      }
      jsRuntime = raw;
      index += 1;
      continue;
    }

    if (arg === '--settings') {
      index += valueCount;
      continue;
    }

    claudeArgs.push(...agentArgs.slice(index, index + valueCount + 1));
    index += valueCount;
  }

  return {
    claudeArgs,
    ...(jsRuntime ? { jsRuntime } : {}),
  };
}

export function resolveClaudeCliSessionOptions(input: Readonly<{
  isExplicitCliSubcommand: boolean;
  parsed: ClaudeCliSessionParsedArgs;
}>): ClaudeCliSessionOptionsResult {
  const startingMode = normalizeStartingMode(input.parsed.startingMode);
  if (input.parsed.startingMode && !startingMode) {
    return {
      ok: false,
      errorMessage: `Invalid --happy-starting-mode: ${input.parsed.startingMode}. Use "terminal" or "remote".`,
    };
  }

  const consumed = consumeClaudeAgentArgs(input.parsed.agentArgs);
  if (consumed.errorMessage) {
    return {
      ok: false,
      errorMessage: consumed.errorMessage,
    };
  }

  const forwardedExplicitResume = appendExplicitResumeArg({
    claudeArgs: consumed.claudeArgs,
    isExplicitCliSubcommand: input.isExplicitCliSubcommand,
    resume: input.parsed.resume,
  });
  const inferredPermissionMode = inferPermissionIntentFromClaudeArgs(input.parsed.agentArgs);

  return {
    ok: true,
    options: {
      ...(startingMode ? { startingMode } : {}),
      ...(input.parsed.directory ? { directory: input.parsed.directory } : {}),
      ...(forwardedExplicitResume ? { resume: undefined } : {}),
      ...(consumed.claudeArgs.length > 0 ? { claudeArgs: consumed.claudeArgs } : {}),
      ...(consumed.jsRuntime ? { jsRuntime: consumed.jsRuntime } : {}),
      ...(inferredPermissionMode ? { permissionMode: inferredPermissionMode } : {}),
    },
  };
}
