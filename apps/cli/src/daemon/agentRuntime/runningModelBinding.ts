import type { SessionProviderBindingMetadataV1 } from '@happier-dev/protocol';
import type { ProviderConnectionId } from '@happier-dev/protocol/providers/ids';
import { sessionModelSelectionV2TeamBindingIntent, type ConnectedAccountSessionModelRefV2, type SessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import { qualifiedPurposeKey } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import { findAssignedProviderModelCredentialBinding, replaceProviderModelCredentialBinding } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';

import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import type { SessionModelTransitionProviderTargetAuthorization } from '@/providers/sessions/authorizeSessionModelTransitionTarget';

import { usesConnectedAccountModel } from '../processSupervision/sparedHeldAgents';
import { updateSessionMarkerModelBinding } from '../sessionRegistry';
import type { TrackedSession } from '../types';
import { projectScopedSessionRequesterProvider } from '../spawn/scopedSessionRequesterProvider';

export type AdmittedSessionProviderDelivery = NonNullable<TrackedSession['lentProvider']>;

type ModelBinding = Pick<SpawnSessionOptions,
  'modelSelection' | 'providerBindingMetadataV1' | 'connectedAccountProviderAdmissionV1'>;

type RunningReplacement = { binding: ModelBinding; delivery?: AdmittedSessionProviderDelivery };
const running = new WeakMap<TrackedSession, { launch: ModelBinding; replacements: RunningReplacement[] }>();
const changedToConnectedAccount = new WeakSet<TrackedSession>();

/** The Session's start opened a gateway of this computer, whose model it leaves by a full start. One opened by a change while running is left warm. */
export const startedOnManagedModel = (tracked: TrackedSession): boolean => !changedToConnectedAccount.has(tracked)
  && (usesConnectedAccountModel(tracked)
    || tracked.spawnOptions?.providerBindingMetadataV1?.runtimeBindingBasis?.deployment.kind === 'managedLocal');

/**
 * Records the Provider binding a live runner replaced its Agent with, so later checks of the
 * running model compare against it. Release returns to the newest open replacement, or the launch:
 * a runner prepares the next one before it closes the one it replaces, and keeps the old one when the next fails.
 * A model of a connected account has no Provider metadata; its address belongs to this daemon.
 */
export async function recordRunningModelBinding(
  tracked: TrackedSession,
  selection: SessionModelTransitionProviderTargetAuthorization['selection'] | ConnectedAccountSessionModelRefV2,
  providerBindingMetadataV1?: SessionProviderBindingMetadataV1,
  delivery?: AdmittedSessionProviderDelivery,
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
  if ('source' in selection) changedToConnectedAccount.add(tracked);
  // Not a new choice: it keeps the launch time, so a restart still prefers whatever was picked since.
  const updatedAt = custody.launch.modelSelection?.updatedAt ?? 0;
  const binding: ModelBinding = {
    modelSelection: 'source' in selection ? { v: 2, updatedAt, ref: selection } : { v: 1, updatedAt, ref: selection },
    providerBindingMetadataV1,
    connectedAccountProviderAdmissionV1: undefined,
  };
  const replacement: RunningReplacement = { binding, delivery };
  const apply = async () => {
    if (!tracked.spawnOptions) return;
    const latest = custody.replacements.at(-1);
    tracked.spawnOptions = { ...tracked.spawnOptions, ...(latest?.binding ?? custody.launch) };
    if (custody.replacements.length === 0) running.delete(tracked);
    // A prepared guest key and model become a durable pair only once the successor opens.
    if (tracked.happySessionId && (!latest?.delivery || latest.binding === custody.launch)) {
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
    | Readonly<{ own: Readonly<{ providerConnectionId: ProviderConnectionId | null; modelId: string | null }> }>
    | Readonly<{ connectedAccount: Readonly<{ purpose: ConnectedAccountSessionModelRefV2['purpose']; modelId: string }> }>,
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

  let launch: ModelBinding;
  let delivery: AdmittedSessionProviderDelivery | undefined;
  let sharedModelPick: ReturnType<typeof sessionModelSelectionV2TeamBindingIntent> | null = null;
  const withoutProvider = { providerBindingMetadataV1: undefined, connectedAccountProviderAdmissionV1: undefined };
  if ('shared' in opened) {
    // The start names it already, with what the person picked for it.
    if (launchedResourceId === opened.shared.resourceId) return;
    const modelSelection = { v: 2 as const, updatedAt, ref: opened.shared };
    launch = { ...withoutProvider, modelSelection };
    sharedModelPick = sessionModelSelectionV2TeamBindingIntent(modelSelection);
  } else if ('connectedAccount' in opened) {
    const { purpose, modelId } = opened.connectedAccount;
    const replacement = custody?.replacements.filter(({ binding: { modelSelection } }) => modelSelection?.v === 2
      && modelSelection.ref.source === 'connected_account' && modelSelection.ref.modelId === modelId
      && qualifiedPurposeKey(modelSelection.ref.purpose) === qualifiedPurposeKey(purpose)).at(-1);
    if (!replacement) return;
    launch = replacement.binding;
  } else if (opened.own.providerConnectionId) {
    const { providerConnectionId, modelId } = opened.own;
    const replacement = custody?.replacements.findLast(({ binding: { providerBindingMetadataV1: metadata } }) =>
      metadata?.connectionId === providerConnectionId && metadata.model?.id === modelId);
    if (!replacement) return;
    launch = replacement.binding;
    delivery = replacement.delivery;
  } else {
    const { modelId } = opened.own;
    if (modelId === null && !launchedResourceId) return;
    const agentTargetKey = launchedRef?.agentTargetKey ?? pick?.providerModelSelection?.agentTargetKey;
    launch = { ...withoutProvider,
      modelSelection: agentTargetKey && modelId !== null ? { v: 1, updatedAt, ref: { agentTargetKey, providerConnectionId: null, modelId } } : undefined };
  }
  if (custody) custody.launch = launch;
  tracked.spawnOptions = { ...spawnOptions, ...launch, ...custody?.replacements.at(-1)?.binding,
    teamCredentialBindings: spawnOptions.teamCredentialBindings || sharedModelPick
      ? replaceProviderModelCredentialBinding(spawnOptions.teamCredentialBindings, sharedModelPick) : undefined };
  const requester = tracked.scopedSessionRequester;
  const provider = delivery && { catalog: delivery.catalog, machineId: delivery.machineId, revision: delivery.revision };
  if (delivery && provider && requester) {
    tracked.lentProvider = delivery;
    tracked.scopedSessionRequester = projectScopedSessionRequesterProvider(requester, provider);
  }
  await updateSessionMarkerModelBinding({ trackingKey: tracked.trackingKey, sessionId: happySessionId,
    spawnOptions: provider ? { ...tracked.spawnOptions, ...launch } : tracked.spawnOptions, sharedModelPick, provider });
}
