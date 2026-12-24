import {
  ACP_WRITE_LIKE_PERMISSION_KINDS,
  buildOpenCodeStyleMcpPermissionEntries,
  isSessionPermissionShellToolName,
  normalizeAcpPermissionIntent,
  parseSessionPermissionToolIdentifier,
  type AgentPermissionIntent,
  resolveOpenCodeStylePermissions,
  sanitizeOpenCodeStyleMcpName,
  type AgentSessionOpenRequest,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import { listHappierToolAutoApprovedNameSpellingsV1 } from '@happier-dev/plugin-sdk/agents/runtime';

export type OpenCodePermissionValue =
  ReturnType<typeof resolveOpenCodeStylePermissions>[string];

export type OpenCodeToolPolicy = Pick<NonNullable<AgentSessionOpenRequest['configuration']>,
  'workspaceWrites' | 'allowedTools' | 'unlistedTools'>;

/** Listed names OpenCode governs under another permission. V1 and V2 differ for the shell and child Agents. */
const NATIVE_PERMISSIONS: ReadonlyMap<string, readonly string[]> = new Map<string, readonly string[]>([
  ...['task', 'agent', 'subagent'].map(name => [name, ['task', 'subagent']] as const),
  // One permission covers every tool that changes files.
  ...['edit', 'write', 'patch', 'multiedit', 'apply_patch'].map(name => [name, ['edit']] as const),
  ['ls', ['list', 'ls']],
  ['askuserquestion', ['question']],
]);

/** Only the listed native tools, each with the mode's answer. The last match decides, so the catch-all comes first. */
function restrictToListedTools(
  permissions: Readonly<Record<string, OpenCodePermissionValue>>,
  allowedTools: readonly string[],
): Readonly<Record<string, OpenCodePermissionValue>> {
  const answer = (name: string) => permissions[name] ?? permissions['*']!;
  const listed: Record<string, OpenCodePermissionValue> = { '*': 'deny' };
  for (const guard of ACP_WRITE_LIKE_PERMISSION_KINDS) listed[guard] = answer(guard);
  const unscoped = new Set<string>();
  for (const identifier of allowedTools) {
    const { name: listedName, spec } = parseSessionPermissionToolIdentifier(identifier);
    const name = listedName.toLowerCase();
    // MCP tools come from the host's catalog. OpenCode would read a wildcard as a pattern; the host does not.
    if (name.startsWith('mcp__') || /[*?]/.test(name)) continue;
    // OpenCode's `execute` runs programs that call other tools, so a listed shell never opens it.
    for (const permission of isSessionPermissionShellToolName(name) ? ['bash', 'shell'] : NATIVE_PERMISSIONS.get(name) ?? [name]) {
      if (spec === undefined) unscoped.add(permission);
      // Only the host reads a scope such as one command or folder, so OpenCode asks it for each call.
      listed[permission] = unscoped.has(permission) || answer(permission) === 'deny' ? answer(permission) : 'ask';
    }
  }
  return listed;
}

/** The person's own name for a tool in an exclusive list, so the host finds it there; otherwise OpenCode's name. */
export function resolveListedOpenCodeToolName(tool: string, toolPolicy: OpenCodeToolPolicy | undefined): string {
  if (toolPolicy?.unlistedTools !== 'deny') return tool;
  const allowed = toolPolicy.allowedTools ?? [];
  if (allowed.some(identifier => identifier.toLowerCase() === tool)) return tool;
  const permissions = NATIVE_PERMISSIONS.get(tool) ?? [tool];
  return allowed.find(identifier => NATIVE_PERMISSIONS.get(identifier.toLowerCase())
    ?.some(permission => permissions.includes(permission))) ?? tool;
}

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
    ...toRuleset(listedOnly ? restrictToListedTools(permissions, toolPolicy.allowedTools ?? []) : permissions),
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
