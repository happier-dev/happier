import type { JsonValue } from '@happier-dev/plugin-sdk';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/plugin-sdk/connected-accounts';
import { MAX_TRIAGE_IDENTIFIER_UTF8_BYTES_V1, projectTriageDisplayTextV1, type TriageSourceFailureV1 } from '@happier-dev/triage-protocol/v1';
import type { GithubBoundApiClientV1 } from './githubApiClient.js';
import type { GithubHttpInvocationContextV1 } from './githubHttpInvocation.js';

/** A name a person gave an account may be longer than a failure carries. */
const accountName = (name: string | undefined): Readonly<{ login?: string }> => {
  const login = name && projectTriageDisplayTextV1(name, MAX_TRIAGE_IDENTIFIER_UTF8_BYTES_V1).value;
  return login ? { login } : {};
};

/** Say which login was refused: the source this invocation selected, and the name GitHub or the person gives it. */
export async function nameRefusedGithubSignIn<T>(result: T, bound: GithubBoundApiClientV1 | undefined,
  context: Pick<GithubHttpInvocationContextV1, 'githubSelectedAccount' | 'githubSelectedAccountName'>): Promise<T> {
  if (typeof result !== 'object' || result === null || !('failure' in result)) return result;
  const failure = result.failure as TriageSourceFailureV1 | undefined;
  if (failure?.class !== 'permission' && failure?.class !== 'authentication') return result;
  const source = bound?.source ?? (context.githubSelectedAccount ? 'github' : undefined);
  if (source === undefined) return result;
  // GitHub names no login for a credential it no longer accepts.
  const login = (bound && failure.class === 'permission'
    ? await (await import('../triage/instances.js')).readGithubViewerLogin(bound.client) : null)
    ?? (source === 'github' ? context.githubSelectedAccountName : undefined);
  return { ...result, failure: { ...failure, signIn: {
    kind: source === 'gh' ? 'machine' : 'account', ...accountName(login),
  } } } as T;
}

/** A chosen account that can't be used is refused before anything is sent. Every other refusal stays the host's own. */
export function refuseChosenGithubAccount(error: unknown, kind: 'unavailable' | 'rejected'): JsonValue {
  const { code, displayName, details } = (error ?? {}) as Readonly<{ code?: unknown; displayName?: unknown; details?: Readonly<{ reasonCode?: unknown }> | null }>;
  if (code === 'plugin_connected_account_settings_unavailable') return { kind, failure: { class: 'transient', code } };
  if (code !== CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired
    && !(code === 'plugin_connected_account_binding_unavailable' && details?.reasonCode === 'target_unavailable')) throw error;
  return { kind, failure: { class: 'authentication', code, signIn: {
    kind: 'account', ...accountName(typeof displayName === 'string' ? displayName : undefined) } } };
}
