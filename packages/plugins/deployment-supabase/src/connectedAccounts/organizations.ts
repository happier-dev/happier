import {
  isPluginError,
  projectActionFailureCauseV1,
  withActionFailureDiagnostic,
} from '@happier-dev/plugin-sdk/errors';
import type {
  ConnectedAccountAuthCompletionResult,
  ConnectedAccountAuthenticationContext,
  ConnectedAccountReadContext,
  PluginConnectedAccountConfigurationFieldV2,
} from '@happier-dev/plugin-sdk/connected-accounts';

export const SUPABASE_API_ORIGIN = 'https://api.supabase.com';
export const SUPABASE_ORGANIZATIONS_URL = `${SUPABASE_API_ORIGIN}/v1/organizations`;

export type SupabaseOrganization = Readonly<{ slug: string; name: string }>;
export type SupabaseOrganizationContext =
  | ConnectedAccountAuthenticationContext
  | ConnectedAccountReadContext;
export type SupabaseOrganizationFailure = Extract<
  ConnectedAccountAuthCompletionResult,
  { status: 'rejected' | 'unavailable' }
>;

export const supabaseDiagnostic = (code: string) => ({
  code,
  severity: 'error' as const,
});

const slugText = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && !/\s/u.test(value);

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Supabase refuses scope with a 403 in its JSON error envelope (`message`, or
 * `missing_permissions` for a scoped PAT). An opaque 403 settles as unavailable.
 * https://supabase.com/blog/scope-your-personal-access-tokens
 */
export function isSupabaseRefusal(body: Uint8Array): boolean {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(body));
    return (
      isObject(value) &&
      (('missing_permissions' in value && Array.isArray(value.missing_permissions)) ||
        ('message' in value && typeof value.message === 'string'))
    );
  } catch {
    return false;
  }
}

export function supabaseOrganizationField(
  organizations: readonly SupabaseOrganization[],
): PluginConnectedAccountConfigurationFieldV2 {
  return {
    id: 'organizationSlug',
    title: 'Supabase organization',
    required: true,
    secret: false,
    schema: { type: 'string', enum: organizations.map((item) => item.slug) },
    presentation: {
      options: organizations.map((item) => ({ value: item.slug, title: item.name })),
    },
  };
}

export function connectedSupabaseOrganization(
  organization: SupabaseOrganization,
  scopes: readonly string[],
) {
  return {
    status: 'connected' as const,
    displayName: organization.name,
    providerIdentity: {
      accountId: null,
      email: null,
      organizationId: organization.slug,
    },
    scopes,
  };
}

export type SupabaseOrganizationSelection =
  | Readonly<{ status: 'selected'; organization: SupabaseOrganization; autoSelected: boolean }>
  | Readonly<{
      status: 'configurationRequired';
      fields: readonly PluginConnectedAccountConfigurationFieldV2[];
    }>
  | Readonly<{
      status: 'rejected';
      code:
        | 'supabase_organization_unavailable'
        | 'supabase_scope_mismatch'
        | 'supabase_organization_required';
    }>;

/**
 * Canonical organization selection shared by OAuth and personal-access-token
 * connect flows: explicit slug validates exact match; omitted slug auto-picks a
 * single visible org or offers the org list when several are visible.
 */
export function selectSupabaseOrganization(
  organizations: readonly SupabaseOrganization[],
  configuredSlug: unknown,
): SupabaseOrganizationSelection {
  if (configuredSlug === undefined) {
    if (organizations.length === 1) {
      return { status: 'selected', organization: organizations[0]!, autoSelected: true };
    }
    if (organizations.length > 1) {
      return {
        status: 'configurationRequired',
        fields: [supabaseOrganizationField(organizations)],
      };
    }
    return { status: 'rejected', code: 'supabase_organization_unavailable' };
  }
  if (typeof configuredSlug !== 'string' || !configuredSlug.trim()) {
    return { status: 'rejected', code: 'supabase_organization_required' };
  }
  const match = organizations.find((item) => item.slug === configuredSlug);
  return match
    ? { status: 'selected', organization: match, autoSelected: false }
    : { status: 'rejected', code: 'supabase_scope_mismatch' };
}

export async function listSupabaseOrganizations(
  context: SupabaseOrganizationContext,
  token: string,
  signal: AbortSignal,
  options: Readonly<{
    unauthorizedCode: string;
    unavailableCode: string;
    phase: string;
  }>,
): Promise<
  | Readonly<{ ok: true; organizations: SupabaseOrganization[] }>
  | Readonly<{ ok: false; failure: SupabaseOrganizationFailure }>
> {
  signal.throwIfAborted();
  try {
    const response = await context.services.http.request(
      {
        url: SUPABASE_ORGANIZATIONS_URL,
        method: 'GET',
        redirect: 'error',
        headers: { authorization: `Bearer ${token}` },
      },
      { signal },
    );
    signal.throwIfAborted();
    if (response.status === 401) {
      return {
        ok: false,
        failure: {
          status: 'rejected',
          diagnostic: supabaseDiagnostic(options.unauthorizedCode),
        },
      };
    }
    if (
      response.status === 404 ||
      (response.status === 403 && isSupabaseRefusal(response.body))
    ) {
      return {
        ok: false,
        failure: {
          status: 'rejected',
          diagnostic: supabaseDiagnostic('supabase_organization_unavailable'),
        },
      };
    }
    if (response.status !== 200 || response.finalUrl !== SUPABASE_ORGANIZATIONS_URL) {
      return {
        ok: false,
        failure: {
          status: 'unavailable',
          diagnostic: {
            ...supabaseDiagnostic(options.unavailableCode),
            details: {
              failureCause: projectActionFailureCauseV1(
                { response: { status: response.status } },
                options.phase,
              ),
              ...(response.status === 429 ? { failureClass: 'rateLimit' } : {}),
            },
          },
        },
      };
    }
    const body: unknown = JSON.parse(new TextDecoder().decode(response.body));
    if (!Array.isArray(body)) {
      return {
        ok: false,
        failure: {
          status: 'unavailable',
          diagnostic: supabaseDiagnostic(options.unavailableCode),
        },
      };
    }
    const organizations: SupabaseOrganization[] = [];
    for (const item of body) {
      if (
        !isObject(item) ||
        !slugText(item.slug) ||
        typeof item.name !== 'string' ||
        !item.name.trim()
      ) {
        return {
          ok: false,
          failure: {
            status: 'unavailable',
            diagnostic: supabaseDiagnostic(options.unavailableCode),
          },
        };
      }
      organizations.push({ slug: item.slug, name: item.name });
    }
    return { ok: true, organizations };
  } catch (error) {
    signal.throwIfAborted();
    const failureCause = projectActionFailureCauseV1(error, options.phase, {
      allowUnknownErrorCode: isPluginError(error),
    });
    return {
      ok: false,
      failure: withActionFailureDiagnostic(
        {
          status: 'unavailable',
          diagnostic: {
            ...supabaseDiagnostic(failureCause.errorCode ?? 'action_failed'),
            details: { failureCause },
          },
        },
        {
          phase: options.phase,
          causeKind: 'native_failure',
          error: new Error(failureCause.errorClass),
        },
      ),
    };
  }
}
