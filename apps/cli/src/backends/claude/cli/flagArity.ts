const printFlags = ['-p', '--print'];
export const CLAUDE_CONTINUE_FLAGS = ['--continue', '-c'] as const;

export function isClaudeCliPrintFlag(arg: string): boolean {
    const [flag] = arg.split('=', 1);
    return printFlags.includes(flag);
}

export function isClaudeCliContinueFlag(arg: string): boolean {
    return CLAUDE_CONTINUE_FLAGS.some((flag) => flag === arg);
}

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
    ...printFlags,
    '--plugin-dir',
    '--plugin-url',
    '--remote-control-session-name-prefix',
    '--session-id',
    '--setting-sources',
    '--settings',
    '--system-prompt',
    '--tools',
]);

const flagsWithOptionalValue = new Set<string>(['--resume', '-r']);

export function claudeCliFlagHasRequiredValue(flag: string): boolean {
    return flagsWithRequiredValue.has(flag);
}

export function claudeCliFlagHasOptionalValue(flag: string): boolean {
    return flagsWithOptionalValue.has(flag);
}

export function claudeCliFlagCanConsumeNextArg(flag: string, nextArg: string | undefined): boolean {
    if (nextArg === undefined) return false;
    if (claudeCliFlagHasRequiredValue(flag)) return true;
    return claudeCliFlagHasOptionalValue(flag) && !nextArg.startsWith('-');
}

/** Find a bare word that would launch Claude without an explicit print or continuation option. */
export function findImplicitClaudeCliPositional(args: readonly string[]): string | null {
    let positional: string | null = null;
    for (let index = 0; index < args.length; index += 1) {
        const arg = args[index];
        if (arg === '--') break;
        if (isClaudeCliPrintFlag(arg) || isClaudeCliContinueFlag(arg)) return null;
        if (arg.startsWith('-')) {
            if (claudeCliFlagCanConsumeNextArg(arg, args[index + 1])) index += 1;
            continue;
        }
        positional ??= arg;
    }
    return positional;
}
