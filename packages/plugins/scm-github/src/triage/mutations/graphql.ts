import type { TriageSourceFailureV1 } from '@happier-dev/triage-protocol/v1';
import { settleAtMostOnceProviderWrite } from '@happier-dev/triage-sources/runtime';

import {
  decodeGithubJsonResponse,
  readGithubRetryAfterMs,
  type GithubApiClientV1,
} from '../../observations/githubApiClient.js';

import {
  classifyGithubResponseFailure,
  classifyGithubTransportFailure,
  isGithubSuccessStatus,
  isGithubWriteResponseAmbiguous,
} from '../errors.js';
import { buildGithubApiUrl } from '../locator.js';
import { toTriageFailure } from '../mapping/protocol.js';
import { classifyGithubUnprocessable, type GithubResponseFailureV1 } from '../../observations/githubResponseFailure.js';

/**
 * The one GraphQL request this vertical makes, and the one place its answer is
 * classified.
 *
 * GitHub does not expose every transition over REST. Draft → ready for review is
 * the first one this source needs: `PATCH /pulls/{n}` documents `title`, `body`,
 * `state`, `base` and `maintainer_can_modify` and no draft field, so the native
 * transition is `markPullRequestReadyForReview`. Sending a REST field GitHub
 * does not document would be silently ignored — the worst outcome, because the
 * user would believe the pull request is ready. Review-thread resolution is the
 * second: a thread is a GraphQL-only entity, so BOTH the read that identifies it
 * and the mutation that changes it travel this one path — which is why the
 * function is named for the request rather than for the mutation.
 *
 * GRAPHQL ANSWERS `200 OK` FOR ITS OWN FAILURES. A transport success is not a
 * claim that the mutation ran: a rejected mutation returns `200` with a
 * populated `errors` array and `data: null`. Reading only the status here would
 * make every refusal look like success, which is exactly the class of mistake
 * the confirming read exists to catch — so both gates are applied.
 *
 * The failure vocabulary is deliberately the SAME one `errors.ts` produces for
 * REST. GitHub publishes an error `type` on each GraphQL error, and mapping it
 * onto the existing codes keeps one classification vocabulary for this source
 * rather than a second, GraphQL-shaped one a surface would have to learn.
 */

export const GITHUB_GRAPHQL_URL = buildGithubApiUrl(['graphql']);

function graphqlUrl(apiBaseUrl: string | undefined): string {
  if (apiBaseUrl === undefined) return GITHUB_GRAPHQL_URL;
  const api = new URL(apiBaseUrl);
  // GitHub Enterprise REST uses /api/v3; its GraphQL endpoint is /api/graphql.
  return new URL(api.pathname.replace(/\/+$/, '') === '/api/v3' ? '/api/graphql' : '/graphql', api.origin).href;
}

/** A GraphQL response that carried neither `errors` nor a usable `data` object. */
const GRAPHQL_RESPONSE_INVALID_FAILURE: TriageSourceFailureV1 = Object.freeze({
  class: 'unsupportedContract',
  code: 'github_graphql_response_invalid',
});

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * GitHub's own published GraphQL error `type` vocabulary, mapped onto the exact
 * codes `classifyGithubResponseFailure` already emits for the equivalent REST
 * status. An unrecognized type keeps its own code rather than being flattened
 * into a nearby one.
 */
export function classifyGithubGraphqlError(errors: readonly unknown[]): GithubResponseFailureV1 {
  const first = errors.find(isRecord);
  const type = typeof first?.type === 'string' ? first.type.trim() : '';
  switch (type) {
    case 'INSUFFICIENT_SCOPES':
      return Object.freeze({ class: 'permission', code: 'insufficient_scope' });
    case 'FORBIDDEN':
      return Object.freeze({ class: 'permission', code: 'github_forbidden' });
    case 'NOT_FOUND':
      return Object.freeze({ class: 'unknown', code: 'github_not_found' });
    case 'RATE_LIMITED':
      return Object.freeze({ class: 'rateLimit', code: 'github_rate_limited' });
    case 'UNPROCESSABLE':
      return classifyGithubUnprocessable(typeof first?.message === 'string' ? [first.message] : []);
    default:
      return Object.freeze({ class: 'unknown', code: 'github_graphql_error' });
  }
}

export type GithubGraphqlOutcomeV1 =
  | Readonly<{ ok: true; data: Readonly<Record<string, unknown>> }>
  | Readonly<{
    ok: false;
    failure: TriageSourceFailureV1;
    /** The request could have reached GitHub before this response was lost or malformed. */
    mayHaveChanged: boolean;
  }>;

/** Native atomic mutation payloads settle through the existing at-most-once owner. */
export async function settleGithubGraphqlMutation<TApplied extends Readonly<{ kind: 'applied' }>>(
  request: Readonly<{ query: string; variables: Readonly<Record<string, unknown>> }>,
  project: (data: Readonly<Record<string, unknown>>) => TApplied | null,
  dependencies: Readonly<{ client: GithubApiClientV1; now: () => number }>,
): Promise<TApplied | Readonly<{ kind: 'uncertain'; failure?: TriageSourceFailureV1 }>
  | Readonly<{ kind: 'failed'; failure: TriageSourceFailureV1 }>> {
  const settled = await settleAtMostOnceProviderWrite<GithubGraphqlOutcomeV1, TApplied, TriageSourceFailureV1>({
    dispatch: () => sendGithubGraphqlRequest(request, dependencies),
    mayHaveChanged: response => response.ok || response.mayHaveChanged,
    confirm: async response => {
      if (!response.ok) return { kind: 'uncertain' as const, failure: response.failure };
      const applied = project(response.data);
      return applied === null ? { kind: 'uncertain' as const } : { kind: 'applied' as const, observation: applied };
    },
  });
  if (settled.kind === 'applied') return settled.observation;
  if (settled.kind === 'settled' && !settled.result.ok) return { kind: 'failed', failure: settled.result.failure };
  return { kind: 'uncertain', ...(settled.kind === 'uncertain' && settled.failure !== undefined ? { failure: settled.failure } : {}) };
}

export async function sendGithubGraphqlRequest(
  request: Readonly<{
    query: string;
    variables: Readonly<Record<string, unknown>>;
    /** Provider REST endpoint already resolved by the hosting owner. */
    apiBaseUrl?: string;
    /** Trusted static query call sites only; mutation callers never set this. */
    readOnlyGraphql?: true;
  }>,
  dependencies: Readonly<{ client: Pick<GithubApiClientV1, 'request' | 'requestId'>; now: () => number }>,
): Promise<GithubGraphqlOutcomeV1> {
  function failed(failure: TriageSourceFailureV1, mayHaveChanged: boolean): GithubGraphqlOutcomeV1 {
    return Object.freeze({
      ok: false as const,
      failure: failure.requestId !== undefined || dependencies.client.requestId === undefined ? failure
        : Object.freeze({ ...failure, requestId: dependencies.client.requestId }),
      mayHaveChanged,
    });
  }
  let response;
  try {
    response = await dependencies.client.request({
      url: graphqlUrl(request.apiBaseUrl),
      method: 'POST',
      ...(request.readOnlyGraphql === true ? { readOnlyGraphql: true } : {}),
      headers: { 'content-type': 'application/json' },
      body: new TextEncoder().encode(JSON.stringify({
        query: request.query,
        variables: request.variables,
      })),
    });
  } catch (error) {
    return failed(toTriageFailure(classifyGithubTransportFailure(error)), true);
  }

  if (!isGithubSuccessStatus(response.status)) {
    return failed(toTriageFailure(classifyGithubResponseFailure(response, dependencies.now())), isGithubWriteResponseAmbiguous(response));
  }

  let body: unknown;
  try {
    body = decodeGithubJsonResponse(response);
  } catch (error) {
    // A 2xx with an unreadable body can be an answer lost after the mutation
    // ran, so a caller that wrote must reconcile rather than retry blindly.
    return failed(toTriageFailure(classifyGithubTransportFailure(error)), true);
  }
  if (!isRecord(body)) {
    return failed(GRAPHQL_RESPONSE_INVALID_FAILURE, true);
  }
  // `errors` decides before `data` does: a partial GraphQL response carries both,
  // and treating a populated `errors` array as success is the whole failure mode
  // this module exists to prevent.
  if (Array.isArray(body.errors) && body.errors.length > 0) {
    const failure = classifyGithubGraphqlError(body.errors);
    const nowMs = dependencies.now();
    const retryAfterMs = failure.class === 'rateLimit' ? readGithubRetryAfterMs(response.headers, nowMs) : null;
    const data = isRecord(body.data) ? body.data : null;
    const path: unknown = (failure.class === 'permission' || failure.code === 'github_unprocessable') && body.errors.length === 1
      ? body.errors.find(isRecord)?.path : undefined;
    // GitHub may deny or refuse the sole mutation field itself and return it as null.
    // A nested field error can occur while reading the result of a completed write.
    const deniedMutation = data !== null && Array.isArray(path) && path.length === 1
      && typeof path[0] === 'string' && data[path[0]] === null && Object.keys(data).length === 1;
    return failed(retryAfterMs === null ? failure : { ...failure, retryNotBeforeMs: nowMs + retryAfterMs },
      data !== null && !deniedMutation);
  }
  if (!isRecord(body.data)) {
    return failed(GRAPHQL_RESPONSE_INVALID_FAILURE, true);
  }
  return Object.freeze({ ok: true as const, data: body.data });
}
