import { isActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

/**
 * Maps canonical External Session failures to the closed response shape
 * consumed by cli-v0.2.1, cli-v0.2.2-preview.1775586717.26498, and the
 * inspected remote-dev predecessor's legacy direct-session RPC readers.
 *
 * This remains a wire-boundary projection, not a second domain error owner.
 * Remove it when those UI/daemon rollback and coexistence directions are no
 * longer supported.
 */
export function mapCanonicalExternalSessionResponseToLegacyDirectSession(
  response: unknown,
): unknown {
  if (!isActionExecuteFailure(response)) return response;
  switch (response.errorCode) {
    case 'agent_unavailable':
      return { ...response, errorCode: 'provider_unavailable' };
    case 'invalid_request':
    case 'machine_offline':
    case 'internal_error':
      return response;
    case 'invalid_parameters':
      return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
    default:
      return { ok: false, errorCode: 'internal_error', error: 'internal_error' };
  }
}
