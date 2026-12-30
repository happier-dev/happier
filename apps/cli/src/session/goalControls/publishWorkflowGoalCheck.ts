import { writeSessionGoalCheckAnswersV1, type SessionGoalCheckBatchV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateMerge';
import type { StoredCredentials } from '@/persistence';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';

/** The Workflow host supplies only receipts evaluated from the admitted Session and Step. */
export async function publishWorkflowGoalCheck(params: Readonly<{
  originSessionId: string;
  batch: SessionGoalCheckBatchV1;
  signal?: AbortSignal;
  credentials: StoredCredentials;
  machineId: string;
}>): Promise<boolean> {
  const { credentials, originSessionId, signal } = params;
  const target = await resolveSessionTransportContext({
    reason: 'session-content', credentials, idOrPrefix: originSessionId, exact: true, signal,
  });
  if (!target.ok || target.sessionId !== originSessionId) return false;
  const opened = tryDecryptSessionOwnerMetadataView({ credentials, rawSession: target.rawSession,
    accountEncryptionMode: target.accountEncryptionCurrentness.mode });
  if (opened?.machineId !== params.machineId) return false;
  const now = Date.now();
  let current = false;
  await updateSessionMetadataWithRetry({
    token: credentials.token, credentials, sessionId: originSessionId, rawSession: target.rawSession,
    accountEncryptionCurrentness: target.accountEncryptionCurrentness, currentness: { signal },
    updater: metadata => {
      if (metadata.machineId !== params.machineId) {
        current = false;
        return metadata;
      }
      const result = writeSessionGoalCheckAnswersV1(metadata, params.batch, now);
      current = result.ok && result.current;
      return result.ok ? result.metadata : metadata;
    },
  });
  return current;
}
