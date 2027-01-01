import { digestScopedSessionKey } from '@happier-dev/protocol/crypto/scopedSessionKeyDigestV1';
import { bindRestrictedSessionSocketSigningPathV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { SESSION_FOLLOW_SOURCE_PROJECTION_MAX_PAGE_ROWS_V1 } from '@happier-dev/protocol/sessions/follow/sessionFollowSourceProjectionV1';
import type { SessionFollowSessionPendingObservationV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { decodeBase64 } from '@/api/encryption';
import { readKeptScopedSession, readScopedSessionRequester } from '@/daemon/sessionRegistry';
import { openRestrictedDaemonSession } from '@/daemon/spawn/resolveRestrictedDaemonSessionAttach';
import { readScopedSessionDiscussionKey } from '@/daemon/spawn/readScopedSessionDiscussionKey';
import { addScopedSessionHomeCallProof, readScopedSessionHomeAuthority } from '@/daemon/spawn/scopedSessionHomeCalls';
import type { ScopedDiscussionReceiver } from '@/agent/runtime/session/follow/discussionFollowInput';
import { createDiscussionActionDeps } from '@/discussions/discussionActionDeps';
import { fetchEncryptedTranscriptMessagesPage } from '@/session/replay/fetchEncryptedTranscriptMessages';
import { sendSessionMessage } from '@/session/services/sendSessionMessage';
import { resolveSessionTransportContextFromMaterial } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchInactiveSessionFollowObservations } from '@/session/transport/http/sessionFollowInactiveObservationsHttp';
import { fetchRestrictedSessionAttachDetail } from '@/session/transport/http/sessionsHttp';

import { readGuestSessionFollowSourceProjection } from './readGuestSessionFollowSourceProjection';

type MachineAdmission = NonNullable<Parameters<typeof sendSessionMessage>[0]['machineAdmissionTransport']>;

type ScopedFollowHome = Parameters<typeof readScopedSessionHomeAuthority>[0];

type SessionFollowRoute = Exclude<SessionFollowSessionPendingObservationV1, { relation: 'rule' }>;

type ScopedFollowTransport = Readonly<{
  readSource(sourceSessionId: string, observations: readonly SessionFollowSessionPendingObservationV1[]): Promise<Readonly<{
    routes: SessionFollowRoute[];
    rawSession: NonNullable<Awaited<ReturnType<typeof fetchRestrictedSessionAttachDetail>>>['session'];
    mode: 'e2ee';
    ctx: Extract<ReturnType<typeof resolveSessionTransportContextFromMaterial>, { ok: true; mode: 'e2ee' }>['ctx'];
    readPage(afterSeq: number): ReturnType<typeof fetchEncryptedTranscriptMessagesPage>;
    dispose(): void;
  }> | null>;
  send(params: Parameters<typeof sendSessionMessage>[0]): Promise<Awaited<ReturnType<typeof sendSessionMessage>> | null>;
}>;

async function readScopedFollowReceiver(home: ScopedFollowHome, sessionId: string) {
  const destination = await readKeptScopedSession(sessionId);
  if (!destination) return null;
  const requester = destination.scopedSessionRequester;
  const signed = await readScopedSessionHomeAuthority(home, requester);
  if (!signed) return null;
  const { binding } = signed.authorization;
  if (binding.accountId === binding.custodianAccountId) return null;
  return { destination, requester, ...signed, binding };
}

export async function readScopedSessionFollowObservations(input: Readonly<{
  destinationSessionId: string; home: ScopedFollowHome; machineId: string; signal: AbortSignal;
}>) {
  const { home, signal, destinationSessionId } = input;
  const receiver = await readScopedFollowReceiver(home, destinationSessionId);
  if (!receiver || receiver.binding.machineId !== input.machineId || signal.aborted) return null;
  const { binding, authority } = receiver;
  const observed = await runWithServerHttpBaseUrl(authority.projection.serverHttpBaseUrl, () =>
    fetchInactiveSessionFollowObservations({ token: home.token, destinationSessionId, machineId: binding.machineId,
      installationId: binding.installationId, reason: 'receiver-recovery', signal, authorizeRequest: authority.authorizeRequest }));
  if (!observed?.ok || observed.target.homeId !== binding.serverIdentityId || observed.target.accountId !== binding.accountId
    || observed.target.machineId !== binding.machineId || observed.target.installationId !== binding.installationId) return null;
  // Another Session's updates come here with that Session's key; a plain person's Sessions carry none for this.
  return binding.accountEncryptionMode === 'e2ee' ? observed
    : { ...observed, observations: observed.observations.filter(observation => 'source' in observation) };
}

/** How this computer brings a Discussion's questions into a scoped Session: it reads as that Session, with the key its start brought for an encrypted person. */
export async function openScopedDiscussionReceiver(input: Readonly<{
  destinationSessionId: string;
  home: ScopedFollowHome;
  machineAdmissionTransport: MachineAdmission;
  signal: AbortSignal;
  resolveServerFeaturesSnapshot: Parameters<typeof createDiscussionActionDeps>[0]['resolveServerFeaturesSnapshot'];
}>): Promise<ScopedDiscussionReceiver | null> {
  const { destinationSessionId: sessionId, home } = input;
  const receiver = await readScopedFollowReceiver(home, sessionId);
  if (!receiver || !await addScopedSessionHomeCallProof(home, sessionId, receiver.requester)) return null;
  const { accountId, accountEncryptionMode } = receiver.binding;
  return { accountId, send: params => sendToScopedReceiver(receiver, input, params), discussionAction: createDiscussionActionDeps({
    credentials: { token: home.token, encryption: null },
    signedSession: { sessionId, accountId, encryptionMode: accountEncryptionMode === 'plain' ? 'plain' : 'e2ee',
      readDiscussionKey: (discussionId, signal) => readScopedSessionDiscussionKey(home, sessionId, receiver.requester, discussionId, signal ?? input.signal) },
    serverId: home.serverId, serverHttpBaseUrl: home.serverHttpBaseUrl,
    resolveServerFeaturesSnapshot: input.resolveServerFeaturesSnapshot }).discussionAction! };
}

/** The Home signed this Session's start, so its input goes in under that start and the Session's own key. */
async function sendToScopedReceiver(receiver: NonNullable<Awaited<ReturnType<typeof readScopedFollowReceiver>>>,
  input: Readonly<{ home: ScopedFollowHome; machineAdmissionTransport: MachineAdmission; signal: AbortSignal }>,
  params: Parameters<typeof sendSessionMessage>[0]) {
  const { destination, requester, authorization, authority, binding } = receiver;
  const target = await openRestrictedDaemonSession({ sessionId: destination.sessionId, binding, authority,
    token: input.home.token, sessionKeyDigest: requester.sessionKeyDigest, signal: input.signal });
  if (!target) return null;
  try {
    return await runWithServerHttpBaseUrl(authority.projection.serverHttpBaseUrl, () => sendSessionMessage({
      ...params, signedStartSession: target, callerInputAuthorization: authorization, targetMachineId: binding.machineId,
      targetRunsHere: { stoppedByPerson: destination.personStoppedAt !== undefined },
      machineAdmissionTransport: input.machineAdmissionTransport,
    }));
  } finally {
    if (target.material.mode === 'e2ee') target.material.dataEncryptionKey.fill(0);
  }
}

export function createScopedSessionFollowTransport(input: Readonly<{
  accountId: string;
  home: ScopedFollowHome;
  machineAdmissionTransport: MachineAdmission;
  signal: AbortSignal;
}>): (destinationSessionId: string) => Promise<ScopedFollowTransport | null> {
  const { home, signal } = input;
  return async (destinationSessionId: string) => {
    const receiver = await readScopedFollowReceiver(home, destinationSessionId);
    if (!receiver || receiver.binding.accountId !== input.accountId || receiver.binding.accountEncryptionMode !== 'e2ee') return null;
    const { requester, binding } = receiver;
    return {
      async readSource(sourceSessionId: string, observations: readonly SessionFollowSessionPendingObservationV1[]) {
        const kept = await readScopedSessionRequester(sourceSessionId);
        if (!kept || kept.attribution.accountId !== binding.accountId || kept.attribution.machineId !== binding.machineId
          || kept.attribution.installationId !== binding.installationId || kept.homeServerIdentityId !== binding.serverIdentityId) return null;
        // The signed source Start serves only the exact Session hosted here. Require the
        // destination's current relation grant before reading any of that Session's data.
        const routes: SessionFollowRoute[] = [];
        let key: Uint8Array | undefined;
        try {
          for (const route of observations) {
            if (route.relation === 'rule') continue;
            const opened = await readGuestSessionFollowSourceProjection({
              trackedSession: { happySessionId: destinationSessionId, scopedSessionRequester: requester }, home, signal,
              projection: { v: 1, sourceSessionId, relation: route.relation, attachedAt: route.attachedAt,
                afterTranscriptSeq: route.observed.transcriptSeq, observedTranscriptSeq: route.observed.transcriptSeq,
                limit: SESSION_FOLLOW_SOURCE_PROJECTION_MAX_PAGE_ROWS_V1, includeGuestSourceKey: true },
            });
            if (!opened || !('dataKey' in opened) || !opened.dataKey) continue;
            const candidate = decodeBase64(opened.dataKey);
            if (digestScopedSessionKey(sourceSessionId, candidate) !== kept.sessionKeyDigest) {
              candidate.fill(0);
              continue;
            }
            if (key) candidate.fill(0);
            else key = candidate;
            routes.push(route);
          }
          if (!key) return null;
          const source = await readScopedSessionHomeAuthority(home, kept);
          if (!source) return null;
          const path = `/v2/sessions/${encodeURIComponent(sourceSessionId)}`;
          const sourceAuth = source.authority;
          const detail = await runWithServerHttpBaseUrl(sourceAuth.projection.serverHttpBaseUrl, () => fetchRestrictedSessionAttachDetail({
            token: home.token, sessionId: sourceSessionId, reason: 'session-control', signal,
            resolveAuthorizationHeaders: () => sourceAuth.authorizeRequest({ method: 'GET', path }, signal),
          }));
          if (!detail?.runtimeAdmitted || detail.session.id !== sourceSessionId) return null;
          const resolved = resolveSessionTransportContextFromMaterial({
            rawSession: detail.session, material: { mode: 'e2ee', dataEncryptionKey: key },
          });
          if (!resolved.ok || resolved.mode !== 'e2ee') return null;
          return {
            routes, rawSession: detail.session, mode: resolved.mode, ctx: resolved.ctx,
            readPage: (afterSeq: number) => runWithServerHttpBaseUrl(sourceAuth.projection.serverHttpBaseUrl, () =>
              fetchEncryptedTranscriptMessagesPage({
                token: home.token, sessionId: sourceSessionId, scope: 'all', afterSeq,
                limit: SESSION_FOLLOW_SOURCE_PROJECTION_MAX_PAGE_ROWS_V1, signal,
                resolveAuthorizationHeaders: () => sourceAuth.authorizeRequest({
                  method: 'GET', path: bindRestrictedSessionSocketSigningPathV1(sourceSessionId),
                }, signal),
              })),
            dispose: () => resolved.ctx.encryptionKey.fill(0),
          };
        } finally {
          key?.fill(0);
        }
      },
      send: (params: Parameters<typeof sendSessionMessage>[0]) => sendToScopedReceiver(receiver, input, params),
    };
  };
}
