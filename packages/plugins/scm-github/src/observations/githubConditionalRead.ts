import { readTriageResponseHeaderV1 } from '@happier-dev/triage-protocol/v1';
import type { GithubChecksBatchReadV1 } from '../triage/checksCondition.js';
import type { GithubApiClientV1, GithubApiResponseV1 } from './githubApiClient.js';

type Representation = Readonly<{ etag: string; response: GithubApiResponseV1 }>;
export type GithubConditionalChecksEntry = Readonly<{ witnesses: readonly string[]; value: GithubChecksBatchReadV1 }>;
export type GithubReadDemand = 'channelPoll' | 'pullRequestStatus' | 'listRuns' | 'readRun' | 'listJobs' | 'readJob';
type ReadRequest = Parameters<GithubApiClientV1['request']>[0];
type RunningRead = Readonly<{ url: string; validator: string }>;
type ConditionalState = {
  readonly representations: Map<string, Representation>;
  readonly checks: Map<string, GithubConditionalChecksEntry>;
  // Undefined when this cycle did not perform a Forge cadence decision.
  runningRead?: RunningRead | null;
};
type ConditionalCycle = Readonly<{
  current: ConditionalState;
  previous: ConditionalState | undefined;
  acquired: Map<string, GithubApiResponseV1>;
}>;
const statesByLifetime = new WeakMap<object, Map<GithubReadDemand, ConditionalState>>();
const cyclesByClient = new WeakMap<GithubApiClientV1, ConditionalCycle>();

function requestKey(input: ReadRequest): string {
  const headers = Object.entries(input.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value] as const)
    .sort(([left], [right]) => left.localeCompare(right));
  return JSON.stringify([input.url, headers]);
}
export function getGithubConditionalChecksCache(client: GithubApiClientV1) {
  const cycle = cyclesByClient.get(client);
  if (!cycle) return undefined;
  return {
    get: (key: string) => cycle.current.checks.get(key) ?? cycle.previous?.checks.get(key),
    set: (key: string, value: GithubConditionalChecksEntry) => cycle.current.checks.set(key, value),
    delete: (key: string) => cycle.current.checks.delete(key),
    hasPrior: () => (cycle.previous?.checks.size ?? 0) > 0,
  };
}
/** Reuse only a witness already acquired by this admitted read, never a prior cycle. */
export function readGithubConditionalWitness(client: GithubApiClientV1, input: ReadRequest) {
  const current = cyclesByClient.get(client)?.acquired.get(requestKey(input));
  return current === undefined ? client.request(input) : Promise.resolve(current);
}

export function clearGithubConditionalReads(lifetime: object): void {
  for (const state of statesByLifetime.get(lifetime)?.values() ?? []) {
    state.representations.clear();
    state.checks.clear();
    delete state.runningRead;
  }
  statesByLifetime.delete(lifetime);
}

/** Keep only the preceding completed read for each kind of demand. An unrelated
 * demand never adds its URLs or checks to an ever-growing credential cache. */
export function beginGithubConditionalRead(client: GithubApiClientV1, cycle: GithubApiClientV1, demand: GithubReadDemand): () => void {
  const lifetime = client.immutableDefinitionLifetime ?? client;
  let latest = statesByLifetime.get(lifetime);
  if (latest === undefined) {
    latest = new Map();
    statesByLifetime.set(lifetime, latest);
  }
  const scope: ConditionalCycle = {
    current: { representations: new Map(), checks: new Map() },
    previous: latest.get(demand),
    acquired: new Map(),
  };
  cyclesByClient.set(cycle, scope);
  const retained = latest;
  return () => {
    if (scope.acquired.size > 0 || scope.current.runningRead !== undefined) retained.set(demand, scope.current);
  };
}

export function hadGithubConditionalRunningRead(client: GithubApiClientV1, request: ReadRequest): boolean {
  const previous = cyclesByClient.get(client)?.previous?.runningRead;
  return previous != null && previous.url === request.url
    && previous.validator === readTriageResponseHeaderV1(request.headers ?? {}, 'if-none-match');
}

export function retainGithubConditionalRunningRead(client: GithubApiClientV1, read: RunningRead | undefined): void {
  const scope = cyclesByClient.get(client);
  if (!scope) return;
  scope.current.runningRead = read ?? null;
}

/** Revalidation still passes current HTTP admission. Cursor-owned validators
 * retain their raw 304 contract. */
export async function requestGithubConditionalRead(
  client: GithubApiClientV1,
  input: ReadRequest,
  cycle: GithubApiClientV1,
): Promise<GithubApiResponseV1> {
  const scope = cyclesByClient.get(cycle);
  if (!scope || (input.method ?? 'GET') !== 'GET' || input.body !== undefined
    || readTriageResponseHeaderV1(input.headers ?? {}, 'if-none-match') !== null
    || readTriageResponseHeaderV1(input.headers ?? {}, 'if-modified-since') !== null) {
    return client.request(input);
  }
  const { representations } = scope.current;
  const key = requestKey(input);
  const prior = scope.acquired.has(key) ? representations.get(key) : scope.previous?.representations.get(key);
  const response = await client.request(prior === undefined ? input : {
    ...input, headers: { ...input.headers, 'If-None-Match': prior.etag },
  });
  if (response.status === 200) {
    const etag = readTriageResponseHeaderV1(response.headers, 'etag');
    if (etag) representations.set(key, { etag, response });
    else representations.delete(key);
  }
  if (response.status !== 304 || prior === undefined) {
    scope.acquired.set(key, response);
    return response;
  }
  // Pagination and content metadata describe the retained representation. Timing
  // and budget headers always come from this revalidation, never the old 200.
  const headers: Record<string, string> = { ...response.headers };
  for (const name of ['etag', 'link', 'content-type']) {
    if (readTriageResponseHeaderV1(headers, name) !== null) continue;
    const value = readTriageResponseHeaderV1(prior.response.headers, name);
    if (value !== null) headers[name] = value;
  }
  const retained = { ...response, status: 200, headers, body: prior.response.body };
  representations.set(key, { etag: readTriageResponseHeaderV1(headers, 'etag') ?? prior.etag, response: retained });
  scope.acquired.set(key, retained);
  return retained;
}
