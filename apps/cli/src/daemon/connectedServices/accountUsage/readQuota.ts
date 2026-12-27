import { assertProviderAccountUsagePageProjectionIdentityV1, ConnectedServiceQuotaGetInputV1Schema, createProviderAccountUsageRecoveryReader, openProviderAccountUsageRecordV4, openProviderAccountUsageHistoryPageV4, projectProviderAccountUsageQuotaReadV1, ProviderAccountUsageReadErrorV1, readProviderAccountUsagePaceHistoryV1, selectProviderAccountUsageHistoryEntriesV1, type ConnectedServiceQuotaGetInputV1, type ConnectedServiceQuotaGetResultV1, type ProviderAccountUsageHistoryRequestV1, type ProviderAccountUsageHistoryWitnessV1 } from '@happier-dev/protocol/connect/providerAccountUsageHistory';
import { deriveProviderAccountUsagePace, ProviderAccountUsageDerivationOperands, resolveProviderAccountUsageRecentHistoryRangesV1, sameProviderAccountUsagePaceWindow, type ProviderAccountUsagePaceV1 } from '@happier-dev/protocol/connect/deriveProviderAccountUsagePace';
import { openProviderAccountUsagePageProjectionReadV1 } from '@happier-dev/protocol/connect/providerAccountUsagePageProjectionCrypto';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { StoredCredentials } from '@/persistence';
import type { UsagePacingTargetsV1 } from '@happier-dev/protocol/account/settings/usagePacingPreferencesV1';
import { resolveQualifiedProviderAccountUsageSourceV4, readQualifiedProviderAccountUsageRecordV4, readQualifiedProviderAccountUsageHistoryV4, requestQualifiedProviderAccountUsageHistoryV4, type QualifiedProviderAccountUsageHeadV4 } from '@/api/client/qualifiedConnectedAccountApi';
import { AccountEncryptionMaterialUnavailableError } from '@/api/client/encryptionKey';
import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import type { AccountScopedContentCryptoMaterial } from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { ProviderAccountUsageRecordId } from '@happier-dev/protocol/connect/account-usage-primitives';
import type { PendingResetStartsReadInputV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { evaluatePendingResetStartReadinessV1 } from '@happier-dev/protocol/sessions/pending/pendingResetStartReadinessV1';
import { readPendingResetStartsForSource } from '@/api/session/pendingQueueV2Transport';
import axios from '@/api/client/credentialAxios';
import type { ProviderAccountUsageSnapshotV1 } from '@happier-dev/protocol/connect/account-usage-primitives';
import type { ProviderAccountUsageWaitingWorkV1 } from '@happier-dev/protocol/connect/providerAccountUsageHistory';
import { openProviderAccountUsageDaySummaryV1 } from '@happier-dev/protocol/connect/providerAccountUsageDaySummary';
import { readQualifiedProviderAccountUsageDaySummariesV4 } from '@/api/client/qualifiedConnectedAccountApi';

export type ProviderAccountUsageReadOptions = Readonly<{
  credentials: StoredCredentials;
  accountMode: 'plain' | 'e2ee';
  material?: AccountScopedContentCryptoMaterial;
  readPredecessorHistory?: Parameters<typeof createProviderAccountUsageRecoveryReader>[0];
  recoveryReader?: UsageRecoveryReader;
  readEnteredMonthlyPrice?: () => Promise<import('@happier-dev/protocol/connect/accountSubscription').ProviderAccountSubscriptionMonthlyPriceV1 | undefined>;
  signal?: AbortSignal;
  nowMs?: number;
  targets?: UsagePacingTargetsV1;
  assertCurrent?: () => void | Promise<void>;
  /** Usage needs a published source to distinguish absence from an unobserved record. */
  requirePublishedQuotaSource?: true;
  expectedCredentialIncarnation?: string;
  head?: QualifiedProviderAccountUsageHeadV4;
  /** Reset admission needs B evidence, without an Account-wide Pending read. */
  includePendingWork?: boolean;
  readPendingResetStarts?: typeof readPendingResetStartsForSource;
  readHistoryWitness?: typeof readProviderAccountUsageHistoryWitnessV4;
  authorizeRequest?: (request: Readonly<{ method: 'GET'; path: string }>) => Readonly<Record<string, string>> | null;
  authorizePendingReadRequest?: (request: Readonly<{ method: 'POST'; path: string; body: PendingResetStartsReadInputV1 }>) => Readonly<Record<string, string>> | null;
}>;

function resolveQuotaReadMaterial(options: ProviderAccountUsageReadOptions): AccountScopedContentCryptoMaterial | undefined {
  if (options.accountMode === 'plain') return undefined;
  const material = options.material;
  if (!material) throw new AccountEncryptionMaterialUnavailableError();
  return material;
}

type UsageRecoveryReader = ReturnType<typeof createProviderAccountUsageRecoveryReader>;
type UsageReadScope = ProviderAccountUsageReadOptions & Readonly<{ recoveryReader: UsageRecoveryReader }>;

async function withUsageRecovery<T>(options: ProviderAccountUsageReadOptions, run: (scope: UsageReadScope) => Promise<T>): Promise<T> {
  if (options.recoveryReader) return await run({ ...options, recoveryReader: options.recoveryReader });
  const recoveryReader = createProviderAccountUsageRecoveryReader(options.readPredecessorHistory);
  try { return await run({ ...options, recoveryReader }); }
  finally { recoveryReader.dispose(); }
}

function createUsageHistoryPageReader(recordId: ProviderAccountUsageRecordId, scope: UsageReadScope,
  material: AccountScopedContentCryptoMaterial | undefined) {
  const { recoveryReader, accountMode, signal, authorizeRequest } = scope;
  return async (history: ProviderAccountUsageHistoryRequestV1) => {
    const page = await readQualifiedProviderAccountUsageHistoryV4({ token: scope.credentials.token,
      query: { recordId, history }, signal, authorizeRequest, requestPurpose: 'connected-accounts:quota-qualification' });
    await scope.assertCurrent?.();
    if (!page) throw new ProviderAccountUsageReadErrorV1('provider_account_usage_content_unavailable');
    return await recoveryReader.open(predecessorHistory =>
      openProviderAccountUsageHistoryPageV4({ recordId, accountMode, material, page, predecessorHistory }));
  };
}

async function readCompleteUsageHistory(
  readPage: ReturnType<typeof createUsageHistoryPageReader>,
  range: ProviderAccountUsageHistoryRequestV1['range'],
) {
  const demand = { range, pageSize: 100 };
  const history = await readPage(demand);
  while (history.nextCursor) {
    const next = await readPage({ ...demand, cursor: history.nextCursor });
    for (const entry of next.entries) history.entries.push(entry);
    history.nextCursor = next.nextCursor;
  }
  return history;
}

type UsagePaceTransition = Readonly<{
  meterId: string;
  previous: ProviderAccountUsagePaceV1;
  current: ProviderAccountUsagePaceV1;
}>;

/** Project the two accepted observations with the exact current-window evidence used by Usage. */
export async function readProviderAccountUsagePaceTransitionV4(input: Readonly<{
  previous: ProviderAccountUsageSnapshotV1;
  current: ProviderAccountUsageSnapshotV1;
  nowMs: number;
}>, options: ProviderAccountUsageReadOptions): Promise<readonly UsagePaceTransition[]> {
  const { previous, current, nowMs } = input;
  if (previous.recordId !== current.recordId || previous.observedAtMs >= current.observedAtMs) return [];
  const operands = new ProviderAccountUsageDerivationOperands();
  // Point estimates only bound the read: history can invalidate a crossing,
  // while a monotonic curve cannot change either observation's pace ratio.
  const meters = current.meters.filter(({ meterId }) => {
    const before = deriveProviderAccountUsagePace({ snapshot: previous, meterId, nowMs: previous.observedAtMs }, operands);
    if (before.status !== 'available' || before.pace > 1) return false;
    const after = deriveProviderAccountUsagePace({ snapshot: current, meterId, nowMs }, operands);
    return after.status === 'available' && after.pace > 1 && sameProviderAccountUsagePaceWindow(before.window, after.window);
  });
  if (!meters.length) return [];
  return await withUsageRecovery(options, async scope => {
    const recordId = current.recordId;
    const material = resolveQuotaReadMaterial(scope);
    await scope.assertCurrent?.();
    const summaries = await readQualifiedProviderAccountUsageDaySummariesV4({
      token: scope.credentials.token, query: { recordId, includeCoverage: true },
      signal: scope.signal, authorizeRequest: scope.authorizeRequest, requestPurpose: 'connected-accounts:quota-qualification',
    });
    await scope.assertCurrent?.();
    if (!summaries) throw new ProviderAccountUsageReadErrorV1('provider_account_usage_content_unavailable');
    const daySummaries = await scope.recoveryReader.open(predecessorHistory => summaries.summaries.map(({ dayStartAtMs, payload }) =>
      openProviderAccountUsageDaySummaryV1({ recordId, dayStartAtMs, accountMode: scope.accountMode,
        material, content: payload.content, predecessorHistory })));
    const selected = resolveProviderAccountUsageRecentHistoryRangesV1({
      current: { ...current, meters }, daySummaries, missingDays: summaries.missingDays, nowMs,
    });
    if (selected.status === 'unavailable') {
      const unavailable = { status: 'unavailable', reason: 'not_loaded' } as const;
      return meters.map(({ meterId }) => ({ meterId, previous: unavailable, current: unavailable }));
    }
    const readPage = createUsageHistoryPageReader(recordId, scope, material);
    const pages = await Promise.all(selected.ranges.map(range => readCompleteUsageHistory(readPage, range)));
    await scope.assertCurrent?.();
    const history = readProviderAccountUsagePaceHistoryV1([previous,
      ...pages.flatMap(page => page.entries.map(entry => entry.snapshot))], daySummaries);
    return meters.map(({ meterId }) => ({
      meterId,
      previous: deriveProviderAccountUsagePace({ snapshot: previous, meterId, nowMs: previous.observedAtMs, history }, operands),
      current: deriveProviderAccountUsagePace({ snapshot: current, meterId, nowMs, history }, operands),
    }));
  });
}

export async function readProviderAccountUsageQuotaV4(input: ConnectedServiceQuotaGetInputV1, options: ProviderAccountUsageReadOptions): Promise<ConnectedServiceQuotaGetResultV1> {
  return await withUsageRecovery(options, scope => readProviderAccountUsageQuota(input, scope));
}

async function readProviderAccountUsageQuota(input: ConnectedServiceQuotaGetInputV1, options: UsageReadScope): Promise<ConnectedServiceQuotaGetResultV1> {
  const request = ConnectedServiceQuotaGetInputV1Schema.parse(input);
  await options.assertCurrent?.();
  const transport = { token: options.credentials.token, signal: options.signal, authorizeRequest: options.authorizeRequest,
    requestPurpose: 'connected-accounts:quota-qualification' as const };
  const resolution = options.head ? options.head.resolution : await resolveQualifiedProviderAccountUsageSourceV4({ ...transport, source: request.source,
    expectedCredentialIncarnation: options.expectedCredentialIncarnation });
  await options.assertCurrent?.();
  if (!resolution && options.requirePublishedQuotaSource) {
    throw createActionExecuteFailureError({ ok: false, errorCode: 'unsupported', error: 'unsupported' });
  }
  const material = resolveQuotaReadMaterial(options);
  const recordRead = options.head ? options.head.record : resolution ? readQualifiedProviderAccountUsageRecordV4({ ...transport, recordId: resolution.recordId }) : null;
  const range = request.projection?.range ?? request.history?.range;
  const historyRead = range && resolution ? Promise.all([
    (async () => {
      const recordId = resolution.recordId;
      const readPage = createUsageHistoryPageReader(recordId, options, material);
      if (request.history) return readPage(request.history);
      const projection = request.projection!;
      const response = await requestQualifiedProviderAccountUsageHistoryV4({ ...transport, query: { recordId, projection } });
      await options.assertCurrent?.();
      if (!response) throw new ProviderAccountUsageReadErrorV1('provider_account_usage_content_unavailable');
      const stored = await options.recoveryReader.open(predecessorHistory => openProviderAccountUsagePageProjectionReadV1({
        recordId, accountMode: options.accountMode, material, value: response.data, completeOnly: true, predecessorHistory,
      }));
      if (stored.projection && stored.opened) {
        assertProviderAccountUsagePageProjectionIdentityV1({ recordId, stored: stored.projection, opened: stored.opened });
        if (stored.opened.range.startAtMs <= range.startAtMs) {
          return { entries: selectProviderAccountUsageHistoryEntriesV1(stored.opened.history.entries, range), nextCursor: null };
        }
      }
      // The exact range is still needed when the Home has no covering projection.
      return await readCompleteUsageHistory(readPage, range);
    })(),
    options.head?.summaryCoverage ?? readQualifiedProviderAccountUsageDaySummariesV4({
      ...transport, query: { recordId: resolution.recordId, range, includeCoverage: true },
    }).then(result => ({
      summaries: (result?.summaries ?? []).map(({ dayStartAtMs, payload }) => ({ dayStartAtMs, content: payload.content })),
      missingDays: result?.missingDays ?? [],
    })),
  ]).then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error })) : null;
  const pendingRead = options.includePendingWork === false ? null
    : (options.readPendingResetStarts ?? readPendingResetStartsForSource)({ token: options.credentials.token, source: request.source,
      signal: options.signal, authorizeRequest: options.authorizePendingReadRequest })
      .then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error }));
  const record = await recordRead;
  await options.assertCurrent?.();
  const enteredMonthlyPrice = record ? await options.readEnteredMonthlyPrice?.() : undefined;
  await options.assertCurrent?.();
  const current = record && resolution ? await options.recoveryReader.open(predecessorHistory => openProviderAccountUsageRecordV4({
    recordId: resolution.recordId, enteredMonthlyPrice, accountMode: options.accountMode, material, record, predecessorHistory,
  })) : null;
  if (current && resolution && current.recordKey.accountSubjectId !== resolution.providerAccountId) throw new ProviderAccountUsageReadErrorV1('provider_account_usage_identity_mismatch');
  const history = await historyRead;
  if (history?.ok === false) throw history.error;
  const [page, summaryRead] = history?.value ?? [null, null];
  await options.assertCurrent?.();
  const { nowMs, waitingWork } = pendingRead
    ? await readWaitingWork(await pendingRead, current, options)
    : { nowMs: options.nowMs ?? Date.now(), waitingWork: undefined };
  const daySummaries = summaryRead && resolution ? await options.recoveryReader.open(predecessorHistory => summaryRead.summaries.map(summary =>
    openProviderAccountUsageDaySummaryV1({ recordId: resolution.recordId, dayStartAtMs: summary.dayStartAtMs,
      accountMode: options.accountMode, material, content: summary.content, predecessorHistory }))) : undefined;
  await options.assertCurrent?.();
  return projectProviderAccountUsageQuotaReadV1({ input: request, current, daySummaries, missingDays: summaryRead?.missingDays,
    history: page ?? (request.history ? { entries: [], nextCursor: null } : undefined),
    nowMs, targets: options.targets, waitingWork });
}

async function readWaitingWork(pendingRead: { ok: true; value: Awaited<ReturnType<typeof readPendingResetStartsForSource>> }
  | { ok: false; error: unknown }, current: ProviderAccountUsageSnapshotV1 | null, options: ProviderAccountUsageReadOptions): Promise<{ nowMs: number; waitingWork: ProviderAccountUsageWaitingWorkV1 }> {
  const finish = (waitingWork: ProviderAccountUsageWaitingWorkV1, nowMs = options.nowMs ?? Date.now()) => ({ nowMs, waitingWork });
  if (!pendingRead.ok) {
    const { error } = pendingRead;
    if (options.signal?.aborted || axios.isCancel(error)) throw error;
    await options.assertCurrent?.();
    const status = axios.isAxiosError(error) ? error.response?.status : undefined;
    const admissionUnavailable = error instanceof Error && 'code' in error && error.code === 'admission_unavailable';
    return finish({ status: 'unavailable', reason: status === 404 || status === 405 ? 'unsupported' : admissionUnavailable || status === 401 || status === 403 ? 'authority_unavailable' : 'read_failed' });
  }
  await options.assertCurrent?.();
  const pending = pendingRead.value;
  const readWitness = options.readHistoryWitness ?? createProviderAccountUsageHistoryWitnessReader();
  const witnessedEntries = await Promise.all(pending.entries.map(async entry => {
    if (!entry.authorityCurrent) return { entry, witness: null };
    const { recordId, witness } = entry.reset;
    try {
      return { entry, witness: await readWitness({ recordId, witness }, options) };
    } catch (error) {
      if (!(error instanceof UsageHistoryWitnessTransportError)) throw error;
      return null;
    }
  }));
  options.signal?.throwIfAborted();
  await options.assertCurrent?.();
  if (!witnessedEntries.every(entry => entry !== null)) return finish({ status: 'unavailable', reason: 'read_failed' });
  // One post-read instant qualifies waiting work and pace; explicit as-of time
  // remains fixed even if a transport response or currentness check was held.
  const nowMs = options.nowMs ?? Date.now();
  const entries = witnessedEntries.map(({ entry, witness }) => ({
    sessionId: entry.sessionId, localId: entry.localId,
    recordId: entry.reset.recordId, meterId: entry.reset.meterId,
    readiness: evaluatePendingResetStartReadinessV1({ reset: entry.reset, witness, current, nowMs, authorityCurrent: entry.authorityCurrent }),
  }));
  return finish({ status: 'available', entries, ...(pending.unboundEntries ? { unboundEntries: pending.unboundEntries } : {}) }, nowMs);
}

/** Share exact evidence within one already admitted Account operation. */
export function createProviderAccountUsageHistoryWitnessReader(): typeof readProviderAccountUsageHistoryWitnessV4 {
  const reads = new Map<string, ReturnType<typeof readProviderAccountUsageHistoryWitnessV4>>();
  return (input, options) => {
    const { recordId, witness } = input;
    const key = JSON.stringify([recordId, witness.id, witness.observedAtMs]);
    let read = reads.get(key);
    if (!read) {
      read = readUsageHistoryWitness(input, options, true);
      reads.set(key, read);
    }
    return read;
  };
}

type UsageHistoryWitnessInput = Readonly<{ recordId: ProviderAccountUsageRecordId; witness: ProviderAccountUsageHistoryWitnessV1 }>;

class UsageHistoryWitnessTransportError extends Error {}

export async function readProviderAccountUsageHistoryWitnessV4(input: UsageHistoryWitnessInput, options: ProviderAccountUsageReadOptions): Promise<ProviderAccountUsageSnapshotV1 | null> {
  return await readUsageHistoryWitness(input, options, false);
}

async function readUsageHistoryWitness(input: UsageHistoryWitnessInput, options: ProviderAccountUsageReadOptions,
  retainQuotaOnTransportFailure: boolean): Promise<ProviderAccountUsageSnapshotV1 | null> {
  await options.assertCurrent?.();
  const page = await readQualifiedProviderAccountUsageHistoryV4({ token: options.credentials.token, query: input, signal: options.signal, authorizeRequest: options.authorizeRequest,
    requestPurpose: 'connected-accounts:quota-qualification' }).catch((error: unknown) => {
    if (retainQuotaOnTransportFailure && !options.signal?.aborted && !axios.isCancel(error) && axios.isAxiosError(error)
      && classifyServerEndpointError(error, { allowMessageHeuristics: false }).retryable) {
      throw new UsageHistoryWitnessTransportError('Waiting-work witness read failed', { cause: error });
    }
    throw error;
  });
  await options.assertCurrent?.();
  if (!page) return null;
  const opened = await withUsageRecovery(options, scope => scope.recoveryReader.open(predecessorHistory => openProviderAccountUsageHistoryPageV4({
    recordId: input.recordId, accountMode: options.accountMode, material: resolveQuotaReadMaterial(options), page, predecessorHistory,
  })));
  await options.assertCurrent?.();
  const entry = opened.entries.find(entry => entry.id === input.witness.id && entry.observedAtMs === input.witness.observedAtMs);
  if (!entry && opened.entries.length) throw new ProviderAccountUsageReadErrorV1('provider_account_usage_identity_mismatch');
  return entry?.snapshot ?? null;
}
