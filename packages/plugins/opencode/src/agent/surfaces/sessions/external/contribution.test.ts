import { homedir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentExternalSessionsManagedEndpointRead,
} from '@happier-dev/plugin-sdk/sessions/external';

import { buildOpenCodeAgentRuntimeDescriptorV1 } from '../../../identity/runtimeDescriptor.js';
import { createOpenCodeExternalSessionsContribution } from './contribution.js';

const baseUrl = 'http://127.0.0.1:49196';
const source = {
  kind: 'opencodeServer' as const,
  baseUrl,
  directory: '/tmp/project',
};
const env = {
  HAPPIER_OPENCODE_SERVER_URL: baseUrl,
};

// OpenCode v1.2.20 GlobalRoutes /health returns { healthy: true, version };
// its server has no V2 /api/info route. This is a wire fixture, not dialect admission.
function v1ProbeResponse(path: string): Response | null {
  if (path === '/api/info') return new Response('Not Found', { status: 404 });
  if (path === '/global/health') return new Response(JSON.stringify({ healthy: true, version: '1.2.20' }), {
    headers: { 'content-type': 'application/json' },
  });
  return null;
}

function stubV1ServerFetch(respond: (url: string) => Promise<Response>) {
  const transport = vi.fn<typeof fetch>(async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    return v1ProbeResponse(new URL(url).pathname) ?? await respond(url);
  });
  vi.stubGlobal('fetch', transport);
  return transport;
}

function invocation(overrides: Partial<{
  signal: AbortSignal;
  deadlineAtMs: number;
  maxSerializedBytes: number;
  managedEndpointRead: AgentExternalSessionsManagedEndpointRead;
}> = {}) {
  return {
    signal: new AbortController().signal,
    deadlineAtMs: Date.now() + 10_000,
    maxSerializedBytes: 100_000,
    // Every OpenCode read — attached or owned — is served by the host managed
    // endpoint now, so the default stands in for the host: it holds the
    // endpoint address and issues the request. Tests keep asserting the
    // resulting absolute URL through the stubbed global fetch.
    managedEndpointRead: async ({ pathAndQuery }: Readonly<{ pathAndQuery: string }>) => {
      const response = await globalThis.fetch(`${baseUrl}${pathAndQuery}`, { method: 'GET' });
      return {
        ok: response.ok,
        status: response.status,
        statusText: response.statusText,
        headers: Object.fromEntries(response.headers.entries()),
        body: response.body,
      };
    },
    ...overrides,
  };
}

describe('OpenCode public External Sessions contribution', () => {
  it('describes native database sessions without offering deletion', async () => {
    const remoteSessionId = 'ses_fixture';
    stubV1ServerFetch(async () => Response.json({ id: remoteSessionId }));
    const history = createOpenCodeExternalSessionsContribution({ env }).localHistory;
    expect(history?.storage).toBe('database');
    await expect(history?.describeLogs({ ...invocation(), source, candidates: [{ remoteSessionId }] }))
      .resolves.toMatchObject({ ok: true, value: { logs: [{ remoteSessionId, exists: true }] } });
    expect(history?.remove).toBeUndefined();
  });

  it('preserves literal whitespace in a content query', async () => {
    stubV1ServerFetch(async (input) => new Response(JSON.stringify(new URL(input).pathname === '/experimental/session'
      ? [{ id: 'content-session', title: 'Unrelated', time: { updated: 3 } }]
      : [{ info: { id: 'answer', role: 'assistant', time: { created: 2, completed: 2 } }, parts: [{ type: 'text', text: 'before phrase after' }] }])));
    const result = await createOpenCodeExternalSessionsContribution({ env }).listCandidates({ ...invocation(), source, maxItems: 10, searchTarget: 'content', searchTerm: '  phrase  ' });
    expect(result).toMatchObject({ ok: true, value: { candidates: [], contentCoverage: 'complete' } });
  });
  it.each(['body-only phrase', '你好 café'])('searches decoded messages instead of titles: %s', async (query) => {
    stubV1ServerFetch(async (input) => {
      const path = new URL(input).pathname;
      const body = path === '/experimental/session'
        ? [{ id: 'content-session', title: 'Unrelated', time: { updated: 3 } }]
        : [{ info: { id: 'first', role: 'user', time: { created: 1 } }, parts: [{ type: 'text', text: 'Unrelated title' }] },
          { info: { id: 'answer', role: 'assistant', time: { created: 2, completed: 2 } }, parts: [{ type: 'text', text: `Before ${query} after` }, { type: 'reasoning', text: 'secret metadata' }] }];
      return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    });
    const contribution = createOpenCodeExternalSessionsContribution({ env });
    const result = await contribution.listCandidates({ ...invocation(), source, maxItems: 10, searchTarget: 'content', searchTerm: query });
    expect(result).toMatchObject({ ok: true, value: { contentCoverage: 'complete', candidates: [{ remoteSessionId: 'content-session', match: { snippet: expect.stringContaining(query), sourceItemId: expect.stringContaining('answer'), messageIndex: 1 } }] } });
    const metadataOnly = await contribution.listCandidates({ ...invocation(), source, maxItems: 10, searchTarget: 'content', searchTerm: 'secret metadata' });
    expect(metadataOnly).toMatchObject({ ok: true, value: { candidates: [], contentCoverage: 'complete' } });
  });

  it('yields at the cooperative scan deadline while retaining the hard deadline and query-bound continuation', async () => {
    const clock = Date.now;
    let now = clock();
    let yieldRead = true;
    stubV1ServerFetch(async (input) => {
      const { pathname: path, searchParams } = new URL(input);
      if (path === '/experimental/session') return new Response(JSON.stringify([{ id: 'content-session', title: 'Unrelated', time: { updated: 3 } }]));
      if (yieldRead) now += 100;
      return Response.json(searchParams.has('before') ? [] : [{ info: { id: 'answer', role: 'assistant', time: { created: 2, completed: 2 } }, parts: [{ type: 'text', text: 'body-only phrase' }] }],
        { headers: searchParams.has('before') ? {} : { 'x-next-cursor': 'older' } });
    });
    const contribution = createOpenCodeExternalSessionsContribution({ env });
    const bounds = { ...invocation(), scanDeadlineAtMs: now + 100 };
    Date.now = () => now;
    try {
      const result = await contribution.listCandidates({ ...bounds, source, maxItems: 10, searchTarget: 'content', searchTerm: 'body-only phrase' });
      expect(result).toMatchObject({ ok: true, value: { candidates: [], contentCoverage: 'partial', nextCursor: expect.any(String) } });
      if (!result.ok || !result.value.nextCursor) throw new Error('Expected content continuation');
      await expect(contribution.listCandidates({ ...bounds, deadlineAtMs: now, scanDeadlineAtMs: now + 100, source, maxItems: 10, searchTarget: 'content', searchTerm: 'body-only phrase' })).resolves.toMatchObject({ ok: false, code: 'timeout' });
      await expect(contribution.listCandidates({ ...bounds, deadlineAtMs: now + 100, scanDeadlineAtMs: now + 100, source, maxItems: 10, searchTarget: 'content', searchTerm: 'body-only phrase' })).resolves.toMatchObject({ ok: false, code: 'timeout' });
      Date.now = clock;
      yieldRead = false;
      const changed = await contribution.listCandidates({ ...invocation(), source, maxItems: 10, searchTarget: 'content', searchTerm: 'other', cursor: result.value.nextCursor });
      expect(changed).toMatchObject({ ok: false });
      const resumed = await contribution.listCandidates({ ...invocation(), source, maxItems: 10, searchTarget: 'content', searchTerm: 'body-only phrase', cursor: result.value.nextCursor });
      expect(resumed).toMatchObject({ ok: true, value: { candidates: [{ match: { sourceItemId: expect.stringContaining('answer') } }], contentCoverage: 'complete' } });
    } finally { Date.now = clock; }
  });

  it('resumes inside a V2 source-token page without dropping or repeating sessions', async () => {
    const clock = Date.now;
    let now = clock();
    let yieldSecond = true;
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
      if (url.pathname === '/api/info') return new Response(JSON.stringify({ version: '2.0.15', pid: 123, urls: [], paths: { tmp: '/tmp' } }));
      if (url.pathname === '/api/session') return new Response(JSON.stringify({ data: url.searchParams.has('cursor') ? []
        : ['first-session', 'second-session'].map((id, index) => ({ id, title: 'Unrelated', time: { created: 1, updated: 3 - index }, location: { directory: '/tmp/project' } })), cursor: url.searchParams.has('cursor') ? {} : { next: 'vendor-next' } }));
      if (url.pathname.includes('second-session') && yieldSecond) now += 100;
      const before = url.searchParams.get('cursor');
      return Response.json({
        data: before ? [] : [{ id: 'answer', type: 'user', text: 'body-only phrase', time: { created: 2 } }],
        cursor: !before && url.pathname.includes('second-session') ? { next: 'older' } : {},
      });
    });
    const contribution = createOpenCodeExternalSessionsContribution({ env });
    const bounds = { ...invocation(), scanDeadlineAtMs: now + 100 };
    Date.now = () => now;
    try {
      const first = await contribution.listCandidates({ ...bounds, source, maxItems: 2, searchTarget: 'content', searchTerm: 'body-only phrase' });
      expect(first).toMatchObject({ ok: true, value: { candidates: [{ remoteSessionId: 'first-session' }], contentCoverage: 'partial', nextCursor: expect.any(String) } });
      if (!first.ok || !first.value.nextCursor) throw new Error('Expected V2 content continuation');
      Date.now = clock;
      yieldSecond = false;
      const resumed = await contribution.listCandidates({ ...invocation(), source, maxItems: 1, searchTarget: 'content', searchTerm: 'body-only phrase', cursor: first.value.nextCursor });
      expect(resumed).toMatchObject({ ok: true, value: { candidates: [{ remoteSessionId: 'second-session' }], nextCursor: expect.any(String) } });
      if (!resumed.ok || !resumed.value.nextCursor) throw new Error('Expected vendor continuation');
      const end = await contribution.listCandidates({ ...invocation(), source, maxItems: 1, searchTarget: 'content', searchTerm: 'body-only phrase', cursor: resumed.value.nextCursor });
      expect(end).toMatchObject({ ok: true, value: { candidates: [], nextCursor: null, contentCoverage: 'complete' } });
    } finally { Date.now = clock; }
  });

  it('resumes content search across equal scan budgets at the older match ordinal', async () => {
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const reads: (string | null)[] = [];
    stubV1ServerFetch(async (input) => {
      const url = new URL(input);
      if (url.pathname === '/experimental/session') {
        return Response.json([{ id: 'content-session', title: 'Unrelated', time: { updated: 3 } }]);
      }
      const before = url.searchParams.get('before');
      reads.push(before);
      now += 100;
      const next = before === null ? 'middle' : before === 'middle' ? 'oldest' : null;
      const records = before === 'oldest'
        ? [{ id: 'intro', text: 'opening' }, { id: 'match', text: 'older phrase' }]
        : [{ id: before ?? 'newest', text: 'unrelated message' }];
      return Response.json(records.map(({ id, text }) => ({
        info: { id, role: 'user', time: { created: 1 } }, parts: [{ type: 'text', text }],
      })), { headers: next ? { 'x-next-cursor': next } : {} });
    });
    try {
      const contribution = createOpenCodeExternalSessionsContribution({ env });
      const search = (cursor?: string) => contribution.listCandidates({
        ...invocation(), scanDeadlineAtMs: now + 100, source, maxItems: 10,
        searchTarget: 'content', searchTerm: 'older phrase', cursor,
      });
      const first = await search();
      if (!first.ok || !first.value.nextCursor) throw new Error('Expected the first search continuation');
      const second = await search(first.value.nextCursor);
      if (!second.ok || !second.value.nextCursor) throw new Error('Expected the second search continuation');
      expect(second.value.nextCursor).not.toBe(first.value.nextCursor);
      const last = await search(second.value.nextCursor);
      expect(last).toMatchObject({ ok: true, value: {
        candidates: [{ remoteSessionId: 'content-session', match: {
          sourceItemId: 'opencode:content-session:match', messageIndex: 1,
        } }],
        contentCoverage: 'complete',
        nextCursor: null,
      } });
      expect(reads).toEqual([null, 'middle', 'oldest', 'oldest']);
    } finally {
      vi.mocked(Date.now).mockRestore();
    }
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reads an explicit external source through the managed endpoint without promoting its address into the source', async () => {
    const directFetch = vi.fn();
    vi.stubGlobal('fetch', directFetch);
    const requested: string[] = [];
    const managedEndpointRead = vi.fn<AgentExternalSessionsManagedEndpointRead>(
      async ({ pathAndQuery }) => {
        requested.push(pathAndQuery);
        const probe = v1ProbeResponse(pathAndQuery);
        if (probe) return {
          ok: probe.ok, status: probe.status, statusText: probe.statusText,
          headers: Object.fromEntries(probe.headers.entries()), body: probe.body,
        };
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          headers: { 'content-type': 'application/json' },
          body: new Response(JSON.stringify([
            { id: 'external-session', title: 'External', time: { updated: 3 } },
          ])).body,
        };
      },
    );
    const contribution = createOpenCodeExternalSessionsContribution({ env: {} });

    const resolved = await contribution.resolveSource({
      source: {
        kind: 'opencodeServer',
        baseUrl,
        directory: '/tmp/project',
      },
      ...invocation({ managedEndpointRead }),
    });
    expect(resolved).toEqual({
      ok: true,
      value: {
        source: {
          kind: 'opencodeServer',
          baseUrl,
          directory: '/tmp/project',
        },
        accountingSource: {
          accountingSources: ['opencode-native-accounting'],
          resourceKey: expect.stringMatching(/^opencode-resource-v2:external:[A-Za-z0-9_-]{43}$/u),
          changeObservation: 'observe_resource',
          rootField: 'directory',
          rootPath: '/tmp/project',
        },
      },
    });
    if (!resolved.ok) throw new Error('Expected managed configured source');

    const listed = await contribution.listCandidates({
      source: resolved.value.source,
      maxItems: 2,
      ...invocation({ managedEndpointRead }),
    });
    expect(listed).toMatchObject({
      ok: true,
      value: {
        candidates: [
          expect.objectContaining({
            remoteSessionId: 'external-session',
            linkData: { runtimeDescriptorV1: expect.any(Object) },
          }),
        ],
      },
    });
    if (!listed.ok) throw new Error('Expected managed candidates');
    expect(Object.keys(listed.value.candidates[0] ?? {}).sort()).toEqual([
      'linkData',
      'remoteSessionId',
      'title',
      'updatedAtMs',
    ]);
    // The endpoint address stays with the managed service; it is never
    // promoted into the resolved source, and no client-owned transport exists
    // to bypass it.
    expect(requested).toEqual(['/api/info', '/global/health', '/experimental/session?directory=%2Ftmp%2Fproject&limit=3']);
    expect(directFetch).not.toHaveBeenCalled();
  });

  it('resolves a configured managed source without promoting endpoint authority', async () => {
    const managedEndpointRead = vi.fn<AgentExternalSessionsManagedEndpointRead>(async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: {},
      body: new Response('{}').body,
    }));

    const result = await createOpenCodeExternalSessionsContribution({ env }).resolveSource({
      source: { kind: 'opencodeServer' },
      ...invocation({ managedEndpointRead }),
    });

    expect(result).toEqual({
      ok: true,
      value: {
        source: {
          kind: 'opencodeServer',
          managedEndpoint: true,
        },
        accountingSource: {
          accountingSources: ['opencode-native-accounting'],
          resourceKey: expect.stringMatching(/^opencode-resource-v2:managed:[A-Za-z0-9_-]{43}$/u),
          changeObservation: 'observe_resource',
          rootField: 'directory',
          // Conversations of other OpenCode windows show only in the database they share.
          watchFileChanges: { files: ['opencode.db', 'opencode.db-wal'].map(file => join(homedir(), '.local', 'share', 'opencode', file)) },
        },
      },
    });
    expect(managedEndpointRead).not.toHaveBeenCalled();
  });

  it('honors cancellation before touching the OpenCode server', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();
    controller.abort();

    const result = await createOpenCodeExternalSessionsContribution({ env }).listCandidates({
      source,
      maxItems: 10,
      ...invocation({ signal: controller.signal }),
    });

    expect(result).toMatchObject({ ok: false, code: 'cancelled' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports newer transcript paging as typed unsupported instead of an authoritative empty page', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(createOpenCodeExternalSessionsContribution({ env }).pageTranscript({
      source,
      remoteSessionId: 'session-1',
      direction: 'newer',
      maxItems: 10,
      ...invocation(),
    })).resolves.toMatchObject({
      ok: false,
      code: 'unsupported',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('serves one semantic item per page when a smaller item limit meets one tool pair', async () => {
    stubV1ServerFetch(async (input) => {
      const url = new URL(input);
      const body = url.pathname === '/session/session-1'
        ? {
            id: 'session-1',
            time: { created: 1 },
          }
        : [{
            info: { id: 'message-tools', role: 'assistant', time: { created: 1, completed: 1 } },
            parts: [{
              type: 'tool',
              sessionID: 'session-1',
              messageID: 'message-tools',
              callID: 'call-tools',
              tool: 'bash',
              state: { status: 'completed', input: { command: 'pwd' }, output: '/repo\\n' },
            }],
          }];
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    const contribution = createOpenCodeExternalSessionsContribution({ env });

    // One native message holds both the call and its terminal result; a page
    // smaller than the pair serves one item at a time and resumes inside the
    // exact message instead of failing nonretryably.
    const first = await contribution.pageTranscript({
      source,
      remoteSessionId: 'session-1',
      direction: 'older',
      maxItems: 1,
      ...invocation(),
    });
    expect(first).toMatchObject({ ok: true });
    if (!first.ok) throw new Error('Expected a bounded tool page');
    expect(first.value.items.map((item) => item.id)).toEqual([
      'opencode:session-1:message-tools:tool-result:call-tools',
    ]);
    expect(first.value.hasMore).toBe(true);

    const second = await contribution.pageTranscript({
      source,
      remoteSessionId: 'session-1',
      direction: 'older',
      cursor: first.value.nextCursor ?? undefined,
      maxItems: 1,
      ...invocation(),
    });
    expect(second).toMatchObject({ ok: true });
    if (!second.ok) throw new Error('Expected the intra-message continuation page');
    expect(second.value.items.map((item) => item.id)).toEqual([
      'opencode:session-1:message-tools:tool-call:call-tools',
    ]);
    expect(second.value.hasMore).toBe(false);
  });

  it.each(['older', 'after'] as const)('fits several tool results losslessly into bounded %s replies', async (direction) => {
    let messages: object[] = [];
    stubV1ServerFetch(async (input) => Response.json(new URL(input).pathname === '/session/session-1'
      ? { id: 'session-1', time: { created: 1 } }
      : messages));
    const contribution = createOpenCodeExternalSessionsContribution({ env });
    const request = { ...invocation({ maxSerializedBytes: 1500 }), source, remoteSessionId: 'session-1', maxItems: 20 };
    const baseline = await contribution.pageTranscript({ ...request, direction: 'older' });
    if (!baseline.ok || !baseline.value.tailCursor) throw new Error('Expected an empty baseline cursor');
    messages = [{
      info: { id: 'tools', role: 'assistant', time: { created: 1, completed: 1 } },
      parts: ['one', 'two', 'three'].map((callID) => ({
        type: 'tool', sessionID: 'session-1', messageID: 'tools', callID, tool: 'bash',
        state: { status: 'completed', input: { command: 'pwd' }, output: 'é'.repeat(280) },
      })),
    }];
    const ids: string[] = [];
    let cursor = direction === 'after' ? baseline.value.tailCursor : undefined;
    for (let page = 0; page < 6; page += 1) {
      const readAfter = direction === 'after';
      const result = readAfter
        ? await contribution.readAfterTranscript({ ...request, cursor: cursor! })
        : await contribution.pageTranscript({ ...request, direction, cursor });
      expect(result).toMatchObject({ ok: true });
      if (!result.ok || !('items' in result.value)) throw new Error('Expected a bounded tool reply');
      expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(request.maxSerializedBytes);
      expect(result.value.items.length).toBeGreaterThan(0);
      const pageIds = result.value.items.map((item) => item.id);
      if (readAfter) ids.push(...pageIds);
      else ids.unshift(...pageIds);
      if (!result.value.hasMore) break;
      cursor = result.value.nextCursor ?? undefined;
      expect(cursor).toEqual(expect.any(String));
    }
    expect(ids).toEqual(['one', 'two', 'three'].flatMap((call) => [
      `opencode:session-1:tools:tool-call:${call}`,
      `opencode:session-1:tools:tool-result:${call}`,
    ]));
    const tiny = { ...request, maxSerializedBytes: 200 };
    const overflow = direction === 'after'
      ? await contribution.readAfterTranscript({ ...tiny, cursor: baseline.value.tailCursor })
      : await contribution.pageTranscript({ ...tiny, direction });
    expect(overflow).toMatchObject({ ok: false, code: 'agent_error', retryable: false });
  });

  it.each([201, 202])('returns a resumable older page for %i projected items at the import boundary', async (itemCount) => {
    const text = itemCount % 2 === 1 ? [{ type: 'text', text: 'answer' }] : [];
    const message = {
      info: { id: 'tools', role: 'assistant', time: { created: 1, completed: 1 } },
      parts: [...text, ...Array.from({ length: Math.floor(itemCount / 2) }, (_, index) => ({
        type: 'tool', sessionID: 'session-1', messageID: 'tools', callID: String(index), tool: 'bash',
        state: { status: 'completed', input: {}, output: 'done' },
      }))],
    };
    stubV1ServerFetch(async (input) => Response.json(new URL(input).pathname === '/session/session-1'
      ? { id: 'session-1', time: { created: 1 } }
      : [message]));
    const contribution = createOpenCodeExternalSessionsContribution({ env });
    const request = { ...invocation({ maxSerializedBytes: 512_000 }), source, remoteSessionId: 'session-1', direction: 'older' as const, maxItems: 200 };
    const first = await contribution.pageTranscript(request);
    expect(first).toMatchObject({ ok: true, value: { hasMore: true, nextCursor: expect.any(String) } });
    if (!first.ok || !first.value.nextCursor) throw new Error('Expected a resumable page');
    expect(first.value.truncated).not.toBe(true);
    const next = await contribution.pageTranscript({ ...request, cursor: first.value.nextCursor });
    if (!next.ok) throw new Error('Expected the remaining items');
    expect(next.value).toMatchObject({ hasMore: false, nextCursor: null });
    expect(new Set([...next.value.items, ...first.value.items].map(({ id }) => id)).size).toBe(itemCount);
  });

  it('resumes at the fitted native boundary when cursor bytes shrink an older page', async () => {
    const messages = ['first', 'second', 'last'].map((id, index) => ({
      info: { id, role: 'user', time: { created: index + 1 } },
      parts: [{ type: 'text', text: 'a'.repeat(220) }],
    }));
    stubV1ServerFetch(async (input) => {
      const url = new URL(input);
      if (url.pathname === '/session/session-1') return Response.json({ id: 'session-1', time: { created: 1 } });
      const end = messages.length - Number(url.searchParams.get('before') ?? 0);
      const start = Math.max(0, end - Number(url.searchParams.get('limit')));
      return Response.json(messages.slice(start, end), {
        headers: start > 0 ? { 'x-next-cursor': String(messages.length - start) } : {},
      });
    });
    const contribution = createOpenCodeExternalSessionsContribution({ env });
    const request = { ...invocation(), source, remoteSessionId: 'session-1', direction: 'older' as const, maxItems: 2 };
    const full = await contribution.pageTranscript(request);
    if (!full.ok) throw new Error('Expected the initial page');
    const maxSerializedBytes = Buffer.byteLength(JSON.stringify(full.value.items));
    const first = await contribution.pageTranscript({ ...request, maxSerializedBytes });
    expect(first).toMatchObject({ ok: true, value: {
      items: [{ id: 'opencode:session-1:last' }], hasMore: true, nextCursor: expect.any(String),
    } });
    if (!first.ok || !first.value.nextCursor) throw new Error('Expected the fitted cursor');
    const older = await contribution.pageTranscript({ ...request, cursor: first.value.nextCursor });
    expect(older).toMatchObject({ ok: true, value: {
      items: [{ id: 'opencode:session-1:first' }, { id: 'opencode:session-1:second' }],
      hasMore: false,
    } });
  });

  it.each([201, 202])('reads from an empty baseline without skipping the prefix of %i new native messages', async (count) => {
    let messages: object[] = [];
    stubV1ServerFetch(async (input) => {
      const url = new URL(input);
      if (url.pathname === '/session/session-1') return Response.json({ id: 'session-1', time: { created: 1 } });
      const end = Number(url.searchParams.get('before') ?? messages.length);
      const start = Math.max(0, end - Number(url.searchParams.get('limit')));
      return Response.json(messages.slice(start, end), {
        headers: start > 0 ? { 'x-next-cursor': String(start) } : {},
      });
    });
    const contribution = createOpenCodeExternalSessionsContribution({ env });
    const request = { ...invocation(), source, remoteSessionId: 'session-1', maxItems: 200 };
    const baseline = await contribution.pageTranscript({ ...request, direction: 'older' });
    if (!baseline.ok || !baseline.value.tailCursor) throw new Error('Expected an empty baseline cursor');
    messages = Array.from({ length: count }, (_, index) => ({
      info: { id: `msg-${index}`, role: 'user', time: { created: index + 1 } },
      parts: [{ type: 'text', text: `message ${index}` }],
    }));
    const result = await contribution.readAfterTranscript({ ...request, cursor: baseline.value.tailCursor });
    if (count === 201) {
      expect(result).toMatchObject({ ok: true, value: { outcome: 'advanced', hasMore: true } });
      if (!result.ok || result.value.outcome !== 'advanced') throw new Error('Expected the complete native window');
      expect(result.value.items).toHaveLength(200);
      expect(result.value.items[0]?.id).toBe('opencode:session-1:msg-0');
      return;
    }
    expect(result).toEqual({ ok: true, value: { outcome: 'gap_or_cursor_expired' } });
    const latest = await contribution.pageTranscript({ ...request, direction: 'older' });
    if (!latest.ok || !latest.value.nextCursor || !latest.value.tailCursor) throw new Error('Expected a recovery continuation');
    const prefix = await contribution.pageTranscript({ ...request, direction: 'older', cursor: latest.value.nextCursor });
    if (!prefix.ok) throw new Error('Expected the omitted prefix during recovery');
    expect([...prefix.value.items, ...latest.value.items].map(({ id }) => id))
      .toEqual(messages.map((_, index) => `opencode:session-1:msg-${index}`));
    await expect(contribution.readAfterTranscript({ ...request, cursor: latest.value.tailCursor }))
      .resolves.toEqual({ ok: true, value: { outcome: 'already_current' } });
  });

  it('uses bounded official list search and reports an honest incomplete top-N result', async () => {
    const requested: string[] = [];
    const transport = stubV1ServerFetch(async (input) => {
      requested.push(input);
      return new Response(JSON.stringify([
        { id: 'session-3', title: 'Needle three', time: { updated: 3 } },
        { id: 'session-2', title: 'Needle two', time: { updated: 2 } },
        { id: 'session-1', title: 'Needle one', time: { updated: 1 } },
      ]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const result = await createOpenCodeExternalSessionsContribution({ env }).listCandidates({
      source,
      maxItems: 2,
      searchTerm: 'Needle',
      searchMode: 'fast',
      ...invocation(),
    });

    expect(result).toEqual({
      ok: true,
      value: {
        candidates: [
          expect.objectContaining({ remoteSessionId: 'session-3' }),
          expect.objectContaining({ remoteSessionId: 'session-2' }),
        ],
        nextCursor: null,
        searchIncomplete: true,
      },
    });
    expect(requested).toEqual([
      `${baseUrl}/experimental/session?directory=%2Ftmp%2Fproject&limit=3&search=Needle`,
    ]);
    expect(transport.mock.calls.map(([input]) => String(input))).toEqual([
      `${baseUrl}/api/info`, `${baseUrl}/global/health`, ...requested,
    ]);
  });

  it('routes explicitly attached candidate discovery through the configured endpoint', async () => {
    const transportFetch = vi.fn(async () => new Response(JSON.stringify([
      { id: 'managed-session', title: 'Managed', time: { updated: 3 } },
    ]), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));
    const transport = stubV1ServerFetch(transportFetch);

    await expect(createOpenCodeExternalSessionsContribution({ env }).listCandidates({
      source,
      maxItems: 2,
      ...invocation(),
    })).resolves.toMatchObject({
      ok: true,
      value: {
        candidates: [
          expect.objectContaining({ remoteSessionId: 'managed-session' }),
        ],
      },
    });
    expect(transport.mock.calls.map(([input]) => String(input))).toEqual([
      `${baseUrl}/api/info`, `${baseUrl}/global/health`,
      `${baseUrl}/experimental/session?directory=%2Ftmp%2Fproject&limit=3`,
    ]);
  });

  it('uses the invocation-bound reader for managed candidate and transcript reads', async () => {
    const recycledUnauthenticatedFetch = vi.fn(async () => new Response('[]', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));
    vi.stubGlobal('fetch', recycledUnauthenticatedFetch);
    const contribution = createOpenCodeExternalSessionsContribution({ env });
    const managedSource = {
      kind: 'opencodeServer' as const,
      managedEndpoint: true as const,
    };
    const managedEndpointRead = vi.fn<AgentExternalSessionsManagedEndpointRead>(
      async ({ pathAndQuery }) => {
        const probe = v1ProbeResponse(pathAndQuery);
        if (probe) return {
          ok: probe.ok, status: probe.status, statusText: probe.statusText,
          headers: Object.fromEntries(probe.headers.entries()), body: probe.body,
        };
        const body = pathAndQuery === '/experimental/session?limit=3'
          ? JSON.stringify([
            { id: 'managed-session', title: 'Managed', time: { updated: 3, created: 1 } },
          ])
          : pathAndQuery === '/session/managed-session'
            ? JSON.stringify({
                id: 'managed-session',
                directory: '/tmp/project',
                time: { created: 1 },
              })
            : pathAndQuery.startsWith('/session/managed-session/message')
              ? '[]'
              : '{}';
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          headers: { 'content-type': 'application/json' },
          body: new Response(body).body,
        };
      },
    );

    await expect(contribution.listCandidates({
      source: managedSource,
      maxItems: 2,
      ...invocation({ managedEndpointRead }),
    })).resolves.toMatchObject({
      ok: true,
      value: {
        candidates: [expect.objectContaining({ remoteSessionId: 'managed-session' })],
      },
    });
    await expect(contribution.pageTranscript({
      source: managedSource,
      remoteSessionId: 'managed-session',
      direction: 'older',
      maxItems: 2,
      ...invocation({ managedEndpointRead }),
    })).resolves.toMatchObject({
      ok: true,
    });
    await expect(contribution.readAfterTranscript({
      source: managedSource,
      remoteSessionId: 'managed-session',
      cursor: 'tail',
      maxItems: 2,
      ...invocation({ managedEndpointRead }),
    })).resolves.toMatchObject({
      ok: true,
      value: { outcome: 'already_current' },
    });
    const linked = await contribution.resolveLinkIdentity({
      source: managedSource,
      remoteSessionId: 'managed-session',
      ...invocation({ managedEndpointRead }),
    });
    if (!linked.ok) throw new Error('Expected managed linked identity');
    expect(linked.value.source).toEqual({
      kind: 'opencodeServer',
      managedEndpoint: true,
      directory: '/tmp/project',
    });

    const reconstructed = await contribution.resolveLinkedIdentity({
      source: linked.value.source,
      remoteSessionId: linked.value.remoteSessionId,
      linkData: linked.value.linkData,
      ...invocation({ managedEndpointRead }),
    });
    if (!reconstructed.ok) throw new Error('Expected reconstructed managed identity');
    expect(reconstructed.value.source).toEqual({
      kind: 'opencodeServer',
      managedEndpoint: true,
      directory: '/tmp/project',
    });
    expect(managedEndpointRead).toHaveBeenCalled();
    expect(recycledUnauthenticatedFetch).not.toHaveBeenCalled();
  });

  it.each([404, 200])('refuses a retained exact source when its native Session lookup returns %s without the requested ID', async (status) => {
    const source = { kind: 'opencodeServer' as const, managedEndpoint: true as const, directory: '/tmp/project' };
    const managedEndpointRead: AgentExternalSessionsManagedEndpointRead = async ({ pathAndQuery }) => {
      const probe = v1ProbeResponse(pathAndQuery);
      const response = probe ?? new Response(JSON.stringify({ id: 'another-session', directory: source.directory }), { status });
      return { ok: response.ok, status: response.status, statusText: response.statusText,
        headers: Object.fromEntries(response.headers.entries()), body: response.body };
    };
    await expect(createOpenCodeExternalSessionsContribution({ env }).resolveLinkIdentity({
      source, remoteSessionId: 'original-session', ...invocation({ managedEndpointRead }),
      linkData: { runtimeDescriptorV1: { v: 1, agentId: 'opencode', agent: {},
        nativeExternalTranscriptSource: { machineId: 'owning-machine', remoteSessionId: 'original-session', source } } },
    })).resolves.toMatchObject({ ok: false, code: status === 404 ? 'candidate_not_found' : 'source_invalid' });
  });

  it('uses the verified native ID after the runtime replaces its original ID', async () => {
    const source = { kind: 'opencodeServer' as const, managedEndpoint: true as const, directory: '/tmp/project' };
    const managedEndpointRead: AgentExternalSessionsManagedEndpointRead = async ({ pathAndQuery }) => {
      const response = v1ProbeResponse(pathAndQuery) ?? Response.json({ id: 'new-native-id', directory: source.directory });
      return { ok: response.ok, status: response.status, statusText: response.statusText,
        headers: Object.fromEntries(response.headers.entries()), body: response.body };
    };
    await expect(createOpenCodeExternalSessionsContribution({ env }).resolveLinkIdentity({
      source, remoteSessionId: 'new-native-id', ...invocation({ managedEndpointRead }),
      linkData: { runtimeDescriptorV1: {
        ...buildOpenCodeAgentRuntimeDescriptorV1({ backendMode: 'server', providerSessionId: 'old-native-id' }),
        nativeExternalTranscriptSource: { machineId: 'owning-machine', remoteSessionId: 'new-native-id', source },
      } },
    })).resolves.toMatchObject({ ok: true, value: { remoteSessionId: 'new-native-id', source } });
  });

  it('reconstructs an explicit external linked source without endpoint authority fields', async () => {
    const contribution = createOpenCodeExternalSessionsContribution({ env });

    const linked = await contribution.resolveLinkIdentity({
      source,
      remoteSessionId: 'external-session',
      ...invocation(),
    });
    expect(linked).toMatchObject({
      ok: true,
      value: {
        source: {
          kind: 'opencodeServer',
          directory: source.directory,
        },
      },
    });
    if (!linked.ok) throw new Error('Expected a linked external identity');

    await expect(contribution.resolveLinkedIdentity({
      source: linked.value.source,
      remoteSessionId: linked.value.remoteSessionId,
      linkData: linked.value.linkData,
      ...invocation(),
    })).resolves.toMatchObject({
      ok: true,
      value: {
        source: {
          kind: 'opencodeServer',
          directory: source.directory,
        },
      },
    });
  });

  it('performs complete id-and-title search instead of rejecting the public full-search mode', async () => {
    const requested: string[] = [];
    stubV1ServerFetch(async (input) => {
      requested.push(input);
      return new Response(JSON.stringify([
        { id: 'other-session', title: 'A title without the query', time: { updated: 2 } },
        { id: 'needle-session-id', title: 'A title without the query', time: { updated: 1 } },
      ]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const result = await createOpenCodeExternalSessionsContribution({ env }).listCandidates({
      source,
      maxItems: 2,
      searchTerm: 'needle-session-id',
      searchMode: 'full',
      ...invocation(),
    });

    expect(result).toEqual({
      ok: true,
      value: {
        candidates: [expect.objectContaining({ remoteSessionId: 'needle-session-id' })],
        nextCursor: null,
      },
    });
    expect(requested).toEqual([
      `${baseUrl}/experimental/session?directory=%2Ftmp%2Fproject&limit=3`,
    ]);
  });

  it('continues a global candidate page from the active project into another project without index preparation', async () => {
    const activeProjectSessions = Array.from({ length: 50 }, (_, index) => ({
      id: `session-${String(index + 1).padStart(3, '0')}`,
      title: `Session ${index + 1}`,
      time: { updated: 10_000 - index },
    }));
    const globalSessions = [
      ...activeProjectSessions,
      {
        id: 'other-project-session-051',
        title: 'Other project session',
        time: { updated: 9_949 },
      },
    ];
    const requested: string[] = [];
    stubV1ServerFetch(async (input) => {
      const url = new URL(input);
      requested.push(url.toString());
      if (url.pathname === '/session') {
        return new Response(JSON.stringify(
          activeProjectSessions.slice(0, Number(url.searchParams.get('limit'))),
        ), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      const cursor = url.searchParams.get('cursor');
      const visible = cursor === null
        ? globalSessions
        : globalSessions.filter((session) => session.time.updated < Number(cursor));
      return new Response(JSON.stringify(visible.slice(0, Number(url.searchParams.get('limit')))), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    const contribution = createOpenCodeExternalSessionsContribution({ env });
    const globalSource = {
      kind: 'opencodeServer' as const,
      baseUrl,
    };

    const first = await contribution.listCandidates({
      source: globalSource,
      maxItems: 50,
      ...invocation(),
    });
    expect(first).toMatchObject({
      ok: true,
      value: {
        candidates: Array.from({ length: 50 }, () => expect.any(Object)),
        nextCursor: expect.any(String),
      },
    });
    if (!first.ok || !first.value.nextCursor) throw new Error('Expected a candidate continuation');
    expect(first.value).not.toHaveProperty('preparation');

    const second = await contribution.listCandidates({
      source: globalSource,
      maxItems: 50,
      cursor: first.value.nextCursor,
      ...invocation(),
    });

    expect(second).toMatchObject({
      ok: true,
      value: {
        candidates: [expect.objectContaining({ remoteSessionId: 'other-project-session-051' })],
        nextCursor: null,
      },
    });
    if (!second.ok) throw new Error('Expected a global source continuation');
    expect(second.value).not.toHaveProperty('preparation');
    expect(requested).toContain(
      `${baseUrl}/experimental/session?limit=52&cursor=9952`,
    );
  });

  it('preserves official backward cursors and bounded read-after continuity', async () => {
    const requested: string[] = [];
    stubV1ServerFetch(async (input) => {
      requested.push(input);
      const url = new URL(input);
      if (url.pathname === '/session/session-1') {
        return new Response(JSON.stringify({
          id: 'session-1',
          time: { created: 100, updated: 200 },
        }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      const before = url.searchParams.get('before');
      const messages = before
        ? [{
          info: { id: 'message-0', role: 'user', time: { created: 0 } },
          parts: [{ type: 'text', text: 'older' }],
        }]
        : url.searchParams.get('limit') === '3'
          ? [
            {
              info: { id: 'message-2', role: 'assistant', time: { created: 2, completed: 2 } },
              parts: [{ type: 'text', text: 'answer' }],
            },
            {
              info: { id: 'message-3', role: 'user', time: { created: 3 } },
              parts: [{ type: 'text', text: 'new' }],
            },
          ]
          : [
            {
              info: { id: 'message-1', role: 'user', time: { created: 1 } },
              parts: [{ type: 'text', text: 'question' }],
            },
            {
              info: { id: 'message-2', role: 'assistant', time: { created: 2, completed: 2 } },
              parts: [{ type: 'text', text: 'answer' }],
            },
          ];
      return new Response(JSON.stringify(messages), {
        status: 200,
        headers: {
          'content-type': 'application/json',
          ...(before ? {} : url.searchParams.get('limit') === '2'
            ? { 'x-next-cursor': 'official-older' }
            : {}),
        },
      });
    });
    const contribution = createOpenCodeExternalSessionsContribution({ env });

    const first = await contribution.pageTranscript({
      source,
      remoteSessionId: 'session-1',
      direction: 'older',
      maxItems: 2,
      ...invocation(),
    });
    expect(first).toMatchObject({
      ok: true,
      value: {
        nextCursor: expect.any(String),
        hasMore: true,
      },
    });
    if (!first.ok || !first.value.tailCursor) throw new Error('Missing tail cursor');

    const older = await contribution.pageTranscript({
      source,
      remoteSessionId: 'session-1',
      direction: 'older',
      cursor: first.value.nextCursor ?? undefined,
      maxItems: 2,
      ...invocation(),
    });
    expect(older).toMatchObject({
      ok: true,
      value: {
        items: [expect.objectContaining({ id: 'opencode:session-1:message-0' })],
        nextCursor: null,
      },
    });

    const after = await contribution.readAfterTranscript({
      source,
      remoteSessionId: 'session-1',
      cursor: first.value.tailCursor,
      maxItems: 2,
      ...invocation(),
    });
    expect(after).toMatchObject({
      ok: true,
      value: {
        outcome: 'advanced',
        items: [expect.objectContaining({ id: 'opencode:session-1:message-3' })],
        boundary: expect.any(String),
      },
    });
    expect(requested.some((url) => url.includes('before=official-older'))).toBe(true);
    expect(requested.some((url) => url.includes('limit=3'))).toBe(true);
  });

  // The admitted External Sessions source is the identity the host persisted and
  // re-presents; the runtime descriptor is derived data. If reconstruction hands
  // back a different address the host refuses the link as `source_invalid`, so a
  // reverse-proxied OpenCode simply stops working after persistence.
  it.each([
    ['a bare origin', 'https://opencode.example.test'],
    ['a reverse-proxy path', 'https://opencode.example.test/proxy/opencode'],
  ])('preserves %s admitted OpenCode source byte-for-byte across link persistence', async (_label, admittedBaseUrl) => {
    const contribution = createOpenCodeExternalSessionsContribution({ env: {} });
    const admittedSource = {
      kind: 'opencodeServer' as const,
      baseUrl: admittedBaseUrl,
      directory: '/tmp/project',
    };
    const runtimeDescriptorV1 = buildOpenCodeAgentRuntimeDescriptorV1({
      backendMode: 'server',
      providerSessionId: 'session-canonical',
      serverBaseUrl: admittedBaseUrl,
      serverBaseUrlExplicit: true,
    });

    const linked = await contribution.resolveLinkIdentity({
      source: admittedSource,
      remoteSessionId: 'session-candidate',
      linkData: { runtimeDescriptorV1 },
      ...invocation(),
    });
    expect(linked).toMatchObject({
      ok: true,
      value: {
        source: admittedSource,
        remoteSessionId: 'session-canonical',
        linkData: {
          opencodeSessionId: 'session-canonical',
          opencodeBackendMode: 'server',
          opencodeServerBaseUrl: admittedBaseUrl,
          opencodeServerBaseUrlExplicit: true,
        },
      },
    });
    if (!linked.ok) throw new Error('Expected a linked identity');
    expect(linked.value.source).toEqual(admittedSource);

    const reconstructed = await contribution.resolveLinkedIdentity({
      source: linked.value.source,
      remoteSessionId: linked.value.remoteSessionId,
      linkData: linked.value.linkData,
      ...invocation(),
    });
    expect(reconstructed).toMatchObject({
      ok: true,
      value: {
        source: admittedSource,
        remoteSessionId: 'session-canonical',
        linkData: {
          opencodeSessionId: 'session-canonical',
          opencodeBackendMode: 'server',
          opencodeServerBaseUrl: admittedBaseUrl,
          opencodeServerBaseUrlExplicit: true,
        },
      },
    });
    if (!reconstructed.ok) throw new Error('Expected a reconstructed identity');
    expect(reconstructed.value.source).toEqual(admittedSource);
  });

  // Re-pointing the configured server is an ordinary edit. The persisted
  // descriptor records where the session used to be reached; it is not the
  // authority for which server the user just admitted.
  it('never lets a persisted runtime descriptor rewrite a re-pointed admitted source', async () => {
    const contribution = createOpenCodeExternalSessionsContribution({ env: {} });
    const admittedSource = {
      kind: 'opencodeServer' as const,
      baseUrl: 'https://opencode.example.test/proxy/new',
      directory: '/tmp/project',
    };
    const stalePersistedDescriptor = buildOpenCodeAgentRuntimeDescriptorV1({
      backendMode: 'server',
      providerSessionId: 'session-canonical',
      serverBaseUrl: 'https://opencode.example.test/proxy/old',
      serverBaseUrlExplicit: true,
    });

    const reconstructed = await contribution.resolveLinkedIdentity({
      source: admittedSource,
      remoteSessionId: 'session-canonical',
      linkData: {
        runtimeDescriptorV1: stalePersistedDescriptor,
        opencodeSessionId: 'session-canonical',
        opencodeBackendMode: 'server',
        opencodeServerBaseUrl: 'https://opencode.example.test/proxy/old',
        opencodeServerBaseUrlExplicit: true,
      },
      ...invocation(),
    });
    if (!reconstructed.ok) throw new Error('Expected a reconstructed identity');
    expect(reconstructed.value.source).toEqual(admittedSource);
  });

  it('keeps a managed source authoritative over a URL-bearing canonical runtime descriptor', async () => {
    const contribution = createOpenCodeExternalSessionsContribution({ env: {} });
    const runtimeDescriptorV1 = buildOpenCodeAgentRuntimeDescriptorV1({
      backendMode: 'server',
      providerSessionId: 'session-managed-canonical',
      serverBaseUrl: baseUrl,
      serverBaseUrlExplicit: true,
    });

    await expect(contribution.resolveLinkIdentity({
      source: {
        kind: 'opencodeServer',
        managedEndpoint: true,
        directory: '/tmp/managed-project',
      },
      remoteSessionId: 'session-candidate',
      linkData: {
        runtimeDescriptorV1,
        opencodeServerBaseUrl: 'http://stale-managed.example/',
        opencodeServerBaseUrlExplicit: true,
        vendorSafe: { retained: true },
      },
      ...invocation(),
    })).resolves.toEqual({
      ok: true,
      value: {
        source: {
          kind: 'opencodeServer',
          managedEndpoint: true,
          directory: '/tmp/managed-project',
        },
        remoteSessionId: 'session-managed-canonical',
        linkData: {
          opencodeSessionId: 'session-managed-canonical',
          opencodeBackendMode: 'server',
          vendorSafe: { retained: true },
          runtimeDescriptorV1: buildOpenCodeAgentRuntimeDescriptorV1({
            backendMode: 'server',
            providerSessionId: 'session-managed-canonical',
          }),
        },
      },
    });
  });

  it('keeps a managed source authoritative over URL-bearing persisted runtime metadata', async () => {
    const contribution = createOpenCodeExternalSessionsContribution({ env: {} });
    const persistedRuntimeDescriptorV1 = buildOpenCodeAgentRuntimeDescriptorV1({
      backendMode: 'server',
      providerSessionId: 'session-managed-persisted',
      serverBaseUrl: baseUrl,
      serverBaseUrlExplicit: true,
    });

    await expect(contribution.resolveLinkedIdentity({
      source: {
        kind: 'opencodeServer',
        managedEndpoint: true,
        directory: '/tmp/managed-project',
      },
      remoteSessionId: 'session-fallback',
      linkData: {
        runtimeDescriptorV1: persistedRuntimeDescriptorV1,
        opencodeServerBaseUrl: 'http://stale-managed.example/',
        opencodeServerBaseUrlExplicit: true,
        vendorSafe: { retained: true },
      },
      ...invocation(),
    })).resolves.toEqual({
      ok: true,
      value: {
        source: {
          kind: 'opencodeServer',
          managedEndpoint: true,
          directory: '/tmp/managed-project',
        },
        remoteSessionId: 'session-managed-persisted',
        linkData: {
          opencodeSessionId: 'session-managed-persisted',
          opencodeBackendMode: 'server',
          vendorSafe: { retained: true },
          runtimeDescriptorV1: buildOpenCodeAgentRuntimeDescriptorV1({
            backendMode: 'server',
            providerSessionId: 'session-managed-persisted',
          }),
        },
      },
    });
  });

  it('verifies a default directory whatever the size of the record OpenCode keeps', async () => {
    stubV1ServerFetch(async (input) => {
      const url = new URL(input);
      expect(url.pathname).toBe('/session/session-persisted');
      expect(url.searchParams.has('directory')).toBe(false);
      return new Response(' '.repeat(1_048_577) + JSON.stringify({
        id: 'session-persisted',
        directory: '/tmp/persisted-project',
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const { managedEndpointRead } = invocation();
    const contribution = createOpenCodeExternalSessionsContribution({ env });
    const request = {
      source: { kind: 'opencodeServer', baseUrl },
      remoteSessionId: 'session-persisted',
      linkData: {},
      signal: new AbortController().signal,
      managedEndpointRead,
    };
    for (const budget of [{}, { maxSerializedBytes: 65_536 }]) {
      await expect(contribution.resolveLinkedIdentity({ ...request, ...budget })).resolves.toMatchObject({
        ok: true,
        value: {
          source: { kind: 'opencodeServer', baseUrl, directory: '/tmp/persisted-project' },
          remoteSessionId: 'session-persisted',
        },
      });
    }
  });

  it('canonicalizes persisted default links from the vendor-owned session directory', async () => {
    stubV1ServerFetch(async (input) => {
      const url = new URL(input);
      expect(url.pathname).toBe('/session/session-persisted');
      expect(url.searchParams.has('directory')).toBe(false);
      return new Response(JSON.stringify({
        id: 'session-persisted',
        directory: '/tmp/persisted-project',
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    await expect(createOpenCodeExternalSessionsContribution({ env }).resolveLinkedIdentity({
      source: {
        kind: 'opencodeServer',
        baseUrl,
      },
      remoteSessionId: 'session-persisted',
      linkData: {},
      ...invocation(),
    })).resolves.toMatchObject({
      ok: true,
      value: {
        source: {
          kind: 'opencodeServer',
          baseUrl,
          directory: '/tmp/persisted-project',
        },
        remoteSessionId: 'session-persisted',
      },
    });
  });

  it('fails closed when a default link has no vendor-verifiable directory', async () => {
    stubV1ServerFetch(async () => new Response(JSON.stringify({
      id: 'session-unscoped',
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));

    await expect(createOpenCodeExternalSessionsContribution({ env }).resolveLinkIdentity({
      source: {
        kind: 'opencodeServer',
        baseUrl,
      },
      remoteSessionId: 'session-unscoped',
      ...invocation(),
    })).resolves.toMatchObject({
      ok: false,
      code: 'agent_unavailable',
      retryable: true,
    });
  });

  it('preserves providerExtra precedence for canonical persisted link identities', async () => {
    const contribution = createOpenCodeExternalSessionsContribution({ env: {} });
    const runtimeDescriptorV1 = {
      v: 1,
      agentId: 'opencode',
      agent: {
        backendMode: 'acp',
        providerSessionId: 'session-stale',
        serverBaseUrl: 'http://legacy.example/',
        providerExtra: {
          owner: 'opencode',
          schemaId: 'opencode.agentRuntimeDescriptorExtra',
          v: 1,
          runtimeHandle: {
            backendMode: 'server',
            providerSessionId: 'session-canonical',
            serverBaseUrl: `${baseUrl}/`,
            serverBaseUrlExplicit: true,
          },
        },
      },
    };

    const result = await contribution.resolveLinkIdentity({
      source,
      remoteSessionId: 'session-candidate',
      linkData: { runtimeDescriptorV1 },
      ...invocation(),
    });

    expect(result).toMatchObject({
      ok: true,
      value: {
        remoteSessionId: 'session-canonical',
        source,
        linkData: {
          opencodeSessionId: 'session-canonical',
          opencodeBackendMode: 'server',
          opencodeServerBaseUrl: baseUrl,
          opencodeServerBaseUrlExplicit: true,
          runtimeDescriptorV1: {
            agent: {
              backendMode: 'server',
              providerSessionId: 'session-canonical',
              serverBaseUrl: `${baseUrl}/`,
            },
          },
        },
      },
    });
  });

  it('keeps a successful empty list distinct from malformed success and transport failure', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('[]', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response('{}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response('offline', {
        status: 503,
        statusText: 'Service Unavailable',
      }));
    stubV1ServerFetch(fetchMock);
    const contribution = createOpenCodeExternalSessionsContribution({ env });
    const request = {
      source,
      maxItems: 2,
      ...invocation(),
    };

    await expect(contribution.listCandidates(request)).resolves.toEqual({
      ok: true,
      value: {
        candidates: [],
        nextCursor: null,
      },
    });
    await expect(contribution.listCandidates(request)).resolves.toMatchObject({
      ok: false,
      code: 'agent_unavailable',
      retryable: true,
    });
    await expect(contribution.listCandidates(request)).resolves.toMatchObject({
      ok: false,
      code: 'agent_unavailable',
      retryable: true,
    });
  });
});
