import { countClaudeCliOptionValues } from '@happier-dev/agents/cli/claude-argv';
import { assertClaudeMcpConfigArgsSafeForDirectSpawn } from '../../mcp/materializeConfigArgs.js';

export type ClaudeTerminalSpawnOptionOverrides = Readonly<{
    model?: string | null;
    fallbackModel?: string | null;
    customSystemPrompt?: string | null;
    appendSystemPrompt?: string | null;
}>;

export type ClaudeTerminalUserArgPartition = Readonly<{
    flagArgs: string[];
    positionalArgs: string[];
    trailingPermissionFlagArgs: string[];
}>;

export const CLAUDE_TERMINAL_YOLO_ALLOW_FLAG = '--allow-dangerously-skip-permissions';

function normalizeNonEmptyString(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
}

function readInlineFlagValue(arg: string, flag: string): string | undefined {
    const prefix = `${flag}=`;
    return arg.startsWith(prefix) ? arg.slice(prefix.length) : undefined;
}

export function parseClaudeTerminalRawSpawnOptionOverrides(
    args: readonly string[] | undefined,
): Required<ClaudeTerminalSpawnOptionOverrides> {
    const input = args ?? [];
    let model: string | null = null;
    let fallbackModel: string | null = null;
    let customSystemPrompt: string | null = null;
    let appendSystemPrompt: string | null = null;

    for (let index = 0; index < input.length; index += 1) {
        const arg = input[index];
        if (arg === '--') break;
        const valueCount = countClaudeCliOptionValues(input, index, 'terminalPositionalPrompt');
        const equals = arg.indexOf('=');
        const flag = equals < 0 ? arg : arg.slice(0, equals);
        const value = equals < 0 ? (valueCount > 0 ? input[index + 1] : undefined) : arg.slice(equals + 1);
        index += valueCount;
        if (value === undefined) continue;
        const normalized = normalizeNonEmptyString(value) || null;
        if (flag === '--model') model = normalized;
        if (flag === '--fallback-model') fallbackModel = normalized;
        if (flag === '--system-prompt') customSystemPrompt = normalized;
        if (flag === '--append-system-prompt') appendSystemPrompt = normalized;
    }

    return { model, fallbackModel, customSystemPrompt, appendSystemPrompt };
}

export function isClaudeTerminalManagedSpawnOptionFlag(arg: string): boolean {
    return (
        arg === '--model' ||
        arg === '--fallback-model' ||
        arg === '--system-prompt' ||
        arg === '--append-system-prompt'
    );
}

export function isClaudeTerminalInlineManagedSpawnOptionFlag(arg: string): boolean {
    return (
        readInlineFlagValue(arg, '--model') !== undefined ||
        readInlineFlagValue(arg, '--fallback-model') !== undefined ||
        readInlineFlagValue(arg, '--system-prompt') !== undefined ||
        readInlineFlagValue(arg, '--append-system-prompt') !== undefined
    );
}

export function partitionClaudeTerminalUserArgs(args: readonly string[] | undefined): ClaudeTerminalUserArgPartition {
    const flagArgs: string[] = [];
    const positionalArgs: string[] = [];
    let trailingPermissionFlagArgs: string[] = [];

    if (!args) {
        return { flagArgs, positionalArgs, trailingPermissionFlagArgs };
    }
    assertClaudeMcpConfigArgsSafeForDirectSpawn(args, 'terminalPositionalPrompt');

    for (let index = 0; index < args.length; index += 1) {
        const arg = args[index];
        if (arg === '--') {
            positionalArgs.push(...args.slice(index + 1));
            break;
        }
        const valueCount = countClaudeCliOptionValues(args, index, 'terminalPositionalPrompt');
        if (arg === CLAUDE_TERMINAL_YOLO_ALLOW_FLAG) {
            continue;
        }
        if (arg === '--dangerously-skip-permissions') {
            trailingPermissionFlagArgs = ['--permission-mode', 'bypassPermissions'];
            continue;
        }
        if (arg === '--permission-mode') {
            const nextArg = index + 1 < args.length ? args[index + 1] : undefined;
            if (typeof nextArg === 'string' && !nextArg.startsWith('-')) {
                trailingPermissionFlagArgs = ['--permission-mode', nextArg];
                index += 1;
                continue;
            }
        }
        if (arg.startsWith('--permission-mode=')) {
            const normalizedValue = arg.slice('--permission-mode='.length).trim();
            if (normalizedValue) {
                trailingPermissionFlagArgs = ['--permission-mode', normalizedValue];
                continue;
            }
        }
        if (isClaudeTerminalInlineManagedSpawnOptionFlag(arg)) {
            continue;
        }
        if (isClaudeTerminalManagedSpawnOptionFlag(arg)) {
            index += valueCount;
            continue;
        }
        if (arg.startsWith('-')) {
            flagArgs.push(...args.slice(index, index + valueCount + 1));
            index += valueCount;
            continue;
        }
        positionalArgs.push(arg);
    }

    return { flagArgs, positionalArgs, trailingPermissionFlagArgs };
}
