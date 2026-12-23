import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { SessionProviderBindingMetadataV1 } from '@happier-dev/protocol';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { expect, it, vi } from 'vitest';

import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import type { TrackedSession } from '../types';

const connectionId = ProviderConnectionIdSchema.parse('pc_local');

const binding = (modelId: string): SessionProviderBindingMetadataV1 => ({
  v: 1, connectionId, contributionKey: 'plugin.local/local', connectionRevision: 1,
  model: { id: modelId, name: modelId }, protocol: 'openai-chat', materialization: 'engineConfig',
  adapterBindingKey: 'local', compatibilityFingerprint: 'compatibility-v1', bindingSecurityFingerprint: 'security-v1',
  displaySnapshot: { providerName: 'Local', connectionName: 'Local', connectionRole: 'named', connectionDisplayNameMode: 'custom' },
});

it('restarts a daemon on the model the runner runs, whichever order replacements close in', async () => {
  const home = await mkdtemp(join(tmpdir(), 'happier-running-model-'));
  vi.stubEnv('HAPPIER_HOME_DIR', home);
  vi.resetModules();
  try {
    const { recordRunningModelBinding } = await import('./runningModelBinding');
    const { resolveSessionRuntimeSnapshot } = await import('../sessions/runtimeSnapshot/resolveSessionRuntimeSnapshot');
    const { readSessionMarker, writeSessionMarker } = await import('../sessionRegistry');
    const { buildSessionRunnerRespawnDescriptorV1FromSpawnOptions, buildSpawnSessionOptionsFromRespawnDescriptorV1 } =
      await import('../processSupervision/sessionRunnerRespawnDescriptor');
    const agentTargetKey = 'agent:happier.agent.opencode/opencode';
    const launch: NonNullable<TrackedSession['spawnOptions']> = {
      directory: home, backendTarget: { kind: 'backend', backendId: 'opencode', sourceKind: 'built_in' },
      modelSelection: { v: 1, updatedAt: 1, ref: { agentTargetKey, providerConnectionId: null, modelId: 'own-model' } },
    };
    const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(4242), pid: 4242,
      startedBy: 'daemon', happySessionId: 'session-1', spawnOptions: launch };
    const respawn = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(launch)!;
    await writeSessionMarker({ trackingKey: tracked.trackingKey, pid: 4242, happySessionId: 'session-1', startedBy: 'daemon',
      processStartTimeMs: 10, respawn });
    const initial = (await readSessionMarker(tracked.trackingKey))!.respawn;
    const reattachedModel = async () => {
      const options = buildSpawnSessionOptionsFromRespawnDescriptorV1((await readSessionMarker(tracked.trackingKey))!.respawn!);
      return [options?.modelSelection?.ref.modelId, options?.providerBindingMetadataV1?.model?.id];
    };
    const record = (modelId: string) => recordRunningModelBinding(tracked,
      { agentTargetKey, providerConnectionId: connectionId, modelId }, binding(modelId));

    const closeFirst = await record('first');
    expect(await reattachedModel()).toEqual(['first', 'first']);
    // A next model that fails to open closes before the running one.
    const closeFailed = await record('failed');
    await closeFailed();
    expect(await reattachedModel()).toEqual(['first', 'first']);
    // A next model that opens is recorded before the replaced one closes.
    const closeSecond = await record('second');
    await closeFirst();
    expect(await reattachedModel()).toEqual(['second', 'second']);
    // Picked while 'second' was still opening: a restart takes this newer choice, not the running model.
    const restarted = resolveSessionRuntimeSnapshot({ incomingOptions: tracked.spawnOptions!,
      trackedSpawnOptions: tracked.spawnOptions,
      persistedMetadata: { modelOverrideV1: { v: 1, modelId: 'picked-last', updatedAt: 2 } } });
    expect(restarted.snapshot.modelSelection?.value?.modelId).toBe('picked-last');
    await closeSecond();
    expect((await readSessionMarker(tracked.trackingKey))!.respawn).toEqual(initial);
    expect(tracked.spawnOptions).toEqual(launch);
  } finally {
    vi.unstubAllEnvs();
    vi.resetModules();
    await rm(home, { recursive: true, force: true });
  }
});
