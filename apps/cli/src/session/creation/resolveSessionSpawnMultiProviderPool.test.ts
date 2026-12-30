import { describe, expect, it } from 'vitest';
import { resolveSessionSpawnMultiProviderPool, type MultiProviderPoolV1 } from '@happier-dev/protocol/connect/multiProviderPoolV1';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';

describe('pinned pool launch', () => {
  it('refuses an explicitly chosen pool without a route for the authored Agent', () => {
    const authoredAgent = { kind: 'agent', identity: { pluginId: 'test.agent', localId: 'authored' } } as const;
    const mapped = { agentTarget: authoredAgent, modelId: 'mapped' } as const;
    const pool: MultiProviderPoolV1 = { id: 'work', label: 'Work', models: [[mapped]], legs: [
      { group: { service: { pluginId: 'test.provider', localId: 'service' }, groupId: 'group' } },
    ] };
    expect(resolveSessionSpawnMultiProviderPool({
      settings: { multiProviderPoolsV1: [pool], defaultMultiProviderPoolIdV1: pool.id },
      poolId: pool.id, authoredAgent, authoredProviderBinding: false,
    })).toEqual({ kind: 'refused', errorCode: 'multi_provider_pool_selection_incompatible' });
  });

  it('projects only the first eligible leg when the remaining legs are never reached', () => {
    const model = { agentTarget: { kind: 'agent', identity: { pluginId: 'test.agent', localId: 'agent' } }, modelId: 'first' } as const;
    const visited: number[] = [];
    const legs = Array.from({ length: 60 }, (_, index) => ({
      get group() {
        visited.push(index);
        return { service: { pluginId: 'test.provider', localId: 'service' }, groupId: String(index) };
      },
      fallback: model,
    }));
    const pool: MultiProviderPoolV1 = { id: 'work', label: 'Work', legs, models: [] };
    const resolution = resolveSessionSpawnMultiProviderPool({
      settings: { ...accountSettingsParse({}), multiProviderPoolsV1: [pool] }, poolId: pool.id, authoredProviderBinding: false,
    });
    expect(resolution.kind).toBe('pool');
    if (resolution.kind !== 'pool') return;
    for (const route of resolution.routes) {
      expect(route.pin.activeLegIndex).toBe(0);
      break;
    }
    expect(visited).toEqual([0]);
  });

  it('keeps the protected origin order after the receiving Account settings delete the pool', () => {
    const model = { agentTarget: { kind: 'agent', identity: { pluginId: 'test.agent', localId: 'agent' } }, modelId: 'model' } as const;
    const poolSnapshot: MultiProviderPoolV1 = { id: 'work', label: 'Work', models: [],
      legs: ['first', 'second', 'third'].map(groupId => ({
        group: { service: { pluginId: 'test.provider', localId: 'service' }, groupId }, fallback: model,
      })) };
    const resolution = resolveSessionSpawnMultiProviderPool({
      settings: accountSettingsParse({}), poolSnapshot, poolId: poolSnapshot.id, authoredProviderBinding: false,
    });
    expect(resolution.kind === 'pool' ? Array.from(resolution.routes, route => route.groupId) : resolution)
      .toEqual(['first', 'second', 'third']);
  });
});
