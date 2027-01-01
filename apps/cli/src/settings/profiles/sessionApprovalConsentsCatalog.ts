import {
  loadSessionApprovalConsentsV1,
  readSessionApprovalConsentInstructionV1,
  type BoundSessionApprovalConsentsV1,
  type SessionApprovalConsentsStoreV1,
} from '@happier-dev/protocol/actions/sessionApprovalConsentsV1';
import { readSessionConversationReplyActionRefV1 } from '@happier-dev/protocol/sessions/context/sessionInstructionsV1';
import { SEND_CHANNEL_ANSWER_ACTION_REF } from '@happier-dev/channels-protocol/v1/action-ids';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { StoredCredentials } from '@/persistence';
import { logger } from '@/ui/logger';

/**
 * The bound Session's own "allow for this Session" rows, held for its host process. Admission
 * reads the held rows (no network); a consent Artifact change on the Session's Account feed
 * refreshes them, and an admission during that refresh waits for it, so a removed row stops
 * applying on the next call. A failed read evicts the held value and refuses the waiting admission.
 */
type Held = Readonly<{
  token: string;
  sessionId: string;
  value: Promise<BoundSessionApprovalConsentsV1>;
}>;
const held = new Map<string, Held>();
const keyOf = (token: string, sessionId: string) =>
  JSON.stringify([token, sessionId]);

function load(
  input: Readonly<{
    token: string;
    sessionId: string;
    store: Pick<SessionApprovalConsentsStoreV1, 'list'>;
  }>,
  key: string,
): Promise<BoundSessionApprovalConsentsV1> {
  const value: Promise<BoundSessionApprovalConsentsV1> =
    loadSessionApprovalConsentsV1(input.store, input.sessionId).then(
      (record) => ({ sessionId: input.sessionId, rows: record?.rows ?? [] }),
      (error) => {
        if (held.get(key)?.value === value) held.delete(key);
        throw error;
      },
    );
  held.set(key, { token: input.token, sessionId: input.sessionId, value });
  return value;
}

export async function readHeldSessionApprovalConsents(
  input: Readonly<{
    token: string;
    sessionId: string;
    store: () => Pick<SessionApprovalConsentsStoreV1, 'list'>;
  }>,
): Promise<BoundSessionApprovalConsentsV1> {
  const key = keyOf(input.token, input.sessionId);
  const current = held.get(key);
  return await (current
    ? current.value
    : load(
        {
          token: input.token,
          sessionId: input.sessionId,
          store: input.store(),
        },
        key,
      ));
}

/** Coding and Voice consume the same held record as Action admission. */
export async function readSessionChannelAnswerInstruction(
  metadata: unknown,
  sessionId: string | null | undefined,
  credentials: StoredCredentials | null | undefined,
  signal?: AbortSignal,
  readFreshAt?: string,
): Promise<string | null> {
  if (!sessionId || !credentials || readSessionConversationReplyActionRefV1(metadata) !== SEND_CHANNEL_ANSWER_ACTION_REF) return null;
  try {
    const { createCredentialedAccountArtifactStore } = await import('@/api/artifacts/accountArtifactStore');
    // The local observer cannot refresh rows for a separate Home or captured requester.
    const consent = readFreshAt
      ? await runWithServerHttpBaseUrl(readFreshAt, () =>
          loadSessionApprovalConsentsV1(createCredentialedAccountArtifactStore(credentials), sessionId, signal))
      : await readHeldSessionApprovalConsents({
          token: credentials.token, sessionId, store: () => createCredentialedAccountArtifactStore(credentials),
        });
    return readSessionApprovalConsentInstructionV1(consent?.rows ?? [], SEND_CHANNEL_ANSWER_ACTION_REF, 'agent');
  } catch {
    // Linked reply direction can still be shown when consent is unavailable.
    logger.warn('[Session approval consents] Answer instruction unavailable.');
    return null;
  }
}

/** The Session's Account observer refreshes only rows already demanded under this credential. */
export async function refreshDemandedSessionApprovalConsents(
  input: Readonly<{ credentials: StoredCredentials }>,
): Promise<void> {
  const token = input.credentials.token;
  const demanded = [...held.entries()].filter(
    ([, entry]) => entry.token === token,
  );
  if (demanded.length === 0) return;
  const { createCredentialedAccountArtifactStore } =
    await import('@/api/artifacts/accountArtifactStore');
  const store = createCredentialedAccountArtifactStore(input.credentials);
  const refreshed = await Promise.allSettled(
    demanded.map(([key, entry]) =>
      load({ token, sessionId: entry.sessionId, store }, key),
    ),
  );
  if (refreshed.some(result => result.status === 'rejected')) {
    logger.warn('[Session approval consents] Refresh unavailable.');
  }
}
