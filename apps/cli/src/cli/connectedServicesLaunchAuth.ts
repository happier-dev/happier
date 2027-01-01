import { ConnectedServiceBindingsV2IngressSchema } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { ConnectedServicesLaunchAuthIntentV1 } from '@happier-dev/protocol/connect/connectedServicesLaunchAuthIntentV1';
import { parseConnectedServicesLaunchAuth, resolveConnectedServicesLaunchAuthWithInventory } from '@happier-dev/protocol/connect/resolveConnectedServicesLaunchAuthV1';
import type { ConnectedServicesDefaultUnavailableError } from '@/session/services/spawnConnectedServicesDefaults';

export { parseConnectedServicesLaunchAuth, resolveConnectedServicesLaunchAuth, resolveConnectedServicesLaunchAuthWithInventory } from '@happier-dev/protocol/connect/resolveConnectedServicesLaunchAuthV1';
export type ConnectedServicesLaunchAuthIntent = ConnectedServicesLaunchAuthIntentV1;

type ConnectedServicesLaunchDefaultDisposition =
  | Readonly<{ kind: 'connected'; bindings: ConnectedServiceBindingsV2 }>
  | Readonly<{ kind: 'native' }>
  | Readonly<{
      kind: 'unavailable';
      reason: ConstructorParameters<typeof ConnectedServicesDefaultUnavailableError>[0];
      catalogReason?: ConstructorParameters<typeof ConnectedServicesDefaultUnavailableError>[2];
    }>;

export async function resolveCliConnectedServicesLaunchBindings(params: Readonly<{
  authRaw: string | undefined;
  authJsonRaw: string | undefined;
  supportedServiceIds: readonly string[];
  defaultDisposition: ConnectedServicesLaunchDefaultDisposition;
  listInventory: () => Promise<unknown>;
}>): Promise<ConnectedServiceBindingsV2 | null> {
  if (params.authRaw !== undefined && params.authJsonRaw !== undefined) {
    throw new Error('connected_service_auth_conflict');
  }
  if (params.authJsonRaw !== undefined) {
    if (params.supportedServiceIds.length === 0) {
      throw new Error('connected_service_auth_unsupported');
    }
    try {
      return ConnectedServiceBindingsV2IngressSchema.parse(JSON.parse(params.authJsonRaw));
    } catch {
      throw new Error('connected_service_auth_json_invalid');
    }
  }

  const intent = parseConnectedServicesLaunchAuth(params.authRaw ?? 'default');
  if (intent.kind === 'default') {
    if (params.defaultDisposition.kind === 'unavailable') {
      const { ConnectedServicesDefaultUnavailableError } = await import('@/session/services/spawnConnectedServicesDefaults');
      throw new ConnectedServicesDefaultUnavailableError(params.defaultDisposition.reason, 'purpose_binding', params.defaultDisposition.catalogReason);
    }
    return params.defaultDisposition.kind === 'connected'
      ? params.defaultDisposition.bindings
      : null;
  }
  return await resolveConnectedServicesLaunchAuthWithInventory({
    intent,
    supportedServiceIds: params.supportedServiceIds,
    listInventory: params.listInventory,
  });
}
