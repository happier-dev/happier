import { readDeclaredVendorHandoffRefusal, VENDOR_HANDOFF_UNSUPPORTED } from '@happier-dev/agents/session/controls/vendorHandoffPolicy';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import { normalizeSessionHandoffWorkspaceRootPath } from '@happier-dev/protocol/sessions/control/handoff/workspaceTransferSourcePathSafety';
import { resolveSessionHandoffSourceMachine } from '@happier-dev/protocol/sessions/control/handoff/resolveSourceMachine';
import { readSessionDirectoryKind } from '@happier-dev/protocol/sessions/metadata/directory';
import { resolveSessionWorkspaceRootForMachine } from '@happier-dev/protocol/sessions/metadata/sessionWorkspaceLocationV1';
import type { SessionHandoffStorageMode } from '@happier-dev/protocol';

import type { StoredCredentials } from '@/persistence';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';

export type SessionHandoffSourceAuthority =
  | Readonly<{
      ok: true;
      sourceMachineId: string;
      sourceRootPath?: string;
      directoryKind?: 'path' | 'managed';
      sessionStorageMode: SessionHandoffStorageMode;
    }>
  | Readonly<{
      ok: false;
      errorCode:
        | 'machine_not_found'
        | typeof VENDOR_HANDOFF_UNSUPPORTED
        | 'session_owner_metadata_unavailable'
        | 'linked_session_invalid'
        | 'linked_session_reconciliation_required';
      error: string;
    }>;

export type ResolveSessionHandoffSourceAuthorityInput = Readonly<{
  credentials: StoredCredentials;
  accountEncryptionMode: 'e2ee' | 'plain';
  rawSession: Readonly<{
    machineId?: unknown;
    metadata?: unknown;
    metadataLayoutVersion?: unknown;
    ownerMetadata?: unknown;
    dataEncryptionKey?: unknown;
    encryptionMode?: unknown;
    path?: unknown;
  }>;
  decryptOwnerMetadataView?: typeof tryDecryptSessionOwnerMetadataView;
}>;

function readNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * The single owner of the handoff SOURCE facts every start/prepare request is
 * stamped with: which machine currently holds the Session, and whether its
 * transcript lives with an external Agent (`direct`) or with us (`persisted`).
 *
 * It reads OWNER metadata, never the shared projection. Under the split
 * metadata layout the shared record carries presentation only — an owner-only
 * `externalSessionV1` link is simply not in it — so classifying storage from
 * the shared record reported a genuinely linked Session as `persisted` and the
 * target then imported it into the wrong storage.
 *
 * It also refuses an unresolved link outright. `persisted` must be PROVEN by
 * the metadata; a malformed or dual-row-divergent link is neither `direct` nor
 * `persisted`, and the nullable read it replaced collapsed that third answer
 * into "no link", i.e. straight into `persisted`.
 */
export function resolveSessionHandoffSourceAuthority(
  input: ResolveSessionHandoffSourceAuthorityInput,
): SessionHandoffSourceAuthority {
  const decrypt = input.decryptOwnerMetadataView ?? tryDecryptSessionOwnerMetadataView;
  const ownerMetadata = decrypt({
    credentials: input.credentials,
    rawSession: input.rawSession,
    accountEncryptionMode: input.accountEncryptionMode,
  });
  if (!ownerMetadata) {
    return {
      ok: false,
      errorCode: 'session_owner_metadata_unavailable',
      error: 'session_owner_metadata_unavailable',
    };
  }

  const transcriptAuthority = resolveSessionHandoffSourceMachine(ownerMetadata, () =>
    readNonEmptyString(input.rawSession.machineId) ?? readNonEmptyString(ownerMetadata.machineId));
  if (!transcriptAuthority.ok) {
    return {
      ok: false,
      errorCode: transcriptAuthority.error,
      error: `${transcriptAuthority.error}:${transcriptAuthority.reason}`,
    };
  }

  const agentId = transcriptAuthority.transcriptStorage === 'direct'
    ? transcriptAuthority.linkedSession.agentId
    : resolveAgentIdFromSessionMetadata(ownerMetadata, null);
  const refusal = readDeclaredVendorHandoffRefusal(agentId);
  if (refusal) return refusal;

  const { sourceMachineId } = transcriptAuthority;
  if (!sourceMachineId) {
    return { ok: false, errorCode: 'machine_not_found', error: 'machine_not_found' };
  }

  const sourceRootPath = normalizeSessionHandoffWorkspaceRootPath(resolveSessionWorkspaceRootForMachine({
    metadata: ownerMetadata,
    machineId: sourceMachineId,
    candidatePath: readNonEmptyString(input.rawSession.path) ?? readNonEmptyString(ownerMetadata.path) ?? '',
  }).machinePath);
  return {
    ok: true,
    sourceMachineId,
    ...(sourceRootPath ? { sourceRootPath } : {}),
    sessionStorageMode: transcriptAuthority.transcriptStorage,
    ...(readSessionDirectoryKind(ownerMetadata) === 'managed' ? { directoryKind: 'managed' as const } : {}),
  };
}
