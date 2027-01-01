import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '../../connect/connectedServiceUxDiagnostics.js';
import type { ProviderErrorCodeV1 } from '../../providers/errors.js';
import type { TeamCredentialRouteV1 } from './deliveryV1.js';
import { DIRECT_SHARED_SIGN_IN_WAIT_CODES_V1 } from './sessionBindingRejectionV1.js';
import { readTeamCredentialDeliveryReadinessV1 } from './readinessV1.js';
import type { TeamCredentialResourceCatalogEntryV1 } from './resourceV1.js';

/** Forward the Home's readiness fact; brokered allowances do not govern Direct delivery. */
export function readTeamCredentialLaunchReadinessRefusal(
  resource: Pick<TeamCredentialResourceCatalogEntryV1, 'readiness' | 'deliveryUnavailableReason' | 'directMaterialState' | 'mayReceiveDirect'>,
  deliveryMode?: TeamCredentialRouteV1,
): 'team_credential_usage_limit' | Exclude<TeamCredentialResourceCatalogEntryV1['readiness']['kind'], 'available' | 'limit_reached'>
  | typeof CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired | ProviderErrorCodeV1
  | typeof DIRECT_SHARED_SIGN_IN_WAIT_CODES_V1.preparing | null {
  const readiness = readTeamCredentialDeliveryReadinessV1(resource.readiness, deliveryMode);
  // The entitled recipient's Direct material has its own readiness. The broker projection
  // can be unavailable while the sharer's computer is preparing the recipient's material.
  if (deliveryMode === 'direct' && resource.mayReceiveDirect
    && (resource.directMaterialState === 'stale' || resource.directMaterialState === 'preparing')
    && (readiness.kind === 'available' || (readiness.kind === 'broker_unavailable'
      && readiness.reason === 'projection_unavailable'
      && (!resource.deliveryUnavailableReason || resource.deliveryUnavailableReason === 'provider_catalog_unavailable')))) {
    return DIRECT_SHARED_SIGN_IN_WAIT_CODES_V1.preparing;
  }
  if (readiness.kind !== 'available' && resource.deliveryUnavailableReason) return resource.deliveryUnavailableReason;
  if (readiness.kind === 'source_unavailable') return readiness.reason ?? readiness.kind;
  if (readiness.kind === 'broker_unavailable' && readiness.reason === 'incompatible') return 'provider_incompatible_with_agent';
  return readiness.kind === 'limit_reached'
    ? 'team_credential_usage_limit' : readiness.kind === 'available' ? null : readiness.kind;
}
