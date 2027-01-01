import { homedir } from 'node:os';
import { readLocalHostIdentity } from '@happier-dev/cli-common/process';
import { resolveFailedFirstLaunchAccountSwitch } from '@/session/agentTransition/failedFirstLaunch';
import type { ConnectedServiceBindingsV2, ConnectedServiceMaterializationIdentityV1 } from '@happier-dev/protocol';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import { resolveNativeResumeFileHintFromSessionMetadata } from '@happier-dev/agents';
import { resolveVendorResumeIdFromSessionMetadata } from '@happier-dev/agents/session/controls/vendorResumePolicy';
import { resolveCatalogAgentId } from '@/agent/catalog/resolution';
import type { CatalogAgentId } from '@/agent/catalog/types';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { resolveMachineControlLocalityProof, resolveSessionMachineWorkspacePath } from '@/session/machineControlLocality';
import { fetchSessionByIdCompat, type RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { readSessionOwnerLocality, tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol';
import { readConnectedServiceBindingsOrEmpty } from "@/daemon/connectedServices/sessionAuthSwitch/credentialApplicationState";
import { readConnectedServiceMaterializationIdentityFromMetadata } from "@/daemon/connectedServices/materialization/identity";

export function tryReadSessionMetadataRecord(
  input: Readonly<{
    rawSession: Readonly<{
      metadata?: unknown;
      encryptionMode?: unknown;
      metadataLayoutVersion?: unknown;
      ownerMetadata?: unknown;
      dataEncryptionKey?: unknown;
    }>;
    credentials: Parameters<
      typeof updateSessionMetadataWithRetry
    >[0]['credentials'];
    accountEncryptionMode: AccountEncryptionCurrentnessResponse['mode'];
  }>,
): Record<string, unknown> | null {
  return tryDecryptSessionOwnerMetadataView({
    credentials: input.credentials,
    accountEncryptionMode: input.accountEncryptionMode,
    rawSession: input.rawSession,
  });
}

export async function resolvePersistedConnectedServiceSwitchSessionState(
  input: Readonly<{
    token: string;
    credentials: Parameters<
      typeof updateSessionMetadataWithRetry
    >[0]['credentials'];
    sessionId: string;
    signal?: AbortSignal;
  }>,
): Promise<Readonly<{ metadata: Record<string, unknown> | null; archivedAt: unknown; rawSession?: RawSessionRecord }>> {
  const token = input.token.trim();
  if (!token) return { metadata: null, archivedAt: undefined };
  const [rawSession, accountEncryptionCurrentness] = await Promise.all([
    fetchSessionByIdCompat({ reason: 'session-control',
      token,
      sessionId: input.sessionId,
      signal: input.signal,
    }),
    readAccountEncryptionCurrentnessForRead({ token, signal: input.signal }),
  ]);
  if (!rawSession) return { metadata: null, archivedAt: undefined };
  const metadata = tryReadSessionMetadataRecord({
    rawSession,
    credentials: input.credentials,
    accountEncryptionMode: accountEncryptionCurrentness.mode,
  });
  return { metadata, archivedAt: rawSession.archivedAt, rawSession };
}

export async function resolveInactiveConnectedServiceSessionContext(
  input: Readonly<{
    token: string;
    credentials: Parameters<
      typeof updateSessionMetadataWithRetry
    >[0]['credentials'];
    sessionId: string;
    currentMachineId: string;
    signal?: AbortSignal;
  }>,
): Promise<Readonly<{
  /** Absent when the Session declares no Agent this daemon has installed. */
  agentId: CatalogAgentId | null;
  connectedServices: ConnectedServiceBindingsV2;
  connectedServiceMaterializationIdentityV1?: ConnectedServiceMaterializationIdentityV1;
  vendorResumeId?: string;
  /**
   * Session working directory (from the decrypted session metadata `path`). The inactive-switch
   * shared-state continuity check needs it to drive the source-aware resume-reachability probe and
   * to reconstruct the deterministic target materialized root; without it the switch fail-closes a
   * genuinely-resumable inactive session.
   */
  cwd?: string;
  /**
   * Provider-owned persisted vendor session-file hint derived from inactive session metadata.
   * Shared daemon continuity code must obtain this through the backend catalog, not by reading
   * provider-specific metadata fields directly.
   */
  candidatePersistedSessionFile?: string;
  metadata?: Record<string, unknown> | null;
  acceptedTeamCredentialBinding?: RawSessionRecord['acceptedTeamCredentialBinding'];
  failedFirstLaunch?: 'retry_original_transition';
  /**
   * False once the Session is archived or belongs to another computer: a wait recorded here has nothing left to continue.
   * Null while the Home doesn't answer whether the computer named on it was replaced by this one.
   */
  continuesHere: boolean | null;
}> | null> {
  const [rawSession, accountEncryptionCurrentness] = await Promise.all([
    fetchSessionByIdCompat({ reason: 'session-control',
      token: input.token,
      sessionId: input.sessionId,
      signal: input.signal,
    }),
    readAccountEncryptionCurrentnessForRead({ token: input.token, signal: input.signal }),
  ]);
  const metadata = rawSession
    ? tryReadSessionMetadataRecord({
        rawSession,
        credentials: input.credentials,
        accountEncryptionMode: accountEncryptionCurrentness.mode,
      })
    : null;
  if (!rawSession || !metadata) return null;
  const agentId = resolveCatalogAgentId(
    resolveAgentIdFromSessionMetadata(metadata),
  );
  const materializationIdentity =
    readConnectedServiceMaterializationIdentityFromMetadata(metadata);
  const vendorResumeId = agentId
    ? resolveVendorResumeIdFromSessionMetadata(agentId, metadata)
    : null;
  const candidatePersistedSessionFile = agentId
    ? resolveNativeResumeFileHintFromSessionMetadata(agentId, metadata)
    : null;
  const cwd = resolveSessionMachineWorkspacePath({
    metadata,
    currentMachineId: input.currentMachineId,
    candidatePath: metadata.path,
  });
  const locality = rawSession.archivedAt == null ? readSessionOwnerLocality({ metadata, rawSession }) : null;
  let replacementsUnreadable = false;
  const isHere = locality !== null && await resolveMachineControlLocalityProof({ credentials: { token: input.token },
    sessionMachineId: locality.machineId, sessionHost: locality.host, sessionHomeDir: locality.homeDir, currentMachineId: input.currentMachineId,
    currentMachineHost: readLocalHostIdentity().machineName, currentMachineHomeDir: homedir(),
    onReplacementsUnreadable: () => { replacementsUnreadable = true; } }) !== null;
  const continuesHere = replacementsUnreadable ? null : isHere;
  return {
    agentId,
    continuesHere,
    failedFirstLaunch: agentId ? await resolveFailedFirstLaunchAccountSwitch({
      token: input.token,
      sessionId: input.sessionId,
      agentId,
      active: rawSession.active,
      metadataVersion: rawSession.metadataVersion,
      pendingVersion: rawSession.pendingVersion,
      lastRuntimeIssue: rawSession.lastRuntimeIssue,
    }) : undefined,
    metadata,
    acceptedTeamCredentialBinding: rawSession.acceptedTeamCredentialBinding,
    connectedServices: readConnectedServiceBindingsOrEmpty(
      metadata.connectedServices,
    ),
    ...(materializationIdentity
      ? { connectedServiceMaterializationIdentityV1: materializationIdentity }
      : {}),
    ...(vendorResumeId ? { vendorResumeId } : {}),
    ...(candidatePersistedSessionFile ? { candidatePersistedSessionFile } : {}),
    ...(cwd ? { cwd } : {}),
  };
}
