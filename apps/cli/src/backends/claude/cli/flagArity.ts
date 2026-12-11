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

const flagsWithOptionalValue = new Set<string>([
    '--cloud',
    '--debug',
    '-d',
    '--from-pr',
    '--prompt-suggestions',
    '--remote-control',
    '--resume',
    '-r',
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
