import type { AgentSessionOpenRequest } from './session.js';
import {
  ACP_WRITE_LIKE_PERMISSION_KINDS,
  isSessionPermissionShellToolName,
  parseSessionPermissionToolIdentifier,
  resolveAcpToolPermissionPolicy,
} from './projections.js';

type Permission = ReturnType<typeof resolveAcpToolPermissionPolicy>[string];

/** Native tools outside the mode maps that cannot change files. */
const OTHER_NON_WRITING_PERMISSIONS = ['webfetch', 'websearch', 'codesearch', 'skill', 'todowrite', 'todoread', 'lsp',
  'opencode_list_mcp_resources', 'opencode_read_mcp_resource'];
/** Checks around a call, not tools: without the tool's own permission they open nothing. */
const GUARD_PERMISSIONS: readonly string[] = ACP_WRITE_LIKE_PERMISSION_KINDS;

export function sanitizeOpenCodeStyleMcpName(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '_');
}

export function resolveOpenCodeStylePermissions(
  permissionMode: string | null | undefined,
  workspaceWrites?: NonNullable<AgentSessionOpenRequest['configuration']>['workspaceWrites'],
): Readonly<Record<string, Permission>> {
  const permissions = resolveAcpToolPermissionPolicy(permissionMode);
  if (workspaceWrites === 'allow' || workspaceWrites === undefined) return permissions;
  if (workspaceWrites === 'ask') {
    const askPermissions = resolveAcpToolPermissionPolicy('default');
    return Object.fromEntries(Object.entries(permissions).map(([name, action]) =>
      [name, action === 'allow' ? askPermissions[name] ?? askPermissions['*']! : action]));
  }
  // The last matching rule decides, so the catch-all comes first and denies: a shell, child Agent or later tool
  // stays denied under whatever name this version gives it. Tools that cannot change files keep the mode's answer.
  const readOnly = resolveAcpToolPermissionPolicy('read-only');
  return {
    '*': 'deny',
    ...Object.fromEntries(Object.entries(permissions).filter(([name]) => name !== '*').map(([name, action]) =>
      [name, readOnly[name] === 'allow' || GUARD_PERMISSIONS.includes(name) ? action : 'deny'])),
    ...Object.fromEntries(OTHER_NON_WRITING_PERMISSIONS.map(name => [name, permissions['*']!])),
    // Named as well, because an environment policy merges into the person's config in that config's order.
    patch: 'deny', apply_patch: 'deny', multiedit: 'deny',
  };
}

/** Listed names these programs govern under another permission. Their versions differ for the shell and child Agents. */
const NATIVE_PERMISSIONS: ReadonlyMap<string, readonly string[]> = new Map<string, readonly string[]>([
  ...['task', 'agent', 'subagent'].map(name => [name, ['task', 'subagent']] as const),
  // One permission covers every tool that changes files.
  ...['edit', 'write', 'patch', 'multiedit', 'apply_patch'].map(name => [name, ['edit']] as const),
  ['ls', ['list', 'ls']],
  ['askuserquestion', ['question']],
]);

/** Only the listed native tools, each with the mode's answer. The last match decides, so the catch-all comes first. */
export function restrictOpenCodeStylePermissionsToListedTools(
  permissions: Readonly<Record<string, Permission>>,
  allowedTools: readonly string[],
): Readonly<Record<string, Permission>> {
  const answer = (name: string) => permissions[name] ?? permissions['*'] ?? 'ask';
  const listed: Record<string, Permission> = { '*': 'deny' };
  for (const guard of GUARD_PERMISSIONS) listed[guard] = answer(guard);
  const unscoped = new Set<string>();
  for (const identifier of allowedTools) {
    const { name: listedName, spec } = parseSessionPermissionToolIdentifier(identifier);
    const name = listedName.toLowerCase();
    // MCP tools come from the host's catalog. These programs would read a wildcard as a pattern; the host does not.
    if (name.startsWith('mcp__') || /[*?]/.test(name)) continue;
    // Their `execute` runs programs that call other tools, so a listed shell never opens it.
    for (const permission of isSessionPermissionShellToolName(name) ? ['bash', 'shell'] : NATIVE_PERMISSIONS.get(name) ?? [name]) {
      if (spec === undefined) unscoped.add(permission);
      // Only the host reads a scope such as one command or folder, so it is asked for each call.
      listed[permission] = unscoped.has(permission) || answer(permission) === 'deny' ? answer(permission) : 'ask';
    }
  }
  return listed;
}

/** The person's own name for a tool in an exclusive list, so the host finds it there; otherwise the program's name. */
export function resolveListedOpenCodeStyleToolName(
  tool: string,
  toolPolicy: Pick<NonNullable<AgentSessionOpenRequest['configuration']>, 'allowedTools' | 'unlistedTools'> | undefined,
): string {
  if (toolPolicy?.unlistedTools !== 'deny') return tool;
  const allowed = toolPolicy.allowedTools ?? [];
  if (allowed.some(identifier => identifier.toLowerCase() === tool)) return tool;
  const permissions = NATIVE_PERMISSIONS.get(tool) ?? [tool];
  return allowed.find(identifier => NATIVE_PERMISSIONS.get(identifier.toLowerCase())
    ?.some(permission => permissions.includes(permission))) ?? tool;
}

/**
 * Hands the model a refusal as the tool's answer and goes on. Without it these programs end the turn over ACP, where a
 * refusal has no message, and drop a turn whose other waiting calls they refuse themselves.
 */
export const OPEN_CODE_STYLE_CONTINUE_AFTER_REJECT_CONFIG = Object.freeze({
  experimental: Object.freeze({ continue_loop_on_deny: true }),
});

export function buildOpenCodeStyleMcpPermissionEntries(
  policy: AgentSessionOpenRequest['mcpToolPolicy'],
  servers: readonly Readonly<{ originalName?: string; projectedName: string }>[],
): ReadonlyArray<readonly [string, Permission]> {
  return servers.flatMap(({ originalName, projectedName }) => {
    if (!originalName || originalName === 'happier' || !Object.hasOwn(policy ?? {}, originalName)) return [];
    const entry = policy![originalName]!;
    const alias = sanitizeOpenCodeStyleMcpName(projectedName);
    // Keep Allow on the host permission path so it can still be revoked.
    const action = (value: 'off' | 'allow' | 'ask' | 'deny'): Permission =>
      value === 'off' || value === 'deny' ? 'deny' : 'ask';
    const tools = new Map<string, Permission>();
    for (const [tool, value] of Object.entries(entry.tools)) {
      const name = `${alias}_${sanitizeOpenCodeStyleMcpName(tool)}`;
      tools.set(name, tools.has(name) ? 'deny' : action(value));
    }
    return [[`${alias}_*`, action(entry.unlisted)] as const, ...tools];
  });
}
