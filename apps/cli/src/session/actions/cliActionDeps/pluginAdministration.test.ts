import { describe, expect, it } from 'vitest';
import { createPluginInstallationReviewFixture } from '@happier-dev/protocol/testing/pluginInstallationReviewFixture';
import type { PluginChangePendingReviewResult } from '@happier-dev/protocol/marketplace/internal';
import type { DaemonPluginChangeService } from '@/plugins/daemon/changeService';
import { createCliPluginAdministrationActionDeps } from './pluginAdministration';

describe('in-daemon plugin Action decisions', () => {
  it('passes the caller cancellation signal to the retained daemon decision', async () => {
    const caller = new AbortController();
    const review = { kind: 'reviewRequired', reviewKind: 'installation', pendingChangeId: 'pending',
      reason: 'firstInstall', currentVersion: null, authorityExpansion: [],
      review: createPluginInstallationReviewFixture() } satisfies PluginChangePendingReviewResult;
    let received: AbortSignal | undefined;
    // The installed daemon service is the process boundary. The Action adapter
    // and user decision orchestration both run unchanged.
    const service: DaemonPluginChangeService = {
      requestPluginChange: async () => review,
      statusPluginChange: async () => review,
      decidePluginChange: async (_decision, signal) => {
        received = signal;
        return { kind: 'committed', pluginId: 'acme.example', desiredGeneration: 'next',
          appliedGeneration: 'next', pendingSurfaces: [] };
      },
      listPendingPluginChanges: async () => ({ changes: [] }),
      shutdown: async () => {},
    };
    const deps = createCliPluginAdministrationActionDeps({ pluginChangeService: service }, {
      approvalsStore: null, notSupported: () => { throw new Error('not_supported'); },
      readRecord: value => typeof value === 'object' && value !== null ? { ...value } : {},
      resolveCurrentSessionValue: async () => null,
    });
    const result = await deps.pluginsDevLoopAction!({ actionId: 'plugins.install', input: {}, context: {
      surface: 'cli', signal: caller.signal, approvedActionReplay: { pluginInstallReview: review },
    } });
    expect(result).toMatchObject({ ok: true, outcome: 'applied' });
    expect(received).toBe(caller.signal);
  });
});
