import { extractShellCommand } from '@happier-dev/protocol/activity/shellCommand';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { resolveHappierActionForMcpToolName } from '@/agent/tools/happierTools/resolveHappierActionForMcpToolName';
import { resolveAgentRequestKind } from './requestKind';
import { isSharedPermissionSafeToolName, isSharedPermissionWriteLikeToolName } from './permissionTaxonomy';
import { isShellCommandAllowed } from './shellCommandAllowlist';

// Role ceilings never inherit approval grants. Diff/log prefixes can invoke writers.
const READ_ONLY_SHELL_PATTERNS: Array<{ kind: 'exact' | 'prefix'; value: string }> = [
    { kind: 'exact', value: 'pwd' },
    { kind: 'prefix', value: 'ls' },
    { kind: 'prefix', value: 'cat' },
    { kind: 'prefix', value: 'git status' },
    { kind: 'exact', value: 'git diff' },
    { kind: 'exact', value: 'git log' },
    { kind: 'exact', value: 'git log -n 3 --oneline' },
    { kind: 'exact', value: 'git branch --show-current' },
    { kind: 'exact', value: 'git rev-parse --show-toplevel' },
    { kind: 'exact', value: 'git --no-pager diff --no-ext-diff --no-textconv --stat' },
    { kind: 'exact', value: 'git --no-pager diff --no-ext-diff --no-textconv --name-only' },
];

export function isReadOnlyWorkspaceShellCommand(command: string): boolean {
    return isShellCommandAllowed(command, READ_ONLY_SHELL_PATTERNS);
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
    workspaceWrites?: 'allow' | 'deny';
    toolName: string;
    toolInput?: unknown;
    /** Classified by the canonical MCP policy owner, never by the tool spelling. */
    mcpEffectClass?: 'read' | 'write' | 'unknown';
}>): boolean {
    if (input.workspaceWrites !== 'deny' || resolveAgentRequestKind(input.toolName) === 'user_action') return false;
    const actionId = resolveHappierActionForMcpToolName({ toolName: input.toolName, input: input.toolInput });
    if (actionId) return getActionSpec(actionId).workspaceWrite === true;
    if (input.mcpEffectClass !== undefined) return input.mcpEffectClass !== 'read';
    if (isSharedPermissionSafeToolName(input.toolName)) return false;
    const normalized = input.toolName.trim().toLowerCase();
    if (normalized === 'bash' || normalized === 'execute' || normalized === 'shell') {
        const command = extractShellCommand(input.toolInput);
        return !command || !isReadOnlyWorkspaceShellCommand(command);
    }
    return isSharedPermissionWriteLikeToolName(input.toolName);
}
