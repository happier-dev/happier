import axios from 'axios';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SessionFollowRuleSourceOccurrenceV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleOccurrenceV1';
import { createAccountEncryptionCurrentnessFixture, createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createSessionFollowOccurrenceDispatcher } from './sessionFollowOccurrenceDispatcher.testkit';

// Only the authenticated Home HTTP boundary (and its Socket.IO endpoint) is substituted.
let channel: Awaited<ReturnType<typeof createRequesterCurrentnessSocketHarness>>;
beforeEach(async () => { channel = await createRequesterCurrentnessSocketHarness(); });
afterEach(async () => { await channel.close(); vi.restoreAllMocks(); });

it.each([
  { edges: 'none' as const, assigned: true, routeReads: 0, accountReceiverTurns: 3 },
  { edges: 'present' as const, assigned: true, routeReads: 3, accountReceiverTurns: 3 },
  // Control: the ack facts are what the default rule evaluates.
  { edges: 'none' as const, assigned: false, routeReads: 0, accountReceiverTurns: 0 },
])('[p03redesign.T4] follow defaults still apply with $edges edges (assigned: $assigned): the terminal ack facts replace the route read only without edges',
  async ({ edges, assigned, routeReads, accountReceiverTurns }) => {
  const sourceSessionId = 'c555555555555555555555555';
  const credentials = { token: 'e30.eyJzdWIiOiJhY2NvdW50LTEifQ.signature', encryption: null };
  const source = { ...createSessionNotificationContextFixture(sourceSessionId), encryptionMode: 'plain', dataEncryptionKey: null,
    metadata: JSON.stringify({ path: '/work', host: 'host', machineId: 'source-machine' }), ownerAccountId: 'account-1',
    archivedAt: null, active: true, seq: 9, latestTurnId: 'host-turn-9', latestTurnStatus: 'completed', origin: { kind: 'none' as const } };
  const requests: string[] = [];
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    requests.push(`GET ${path}`);
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
    if (path === '/v2/account/session-follow-rules') return { status: 200, data: { rules: [] } };
    // The shipped default: assigned Sessions are followed, and this Session is assigned to the requester.
    if (path === '/v2/account/session-follow-preferences') return { status: 200, data: { assigned: true, direct: false, team: false, group: false } };
    if (path === `/v2/sessions/${sourceSessionId}`) return { status: 200, data: { session: source } };
    if (path === '/v2/session-organization') return { status: 200, data: { snapshot: { schemaVersion: 1, version: 1,
      pins: [], folders: [], folderAssignments: [], tags: [], tagAssignments: [], orderEntries: [], labels: [] } } };
    if (path === '/v2/account/session-delivery-mutes') return { status: 200, data: { scopes: [] } };
    throw new Error(`Unexpected GET ${path}`);
  });
  const facts = { originalCreatedAt: 200, currentAccountFacts: { defaultRelationships: { assigned, direct: false, team: false, group: false },
    personalFollowSuppressed: false, hasPersistentFollow: false } };
  vi.spyOn(axios, 'post').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    requests.push(`POST ${path}`);
    if (path.endsWith('/follows/occurrence-routes')) return { status: 200, data: { ok: true, v: 1, sourceSessionId, routes: [], ...facts } };
    throw new Error(`Unexpected POST ${path}`);
  });
  const personal: unknown[] = [];
  const dispatcher = createSessionFollowOccurrenceDispatcher({ accountId: 'account-1', credentials, serverId: 'home', serverHttpBaseUrl: 'http://follow-ack-facts.test',
    machineId: 'source-machine', installationId: 'installation', signal: new AbortController().signal,
    isCurrent: async () => true, subscribeInvalidation: () => () => {}, resolveSourceKeyContext: async () => null,
    isPersonalCurrent: () => true, dispatchPersonal: async dispatch => { personal.push(dispatch.sourceSessionId); } });
  try {
    for (const seq of [9, 10, 11]) {
      // The terminal-write ack carried the writer's follow facts; `present` still reads the authorized routes.
      await dispatcher.dispatch(SessionFollowRuleSourceOccurrenceV1Schema.parse({ sourceSessionId,
        sourcePublisher: { machineId: 'source-machine', publisherGeneration: '1', committedFenceMs: 1 },
        sourceMessage: { localId: `native-terminal-${seq}`, seq }, hostTurn: { id: `host-turn-${seq}`, status: 'completed' },
        evidence: { v: 1, ownerAccountId: 'account-1', event: { kind: 'finished' }, facts: { serverId: 'home', kind: 'session' } },
        followRoutes: { edges, ...facts } }));
    }
    expect(requests.filter(request => request.endsWith('/follows/occurrence-routes')), JSON.stringify(requests)).toHaveLength(routeReads);
    // The default "assigned" rule still selects the Account receiver on every Turn: its delivery mutes
    // are read for it. A Turn original with only default policies is pushed by Home, not dispatched here.
    expect(requests.filter(request => request === 'GET /v2/account/session-delivery-mutes')).toHaveLength(accountReceiverTurns);
    expect(personal).toEqual([]);
  } finally { dispatcher.dispose(); }
});
