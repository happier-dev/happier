import { argvOptionIndices } from '@/cli/commands/shared/argvFlags';
import { claudeCliFlagCanConsumeNextArg } from '@/backends/claude/cli/flagArity';
import type { PermissionIntent } from '@happier-dev/agents';
import { parsePermissionIntentAlias } from '@happier-dev/agents';

/**
 * Infer the canonical permission intent from Claude Code CLI args.
 *
 * This is used for local terminal-started sessions where the user may pass Claude-native flags
 * (e.g. `--dangerously-skip-permissions`, `--permission-mode acceptEdits`).
 *
 * Returns `null` when no supported flag is found.
 */
export function inferPermissionIntentFromClaudeArgs(args?: readonly string[]): PermissionIntent | null {
    const input = args ?? [];
    let inferred: PermissionIntent | null = null;

    for (const i of argvOptionIndices(input, claudeCliFlagCanConsumeNextArg)) {
        const arg = input[i];

        if (arg === '--dangerously-skip-permissions') {
            inferred = 'yolo';
            continue;
        }

        if (arg === '--permission-mode') {
            const next = i + 1 < input.length ? input[i + 1] : undefined;
            if (next && !next.startsWith('-')) {
                const parsed = parsePermissionIntentAlias(next);
                if (parsed) inferred = parsed;
            }
            continue;
        }

        if (arg.startsWith('--permission-mode=')) {
            const rawValue = arg.slice('--permission-mode='.length).trim();
            if (rawValue) {
                const parsed = parsePermissionIntentAlias(rawValue);
                if (parsed) inferred = parsed;
            }
        }
    }

    return inferred;
}
