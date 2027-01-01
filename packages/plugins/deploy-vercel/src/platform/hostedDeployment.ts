import { PluginError, validateHostedDeploymentRoleInput, type JsonValue } from '@happier-dev/plugin-sdk';
import type { HostedDeploymentRoleIo } from '@happier-dev/plugin-sdk/deployment-targets';

export { readVercelHostedTargetOptions } from './options.js';
export { readVercelDeploymentStatusIntervalMs } from '../identity.js';

import { projectPrepareAction } from './prepare.js';
import { buildLogsAction } from './logs.js';
import { lifecycleActions } from './actions.js';
import { variableActions } from './variables.js';


const roles = {
  inspect: projectPrepareAction,
  deploy: lifecycleActions.deploy,
  observe: lifecycleActions.observe,
  findPreview: lifecycleActions['find-preview'],
  cancel: lifecycleActions.cancel,
  teardown: lifecycleActions.teardown,
  rollback: lifecycleActions.rollback,
  'logs.build': buildLogsAction,
  'variables.read': variableActions['variables-read'],
  'variables.sync': variableActions['variables-sync'],
} as const;
export function vercelHostedDeploymentSupportsRole(role: string): role is keyof typeof roles {
  return Object.hasOwn(roles, role);
}

/** Execute an admitted native Git-integrated Vercel role with invocation-scoped IO. */
export async function runVercelHostedDeployment(role: string, input: unknown, io: HostedDeploymentRoleIo): Promise<JsonValue> {
  if (!vercelHostedDeploymentSupportsRole(role)) throw new PluginError({ code: 'unsupported_action' });
  const action = roles[role];
  if (!(await validateHostedDeploymentRoleInput(action.inputSchema, input))) throw new PluginError({ code: 'invalid_input' });
  const config = input as { operation?: string; previewCleanup?: unknown; telemetryDestination?: unknown };
  if (((role === 'teardown' || config.operation === 'teardown') && config.previewCleanup === undefined)
    || config.telemetryDestination !== undefined) {
    throw new PluginError({ code: 'unsupported_action' });
  }
  return action.run(input as JsonValue, { signal: io.signal, now: io.now, services: { http: io.http, ...(io.secrets ? { secrets: io.secrets } : {}) } });
}
