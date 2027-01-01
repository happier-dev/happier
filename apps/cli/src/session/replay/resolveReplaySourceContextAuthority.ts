import type { StoredCredentials } from '@/persistence';
import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import { readSessionMetadataLayoutVersion } from '@/session/metadata/sessionMetadataLayout';
import { currentCustodyOpensSessionKey, tryDecryptSessionMetadata, tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { SessionCreationCorrespondenceV1ReadSchema } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { readSessionDirectoryKind } from '@happier-dev/protocol/sessions/metadata/directory';
import { SPAWN_SESSION_ERROR_CODES, type SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import type { SessionSpawnLaunchErrorV1 } from '@happier-dev/protocol/spawnSession';
import { readSessionStateFieldFromMetadata } from '@happier-dev/agents/session/state/bindings/publishField';

/**
 * The source-context creation flow is Account-owned, unlike ordinary Replay
 * readers (which intentionally allow an authorized shared participant to read
 * a Session). Current effective access is authoritative; the canonical access
 * projection reader retains only the released owner/direct compatibility
 * interpretation when that current projection is absent.
 */
export type ReplaySourceContextAuthority =
  | Readonly<{ status: 'owned'; sourceMachineId: string | null; /** An encrypted source whose key this sign-in can't open. */ sourceKeyUnavailable?: true; managedSource?: true; managedDirectorySeed?: SpawnSessionOptions['managedDirectorySeed']; workCapacityLimit?: number | null }>
  | Readonly<{ status: 'not_owned' }>
  | Readonly<{ status: 'unavailable'; sourceKeyUnavailable?: true; launchError?: SessionSpawnLaunchErrorV1 }>;

function readNonBlankString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/**
 * Resolves the source-context flow's one extra authority fact without changing
 * generic shared-Session Replay, fork, or continue-with-Replay semantics.
 *
 * A source machine is useful only as a positive locality proof for media
 * continuity. The server projection and decrypted metadata must agree when
 * both name one; disagreement or absence degrades to `null`, which causes the
 * caller to omit source-local paths rather than inventing an ownership or
 * replacement-machine relation.
 */
export async function resolveReplaySourceContextAuthority(params: Readonly<{
  credentials: StoredCredentials;
  sourceSessionId: string;
}>): Promise<ReplaySourceContextAuthority> {
  const rawSession = await fetchSessionByIdCompat({
    reason: 'session-replay',
    token: params.credentials.token,
    sessionId: params.sourceSessionId,
  });
  if (!rawSession) return { status: 'unavailable' };
  const accessRole = readSessionAccessProjectionRoleV1(rawSession);
  if (accessRole === 'unavailable') return { status: 'unavailable' };
  if (accessRole !== 'owner') return { status: 'not_owned' };

  const { credentials } = params;
  const legacyLayout = readSessionMetadataLayoutVersion(rawSession.metadataLayoutVersion) === 0;
  const metadata = legacyLayout
    ? tryDecryptSessionMetadata({ credentials, rawSession })
    : tryDecryptSessionOwnerMetadataView({
      credentials, rawSession,
      accountEncryptionMode: (await readAccountEncryptionCurrentnessForRead({ credentials, token: credentials.token })).mode,
    });
  const sourceKeyUnavailable = rawSession.encryptionMode !== 'plain' && !currentCustodyOpensSessionKey(credentials, rawSession);
  if (!legacyLayout && !metadata) {
    return sourceKeyUnavailable
      ? { status: 'unavailable', sourceKeyUnavailable: true }
      : { status: 'unavailable', launchError: {
        kind: 'launch_error',
        code: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
        message: 'Unable to read source Session owner metadata',
      } };
  }
  const rawMachineId = readNonBlankString(rawSession.machineId);
  const metadataMachineId = readNonBlankString(metadata?.machineId);
  const sourceMachineId = rawMachineId && metadataMachineId && rawMachineId !== metadataMachineId
    ? null
    : rawMachineId ?? metadataMachineId;

  const sourcePath = readNonBlankString(metadata?.path);
  const workCapacityLimit = readSessionStateFieldFromMetadata(metadata ?? {}, 'intent.workCapacityLimit');
  const correspondence = SessionCreationCorrespondenceV1ReadSchema.safeParse(metadata?.sessionCreationCorrespondenceV1);
  const sourceSessionCreationTag = correspondence.success ? correspondence.data.sessionCreationTag : undefined;
  const managedSource = readSessionDirectoryKind(metadata) === 'managed';
  return {
    status: 'owned', sourceMachineId,
    ...(workCapacityLimit === undefined ? {} : { workCapacityLimit }),
    ...(sourceKeyUnavailable ? { sourceKeyUnavailable: true as const } : {}),
    ...(managedSource ? { managedSource: true as const } : {}),
    ...(sourceMachineId && sourcePath && managedSource ? {
      managedDirectorySeed: {
        sourceSessionId: params.sourceSessionId,
        sourcePath,
        ...(sourceSessionCreationTag ? { sourceSessionCreationTag } : {}),
      },
    } : {}),
  };
}
