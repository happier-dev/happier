import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { readConnectedServiceMaterializationIdentityV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/connectedServiceMaterializationIdentityV1';

import type { StoredCredentials } from '@/persistence';
import { fetchSessionsPage } from '@/session/transport/http/sessionsHttp';
import { readSessionRowsPredecessorHistory, tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import { withCliReadRecoveryHistory } from '@/api/client/accountKvJsonTransport';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol';
import type { RecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';

type SessionRowWithMetadata = Readonly<{
  id?: unknown;
  active?: unknown;
  archivedAt?: unknown;
  metadata?: unknown;
  metadataLayoutVersion?: unknown;
  effectiveAccess?: unknown;
  share?: unknown;
  ownerMetadata?: unknown;
  dataEncryptionKey?: unknown;
  encryptionMode?: unknown;
}>;

type FetchSessionsPage = (params: Readonly<{
  token: string;
  cursor?: string;
  limit?: number;
  archivedOnly?: boolean;
}>) => Promise<Readonly<{
  sessions: ReadonlyArray<SessionRowWithMetadata>;
  nextCursor: string | null;
  hasNext: boolean;
  metadataUpgradeRequiredCount?: number;
}>>;

type DecryptSessionMetadata = (input: Readonly<{
  credentials: StoredCredentials;
  rawSession: SessionRowWithMetadata;
  accountEncryptionMode: AccountEncryptionCurrentnessResponse['mode'];
  /** The read's recovery history, for a Session written before a recovery-key replacement. */
  predecessorHistory?: RecoverySelectedResealHistory;
}>) => Record<string, unknown> | null;

const DEFAULT_PAGE_LIMIT = 200;

function retentionUnavailable(): Error & { code: string } {
  return Object.assign(new Error('Connected-service Session home references could not be fully read'), {
    code: 'connected_service_home_retention_unavailable',
  });
}

export async function readRetainedConnectedServiceMaterializationKeys(params: Readonly<{
  credentials: StoredCredentials;
  fetchSessionsPage?: FetchSessionsPage;
  decryptSessionMetadata?: DecryptSessionMetadata;
  getAccountEncryptionCurrentness?: () => Promise<AccountEncryptionCurrentnessResponse>;
  pageLimit?: number;
}>): Promise<ReadonlyArray<string>> {
  const fetchPage = params.fetchSessionsPage ?? fetchSessionsPage;
  const decryptMetadata = params.decryptSessionMetadata ?? tryDecryptSessionOwnerMetadataView;
  const pageLimit = typeof params.pageLimit === 'number' && Number.isFinite(params.pageLimit)
    ? Math.max(1, Math.trunc(params.pageLimit))
    : DEFAULT_PAGE_LIMIT;
  const retainedKeys: string[] = [];
  const seenKeys = new Set<string>();
  const accountEncryptionCurrentness = await (
    params.getAccountEncryptionCurrentness
    ?? (async () => await readAccountEncryptionCurrentnessForRead({ credentials: params.credentials, token: params.credentials.token }))
  )();

  // One lazy recovery-history lease for the whole read, from the currentness it already read: a page reads it only
  // for rows current custody cannot open, at most once across both buckets.
  return await withCliReadRecoveryHistory({ credentials: params.credentials, admittedCurrentness: accountEncryptionCurrentness },
  async history => {
    const accountEncryptionMode = accountEncryptionCurrentness.mode;
    const collectKeysForBucket = async (archivedOnly: boolean): Promise<string[]> => {
      const bucketKeys: string[] = [];
      const seenCursors = new Set<string>();
      let cursor: string | undefined;
      while (true) {
        const page = await fetchPage({
          token: params.credentials.token,
          ...(cursor ? { cursor } : {}),
          ...(archivedOnly ? { archivedOnly: true } : {}),
          limit: pageLimit,
        });
        if (page.metadataUpgradeRequiredCount) throw retentionUnavailable();
        const ownerCandidates = page.sessions.filter(row => readSessionAccessProjectionRoleV1(row) !== 'recipient');
        const opened = ownerCandidates.map(row => decryptMetadata({
          credentials: params.credentials,
          rawSession: row,
          accountEncryptionMode,
        }));
        const unopened = ownerCandidates.filter((_row, index) => !opened[index]);
        const predecessorHistory = unopened.length === 0 ? undefined : await readSessionRowsPredecessorHistory({
          credentials: params.credentials, accountEncryptionMode, rows: unopened, history });
        for (const [index, row] of ownerCandidates.entries()) {
          const metadata = opened[index] ?? (predecessorHistory ? decryptMetadata({
            credentials: params.credentials,
            rawSession: row,
            accountEncryptionMode,
            predecessorHistory,
          }) : null);
          if (!metadata) throw retentionUnavailable();
          const identity = readConnectedServiceMaterializationIdentityV1FromMetadata(metadata);
          const key = typeof identity?.id === 'string' ? identity.id.trim() : '';
          if (key) bucketKeys.push(key);
        }
        if (!page.hasNext) break;
        if (!page.nextCursor || seenCursors.has(page.nextCursor)) throw retentionUnavailable();
        seenCursors.add(page.nextCursor);
        cursor = page.nextCursor;
      }
      return bucketKeys;
    };

    const [activeKeys, archivedKeys] = await Promise.all([
      collectKeysForBucket(false),
      collectKeysForBucket(true),
    ]);
    for (const key of activeKeys) {
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      retainedKeys.push(key);
    }
    for (const key of archivedKeys) {
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      retainedKeys.push(key);
    }

    return retainedKeys;
  });
}
