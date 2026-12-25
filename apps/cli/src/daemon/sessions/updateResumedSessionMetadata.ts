import type { SessionAttachFilePayload } from '@/agent/runtime/sessionAttachPayload';
import { fetchAccountEncryptionCurrentness } from '@/api/client/connectedServiceCredentialApi';
import type { StoredCredentials } from '@/persistence';
import { readSessionMetadataTupleWriterSnapshot, updateSessionMetadataEnvelopeTupleWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { openSessionEncryptionContextFromCredentials, resolveSessionStoredContentEncryptionMode } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionByIdCompat, type RawSessionRecord } from '@/session/transport/http/sessionsHttp';

type MetadataUpdate = Extract<Parameters<typeof updateSessionMetadataEnvelopeTupleWithRetry>[0]['mutation'], { kind: 'metadata' }>['update'];

/** Changes an existing Session of this Account before its runner starts, and hands the runner what was stored. */
export async function updateResumedSessionMetadata(input: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  attach: SessionAttachFilePayload;
  signal?: AbortSignal;
  prepareUpdate(rawSession: RawSessionRecord): MetadataUpdate | Promise<MetadataUpdate>;
}>): Promise<SessionAttachFilePayload> {
  const { credentials, sessionId, attach, signal } = input;
  const rawSession = await fetchSessionByIdCompat({ reason: 'session-control', token: credentials.token, sessionId, signal });
  if (!rawSession) throw Object.assign(new Error('The retained Session is unavailable'), { code: 'session_not_found' });
  const update = await input.prepareUpdate(rawSession);
  const accountEncryptionCurrentness = await fetchAccountEncryptionCurrentness({ token: credentials.token, credentials, signal });
  const initialSnapshot = await readSessionMetadataTupleWriterSnapshot({ credentials, rawSession, accountEncryptionCurrentness });
  const mode = resolveSessionStoredContentEncryptionMode(rawSession);
  const ctx = mode === 'e2ee' ? await openSessionEncryptionContextFromCredentials(credentials, rawSession) : null;
  if (mode === 'e2ee' && !ctx) throw Object.assign(new Error('Session encryption is unavailable'), { code: 'metadata_privacy_upgrade_required' });
  signal?.throwIfAborted();
  const retained = await updateSessionMetadataEnvelopeTupleWithRetry({
    token: credentials.token, sessionId, authority: { kind: 'owner', credentials, accountEncryptionCurrentness }, initialSnapshot,
    ...(ctx ? { mode: 'e2ee', ctx } as const : { mode: 'plain', ctx: null } as const),
    mutation: { kind: 'metadata', update },
    currentness: signal ? { signal } : undefined,
  });
  const ownerMetadata = retained.mode === 'owner' ? retained.value.ownerMetadata : undefined;
  if (retained.mode === 'shared_editor' || (retained.mode === 'owner' && !ownerMetadata)) {
    throw Object.assign(new Error('Session metadata is unavailable'), { code: 'metadata_privacy_upgrade_required' });
  }
  return { ...attach, snapshot: { ...attach.snapshot,
    metadata: retained.mode === 'owner' ? retained.value.sharedMetadata : retained.value.metadata,
    metadataVersion: retained.metadataVersion,
    agentState: retained.value.agentState,
    agentStateVersion: retained.agentStateVersion,
    ...(retained.mode === 'owner' && ownerMetadata ? { metadataLayoutVersion: retained.metadataLayoutVersion,
      ownerMetadata, ownerMetadataEnvelope: retained.ownerMetadataEnvelope } : {}),
  } };
}
