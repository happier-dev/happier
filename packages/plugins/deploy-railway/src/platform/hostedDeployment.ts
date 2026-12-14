import { PluginError, validateHostedDeploymentRoleInput, type JsonValue } from '@happier-dev/plugin-sdk';
import type { HttpService } from '@happier-dev/plugin-sdk/http';

import { railwayInspectAction, railwayLifecycleActions } from './coreActions.js';
import { variableActions } from './variables.js';

export { readRailwayHostedTargetOptions } from './options.js';

type Role = 'inspect' | 'deploy' | 'observe' | 'rollback' | 'variables.read' | 'variables.sync';

const roles = {
  inspect: railwayInspectAction,
  deploy: railwayLifecycleActions.deploy,
  observe: railwayLifecycleActions.observe,
  rollback: railwayLifecycleActions.rollback,
  'variables.read': variableActions['variables-read'],
  'variables.sync': variableActions['variables-sync'],
} as const;
type Io = Readonly<{
  http: Pick<HttpService, 'request'>;
  signal: AbortSignal;
  now(): number;
}>;

/** Execute an admitted native Git-integrated Railway role with invocation-scoped IO. */
export async function runRailwayHostedDeployment(role: Role, input: unknown, io: Io): Promise<JsonValue> {
  if (!Object.hasOwn(roles, role)) throw new PluginError({ code: 'unsupported_action' });
  const action = roles[role];
  if (!(await validateHostedDeploymentRoleInput(action.inputSchema, input))) throw new PluginError({ code: 'invalid_input' });
  const config = input as { operation?: string; telemetryDestination?: unknown };
  if (config.operation === 'teardown' || config.telemetryDestination !== undefined) {
    throw new PluginError({ code: 'unsupported_action' });
  }
  return action.run(input as JsonValue, { signal: io.signal, now: io.now, services: { http: io.http } });
}
