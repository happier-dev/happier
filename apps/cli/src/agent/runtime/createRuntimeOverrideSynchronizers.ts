import type { Metadata, PermissionMode } from '@/api/types';
import type { AgentSessionModelsSource } from '@happier-dev/plugin-sdk/agents/runtime';
import { randomUUID } from 'node:crypto';
import type { ACPProvider } from '@/api/session/sessionMessageTypes';
import { commitRequiredRuntimeTranscriptMessage, type RuntimeTranscriptProjectionSession } from './session/transcripts/projectRuntimeTranscriptEvent';
import type { ProviderBoundModelRef, SessionModelTransitionResultV1 } from '@happier-dev/protocol';
import {
  isRuntimeConfigUpdateOutcomeApplied,
  type RuntimeConfigUpdateOutcomeV1,
} from '@happier-dev/agents/runtime/session/runtimeConfigUpdateOutcome';
import { normalizeBundledAgentRoutingId } from '@happier-dev/agents/runtime/identity/routing';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import { getAgentSessionModeDescriptor } from '@happier-dev/agents/sessionModes';
import { readAcpSessionModeIntentFromMetadata } from '@happier-dev/agents/session/state/metadataReaders';

import { projectRuntimeIssueForServer } from '@/api/session/client/transport/mutations/projectRuntimeIssueForServer';
import { classifyPrimarySessionRuntimeIssue } from './session/errors/classifyPrimarySessionRuntimeIssue';
import { createSessionConfigOptionOverrideSynchronizer } from './sessionConfigOptionOverrideSync';
import { createSessionModeOverrideSynchronizer } from './sessionModeOverrideSync';
import { createModelTransitionMetadataObserver } from './modelTransitionMetadataObserver';
import { resolvePermissionIntentFromMetadataSnapshot, type AdmittedPermissionModeMetadata } from './permissions/modeFromMetadata';
import type { RuntimeTurnOperations } from '@happier-dev/agent-session-host/runtimeTurnOperations';
import { createCapabilitySelectionSynchronizer, type CapabilitySelectionSynchronizerInput } from './capabilitySelectionSynchronizer';

export type RuntimeOverrideTarget = Readonly<{
  setSessionMode: (modeId: string) => Promise<RuntimeConfigUpdateOutcomeV1 | void>;
  clearSessionMode?: () => Promise<RuntimeConfigUpdateOutcomeV1 | void>;
  setSessionConfigOption: (
    configId: string,
    valueId: string | number | boolean | null,
  ) => Promise<RuntimeConfigUpdateOutcomeV1 | void>;
  setSessionModelSelection: (selection: ProviderBoundModelRef) => Promise<void>;
  setPermissionMode?: (permissionMode: PermissionMode, modeId?: null) => Promise<RuntimeConfigUpdateOutcomeV1 | void>;
}>;

export type RuntimeOverrideSynchronizers = Readonly<{
  dispose?: () => Promise<void>;
  syncFromMetadata: (permissionModeIntent?: AdmittedPermissionModeMetadata | null) => void;
  flushPendingAfterStart: () => Promise<void>;
  flushAfterSettledTurn?: (turnId?: string) => Promise<void>;
}>;

/** The host loop's single adapter from runtime operations to metadata overrides. */
export function createRuntimeOverrideTarget(params: Readonly<{
  runtime: Pick<RuntimeTurnOperations, 'updateSessionRuntimeConfig'>;
  transitionModelSelection: (
    selection: ProviderBoundModelRef,
    source: 'metadata',
  ) => Promise<SessionModelTransitionResultV1>;
}>): RuntimeOverrideTarget {
  return {
    setSessionMode: async (modeId) => {
      return await params.runtime.updateSessionRuntimeConfig({ modeId });
    },
    clearSessionMode: async () => await params.runtime.updateSessionRuntimeConfig({ modeId: null }),
    setSessionModelSelection: async (selection) => {
      const result = await params.transitionModelSelection(selection, 'metadata');
      if (!result.ok) {
        throw Object.assign(new Error(result.reason ?? `Session model transition failed: ${result.status}`),
          result.failureCause ? { details: { failureCause: result.failureCause } } : {});
      }
    },
    setPermissionMode: async (permissionMode, modeId) => {
      return await params.runtime.updateSessionRuntimeConfig({ permissionMode, ...(modeId === null ? { modeId } : {}) });
    },
    setSessionConfigOption: async (configId, value) => {
      return await params.runtime.updateSessionRuntimeConfig({ configOption: { id: configId, value } });
    },
  };
}

function createPermissionModeOverrideSynchronizer(params: Readonly<{
  session: { getMetadataSnapshot: () => Metadata | null };
  readConfigurationMetadata: () => Metadata | null;
  hasPendingModeClearAt: (updatedAt: number) => boolean;
  runtime: Pick<RuntimeOverrideTarget, 'setPermissionMode'>;
  isStarted: () => boolean;
  onPermissionModeApplied?: (permissionMode: PermissionMode) => void;
}>): RuntimeOverrideSynchronizers & {
  hasPendingPermissionAt: (updatedAt: number) => boolean;
  applyWithModeClear: (clearMode: () => Promise<RuntimeConfigUpdateOutcomeV1 | void>) => Promise<RuntimeConfigUpdateOutcomeV1 | void>;
} {
  let lastAppliedUpdatedAt = 0;
  let pending: { permissionMode: PermissionMode; updatedAt: number } | null = null;
  let applyingPromise: Promise<RuntimeConfigUpdateOutcomeV1 | void> | null = null;

  const applyPendingIfPossible = (
    clearMode?: () => Promise<RuntimeConfigUpdateOutcomeV1 | void>,
  ): Promise<RuntimeConfigUpdateOutcomeV1 | void> => {
    if (applyingPromise) {
      return clearMode ? applyingPromise.then(() => applyPendingIfPossible(clearMode)) : applyingPromise;
    }
    if (!params.isStarted()) return Promise.resolve();
    if (!pending || !params.runtime.setPermissionMode) return clearMode?.() ?? Promise.resolve();

    const next = pending;
    if (next.updatedAt <= lastAppliedUpdatedAt) {
      pending = null;
      return clearMode?.() ?? Promise.resolve();
    }

    const metadata = params.readConfigurationMetadata();
    const mode = metadata && readAcpSessionModeIntentFromMetadata(metadata);
    // A native approval can save both intents together. A later choice carries the clear while it is pending.
    const clearsMode = mode?.modeId === null && (
      mode.updatedAt === next.updatedAt
      || (mode.updatedAt < next.updatedAt && params.hasPendingModeClearAt(mode.updatedAt))
    );
    const update = clearMode || clearsMode
      ? params.runtime.setPermissionMode(next.permissionMode, null)
      : params.runtime.setPermissionMode(next.permissionMode);
    applyingPromise = update.then((outcome) => {
        if (isRuntimeConfigUpdateOutcomeApplied(outcome)) {
          // A runtime that reports nothing takes a new mode only by reopening, which the prompt loop decides.
          if (outcome) params.onPermissionModeApplied?.(next.permissionMode);
          lastAppliedUpdatedAt = next.updatedAt;
          if (pending && pending.updatedAt <= lastAppliedUpdatedAt) pending = null;
        }
        return outcome;
      })
      .catch((error: unknown) => {
        if (clearMode) throw error;
        // Best-effort only. Keep the candidate pending so a later sync or flush can retry it.
      })
      .finally(() => {
        applyingPromise = null;
        if (pending && pending.updatedAt > next.updatedAt && params.isStarted()) {
          void applyPendingIfPossible();
        }
      });

    return applyingPromise;
  };

  const syncFromMetadata = (next = resolvePermissionIntentFromMetadataSnapshot({
      metadata: params.session.getMetadataSnapshot(),
    })): void => {
    if (!next) return;
    if (next.updatedAt <= lastAppliedUpdatedAt) return;

    pending = { permissionMode: next.intent, updatedAt: next.updatedAt };
  };

  const flushPendingAfterStart = async (): Promise<void> => {
    if (!pending) return;
    if (!params.isStarted()) return;
    await applyPendingIfPossible();
  };

  return {
    syncFromMetadata,
    flushPendingAfterStart,
    hasPendingPermissionAt: updatedAt => params.runtime.setPermissionMode !== undefined && pending?.updatedAt === updatedAt,
    applyWithModeClear: applyPendingIfPossible,
  };
}

export function createRuntimeOverrideSynchronizers(params: Readonly<{
  agentTargetKey: string;
  session: {
    getMetadataSnapshot: () => Metadata | null;
    updateMetadataAsCurrentPublisher?: (update: (metadata: Metadata) => Metadata) => Promise<unknown>;
  };
  /** Where the chosen Mode and options are read; the Session's metadata by default. */
  readConfigurationMetadata?: () => Metadata | null;
  runtime: RuntimeOverrideTarget;
  isStarted: () => boolean;
  /** Tells the prompt loop which mode the running Agent now has. */
  onPermissionModeApplied?: (permissionMode: PermissionMode) => void;
  hasActiveTurn?: () => boolean;
  capabilitySelection?: CapabilitySelectionSynchronizerInput;
  models?: Pick<AgentSessionModelsSource, 'read'>;
  configOptionRejectionTranscript?: Readonly<{ session: RuntimeTranscriptProjectionSession; provider: ACPProvider }>;
}>): RuntimeOverrideSynchronizers {
  const capabilitySync = params.capabilitySelection ? createCapabilitySelectionSynchronizer(params.capabilitySelection) : null;
  const configurationSession = {
    getMetadataSnapshot: params.readConfigurationMetadata ?? (() => params.session.getMetadataSnapshot()),
    updateMetadataAsCurrentPublisher: params.session.updateMetadataAsCurrentPublisher?.bind(params.session),
  };
  const permissionModeSync = createPermissionModeOverrideSynchronizer({
    session: params.session,
    readConfigurationMetadata: configurationSession.getMetadataSnapshot,
    hasPendingModeClearAt: updatedAt => modeSync.hasPendingClearAt(updatedAt),
    runtime: params.runtime,
    isStarted: params.isStarted,
    onPermissionModeApplied: params.onPermissionModeApplied,
  });
  const modeSync = createSessionModeOverrideSynchronizer({
    session: configurationSession,
    runtime: params.runtime,
    isStarted: params.isStarted,
    applyModeClear: (updatedAt, previousModeId) => {
      const agentId = resolveAgentIdFromSessionMetadata(configurationSession.getMetadataSnapshot());
      if (!agentId) return undefined;
      const descriptor = getAgentSessionModeDescriptor(normalizeBundledAgentRoutingId(agentId));
      const clearSessionMode = params.runtime.clearSessionMode?.bind(params.runtime);
      if (descriptor?.runtimeSwitch === 'acp-setSessionMode' && clearSessionMode) {
        // The ACP session owns the mapping from the saved permission to a native mode.
        return permissionModeSync.applyWithModeClear(clearSessionMode).then(outcome => {
          // ACP providers with neither a mapping nor a workflow default own their native mode.
          if (outcome?.status === 'unsupported' && outcome.diagnostic?.code === 'acp_configuration_clear_unsupported') return;
          return outcome;
        });
      }
      // The permission synchronizer sends a clear saved with the same permission stamp.
      if (descriptor?.runtimeSwitch === 'provider-native' && !permissionModeSync.hasPendingPermissionAt(updatedAt)) {
        if (previousModeId !== descriptor.planModeId) return params.runtime.setSessionMode('default');
        // Claude applies the approval response while the turn is still running.
        // Clear Plan after that response so the runtime reapplies its current permission.
        if (params.hasActiveTurn?.()) return false;
        return clearSessionMode?.();
      }
      return undefined;
    },
  });
  const rejectionTranscript = params.configOptionRejectionTranscript;
  const configOptionSync = createSessionConfigOptionOverrideSynchronizer({
    session: configurationSession,
    models: params.models,
    runtime: params.runtime,
    isStarted: params.isStarted,
    onConfigOptionRejected: rejectionTranscript ? async ({ outcome }) => {
      const issue = outcome.diagnostic ? projectRuntimeIssueForServer(classifyPrimarySessionRuntimeIssue({
        cause: 'session_error', error: outcome.diagnostic, occurredAt: Date.now(), provider: rejectionTranscript.provider,
      })) : null;
      await commitRequiredRuntimeTranscriptMessage({
        ...rejectionTranscript,
        body: { type: 'message', message: issue?.sanitizedPreview ?? 'The Agent could not apply this configuration change.' },
        ...(issue ? { meta: { source: 'runtime', runtimeIssueCode: issue.code,
          runtimeIssueSource: issue.source, runtimeIssueV1: issue } } : {}),
        localId: randomUUID(),
        provenance: { kind: 'non_dependent', source: 'background' },
        eventKind: 'session-configuration-rejected',
      });
    } : undefined,
  });
  const modelSync = createModelTransitionMetadataObserver({
    agentTargetKey: params.agentTargetKey,
    session: params.session,
    runtime: params.runtime,
    isStarted: params.isStarted,
  });
  let orderedSyncInProgress: Promise<void> | null = null;
  let orderedSyncRequested = false;

  const flushPendingInOrder = async (): Promise<void> => {
    await modeSync.flushPendingAfterStart();
    await permissionModeSync.flushPendingAfterStart();
    await modelSync.flushPendingAfterStart();
    await configOptionSync.flushPendingAfterStart();
    await capabilitySync?.flushBeforeTurn();
  };

  const runOrderedSyncPass = async (): Promise<void> => {
    modeSync.syncFromMetadata();
    await modeSync.flushPendingAfterStart();
    await permissionModeSync.flushPendingAfterStart();
    await modelSync.flushPendingAfterStart();
    configOptionSync.syncFromMetadata();
    await configOptionSync.flushPendingAfterStart();
  };

  const requestOrderedSync = (): void => {
    orderedSyncRequested = true;
    if (orderedSyncInProgress) return;

    orderedSyncInProgress = (async () => {
      while (orderedSyncRequested) {
        orderedSyncRequested = false;
        await runOrderedSyncPass();
      }
    })().finally(() => {
      orderedSyncInProgress = null;
      if (orderedSyncRequested) {
        requestOrderedSync();
      }
    });
  };

  return {
    dispose: async () => { await capabilitySync?.dispose(); },
    syncFromMetadata: (permissionModeIntent) => {
      capabilitySync?.syncFromMetadata();
      modelSync.syncFromMetadata();
      permissionModeSync.syncFromMetadata(permissionModeIntent);
      requestOrderedSync();
    },
    flushPendingAfterStart: async () => {
      if (orderedSyncInProgress) {
        await orderedSyncInProgress;
      }
      await flushPendingInOrder();
    },
    flushAfterSettledTurn: async (turnId) => { await capabilitySync?.flushAfterSettledTurn(turnId); },
  };
}
