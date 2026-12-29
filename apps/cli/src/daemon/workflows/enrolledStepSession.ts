import { deriveWorkflowSessionInputLocalIdV2, readPressedWorkflowStepRecordId } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { configuration } from '@/configuration';
import type { openRestrictedDaemonSession } from '@/daemon/spawn/resolveRestrictedDaemonSessionAttach';
import { readKeptScopedSession, type StoppedScopedSession } from '@/daemon/sessionRegistry';
import type { StoredCredentials } from '@/persistence';
import type { ResolvedSessionTransportTarget } from '@/session/services/resolveSessionTransportContext';
import { resolveSessionTransportContextFromMaterial } from '@/session/transport/encryption/sessionEncryptionContext';

import { isHeldWorkflowStepSession } from './heldWorkflowStepSession';

/** A cold computer has no sign-in that opens the person's Sessions, only the one Run it was enrolled for. */
export function isEnrolledRunCredentials(credentials: StoredCredentials): boolean {
  return credentials.pressedWorkflowRun !== undefined
    || credentials.heldWorkflowRun !== undefined && readRestrictedMachineCredentialScope(credentials.token) !== undefined;
}

type StepSession = Readonly<{ credentials: StoredCredentials; sessionId: string; creationKey?: string }>;

/** What this cold computer kept of the Session that a step of its Run started here; null for every other Session. */
async function readEnrolledStepStart({ credentials: { heldWorkflowRun, pressedWorkflowRun }, sessionId, creationKey }: StepSession): Promise<StoppedScopedSession | null> {
  const kept = await readKeptScopedSession(sessionId);
  const binding = kept?.scopedSessionRequester.start?.binding;
  const step = binding?.enrolledWorkflowRunStep;
  if (!binding || !step || creationKey !== undefined && step.creationKey !== creationKey) return null;
  if (pressedWorkflowRun && (step.pressed !== true || binding.accountId !== pressedWorkflowRun.requesterAccountId
    || step.runId !== pressedWorkflowRun.runId)) return null;
  if (heldWorkflowRun) {
    return step.runId === heldWorkflowRun.runId && isHeldWorkflowStepSession(heldWorkflowRun, sessionId, step.creationKey) ? kept : null;
  }
  return pressedWorkflowRun && binding.accountEncryptionMode === 'plain' ? kept : null;
}

/** Signs this computer's Home calls for one step Session with the start the Home signed for that step. */
async function signStepSessionCalls(input: StepSession, kept: StoppedScopedSession) {
  const { addScopedSessionHomeCallProof } = await import('@/daemon/spawn/scopedSessionHomeCalls');
  return await addScopedSessionHomeCallProof({ token: input.credentials.token, serverId: configuration.activeServerId,
    serverHttpBaseUrl: resolveServerHttpBaseUrl() }, input.sessionId, kept.scopedSessionRequester);
}

/** Lets a cold computer take a waiting task back. False when no step of its Run ever started this Session here, so no task waits in it. */
export async function admitEnrolledStepSessionCalls(input: StepSession): Promise<boolean> {
  const kept = await readEnrolledStepStart(input);
  if (!kept) return false;
  if (!await signStepSessionCalls(input, kept)) throw new Error('enrolled_step_session_unavailable');
  return true;
}

type EnrolledStepSession =
  | Readonly<{ ok: false; reason: 'machine_mismatch' | 'session_unavailable' }>
  | Readonly<{ ok: true; target: ResolvedSessionTransportTarget;
      session: NonNullable<Awaited<ReturnType<typeof openRestrictedDaemonSession>>>;
      authorization: NonNullable<Awaited<ReturnType<typeof signStepSessionCalls>>>['authorization'] }>;

/**
 * Opens the Session a step of the enrolled Run started on this cold computer, through that step's signed start.
 * Undefined for all other credentials: they open Sessions with the person's own sign-in.
 * It takes no Stop signal: its callers check for a Stop next, and take the task back.
 */
export async function openEnrolledStepSession(input: StepSession): Promise<EnrolledStepSession | undefined> {
  const { credentials, sessionId } = input;
  if (!isEnrolledRunCredentials(credentials)) return undefined;
  const kept = await readEnrolledStepStart(input);
  const start = kept?.scopedSessionRequester.start;
  if (!kept || !start) return { ok: false as const, reason: 'machine_mismatch' as const };
  const unavailable = { ok: false as const, reason: 'session_unavailable' as const };
  const step = start.binding.enrolledWorkflowRunStep;
  const invocationRecordId = step && readPressedWorkflowStepRecordId(step.runId, step.creationKey);
  if (!step || !invocationRecordId) return unavailable;
  const signedWorkflowInputLocalId = deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', runId: step.runId, invocationRecordId });
  const signed = await signStepSessionCalls(input, kept);
  if (!signed) return unavailable;
  const { openRestrictedDaemonSession } = await import('@/daemon/spawn/resolveRestrictedDaemonSessionAttach');
  const session = await openRestrictedDaemonSession({ sessionId, binding: start.binding, authority: signed.authority, token: credentials.token,
    sessionKeyDigest: kept.scopedSessionRequester.sessionKeyDigest });
  if (!session) return unavailable;
  const crypto = resolveSessionTransportContextFromMaterial(session);
  if (!crypto.ok) return unavailable;
  return { ok: true as const, session, authorization: signed.authorization,
    target: { ...crypto, sessionId, rawSession: session.rawSession, accountEncryptionCurrentness: null, signedWorkflowInputLocalId } };
}
