import type { ManagedSessionDirectories } from '@/session/creation/managedSessionDirectories';
import type { StopSessionOptions } from './stopSession';
import type { StopSessionResult } from './stopSessionContract';
import { logger } from '@/ui/logger';
import { removeGitTurnIdentity } from '@/scm/gitTurnIdentity';
import { forgetStoppedSessionLaunchEnvironment, projectSessionRespawnEnvironmentOwner } from '../sessionRegistry';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { retireRequesterSessionCredentialCustody } from '../sessionEncryption/requesterSessionCredentials';

type Unsubscribe = () => void;
type Subscribe<T> = (listener: (change: T) => void | Promise<void>) => Unsubscribe;

type CreationSessionLookup = (args: Readonly<{
  token: string;
  tags: readonly string[];
}>) => Promise<
  | Readonly<{ state: 'available'; sessions: readonly Readonly<{ id: string }>[] }>
  | Readonly<{ state: 'unavailable' }>
>;

type ManagedSessionDirectoryRemovalParams = Readonly<{
  directories: Pick<ManagedSessionDirectories,
    'listRecords' | 'bind'>;
  token: string;
  machineId?: string;
  stopSession: (sessionId: string, options?: Pick<StopSessionOptions, 'deletedFromBoundHome'>) => Promise<StopSessionResult>;
  readBoundHomeId?: () => string | null;
  purgeBrowserStorageForSessionDeleted?: (sessionId: string) => Promise<void>;
  onSessionDeletedChange: Subscribe<Readonly<{ sessionId: string; deletedFromHomeId?: string }>>;
  onSessionAccessReset: Subscribe<Readonly<{ cursor: number }>>;
  lookupCreationSessions?: CreationSessionLookup;
  requesterCustody?: Readonly<{
    happyHomeDir: string;
    serverId: string;
  }>;
}>;

export async function subscribeManagedSessionDirectoryRemoval(
  params: ManagedSessionDirectoryRemovalParams,
): Promise<Unsubscribe> {
  const lookupCreationSessions: CreationSessionLookup = params.lookupCreationSessions
    ?? (async (args) => {
      const { lookupSessionsByTags } = await import('@/session/transport/http/sessionsHttp');
      return await lookupSessionsByTags(args);
    });

  const respawnEnvironmentOwner = projectSessionRespawnEnvironmentOwner(readAccountIdFromToken(params.token), params.machineId);
  const unsubscribes = [
    params.onSessionDeletedChange(async ({ sessionId, deletedFromHomeId }) => {
      // Home inactivity is not physical death: an automatic successor can still
      // own this Session, including one with an ordinary (unmanaged) directory.
      // Stop fences pending launches as well as retiring every tracked runner.
      // Keep failed runner retirement inside the deletion cursor's replay custody.
      const stopped = deletedFromHomeId && deletedFromHomeId === params.readBoundHomeId?.()
        ? await params.stopSession(sessionId, { deletedFromBoundHome: true })
        : await params.stopSession(sessionId);
      if (stopped.status !== 'stopped' && stopped.status !== 'not_found') {
        throw new Error('deleted_session_runner_retirement_incomplete');
      }
      if (respawnEnvironmentOwner) await forgetStoppedSessionLaunchEnvironment(sessionId, respawnEnvironmentOwner);
      // Inactive Sessions have no child-exit signal to release their Browser storage.
      await params.purgeBrowserStorageForSessionDeleted?.(sessionId);
      await removeGitTurnIdentity(sessionId);
      const retained = (await params.directories.listRecords({ includeTrashed: true }))
        .some(record => record.sessionId === sessionId);
      if (retained) {
        // Raw legacy Home DELETE removed metadata only. Original requester
        // authority is gone; keep bytes and custody for explicit Storage recovery.
        logger.warn('[MANAGED SESSION DIRECTORY] Checkout retained for Storage recovery', { sessionId });
        return;
      }
      if (params.requesterCustody
        && !await retireRequesterSessionCredentialCustody({ ...params.requesterCustody, sessionId }, 'session_deleted')) {
        throw new Error('requester_session_custody_unavailable');
      }
    }),
  ];
  const dispose = (): void => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };

  try {
    // Bootstrap runs this before the Account-change carrier connects and before
    // this daemon admits fresh spawns. Handoff abort retains its own custody.
    for (const record of await params.directories.listRecords()) {
      if (record.pendingRemoval || record.origin !== 'creation' || record.sessionId !== null || record.sessionCreationTag === null) continue;
      try {
        const lookup = await lookupCreationSessions({ token: params.token, tags: [record.sessionCreationTag] });
        if (lookup.state === 'unavailable') throw new Error('managed_session_creation_lookup_unavailable');
        if (lookup.sessions.length > 1) throw new Error('managed_session_creation_lookup_ambiguous');
        const session = lookup.sessions[0];
        if (session) {
          await params.directories.bind({ allocationId: record.allocationId, sessionId: session.id });
        }
        // A grantee owns its conversation even when it runs on this Machine.
        // This daemon Account's tag lookup cannot prove another Account's
        // creation was deleted; retain its files for normal resume binding.
      } catch (error) {
        logger.warn('[MANAGED SESSION DIRECTORY] Startup reconciliation pending', { allocationId: record.allocationId, error });
      }
    }
  } catch (error) {
    logger.warn('[MANAGED SESSION DIRECTORY] Startup cleanup unavailable', { error });
  }
  // Startup and visibility resets never authorize a new destructive effect.
  return dispose;
}
