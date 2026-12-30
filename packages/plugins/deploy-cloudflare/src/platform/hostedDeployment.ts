import { PluginError, validateHostedDeploymentRoleInput, type JsonValue } from '@happier-dev/plugin-sdk';
import type { HostedDeploymentRoleIo } from '@happier-dev/plugin-sdk/deployment-targets';

import type { DeploymentContext } from './deploymentHttp.js';
import { pagesPrepare } from './pagesPrepare.js';
import { pagesLifecycleActions } from './pagesDeploy.js';
import { isUploadedPreviewReference } from './previewDeploy.js';
import { pagesTrafficActions } from './traffic.js';
import { variableActions } from './variables.js';
import { workerTrafficActions } from './workerTraffic.js';
import { workerActions, workersPrepare } from './workersActions.js';
import { readCloudflareHostedTargetOptions } from './targetOptions.js';

// Wrangler Pages starts its deployment status wait at one second. Workers uses the same cadence.
export const cloudflareDeploymentStatusIntervalMs = 1_000;

type HostedOptionsInput = Parameters<typeof readCloudflareHostedTargetOptions>[1];
export const readCloudflarePagesHostedTargetOptions = (input: HostedOptionsInput, io: DeploymentContext): ReturnType<typeof readCloudflareHostedTargetOptions> =>
  readCloudflareHostedTargetOptions('pages', input, io);
export const readCloudflareWorkersHostedTargetOptions = (input: HostedOptionsInput, io: DeploymentContext): ReturnType<typeof readCloudflareHostedTargetOptions> =>
  readCloudflareHostedTargetOptions('workers', input, io);

const pagesRoles = {
  inspect: pagesPrepare,
  deploy: pagesLifecycleActions['pages-deploy'],
  observe: pagesLifecycleActions['pages-observe'],
  findPreview: pagesLifecycleActions['pages-find-preview'],
  rollback: pagesTrafficActions['pages-rollback'],
  'variables.read': variableActions['pages-variables-read'],
  'variables.sync': variableActions['pages-variables-sync'],
} as const;
const workersRoles = {
  inspect: workersPrepare,
  deploy: workerActions['workers-deploy'],
  observe: workerActions['workers-observe'],
  cancel: workerActions['workers-cancel'],
  rollback: workerTrafficActions['workers-rollback'],
  'variables.read': variableActions['workers-variables-read'],
  'variables.sync': variableActions['workers-variables-sync'],
} as const;


export const cloudflarePagesHostedDeploymentSupportsRole = (role: string) => Object.hasOwn(pagesRoles, role);
export const cloudflareWorkersHostedDeploymentSupportsRole = (role: string) => Object.hasOwn(workersRoles, role);

async function runHostedDeployment(roles: typeof pagesRoles | typeof workersRoles, role: string, input: unknown, io: HostedDeploymentRoleIo): Promise<JsonValue> {
  if (!Object.hasOwn(roles, role)) throw new PluginError({ code: 'unsupported_action' });
  const action = roles[role as keyof typeof roles];
  if (!(await validateHostedDeploymentRoleInput(action.inputSchema, input))) throw new PluginError({ code: 'invalid_input' });
  const config = input as { operation?: string; providerDeploymentId?: string; telemetryDestination?: unknown };
  if (config.operation === 'teardown' || config.telemetryDestination !== undefined
    || (roles === workersRoles && isUploadedPreviewReference(config.providerDeploymentId))) {
    throw new PluginError({ code: 'unsupported_action' });
  }
  return action.run(input as JsonValue, { signal: io.signal, now: io.now, services: { http: io.http, secrets: io.secrets } });
}

/** Execute an admitted native Git-integrated Pages role with invocation-scoped IO. */
export function runCloudflarePagesHostedDeployment(role: string, input: unknown, io: HostedDeploymentRoleIo): Promise<JsonValue> {
  return runHostedDeployment(pagesRoles, role, input, io);
}

/** Execute an admitted native Workers Builds role with invocation-scoped IO. */
export function runCloudflareWorkersHostedDeployment(role: string, input: unknown, io: HostedDeploymentRoleIo): Promise<JsonValue> {
  return runHostedDeployment(workersRoles, role, input, io);
}
