import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import type { TimedPendingResetStartV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';

import type { StoredCredentials } from '@/persistence';
import { resolveCliAccountContentStorageContext } from '@/api/client/accountKvJsonTransport';
import { listPendingQueueV2ResetStartDemands, readPendingResetStartsForSource } from '@/api/session/pendingQueueV2Transport';
import { runWithServerHttpBaseUrl, resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { deterministicStringify } from '@/utils/deterministicJson';
import { fetchSessionById } from '@/session/transport/http/sessionsHttp';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { readProviderAccountUsageHistoryWitnessV4, readProviderAccountUsageQuotaV4 } from '../accountUsage/readQuota';
import type { PendingResetStartDemand, PendingResetStartRecoveryPorts } from './UsageLimitRecoveryScheduler';

function readOnce<T>(reads: Map<string, Promise<T>>, key: string, read: () => Promise<T>): Promise<T> {
  const retained = reads.get(key);
  if (retained) return retained;
  const operation = read();
  reads.set(key, operation);
  return operation;
}

/** This computer's own person's holds go by their readings; it opens nothing of another person's, whose holds go by their time. */
export function createPendingResetStartRecoveryPorts(input: Readonly<{
  credentials: StoredCredentials;
  machineId: string;
  isCurrent: () => boolean;
  readTimed: PendingResetStartRecoveryPorts['readTimed'];
  release: (request: PendingResetStartDemand & Readonly<{ sessionId: string }> | TimedPendingResetStartV1) => Promise<void>;
  onError: (error: unknown) => void;
}>): PendingResetStartRecoveryPorts {
  const { credentials } = input;
  return {
    readTimed: async sessionId => input.isCurrent() ? await input.readTimed(sessionId) : [],
    releaseTimed: ({ sessionId, localId, resetAtMs }) => input.release({ sessionId, localId, resetAtMs }),
    withSession: async (sessionId, run, signal) => {
      signal?.throwIfAborted();
      if (!input.isCurrent()) return;
      await runWithServerHttpBaseUrl(resolveServerHttpBaseUrl(), async () => {
        const openOwnSession = async () => {
          const [authorityRead, sessionRead] = await Promise.allSettled([
            resolveCliAccountContentStorageContext({ credentials, signal }),
            (async () => {
              signal?.throwIfAborted();
              return await fetchSessionById({ reason: 'session-control', token: credentials.token, sessionId, signal });
            })(),
          ]);
          signal?.throwIfAborted();
          if (authorityRead.status === 'rejected') throw authorityRead.reason;
          if (sessionRead.status === 'rejected') throw sessionRead.reason;
          const authority = authorityRead.value;
          const rawSession = sessionRead.value;
          if (!rawSession || rawSession.id !== sessionId
            || readSessionAccessProjectionRoleV1(rawSession) !== 'owner' || rawSession.archivedAt != null) return null;
          const metadata = tryDecryptSessionOwnerMetadataView({ credentials, rawSession, accountEncryptionMode: authority.mode });
          if (metadata?.machineId !== input.machineId) return null;
          // These shared readers retain cancellation between HTTP phases;
          // Session currentness was already decided at this wake's admission.
          return { credentials, accountMode: authority.mode, material: authority.material ?? undefined,
            readPredecessorHistory: authority.readPredecessorHistory, signal,
            assertCurrent: async () => { signal?.throwIfAborted(); } };
        };
        // Most Sessions hold no message.
        let ownSession: ReturnType<typeof openOwnSession> | undefined;
        const readOwnSession = () => ownSession ??= openOwnSession();
        const authorityBySource = new Map<string, Promise<ReadonlySet<string>>>();
        const witnesses = new Map<string, Promise<Awaited<ReturnType<typeof readProviderAccountUsageHistoryWitnessV4>> | null>>();
        const currents = new Map<string, Promise<Awaited<ReturnType<typeof readProviderAccountUsageQuotaV4>>['current'] | null>>();
        await run({
          read: async () => {
            signal?.throwIfAborted();
            return await listPendingQueueV2ResetStartDemands({ token: credentials.token, sessionId, signal });
          },
          readAuthority: async demand => {
            signal?.throwIfAborted();
            if (!await readOwnSession()) return false;
            const { source } = demand.reset;
            const authorities = await readOnce(authorityBySource, deterministicStringify(source), async () => {
              const projection = await readPendingResetStartsForSource({ token: credentials.token, source, signal });
              return new Set(projection.entries
                .filter(entry => entry.sessionId === sessionId && entry.authorityCurrent)
                .map(entry => deterministicStringify([entry.localId, entry.reset])));
            });
            return authorities.has(deterministicStringify([demand.localId, demand.reset]));
          },
          readWitness: ({ recordId, witness }) => readOnce(witnesses, deterministicStringify({ recordId, witness }),
            async () => {
              const options = await readOwnSession();
              return options && await readProviderAccountUsageHistoryWitnessV4({ recordId, witness }, options);
            }),
          readCurrent: ({ source }) => readOnce(currents, deterministicStringify(source),
            async () => {
              const options = await readOwnSession();
              return options && (await readProviderAccountUsageQuotaV4({ source }, { ...options, includePendingWork: false })).current;
            }),
          release: async demand => {
            signal?.throwIfAborted();
            // Installed Machine owner rechecks exact retained target and Pending CAS.
            await input.release({ sessionId, localId: demand.localId, reset: demand.reset });
          },
        });
      });
    },
    onError: input.onError,
  };
}
