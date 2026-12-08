import type { AgentSessionOpenRequest } from './session.js';
import { resolveAcpToolPermissionPolicy } from './projections.js';

type Permission = ReturnType<typeof resolveAcpToolPermissionPolicy>[string];

export function sanitizeOpenCodeStyleMcpName(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '_');
}

export function resolveOpenCodeStylePermissions(
  permissionMode: string | null | undefined,
  workspaceWrites?: NonNullable<AgentSessionOpenRequest['configuration']>['workspaceWrites'],
): Readonly<Record<string, Permission>> {
  const permissions = resolveAcpToolPermissionPolicy(permissionMode);
  if (workspaceWrites !== 'deny') return permissions;
  // Shell and native child Agents can also modify the workspace.
  return { ...permissions, edit: 'deny', write: 'deny', patch: 'deny',
    apply_patch: 'deny', multiedit: 'deny', bash: 'deny', task: 'deny' };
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
