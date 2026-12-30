import type { SessionProviderBindingMetadataV1 } from '@happier-dev/protocol';
import type { ProviderConnectionId } from '@happier-dev/protocol/providers/ids';
import { sessionModelSelectionV2TeamBindingIntent, type SessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import { findAssignedProviderModelCredentialBinding, replaceProviderModelCredentialBinding } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';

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

export type SharedSessionModelRef = Extract<SessionModelRef, { source: 'team_resource' }>;

/**
 * The Agent opened on this model, so it takes the place of the launch: the shared model or Provider the
 * Session was started on no longer decides about its next start, also once an open replacement closes.
 */
export async function keepOpenedModel(
  tracked: TrackedSession,
  opened: Readonly<{ shared: SharedSessionModelRef }>
    /** Without a model ID the Agent uses its default. */
    | Readonly<{ own: Readonly<{ providerConnectionId: ProviderConnectionId | null; modelId: string | null }> }>,
): Promise<void> {
  const { spawnOptions, happySessionId } = tracked;
  if (!spawnOptions || !happySessionId) return;
  const custody = running.get(tracked);
  const launched = custody ? custody.launch.modelSelection : spawnOptions.modelSelection;
  const launchedRef = launched?.ref;
  const pick = findAssignedProviderModelCredentialBinding(spawnOptions.teamCredentialBindings);
  const launchedResourceId = launchedRef && 'source' in launchedRef && launchedRef.source === 'team_resource'
    ? launchedRef.resourceId : pick?.resourceId;
  const updatedAt = launched?.updatedAt ?? 0;

  let launch: ModelBinding & Pick<SpawnSessionOptions, 'modelId' | 'modelUpdatedAt'>;
  let sharedModelPick: ReturnType<typeof sessionModelSelectionV2TeamBindingIntent> | null = null;
  const withoutProvider = { providerBindingMetadataV1: undefined, connectedAccountProviderAdmissionV1: undefined };
  if ('shared' in opened) {
    // The start names it already, with what the person picked for it.
    if (launchedResourceId === opened.shared.resourceId) return;
    const modelSelection = { v: 2 as const, updatedAt, ref: opened.shared };
    launch = { ...withoutProvider, modelSelection, modelId: undefined, modelUpdatedAt: undefined };
    sharedModelPick = sessionModelSelectionV2TeamBindingIntent(modelSelection);
  } else if (opened.own.providerConnectionId) {
    const { providerConnectionId, modelId } = opened.own;
    const replacement = custody?.replacements.find(({ providerBindingMetadataV1: metadata }) =>
      metadata?.connectionId === providerConnectionId && metadata.model?.id === modelId);
    if (!replacement) return;
    launch = replacement;
  } else {
    const { modelId } = opened.own;
    if (modelId === null && !launchedResourceId) return;
    const agentTargetKey = launchedRef?.agentTargetKey ?? pick?.providerModelSelection?.agentTargetKey;
    launch = { ...withoutProvider, modelId: modelId ?? undefined, modelUpdatedAt: modelId === null ? undefined : updatedAt,
      modelSelection: agentTargetKey && modelId !== null ? { v: 1, updatedAt, ref: { agentTargetKey, providerConnectionId: null, modelId } } : undefined };
  }
  if (custody) custody.launch = launch;
  tracked.spawnOptions = { ...spawnOptions, ...launch, ...custody?.replacements.at(-1),
    teamCredentialBindings: spawnOptions.teamCredentialBindings || sharedModelPick
      ? replaceProviderModelCredentialBinding(spawnOptions.teamCredentialBindings, sharedModelPick) : undefined };
  await updateSessionMarkerModelBinding({ trackingKey: tracked.trackingKey, sessionId: happySessionId,
    spawnOptions: tracked.spawnOptions, sharedModelPick });
}
