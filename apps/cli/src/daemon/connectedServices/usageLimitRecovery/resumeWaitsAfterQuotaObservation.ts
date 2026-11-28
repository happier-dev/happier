import {
  readProviderAccountUsageRecordIdsFromMetadata,
  readSessionUsageLimitRecoveryForIssue,
  SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY,
  type ProviderAccountUsageSnapshotV1,
  type SessionUsageLimitRecoveryV1,
} from '@happier-dev/protocol';

import type { Credentials } from '@/persistence';
import { resolveMachineControlLocalityProof } from '@/session/machineControlLocality';
import { tryDecryptSessionMetadata } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionsPage, type RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { readLatestUsageLimitFailureIssue } from '@/session/usageLimitRecoveryControls/readLatestUsageLimitFailureIssue';

import type { ProviderAccountUsageStore } from '../accountUsage/store';
import { provesEarlyQuotaRecovery } from './selectEarlyQuotaRecovery';

export async function resumeWaitsAfterQuotaObservation(input: Readonly<{
  credentials: Credentials;
  machineId: string;
  host: string;
  homeDir: string;
  snapshot: ProviderAccountUsageSnapshotV1;
  store: Pick<ProviderAccountUsageStore, 'resolveRecordId' | 'resolveBySource'>;
  isAvailable: () => boolean;
  resume: (session: RawSessionRecord, metadata: Record<string, unknown>, recovery: SessionUsageLimitRecoveryV1,
    observation: ProviderAccountUsageSnapshotV1) => Promise<unknown>;
  onError: (error: unknown) => void;
  fetchPage?: typeof fetchSessionsPage;
}>): Promise<void> {
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  while (input.isAvailable()) {
    const page = await (input.fetchPage ?? fetchSessionsPage)({ token: input.credentials.token, cursor, limit: 200 });
    for (const session of page.sessions as readonly RawSessionRecord[]) {
      if (!input.isAvailable()) return;
      if (session.archivedAt != null || session.latestTurnStatus !== 'failed') continue;
      const issue = readLatestUsageLimitFailureIssue(session);
      if (!issue?.usageLimit || issue.usageLimit.recoverability !== 'wait'
        || issue.provider !== input.snapshot.providerId) continue;
      const metadata = tryDecryptSessionMetadata({ credentials: input.credentials, rawSession: session });
      if (!metadata) continue;
      const recovery = readSessionUsageLimitRecoveryForIssue(metadata[SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY], issue);
      if (!recovery) continue;

      const auth = recovery.selectedAuth;
      const records = readProviderAccountUsageRecordIdsFromMetadata(metadata);
      const linkedRecord = records.map(input.store.resolveRecordId)
        .find((record) => record?.recordId === input.snapshot.recordId);
      const source = auth.kind === 'profile'
        ? { serviceId: auth.serviceId, profileId: auth.profileId, bindingKind: 'profile' as const }
        : auth.kind === 'group' && auth.profileId
          ? { serviceId: auth.serviceId, profileId: auth.profileId, bindingKind: 'group_member' as const, groupId: auth.groupId }
          : null;
      const current = linkedRecord ?? (auth.kind !== 'native' && source
        ? input.store.resolveBySource(source)
        : null);
      if (!current || current.recordId !== input.snapshot.recordId || current.state !== 'loaded_data' || current.source === 'cached') continue;
      if (!provesEarlyQuotaRecovery({
        intent: recovery, meters: current.meters, fetchedAtMs: current.fetchedAtMs,
        staleAfterMs: current.staleAfterMs, nowMs: Date.now(), occurredAtMs: issue.occurredAt,
        effectiveMeterId: issue.usageLimit.effectiveMeterId, providerLimitId: issue.usageLimit.providerLimitId,
      })) continue;

      try {
        if (!await resolveMachineControlLocalityProof({
          sessionMachineId: metadata.machineId ?? session.machineId, currentMachineId: input.machineId,
          sessionHost: metadata.host ?? session.host, sessionHomeDir: metadata.homeDir ?? session.homeDir,
          currentMachineHost: input.host, currentMachineHomeDir: input.homeDir, credentials: input.credentials,
        }) || !input.isAvailable()) continue;
        await input.resume(session, metadata, recovery, current);
      } catch (error) {
        input.onError(error);
      }
    }
    if (!page.hasNext || !page.nextCursor || seenCursors.has(page.nextCursor)) return;
    seenCursors.add(page.nextCursor);
    cursor = page.nextCursor;
  }
}
