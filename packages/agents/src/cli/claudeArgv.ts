export const CLAUDE_CLI_DIRECTORY_FLAGS = ['-C', '--cd'] as const;

const requiredOptions = new Set([
  '--agent', '--agents', '--append-system-prompt', '--append-system-prompt-file', '--autocompact',
  '--debug-file', '--effort', '--environment', '--fallback-model', '--input-format', '--json-schema',
  '--max-budget-usd', '--max-turns', '--model', '-n', '--name', '--output-format', '--permission-prompts',
  '--plugin-dir', '--plugin-url', '--remote-control-session-name-prefix', '--session-id', '--setting-sources',
  '--settings', '--system-prompt', '--system-prompt-file', '--system-prompt-snapshot',
]);

const optionalOptions = new Set([
  '--cloud', '-d', '--debug', '--from-pr', '-p', '--print', '--prompt-suggestions', '--remote-control',
  '-r', '--resume', '--teleport', '-w', '--worktree', '--permission-mode',
]);

const variadicOptions = new Set([
  '--add-dir', '--allowedTools', '--allowed-tools', '--betas', '--disallowedTools', '--disallowed-tools',
  '--file', '--mcp-config', '--tools',
]);

export function countClaudeCliOptionValues(args: readonly string[], index: number,
  policy: 'cli' | 'terminalPositionalPrompt' = 'cli'): number {
  const flag = args[index];
  const next = args[index + 1];
  if (!flag || next === undefined || next === '--') return 0;
  if (requiredOptions.has(flag)) return 1;

  if (variadicOptions.has(flag)) {
    // The terminal keeps one operand beside the flag so a following startup prompt stays positional.
    if (policy === 'terminalPositionalPrompt') return 1;
    let end = index + 2;
    while (end < args.length && (!args[end]!.startsWith('-') || args[end] === '-')) end++;
    return end - index - 1;
  }

  return optionalOptions.has(flag) && !next.startsWith('-') ? 1 : 0;
}
