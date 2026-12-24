import {
  buildOpenCodeStyleMcpPermissionEntries,
  normalizeAcpPermissionIntent,
  type AgentPermissionIntent,
  resolveOpenCodeStylePermissions,
  restrictOpenCodeStylePermissionsToListedTools,
  sanitizeOpenCodeStyleMcpName,
  type AgentSessionOpenRequest,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import { listHappierToolAutoApprovedNameSpellingsV1 } from '@happier-dev/plugin-sdk/agents/runtime';

export type OpenCodePermissionValue =
  ReturnType<typeof resolveOpenCodeStylePermissions>[string];

export type OpenCodeToolPolicy = Pick<NonNullable<AgentSessionOpenRequest['configuration']>,
  'workspaceWrites' | 'allowedTools' | 'unlistedTools'>;

export function readOpenCodePermissionIntentChangeRefusal(
  launchMode: string | null | undefined,
  requestedIntent: AgentPermissionIntent | null,
): PluginDiagnosticData | undefined {
  if (normalizeAcpPermissionIntent(launchMode) === normalizeAcpPermissionIntent(requestedIntent)) return undefined;
  return {
    code: 'opencode_permission_intent_update_requires_provider_restart',
    severity: 'error',
    message: 'OpenCode server mode applies permission intent when its process is launched.',
  };
}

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
    registrations: readonly Readonly<{ projectedName: string; originalName?: string; enabledTools?: readonly string[] }>[];
    requiredHappierServerName: string | null;
  }>,
  mcpToolPolicy?: AgentSessionOpenRequest['mcpToolPolicy'],
  toolPolicy?: OpenCodeToolPolicy,
): ReadonlyArray<Readonly<{ permission: string; pattern: string; action: OpenCodePermissionValue }>> {
  const permissions = resolveOpenCodeStylePermissions(permissionMode, toolPolicy?.workspaceWrites);
  const listedOnly = toolPolicy?.unlistedTools === 'deny';
  const ownAction = resolveOpenCodeStylePermissions(permissionMode)['*']!;
  // Happier's own Actions keep the ceiling themselves. Only the host knows whether another server's tool writes.
  const serverAction = (originalName?: string) =>
    toolPolicy?.workspaceWrites === 'deny' && originalName !== 'happier' && ownAction === 'allow' ? 'ask' as const : ownAction;
  const rules = [
    ...toRuleset(listedOnly ? restrictOpenCodeStylePermissionsToListedTools(permissions, toolPolicy.allowedTools ?? []) : permissions),
    { permission: 'happier-session-*', pattern: '*', action: 'deny' as const },
    ...projection.registrations.map(({ projectedName, originalName }) => ({
      permission: `${sanitizeOpenCodeStyleMcpName(projectedName)}_*`, pattern: '*', action: serverAction(originalName),
    })),
    ...buildOpenCodeMcpPermissionRules(mcpToolPolicy, projection.registrations),
    ...(projection.requiredHappierServerName
      ? listHappierToolAutoApprovedNameSpellingsV1(`${sanitizeOpenCodeStyleMcpName(projection.requiredHappierServerName)}_`).map((permission) => ({
          permission,
          pattern: '*',
          action: 'allow' as const,
        }))
      : []),
  ];
  if (!listedOnly) return Object.freeze(rules);
  // Each server's rules shrink to the tools the host enabled, which keep the answer they would have had.
  const lastFirst = [...rules].reverse();
  const aliases = projection.registrations.map(({ projectedName }) => `${sanitizeOpenCodeStyleMcpName(projectedName)}_`);
  return Object.freeze([
    ...rules.filter(({ permission }) => !aliases.some(alias => permission.startsWith(alias))),
    ...projection.registrations.flatMap(({ enabledTools }, index) => [
      { permission: `${aliases[index]}*`, pattern: '*', action: 'deny' as const },
      ...(enabledTools ?? []).map(tool => {
        const permission = `${aliases[index]}${sanitizeOpenCodeStyleMcpName(tool)}`;
        return { permission, pattern: '*',
          action: lastFirst.find(rule => rule.permission === permission || rule.permission === `${aliases[index]}*`)!.action };
      }),
    ]),
  ]);
}

function buildOpenCodeMcpPermissionRules(
  policy: AgentSessionOpenRequest['mcpToolPolicy'],
  servers: readonly Readonly<{ originalName?: string; projectedName: string }>[],
): ReadonlyArray<Readonly<{ permission: string; pattern: string; action: OpenCodePermissionValue }>> {
  return buildOpenCodeStyleMcpPermissionEntries(policy, servers).map(([permission, action]) => ({
    permission, pattern: '*', action,
  }));
}

/** The Session rules for an ACP launch, which takes them only as one object at its start. */
export function buildOpenCodeAcpPermissions(
  request: Pick<AgentSessionOpenRequest, 'configuration' | 'mcpServers' | 'mcpToolPolicy'>,
): Readonly<Record<string, OpenCodePermissionValue>> {
  const registrations = Object.entries(request.mcpServers ?? {}).map(([name, { enabledTools }]) => ({
    originalName: name, projectedName: name, ...(enabledTools ? { enabledTools } : {}),
  }));
  const permissions: Record<string, OpenCodePermissionValue> = {};
  for (const { permission, action } of buildOpenCodeSessionScopedPermissionRuleset(request.configuration?.permissionIntent.value, {
    registrations, requiredHappierServerName: registrations.some(({ originalName }) => originalName === 'happier') ? 'happier' : null,
  }, request.mcpToolPolicy, request.configuration)) {
    // Rules for Happier's own tools count only under the name of a server in this launch. The rest would fill the environment.
    if (/^happ(?:ier|y)_/.test(permission)
      && !registrations.some(({ projectedName }) => permission.startsWith(`${sanitizeOpenCodeStyleMcpName(projectedName)}_`))) continue;
    // The last matching rule decides, so a repeated name moves to the end.
    delete permissions[permission];
    permissions[permission] = action;
  }
  return permissions;
}

export function buildOpenCodePermissionEnv(
  permissionMode: string | null | undefined,
  workspaceWrites?: NonNullable<AgentSessionOpenRequest['configuration']>['workspaceWrites'],
): Readonly<Record<string, string>> {
  return {
    OPENCODE_PERMISSION: JSON.stringify(resolveOpenCodeStylePermissions(permissionMode, workspaceWrites)),
  };
}
