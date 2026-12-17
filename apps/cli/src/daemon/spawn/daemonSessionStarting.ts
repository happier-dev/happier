import { randomUUID } from 'node:crypto';
import { readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

import { applySessionLifecycle } from '@/agent/runtime/identity/metadata/sessionLifecycle';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { configuration } from '@/configuration';
import type { StoredCredentials } from '@/persistence';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { fetchSessionByIdCompat, lookupSessionsByTags } from '@/session/transport/http/sessionsHttp';
import { readTerminalHostAttachmentState } from '@/terminal/attachment/terminalAttachmentInfo';
import { logger } from '@/ui/logger';
import { writeJsonAtomic } from '@/utils/fs/writeJsonAtomic';

import { probeSessionRunnerPresence } from '../sessions/isSessionRunnerActive';
import type { TrackedSession } from '../types';

const startingSchema = z.strictObject({
  tag: z.string().min(1),
  accountId: z.string().min(1),
  machineId: z.string().min(1),
  startingAt: z.number().int().nonnegative(),
});
type Starting = z.infer<typeof startingSchema>;

const preparing = new Set<string>();
const startDirectory = () => join(configuration.activeServerDir, 'starting-sessions');

async function stopStarting(input: Readonly<{
  credentials: StoredCredentials;
  session: NonNullable<Awaited<ReturnType<typeof fetchSessionByIdCompat>>>;
  startingAt: number;
  machineId?: string;
  isStillStopped?: () => Promise<boolean>;
}>): Promise<boolean> {
  const { credentials, session, startingAt } = input;
  const stoppedAt = Math.max(startingAt, Date.now());
  let held = false;
  await updateSessionMetadataWithRetry({
    token: credentials.token, credentials, rawSession: session, sessionId: session.id,
    updater: async metadata => {
      held = false;
      if (metadata.lifecycleState !== 'starting' || metadata.lifecycleStateSince !== startingAt
        || (input.machineId && metadata.machineId !== input.machineId)) return metadata;
      if (input.isStillStopped && !await input.isStillStopped()) {
        held = true;
        return metadata;
      }
      return applySessionLifecycle(metadata, 'stopped', stoppedAt);
    },
  });
  return !held;
}

export type DaemonSessionStarting = Readonly<{
  /** Retire an exactly observed refusal or exit, while the birth's Account is still held. */
  settle: (sessionId: string) => Promise<void>;
  releasePreparation: () => void;
}>;

/** Record the one tag that can recover this owner write if the daemon stops before a child exists. */
export async function beginDaemonSessionStarting(input: Readonly<{
  credentials: StoredCredentials;
  tag: string;
  machineId?: string;
  startingAt: number;
}>): Promise<DaemonSessionStarting & Readonly<{ discard: () => Promise<void> }>> {
  const { credentials, startingAt, machineId } = input;
  const accountId = readAccountIdFromToken(credentials.token);
  const serverHttpBaseUrl = resolveServerHttpBaseUrl();
  const path = accountId && machineId ? join(startDirectory(), `${randomUUID()}.json`) : null;
  const releasePreparation = () => { if (path) preparing.delete(path); };
  const discard = async () => {
    releasePreparation();
    if (path) await rm(path, { force: true });
  };
  if (path && accountId && machineId) {
    preparing.add(path);
    try {
      await writeJsonAtomic(path, { tag: input.tag, accountId, machineId, startingAt } satisfies Starting);
    } catch (error) {
      releasePreparation();
      throw error;
    }
  }
  return {
    releasePreparation,
    discard,
    settle: async sessionId => {
      try {
        await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => settleObservedEnd({
          credentials, sessionId, machineId, startingAt,
        }));
        await discard();
      } catch {
        // The failure/exit already happened. Retain the exact tag for reconnect.
        releasePreparation();
        logger.warn('[DAEMON RUN] Starting lifecycle settlement remains pending', { sessionId });
      }
    },
  };
}

async function settleObservedEnd(input: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  machineId?: string;
  startingAt: number;
}>): Promise<void> {
  const session = await fetchSessionByIdCompat({
    token: input.credentials.token, sessionId: input.sessionId, reason: 'session-control',
  });
  if (session?.id === input.sessionId) await stopStarting({ ...input, session });
}

/** Run on the authenticated Machine edge with the incumbent Account and its local runner evidence. */
export async function reconcileDaemonSessionStarting(input: Readonly<{
  credentials: StoredCredentials;
  machineId: string;
  isShuttingDown: () => boolean;
  isSessionAlreadyRunning: (sessionId: string) => Promise<boolean>;
  isSessionRespawnPending?: (sessionId: string) => boolean;
  readTrackedSessions?: () => Iterable<TrackedSession>;
}>): Promise<void> {
  const { credentials, machineId } = input;
  const accountId = readAccountIdFromToken(credentials.token);
  if (!accountId) return;
  const directory = startDirectory();
  const files = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const file of files) {
    if (input.isShuttingDown()) return;
    if (!/^[\da-f-]{36}\.json$/u.test(file)) continue;
    const path = join(directory, file);
    if (preparing.has(path)) continue;
    try {
      const parsed = startingSchema.safeParse(JSON.parse(await readFile(path, 'utf8')));
      if (!parsed.success || parsed.data.accountId !== accountId || parsed.data.machineId !== machineId) continue;
      const { tag, startingAt } = parsed.data;
      const result = await lookupSessionsByTags({ token: credentials.token, tags: [tag] });
      if (result.state !== 'available' || input.isShuttingDown() || preparing.has(path)) continue;
      const [session] = result.sessions;
      if (result.sessions.length > 1) continue;
      if (!session) {
        await rm(path, { force: true });
        continue;
      }
      const serverHttpBaseUrl = resolveServerHttpBaseUrl();
      const mayRetire = () => !input.isShuttingDown() && !preparing.has(path)
        && !input.isSessionRespawnPending?.(session.id);
      const isStillStopped = async () => {
        if (!mayRetire()) return false;
        const tracked = [...input.readTrackedSessions?.() ?? []].filter(candidate =>
          candidate.happySessionId === session.id || candidate.spawnOptions?.existingSessionId === session.id);
        const presence = await probeSessionRunnerPresence({ sessionId: session.id, trackedSessions: tracked });
        if (!mayRetire()) return false;
        if (presence.state !== 'runner_absent') {
          const [runner] = tracked;
          if (!runner || tracked.length !== 1 || presence.state !== 'runner_present') return false;
          // A live adopted runner can still die before it replaces Starting.
          // Its exact exit owner now carries the same settlement as a fresh runner.
          runner.settleDaemonSessionStarting ??= async () => {
            try {
              await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => settleObservedEnd({
                credentials, sessionId: session.id, startingAt, machineId,
              }));
              await rm(path, { force: true });
            } catch {
              logger.warn('[DAEMON RUN] Starting lifecycle settlement remains pending', { sessionId: session.id });
            }
          };
          return false;
        }
        if (!input.readTrackedSessions && await input.isSessionAlreadyRunning(session.id)) return false;
        const attachment = await readTerminalHostAttachmentState({
          happyHomeDir: configuration.happyHomeDir, sessionId: session.id,
        });
        return attachment.status === 'absent' && mayRetire();
      };
      if (await stopStarting({ credentials, session, startingAt, machineId, isStillStopped })) {
        await rm(path, { force: true });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        logger.warn('[DAEMON RUN] Could not reconcile a retained Starting lifecycle');
      }
    }
  }
}
