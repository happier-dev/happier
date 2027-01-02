import { DEPLOYMENT_PLATFORM_KEY_REFUSED, projectDeploymentTargetHttpFailureV1, readDeploymentPlatformKeyRefusalV1 } from '@happier-dev/plugin-sdk';
import { isPluginError, PluginError, projectActionFailureCauseV1 } from '@happier-dev/plugin-sdk/errors';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import { createMachineProvisionerFetch } from '@happier-dev/plugin-sdk/machine-provisioners';
import { RAILWAY_ORIGIN, createRailwayGraphqlClient, RailwayNativeError } from '@happier-dev/railway-api';

export const railwayIdentity = { id: 'happier.deploy.railway', version: '0.0.0', displayName: { key: 'plugin.deployRailway.name', fallback: 'Railway deployments' } } as const;
const access = 'railway-api';
export const ACCOUNT_PURPOSE = 'cloud-api';
export const railwayHostAccess = { required: [
  { id: access, capability: 'network', reason: 'Read linked Railway services and manage reviewed deployments.',
    scope: { targets: [{ kind: 'fixedOrigin', origin: RAILWAY_ORIGIN }], methods: ['POST'] } },
  { id: ACCOUNT_PURPOSE, capability: 'connectedAccounts', reason: 'Use the selected Railway account.',
    scope: { serviceRefs: [{ pluginId: 'happier.machine.railway', localId: 'railway-account' }],
      operations: ['use'], materializationKinds: ['httpHeaders', 'environment'] } },
], optional: [] } as const;

export const railwayAccountAction = {
  execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } },
  scopes: ['global'], surfaces: ['cli', 'plugin'], placementBindings: [],
  hostAccess: [access, ACCOUNT_PURPOSE], connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: ACCOUNT_PURPOSE }],
} as const;

export type RailwayAccountIo = Readonly<{
  signal: AbortSignal;
  services: Readonly<{ http?: Pick<HttpService, 'request'> }>;
  now?(): number;
}>;

export function railwayRequest(context: RailwayAccountIo): typeof fetch {
  if (!context.services.http) throw new PluginError({ code: 'client_required' });
  return createMachineProvisionerFetch({ signal: context.signal, services: { http: context.services.http } }, {
    purpose: ACCOUNT_PURPOSE, origins: [RAILWAY_ORIGIN], headerName: 'authorization',
  });
}

export function railwayGraphql(context: RailwayAccountIo): ReturnType<typeof createRailwayGraphqlClient> {
  return createRailwayGraphqlClient(railwayRequest(context), context.signal);
}

export function projectRailwayFailure(
  error: unknown, context: Pick<RailwayAccountIo, 'signal'>, phase: string, effect: boolean | 'scope-create' = false,
): never {
  throw classifyRailwayFailure(error, context, phase, effect);
}

export function classifyRailwayFailure(
  error: unknown, context: Pick<RailwayAccountIo, 'signal'>, phase: string, effect: boolean | 'scope-create' = false,
): PluginError {
  context.signal.throwIfAborted();
  const effectAttempted = effect !== false;
  const classified = projectDeploymentTargetHttpFailureV1(error, effectAttempted ? 'write' : 'read', phase);
  if (isPluginError(classified)) return classified;
  const native = error instanceof RailwayNativeError ? error : null;
  const status = native?.status;
  const graphqlCode = native?.nativeErrorCode;
  const planLimit = graphqlCode === 'PROJECT_LIMIT_REACHED' || graphqlCode === 'ENVIRONMENT_LIMIT_REACHED';
  const conflict = graphqlCode === 'ALREADY_EXISTS' || graphqlCode === 'CONFLICT';
  const providerRefusal = native?.code === 'railway_graphql_access_denied' || native?.code === 'railway_commit_not_found'
    || native?.code === 'railway_invalid_request';
  const keyRefusal = readDeploymentPlatformKeyRefusalV1(status)
    ?? (!providerRefusal && (native?.code === 'credential_unavailable'
      || graphqlCode === 'FORBIDDEN' || graphqlCode === 'UNAUTHENTICATED') ? DEPLOYMENT_PLATFORM_KEY_REFUSED : undefined);
  const refusal = effect === 'scope-create' && planLimit ? 'railway_plan_limit'
    : effect === 'scope-create' && (conflict || status === 409) ? 'railway_name_taken'
    : keyRefusal ?? (providerRefusal ? 'provider_request_failed'
      : status === 404 || native?.code === 'railway_project_not_found' ? 'deployment_unavailable'
      : conflict ? 'deployment_conflict'
      : (status !== undefined && status >= 400 && status < 500 && status !== 408) || planLimit
        ? 'provider_request_failed' : undefined);
  const failureCause = effectAttempted || native
    ? { ...projectActionFailureCauseV1(error, `deployment.railway.${phase}`, { allowUnknownErrorCode: native !== null }),
        ...(native?.nativeErrorCode === undefined ? {} : { nativeErrorCode: native.nativeErrorCode }) }
    : undefined;
  if (refusal) {
    const remedy = phase === 'send' && !keyRefusal ? native?.validationMessage : undefined;
    return new PluginError({ code: refusal, retryable: false,
      details: remedy ? { requiredFact: 'deploymentActionResult', remedy } : { phase }, failureCause });
  }
  if (effectAttempted) return new PluginError({ code: 'outcome_unknown', retryable: false, details: { phase }, failureCause });
  const code = native?.code === 'railway_invalid_response' ? 'provider_response_invalid'
    : phase === 'options' && native?.code === 'railway_graphql_unavailable' && graphqlCode === 'INTERNAL_SERVER_ERROR'
      ? 'railway_options_unavailable' : 'provider_unavailable';
  return new PluginError({ code, retryable: true, details: { phase }, ...(failureCause ? { failureCause } : {}) });
}
