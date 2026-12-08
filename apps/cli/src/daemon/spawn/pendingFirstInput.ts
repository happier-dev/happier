import { buildSpawnedFirstTurnLocalId } from '@happier-dev/protocol/sessions/messages/spawnedFirstTurn';
import type {
  SessionInputRequest,
  SessionMessageProvenance,
} from '@happier-dev/protocol';

import { measureSessionLaunchPhase } from '@/session/creation/sessionLaunchTiming';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { buildAgentRuntimeFirstInputAdmissionV1 } from '@/session/services/sessionInputAdmissionIdentity';
import { resolveSessionUserMessageRequestedAction } from '@/session/services/resolveSessionUserMessageRequestedAction';

export const HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY = 'HAPPIER_DAEMON_PENDING_FIRST_INPUT';

export type PendingFirstInput = Readonly<{
  text: string;
  localId: string;
  meta?: Record<string, unknown>;
  inputAdmission?: Readonly<{
    provenance: SessionMessageProvenance;
    request: SessionInputRequest;
  }>;
}>;

function requireNonBlank(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Pending first input ${field} must not be blank`);
  }
  return value;
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new Error(`Pending first input ${field} must be a string`);
  }
  return value;
}

export function createPendingFirstInput(params: Readonly<{
  text: string;
  spawnNonce: string;
}>): PendingFirstInput {
  const text = requireNonBlank(params.text, 'text');
  const spawnNonce = requireNonBlank(params.spawnNonce, 'spawn nonce');
  const localId = buildSpawnedFirstTurnLocalId(spawnNonce);
  if (!localId) {
    throw new Error('Pending first input spawn nonce must not be blank');
  }
  return Object.freeze({ text, localId });
}

export function serializePendingFirstInputForEnv(input: PendingFirstInput): string {
  return JSON.stringify({
    text: requireString(input.text, 'text'),
    localId: requireNonBlank(input.localId, 'localId'),
    ...(input.meta ? { meta: input.meta } : {}),
    ...(input.inputAdmission ? { inputAdmission: input.inputAdmission } : {}),
  });
}

export function readPendingFirstInputFromEnv(
  env: NodeJS.ProcessEnv = sessionProcessEnvironment(),
): PendingFirstInput | null {
  const raw = env[HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY];
  if (raw === undefined) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new Error('Pending first input handoff is malformed');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Pending first input handoff is malformed');
  }
  const value = parsed as Record<string, unknown>;
  return Object.freeze({
    text: requireString(value.text, 'text'),
    localId: requireNonBlank(value.localId, 'localId'),
    ...(value.meta && typeof value.meta === 'object' && !Array.isArray(value.meta)
      ? { meta: value.meta as Record<string, unknown> }
      : {}),
    ...(value.inputAdmission && typeof value.inputAdmission === 'object' && !Array.isArray(value.inputAdmission)
      ? { inputAdmission: value.inputAdmission as PendingFirstInput['inputAdmission'] }
      : {}),
  });
}

export function clearPendingFirstInputFromEnv(env: NodeJS.ProcessEnv = sessionProcessEnvironment()): void {
  delete env[HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY];
}

export type PendingFirstInputCommitter = Readonly<{
  hasPendingInput: boolean;
  commit(session: Pick<ApiSessionClient, 'enqueueSessionUserMessage'> & Partial<Pick<ApiSessionClient, 'sessionId'>>): Promise<void>;
}>;

export function createPendingFirstInputCommitter(
  params: Readonly<{ env?: NodeJS.ProcessEnv }> = {},
): PendingFirstInputCommitter {
  const env = params.env ?? sessionProcessEnvironment();
  const pendingFirstInput = readPendingFirstInputFromEnv(env);
  let committed = pendingFirstInput === null;
  let inFlight: Promise<void> | null = null;

  return Object.freeze({
    get hasPendingInput() {
      return !committed;
    },
    commit: (session) => {
      if (committed || pendingFirstInput === null) return Promise.resolve();
      if (inFlight) return inFlight;

      const attempt = (async () => {
        await measureSessionLaunchPhase('first_input_admission', { sessionId: session.sessionId }, () => session.enqueueSessionUserMessage({
          text: pendingFirstInput.text,
          localId: pendingFirstInput.localId,
          meta: {
            source: 'ui',
            sentFrom: 'cli',
            ...(pendingFirstInput.meta ?? {}),
          },
          inputAdmission: pendingFirstInput.inputAdmission
            ?? buildAgentRuntimeFirstInputAdmissionV1(),
          requestedAction: resolveSessionUserMessageRequestedAction({ deliveryIntent: 'runtime_bootstrap' }),
        }));
        committed = true;
        clearPendingFirstInputFromEnv(env);
      })();
      const tracked = attempt.finally(() => {
        if (inFlight === tracked) inFlight = null;
      });
      inFlight = tracked;
      return tracked;
    },
  });
}
