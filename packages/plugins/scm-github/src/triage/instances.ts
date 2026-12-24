import type { GithubTriageInvocationContext } from './invocation.js';
import { readTriageSourceAccountListingV1 } from '@happier-dev/triage-sources/runtime';
import {
  projectTriageDisplayTextV1,
  type TriageListInstancesResultV1,
  type TriageSourceInstanceDraftV1,
  type TriageSourceCredentialBindingV1,
} from '@happier-dev/triage-protocol/v1';

import {
  decodeGithubJsonResponse,
  createGithubListedAccountApiClient,
  createGithubNativeApiClient,
  type GithubApiClientV1,
} from '../observations/githubApiClient.js';
import {
  GITHUB_API_ORIGIN,
  GITHUB_CONNECTED_ACCOUNT_PURPOSE,
  GITHUB_CONNECTED_ACCOUNT_SERVICE,
} from '../observations/githubProviderContracts.js';

import { buildGithubTriageAccountDraft } from './configuration.js';
import { GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1 } from './contribution.js';
import {
  classifyGithubResponseFailure,
  classifyGithubTransportFailure,
  isGithubSuccessStatus,
} from './errors.js';
import { readGithubAbsoluteWebUrl } from './locator.js';
import { toTriageFailure } from './mapping/protocol.js';
import type { GithubTriageFailureV1 } from './types.js';

/**
 * GitHub discovery: exact-account candidates, or this machine's authenticated
 * native login when the purpose has no selected account.
 *
 * Discovery uses the generic bounded account-metadata listing and native
 * materialization for this source's own declared purpose. It never enumerates GitHub users, never invents a
 * cursor the incumbent owner does not have, and never writes a configured instance:
 * a candidate stays a Settings choice until the user invokes the target-owned
 * administration Action. A truncated listing is reported as `incomplete` rather
 * than silently dropping an account the user has configured.
 *
 * An unbound purpose with unavailable machine authentication reports the native
 * service's sign-in failure, so Settings can offer the existing gh-login remedy.
 * Other materialization refusals never authorize native fallback.
 */

export type GithubTriageInstancesDependenciesV1 = Readonly<{
  /** Injected clock; a provider-directed retry instant is never guessed. */
  now?: () => number;
}>;

type CandidateOutcome =
  | Readonly<{ kind: 'candidate'; draft: TriageSourceInstanceDraftV1 }>
  | Readonly<{ kind: 'failed'; failure: GithubTriageFailureV1 }>;

type GithubAccountIdentity = Readonly<{ displayName: string; login: string | null; webUrl: string | null }>;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readAccountIdentity(body: unknown): GithubAccountIdentity | null {
  if (!isRecord(body)) return null;
  const login = typeof body.login === 'string' ? body.login.trim() : '';
  if (!login) return null;
  const name = typeof body.name === 'string' ? projectTriageDisplayTextV1(body.name).value.trim() : '';
  return Object.freeze({ displayName: name || login, login: name ? login : null, webUrl: readGithubAbsoluteWebUrl(body.html_url) });
}

/** Who this credential reads as, or `null` when GitHub did not say: an entry is still worth showing without it. */
export async function readGithubViewerLogin(client: GithubApiClientV1): Promise<string | null> {
  try {
    const response = await client.request({ url: `${GITHUB_API_ORIGIN}/user` });
    const body = isGithubSuccessStatus(response.status) ? decodeGithubJsonResponse(response) : null;
    return isRecord(body) && typeof body.login === 'string' && body.login.trim() ? body.login.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Reauthorizes one exact listed account and reads its identity. The read is the
 * candidate's display authority: no display fact is copied from the host's account
 * metadata, and no candidate exists without a current authorized provider response.
 */
async function readCandidate(
  binding: TriageSourceCredentialBindingV1,
  context: GithubTriageInvocationContext,
  now: () => number,
  nativeClient?: GithubApiClientV1,
): Promise<CandidateOutcome> {
  let identity: GithubAccountIdentity | null;
  try {
    const client = nativeClient ?? ('account' in binding
      ? await createGithubListedAccountApiClient(context, binding.account)
      : await createGithubNativeApiClient(context, binding.service));
    const response = await client.request({ url: `${GITHUB_API_ORIGIN}/user` });
    if (!isGithubSuccessStatus(response.status)) {
      return Object.freeze({
        kind: 'failed' as const,
        failure: classifyGithubResponseFailure(response, now()),
      });
    }
    identity = readAccountIdentity(decodeGithubJsonResponse(response));
  } catch (error) {
    return Object.freeze({ kind: 'failed' as const, failure: classifyGithubTransportFailure(error) });
  }
  if (identity === null) {
    return Object.freeze({
      kind: 'failed' as const,
      failure: Object.freeze({
        class: 'unsupportedContract' as const,
        code: 'github_account_identity_invalid',
      }),
    });
  }
  const draft = buildGithubTriageAccountDraft(binding, Object.freeze({
    v: 1,
    displayLabel: identity.displayName,
    // The name leads when it differs from the login.
    ...(identity.login === null ? {} : { displayPath: identity.login }),
    ...(identity.webUrl === null ? {} : { webUrl: identity.webUrl }),
  }));
  if (draft === null) {
    return Object.freeze({
      kind: 'failed' as const,
      failure: Object.freeze({
        class: 'unsupportedContract' as const,
        code: 'github_configuration_unencodable',
      }),
    });
  }
  return Object.freeze({ kind: 'candidate' as const, draft });
}

export async function listGithubTriageInstances(
  context: GithubTriageInvocationContext,
  dependencies: GithubTriageInstancesDependenciesV1 = {},
): Promise<TriageListInstancesResultV1> {
  const now = dependencies.now ?? Date.now;
  const listing = await readTriageSourceAccountListingV1({
    connectedAccounts: context.services.connectedAccounts,
    purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE,
    signal: context.signal,
  });
  if (listing.kind === 'failed') {
    // The source learned nothing about its configured accounts, which is not the
    // same as learning that there are none.
    return Object.freeze({
      kind: 'failed' as const,
      failure: toTriageFailure(listing.reason === 'deadline'
        ? Object.freeze({ class: 'transient' as const, code: 'github_request_timed_out' })
        : listing.reason === 'cancelled'
          ? Object.freeze({ class: 'transient' as const, code: 'github_request_cancelled' })
          : classifyGithubTransportFailure(listing.error)),
    });
  }
  let nativeClient: GithubApiClientV1 | undefined;
  let nativeFailure: GithubTriageFailureV1 | undefined;
  if (listing.kind === 'unbound') {
    try {
      nativeClient = await createGithubNativeApiClient(context);
    } catch (error) {
      context.signal.throwIfAborted();
      const failure = classifyGithubTransportFailure(error);
      if (failure.code === 'plugin_connected_account_native_unavailable') {
        nativeFailure = failure;
      }
    }
  }
  const listed = listing.kind === 'unbound'
    ? Object.freeze({ status: 'complete' as const, accounts: Object.freeze([]) })
    : listing.listing;

  const candidates: TriageSourceInstanceDraftV1[] = [];
  const failures: Array<Readonly<{
    binding: TriageSourceInstanceDraftV1['binding'];
    failure: ReturnType<typeof toTriageFailure>;
  }>> = [];
  if (listing.kind === 'unbound' && (nativeClient !== undefined || nativeFailure !== undefined)) {
    const binding: TriageSourceCredentialBindingV1 = Object.freeze({
      purpose: GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1.purpose,
      source: 'native' as const,
      service: GITHUB_CONNECTED_ACCOUNT_SERVICE,
    });
    if (nativeClient !== undefined) {
      const outcome = await readCandidate(binding, context, now, nativeClient);
      if (outcome.kind === 'candidate') candidates.push(outcome.draft);
      else failures.push(Object.freeze({ binding, failure: toTriageFailure(outcome.failure) }));
    } else if (nativeFailure !== undefined) {
      failures.push(Object.freeze({ binding, failure: toTriageFailure(nativeFailure) }));
    }
  }
  const accountOutcomes = await Promise.all(listed.accounts.map(async (listedAccount) => {
    const binding = Object.freeze({
      purpose: GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1.purpose,
      account: listedAccount.account,
    });
    const outcome = await readCandidate(binding, context, now);
    return { binding, outcome };
  }));
  for (const { binding, outcome } of accountOutcomes) {
    if (outcome.kind === 'candidate') {
      candidates.push(outcome.draft);
      continue;
    }
    failures.push(Object.freeze({
      binding,
      failure: toTriageFailure(outcome.failure),
    }));
  }

  const frozenCandidates = Object.freeze([...candidates]);
  const frozenFailures = Object.freeze([...failures]);
  // The incumbent metadata owner has no resumable cursor, so a truncated listing
  // can never be completed by another call: it is reported as incomplete instead of
  // presenting a short list as the user's whole configured set.
  return listed.status === 'truncated'
    ? Object.freeze({
      kind: 'incomplete' as const,
      candidates: frozenCandidates,
      failures: frozenFailures,
      failure: Object.freeze({
        class: 'unsupportedContract' as const,
        code: 'github_account_listing_truncated',
      }),
    })
    : Object.freeze({
      kind: 'complete' as const,
      candidates: frozenCandidates,
      failures: frozenFailures,
    });
}
