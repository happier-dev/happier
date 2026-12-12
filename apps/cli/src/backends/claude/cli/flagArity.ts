export const CLAUDE_CONTINUE_FLAGS = ['--continue', '-c'] as const;
export const CLAUDE_RESUME_FLAGS = ['--resume', '-r'] as const;
const flagsWithRequiredValue = new Set<string>([
    '--agent',
    '--agents',
    '--append-system-prompt',
    '--autocompact',
    '--debug-file',
    '--effort',
    '--environment',
    '--fallback-model',
    '--input-format',
    '--json-schema',
    '--max-budget-usd',
    '--max-turns',
    '--model',
    '--name',
    '-n',
    '--output-format',
    '--permission-mode',
    '--permission-prompts',
    '--plugin-dir',
    '--plugin-url',
    '--remote-control-session-name-prefix',
    '--session-id',
    '--setting-sources',
    '--settings',
    '--system-prompt',
    '--system-prompt-snapshot',
]);

const legacyFlagsWithOptionalValue = new Set<string>(['--resume', '-r']);
const nativeOptionalAliases = new Map<string, string>([
    ['-d', '--debug'],
    ['-w', '--worktree'],
]);

const flagsWithOptionalValue = new Set<string>([
    ...legacyFlagsWithOptionalValue,
    ...nativeOptionalAliases.keys(),
    ...nativeOptionalAliases.values(),
    '--cloud',
    '--from-pr',
    '--prompt-suggestions',
    '--remote-control',
    '--teleport',
]);

const toolListFlags = new Set([
    '--allowedTools',
    '--allowed-tools',
    '--disallowedTools',
    '--disallowed-tools',
    '--tools',
]);

const flagsWithVariadicValue = new Set([
    ...toolListFlags,
    '--add-dir',
    '--betas',
    '--file',
    '--mcp-config',
]);

export function claudeCliFlagHasRequiredValue(flag: string): boolean {
    return flagsWithRequiredValue.has(flag);
}

export function claudeCliFlagHasOptionalValue(flag: string): boolean {
    return flagsWithOptionalValue.has(flag);
}

export function isClaudePrintFlag(flag: string): boolean {
    return flag === '--print' || flag === '-p';
}

export function isClaudeCliToolListOption(arg: string): boolean {
    return toolListFlags.has(arg.split('=', 1)[0]);
}

export function isClaudeCliVariadicOption(arg: string): boolean {
    return flagsWithVariadicValue.has(arg.split('=', 1)[0]);
}

export function countClaudeCliOptionValues(argv: readonly string[], optionIndex: number): number {
    const option = argv[optionIndex];
    const next = argv[optionIndex + 1];
    if (next === undefined || next === '--' || option.includes('=')) return 0;

    if (isClaudeCliVariadicOption(option)) {
        let count = 1;
        while (optionIndex + count + 1 < argv.length) {
            const value = argv[optionIndex + count + 1];
            // Claude treats a lone dash as an operand, even inside a variadic option.
            if (value.length > 1 && value.startsWith('-')) break;
            count += 1;
        }
        return count;
    }

    if (option === '--permission-mode' && next.startsWith('-')) return 0;
    if (claudeCliFlagHasRequiredValue(option)) return 1;
    return (claudeCliFlagHasOptionalValue(option) || isClaudePrintFlag(option)) && !next.startsWith('-') ? 1 : 0;
}

/** Legacy terminal launches take one operand and treat most optional flags as switches. */
export function countClaudeTerminalOptionValues(argv: readonly string[], optionIndex: number): number {
    const option = argv[optionIndex];
    if (claudeCliFlagHasOptionalValue(option) && !legacyFlagsWithOptionalValue.has(option)) return 0;
    return Math.min(1, countClaudeCliOptionValues(argv, optionIndex));
}

/** Keep a native optional operand attached when a later launch returns to legacy arity. */
export function formatClaudeOptionalValueForRelaunch(flag: string, value: string): string | null {
    if (!claudeCliFlagHasOptionalValue(flag) || legacyFlagsWithOptionalValue.has(flag)) return null;
    return `${nativeOptionalAliases.get(flag) ?? flag}=${value}`;
}

/** Includes Happier's Claude wrapper options while parsing the original session invocation. */
export function countClaudeSessionOptionValues(
    argv: readonly string[],
    optionIndex: number,
): number {
    if (argv[optionIndex] === '--js-runtime' || argv[optionIndex] === '--prompt') {
        const value = argv[optionIndex + 1];
        return value && !value.startsWith('-') ? 1 : 0;
    }
    return countClaudeCliOptionValues(argv, optionIndex);
}

export function countClaudeTerminalSessionOptionValues(argv: readonly string[], optionIndex: number): number {
    const option = argv[optionIndex];
    return option === '--js-runtime' || option === '--prompt'
        ? countClaudeSessionOptionValues(argv, optionIndex)
        : countClaudeTerminalOptionValues(argv, optionIndex);
}

/** Native print and continuation options are deliberate Session starts. */
export function isClaudeExplicitLaunchOption(arg: string): boolean {
    const [option] = arg.split('=', 1);
    return isClaudePrintFlag(option)
        || CLAUDE_CONTINUE_FLAGS.some((flag) => flag === option)
        || CLAUDE_RESUME_FLAGS.some((flag) => flag === option);
}
