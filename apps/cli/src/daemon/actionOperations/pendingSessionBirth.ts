import { projectSessionSpawnNewActionResultV1, type SessionSpawnNewActionResultV1, type SessionSpawnNewResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import type { ActionOperationScope } from './actionOperationTypes';
import type { ActionOperationStore } from './actionOperationStore';

/** Retains the admitted creator's passive reader, never its executor. */
export function createPendingSessionBirth(store: ActionOperationStore, isActive: (id: string) => boolean) {
  const readers = new Map<string, (launchEndTimeoutMs?: number) => Promise<SessionSpawnNewResultV1 | null>>();
  const pending = new Map<string, Promise<void>>();
  const destinationRef = (scope: ActionOperationScope, id: string, result: SessionSpawnNewActionResultV1) => {
    if (!('sessionId' in result) || result.sessionId === undefined) return;
    const domainRef = store.get(scope, id)?.domainRef;
    if (domainRef?.kind === 'projectCommand') return { ...domainRef, destinationSessionId: result.sessionId };
    if (domainRef?.kind !== 'spawnAttempt') return;
    const firstTurnLocalId = result.type === 'success' && 'localId' in result.initialInput
      ? result.initialInput.localId : undefined;
    return { ...domainRef, destinationSessionId: result.sessionId, ...(firstTurnLocalId ? { firstTurnLocalId } : {}) };
  };
  const retainDestination = (scope: ActionOperationScope, id: string, result: SessionSpawnNewActionResultV1): void => {
    const domainRef = destinationRef(scope, id, result);
    if (domainRef) store.updateSubject(id, { domainRef });
  };
  const settleFailure = (id: string, result: Extract<SessionSpawnNewActionResultV1, { type: 'error' }>): void => {
    if (result.code === 'cancelled') {
      store.cancel(id);
      return;
    }
    const failureCause = ('failureCause' in result ? result.failureCause : undefined)
      ?? ('launchError' in result ? result.launchError?.failureCause?.actionCause : undefined);
    store.fail(id, { errorCode: result.code, error: result.code, ...(failureCause ? { failureCause } : {}) },
      failureCause ? { ...result, failureCause } : result);
  };
  const reconcile = async (scope: ActionOperationScope, id: string, launchEndTimeoutMs?: number): Promise<void> => {
    const read = readers.get(id);
    if (!read || isActive(id)) return;
    const current = store.get(scope, id);
    if (!current) { readers.delete(id); return; }
    if (current.state !== 'running' || current.observation?.kind !== 'outcome_uncertain') {
      readers.delete(id);
      return;
    }
    const joined = launchEndTimeoutMs === undefined ? pending.get(id) : undefined;
    if (joined) return await joined;
    const observation = Promise.resolve().then(async () => {
      const result = await read(launchEndTimeoutMs);
      // Explicit same-key resume may have acquired execution while I/O was in flight.
      if (isActive(id) || store.get(scope, id)?.state !== 'running' || !result || result.type === 'pending') return;
      const projected = projectSessionSpawnNewActionResultV1(result);
      if (result.type === 'success') store.succeed(id, projected, destinationRef(scope, id, projected));
      else {
        retainDestination(scope, id, projected);
        if (projected.type === 'error') settleFailure(id, projected);
      }
      readers.delete(id);
    }).finally(() => { if (launchEndTimeoutMs === undefined) pending.delete(id); });
    // A reader joins another short read, never the wait for the launch's end.
    if (launchEndTimeoutMs === undefined) pending.set(id, observation);
    await observation;
  };
  return { retain(id: string, read: (launchEndTimeoutMs?: number) => Promise<SessionSpawnNewResultV1 | null>) { readers.set(id, read); },
    reconcile, settleFailure, retainDestination, destinationRef };
}
