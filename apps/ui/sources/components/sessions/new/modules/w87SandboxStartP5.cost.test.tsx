import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { useNewSessionConnectedServiceOptions } from './useNewSessionConnectedServiceOptions';

vi.mock('socket.io-client', async (importOriginal) => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

installDisconnectedServerSocketBoundary();

describe('W87 useNewSessionConnectedServiceOptions O(A+G+M+S) scaling cost contract', () => {
  beforeEach(() => {
    storage.setState({
      profile: {
        ...profileDefaults,
        id: 'acc-w87-scaling',
        connectedAccountsV4: [],
        connectedAccountGroupsV4: [],
        connectedServiceCredentialRevisionsV1: [],
      },
    });
  });

  afterEach(() => {
    standardCleanup();
  });

  it('indexes group members in O(G*M) once instead of scanning group.members per account O(A*S*G*M)', async () => {
    const service = { pluginId: 'happier.openai', localId: 'openai-codex' } as const;
    const serviceKey = 'happier.openai/openai-codex';
    const accountCount = 40;
    const groupCount = 15;
    let memberReads = 0;

    const connectedAccountsV4 = Array.from({ length: accountCount }, (_, i) => ({
      ref: { service, accountId: `acct-${i}` },
      status: 'connected' as const,
      kind: 'oauth' as const,
      accountEmail: `acct-${i}@example.test`,
    }));

    const connectedAccountGroupsV4 = Array.from({ length: groupCount }, (_, g) => {
      const members = Array.from({ length: 10 }, (_, m) => ({
        v: 1 as const,
        connectedAccountId: `acct-${(g + m) % 5}`,
        priority: m,
        enabled: true,
        state: {},
        createdAt: 0,
        updatedAt: 0,
      }));
      const raw = {
        v: 1 as const,
        ref: { service, groupId: `grp-${g}` },
        displayName: `Group ${g}`,
        incarnation: `grp-${g}:1`,
        generation: 1,
        runtimeStateRevision: 1,
        policy: { autoSwitch: true },
        activeConnectedAccountId: 'acct-0',
        state: {},
        createdAt: 0,
        updatedAt: 0,
        members,
      };
      return new Proxy(raw, {
        get(target, prop, receiver) {
          if (prop === 'members') memberReads += 1;
          return Reflect.get(target, prop, receiver);
        },
      });
    });

    const scope = { serverId: 'srv-w87', accountId: 'acc-w87-scaling' };
    storage.setState({
      profileScope: scope,
      profile: {
        ...profileDefaults,
        id: 'acc-w87-scaling',
        connectedAccountsV4: connectedAccountsV4 as unknown as typeof profileDefaults.connectedAccountsV4,
        connectedAccountGroupsV4: connectedAccountGroupsV4 as unknown as typeof profileDefaults.connectedAccountGroupsV4,
        connectedServiceCredentialRevisionsV1: [],
      },
    });

    const selectedTargets = Array.from({ length: groupCount }, (_, g) => ({
      [serviceKey]: { source: 'connected' as const, selection: 'group' as const, groupId: `grp-${g}` },
    }));

    const hook = await renderHook(() =>
      useNewSessionConnectedServiceOptions(
        {
          connectedAccounts: [],
          supportedServiceIds: [serviceKey],
          scope,
          resolveServiceTitle: () => 'OpenAI Codex',
        },
        selectedTargets,
      ),
    );

    expect(hook.getCurrent().profileOptionsByServiceId[serviceKey]?.length).toBeGreaterThan(0);
    expect(memberReads).toBeLessThanOrEqual(groupCount * 6);
  });
});
