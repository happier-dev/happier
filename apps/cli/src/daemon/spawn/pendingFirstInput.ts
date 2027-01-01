import { createHash } from 'node:crypto';
import {
  PendingFirstInputV1Schema,
  createFirstMessageTitleMetadataUpdater,
  createSessionTitleMetadataUpdater,
  hasSessionTitleInMetadata,
  readFirstMessageTitle,
  type PendingFirstInputV1,
} from '@happier-dev/protocol';

import type { Metadata } from '@/api/types';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import { readInitialSessionTitleFromEnv } from '@/agent/runtime/sessionAttach';
import { resolveSessionUserMessageRequestedAction } from '@/session/services/resolveSessionUserMessageRequestedAction';
import { logger } from '@/ui/logger';

export const HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY = 'HAPPIER_DAEMON_PENDING_FIRST_INPUT';

export type PendingFirstInput = Readonly<PendingFirstInputV1>;

function requireNonBlank(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Pending first input ${field} must not be blank`);
  }
  return value;
}

export function createPendingFirstInput(params: Readonly<{
  text: string;
  spawnNonce: string;
}>): PendingFirstInput {
  const text = requireNonBlank(params.text, 'text');
  const spawnNonce = requireNonBlank(params.spawnNonce, 'spawn nonce').trim();
  const identity = createHash('sha256')
    .update('happier:pending-first-input:v1\0', 'utf8')
    .update(spawnNonce, 'utf8')
    .digest('hex');
  return Object.freeze({ text, localId: `spawn-first:${identity}` });
}

export function serializePendingFirstInputForEnv(input: PendingFirstInput): string {
  return JSON.stringify(PendingFirstInputV1Schema.parse(input));
}

export function readPendingFirstInputFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): PendingFirstInput | null {
  const raw = env[HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY];
  if (raw === undefined) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new Error('Pending first input handoff is malformed');
  }
  const result = PendingFirstInputV1Schema.safeParse(parsed);
  if (!result.success) {
    throw new Error('Pending first input handoff is malformed');
  }
  return Object.freeze(result.data);
}

export function clearPendingFirstInputFromEnv(env: NodeJS.ProcessEnv = process.env): void {
  delete env[HAPPIER_DAEMON_PENDING_FIRST_INPUT_ENV_KEY];
}

export type PendingFirstInputCommitter = Readonly<{
  hasPendingInput: boolean;
  prepareNewSessionMetadata(metadata: Metadata): Metadata;
  seedResumedConversationTitle(session: Pick<ApiSessionClient, 'updateMetadata'>): Promise<void>;
  commit(session: Pick<ApiSessionClient, 'enqueueSessionUserMessage'>, signal?: AbortSignal): Promise<void>;
}>;

export async function createPendingFirstInputCommitter(
  env: NodeJS.ProcessEnv = process.env,
  options?: Readonly<{
    existingSession?: boolean;
    /** Reads the name of the provider conversation a new Session resumes. Only called when the launch does not name it. */
    readResumedConversationTitle?: () => Promise<string | null>;
  }>,
): Promise<PendingFirstInputCommitter> {
  const initialTitle = await readInitialSessionTitleFromEnv(env);
  const pendingFirstInput = readPendingFirstInputFromEnv(env);
  const directive = pendingFirstInput && !options?.existingSession ? readFirstMessageTitle(pendingFirstInput.text) : null;
  const title = options?.existingSession ? null : initialTitle ?? directive?.title;
  const applyInitialTitle = title ? createFirstMessageTitleMetadataUpdater(title) : null;
  let committed = pendingFirstInput === null;
  let inFlight: Promise<void> | null = null;

  return Object.freeze({
    get hasPendingInput() {
      return !committed;
    },
    prepareNewSessionMetadata: (metadata) => applyInitialTitle ? applyInitialTitle(metadata) : metadata,
    seedResumedConversationTitle: async (session) => {
      if (options?.existingSession || title || !options?.readResumedConversationTitle) return;
      try {
        const resumedTitle = await options.readResumedConversationTitle();
        if (!resumedTitle) return;
        const writeTitle = createSessionTitleMetadataUpdater({ title: resumedTitle });
        await session.updateMetadata(metadata =>
          hasSessionTitleInMetadata(metadata) ? metadata : writeTitle(metadata),
        );
      } catch {
        logger.infoFile('Failed to seed the resumed conversation title');
      }
    },
    commit: (session, signal) => {
      if (committed || pendingFirstInput === null) return Promise.resolve();
      if (inFlight) return inFlight;

      const attempt = (async () => {
        signal?.throwIfAborted();
        const text = directive?.body ?? pendingFirstInput.text;
        const result = text ? await session.enqueueSessionUserMessage({
          text,
          localId: pendingFirstInput.localId,
          meta: { ...pendingFirstInput.meta, source: 'ui', sentFrom: 'cli' },
          requestedAction: resolveSessionUserMessageRequestedAction({ deliveryIntent: 'runtime_bootstrap' }),
          firstInput: signal ? { signal } : {},
        }) : undefined;
        if (result?.recoveryBlocked) {
          throw new Error(`Pending first input was blocked: ${result.recoveryBlocked.status}`);
        }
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
