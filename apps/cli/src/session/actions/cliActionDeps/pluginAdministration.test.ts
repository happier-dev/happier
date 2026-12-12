import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createPluginInstallationReviewFixture } from '@happier-dev/protocol/testing/pluginInstallationReviewFixture';
import type { PluginChangePendingReviewResult } from '@happier-dev/protocol/marketplace/internal';
import type { DaemonPluginChangeService } from '@/plugins/daemon/changeService';
import { createPluginRegistryStateStore } from '@/plugins/store/registry/currentState';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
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

  it('runs an approved local dry-run without installing or settling a candidate', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-plugin-install-dry-run-'));
    try {
      const happyHomeDir = join(root, 'home');
      const path = join(root, 'source');
      const manifestDirectory = join(path, '.happier-plugin');
      const pluginId = 'acme.replayed-preview';
      await mkdir(manifestDirectory, { recursive: true });
      await writeFile(join(manifestDirectory, 'plugin.json'), JSON.stringify(createPluginManifestV2Fixture({
        id: pluginId, entrypoints: undefined, engines: undefined,
      })));
      const deps = createCliPluginAdministrationActionDeps({ happyHomeDir }, {
        approvalsStore: null, notSupported: () => { throw new Error('not_supported'); },
        readRecord: value => typeof value === 'object' && value !== null ? { ...value } : {},
        resolveCurrentSessionValue: async () => null,
      });
      const actionId = 'plugins.install';
      const input = { kind: 'path', path, dryRun: true };
      const invoke = (dryRun: boolean, approved: boolean) => deps.pluginsDevLoopAction!({
        actionId, input: { ...input, dryRun }, context: { surface: 'cli',
          ...(approved ? { presentUserApproval: { actionId, artifactId: 'approved-install',
            requestId: 'own-request', inputDigest: 'own-input-digest' } } : {}),
        },
      });
      const preview = await invoke(true, false);
      expect(preview, JSON.stringify(preview)).toMatchObject({ ok: true, plugin: { pluginId } });
      await expect(invoke(false, true)).resolves.toMatchObject({ ok: false, errorCode: 'approval_context_unavailable' });
      const replayed = await invoke(true, true);
      expect(replayed, JSON.stringify(replayed)).toMatchObject({ ok: true, plugin: { pluginId } });
      expect((await createPluginRegistryStateStore({ happyHomeDir }).read()).plugins[pluginId]).toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
