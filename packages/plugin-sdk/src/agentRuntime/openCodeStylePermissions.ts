import type { AgentSessionOpenRequest } from './session.js';
import { ACP_WRITE_LIKE_PERMISSION_KINDS, resolveAcpToolPermissionPolicy } from './projections.js';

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
  if (workspaceWrites !== 'deny') return permissions;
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
