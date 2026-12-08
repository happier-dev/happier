import { describe, expect, it, vi } from 'vitest';
import type { JsonValue, PluginServices } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 } from '@happier-dev/plugin-sdk/collections';
import { SessionPullRequestWatchListResultV1Schema } from '@happier-dev/channels-protocol/v1';
import { CHANNELS_PLUGIN } from './manifest.js';
import { GITHUB_PLUGIN } from '../../scm-github/src/manifest.js';
import { channelsProviderDescriptorFixture } from './testkit/operationOnlyTargetedContributionsFixture.js';
import { activate as activateAccount } from './accountRuntime.js';
import { CHANNEL_STATE_COLLECTION, CHANNEL_STATE_INDEX_ID } from './collections.js';
import { withChannelStateSessionIdentity } from './collectionMigrations.js';
import { MemoryCollection } from './testkit/memoryCollection.js';
import { sessionPullRequestBindingFixture } from './testkit/sessionPullRequestBindingFixture.js';
import { createCurrentConversationConnectionFixture } from './testkit/currentConnectionFixture.js';

describe('PR Watch list call-count cost contracts (R3-7)', () => {
  async function createFixture() {
    const declaration = GITHUB_PLUGIN.manifest.contributes.targetedPluginContributions?.find(
      entry => typeof entry.target === 'object' && entry.target !== null && 'pluginId' in entry.target && entry.target.pluginId === CHANNELS_PLUGIN.manifest.id,
    );
    if (!declaration) throw new Error('Missing real GitHub Channels contribution');
    const state = new MemoryCollection<Record<string, JsonValue>>();
    await state.put(createCurrentConversationConnectionFixture({
      connectionId: 'connection-1',
      authority: {
        providerPluginId: GITHUB_PLUGIN.manifest.id,
        providerContributionSelection: { contributionId: declaration.id },
        providerSetupInput: {},
        credentialRef: null,
        transportOrigin: { serverIdentityId: 'srv_example', machineId: 'machine-example' },
        providerConnectionKey: 'example:connection-1',
        providerConfig: {},
        integrationPrincipal: { id: 'bot' },
        routingIdentityKey: 'r'.repeat(43),
        authorityEpoch: 1,
      },
      pollFailure: null,
    }), { expectedRevision: 'absent' });

    const execute = vi.fn(async (id: string, input?: JsonValue) => {
      if (id !== 'session.targets.resolve' || input === null || typeof input !== 'object'
        || !('target' in input) || typeof input.target !== 'string') {
        throw new Error(`Unexpected host Action ${id}`);
      }
      return { coverage: 'complete', addresses: [{ sessionId: input.target, serverId: 'srv_example' }], error: null };
    });

    const kit = await createPluginTestkit({
      manifest: CHANNELS_PLUGIN.manifest,
      module: { activate: CHANNELS_PLUGIN.activate, activateAccount },
      services: {
        targetedContributions: channelsProviderDescriptorFixture(GITHUB_PLUGIN.manifest),
        storage: { account: { collection: () => state } } as unknown as PluginServices['storage'],
        actions: { execute } as unknown as PluginServices['actions'],
        settings: {
          forScope: () => ({
            snapshot: async () => ({ scope: { kind: 'account' as const }, revision: '1', values: {} }),
            get: async <T extends JsonValue>() => 3 as T,
            describe: () => [],
            watch: () => ({ dispose() {} }),
            set: async () => { throw new Error('Read only'); },
            reset: async () => { throw new Error('Read only'); },
          }),
        },
      },
    });

    return { state, execute, kit };
  }

  it('reuses page.rows without per-session boundary probes or binding re-queries on a single page of 20 sessions', async () => {
    const f = await createFixture();
    try {
      for (let i = 1; i <= 20; i += 1) {
        const sessionId = `session-${String(i).padStart(2, '0')}`;
        const bindingId = `pr-${String(i).padStart(2, '0')}`;
        const row = sessionPullRequestBindingFixture(bindingId, sessionId, i);
        await f.state.put(withChannelStateSessionIdentity(row, row.payload.target), { expectedRevision: 'absent' });
      }
      const query = vi.spyOn(f.state, 'query');

      const result = SessionPullRequestWatchListResultV1Schema.parse(
        await f.kit.invokeAction('session-pull-request-watch-v1', { kind: 'list' }, { surface: 'ui' }),
      );
      expect(result.kind).toBe('ready');
      if (result.kind !== 'ready') throw new Error('Expected ready');
      expect(result.sessions).toHaveLength(20);
      expect(result.nextCursor).toBeNull();

      const bindingIndexQueries = query.mock.calls.filter(
        ([input]) => input.index === CHANNEL_STATE_INDEX_ID.byPullRequestSessionBindingV1,
      );
      console.info('PR_WATCH_LIST_CALL_COST', JSON.stringify({
        sessions: 20,
        totalCollectionQueries: query.mock.calls.length,
        bindingIndexQueries: bindingIndexQueries.length,
        resolveCalls: f.execute.mock.calls.length,
      }));

      // Only the 1 initial page query — zero per-session limit:1 probes and zero binding re-queries.
      expect(bindingIndexQueries).toHaveLength(1);
      // 1 page query + 20 latestUpdate queries = 21 total (down from 61).
      expect(query.mock.calls.length).toBe(21);
    } finally {
      await f.kit.dispose();
    }
  });

  it('runs boundary probes only for the first session of a cursored page and re-queries only a spilling last session', async () => {
    const f = await createFixture();
    try {
      // session-a spans 2 pages (PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 + 1 rows)
      for (let i = 0; i <= PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1; i += 1) {
        const row = sessionPullRequestBindingFixture(`pr-${String(i).padStart(6, '0')}`, 'session-a', i + 1);
        await f.state.put(withChannelStateSessionIdentity(row, row.payload.target), { expectedRevision: 'absent' });
      }
      // 4 additional sessions on page 2
      for (const suffix of ['b', 'c', 'd', 'e']) {
        const row = sessionPullRequestBindingFixture(`pr-${suffix}`, `session-${suffix}`, 10_000);
        await f.state.put(withChannelStateSessionIdentity(row, row.payload.target), { expectedRevision: 'absent' });
      }

      const query = vi.spyOn(f.state, 'query');
      const sessions = [];
      let cursor: string | null = null;
      do {
        const req: Record<string, JsonValue> = { kind: 'list', ...(cursor ? { cursor } : {}) };
        const res = SessionPullRequestWatchListResultV1Schema.parse(
          await f.kit.invokeAction('session-pull-request-watch-v1', req, { surface: 'ui' }),
        );
        if (res.kind !== 'ready') throw new Error('Expected ready');
        sessions.push(...res.sessions);
        cursor = res.nextCursor;
      } while (cursor !== null);

      expect(sessions.map(s => s.session.sessionId)).toEqual(['session-a', 'session-b', 'session-c', 'session-d', 'session-e']);
      expect(sessions.map(s => s.bindings.length)).toEqual([PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 + 1, 1, 1, 1, 1]);

      const boundaryProbes = query.mock.calls.filter(
        ([input]) => input.index === CHANNEL_STATE_INDEX_ID.byPullRequestSessionBindingV1 && input.limit === 1,
      );
      const bindingRefetches = query.mock.calls.filter(
        ([input]) => input.index === CHANNEL_STATE_INDEX_ID.byPullRequestSessionBindingV1
          && input.prefix?.[2] !== undefined && input.limit === PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1,
      );
      console.info('PR_WATCH_PAGED_CALL_COST', JSON.stringify({
        boundaryProbes: boundaryProbes.length,
        bindingRefetches: bindingRefetches.length,
      }));

      // Only 1 boundary probe across both pages: for session-a (first session on cursored page 2).
      expect(boundaryProbes).toHaveLength(1);
      expect(boundaryProbes[0]?.[0].prefix?.[2]).toBe('session-a');
      // Only session-a (spilling last session on page 1) refetches its 2-page group; session-b..e reuse page.rows.
      expect(bindingRefetches).toHaveLength(2);
      expect(bindingRefetches.every(([input]) => input.prefix?.[2] === 'session-a')).toBe(true);
    } finally {
      await f.kit.dispose();
    }
  });
});
