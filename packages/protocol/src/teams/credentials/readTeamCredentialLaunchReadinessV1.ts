import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '../../connect/connectedServiceUxDiagnostics.js';
import type { ProviderErrorCodeV1 } from '../../providers/errors.js';
import type { TeamCredentialRouteV1 } from './deliveryV1.js';
import { readTeamCredentialDeliveryReadinessV1 } from './readinessV1.js';
import type { TeamCredentialResourceCatalogEntryV1 } from './resourceV1.js';

/** Forward the Home's readiness fact; brokered allowances do not govern Direct delivery. */
export function readTeamCredentialLaunchReadinessRefusal(
  resource: Pick<TeamCredentialResourceCatalogEntryV1, 'readiness' | 'deliveryUnavailableReason'>,
  deliveryMode?: TeamCredentialRouteV1,
): 'team_credential_usage_limit' | Exclude<TeamCredentialResourceCatalogEntryV1['readiness']['kind'], 'available' | 'limit_reached'>
  | typeof CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired | ProviderErrorCodeV1 | null {
  const readiness = readTeamCredentialDeliveryReadinessV1(resource.readiness, deliveryMode);
  if (readiness.kind !== 'available' && resource.deliveryUnavailableReason) return resource.deliveryUnavailableReason;
  if (readiness.kind === 'source_unavailable') return readiness.reason ?? readiness.kind;
  if (readiness.kind === 'broker_unavailable' && readiness.reason === 'incompatible') return 'provider_incompatible_with_agent';
  return readiness.kind === 'limit_reached'
    ? 'team_credential_usage_limit' : readiness.kind === 'available' ? null : readiness.kind;
}
