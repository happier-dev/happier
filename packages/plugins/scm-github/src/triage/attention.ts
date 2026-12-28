import type { GithubTriageInvocationContext } from './invocation.js';
import { decodeTriagePagingTokenV1, encodeTriagePagingTokenV1, readTriageResponseHeaderV1, TriageReadAttentionCredentialInputV1Schema, type TriageReadAttentionResultV1 } from '@happier-dev/triage-protocol/v1';
import { GITHUB_API_ORIGIN } from '../observations/githubProviderContracts.js';
import { openGithubTriageClient, resolveGithubTriageInstance } from './operations.js';
import { readIncludedGithubRepositoryKey } from './configuration.js';
import { buildGithubEntryLocalRef } from './identity.js';
import { readGithubPullRequest } from './get.js';
import { parseGithubRoutingToken, type GithubRepositoryRouteV1 } from './locator.js';
import { createGithubRepositoryReader } from './repositories.js';
import { toTriageFailure, toTriageGetResult } from './mapping/protocol.js';
import { classifyGithubResponseFailure, classifyGithubTransportFailure } from './errors.js';
import { readValidatedGithubFollowUpPage, validateGithubFollowUpPageUrl } from './scan/link.js';

const firstUrl = `${GITHUB_API_ORIGIN}/notifications?all=true&per_page=50`;
const invalid = { kind: 'failed', failure: { class: 'unsupportedContract', code: 'github_attention_invalid' } } as const;
const record = (value: unknown): Record<string, unknown> | null => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;

/** One finite provider page. The caller retains only an opaque conditional/pagination cursor. */
export async function readGithubAttention(input: unknown, context: GithubTriageInvocationContext): Promise<TriageReadAttentionResultV1> {
  const parsed = TriageReadAttentionCredentialInputV1Schema.safeParse(input);
  if (!parsed.success) return invalid;
  const { instance, cursor } = parsed.data;
  const resolved = resolveGithubTriageInstance(instance);
  if (!resolved.ok) return { kind: 'failed', failure: resolved.failure };
  let url = firstUrl;
  let lastModified: string | undefined;
  let etag: string | undefined;
  let etagUrl: string | undefined;
  if (cursor) {
    const retained = decodeTriagePagingTokenV1(cursor.token);
    if (!retained || retained.configuration !== instance.configuration.token || typeof retained.url !== 'string'
      || retained.lastModified !== undefined && typeof retained.lastModified !== 'string'
      || retained.etag !== undefined && typeof retained.etag !== 'string'
      || retained.etagUrl !== undefined && typeof retained.etagUrl !== 'string') return invalid;
    // A provider continuation freezes the incremental filter as well as the page size.
    const feedUrl = new URL(firstUrl);
    try {
      const since = new URL(retained.url).searchParams.get('since');
      if (since !== null) feedUrl.searchParams.set('since', since);
    } catch { return invalid; }
    if (retained.url !== firstUrl && validateGithubFollowUpPageUrl(retained.url, feedUrl.toString()) === null) return invalid;
    url = retained.url;
    lastModified = typeof retained.lastModified === 'string' ? retained.lastModified : undefined;
    etag = typeof retained.etag === 'string' ? retained.etag : undefined;
    etagUrl = typeof retained.etagUrl === 'string' ? retained.etagUrl : undefined;
  }
  const opened = await openGithubTriageClient(instance, context);
  if (!opened.ok) return { kind: 'failed', failure: opened.failure };
  try {
    context.signal.throwIfAborted();
    const headUrlFor = (modifiedAt: string | undefined) => {
      if (modifiedAt === undefined) return firstUrl;
      const feedUrl = new URL(firstUrl);
      feedUrl.searchParams.set('since', new Date(modifiedAt).toISOString().replace('.000Z', 'Z'));
      return feedUrl.toString();
    };
    const head = url === firstUrl;
    if (head && lastModified !== undefined) url = headUrlFor(lastModified);
    const conditionalHeaders: Record<string, string> = {};
    if (head) {
      if (lastModified !== undefined) conditionalHeaders['If-Modified-Since'] = lastModified;
      if (etag !== undefined && etagUrl === url) conditionalHeaders['If-None-Match'] = etag;
    }
    const response = await opened.client.request({
      url,
      ...(Object.keys(conditionalHeaders).length === 0 ? {} : { headers: conditionalHeaders }),
    });
    if (response.status !== 304 && response.status !== 200) return { kind: 'failed', failure: toTriageFailure(classifyGithubResponseFailure(response, context.invokedAtMs)) };
    const header = (name: string) => readTriageResponseHeaderV1(response.headers, name) ?? undefined;
    const seconds = Number(header('x-poll-interval'));
    const pollIntervalMs = Number.isSafeInteger(seconds) && seconds > 0 && Number.isSafeInteger(seconds * 1000) ? seconds * 1000 : undefined;
    let body: unknown[] | null = null;
    if (response.status === 200) {
      const parsedBody: unknown = JSON.parse(new TextDecoder().decode(response.body));
      if (!Array.isArray(parsedBody)) return invalid;
      body = parsedBody;
    }
    const next = response.status === 304 ? { kind: 'ended' as const } : readValidatedGithubFollowUpPage(response.headers, url);
    if (next.kind === 'invalid') return invalid;
    // Later pages must not advance past changes arriving after this walk's head.
    // An empty single-page 200 after an established watermark carries no new threads;
    // keeping the prior watermark keeps `?since=` stable so If-None-Match settles on 304.
    const emptyIdleHead = head && response.status === 200 && next.kind === 'ended'
      && lastModified !== undefined && body !== null && body.length === 0;
    const modified = head
      ? (emptyIdleHead ? lastModified : header('last-modified') ?? lastModified)
      : lastModified;
    const nextHeadUrl = head && next.kind === 'ended' ? headUrlFor(modified) : undefined;
    const responseEtag = header('etag') ?? (response.status === 304 && etagUrl === url ? etag : undefined);
    const retainedEtag = nextHeadUrl !== undefined && nextHeadUrl === url && responseEtag !== undefined
      ? { etag: responseEtag, etagUrl: url } : {};
    const token = encodeTriagePagingTokenV1({ v: 1, configuration: instance.configuration.token,
      url: next.kind === 'next' ? next.url : firstUrl,
      ...(modified === undefined ? {} : { lastModified: modified }),
      ...retainedEtag });
    if (token === null) return invalid;
    const items: Extract<TriageReadAttentionResultV1, { kind: 'page' }>['items'][number][] = [];
    if (body !== null) {
      const matchedEntries: Array<{
        key: string;
        reason: unknown;
        localRef: NonNullable<ReturnType<typeof buildGithubEntryLocalRef>>;
      }> = [];
      const uniqueTargets: Array<{
        key: string;
        route: GithubRepositoryRouteV1;
        localRef: NonNullable<ReturnType<typeof buildGithubEntryLocalRef>>;
      }> = [];
      const seenKeys = new Set<string>();
      for (const raw of body) {
        context.signal.throwIfAborted();
        const row = record(raw); const subject = record(row?.subject); const repository = record(row?.repository);
        if (subject?.type !== 'PullRequest' || typeof subject.url !== 'string') continue;
        const route = new URL(subject.url);
        const path = /^\/repos\/([^/]+)\/([^/]+)\/pulls\/([1-9][0-9]*)$/u.exec(route.pathname);
        if (route.origin !== GITHUB_API_ORIGIN || route.username || route.password || route.hash || !path) continue;
        const repositoryKey = readIncludedGithubRepositoryKey(resolved.configuration, `${path[1]}/${path[2]}`);
        if (repositoryKey === null) continue;
        const repositoryRoute = parseGithubRoutingToken(repositoryKey);
        if (repositoryRoute === null) continue;
        const localRef = buildGithubEntryLocalRef({ kindId: 'pull-request', repositoryId: repository?.id, nativeItemId: path[3] });
        if (!localRef) continue;
        const key = `${repositoryKey}\u0000${localRef.collisionScope}\u0000${localRef.entryId}`;
        matchedEntries.push({ key, reason: row?.reason, localRef });
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          uniqueTargets.push({ key, route: repositoryRoute, localRef });
        }
      }
      if (uniqueTargets.length > 0) {
        const controller = new AbortController();
        const onParentAbort = () => controller.abort(context.signal.reason);
        if (context.signal.aborted) controller.abort(context.signal.reason);
        else context.signal.addEventListener('abort', onParentAbort, { once: true });
        const resultsByKey = new Map<string, ReturnType<typeof toTriageGetResult>>();
        const dependencies = { client: opened.client, now: () => context.invokedAtMs, signal: controller.signal };
        const repositories = createGithubRepositoryReader(dependencies);
        let nextIndex = 0;
        try {
          const workerCount = Math.min(4, uniqueTargets.length);
          await Promise.all(Array.from({ length: workerCount }, async () => {
            while (!controller.signal.aborted) {
              const index = nextIndex;
              nextIndex += 1;
              if (index >= uniqueTargets.length) return;
              const target = uniqueTargets[index]!;
              try {
                // A reason can change to state_change; terminal facts still retire the original review item.
                const read = await readGithubPullRequest(target.localRef, target.route, repositories, dependencies);
                const current = toTriageGetResult(read.observation, instance);
                resultsByKey.set(target.key, current);
                if (current.kind === 'unresolved') {
                  controller.abort();
                  return;
                }
              } catch (error) {
                if (controller.signal.aborted && !context.signal.aborted) return;
                controller.abort();
                throw error;
              }
            }
          }));
        } finally {
          context.signal.removeEventListener('abort', onParentAbort);
        }
        context.signal.throwIfAborted();
        for (const entry of matchedEntries) {
          const current = resultsByKey.get(entry.key);
          // Do not acknowledge a new feed watermark until its review facts were read.
          if (current === undefined) {
            const firstUnresolved = [...resultsByKey.values()].find((value) => value.kind === 'unresolved');
            if (firstUnresolved?.kind === 'unresolved') return { kind: 'failed', failure: firstUnresolved.failure };
            continue;
          }
          if (current.kind === 'unresolved') return { kind: 'failed', failure: current.failure };
          if (current.kind !== 'present') continue;
          const terminal = current.snapshot.state.presentation === 'resolved' || current.snapshot.state.presentation === 'closed';
          if (entry.reason !== 'review_requested' && !terminal) continue;
          items.push({ localRef: entry.localRef, reason: 'reviewRequested', type: 'decision', title: current.snapshot.title, resolved: terminal });
        }
      }
    }
    return { kind: 'page', items, cursor: { v: 1, token }, nextPage: next.kind === 'next', ...(pollIntervalMs === undefined ? {} : { pollIntervalMs }) };
  } catch (error) {
    context.signal.throwIfAborted();
    return { kind: 'failed', failure: toTriageFailure(classifyGithubTransportFailure(error)) };
  }
}
