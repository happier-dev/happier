import { PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import { compilePluginJsonSchema } from '@happier-dev/plugin-sdk/manifest';

import { lifecycleActions } from './actions.js';
import type { VercelPlatformContext } from './operations.js';
import { variableActions } from './variables.js';

const roles = {
  deploy: lifecycleActions.deploy,
  observe: lifecycleActions.observe,
  rollback: lifecycleActions.rollback,
  'variables.read': variableActions['variables-read'],
  'variables.sync': variableActions['variables-sync'],
} as const;
/** Execute an admitted native Git-integrated Vercel role with invocation-scoped IO. */
export async function runVercelHostedDeployment(role: keyof typeof roles, input: unknown, io: VercelPlatformContext): Promise<JsonValue> {
  if (!Object.hasOwn(roles, role)) throw new PluginError({ code: 'unsupported_action' });
  const action = roles[role];
  if (!compilePluginJsonSchema(action.inputSchema)(input)) throw new PluginError({ code: 'invalid_input' });
  const config = input as { operation?: string; telemetryDestination?: unknown };
  if (config.operation === 'teardown' || config.telemetryDestination !== undefined) {
    throw new PluginError({ code: 'unsupported_action' });
  }
  return action.run(input as JsonValue, { signal: io.signal, now: io.now, services: { http: io.http } });
}
