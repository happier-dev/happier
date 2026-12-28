import type { DeepSecProviderRoute } from '../providerBinding.js';
import { normalizeSafeOutputPath } from './exportOutput.js';

export const DEEPSEC_REVIEW_MODES = ['repository_security_audit', 'current_diff', 'staged', 'working_tree', 'selected_files'] as const;
export type DeepSecReviewMode = typeof DEEPSEC_REVIEW_MODES[number];

export function isDeepSecReviewMode(value: unknown): value is DeepSecReviewMode {
  return DEEPSEC_REVIEW_MODES.some(mode => mode === value);
}

export type DeepSecCommandMode = DeepSecReviewMode | 'repository_security_audit_process' | 'export';

// Every review has a private data root, so all its commands share this project name. The project's
// INFO.md is what DeepSec 2.3.16 puts into every review prompt.
export const DEEPSEC_REVIEW_PROJECT_ID = 'happier-review';
const PROJECT_ARGS = ['--project-id', DEEPSEC_REVIEW_PROJECT_ID] as const;

export const DEEPSEC_THINKING_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh'] as const;
export type DeepSecThinkingLevel = typeof DEEPSEC_THINKING_LEVELS[number];

// OpenAI grants these programs to an account. DeepSec refuses one without a Codex login.
export const DEEPSEC_OPENAI_ACCESS_PROGRAMS = ['standard', 'daybreak_blue', 'daybreak_red'] as const;
export type DeepSecOpenAiAccessProgram = typeof DEEPSEC_OPENAI_ACCESS_PROGRAMS[number];
export function isDeepSecOpenAiAccessProgram(value: unknown): value is DeepSecOpenAiAccessProgram {
  return DEEPSEC_OPENAI_ACCESS_PROGRAMS.some(program => program === value);
}

export function isDeepSecThinkingLevel(value: unknown): value is DeepSecThinkingLevel {
  return DEEPSEC_THINKING_LEVELS.some(level => level === value);
}

export type DeepSecCommandInput = Readonly<{
  mode: DeepSecCommandMode;
  filesFromPath?: string;
  provider?: DeepSecProviderRoute;
  claudeSubscription?: boolean;
  gateway?: boolean;
  nativeLogin?: boolean;
  model?: string;
  thinkingLevel?: DeepSecThinkingLevel;
  accessProgram?: DeepSecOpenAiAccessProgram;
  concurrency?: number;
  limit?: number;
  folder?: string;
  agentCli?: 'claude' | 'codex';
  rootPath?: string;
  exportPath?: string;
}>;

function requirePath(value: string | undefined, label: string): string {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) throw new Error(`${label} is required`);
  return trimmed;
}

export function buildDeepSecCommand(input: DeepSecCommandInput): readonly string[] {
  if (input.mode === 'export') return ['export', ...PROJECT_ARGS, '--format', 'json', '--out', requirePath(input.exportPath, 'exportPath')];
  if (input.mode === 'repository_security_audit') return ['scan', ...PROJECT_ARGS, ...(input.rootPath ? ['--root', input.rootPath] : [])];
  const model = input.provider?.model ?? input.model;
  const args = [...buildProcessCommand(input), ...(model ? ['--model', model] : []),
    ...(input.thinkingLevel ? ['--thinking-level', input.thinkingLevel] : []),
    ...(input.accessProgram ? ['--cyber-access-program', input.accessProgram] : []),
    ...(input.concurrency === undefined ? [] : ['--concurrency', String(input.concurrency)])];
  if (input.claudeSubscription) {
    // An explicit endpoint prevents a persisted DeepSec model route replacing
    // the access-only native Claude environment selected for this finite Run.
    return [...args, '--agent', 'claude', '--ai-provider', 'anthropic', '--ai-base-url', 'https://api.anthropic.com'];
  }
  if (input.gateway) {
    const agent = input.agentCli ?? 'codex';
    return [...args, '--agent', agent, '--ai-provider', agent === 'claude' ? 'anthropic' : 'openai',
      '--ai-base-url', agent === 'claude' ? 'https://ai-gateway.vercel.sh' : 'https://ai-gateway.vercel.sh/v1'];
  }
  if (input.nativeLogin) {
    const agent = input.agentCli ?? 'codex';
    // DeepSec 2.3.12 skips its saved model route when an explicit key-env is
    // supplied. The blank native key leaves the selected harness's login in use,
    // including an admitted CODEX_HOME rather than the default Machine home.
    return [...args, '--agent', agent, '--ai-provider', agent === 'claude' ? 'anthropic' : 'openai',
      '--ai-api-key-env', agent === 'claude' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY'];
  }
  if (!input.provider) return input.agentCli ? [...args, '--agent', input.agentCli] : args;
  // The explicit base flag also prevents DeepSec from reapplying a persisted
  // model route. The Codex harness consumes the matching child environment.
  return [...args, '--agent', input.provider.agent,
    '--ai-provider', input.provider.provider, '--ai-base-url', input.provider.baseUrl];
}

function buildProcessCommand(input: DeepSecCommandInput): readonly string[] {
  const command = ['process', ...PROJECT_ARGS, ...(input.rootPath ? ['--root', input.rootPath] : [])];
  if (input.mode === 'repository_security_audit_process') {
    if (input.limit !== undefined) command.push('--limit', String(input.limit));
    if (input.folder === undefined) return command;
    const folder = normalizeSafeOutputPath(input.folder);
    if (!folder) throw new Error('DeepSec requires a folder path relative to the repository.');
    return [...command, '--filter', `${folder}/`];
  }
  if (input.mode === 'staged') return [...command, '--diff-staged'];
  if (input.mode === 'working_tree') return [...command, '--diff-working'];
  // Happier owns these paths, including untracked and normally ignored files.
  return [...command, '--files-from', requirePath(input.filesFromPath, 'filesFromPath'), '--no-ignore'];
}
