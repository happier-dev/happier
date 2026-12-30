import { randomUUID } from 'node:crypto';
import { buildTrustedHostSessionInputAdmissionV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { StoredCredentials } from '@/persistence';
import { resolveSessionMessageAdmissionTimeoutMs } from '@/session/transport/shared/sessionTimeouts';
import { sendSessionMessage } from '@/session/services/sendSessionMessage';

export function formatUnsentSessionMessage(sessionId: string, reason: string): string {
  return `Your message was not sent (${reason}). The Session ${sessionId} exists without it.`;
}

/** Text typed after the Agent's name waits in the Session that this terminal is about to run. */
export async function sendTypedSessionInput(input: Readonly<{
  credentials: StoredCredentials; sessionId: string; text: string; signal?: AbortSignal;
}>): Promise<void> {
  const sent = await sendSessionMessage({
    credentials: input.credentials, idOrPrefix: input.sessionId, message: input.text, localId: randomUUID(),
    wait: false, timeoutMs: resolveSessionMessageAdmissionTimeoutMs(), resumeInactiveSession: false, explicitMessageSend: true,
    inputAdmission: buildTrustedHostSessionInputAdmissionV1('cli'),
    // This terminal starts the Session, so the message must not ask the computer's daemon for a start.
    requestedAction: { v: 1, kind: 'enqueue' },
    ...(input.signal ? { signal: input.signal } : {}),
  });
  if (sent.ok && sent.admissionResult.status !== 'rejected' && sent.admissionResult.status !== 'outcomeUnknown') return;
  const reason = !sent.ok ? sent.message ?? sent.code : 'code' in sent.admissionResult ? sent.admissionResult.code : 'unknown';
  throw new Error(formatUnsentSessionMessage(input.sessionId, reason));
}
