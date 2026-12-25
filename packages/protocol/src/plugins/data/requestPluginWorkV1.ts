import { ACTION_INVOKE_ACTION_ID_V1 } from '../../actions/actionIds.js';
import { ActionInvokeInputSchema } from '../../actions/actionInvokeInput.js';
import type { z } from '../../zodRuntimePolicy.js';
import { bindTelemetryCaptureResourceV1, type PluginUiMachineServiceReadReferenceV1Schema } from '../../daemon/machineServiceLogsResource.js';
import { LOCAL_SERVICE_LAUNCHER_START_ACTION_ID_V1, LOCAL_SERVICE_RESTART_MANAGED_ACTION_ID_V1 } from '../../local/services/actionIdsV1.js';
import type { JsonValue } from '../../json/strictJsonValue.js';
import type { PluginContributionIdentityV1 } from '../contributionIdentity.js';

/** The plugin work one request does on the computer. A service start or restart runs the launch environments of every plugin. */
export type RequestPluginWorkV1 =
  | Readonly<{ kind: 'actions' | 'resources'; contribution: PluginContributionIdentityV1; input: JsonValue }>
  | Readonly<{ kind: 'serviceLaunchEnvironments' }>;

export function readRequestPluginWorkV1(request: Readonly<{
  actionId: string; input: unknown; resource?: z.infer<typeof PluginUiMachineServiceReadReferenceV1Schema>;
}>): RequestPluginWorkV1 | null {
  if (request.actionId === LOCAL_SERVICE_LAUNCHER_START_ACTION_ID_V1 || request.actionId === LOCAL_SERVICE_RESTART_MANAGED_ACTION_ID_V1) return { kind: 'serviceLaunchEnvironments' };
  if (request.actionId !== ACTION_INVOKE_ACTION_ID_V1) return null;
  const { resource } = request;
  if (resource?.hostRead === 'telemetry.capture') {
    const bound = bindTelemetryCaptureResourceV1(resource);
    return bound && { kind: 'resources', contribution: bound.resource, input: bound.launchInput };
  }
  if (resource?.hostRead === 'database.connection') return { kind: 'resources', contribution: resource.binding.resource,
    input: resource.binding.context?.kind === 'surface' ? resource.binding.context.launchInput ?? null : null };
  const invoke = ActionInvokeInputSchema.safeParse(request.input);
  return invoke.success ? { kind: 'actions', contribution: invoke.data.action, input: invoke.data.input ?? null } : null;
}
