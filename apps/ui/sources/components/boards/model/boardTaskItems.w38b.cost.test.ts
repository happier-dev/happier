import { describe, expect, it } from 'vitest';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { PluginContributesV2Schema } from '@happier-dev/protocol/plugins/contributions/v2';
import { createPluginUiClientExecutableRegistrationIndex } from '@/components/plugins/reactNative/clientExecutableContributions';
import { createWorkItemsAccountFixture } from '@/dev/testkit/fixtures/workItemsPlugin';
import { readBoardTaskItems } from './boardTaskItems';

describe('readBoardTaskItems cost contract (W38-B)', () => {
  it('reconciles explicit refs, discovered linked items, and linked sessions in O(N) instead of O(N^2)', async () => {
    const pluginId = 'com.acme.tasks.w38b';
    const client = { artifactId: 'tasks', exportName: 'activate' };
    const plugin = definePlugin({
      id: pluginId,
      version: '1.0.0',
      workItems: { 'work-items': { client, platforms: ['web'] } },
    });
    const contributes = PluginContributesV2Schema.parse(plugin.manifest.contributes);
    const executionOrigin = {
      serverIdentityId: 'srv_server1',
      materializationRef: { pluginId, machineId: 'machine', materializationId: 'materialization' },
    };
    const controller = new AbortController();
    const index = createPluginUiClientExecutableRegistrationIndex();
    const account = createWorkItemsAccountFixture('home', controller.signal);
    const scope = index.createScope({
      pluginId,
      contributes,
      target: { ...client, platform: 'web' },
      executionOrigin,
      occurrenceId: 'current',
      pluginVersion: '1.0.0',
      authority: { serverId: 'home', machineId: 'machine' },
      accountLifetime: account.accountLifetime,
      lifecycle: { signal: controller.signal, isCurrent: () => !controller.signal.aborted },
    });

    const itemCount = 300;
    const sessionCount = 200;
    const rawLinkedIds = Array.from({ length: itemCount }, (_, i) => `task-${i}`);
    const sessions = Array.from({ length: sessionCount }, (_, i) => ({ serverId: 'home', sessionId: `session-${i}` }));
    const lastSessionId = `session-${sessionCount - 1}`;
    const explicitRefs = rawLinkedIds.slice(0, 200).map((id) => ({
      kind: 'task' as const,
      pluginId,
      qualifiedId: { serverId: 'home', id },
    }));

    scope.api.workItems.register('work-items', {
      findLinked: async () => ({ itemIds: [...rawLinkedIds], complete: true }),
      resolve: async ({ itemIds }) =>
        Object.fromEntries(
          itemIds.map((id) => [
            id,
            {
              title: `Title ${id}`,
              category: 'started' as const,
              linkedSessions: [{ serverId: 'home', sessionId: lastSessionId }],
            },
          ]),
        ),
    });
    scope.commit();

    const source = {
      id: `${pluginId}/work-items`,
      pluginId,
      pluginVersion: '1.0.0',
      occurrenceId: 'current',
      definition: contributes.workItems[0]!,
      executionOrigin,
    };

    let largeIncludesIterations = 0;
    let largeFilterOnSelected = 0;
    const origIncludes = Array.prototype.includes;
    const origFilter = Array.prototype.filter;

    Array.prototype.includes = function (this: unknown[], search: unknown, fromIndex?: number) {
      if (this.length >= 200) {
        largeIncludesIterations += this.length;
      }
      return origIncludes.call(this, search, fromIndex);
    };
    Array.prototype.filter = function (this: unknown[], predicate: any, thisArg?: any) {
      if (this.length >= 200 && (this[0] as { kind?: unknown } | undefined)?.kind === 'task') {
        largeFilterOnSelected += this.length;
      }
      return origFilter.call(this, predicate, thisArg);
    };

    try {
      const result = await readBoardTaskItems({
        serverId: 'home',
        refs: explicitRefs,
        sessions,
        sources: [source],
        platform: 'web',
        reader: index,
        signal: controller.signal,
      });

      expect(result.complete).toBe(true);
      expect(result.linkedRefs).toHaveLength(itemCount);
      expect(result.refs).toHaveLength(itemCount);
      expect(result.items.size).toBe(itemCount);

      // On HEAD: linked.includes (90,000) + sessionIds.includes (60,000) = 150,000; selected.filter (60,000+).
      // After O(N) indexing: largeIncludesIterations === 0, largeFilterOnSelected <= 1,000.
      expect(largeIncludesIterations).toBe(0);
      expect(largeFilterOnSelected).toBeLessThanOrEqual(1_000);
    } finally {
      Array.prototype.includes = origIncludes;
      Array.prototype.filter = origFilter;
      controller.abort();
      await scope.unwind();
    }
  });
});
