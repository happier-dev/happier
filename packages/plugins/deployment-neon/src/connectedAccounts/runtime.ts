import { isPluginError, projectActionFailureCauseV1, withActionFailureDiagnostic } from '@happier-dev/plugin-sdk/errors';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountAuthCompletionResult, ConnectedAccountAuthenticationContext, ConnectedAccountMaterialization, ConnectedAccountPortableRuntime, ConnectedAccountReadContext, ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';

export const organizationIdTitle = { key: 'bundledPlugins.shared.organizationId', fallback: 'Organization ID' } as const;

const origin = 'https://console.neon.tech';
type Context = ConnectedAccountAuthenticationContext | ConnectedAccountReadContext;
const diagnostic = (code: string) => ({ code, severity: 'error' as const });
function neonErrorEnvelope(body: Uint8Array): boolean {
  try { const value: unknown = JSON.parse(new TextDecoder().decode(body)); return value !== null && typeof value === 'object' && 'message' in value && typeof value.message === 'string'; }
  catch { return false; }
}
function validToken(value: unknown): value is string { return typeof value === 'string' && value.trim().length > 0 && !/[\r\n]/u.test(value); }
function isNeonOrganization(value: unknown): value is { id: string; name: string } {
  return value !== null && typeof value === 'object'
    && 'id' in value && typeof value.id === 'string' && value.id.trim().length > 0
    && 'name' in value && typeof value.name === 'string';
}
function connected(name: string, organizationId: string) {
  return { status: 'connected' as const, displayName: name,
    providerIdentity: { accountId: null, email: null, organizationId }, scopes: [] };
}
async function probe(token: string, context: Context, signal: AbortSignal, discoverOrganization = false) {
  const { organizationId, projectId } = context.configuration.values;
  if ((organizationId !== undefined && typeof organizationId !== 'string')
    || (projectId !== undefined && (typeof projectId !== 'string' || !projectId))
    || (!discoverOrganization && !organizationId)) {
    return { status: 'rejected' as const, diagnostic: diagnostic('neon_invalid_configuration') };
  }
  const path = projectId ? `projects/${encodeURIComponent(projectId)}`
    : organizationId ? `organizations/${encodeURIComponent(organizationId)}` : 'users/me/organizations';
  const url = `${origin}/api/v2/${path}`;
  signal.throwIfAborted();
  try {
    const response = await context.services.http.request({ url, method: 'GET', redirect: 'error', headers: { authorization: `Bearer ${token}` } }, { signal });
    signal.throwIfAborted();
    // Neon's documented error envelope carries a string `message`; only a 403 in
    // that envelope is Neon's refusal. An opaque 403 settles as unavailable below.
    // https://neon.com/docs/reference/api/organizations/get-organization
    if (response.status === 401 || response.status === 404 || (response.status === 403 && neonErrorEnvelope(response.body))) return { status: 'rejected' as const,
      diagnostic: diagnostic(response.status === 401 ? 'neon_invalid_token' : 'neon_scope_unavailable') };
    if (response.status !== 200 || response.finalUrl !== url) return { status: 'unavailable' as const, diagnostic: {
      ...diagnostic('neon_unavailable'), details: {
        failureCause: projectActionFailureCauseV1({ response: { status: response.status } }, 'neon.verification'),
        ...(response.status === 429 ? { failureClass: 'rateLimit' } : {}),
      },
    } };
    const body: unknown = JSON.parse(new TextDecoder().decode(response.body));
    if (!projectId && !organizationId) {
      // Scoped keys return their owning organization; personal keys return memberships.
      // https://neon.com/docs/reference/api/users/get-current-user-organizations
      if (!body || typeof body !== 'object' || !('organizations' in body)
        || !Array.isArray(body.organizations) || !body.organizations.every(isNeonOrganization)) {
        return { status: 'rejected' as const, diagnostic: diagnostic('neon_scope_mismatch') };
      }
      const organizations = body.organizations;
      if (!organizations.length) return { status: 'rejected' as const, diagnostic: {
        ...diagnostic('neon_no_organization'),
        message: 'This key reaches no Neon organization. Create the key in the organization you want to use.',
      } };
      if (organizations.length === 1) return connected(organizations[0]!.name, organizations[0]!.id);
      const options = organizations.map(({ id, name }) => ({ value: id, title: `${name} (${id})` }));
      const labels = options.map(option => option.title).join(', ');
      return { status: 'organizationChoice' as const, options, diagnostic: {
        ...diagnostic('neon_organization_selection_required'),
        message: `This key reaches several Neon organizations: ${labels}. Enter the ID of the one to use.`,
        details: { organizations: labels },
      } };
    }
    const scope: unknown = projectId && body && typeof body === 'object' && 'project' in body ? body.project : body;
    if (!isNeonOrganization(scope) || scope.id !== (projectId ?? organizationId)) {
      return { status: 'rejected' as const, diagnostic: diagnostic('neon_scope_mismatch') };
    }
    if (!projectId) return connected(scope.name, scope.id);
    if (!('org_id' in scope) || typeof scope.org_id !== 'string' || !scope.org_id.trim()
      || organizationId && scope.org_id !== organizationId) {
      return { status: 'rejected' as const, diagnostic: diagnostic('neon_scope_mismatch') };
    }
    return connected(scope.name, scope.org_id);
  } catch (error) {
    signal.throwIfAborted();
    const failureCause = projectActionFailureCauseV1(error, 'neon.verification', { allowUnknownErrorCode: isPluginError(error) });
    return withActionFailureDiagnostic({ status: 'unavailable' as const, diagnostic: {
      ...diagnostic(failureCause.errorCode ?? 'action_failed'), details: { failureCause },
    } }, { phase: 'neon.verification', causeKind: 'native_failure', error: new Error(failureCause.errorClass) });
  }
}
async function health(context: ConnectedAccountReadContext, options?: { signal?: AbortSignal }) {
  const signal = options?.signal ? AbortSignal.any([context.signal, options.signal]) : context.signal;
  signal.throwIfAborted();
  try {
    const token = await context.credentials.get('token', { signal });
    if (!validToken(token)) return { status: 'reconnectRequired' as const, diagnostic: diagnostic('neon_invalid_token') };
    const result = await probe(token, context, signal);
    if (result.status === 'rejected' || result.status === 'organizationChoice') {
      return { status: 'reconnectRequired' as const, diagnostic: result.diagnostic };
    }
    return result;
  } catch (error) {
    signal.throwIfAborted();
    const failureCause = projectActionFailureCauseV1(error, 'neon.health', { allowUnknownErrorCode: isPluginError(error) });
    return withActionFailureDiagnostic({ status: 'unavailable' as const, diagnostic: {
      ...diagnostic(failureCause.errorCode ?? 'action_failed'), details: { failureCause },
    } }, { phase: 'neon.health', causeKind: 'native_failure', error: new Error(failureCause.errorClass) });
  }
}
const materialize: NonNullable<ConnectedAccountPortableRuntime['materialize']> = async (request, context, options): Promise<ConnectedAccountMaterialization> => {
  const signal = options?.signal ? AbortSignal.any([context.signal, options.signal]) : context.signal;
  signal.throwIfAborted();
  if (request.kind !== 'httpHeaders' || request.origin !== origin || request.headerNames.some(name => name.toLowerCase() !== 'authorization')) {
    throw new PluginError({ code: 'credential_unavailable' });
  }
  if (!request.headerNames.length) return { kind: 'httpHeaders', headers: {} };
  try {
    const token = await context.credentials.get('token', { signal });
    signal.throwIfAborted();
    if (!validToken(token)) throw new PluginError({ code: 'credential_unavailable' });
    return { kind: 'httpHeaders', headers: { authorization: `Bearer ${token}` } };
  } catch { signal.throwIfAborted(); throw new PluginError({ code: 'credential_unavailable' }); }
};

async function completeToken(token: string, context: ConnectedAccountAuthenticationContext, signal: AbortSignal): Promise<ConnectedAccountAuthCompletionResult> {
  const result = await probe(token, context, signal, true);
  if (result.status === 'rejected' || result.status === 'unavailable') return result;
  if (result.status === 'organizationChoice' && (context.attempt.kind !== 'connect' || !context.stageAccountConfiguration)) {
    return { status: 'rejected', diagnostic: result.diagnostic };
  }
  signal.throwIfAborted();
  try {
    if (result.status === 'connected' && !context.configuration.values.organizationId) {
      if (!context.stageAccountConfiguration) return { status: 'unavailable', diagnostic: diagnostic('neon_credential_storage_unavailable') };
      await context.stageAccountConfiguration({
        values: { ...context.configuration.values, organizationId: result.providerIdentity.organizationId },
      });
    }
    await context.attemptCredentials.set('token', token, { signal });
  } catch {
    signal.throwIfAborted();
    return { status: 'unavailable', diagnostic: diagnostic('neon_credential_storage_unavailable') };
  }
  if (result.status === 'organizationChoice') return {
    status: 'configurationRequired',
    fields: [{
      id: 'organizationId', title: organizationIdTitle, required: true, secret: false,
      schema: { type: 'string', enum: result.options.map(option => option.value) },
      presentation: { options: result.options },
    }],
  };
  return result;
}

export const neonConnectedAccountRuntime: ConnectedAccountRuntime = {
  authentication: { modes: { token: { kind: 'manual', async complete(input, context, options) {
    const signal = options?.signal ? AbortSignal.any([context.signal, options.signal]) : context.signal;
    const token = input.fields.token;
    if (!validToken(token)) return { status: 'rejected', diagnostic: diagnostic('neon_invalid_token') };
    return completeToken(token, context, signal);
  },
  async reconcile(context, options) {
    const signal = options?.signal ? AbortSignal.any([context.signal, options.signal]) : context.signal;
    signal.throwIfAborted();
    let token: string | null;
    try { token = await context.attemptCredentials.get('token', { signal }); }
    catch {
      signal.throwIfAborted();
      return { status: 'unavailable', diagnostic: diagnostic('neon_credential_storage_unavailable') };
    }
    if (!validToken(token)) return { status: 'rejected', diagnostic: diagnostic('neon_invalid_token') };
    const result = await probe(token, context, signal);
    return result.status === 'organizationChoice' ? { status: 'rejected', diagnostic: result.diagnostic } : result;
  } } } },
  status: health, refresh: health,
  async revoke() { return { status: 'remoteUnsupported', diagnostic: diagnostic('neon_manual_revoke_required') }; },
  materialize,
};

export const neonPortableRuntime: ConnectedAccountPortableRuntime = {
  authentication: neonConnectedAccountRuntime.authentication,
  materialize,
};
