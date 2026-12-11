import { argvBeforeOptionTerminator } from '@/cli/commands/shared/argvFlags';

const flagsWithRequiredValue = new Set<string>([
    '--add-dir',
    '--agent',
    '--agents',
    '--allowedTools',
    '--allowed-tools',
    '--append-system-prompt',
    '--betas',
    '--debug-file',
    '--disallowedTools',
    '--disallowed-tools',
    '--effort',
    '--fallback-model',
    '--file',
    '--input-format',
    '--json-schema',
    '--max-budget-usd',
    '--max-turns',
    '--mcp-config',
    '--model',
    '--name',
    '-n',
    '--output-format',
    '--permission-mode',
    '--plugin-dir',
    '--plugin-url',
    '--remote-control-session-name-prefix',
    '--session-id',
    '--setting-sources',
    '--settings',
    '--system-prompt',
    '--tools',
]);

export const CLAUDE_RESUME_FLAGS = ['--resume', '-r'] as const;
export const CLAUDE_CONTINUE_FLAGS = ['--continue', '-c'] as const;
const flagsWithOptionalValue = new Set<string>(CLAUDE_RESUME_FLAGS);

export function claudeCliFlagHasRequiredValue(flag: string): boolean {
    return flagsWithRequiredValue.has(flag);
}

export function claudeCliFlagHasOptionalValue(flag: string): boolean {
    return flagsWithOptionalValue.has(flag);
}

export function isClaudePrintFlag(flag: string): boolean {
    return flag === '--print' || flag === '-p';
}

export function claudeCliFlagCanConsumeNextArg(flag: string, nextArg: string | undefined): boolean {
    if (nextArg === undefined) return false;
    if (flag === '--permission-mode' && nextArg.startsWith('-')) return false;
    if (claudeCliFlagHasRequiredValue(flag)) return true;
    return (claudeCliFlagHasOptionalValue(flag) || isClaudePrintFlag(flag)) && !nextArg.startsWith('-');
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
            if (claudeCliFlagCanConsumeNextArg(arg, options[index + 1])) index += 1;
            continue;
        }
        positional ??= arg;
    }
    return positional;
}
