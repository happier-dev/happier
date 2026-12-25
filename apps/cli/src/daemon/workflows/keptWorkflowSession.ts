import { openRetainedArmedWorkflowV1, type RetainedArmedWorkflowHolderV1, type RetainedArmedWorkflowV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';

import { readOrCreateInstallationXWingSeed } from '../identity/store';
import { keepsNoScopedSession, readKeptScopedSession, type StoppedScopedSession } from '../sessionRegistry';

type NamedSession = NonNullable<RetainedArmedWorkflowV1['session']>;
type SessionPlace = Pick<RetainedArmedWorkflowHolderV1, 'homeId' | 'accountId' | 'machineId' | 'installationId'>;

/** `workflow_conversation_unavailable` is final: the Session isn't theirs or isn't here. `target_unavailable` may pass by itself. */
type SessionRefusal = 'workflow_conversation_unavailable' | 'target_unavailable';

/** This computer's record of the Session a kept Workflow belongs to: the same person's, here, and still under the key their device named. */
async function readNamedSession(session: NamedSession, place: SessionPlace): Promise<StoppedScopedSession | SessionRefusal> {
  const kept = await readKeptScopedSession(session.id);
  if (!kept) return await keepsNoScopedSession(session.id).catch(() => false) ? 'workflow_conversation_unavailable' : 'target_unavailable';
  const { homeServerIdentityId, sessionKeyDigest, attribution: { accountId, machineId, installationId } } = kept.scopedSessionRequester;
  return sessionKeyDigest === session.keyDigest && homeServerIdentityId === place.homeId && accountId === place.accountId
    && machineId === place.machineId && installationId === place.installationId ? kept : 'workflow_conversation_unavailable';
}

/** Why this computer can't run what a person's device leaves here: it doesn't open, or the Session it names isn't theirs and here. Null when it can. */
export async function readKeptWorkflowRefusal(input: Readonly<{
  sealedStart: string;
  holder: RetainedArmedWorkflowHolderV1;
  installation: Parameters<typeof readOrCreateInstallationXWingSeed>[0];
}>): Promise<SessionRefusal | null> {
  const { sealedStart, holder } = input;
  const material = await openRetainedArmedWorkflowV1({ sealedStart, holder,
    installationXWingSeed: await readOrCreateInstallationXWingSeed(input.installation) });
  if (!material) return 'target_unavailable';
  const session = material.session && await readNamedSession(material.session, holder);
  return typeof session === 'string' ? session : null;
}

/** The key of that Session for one due Run, opened as the Session's own start here opens it, or why it can't be. */
export async function openKeptWorkflowSession(input: Readonly<{
  session: NamedSession;
  place: SessionPlace;
  /** The Home connection of this computer itself. */
  home: Readonly<{ token: string; serverId: string; serverHttpBaseUrl: string }>;
}>): Promise<Readonly<{ sessionId: string; dataKey: string }> | SessionRefusal> {
  const { session: { id: sessionId }, home } = input;
  const kept = await readNamedSession(input.session, input.place);
  if (typeof kept === 'string') return kept;
  const requester = kept.scopedSessionRequester;
  if (!requester.start) return 'workflow_conversation_unavailable';
  const [{ readScopedSessionHomeAuthority }, { openRestrictedDaemonSession }] = await Promise.all([
    import('../spawn/scopedSessionHomeCalls'), import('../spawn/resolveRestrictedDaemonSessionAttach')]);
  const signed = await readScopedSessionHomeAuthority(home, requester);
  const opened = signed && await openRestrictedDaemonSession({ sessionId, binding: requester.start.binding, authority: signed.authority,
    token: home.token, sessionKeyDigest: requester.sessionKeyDigest });
  if (signed && !opened) {
    // Moved to another computer or deleted, which no later start changes; or only out of reach for now.
    const [{ readDetailProof, readScopedSessionHere }, { runWithServerHttpBaseUrl }] = await Promise.all([
      import('../sessions/reopenScopedSession'), import('@/api/client/serverHttpBaseUrl')]);
    const here = await runWithServerHttpBaseUrl(home.serverHttpBaseUrl, () =>
      readScopedSessionHere(home, kept, () => readDetailProof(signed.authority, sessionId))).catch(() => undefined);
    if (here === null) return 'workflow_conversation_unavailable';
  }
  if (opened?.material.mode !== 'e2ee') return 'target_unavailable';
  const { dataEncryptionKey } = opened.material;
  try { return { sessionId, dataKey: encodeBase64(dataEncryptionKey) }; } finally { dataEncryptionKey.fill(0); }
}
