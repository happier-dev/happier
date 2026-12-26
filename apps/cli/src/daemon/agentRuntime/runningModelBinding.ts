import type { SessionProviderBindingMetadataV1 } from '@happier-dev/protocol';

import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import type { SessionModelTransitionProviderTargetAuthorization } from '@/providers/sessions/authorizeSessionModelTransitionTarget';

import { updateSessionMarkerModelBinding } from '../sessionRegistry';
import type { TrackedSession } from '../types';

type ModelBinding = Pick<SpawnSessionOptions,
  'modelSelection' | 'providerBindingMetadataV1' | 'connectedAccountProviderAdmissionV1'>;

const running = new WeakMap<TrackedSession, { launch: ModelBinding; replacements: ModelBinding[] }>();

/**
 * Records the Provider binding a live runner replaced its Agent with, so later checks of the
 * running model compare against it. Release returns to the newest open replacement, or the launch:
 * a runner prepares the next one before it closes the one it replaces, and keeps the old one when the next fails.
 */
export async function recordRunningModelBinding(
  tracked: TrackedSession,
  selection: SessionModelTransitionProviderTargetAuthorization['selection'],
  providerBindingMetadataV1: SessionProviderBindingMetadataV1,
): Promise<() => Promise<void>> {
  const custody = running.get(tracked) ?? {
    launch: {
      modelSelection: tracked.spawnOptions?.modelSelection,
      providerBindingMetadataV1: tracked.spawnOptions?.providerBindingMetadataV1,
      connectedAccountProviderAdmissionV1: tracked.spawnOptions?.connectedAccountProviderAdmissionV1,
    },
    replacements: [],
  };
  running.set(tracked, custody);
  const replacement: ModelBinding = {
    // Not a new choice: it keeps the launch time, so a restart still prefers whatever was picked since.
    modelSelection: { v: 1, updatedAt: custody.launch.modelSelection?.updatedAt ?? 0, ref: selection },
    providerBindingMetadataV1,
    connectedAccountProviderAdmissionV1: undefined,
  };
  const apply = async () => {
    if (!tracked.spawnOptions) return;
    tracked.spawnOptions = { ...tracked.spawnOptions, ...(custody.replacements.at(-1) ?? custody.launch) };
    if (custody.replacements.length === 0) running.delete(tracked);
    if (tracked.happySessionId) {
      await updateSessionMarkerModelBinding({ trackingKey: tracked.trackingKey,
        sessionId: tracked.happySessionId, spawnOptions: tracked.spawnOptions });
    }
  };
  const release = async () => {
    custody.replacements = custody.replacements.filter(entry => entry !== replacement);
    await apply();
  };
  custody.replacements.push(replacement);
  try {
    await apply();
  } catch (error) {
    await release().catch(() => {});
    throw error;
  }
  return release;
}
