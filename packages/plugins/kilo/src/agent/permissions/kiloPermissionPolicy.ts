import {
  buildOpenCodeStyleMcpPermissionEntries,
  resolveOpenCodeStylePermissions,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentPermissionIntent, AgentSessionOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';

export const KILO_PERMISSION_ENV = 'KILO_PERMISSION';

export function buildKiloOpenCodePermissionEnv(params: Readonly<{
  env?: Readonly<Record<string, string | undefined>>;
  permissionIntent: AgentPermissionIntent | null;
  mcpToolPolicy?: AgentSessionOpenRequest['mcpToolPolicy'];
}>): Readonly<Record<string, string>> {
  if (
    typeof params.env?.[KILO_PERMISSION_ENV] === 'string'
    && params.env[KILO_PERMISSION_ENV].length > 0
    && params.mcpToolPolicy === undefined
  ) {
    return {};
  }
  const ambient: unknown = params.env?.[KILO_PERMISSION_ENV] ? JSON.parse(params.env[KILO_PERMISSION_ENV]) : {};
  if (ambient === null || typeof ambient !== 'object' || Array.isArray(ambient)) throw new Error('Kilo permission environment must contain an object');
  const inherited = params.env?.[KILO_PERMISSION_ENV]
    ? ambient
    : resolveOpenCodeStylePermissions(params.permissionIntent);
  const mcpRules = Object.fromEntries(buildOpenCodeStyleMcpPermissionEntries(
    params.mcpToolPolicy,
    Object.keys(params.mcpToolPolicy ?? {}).map(name => ({ originalName: name, projectedName: name })),
  ));
  const policy = Object.fromEntries([
    ...Object.entries(inherited).filter(([key]) => !Object.prototype.hasOwnProperty.call(mcpRules, key)),
    ...Object.entries(mcpRules),
  ]);
  return { [KILO_PERMISSION_ENV]: JSON.stringify(policy) };
}
