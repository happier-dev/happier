import { isDeepStrictEqual } from 'node:util';

import { readSessionModelSelectionV2FromMetadata, resolveModelSelectionIntentFromSessionMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { isInactiveModelIntentSessionActiveError } from '@happier-dev/agents/session/state/metadataWriters';
import { projectSessionModelTransitionRequestedSelectionV1 } from '@happier-dev/protocol/sessions/control/modelTransitionV1';
import type { SessionModelRef, SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';

import { createSessionModelIntentCandidate } from '@/agent/runtime/identity/metadata/ownerRuntimeFacts';
import { readSessionMetadataLayoutVersion } from '@/session/metadata/sessionMetadataLayout';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import { logger } from '@/ui/logger';

type WriteTarget = Omit<Parameters<typeof updateSessionMetadataWithRetry>[0], 'updater' | 'sessionExpectation'>;

/**
 * A stopped Session starts on its saved model, whoever wakes it. A message that names another model
 * therefore saves it first, as picking it in the stopped Session does. Null when nothing had to change, and for
 * a Session still in the 0.2 layout: that can't be saved while stopped, so the started Session switches with the message.
 */
export async function saveNamedModelForStart(input: Readonly<{
  target: WriteTarget;
  metadata: Readonly<Record<string, unknown>>;
  named: SessionModelRef;
}>): Promise<Readonly<{
  metadata: Record<string, unknown>;
  selection: SessionModelSelection;
  /** Puts the earlier choice back after a refused start, unless a newer one was saved since. Never replaces the start's own result. */
  undo: () => Promise<void>;
}> | null> {
  const { metadata, named } = input;
  const { currentness, ...target } = input.target;
  if (readSessionMetadataLayoutVersion(target.rawSession.metadataLayoutVersion) === 0) return null;
  const before = readSessionModelSelectionV2FromMetadata(metadata)?.ref
    ?? resolveModelSelectionIntentFromSessionMetadata(metadata, named.agentTargetKey)?.selection ?? null;
  if (isDeepStrictEqual(before, named)) return null;
  const write = async (rawSession: WriteTarget['rawSession'], intent: Parameters<typeof createSessionModelIntentCandidate>[0],
    mutationCurrentness?: WriteTarget['currentness']) => {
    const candidate = createSessionModelIntentCandidate(intent, undefined);
    const written = await updateSessionMetadataWithRetry({ ...target, rawSession, updater: candidate.update, currentness: mutationCurrentness,
      sessionExpectation: { kind: 'inactive_model_intent' } });
    return { ...candidate.readState(), metadata: written.metadata };
  };
  let saved: Awaited<ReturnType<typeof write>>;
  try {
    saved = await write(target.rawSession, { selection: named, notBefore: 0 }, currentness);
  } catch (error) {
    // It was started meanwhile: the running Session switches with the message itself.
    if (isInactiveModelIntentSessionActiveError(error)) return null;
    throw error;
  }
  const { accepted, updatedAt } = saved;
  if (!accepted || updatedAt === null) return null;
  return {
    metadata: saved.metadata,
    selection: 'source' in named ? { v: 2, updatedAt, ref: named } : { v: 1, updatedAt, ref: named },
    undo: async () => {
      try {
        // A cancelled send can still need to undo its completed metadata write.
        const { signal: _signal, ...rollbackCurrentness } = currentness ?? {};
        const rawSession = await fetchSessionByIdCompat({ reason: 'session-control', token: target.token, sessionId: target.sessionId });
        if (rawSession) await write(rawSession, { selection: before, notBefore: 0,
          expected: { selection: projectSessionModelTransitionRequestedSelectionV1(named), updatedAt } }, rollbackCurrentness);
      } catch (error) {
        logger.debug('[SessionResume] The model saved before a refused start could not be put back', serializeAxiosErrorForLog(error));
      }
    },
  };
}
