import type { Metadata } from '@/api/types';
import type { AgentSessionModelsSource } from '@happier-dev/plugin-sdk/agents/runtime';
import {
  resolveApplicableSessionConfigOptionOverridesFromMetadataSnapshot,
  type ConfigOptionOverrideCandidate,
} from '@happier-dev/agent-session-host/nativeSessionConfiguration';
import {
  isRuntimeConfigUpdateOutcomeApplied,
  type RuntimeConfigUpdateOutcomeV1,
} from '@happier-dev/agents/runtime/session/runtimeConfigUpdateOutcome';
import { clearAcpConfigOptionIntentSessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { logger } from '@/ui/logger';

export {
  projectAgentSessionConfigurationFromMetadataSnapshot,
  readSessionReasoningEffortChoice,
  resolveApplicableSessionConfigOptionOverridesFromMetadataSnapshot,
  resolveSessionConfigOptionOverridesFromMetadataSnapshot,
} from '@happier-dev/agent-session-host/nativeSessionConfiguration';

type ConfigOptionValueId = ConfigOptionOverrideCandidate['valueId'];
export type SessionConfigOptionRejection = Readonly<{
  candidate: ConfigOptionOverrideCandidate;
  outcome: RuntimeConfigUpdateOutcomeV1;
}>;

function isSameConfigOptionOverrideValue(left: ConfigOptionValueId, right: ConfigOptionValueId): boolean {
  return Object.is(left, right);
}

function isSameConfigOptionOverrideCandidate(
  left: ConfigOptionOverrideCandidate,
  right: ConfigOptionOverrideCandidate,
): boolean {
  return left.updatedAt === right.updatedAt && isSameConfigOptionOverrideValue(left.valueId, right.valueId);
}

function shouldSuppressConfigOptionOverrideCandidate(
  candidate: ConfigOptionOverrideCandidate,
  lastApplied: ConfigOptionOverrideCandidate | undefined,
): boolean {
  if (!lastApplied) return false;
  if (candidate.updatedAt < lastApplied.updatedAt) return true;
  return isSameConfigOptionOverrideCandidate(candidate, lastApplied);
}

function shouldReplacePendingConfigOptionOverrideCandidate(
  candidate: ConfigOptionOverrideCandidate,
  pending: ConfigOptionOverrideCandidate | undefined,
): boolean {
  if (!pending) return true;
  if (candidate.updatedAt > pending.updatedAt) return true;
  return candidate.updatedAt === pending.updatedAt
    && !isSameConfigOptionOverrideValue(candidate.valueId, pending.valueId);
}

export function createSessionConfigOptionOverrideSynchronizer(params: Readonly<{
  session: {
    getMetadataSnapshot: () => Metadata | null;
    updateMetadataAsCurrentPublisher?: (update: (metadata: Metadata) => Metadata) => Promise<unknown>;
  };
  runtime: {
    setSessionConfigOption: (
      configId: string,
      valueId: ConfigOptionValueId,
    ) => Promise<RuntimeConfigUpdateOutcomeV1 | void>;
  };
  isStarted: () => boolean;
  models?: Pick<AgentSessionModelsSource, 'read'>;
  onConfigOptionRejected?: (rejection: SessionConfigOptionRejection) => void | Promise<void>;
}>): {
  syncFromMetadata: () => void;
  flushPendingAfterStart: () => Promise<void>;
} {
  const lastSettledByConfigId = new Map<string, ConfigOptionOverrideCandidate>();
  const pendingByConfigId = new Map<string, ConfigOptionOverrideCandidate>();
  const inFlightByConfigId = new Map<string, Promise<void>>();

  const applyPendingForConfigId = (configId: string): Promise<void> => {
    const inFlight = inFlightByConfigId.get(configId);
    if (inFlight) return inFlight;

    const candidate = pendingByConfigId.get(configId);
    if (!candidate) return Promise.resolve();
    if (!params.isStarted()) return Promise.resolve();

    const lastApplied = lastSettledByConfigId.get(configId);
    if (shouldSuppressConfigOptionOverrideCandidate(candidate, lastApplied)) {
      pendingByConfigId.delete(configId);
      return Promise.resolve();
    }

    const promise = params.runtime
      .setSessionConfigOption(candidate.configId, candidate.valueId)
      .then(async (outcome) => {
        const applied = isRuntimeConfigUpdateOutcomeApplied(outcome);
        const rejected = !applied && (outcome?.status === 'failed' || outcome?.status === 'unsupported');
        if (!rejected && !applied) return;
        // A definitive refusal settles this request without claiming its value became effective.
        lastSettledByConfigId.set(candidate.configId, candidate);
        const currentPending = pendingByConfigId.get(candidate.configId);
        if (currentPending && isSameConfigOptionOverrideCandidate(currentPending, candidate)) {
          pendingByConfigId.delete(candidate.configId);
        }
        if (rejected && outcome) {
          try {
            await params.session.updateMetadataAsCurrentPublisher?.(metadata => clearAcpConfigOptionIntentSessionMetadata(metadata, {
              configId: candidate.configId, value: candidate.valueId, updatedAt: candidate.updatedAt,
            }));
          } finally {
            await params.onConfigOptionRejected?.({ candidate, outcome });
          }
        }
      })
      .catch(() => {
        // Thrown transport failures remain pending. Publication failures cannot retry a settled setter.
        if (lastSettledByConfigId.get(configId) === candidate) {
          logger.infoFile('[SessionConfigOptionOverrideSync] Could not publish configuration rejection');
        }
      })
      .finally(() => {
        inFlightByConfigId.delete(configId);
        const nextPending = pendingByConfigId.get(configId);
        if (
          nextPending
          && !isSameConfigOptionOverrideCandidate(nextPending, candidate)
          && nextPending.updatedAt >= candidate.updatedAt
          && params.isStarted()
        ) {
          void applyPendingForConfigId(configId);
        }
      });

    inFlightByConfigId.set(configId, promise);
    return promise;
  };

  const syncFromMetadata = (): void => {
    const candidates = resolveApplicableSessionConfigOptionOverridesFromMetadataSnapshot({
      metadata: params.session.getMetadataSnapshot(),
      // Declarations are available before native readback can publish a current model.
      models: params.models?.read(),
    });
    const candidateIds = new Set(candidates.map(candidate => candidate.configId));
    for (const configId of pendingByConfigId.keys()) {
      if (!candidateIds.has(configId)) pendingByConfigId.delete(configId);
    }
    if (candidates.length === 0) return;

    for (const candidate of candidates) {
      const lastApplied = lastSettledByConfigId.get(candidate.configId);
      if (shouldSuppressConfigOptionOverrideCandidate(candidate, lastApplied)) continue;

      const prevPending = pendingByConfigId.get(candidate.configId);
      if (!shouldReplacePendingConfigOptionOverrideCandidate(candidate, prevPending)) {
        if (params.isStarted()) {
          void applyPendingForConfigId(candidate.configId);
        }
        continue;
      }
      pendingByConfigId.set(candidate.configId, candidate);

      if (!params.isStarted()) {
        continue;
      }

      void applyPendingForConfigId(candidate.configId);
    }
  };

  const flushPendingAfterStart = async (): Promise<void> => {
    if (!params.isStarted()) return;
    if (pendingByConfigId.size === 0) {
      await Promise.all(inFlightByConfigId.values());
      return;
    }

    const pending = Array.from(pendingByConfigId.values()).sort(
      (a, b) => (a.updatedAt - b.updatedAt) || a.configId.localeCompare(b.configId),
    );

    for (const item of pending) {
      await applyPendingForConfigId(item.configId);
    }
  };

  return { syncFromMetadata, flushPendingAfterStart };
}

export const createAcpConfigOptionOverrideSynchronizer = createSessionConfigOptionOverrideSynchronizer;
