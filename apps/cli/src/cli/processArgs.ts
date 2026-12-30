// Every command and test loads this file through its configuration. Keep it free of package imports.
function isCliEntrypointPath(arg: string): boolean {
    const normalized = String(arg ?? '').trim().replaceAll('\\', '/');
    if (!normalized) return false;
    const relativeNormalized = normalized.replace(/^\.\//, '');
    return (
        normalized.endsWith('/package-dist/index.mjs') ||
        normalized.endsWith('/dist/index.mjs') ||
        normalized.endsWith('/apps/cli/src/index.ts') ||
        relativeNormalized === 'src/index.ts' ||
        relativeNormalized === 'apps/cli/src/index.ts'
    );
}

export function normalizeCliArgv(argv: readonly string[]): string[] {
    if (argv.length === 0) return [];
    return isCliEntrypointPath(argv[0] ?? '') ? [...argv.slice(1)] : [...argv];
}

export function readCliProcessArgs(argv: readonly string[] = process.argv): string[] {
    return normalizeCliArgv(argv.slice(2));
}

export function isTopLevelHelpRequest(args: readonly string[]): boolean {
    return args.length === 1 && (args[0] === '--help' || args[0] === '-h');
}

export function isFamilyHelpRequest(args: readonly string[]): boolean {
    if (args.length < 2 || args[0]?.startsWith('-')) return false;
    const controls = argvBeforeOptionTerminator(normalizeMcpServerAddArgv(args));
    return controls[1] === 'help' || controls.slice(1).some((arg) => arg === '--help' || arg === '-h');
}

export function normalizeMcpServerAddArgv(args: readonly string[]): readonly string[] {
    if ((args[0] !== 'mcp' && args[0] !== 'bridge') || args[1] !== 'servers' || args[2] !== 'add') return args;

    const normalized = args.slice(0, 3);
    for (let index = 3; index < args.length; index += 1) {
        const token = args[index]!;
        if (token === '--') {
            normalized.push(...args.slice(index));
            break;
        }
        // The split spelling consumes the child argument literally.
        const next = args[index + 1];
        if (token === '--arg' && next !== undefined) {
            normalized.push(`--arg=${next}`);
            index += 1;
        } else {
            normalized.push(token);
        }
    }
    return normalized;
}

export const ROOT_PROMPT_FLAG = '--prompt';

export function isRootPromptFlag(arg: string): boolean {
    return arg === ROOT_PROMPT_FLAG || arg.startsWith(`${ROOT_PROMPT_FLAG}=`);
}

/** Everything following `--` is caller-owned positional input. */
export function argvBeforeOptionTerminator(argv: readonly string[]): readonly string[] {
    const terminatorIndex = argv.indexOf('--');
    return terminatorIndex < 0 ? argv : argv.slice(0, terminatorIndex);
}

export function isPlainTerminalCommand(args: readonly string[]): boolean {
  return !argvBeforeOptionTerminator(args)
    .some(arg => arg === '--help' || arg === '-h' || arg === '--version' || arg === '-v' || arg === '--json' || arg === '--tmux');
}
