import { PluginError, validateHostedDeploymentRoleInput, type JsonValue } from '@happier-dev/plugin-sdk';
import type { HostedDeploymentRoleIo } from '@happier-dev/plugin-sdk/deployment-targets';

import { railwayInspectAction, railwayLifecycleActions } from './coreActions.js';
import { buildLogsAction } from './logs.js';
import { variableActions } from './variables.js';

export { readRailwayHostedTargetOptions } from './options.js';

// Railway's CLI reads the deployment every five seconds when using HTTP for its verdict.
// https://github.com/railwayapp/cli/blob/e158019333149d132eebd2b2cbfbd0eacd4adfd5/src/commands/up.rs#L512-L529
export const railwayDeploymentStatusIntervalMs = 5_000;


const roles = {
  inspect: railwayInspectAction,
  deploy: railwayLifecycleActions.deploy,
  observe: railwayLifecycleActions.observe,
  rollback: railwayLifecycleActions.rollback,
  cancel: railwayLifecycleActions.cancel,
  'logs.build': buildLogsAction,
  'variables.read': variableActions['variables-read'],
  'variables.sync': variableActions['variables-sync'],
} as const;

export function railwayHostedDeploymentSupportsRole(role: string): role is keyof typeof roles {
  return Object.hasOwn(roles, role);
}

/** Execute an admitted native Git-integrated Railway role with invocation-scoped IO. */
export async function runRailwayHostedDeployment(role: string, input: unknown, io: HostedDeploymentRoleIo): Promise<JsonValue> {
  if (!railwayHostedDeploymentSupportsRole(role)) throw new PluginError({ code: 'unsupported_action' });
  const action = roles[role];
  if (!(await validateHostedDeploymentRoleInput(action.inputSchema, input))) throw new PluginError({ code: 'invalid_input' });
  const config = input as { operation?: string; telemetryDestination?: unknown };
  if (config.operation === 'teardown' || config.telemetryDestination !== undefined) {
    throw new PluginError({ code: 'unsupported_action' });
  }
  return action.run(input as JsonValue, { signal: io.signal, now: io.now, services: { http: io.http, secrets: io.secrets } });
}
