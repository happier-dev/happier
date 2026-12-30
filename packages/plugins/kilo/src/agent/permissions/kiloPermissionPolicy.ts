import {
  buildOpenCodeStyleMcpPermissionEntries,
  resolveOpenCodeStylePermissions,
  restrictOpenCodeStylePermissionsToListedTools,
  sanitizeOpenCodeStyleMcpName,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentPermissionIntent, AgentSessionOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';

export const KILO_PERMISSION_ENV = 'KILO_PERMISSION';

type KiloPermissions = ReturnType<typeof resolveOpenCodeStylePermissions>;

/**
 * Kilo keeps a rule at its place in the person's own config, where the catch-all may come before it. So each tool that
 * falls under the catch-all is named itself.
 */
function nameEveryKiloTool(permissions: KiloPermissions): KiloPermissions {
  const others = permissions['*'];
  if (!others) return permissions;
  return {
    '*': others,
    ...Object.fromEntries(Object.keys(resolveOpenCodeStylePermissions(null, 'deny')).map(name => [name, others])),
    ...permissions,
    // Kilo's native question has no answer channel over ACP.
    question: 'deny',
  };
}

/** The rules of a launch that may use only the listed tools. */
function restrictKiloPermissionsToListedTools(
  permissions: KiloPermissions,
  allowedTools: readonly string[],
  mcpRules: KiloPermissions,
  mcpServers: AgentSessionOpenRequest['mcpServers'],
): KiloPermissions {
  const listed = restrictOpenCodeStylePermissionsToListedTools(permissions, allowedTools);
  return {
    '*': 'deny',
    // Happier's own tools need no name here: they fall under their server's rule below.
    ...Object.fromEntries(Object.keys(nameEveryKiloTool({ '*': 'deny', ...permissions })).filter(name => name !== '*' && !/^happ(?:ier|y)_/.test(name)).map(name => [name, 'deny' as const])),
    ...listed,
    ...Object.fromEntries(Object.entries(mcpServers ?? {}).flatMap(([server, { enabledTools }]) => {
      const alias = `${sanitizeOpenCodeStyleMcpName(server)}_`;
      return [[`${alias}*`, 'deny' as const] as const, ...(enabledTools ?? []).map(tool => {
        const name = `${alias}${sanitizeOpenCodeStyleMcpName(tool)}`;
        return [name, mcpRules[name] ?? mcpRules[`${alias}*`] ?? permissions[name] ?? permissions['*'] ?? 'ask'] as const;
      })];
    })),
  };
}

export function buildKiloOpenCodePermissionEnv(params: Readonly<{
  env?: Readonly<Record<string, string | undefined>>;
  permissionIntent: AgentPermissionIntent | null;
  mcpToolPolicy?: AgentSessionOpenRequest['mcpToolPolicy'];
  mcpServers?: AgentSessionOpenRequest['mcpServers'];
  toolPolicy?: Pick<NonNullable<AgentSessionOpenRequest['configuration']>, 'allowedTools' | 'unlistedTools'>;
}>): Readonly<Record<string, string>> {
  const onlyTools = params.toolPolicy?.unlistedTools === 'deny' ? params.toolPolicy.allowedTools ?? [] : null;
  if (
    typeof params.env?.[KILO_PERMISSION_ENV] === 'string'
    && params.env[KILO_PERMISSION_ENV].length > 0
    && params.mcpToolPolicy === undefined
    && !onlyTools
  ) {
    return {};
  }
  const ambient: unknown = params.env?.[KILO_PERMISSION_ENV] ? JSON.parse(params.env[KILO_PERMISSION_ENV]) : {};
  if (ambient === null || typeof ambient !== 'object' || Array.isArray(ambient)) throw new Error('Kilo permission environment must contain an object');
  const inherited = params.env?.[KILO_PERMISSION_ENV]
    ? ambient
    : nameEveryKiloTool(resolveOpenCodeStylePermissions(params.permissionIntent));
  const mcpRules = Object.fromEntries(buildOpenCodeStyleMcpPermissionEntries(
    params.mcpToolPolicy,
    Object.keys(params.mcpToolPolicy ?? {}).map(name => ({ originalName: name, projectedName: name })),
  ));
  if (onlyTools) return { [KILO_PERMISSION_ENV]: JSON.stringify(
    restrictKiloPermissionsToListedTools(inherited as KiloPermissions, onlyTools, mcpRules, params.mcpServers)) };
  const policy = Object.fromEntries([
    ...Object.entries(inherited).filter(([key]) => !Object.prototype.hasOwnProperty.call(mcpRules, key)),
    ...Object.entries(mcpRules),
  ]);
  return { [KILO_PERMISSION_ENV]: JSON.stringify(policy) };
}
