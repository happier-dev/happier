import { PROVIDER_BROKER_OPEN_HTTP_PATH_V1, ProviderBrokerActionOpenRequestV3Schema, type ProviderBrokerActionOpenRequestV3 } from '../../providers/brokerRouteGrantV1.js';
import { AccountCredentialDirectMaterialRouteParamsV1Schema, TeamCredentialDirectMaterialOpenRequestV1Schema,
  TeamCredentialDirectMaterialRouteParamsV1Schema, teamCredentialDirectMaterialPathV1, type TeamCredentialDirectMaterialOpenRequestV1 } from './directMaterialV1.js';

import type { TeamCredentialActionOperationConsumerV1 } from './actionOperationV1.js';

export type TeamCredentialActionHttpPurposeV1 =
  | Readonly<{ kind: 'direct_material'; teamId: string | null; resourceId: string; body: TeamCredentialDirectMaterialOpenRequestV1; consumer: TeamCredentialActionOperationConsumerV1 }>
  | Readonly<ProviderBrokerActionOpenRequestV3 & { kind: 'broker_action' }>;

/** Classifies only the exact finite credential HTTP shapes; callers own signed authority. */
export function readTeamCredentialActionHttpPurposeV1(request: Readonly<{ method: string; path: string; body?: unknown }>): TeamCredentialActionHttpPurposeV1 | null {
  if (request.method.toUpperCase() !== 'POST') return null;
  if (request.path === PROVIDER_BROKER_OPEN_HTTP_PATH_V1) {
    const parsed = ProviderBrokerActionOpenRequestV3Schema.safeParse(request.body);
    return parsed.success ? { kind: 'broker_action' as const, ...parsed.data } : null;
  }
  const path = /^\/v2(?:\/teams\/([^/?#]+))?\/credential-resources\/([^/?#]+)\/direct-material$/u.exec(request.path);
  if (!path) return null;
  const parsed = TeamCredentialDirectMaterialOpenRequestV1Schema.safeParse(request.body);
  if (!parsed.success || parsed.data.consumer.kind !== 'action_operation') return null;
  try {
    const resourceId = decodeURIComponent(path[2]!);
    const teamId = path[1] === undefined ? null : decodeURIComponent(path[1]);
    const params = teamId === null ? AccountCredentialDirectMaterialRouteParamsV1Schema.safeParse({ resourceId })
      : TeamCredentialDirectMaterialRouteParamsV1Schema.safeParse({ teamId, resourceId });
    if (!params.success || params.data.resourceId !== parsed.data.resourceId
      || request.path !== teamCredentialDirectMaterialPathV1({ teamId, resourceId })) return null;
    return { kind: 'direct_material' as const, teamId, resourceId, body: parsed.data, consumer: parsed.data.consumer };
  } catch { return null; }
}
