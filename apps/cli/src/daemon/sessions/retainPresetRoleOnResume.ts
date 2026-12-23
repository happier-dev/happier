import type { ResolvedRoleV1 } from '@happier-dev/protocol/prompts/roles/rolesV1';
import {
  hasStoredSessionRolesV1, writeSessionRoleConfigurationV1ToMetadata, writeSessionRoleIdV1ToMetadata,
} from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import type { SessionAttachFilePayload } from '@/agent/runtime/sessionAttachPayload';
import { fetchAccountEncryptionCurrentness } from '@/api/client/connectedServiceCredentialApi';
import type { StoredCredentials } from '@/persistence';
import { readSessionMetadataTupleWriterSnapshot, updateSessionMetadataEnvelopeTupleWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { openSessionEncryptionContextFromCredentials, resolveSessionStoredContentEncryptionMode } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';

/** Retain the converted role on the existing Session before the runner reads its prompt. */
export async function retainPresetRoleOnResume(input: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  role: ResolvedRoleV1;
  attach: SessionAttachFilePayload;
  signal?: AbortSignal;
}>): Promise<SessionAttachFilePayload> {
  const { credentials, sessionId, role, attach, signal } = input;
  const rawSession = await fetchSessionByIdCompat({ reason: 'session-control', token: credentials.token, sessionId, signal });
  if (!rawSession) throw Object.assign(new Error('The retained Session is unavailable'), { code: 'session_not_found' });
  const accountEncryptionCurrentness = await fetchAccountEncryptionCurrentness({ token: credentials.token, credentials, signal });
  const initialSnapshot = await readSessionMetadataTupleWriterSnapshot({ credentials, rawSession, accountEncryptionCurrentness });
  const mode = resolveSessionStoredContentEncryptionMode(rawSession);
  const ctx = mode === 'e2ee' ? await openSessionEncryptionContextFromCredentials(credentials, rawSession) : null;
  if (mode === 'e2ee' && !ctx) throw Object.assign(new Error('Session encryption is unavailable'), { code: 'metadata_privacy_upgrade_required' });
  signal?.throwIfAborted();
  const retained = await updateSessionMetadataEnvelopeTupleWithRetry({
    token: credentials.token, sessionId, authority: { kind: 'owner', credentials, accountEncryptionCurrentness }, initialSnapshot,
    ...(ctx ? { mode: 'e2ee', ctx } as const : { mode: 'plain', ctx: null } as const),
    mutation: { kind: 'metadata', update: metadata => {
      if (hasStoredSessionRolesV1(metadata)) return metadata;
      return writeSessionRoleIdV1ToMetadata(writeSessionRoleConfigurationV1ToMetadata(metadata,
        { overrides: {}, sessionRoles: { [role.roleId]: role }, notes: '' }), role.roleId);
    } },
    currentness: signal ? { signal } : undefined,
  });
  const ownerMetadata = retained.mode === 'owner' ? retained.value.ownerMetadata : undefined;
  if (retained.mode === 'shared_editor' || (retained.mode === 'owner' && !ownerMetadata)) {
    throw Object.assign(new Error('Session role metadata is unavailable'), { code: 'metadata_privacy_upgrade_required' });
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
