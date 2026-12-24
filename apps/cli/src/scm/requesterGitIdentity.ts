import { openSessionGitIdentityV1 } from '@happier-dev/protocol/scm/sessionGitIdentityV1';
import type { ScmGitIdentity } from '@happier-dev/protocol/scm/gitIdentity';
import type { ScmRequestBase } from '@happier-dev/protocol/scm/requestBase';
import { deriveSessionMessageAuthorAccountIdV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageAccountActorV1';

import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { decodeBase64 } from '@/api/encryption';
import { findTranscriptEncryptedMessageByLocalIdV2 } from '@/api/session/transcriptMessageLookup';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';
import type { StoredCredentials } from '@/persistence';
import { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { openSessionMessageContent } from '@/session/transport/encryption/sessionEncryptionContext';

type RequesterTurn = NonNullable<ScmRequestBase['gitIdentityOfTurn']>;
type RequesterTurnRead = Readonly<{ credentials: StoredCredentials; turn: RequesterTurn; signal?: AbortSignal }>;

/**
 * The name in the message another person's turn ran for, still sealed. Its Home keeps the message, so an Ask approved
 * after the turn or after a restart finds it. Null: no such message of this person in this Session, or it brought no name.
 */
export async function readRequesterSealedGitIdentity({ credentials, turn, signal }: RequesterTurnRead): Promise<string | null> {
  const session = await resolveSessionTransportContext({ reason: 'session-action', credentials, idOrPrefix: turn.sessionId, exact: true,
    ...(signal ? { signal } : {}) });
  if (!session.ok || session.sessionId !== turn.sessionId) return null;
  const found = await findTranscriptEncryptedMessageByLocalIdV2({ token: credentials.token, serverUrl: resolveServerHttpBaseUrl(),
    sessionId: turn.sessionId, localId: turn.messageId, includeClaimedInput: true, ...(signal ? { signal } : {}) });
  if (found.type === 'not_found') return null;
  if (found.type !== 'found') throw found.error;
  const { message } = found;
  if (message.localId !== turn.messageId || deriveSessionMessageAuthorAccountIdV1({ messageRole: message.messageRole,
    inputAdmissionReceipt: message.inputAdmissionReceipt }) !== turn.accountId) return null;
  const record = openSessionMessageContent({ ...session, content: message.content }) as { meta?: { sealedGitIdentityV1?: unknown } } | null;
  const sealed = record?.meta?.sealedGitIdentityV1;
  return typeof sealed === 'string' ? sealed : null;
}

/** Only in the daemon, for the one commit that is about to run: nothing keeps the opened name. */
export async function openRequesterGitIdentity(input: RequesterTurnRead & Readonly<{ homeId: string }>): Promise<ScmGitIdentity | null> {
  const sealed = await readRequesterSealedGitIdentity(input);
  const installation = sealed && readInstallationIdentityIfExistsSync();
  return sealed && installation ? openSessionGitIdentityV1({ ...input.turn, sealed, homeId: input.homeId,
    installationPrivateKey: decodeBase64(installation.privateKey, 'base64url') }) : null;
}
