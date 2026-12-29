import type { Metadata } from '@/api/types';
import { logger } from '@/ui/logger';
import { isRuntimeConfigUpdateOutcomeApplied } from '@happier-dev/agents/runtime/session/runtimeConfigUpdateOutcome';
import type { RuntimeConfigUpdateOutcomeV1 } from '@happier-dev/agents';

import { computePendingSessionModeOverrideApplication } from './permissions/modeFromMetadata';

export function createSessionModeOverrideSynchronizer(params: Readonly<{
  session: { getMetadataSnapshot: () => Metadata | null };
  runtime: { setSessionMode: (modeId: string) => Promise<RuntimeConfigUpdateOutcomeV1 | void> };
  isStarted: () => boolean;
  applyModeClear?: (updatedAt: number, previousModeId: string) => Promise<RuntimeConfigUpdateOutcomeV1 | void> | undefined | false;
}>): {
  syncFromMetadata: () => void;
  hasPendingClearAt: (updatedAt: number) => boolean;
  flushPendingAfterStart: () => Promise<void>;
} {
  let lastApplied = { modeId: '', updatedAt: 0 };
  let pending: { modeId: string; updatedAt: number } | null = null;
  let applyingPromise: Promise<void> | null = null;
  let lastAttemptedUpdatedAt = 0;
  let lastAttemptNumber = 0;

  const applyPendingIfPossible = (): Promise<void> => {
    if (applyingPromise) return applyingPromise;
    if (!pending) return Promise.resolve();
    if (!params.isStarted()) return Promise.resolve();

    const next = pending;
    if (next.updatedAt <= lastApplied.updatedAt) {
      pending = null;
      return Promise.resolve();
    }

    const update = next.modeId.trim()
      ? params.runtime.setSessionMode(next.modeId)
      : params.applyModeClear?.(next.updatedAt, lastApplied.modeId);
    if (update === false) return Promise.resolve();
    if (!update) {
      lastApplied = next;
      if (pending && pending.updatedAt <= lastApplied.updatedAt) pending = null;
      return Promise.resolve();
    }

    const attempt =
      next.updatedAt === lastAttemptedUpdatedAt
        ? lastAttemptNumber + 1
        : 1;
    lastAttemptedUpdatedAt = next.updatedAt;
    lastAttemptNumber = attempt;
    logger.debug('[SessionModeOverrideSync] Applying session mode override', {
      modeId: next.modeId || null,
      updatedAt: next.updatedAt,
      attempt,
    });

    const reportNotApplied = (): void => {
      // Native modes and rejection details can contain private provider data.
      logger.infoFile('[SessionModeOverrideSync] Session mode override not applied; will retry on next sync', {
        updatedAt: next.updatedAt,
        attempt,
      });
    };
    applyingPromise = update
      .then((outcome) => {
        if (!isRuntimeConfigUpdateOutcomeApplied(outcome)) {
          reportNotApplied();
          return;
        }
        // Only advance the applied revision on success so failures can retry.
        lastApplied = next;
        if (pending && pending.updatedAt <= lastApplied.updatedAt) pending = null;
      })
      .catch(reportNotApplied)
      .finally(() => {
        applyingPromise = null;
        if (pending && pending.updatedAt > next.updatedAt && params.isStarted()) {
          void applyPendingIfPossible();
        }
      });

    return applyingPromise;
  };

  const syncFromMetadata = (): void => {
    const snapshot = params.session.getMetadataSnapshot();
    const next = computePendingSessionModeOverrideApplication({
      metadata: snapshot,
      lastAppliedUpdatedAt: lastApplied.updatedAt,
    });
    if (!next) return;

    if (!params.isStarted()) {
      pending = next;
      return;
    }

    pending = next;
    void applyPendingIfPossible();
  };

  const flushPendingAfterStart = async (): Promise<void> => {
    if (!pending) return;
    if (!params.isStarted()) return;

    const next = pending;
    if (next.updatedAt <= lastApplied.updatedAt) return;
    await applyPendingIfPossible();
  };

  return {
    syncFromMetadata,
    flushPendingAfterStart,
    hasPendingClearAt: updatedAt => pending?.updatedAt === updatedAt && !pending.modeId.trim(),
  };
}

export const createAcpSessionModeOverrideSynchronizer = createSessionModeOverrideSynchronizer;
