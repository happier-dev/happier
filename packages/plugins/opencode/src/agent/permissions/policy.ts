import {
  buildOpenCodeStyleMcpPermissionEntries,
  resolveOpenCodeStylePermissions,
  sanitizeOpenCodeStyleMcpName,
  type AgentSessionOpenRequest,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { listHappierToolAutoApprovedNameSpellingsV1 } from '@happier-dev/plugin-sdk/agents/runtime';

export type OpenCodePermissionValue =
  ReturnType<typeof resolveOpenCodeStylePermissions>[string];

function toRuleset(permissions: Readonly<Record<string, OpenCodePermissionValue>>) {
  return Object.entries(permissions).map(([permission, action]) => ({ permission, pattern: '*', action }));
}

export function buildOpenCodeSessionPermissionRuleset(
  permissionMode: string | null | undefined,
  workspaceWrites?: NonNullable<AgentSessionOpenRequest['configuration']>['workspaceWrites'],
): ReadonlyArray<Readonly<{ permission: string; pattern: string; action: OpenCodePermissionValue }>> {
  return toRuleset(resolveOpenCodeStylePermissions(permissionMode, workspaceWrites));
}

export function buildOpenCodeSessionScopedPermissionRuleset(
  permissionMode: string | null | undefined,
  projection: Readonly<{
    registrations: readonly Readonly<{ projectedName: string; originalName?: string }>[];
    requiredHappierServerName: string | null;
  }>,
  mcpToolPolicy?: AgentSessionOpenRequest['mcpToolPolicy'],
  workspaceWrites?: NonNullable<AgentSessionOpenRequest['configuration']>['workspaceWrites'],
): ReadonlyArray<Readonly<{ permission: string; pattern: string; action: OpenCodePermissionValue }>> {
  const permissions = resolveOpenCodeStylePermissions(permissionMode, workspaceWrites);
  const ownAction = permissions['*'];
  return Object.freeze([
    ...toRuleset(permissions),
    { permission: 'happier-session-*', pattern: '*', action: 'deny' as const },
    ...projection.registrations.map(({ projectedName }) => ({
      permission: `${sanitizeOpenCodeStyleMcpName(projectedName)}_*`, pattern: '*', action: ownAction,
    })),
    ...buildOpenCodeMcpPermissionRules(mcpToolPolicy, projection.registrations),
    ...(projection.requiredHappierServerName
      ? listHappierToolAutoApprovedNameSpellingsV1(`${sanitizeOpenCodeStyleMcpName(projection.requiredHappierServerName)}_`).map((permission) => ({
          permission,
          pattern: '*',
          action: 'allow' as const,
        }))
      : []),
  ]);
}

export function buildOpenCodeMcpPermissionRules(
  policy: AgentSessionOpenRequest['mcpToolPolicy'],
  servers: readonly Readonly<{ originalName?: string; projectedName: string }>[],
): ReadonlyArray<Readonly<{ permission: string; pattern: string; action: OpenCodePermissionValue }>> {
  return buildOpenCodeStyleMcpPermissionEntries(policy, servers).map(([permission, action]) => ({
    permission, pattern: '*', action,
  }));
}

export function buildOpenCodePermissionEnv(
  permissionMode: string | null | undefined,
  workspaceWrites?: NonNullable<AgentSessionOpenRequest['configuration']>['workspaceWrites'],
): Readonly<Record<string, string>> {
  return {
    OPENCODE_PERMISSION: JSON.stringify(resolveOpenCodeStylePermissions(permissionMode, workspaceWrites)),
  };
}
