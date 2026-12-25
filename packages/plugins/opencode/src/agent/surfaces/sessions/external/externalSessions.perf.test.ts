import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  AgentExternalSessionTranscriptRawRecordSchema,
  type AgentExternalSessionsManagedEndpointRead,
} from '@happier-dev/plugin-sdk/sessions/external';

import { pageOpenCodeTranscript } from './pageTranscript.js';
import {
  encodeOpenCodeExternalAfterCursor,
  readAfterOpenCodeTranscript,
} from './readAfterTranscript.js';
import { createOpenCodeExternalSessionObservationContribution } from './observation.js';
import { listOpenCodeSessionCandidates } from './candidates.js';

function makeToolMessage(index: number, sessionId = 'sess-perf', bigToolPayload = false) {
  const id = `msg-${String(index).padStart(4, '0')}`;
  return {
    info: {
      id,
      role: 'assistant',
      sessionID: sessionId,
      time: { created: 1_000 + index, completed: 1_000 + index },
    },
    parts: [
      { type: 'text', text: index === 5 ? 'needle phrase inside content' : `assistant text ${index}` },
      {
        id: `part-${index}`,
        type: 'tool',
        sessionID: sessionId,
        messageID: id,
        callID: `call-${index}`,
        tool: 'bash',
        state: {
          status: 'completed',
          input: bigToolPayload
            ? Object.fromEntries(Array.from({ length: 50 }, (_, k) => [`arg_${k}`, `value_${index}_${k}`]))
            : { command: `echo ${index}` },
          output: bigToolPayload
            ? Object.fromEntries(Array.from({ length: 50 }, (_, k) => [`out_${k}`, `payload_${index}_${k}`]))
            : `ok ${index}`,
        },
      },
    ],
  };
}

function createMockManagedEndpointRead(
  handler: (pathAndQuery: string) => Response | Promise<Response>,
): AgentExternalSessionsManagedEndpointRead {
  return async ({ pathAndQuery }) => {
    const response = await handler(pathAndQuery);
    return {
      ok: response.ok,
      status: response.status,
      statusText: response.statusText,
      headers: Object.fromEntries(response.headers.entries()),
      body: response.body,
    };
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('OpenCode external sessions performance contracts', () => {
  it('re-scopes backward paging to wholeFitCount instead of collapsing to limit: 1', async () => {
    const sessionId = 'sess-back';
    // 60 messages, each with 1 text + 1 tool-call + 1 tool-result = 3 semantic items (180 total)
    const allMessages = Array.from({ length: 60 }, (_, i) => makeToolMessage(i, sessionId));
    const listLimits: number[] = [];

    const managedEndpointRead = createMockManagedEndpointRead((pathAndQuery) => {
      const url = new URL(pathAndQuery, 'http://opencode.invalid');
      if (url.pathname === `/session/${sessionId}`) {
        return new Response(JSON.stringify({ id: sessionId, time: { created: 100, updated: 200 } }), {
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.pathname === `/session/${sessionId}/message`) {
        const limit = Number(url.searchParams.get('limit') ?? '50');
        listLimits.push(limit);
        const before = url.searchParams.get('before');
        const endExclusive = before ? Number(before) : allMessages.length;
        const start = Math.max(0, endExclusive - limit);
        const slice = allMessages.slice(start, endExclusive);
        const headers: Record<string, string> = { 'content-type': 'application/json' };
        if (start > 0) headers['x-next-cursor'] = String(start);
        return new Response(JSON.stringify(slice), { headers });
      }
      return new Response('not found', { status: 404 });
    });

    const collectedIds: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    const t0 = performance.now();
    while (pages < 100) {
      const page = await pageOpenCodeTranscript({
        source: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4099' },
        dialect: 'v1',
        providerSessionId: sessionId,
        direction: 'older',
        ...(cursor ? { cursor } : {}),
        maxBytes: 2 * 1024 * 1024,
        maxItems: 50,
        managedEndpointRead,
      });
      pages += 1;
      collectedIds.unshift(...page.items.map((item) => item.id));
      if (!page.hasMore || !page.nextCursor) break;
      cursor = page.nextCursor;
    }
    const elapsedMs = performance.now() - t0;

    console.log(
      `[perf:opencode:pageTranscript] pages=${pages} listCalls=${listLimits.length} limits=${JSON.stringify(listLimits)} items=${collectedIds.length} ms=${elapsedMs.toFixed(1)}`,
    );

    expect(collectedIds).toHaveLength(180);
    expect(new Set(collectedIds).size).toBe(180);
    // 180 items / 48 items per aligned page (16 messages * 3) = 4 pages, <= 8 list calls total (vs 60 pages / 119 list calls before!)
    expect(pages).toBeLessThanOrEqual(5);
    expect(listLimits.length).toBeLessThanOrEqual(10);
  });

  it('probes live tail with small limit=4 before falling back to maxItems+1, and returns already_current with non-null nextCursor', async () => {
    const sessionId = 'sess-tail';
    const allMessages = Array.from({ length: 100 }, (_, i) => ({
      info: { id: `msg-${i}`, role: 'assistant', sessionID: sessionId, time: { created: 1_000 + i, completed: 1_000 + i } },
      parts: [{ type: 'text', text: `body ${i}` }],
    }));
    const requestedLimits: number[] = [];

    const managedEndpointRead = createMockManagedEndpointRead((pathAndQuery) => {
      const url = new URL(pathAndQuery, 'http://opencode.invalid');
      if (url.pathname === `/session/${sessionId}`) {
        return new Response(JSON.stringify({ id: sessionId, time: { created: 100, updated: 200 } }), {
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.pathname === `/session/${sessionId}/message`) {
        const limit = Number(url.searchParams.get('limit') ?? '50');
        requestedLimits.push(limit);
        const start = Math.max(0, allMessages.length - limit);
        const headers: Record<string, string> = { 'content-type': 'application/json' };
        if (start > 0) headers['x-next-cursor'] = `before-${start}`;
        return new Response(JSON.stringify(allMessages.slice(start)), { headers });
      }
      return new Response('not found', { status: 404 });
    });

    // Case 1: already_current at newest message msg-99 (even though nextCursor !== null!)
    const current = await readAfterOpenCodeTranscript({
      source: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4099' },
      dialect: 'v1',
      providerSessionId: sessionId,
      cursor: encodeOpenCodeExternalAfterCursor({
        v: 3,
        kind: 'opencodeAfter',
        messageId: 'msg-99',
        sessionCreatedAtMs: 100,
      }),
      maxBytes: 2 * 1024 * 1024,
      maxItems: 50,
      managedEndpointRead,
    });
    const currentLimits = [...requestedLimits];

    // Case 2: 2 new messages (msg-98, msg-99) after msg-97 -> single probe limit=4
    requestedLimits.length = 0;
    const smallDelta = await readAfterOpenCodeTranscript({
      source: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4099' },
      dialect: 'v1',
      providerSessionId: sessionId,
      cursor: encodeOpenCodeExternalAfterCursor({
        v: 3,
        kind: 'opencodeAfter',
        messageId: 'msg-97',
        sessionCreatedAtMs: 100,
      }),
      maxBytes: 2 * 1024 * 1024,
      maxItems: 50,
      managedEndpointRead,
    });
    const smallDeltaLimits = [...requestedLimits];

    // Case 3: 10 new messages (msg-90..msg-99) after msg-89 -> probe limit=4, fallback limit=51
    requestedLimits.length = 0;
    const bigDelta = await readAfterOpenCodeTranscript({
      source: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4099' },
      dialect: 'v1',
      providerSessionId: sessionId,
      cursor: encodeOpenCodeExternalAfterCursor({
        v: 3,
        kind: 'opencodeAfter',
        messageId: 'msg-89',
        sessionCreatedAtMs: 100,
      }),
      maxBytes: 2 * 1024 * 1024,
      maxItems: 50,
      managedEndpointRead,
    });
    const bigDeltaLimits = [...requestedLimits];

    console.log(
      `[perf:opencode:readAfter] currentLimits=${JSON.stringify(currentLimits)} currentOutcome=${current.outcome} | ` +
      `smallDeltaLimits=${JSON.stringify(smallDeltaLimits)} | bigDeltaLimits=${JSON.stringify(bigDeltaLimits)}`,
    );

    expect(current).toEqual({ outcome: 'already_current' });
    expect(currentLimits).toEqual([4]);

    expect(smallDelta.outcome).toBe('advanced');
    if (smallDelta.outcome !== 'advanced') throw new Error('expected advanced');
    expect(smallDelta.items.map((i) => i.id)).toEqual([
      `opencode:${sessionId}:msg-98`,
      `opencode:${sessionId}:msg-99`,
    ]);
    expect(smallDeltaLimits).toEqual([4]);

    expect(bigDelta.outcome).toBe('advanced');
    if (bigDelta.outcome !== 'advanced') throw new Error('expected advanced');
    expect(bigDelta.items).toHaveLength(10);
    expect(bigDeltaLimits).toEqual([4, 51]);
  });

  it('resolves dialect once and fetches V2 /api/session/active once across D directories in reconcileResource', async () => {
    const dirCount = 20;
    const baseUrl = 'http://127.0.0.1:49199';
    const counts = { info: 0, active: 0, health: 0, status: 0 };

    const v2ManagedRead = createMockManagedEndpointRead((pathAndQuery) => {
      if (pathAndQuery === '/api/info') {
        counts.info += 1;
        return new Response(JSON.stringify({ version: '2.0.15', pid: 123, urls: [], paths: { tmp: '/tmp' } }), {
          headers: { 'content-type': 'application/json' },
        });
      }
      if (pathAndQuery === '/api/session/active') {
        counts.active += 1;
        return new Response(JSON.stringify({
          data: {
            'ses-0': { status: 'busy' },
            'ses-1': { status: 'busy' },
          },
        }), { headers: { 'content-type': 'application/json' } });
      }
      return new Response('not found', { status: 404 });
    });

    const contribution = createOpenCodeExternalSessionObservationContribution({
      env: { HAPPIER_OPENCODE_SERVER_URL: baseUrl },
      now: () => 5_000,
    });

    const links = Array.from({ length: dirCount }, (_, i) => {
      const linkedSource = {
        source: { kind: 'opencodeServer' as const, baseUrl, directory: `/tmp/dir-${i}` },
        remoteSessionId: `ses-${i}`,
        linkData: {},
      };
      const descriptor = contribution.describeResource(linkedSource);
      return { linkKey: descriptor.linkKey, resourceKey: descriptor.resourceKey, linkedSource };
    });

    const v2Result = await contribution.reconcileResource({
      purpose: 'observation_evidence',
      resourceKey: links[0]!.resourceKey,
      links: links.map(({ linkKey, linkedSource }) => ({ linkKey, linkedSource })),
      signal: new AbortController().signal,
      managedEndpointRead: v2ManagedRead,
    });

    console.log(
      `[perf:opencode:reconcileV2] dirs=${dirCount} apiInfo=${counts.info} activeCalls=${counts.active}`,
    );

    expect(v2Result.outcomes).toHaveLength(dirCount);
    expect(v2Result.outcomes[0]?.facts[0]).toMatchObject({ kind: 'turn_phase', value: 'working' });
    expect(v2Result.outcomes[1]?.facts[0]).toMatchObject({ kind: 'turn_phase', value: 'working' });
    expect(v2Result.outcomes[2]?.facts[0]).toMatchObject({ kind: 'successful_empty', emptyTurnPhase: 'idle' });
    expect(counts.info).toBe(1);
    expect(counts.active).toBe(1);

    // Also verify V1 resolves dialect once across 10 directories while fetching /session/status per directory
    const v1Counts = { info: 0, health: 0, status: 0 };
    const v1ManagedRead = createMockManagedEndpointRead((pathAndQuery) => {
      if (pathAndQuery === '/api/info') {
        v1Counts.info += 1;
        return new Response('not found', { status: 404 });
      }
      if (pathAndQuery === '/global/health') {
        v1Counts.health += 1;
        return new Response(JSON.stringify({ healthy: true }), { headers: { 'content-type': 'application/json' } });
      }
      if (pathAndQuery.startsWith('/session/status')) {
        v1Counts.status += 1;
        return new Response(JSON.stringify({ 'ses-0': { type: 'busy' } }), {
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404 });
    });

    const v1Links = links.slice(0, 10);
    const v1Result = await contribution.reconcileResource({
      purpose: 'observation_evidence',
      resourceKey: v1Links[0]!.resourceKey,
      links: v1Links.map(({ linkKey, linkedSource }) => ({ linkKey, linkedSource })),
      signal: new AbortController().signal,
      managedEndpointRead: v1ManagedRead,
    });

    console.log(
      `[perf:opencode:reconcileV1] dirs=10 apiInfo=${v1Counts.info} health=${v1Counts.health} statusCalls=${v1Counts.status}`,
    );

    expect(v1Result.outcomes[0]?.facts[0]).toMatchObject({ kind: 'turn_phase', value: 'working' });
    expect(v1Counts.info).toBe(1);
    expect(v1Counts.health).toBe(1);
    expect(v1Counts.status).toBe(10);
  });

  it('batches content search message fetches and skips Zod raw-record validation on ignored tool parts', async () => {
    const sessionId = 'sess-search';
    const messageCount = 120;
    const allMessages = Array.from({ length: messageCount }, (_, i) => makeToolMessage(i, sessionId, true));
    let messageFetchCalls = 0;

    const managedEndpointRead = createMockManagedEndpointRead((pathAndQuery) => {
      const url = new URL(pathAndQuery, 'http://opencode.invalid');
      if (url.pathname === '/experimental/session') {
        return new Response(JSON.stringify([
          { id: sessionId, title: 'No match here', time: { created: 100, updated: 200 } },
        ]), { headers: { 'content-type': 'application/json' } });
      }
      if (url.pathname === `/session/${sessionId}/message`) {
        messageFetchCalls += 1;
        const limit = Number(url.searchParams.get('limit') ?? '50');
        const before = url.searchParams.get('before');
        const endExclusive = before ? Number(before) : allMessages.length;
        const start = Math.max(0, endExclusive - limit);
        const headers: Record<string, string> = { 'content-type': 'application/json' };
        if (start > 0) headers['x-next-cursor'] = String(start);
        return new Response(JSON.stringify(allMessages.slice(start, endExclusive)), { headers });
      }
      return new Response('not found', { status: 404 });
    });

    const safeParseSpy = vi.spyOn(AgentExternalSessionTranscriptRawRecordSchema, 'safeParse');
    const t0 = performance.now();
    const result = await listOpenCodeSessionCandidates({
      source: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4099' },
      dialect: 'v1',
      limit: 2,
      searchTarget: 'content',
      searchTerm: 'needle phrase',
      managedEndpointRead,
    });
    const elapsedMs = performance.now() - t0;
    const safeParseCalls = safeParseSpy.mock.calls.length;
    safeParseSpy.mockRestore();

    console.log(
      `[perf:opencode:contentSearch] msgs=${messageCount} fetchCalls=${messageFetchCalls} safeParseCalls=${safeParseCalls} ms=${elapsedMs.toFixed(1)}`,
    );

    expect(result.candidates).toHaveLength(1);
    expect(result.contentCoverage).toBe('complete');
    // Message 5 is preceded by messages 0..4, each emitting 3 items (text + tool-call + tool-result) = 15 items!
    expect(result.candidates[0]?.match).toMatchObject({
      sourceItemId: `opencode:${sessionId}:msg-0005`,
      messageIndex: 15,
    });
    expect(result.candidates[0]?.match?.snippet).toContain('needle phrase');
    // 120 messages with batch >= 100 -> 2 HTTP fetches (vs 60 fetches with limit: 2 before!)
    expect(messageFetchCalls).toBeLessThanOrEqual(3);
    // 0 Zod raw-record schema parses on ignored tool parts (vs 240 before!)
    expect(safeParseCalls).toBe(0);
  });
});
