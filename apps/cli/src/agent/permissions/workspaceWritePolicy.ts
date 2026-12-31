import { type RoleWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';

import { canonicalAbsolutePathsEqual } from '@/utils/path/expandHomeDirPath';
import { extractShellCommand } from '@happier-dev/protocol/activity/shellCommand';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { isActionWorkspaceWriteV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { resolveHappierActionInvocation } from '@/agent/tools/happierTools/resolveHappierActionForMcpToolName';
import { resolveAgentRequestKind } from './requestKind';
import { isSharedPermissionSafeToolName, isSharedPermissionWriteLikeToolName } from './permissionTaxonomy';
import { isReadingShellCommandAllowed } from './shellCommandAllowlist';

// The workspace ceiling never inherits approval grants.
const READ_ONLY_SHELL_PATTERNS: Array<{ kind: 'exact' | 'prefix'; value: string }> = [
    { kind: 'exact', value: 'pwd' },
    { kind: 'prefix', value: 'ls' },
    { kind: 'prefix', value: 'cat' },
];

const GIT_EXACT_READ_ARGUMENTS: Readonly<Record<string, readonly string[]>> = {
    branch: ['--show-current'],
    'rev-parse': ['--show-toplevel'],
};

const GIT_REVIEW_SUBCOMMANDS = new Set(['log', 'diff', 'show']);

export const READ_ONLY_WORKSPACE_SHELL_COMMANDS: readonly string[] = [
    ...READ_ONLY_SHELL_PATTERNS.map(({ value }) => value),
    'echo', 'printf',
    'git status',
    ...Array.from(GIT_REVIEW_SUBCOMMANDS, command => `git ${command}`),
    ...Object.entries(GIT_EXACT_READ_ARGUMENTS).map(([command, args]) => `git ${command} ${args.join(' ')}`),
];

const GIT_READ_OPTIONS = new Set([
    '-p', '--patch', '--no-patch', '--stat', '--name-only', '--name-status',
    '--oneline', '--decorate', '--no-ext-diff', '--no-textconv', '--no-color', '--numstat', '--shortstat', '--summary', '--check',
    '-w', '-b', '--ignore-all-space', '--ignore-space-change', '-M', '--find-renames', '--no-renames', '--function-context',
]);

const GIT_LOG_OPTIONS = new Set(['--graph', '--all', '--reverse', '--follow', '--no-merges']);

/** Git runs programs named by the folder it starts in, so only the Run's own folder counts. */
function isRunFolder(path: unknown, cwd: string | undefined): boolean {
    if (typeof path !== 'string' || !path || !cwd || path.split(/[\\/]/).includes('..')) return false;
    try {
        return canonicalAbsolutePathsEqual(realpathSync.native(resolve(cwd, path)), realpathSync.native(cwd));
    } catch {
        return false;
    }
}

function readRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function startsInRunFolder(cwd: string | undefined, toolInput: unknown): boolean {
    const input = readRecord(toolInput);
    // The same two places extractShellCommand reads the command from.
    return [input, readRecord(readRecord(input.toolCall).rawInput)]
        .flatMap(call => [call.cwd, call.Cwd, call.workingDirectory, call.working_directory, call.workdir])
        .every(folder => folder === undefined || folder === null || folder === '' || isRunFolder(folder, cwd));
}

function isGitReadCommand(argv: readonly string[], cwd: string | undefined): boolean {
    if (argv[0] !== 'git') return false;
    let subcommandIndex = 1;
    if (argv[subcommandIndex] === '--no-pager') subcommandIndex++;
    if (argv[subcommandIndex] === '-C') {
        if (!isRunFolder(argv[subcommandIndex + 1], cwd)) return false;
        subcommandIndex += 2;
        if (subcommandIndex === 3 && argv[subcommandIndex] === '--no-pager') subcommandIndex++;
    }
    const subcommand = argv[subcommandIndex];
    const args = argv.slice(subcommandIndex + 1);
    const exact = Object.hasOwn(GIT_EXACT_READ_ARGUMENTS, subcommand) ? GIT_EXACT_READ_ARGUMENTS[subcommand] : undefined;
    if (exact) return args.length === exact.length && args.every((word, i) => word === exact[i]);
    if (subcommand === 'status') return true;
    if (!GIT_REVIEW_SUBCOMMANDS.has(subcommand)) return false;

    for (let i = subcommandIndex + 1; i < argv.length; i++) {
        const word = argv[i];
        if (!word) return false;
        if (word === '--') return argv.slice(i + 1).every(path => path.length > 0);
        if (!word.startsWith('-')) continue;
        if (GIT_READ_OPTIONS.has(word) || /^(?:--unified=|-U)[0-9]+$|^--(?:stat|format|pretty|date|since|until|after|before|author|grep)=/.test(word)) continue;

        if (subcommand === 'diff' && ['--cached', '--staged', '--merge-base'].includes(word)) continue;

        if (subcommand === 'log') {
            if (GIT_LOG_OPTIONS.has(word) || /^(?:--max-count=|-n?)[0-9]+$/.test(word)) continue;
            if ((word === '-n' || word === '--max-count') && /^[0-9]+$/.test(argv[i + 1] ?? '')) {
                i++;
                continue;
            }
        }
        // Git accepts abbreviated long options. Match the full names explicitly.
        return false;
    }

    return true;
}

export function isReadOnlyWorkspaceShellCommand(command: string, cwd?: string, toolInput?: unknown): boolean {
    const gitMayRun = startsInRunFolder(cwd, toolInput);
    const patterns = gitMayRun ? [...READ_ONLY_SHELL_PATTERNS, { kind: 'prefix' as const, value: 'git status' }] : READ_ONLY_SHELL_PATTERNS;
    return isReadingShellCommandAllowed(command, patterns, argv => {
        if (argv[0] === 'echo') return true;
        if (argv[0] === 'printf') {
            const format = argv[1];
            // Literal text, string substitution and a literal percent. Bash's %n and -v assign variables.
            return format !== undefined && !format.startsWith('-') && /^(?:[^%]|%[%s])*$/.test(format);
        }
        return gitMayRun && isGitReadCommand(argv, cwd);
    });
}

const GIT_GLOBAL_OPTS = String.raw`(?:\s+(?:-(?:C|c)\s+(?:'[^']*'|"[^"]*"|\S+)|--(?:git-dir|work-tree|namespace|config-env|super-prefix)(?:=|\s+)(?:'[^']*'|"[^"]*"|\S+)|-[^\s]+|--[^\s]+))*`;

const OUTWARD_OR_DESTRUCTIVE_SHELL_PATTERNS: readonly RegExp[] = [
    // Outward git / remote-mutating / destructive git operations (including global options like -C, -c, --git-dir)
    new RegExp(String.raw`\bgit\b${GIT_GLOBAL_OPTS}\s+push\b`, 'i'),
    new RegExp(String.raw`\bgit\b${GIT_GLOBAL_OPTS}\s+remote\s+(?:add|remove|rm|set-url|rename)\b`, 'i'),
    new RegExp(String.raw`\bgit\b${GIT_GLOBAL_OPTS}\s+tag\b[^\n]*(?:\s-[a-z]*[fd]|\s--(?:force|delete)\b)`, 'i'),
    new RegExp(String.raw`\bgit\b${GIT_GLOBAL_OPTS}\s+reset\s+--hard\b`, 'i'),
    new RegExp(String.raw`\bgit\b${GIT_GLOBAL_OPTS}\s+clean\b[^\n]*(?:\s-[a-z]*f|\s--force\b)`, 'i'),
    // Destructive filesystem / privilege escalation
    /\brm\b[^\n]*(?:-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r|--recursive\b[^\n]*--force\b|--force\b[^\n]*--recursive\b)/i,
    /\b(?:mkfs(?:\.[a-z0-9]+)?|dd\s+if=|sudo|su|shutdown|reboot)\b/i,
    // External HTTP / API / social writes
    /\bcurl\b[^\n]*(?:(?:-X|--request)(?:\s*=\s*|\s*)(?:POST|PUT|PATCH|DELETE)\b|--json(?:\s|=|$)|(?:\s)(?:-d|--data(?:-(?:raw|binary|urlencode|ascii))?|-F|--form(?:-string)?|-T|--upload-file)(?:\s|=|['"]|$))/i,
    /\bwget\b[^\n]*(?:--post-data|--post-file|--method=(?:POST|PUT|PATCH|DELETE))/i,
    // GitHub / package / infra publish & outward write CLIs
    /\bgh\s+(?:pr\s+(?:create|merge|close|comment|review|edit)|issue\s+(?:create|close|comment|edit)|release\s+(?:create|delete|upload)|api\b[^\n]*(?:(?:-X|--method)(?:\s*=\s*|\s*)(?:POST|PUT|PATCH|DELETE)\b|\s(?:-f|-F|--raw-field)(?:\s|=)))/i,
    /\b(?:npm|pnpm|yarn|cargo)\s+publish\b/i,
    /\btwine\s+upload\b/i,
    /\bdocker\s+push\b/i,
    /\bkubectl\s+(?:apply|delete|patch|replace)\b/i,
    /\bterraform\s+(?:apply|destroy)\b/i,
    /\b(?:ssh|scp|rsync)\b/i,
];

/**
 * Returns true when a shell command performs an outward write (`git push`, external HTTP/API/social
 * POST/PUT/PATCH/DELETE, package/container/infra publish, remote transfer) or destructive shell
 * operation (`rm -rf`, `git reset --hard`, `git clean -f`, `sudo`, etc.) that must default to Ask
 * even under `safe-yolo` (workspace-write) Agent runs.
 */
export function isOutwardOrDestructiveShellCommand(command: string): boolean {
    const trimmed = String(command ?? '').trim();
    if (!trimmed) return true;
    const segments = trimmed.split(/(?:&&|\|\||;|\||\n)/);
    for (const segment of segments) {
        const normalized = segment.trim();
        if (!normalized) continue;
        if (OUTWARD_OR_DESTRUCTIVE_SHELL_PATTERNS.some((pattern) => pattern.test(normalized))) {
            return true;
        }
    }
    return OUTWARD_OR_DESTRUCTIVE_SHELL_PATTERNS.some((pattern) => pattern.test(trimmed));
}

export function isWorkspaceWriteDeniedByRole(input: Readonly<{
    workspaceWrites?: RoleWorkspaceWritesV1;
    toolName: string;
    toolInput?: unknown;
    cwd?: string;
    /** Classified by the canonical MCP policy owner, never by the tool spelling. */
    mcpEffectClass?: 'read' | 'write' | 'unknown';
}>): boolean {
    return input.workspaceWrites === 'deny' && isWorkspaceWriteEffectByRole(input);
}

export function isWorkspaceShellToolName(toolName: string): boolean {
    const normalized = toolName.trim().toLowerCase();
    return normalized === 'bash' || normalized === 'execute' || normalized === 'shell';
}

export function isWorkspaceWriteEffectByRole(input: Readonly<{
    toolName: string;
    toolInput?: unknown;
    cwd?: string;
    mcpEffectClass?: 'read' | 'write' | 'unknown';
}>): boolean {
    if (resolveAgentRequestKind(input.toolName) === 'user_action') return false;
    const invocation = resolveHappierActionInvocation({ toolName: input.toolName, input: input.toolInput });
    if (invocation) return isActionWorkspaceWriteV1(getActionSpec(invocation.actionId), invocation.input, isReadOnlyWorkspaceShellCommand);
    if (input.mcpEffectClass !== undefined) return input.mcpEffectClass !== 'read';
    if (isSharedPermissionSafeToolName(input.toolName)) return false;
    if (isWorkspaceShellToolName(input.toolName)) {
        const command = extractShellCommand(input.toolInput);
        return !command || !isReadOnlyWorkspaceShellCommand(command, input.cwd, input.toolInput);
    }
    return isSharedPermissionWriteLikeToolName(input.toolName);
}
