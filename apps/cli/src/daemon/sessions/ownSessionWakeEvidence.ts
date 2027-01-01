import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { sessionKeyAgreesWithOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import type { AccountEncryptionMode } from '@happier-dev/protocol/features/payload/capabilities/encryptionCapabilities';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';

import { resolveCatalogAgentId } from '@/agent/catalog/resolution';
import { readCurrentCatalogHook } from '@/agent/catalog/runtimeEntry';
import { withCliReadRecoveryHistory } from '@/api/client/accountKvJsonTransport';
import type { ResourceDataKeyHistory } from '@/api/encryption/resourceDataKey';
import { fetchAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentness';
import type { StoredCredentials } from '@/persistence';
import { readSessionMetadataLayoutVersion } from '@/session/metadata/sessionMetadataLayout';
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import { openEncryptedSessionForWrite } from '@/session/services/resolveSessionTransportContext';
import { hasRetiredSessionOwnerMetadata, openSessionForRead, type OpenedSessionForRead } from '@/session/transport/encryption/sessionEncryptionContext';
import type { RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { canonicalAbsolutePathsEqual, resolveCanonicalAbsolutePath } from '@/utils/path/expandHomeDirPath';
import { admitUnattendedOwnSessionStart, type OwnSessionLocalConversation } from '../sessionEncryption/ownMachineAccountKeys';
import { buildExistingSessionAttachContext, type ExistingSessionAttachContext } from '../sessionEncryption/resolveExistingSessionAttachContext';

export function describeUnattendedSessionStartRefusal(session: RawSessionRecord): string {
  return session.encryptionMode === 'plain' && readSessionAccessProjectionRoleV1(session) === 'owner'
    ? 'A message is waiting. Open the session and press Resume.'
    : 'This Session can only be started by its owner';
}

type OpenedOwnSession = OpenedSessionForRead;
type OwnSessionWakeSource = Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  rawSession: RawSessionRecord;
  opened: OpenedOwnSession;
  accountEncryptionMode: AccountEncryptionMode;
}>;

/** What this computer can show by itself about one Session of its own encrypted Account. Null when it may not start at all. */
export async function readOwnSessionWakeEvidence({ credentials, sessionId, rawSession, opened, accountEncryptionMode }: OwnSessionWakeSource): Promise<Readonly<{
  attach: ExistingSessionAttachContext;
  accountMadeSessionKey: boolean;
  verifyLocalNativeResume?: () => Promise<OwnSessionLocalConversation | null>;
}> | null> {
  const { crypto, ownerMetadata: metadata, rawOwnerMetadata: owner } = opened;
  const metadataLayoutVersion = readSessionMetadataLayoutVersion(rawSession.metadataLayoutVersion);
  // Account-made Session keys only exist from layout 1 on. In layout 0 anyone holding the key could have written the metadata.
  if (!crypto || !metadata || metadataLayoutVersion === 0 && opened.keyAuthorship === 'account'
    || owner?.sessionId !== undefined && owner.sessionId !== sessionId
    // The Home could pair this Session with the key of another one, which more people may know.
    || crypto.mode === 'e2ee' && !sessionKeyAgreesWithOwnerMetadataV1(owner, sessionId,
      rawSession.dataEncryptionKey != null ? crypto.ctx.encryptionKey : null)) return null;
  const attach = await buildExistingSessionAttachContext({
    rawSession, credentials, ...(crypto.mode === 'e2ee' ? { sessionCrypto: crypto.ctx } : { accountEncryptionMode }),
    ...(owner ? { openedOwnerMetadata: owner } : {}),
  });
  if (!attach.ok) return null;
  const canVerifyLocalNativeResume = crypto.mode === 'e2ee'
    && (metadataLayoutVersion === 0 || (
      accountEncryptionMode === 'e2ee'
      // A Session named together with its own key was born that way. Its files say nothing more about that key.
      && (crypto.ctx.encryptionVariant === 'legacy' || owner?.sessionKeyDigest !== undefined
        && (owner.sessionId === undefined || rawSession.dataEncryptionKey == null))
    ));
  return {
    attach,
    // From layout 1 on, the Account seals the ids apart from the key, so they have to name this Session. Plain has no key.
    accountMadeSessionKey: crypto.mode === 'e2ee'
      && (crypto.ctx.encryptionVariant === 'legacy' || opened.keyAuthorship === 'account')
      && (metadataLayoutVersion === 0 || owner?.sessionId === sessionId),
    ...(canVerifyLocalNativeResume ? { verifyLocalNativeResume: async () => {
      const agent = resolveCatalogAgentId(resolveAgentIdFromSessionMetadata(metadata));
      const vendorResumeId = attach.linkedVendorResumeId ?? attach.vendorResumeId;
      const cwd = typeof metadata.path === 'string' ? resolveCanonicalAbsolutePath(metadata.path)?.path : undefined;
      if (!agent || !vendorResumeId || !cwd) return null;
      const matches = await readCurrentCatalogHook(agent, entry =>
        entry.verifyLocalResumeWorkspace?.({ vendorResumeId, cwd }) ?? false);
      return matches ? { vendorResumeId, cwd } : null;
    } } : {}),
  };
}

/** Last step before an admitted start: it runs in the folder that was checked, under a key current custody holds. */
export async function confirmOwnSessionWakeLaunch(input: OwnSessionWakeSource & Readonly<{
  attach: ExistingSessionAttachContext;
  nativeResume?: OwnSessionLocalConversation;
  options: SpawnSessionOptions;
  history?: ResourceDataKeyHistory;
}>): Promise<boolean> {
  const { attach, nativeResume, options, opened, credentials, rawSession, accountEncryptionMode, history } = input;
  if (nativeResume && !canonicalAbsolutePathsEqual(attach.existingSessionWorkspacePath ?? options.directory, nativeResume.cwd)) return false;
  if (opened.keyCustody !== 'predecessor'
    && !hasRetiredSessionOwnerMetadata({ credentials, rawSession, accountEncryptionMode })) return true;
  if (!history) return false;

  // The new Session process opens both envelopes with current custody.
  const accountEncryptionCurrentness = await fetchAccountEncryptionCurrentness({ credentials, token: credentials.token });
  const refreshed = await openEncryptedSessionForWrite({ credentials, rawSession, accountEncryptionCurrentness, history });
  return refreshed.ctx !== null
    && !hasRetiredSessionOwnerMetadata({ credentials, rawSession: refreshed.rawSession, accountEncryptionMode });
}

/**
 * Builds the start of a stopped Session that no person and no message asked for, such as a Follow wake. The Home alone
 * reports what happened, so an encrypted Account's computer first checks that the Session is really the owner's.
 */
export async function prepareUnattendedOwnSessionStart(input: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  rawSession: RawSessionRecord;
  accountEncryptionMode: AccountEncryptionMode;
  buildOptions: (source: Readonly<{ metadata: Record<string, unknown>; fallbackMachineId?: string; resume?: string }>) => SpawnSessionOptions | null;
}>): Promise<Readonly<{ admitted: true; options: SpawnSessionOptions | null }> | Readonly<{ admitted: false }>> {
  const { credentials, sessionId, rawSession, accountEncryptionMode } = input;
  return await withCliReadRecoveryHistory({ credentials }, async history => {
    const opened = await openSessionForRead({ credentials, rawSession, accountEncryptionMode, history });
    const evidence = await readOwnSessionWakeEvidence({ credentials, sessionId, rawSession, opened, accountEncryptionMode });
    const decision = evidence && await admitUnattendedOwnSessionStart(evidence);
    if (!evidence || !decision || !opened.ownerMetadata) return { admitted: false };
    const { attach } = evidence;
    const { nativeResume } = decision;
    const fallbackMachineId = opened.rawOwnerMetadata?.system?.sessionCreationCorrespondenceV1?.recipe.execution.machineId;
    const options = input.buildOptions({ metadata: opened.ownerMetadata, ...(fallbackMachineId ? { fallbackMachineId } : {}),
      ...(nativeResume ? { resume: nativeResume.vendorResumeId } : {}) });
    if (!options) return { admitted: true, options };
    return await confirmOwnSessionWakeLaunch({ credentials, sessionId, rawSession, opened, accountEncryptionMode, attach, nativeResume,
      options, history })
      ? { admitted: true, options: { ...options, admittedPendingSessionAttach: { sessionId, context: attach } } } : { admitted: false };
  });
}
