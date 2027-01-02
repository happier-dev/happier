import axios from 'axios';
import { SESSION_FOLLOW_ZERO_FRONTIER_V1 } from '@happier-dev/protocol/sessions/follow/sessionFollowFrontierV1';
import { SessionFollowSessionPendingObservationV1Schema, SessionFollowObserveSourceRoutesRequestV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { SessionFollowRuleSourceOccurrenceV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleOccurrenceV1';
import { createAccountEncryptionCurrentnessFixture, createSessionNotificationContextFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createSessionFollowOccurrenceDispatcher } from './sessionFollowOccurrenceDispatcher.testkit';

// Only the authenticated Home HTTP boundary (and its Socket.IO endpoint) is substituted.
let channel: Awaited<ReturnType<typeof createRequesterCurrentnessSocketHarness>>;
beforeEach(async () => { channel = await createRequesterCurrentnessSocketHarness(); });
afterEach(async () => { await channel.close(); vi.restoreAllMocks(); });

it.each([
  { state: 'unseen', seen: false, working: false, delivered: true },
  { state: 'seen', seen: true, working: false, delivered: false },
  { state: 'working again', seen: false, working: true, delivered: false },
])('delivers a Failed-only Follow rule when the source failure is $state ($delivered)', async ({ seen, working, delivered }) => {
  const sourceSessionId = 'c444444444444444444444444';
  const credentials = { token: 'e30.eyJzdWIiOiJhY2NvdW50LTEifQ.signature', encryption: null };
  const rule = { ruleId: 'failed-only', version: 1, receiver: { kind: 'account' },
    content: { t: 'plain', v: { v: 1, enabled: true, policy: { preset: 'important' },
      filter: normalizeSessionListFilterV1({ homeServerIds: ['home'], scope: 'all_accessible',
        statuses: { include: ['failed'], exclude: [] } }) } } };
  const now = Date.now();
  const source = createSessionRecordFixture({ id: sourceSessionId, seq: 9, ownerAccountId: 'account-1',
    encryptionMode: 'plain', dataEncryptionKey: null, metadata: JSON.stringify({ path: '/work', host: 'host' }),
    archivedAt: null, origin: { kind: 'none' }, active: true, activeAt: now,
    latestTurnStatus: working ? 'in_progress' : 'failed', latestTurnStatusObservedAt: now,
    viewer: {
      latestFailureSeq: 9,
      readState: { state: 'tracking', lastViewedSessionSeq: seen ? 9 : 8, unreadSince: seen ? null : now },
      relevance: { relevant: true, reasons: ['owned_by_me'] },
      attention: { needsAttention: !seen, reasons: seen ? [] : ['failed'], primary: seen ? null : 'failed', presentation: 'full' },
      follow: { follows: false, notificationLevel: null },
      notification: { level: 'none', source: 'none' },
    },
  });
  vi.spyOn(axios, 'get').mockImplementation(async (url) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
    if (path === '/v2/account/session-follow-rules') return { status: 200, data: { rules: [rule] } };
    if (path === '/v2/account/session-follow-preferences') return { status: 200, data: { assigned: false, direct: false, team: false, group: false } };
    if (path === `/v2/sessions/${sourceSessionId}`) return { status: 200, data: { session: source } };
    if (path === '/v2/account/session-delivery-mutes') return { status: 200, data: { scopes: [] } };
    throw new Error(`Unexpected GET ${path}`);
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url) => {
    expect(new URL(String(url)).pathname).toBe(`/v2/sessions/${sourceSessionId}/follows/occurrence-routes`);
    return { status: 200, data: { ok: true, v: 1, sourceSessionId, originalCreatedAt: now, routes: [] } };
  });
  const personal: string[] = [];
  const dispatcher = createSessionFollowOccurrenceDispatcher({ accountId: 'account-1', credentials,
    serverId: 'home', serverHttpBaseUrl: 'http://follow-failed.test', machineId: 'source-machine',
    installationId: 'installation', signal: new AbortController().signal, isCurrent: async () => true,
    subscribeInvalidation: () => () => {}, resolveSourceKeyContext: async () => null,
    isPersonalCurrent: () => true, dispatchPersonal: async (dispatch) => { personal.push(dispatch.sourceSessionId ?? 'no source Session'); } });
  try {
    await dispatcher.dispatch(SessionFollowRuleSourceOccurrenceV1Schema.parse({ sourceSessionId,
      sourcePublisher: { machineId: 'source-machine', publisherGeneration: '1', committedFenceMs: 1 },
      sourceMessage: { localId: 'native-terminal', seq: 9 }, hostTurn: { id: 'failed-turn', status: 'failed' },
      evidence: { v: 1, ownerAccountId: 'account-1', event: { kind: 'failed_or_stopped' },
        facts: { serverId: 'home', kind: 'session' } } }));
    expect(personal).toEqual(delivered ? [sourceSessionId] : []);
  } finally { dispatcher.dispose(); }
});

it.each([['no-rules', false], ['personal-rule', false], ['no-rules', true], ['personal-rule', true]] as const)('reads each committed terminal source once per pass, and only when a receiver can use it (%s, host Turn %s)', async (scenario, hostTurn) => {
  const sourceSessionId = 'c444444444444444444444444';
  const credentials = { token: 'e30.eyJzdWIiOiJhY2NvdW50LTEifQ.signature', encryption: null };
  const home = 'http://follow-request-cost.test';
  const rule = { ruleId: 'personal-rule', version: 0, receiver: { kind: 'account' as const },
    content: { t: 'plain' as const, v: { v: 1 as const, enabled: true,
      filter: normalizeSessionListFilterV1({ homeServerIds: ['home'], scope: 'all_accessible' }), policy: { preset: 'important' as const } } } };
  const source = { ...createSessionNotificationContextFixture(sourceSessionId), encryptionMode: 'plain', dataEncryptionKey: null,
    metadata: JSON.stringify({ path: '/work', host: 'host', machineId: 'source-machine' }), ownerAccountId: 'account-1',
    archivedAt: null, active: true, seq: 9, latestTurnId: 'host-turn', latestTurnStatus: 'completed', origin: { kind: 'none' as const } };
  const requests: string[] = [];
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    requests.push(`GET ${path}`);
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
    if (path === '/v2/account/session-follow-rules') return { status: 200, data: { rules: scenario === 'personal-rule' ? [rule] : [] } };
    // The shipped default: assigned Sessions are followed. This Session is not assigned to the requester.
    if (path === '/v2/account/session-follow-preferences') return { status: 200, data: { assigned: true, direct: false, team: false, group: false } };
    if (path === `/v2/sessions/${sourceSessionId}`) return { status: 200, data: { session: source } };
    if (path === '/v2/session-organization') return { status: 200, data: { snapshot: { schemaVersion: 1, version: 1,
      pins: [], folders: [], folderAssignments: [], tags: [], tagAssignments: [], orderEntries: [], labels: [] } } };
    if (path.endsWith('/messages')) {
      const seq = Number(new URL(String(url)).searchParams.get('afterSeq')) + 1;
      return { status: 200, data: { messages: [{ id: `terminal-row-${seq}`, localId: `native-terminal-${seq}`, seq,
        createdAt: 200, updatedAt: 200, messageRole: 'agent', sidechainId: null, content: { t: 'plain', v: {
          role: 'agent', meta: { runtimeTurnId: `host-turn-${seq}` },
          content: { type: 'event', id: `native-ready-${seq}`, data: { type: 'ready', completedTurnId: `host-turn-${seq}` } },
        } } }], hasMore: false } };
    }
    if (path === '/v2/account/session-delivery-mutes') return { status: 200, data: { scopes: [] } };
    throw new Error(`Unexpected GET ${path}`);
  });
  vi.spyOn(axios, 'post').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    requests.push(`POST ${path}`);
    if (path.endsWith('/follows/occurrence-routes')) return { status: 200, data: { ok: true, v: 1, sourceSessionId,
      originalCreatedAt: 200, routes: [], currentAccountFacts: { defaultRelationships: { assigned: false, direct: false, team: false, group: false },
        personalFollowSuppressed: false, hasPersistentFollow: false } } };
    throw new Error(`Unexpected POST ${path}`);
  });
  const personal: unknown[] = [];
  const dispatcher = createSessionFollowOccurrenceDispatcher({ accountId: 'account-1', credentials, serverId: 'home', serverHttpBaseUrl: home,
    machineId: 'source-machine', installationId: 'installation', signal: new AbortController().signal,
    isCurrent: async () => true, subscribeInvalidation: () => () => {}, resolveSourceKeyContext: async () => null,
    isPersonalCurrent: () => true, dispatchPersonal: async dispatch => { personal.push(dispatch.sourceSessionId ?? 'no source Session'); } });
  const dispatchTerminal = (seq: number) => dispatcher.dispatch(SessionFollowRuleSourceOccurrenceV1Schema.parse({ sourceSessionId,
    sourcePublisher: { machineId: 'source-machine', publisherGeneration: '1', committedFenceMs: 1 },
    sourceMessage: { localId: `native-terminal-${seq}`, seq },
    // The hosting Machine reports its own Turn; the Home still authorizes the routes.
    ...(hostTurn ? { hostTurn: { id: `host-turn-${seq}`, status: 'completed' } } : {}),
    evidence: { v: 1, ownerAccountId: 'account-1', event: { kind: 'finished' }, facts: { serverId: 'home', kind: 'session' } } }));
  try {
    // The first Turn also opens the retained Account rule configuration; measure the steady per-Turn cost after it.
    await dispatchTerminal(9);
    const before = requests.length;
    personal.length = 0;
    await dispatchTerminal(10);
    const perTurn = requests.slice(before);
    const count = (request: string) => perTurn.filter(item => item === request).length;
    expect(count(`POST /v2/sessions/${sourceSessionId}/follows/occurrence-routes`)).toBe(1);
    if (hostTurn) {
      // A host-reported Turn needs no committed-row re-read to find its Turn.
      expect(count(`GET /v1/sessions/${sourceSessionId}/messages`), JSON.stringify(perTurn)).toBe(0);
    } else {
      // Terminal normalization admits the source transport once; preparation reuses it. Opening the
      // source is a read: it borrows the held Account observation, so the Turn makes no witness read.
      expect(count('GET /v1/account/encryption/currentness'), JSON.stringify(perTurn)).toBe(0);
      expect(count(`GET /v2/sessions/${sourceSessionId}`), JSON.stringify(perTurn)).toBe(1);
      expect(count(`GET /v1/sessions/${sourceSessionId}/messages`)).toBe(1);
    }
    if (scenario === 'no-rules') {
      // No rule, no applicable default, no ordinary edge: nothing reads the source's list facts.
      expect(perTurn, JSON.stringify(perTurn)).toHaveLength(hostTurn ? 1 : 3);
      expect(personal).toEqual([]);
    } else {
      // A matching personal rule still evaluates against current facts and dispatches.
      expect(personal).toEqual([sourceSessionId]);
    }
  } finally { dispatcher.dispose(); }
});

const sourceId = 'c111111111111111111111111';
const zero = SESSION_FOLLOW_ZERO_FRONTIER_V1;

function followSourceWave(followers: number, rowCount: number) {
  const destinations = Array.from({ length: followers }, (_, i) => `c${String(i + 2).padStart(23, '0')}`);
  const observation = (destinationSessionId: string, observed = rowCount, delivered = 0) =>
    SessionFollowSessionPendingObservationV1Schema.parse({
      sourceSessionId: sourceId, destinationSessionId, relation: 'follower', policy: { preset: 'everything' },
      delivered: { ...zero, transcriptSeq: delivered }, observed: { ...zero, transcriptSeq: observed },
    });
  const pending = new Map<string, unknown[]>();
  const count = { detail: 0, messages: 0, routes: 0 };
  const metadata = JSON.stringify({ machineId: 'machine', path: '/work', host: 'host' });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const request = new URL(String(url));
    const path = request.pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
    if (path === '/v2/account/session-follow-rules') return { status: 200, data: { rules: [] } };
    if (path === '/v2/account/session-follow-preferences') return { status: 200, data: { assigned: false, direct: false, team: false, group: false } };
    if (path.endsWith('/delivery-mutes')) return { status: 200, data: { scopes: [] } };
    if (path === `/v2/sessions/${sourceId}`) {
      count.detail++;
      return { status: 200, data: { session: createSessionRecordFixture({
        id: sourceId, ownerAccountId: 'account-1', encryptionMode: 'plain', dataEncryptionKey: null,
        metadata, seq: rowCount, archivedAt: null, origin: { kind: 'none' },
      }) } };
    }
    if (path === `/v1/sessions/${sourceId}/messages`) {
      count.messages++;
      const after = Number(request.searchParams.get('afterSeq'));
      const messages = Array.from({ length: rowCount }, (_, index) => {
        const seq = index + 1;
        return { id: `row-${seq}`, localId: `original-${seq}`, seq, createdAt: seq + 200, updatedAt: seq + 200,
          messageRole: 'agent', sidechainId: null, content: { t: 'plain', v: { role: 'agent',
            content: { type: 'event', id: `goal-${seq}`, data: { type: 'goal-changed' } },
          } } };
      }).filter(row => row.seq > after);
      return { status: 200, data: { messages, hasMore: false } };
    }
    const id = path.slice('/v2/sessions/'.length);
    if (destinations.includes(id)) return { status: 200, data: { session: {
      ...createSessionNotificationContextFixture(id), ownerAccountId: 'account-1', encryptionMode: 'plain', active: true, metadata,
    } } };
    throw new Error(`Unexpected GET ${path}`);
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/follows/occurrence-routes')) {
      count.routes++;
      const request = SessionFollowObserveSourceRoutesRequestV1Schema.parse(body);
      const receivers = request.destinationSessionId ? [request.destinationSessionId] : destinations;
      if (receivers.some(id => !destinations.includes(id))) throw new Error('Expected the receiver admission boundary');
      return { status: 200, data: { ok: true, v: 1, sourceSessionId: sourceId,
        originalCreatedAt: 200, routes: receivers.map(id => observation(id)) } };
    }
    const id = destinations.find(destination => path === `/v2/sessions/${destination}/pending`);
    if (!id) throw new Error(`Unexpected POST ${path}`);
    const rows = pending.get(id) ?? [];
    rows.push(body);
    pending.set(id, rows);
    return { status: 200, data: { didWrite: true } };
  });
  const dispatcher = createSessionFollowOccurrenceDispatcher({ accountId: 'account-1', credentials: {
    token: 'e30.eyJzdWIiOiJhY2NvdW50LTEifQ.signature', encryption: null,
  }, serverId: 'home', serverHttpBaseUrl: channel.serverUrl, machineId: 'machine',
    installationId: 'installation', signal: new AbortController().signal, isCurrent: async () => true,
    subscribeInvalidation: () => () => {}, resolveSourceKeyContext: async () => null,
    isPersonalCurrent: () => false, dispatchPersonal: async () => {} });
  return { dispatcher, destinations, pending, count };
}

it.each([1, 3])('reuses committed route evidence before ordered ordinary publisher catch-up for %i receivers', async (followers) => {
  const wave = followSourceWave(followers, 1);
  try {
    await wave.dispatcher.dispatch(SessionFollowRuleSourceOccurrenceV1Schema.parse({
      sourceSessionId: sourceId, sourcePublisher: { machineId: 'machine', publisherGeneration: '1', committedFenceMs: 1 },
      sourceMessage: { seq: 1, localId: 'original-1' },
      evidence: { v: 1, ownerAccountId: 'account-1', event: { kind: 'goal_changed' },
        facts: { serverId: 'home', kind: 'session' } },
    }));
    expect([...wave.pending.keys()]).toEqual(wave.destinations);
    for (const id of wave.destinations) expect(wave.pending.get(id)).toHaveLength(1);
    expect(wave.count).toEqual({ detail: followers, messages: followers, routes: followers + 1 });
  } finally { wave.dispatcher.dispose(); }
});
