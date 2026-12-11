import { argvBeforeOptionTerminator } from '@/cli/commands/shared/argvFlags';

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

export const CLAUDE_RESUME_FLAGS = ['--resume', '-r'] as const;
export const CLAUDE_CONTINUE_FLAGS = ['--continue', '-c'] as const;

const flagsWithOptionalValue = new Set<string>([
    ...CLAUDE_RESUME_FLAGS,
    '--cloud',
    '--debug',
    '-d',
    '--from-pr',
    '--prompt-suggestions',
    '--remote-control',
    '--teleport',
    '--worktree',
    '-w',
]);

const flagsWithVariadicValue = new Set<string>([
    '--add-dir',
    '--allowedTools',
    '--allowed-tools',
    '--betas',
    '--disallowedTools',
    '--disallowed-tools',
    '--file',
    '--mcp-config',
    '--tools',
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

export function isClaudeCliVariadicOption(arg: string): boolean {
    return flagsWithVariadicValue.has(arg.split('=', 1)[0]);
}

export function countClaudeCliOptionValues(argv: readonly string[], optionIndex: number): number {
    const option = argv[optionIndex];
    const next = argv[optionIndex + 1];
    if (next === undefined || next === '--') return 0;

    if (isClaudeCliVariadicOption(option)) {
        let count = option.includes('=') ? 0 : 1;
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

/** Find a bare word that would launch Claude without an explicit print or continuation option. */
export function findImplicitClaudeCliPositional(args: readonly string[]): string | null {
    const options = argvBeforeOptionTerminator(args);
    const continuationFlags = new Set<string>([...CLAUDE_CONTINUE_FLAGS, ...CLAUDE_RESUME_FLAGS]);
    let positional: string | null = null;
    for (let index = 0; index < options.length; index += 1) {
        const arg = options[index];
        const [option] = arg.split('=', 1);
        if (isClaudePrintFlag(option) || continuationFlags.has(option)) return null;
        if (arg.startsWith('-')) {
            index += countClaudeCliOptionValues(options, index);
            continue;
        }
        positional ??= arg;
    }
    return positional;
}
