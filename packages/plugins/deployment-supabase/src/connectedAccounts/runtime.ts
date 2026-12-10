import { isPluginError, projectActionFailureCauseV1, withActionFailureDiagnostic } from '@happier-dev/plugin-sdk/errors';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountAuthCompletionResult, ConnectedAccountAuthenticationContext, ConnectedAccountMaterialization, ConnectedAccountPortableRuntime, ConnectedAccountReadContext, ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import { refreshSupabaseOAuth, revokeSupabaseOAuth, supabaseOAuthMode } from './oauth.js';
import {
  SUPABASE_API_ORIGIN,
  connectedSupabaseOrganization,
  isSupabaseRefusal,
  listSupabaseOrganizations,
  selectSupabaseOrganization,
  supabaseDiagnostic,
  supabaseOrganizationField,
} from './organizations.js';

const origin = SUPABASE_API_ORIGIN;
type Context = ConnectedAccountAuthenticationContext | ConnectedAccountReadContext;
const diagnostic = supabaseDiagnostic;
const tokenValid = (token: unknown): token is string => typeof token === 'string' && token.length > 0 && !/\s/u.test(token);
async function probe(token: string, context: Context, signal: AbortSignal) {
  const slug = context.configuration.values.organizationSlug;
  if (typeof slug !== 'string' || !slug.trim()) return { status: 'rejected' as const, diagnostic: diagnostic('supabase_organization_required') };
  const projectRef = context.configuration.values.projectRef;
  if (projectRef !== undefined && (typeof projectRef !== 'string' || !projectRef.trim())) return { status: 'rejected' as const, diagnostic: diagnostic('supabase_project_required') };
  if (!projectRef) {
    const listed = await listSupabaseOrganizations(context, token, signal, {
      unauthorizedCode: 'supabase_invalid_token',
      unavailableCode: 'supabase_unavailable',
      phase: 'supabase.verification',
    });
    if (!listed.ok) return listed.failure;
    const selection = selectSupabaseOrganization(listed.organizations, slug);
    if (selection.status === 'selected') return connectedSupabaseOrganization(selection.organization, []);
    return { status: 'rejected' as const, diagnostic: diagnostic(selection.status === 'rejected' ? selection.code : 'supabase_organization_required') };
  }
  const url = `${origin}/v1/projects/${encodeURIComponent(String(projectRef))}`;
  signal.throwIfAborted();
  try {
    // Exact-project PATs need no organization-list permission. Organization
    // discovery is used only when that broader scope was explicitly selected.
    const response = await context.services.http.request({ url, method: 'GET', redirect: 'error',
      headers: { authorization: `Bearer ${token}` } }, { signal });
    signal.throwIfAborted();
    if (response.status === 401 || response.status === 404 || (response.status === 403 && isSupabaseRefusal(response.body))) return { status: 'rejected' as const, diagnostic: diagnostic(response.status === 401 ? 'supabase_invalid_token' : 'supabase_organization_unavailable') };
    if (response.status !== 200 || response.finalUrl !== url) return { status: 'unavailable' as const, diagnostic: {
      ...diagnostic('supabase_unavailable'), details: {
        failureCause: projectActionFailureCauseV1({ response: { status: response.status } }, 'supabase.verification'),
        ...(response.status === 429 ? { failureClass: 'rateLimit' } : {}),
      },
    } };
    const value: unknown = JSON.parse(new TextDecoder().decode(response.body));
    if (!value || typeof value !== 'object' || !('name' in value) || typeof value.name !== 'string'
      || !('ref' in value) || value.ref !== projectRef || !('organization_slug' in value) || value.organization_slug !== slug) return { status: 'rejected' as const, diagnostic: diagnostic('supabase_scope_mismatch') };
    return { status: 'connected' as const, displayName: value.name, providerIdentity: { accountId: null, email: null, organizationId: slug }, scopes: [] };
  } catch (error) {
    signal.throwIfAborted();
    const failureCause = projectActionFailureCauseV1(error, 'supabase.verification', { allowUnknownErrorCode: isPluginError(error) });
    return withActionFailureDiagnostic({ status: 'unavailable' as const, diagnostic: {
      ...diagnostic(failureCause.errorCode ?? 'action_failed'), details: { failureCause },
    } }, { phase: 'supabase.verification', causeKind: 'native_failure', error: new Error(failureCause.errorClass) });
  }
}
async function stageAttemptToken(context: ConnectedAccountAuthenticationContext, token: string, signal: AbortSignal) {
  try {
    await context.attemptCredentials.set('token', token, { signal });
    return null;
  } catch {
    signal.throwIfAborted();
    return { status: 'unavailable' as const, diagnostic: diagnostic('supabase_credential_storage_unavailable') };
  }
}
async function authenticateToken(
  token: string,
  context: ConnectedAccountAuthenticationContext,
  signal: AbortSignal,
  options: Readonly<{ stageToken: boolean }>,
): Promise<ConnectedAccountAuthCompletionResult> {
  const { organizationSlug, projectRef } = context.configuration.values;
  if (organizationSlug !== undefined || projectRef !== undefined) {
    const result = await probe(token, context, signal);
    if (result.status !== 'connected') return result;
    if (options.stageToken) {
      const storageFailure = await stageAttemptToken(context, token, signal);
      if (storageFailure) return storageFailure;
    }
    return result;
  }
  const listed = await listSupabaseOrganizations(context, token, signal, {
    unauthorizedCode: 'supabase_invalid_token',
    unavailableCode: 'supabase_unavailable',
    phase: 'supabase.verification',
  });
  if (!listed.ok) return listed.failure;
  const selection = selectSupabaseOrganization(listed.organizations, undefined);
  if (selection.status === 'rejected') {
    return { status: 'rejected', diagnostic: diagnostic(selection.code) };
  }
  if (selection.status === 'configurationRequired') {
    if (options.stageToken) {
      const storageFailure = await stageAttemptToken(context, token, signal);
      if (storageFailure) return storageFailure;
    }
    return selection;
  }
  if (!context.stageAccountConfiguration) {
    if (options.stageToken) {
      const storageFailure = await stageAttemptToken(context, token, signal);
      if (storageFailure) return storageFailure;
    }
    return { status: 'configurationRequired', fields: [supabaseOrganizationField([selection.organization])] };
  }
  try {
    await context.stageAccountConfiguration({
      values: { ...context.configuration.values, organizationSlug: selection.organization.slug },
      fields: [supabaseOrganizationField([selection.organization])],
    });
  } catch (error) {
    signal.throwIfAborted();
    const failureCause = projectActionFailureCauseV1(error, 'supabase.verification', { allowUnknownErrorCode: isPluginError(error) });
    return withActionFailureDiagnostic({ status: 'unavailable', diagnostic: {
      ...diagnostic(failureCause.errorCode ?? 'action_failed'), details: { failureCause },
    } }, { phase: 'supabase.verification', causeKind: 'native_failure', error: new Error(failureCause.errorClass) });
  }
  if (options.stageToken) {
    const storageFailure = await stageAttemptToken(context, token, signal);
    if (storageFailure) return storageFailure;
  }
  return connectedSupabaseOrganization(selection.organization, []);
}
async function health(context: ConnectedAccountReadContext, options?: { signal?: AbortSignal }) {
  const signal = options?.signal ? AbortSignal.any([context.signal, options.signal]) : context.signal;
  signal.throwIfAborted();
  try {
    // Only OAuth grants carry an expiry; reporting it lets the host refresh ahead of it.
    const [token, expiry] = await Promise.all([
      context.credentials.get('token', { signal }),
      context.configuration.target.modeId === 'oauth'
        ? context.credentials.get('expiresAtMs', { signal })
        : Promise.resolve(null),
    ]);
    if (!tokenValid(token)) return { status: 'reconnectRequired' as const, diagnostic: diagnostic('supabase_invalid_token') };
    const expiresAt = expiry === null ? undefined : Number(expiry);
    if (expiresAt !== undefined && !(expiresAt > Date.now())) return { status: 'expired' as const };
    const result = await probe(token, context, signal);
    return result.status === 'rejected' ? { status: 'reconnectRequired' as const, diagnostic: result.diagnostic }
      : result.status === 'connected' && expiresAt !== undefined ? { ...result, expiresAt } : result;
  } catch (error) {
    signal.throwIfAborted();
    const failureCause = projectActionFailureCauseV1(error, 'supabase.health', { allowUnknownErrorCode: isPluginError(error) });
    return withActionFailureDiagnostic({ status: 'unavailable' as const, diagnostic: {
      ...diagnostic(failureCause.errorCode ?? 'action_failed'), details: { failureCause },
    } }, { phase: 'supabase.health', causeKind: 'native_failure', error: new Error(failureCause.errorClass) });
  }
}
const materialize: NonNullable<ConnectedAccountPortableRuntime['materialize']> = async (request, context, options): Promise<ConnectedAccountMaterialization> => {
  const signal = options?.signal ? AbortSignal.any([context.signal, options.signal]) : context.signal;
  signal.throwIfAborted();
  if (request.kind !== 'httpHeaders' || request.origin !== origin || request.headerNames.some(name => name.toLowerCase() !== 'authorization')) throw new PluginError({ code: 'credential_unavailable' });
  if (request.headerNames.length === 0) return { kind: 'httpHeaders', headers: {} };
  try {
    const token = await context.credentials.get('token', { signal });
    signal.throwIfAborted();
    if (!tokenValid(token)) throw new PluginError({ code: 'credential_unavailable' });
    return { kind: 'httpHeaders', headers: { authorization: `Bearer ${token}` } };
  } catch { signal.throwIfAborted(); throw new PluginError({ code: 'credential_unavailable' }); }
};

export const supabaseConnectedAccountRuntime: ConnectedAccountRuntime = {
  authentication: { modes: { token: { kind: 'manual', async complete(input, context, options) {
    const signal = options?.signal ? AbortSignal.any([context.signal, options.signal]) : context.signal;
    const token = input.fields.token;
    if (!tokenValid(token)) return { status: 'rejected', diagnostic: diagnostic('supabase_invalid_token') };
    return await authenticateToken(token, context, signal, { stageToken: true });
  },
  // Continues after the organization choice, with the token already staged on this attempt.
  async reconcile(context, options) {
    const signal = options?.signal ? AbortSignal.any([context.signal, options.signal]) : context.signal;
    signal.throwIfAborted();
    let token: string | null;
    try { token = await context.attemptCredentials.get('token', { signal }); }
    catch {
      signal.throwIfAborted();
      return { status: 'unavailable', diagnostic: diagnostic('supabase_credential_storage_unavailable') };
    }
    if (!tokenValid(token)) return { status: 'rejected', diagnostic: diagnostic('supabase_invalid_token') };
    return await authenticateToken(token, context, signal, { stageToken: false });
  } }, oauth: supabaseOAuthMode } },
  status: health,
  refresh(context, options) { return context.configuration.target.modeId === 'oauth' ? refreshSupabaseOAuth(context, options) : health(context, options); },
  async revoke(context, options) {
    if (context.configuration.target.modeId === 'oauth') return revokeSupabaseOAuth(context, options);
    return { status: 'remoteUnsupported', diagnostic: diagnostic('supabase_manual_revoke_required') };
  },
  materialize,
};

export const supabasePortableRuntime: ConnectedAccountPortableRuntime = {
  authentication: supabaseConnectedAccountRuntime.authentication,
  materialize,
};
