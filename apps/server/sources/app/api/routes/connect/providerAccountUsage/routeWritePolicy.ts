import type { ConnectedServiceUsageSourceV1, SealedConnectedServiceQuotaSnapshotV1 } from '@happier-dev/protocol/connect/connected-service-schemas';
import { getProviderAccountUsageRefreshErrorAt } from '@happier-dev/protocol/connect/account-usage-primitives';
import { PROVIDER_ACCOUNT_USAGE_DAY_MS } from '@happier-dev/protocol/connect/providerAccountUsagePrimitives';
import type { ProviderAccountUsageRecordId, ProviderAccountUsageRecordKeyV1, ProviderAccountUsageSnapshotV1 } from '@happier-dev/protocol/connect/account-usage-primitives';
import type { SealedProviderAccountUsageSnapshotV1 } from '@happier-dev/protocol/connect/accountUsage';
import { isPrismaErrorCode, type TransactionClient } from "@/storage/prisma";
import { acquireAccountChangePublicationLocksInTx } from '@/app/changes/markAccountChanged';
import { compareConnectedServiceQuotaObservationRecency, isConnectedServiceQuotaObservationAtOrBeforeNow } from '@happier-dev/protocol/connect/quotaObservationTime';
import { mergeProviderAccountSubscription } from '@happier-dev/protocol/connect/accountSubscription';

import { inTx } from "@/storage/inTx";
import { deriveAccountEncryptionCurrentnessFromRow } from "@/app/encryption/accountContentKeyAdmission";
import { areAccountScopedWritesAllowedForFencedRow, type AccountScopedWrite } from "@/app/encryption/accountScopedWritePolicy";
import {
    persistProviderAccountUsageObservation,
    readProviderAccountUsageObservationBasis,
    settleProviderAccountUsageRefresh,
} from "./recordStorage";
import type {
    LegacyQuotaCompatibilityProjection,
    ProviderAccountUsagePayloadMode,
    ProviderAccountUsageStatus,
    UpsertProviderAccountUsageRecordParams,
} from "./types";
import { ProviderAccountUsagePayloadInvariantError } from "./types";
import { readProviderAccountUsageLegacyPendingDays } from './daySummaryPendingStorage';
import { publishUsageRecordChange } from './publishUsageRecordChange';

type ProviderAccountUsagePolicyClient = TransactionClient;

export type ProviderAccountUsageWritePolicyParams = Readonly<{
    accountId: string;
    recordId: ProviderAccountUsageRecordId;
    recordKey: ProviderAccountUsageRecordKeyV1;
    payloadMode: ProviderAccountUsagePayloadMode;
    status: Exclude<ProviderAccountUsageStatus, "refresh_requested">;
    fetchedAt: number;
    staleAfterMs: number;
    addressedRefreshRequestedAt?: number;
    materialFingerprint?: string;
    snapshot?: ProviderAccountUsageSnapshotV1;
    sealedPayload?: SealedProviderAccountUsageSnapshotV1;
    legacyQuotaCompatibility?: Readonly<{
        source: Extract<
            ConnectedServiceUsageSourceV1,
            Readonly<{ bindingKind: "profile" }>
        >;
        sealed: SealedConnectedServiceQuotaSnapshotV1;
    }>;
    client?: ProviderAccountUsagePolicyClient;
    /** Source admission runs once after Account admission and before any usage mutation. */
    admitSource?: () => Promise<void>;
    /** Source owner fences its revision only when this transaction mutates usage. */
    beforeWrite?: () => Promise<void>;
}>;

type ProviderAccountUsageWritePolicyOverrides = Partial<Omit<ProviderAccountUsageWritePolicyParams, "client">> & Readonly<{
    refreshRequestedAt?: number;
    legacyQuotaCompatibilityProjections?: readonly LegacyQuotaCompatibilityProjection[];
}>;

function normalizeFingerprint(value: string | undefined): string | undefined {
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function isUniqueConstraintError(error: unknown): boolean {
    return isPrismaErrorCode(error, "P2002");
}

function buildWriteParams(
    params: ProviderAccountUsageWritePolicyParams,
    overrides: ProviderAccountUsageWritePolicyOverrides = {},
) {
    const merged = { ...params, ...overrides };
    const metadata = {
        ...(merged.materialFingerprint
            ? { materialFingerprint: merged.materialFingerprint }
            : {}),
        ...(merged.legacyQuotaCompatibilityProjections?.length
            ? {
                legacyQuotaCompatibilityProjections:
                    merged.legacyQuotaCompatibilityProjections,
            }
            : {}),
    };
    return {
        accountId: merged.accountId,
        recordId: merged.recordId,
        recordKey: merged.recordKey,
        payloadMode: merged.payloadMode,
        status: merged.status,
        fetchedAt: merged.fetchedAt,
        staleAfterMs: merged.staleAfterMs,
        ...(merged.snapshot ? { snapshot: merged.snapshot } : {}),
        ...(merged.sealedPayload ? { sealedPayload: merged.sealedPayload } : {}),
        ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
        ...(merged.refreshRequestedAt !== undefined ? { refreshRequestedAt: merged.refreshRequestedAt } : {}),
    };
}

function buildIncomingLegacyQuotaProjection(
    params: ProviderAccountUsageWritePolicyParams,
): LegacyQuotaCompatibilityProjection | null {
    return params.legacyQuotaCompatibility
        ? {
            source: params.legacyQuotaCompatibility.source,
            providerAccountUsageFetchedAt: params.fetchedAt,
            sealed: params.legacyQuotaCompatibility.sealed,
        }
        : null;
}

function legacyQuotaProjectionSourceKey(
    projection: LegacyQuotaCompatibilityProjection,
): string {
    return JSON.stringify([
        projection.source.serviceId,
        projection.source.profileId,
    ]);
}

function mergeLegacyQuotaProjection(
    existing: readonly LegacyQuotaCompatibilityProjection[],
    incoming: LegacyQuotaCompatibilityProjection,
): readonly LegacyQuotaCompatibilityProjection[] {
    const incomingKey = legacyQuotaProjectionSourceKey(incoming);
    return [
        ...existing.filter(
            (projection) =>
                legacyQuotaProjectionSourceKey(projection) !== incomingKey,
        ),
        incoming,
    ].sort((left, right) =>
        legacyQuotaProjectionSourceKey(left).localeCompare(
            legacyQuotaProjectionSourceKey(right),
        ));
}

function sameLegacyQuotaProjections(
    left: readonly LegacyQuotaCompatibilityProjection[],
    right: readonly LegacyQuotaCompatibilityProjection[],
): boolean {
    return JSON.stringify(left) === JSON.stringify(right);
}

async function writeProviderAccountUsageRecordWithPolicyInClient(
    params: ProviderAccountUsageWritePolicyParams & Readonly<{ client: ProviderAccountUsagePolicyClient }>,
): Promise<"written" | "noop" | "stale"> {
    const nowMs = Date.now();
    if (!isConnectedServiceQuotaObservationAtOrBeforeNow({ observedAtMs: params.fetchedAt, nowMs })) {
        throw new ProviderAccountUsagePayloadInvariantError("Provider account usage observation time must not be in the future");
    }
    const refreshErrorAt = params.status === "error"
        ? params.snapshot ? getProviderAccountUsageRefreshErrorAt(params.snapshot) : params.sealedPayload?.refreshErrorAt
        : undefined;
    if (refreshErrorAt !== undefined && (!Number.isSafeInteger(refreshErrorAt) || refreshErrorAt < 0 || refreshErrorAt > nowMs)) {
        throw new ProviderAccountUsagePayloadInvariantError("Provider account usage failure time must be at or before now");
    }
    // The passed-client path may be ReadCommitted. Stabilize Account authority
    // before the mode read, then let the usage owner enforce its row CAS.
    await acquireAccountChangePublicationLocksInTx(params.client, [params.accountId], { includeSingleAccount: true, intent: "content" });
    const account = await params.client.account.findUnique({
        where: { id: params.accountId },
        select: {
            publicKey: true,
            encryptionMode: true,
            contentPublicKey: true,
            contentPublicKeySig: true,
            accountScopedWriteV2At: true,
        },
    });
    const expectedMode = params.payloadMode === "plain_json_v1" ? "plain" : "e2ee";
    const currentness = account
        ? deriveAccountEncryptionCurrentnessFromRow(account)
        : null;
    if (
        !account || currentness?.status !== "ready"
        || currentness.currentness.encryptionMode !== expectedMode
    ) {
        throw new ProviderAccountUsagePayloadInvariantError("Provider account usage payload mode does not match account storage mode");
    }
    const writes: AccountScopedWrite[] = [];
    if (params.sealedPayload) {
        const { ciphertext, subscription, recoveryCreditDetails } = params.sealedPayload;
        writes.push({
            kind: params.legacyQuotaCompatibility ? "connected_service_quota_snapshot" : "provider_account_usage_snapshot",
            ciphertext,
        });
        if (subscription) writes.push({ kind: "provider_account_usage_snapshot", ciphertext: subscription.ciphertext });
        if (recoveryCreditDetails) writes.push({ kind: "provider_account_usage_snapshot", ciphertext: recoveryCreditDetails.ciphertext });
    }
    if (params.legacyQuotaCompatibility && params.legacyQuotaCompatibility.sealed.ciphertext !== params.sealedPayload?.ciphertext) {
        writes.push({ kind: "connected_service_quota_snapshot", ciphertext: params.legacyQuotaCompatibility.sealed.ciphertext });
    }
    if (writes.length && !areAccountScopedWritesAllowedForFencedRow(account, writes)) {
        throw new ProviderAccountUsagePayloadInvariantError("Provider account usage ciphertext does not match account write policy");
    }
    await params.admitSource?.();
    const incomingFingerprint = normalizeFingerprint(params.materialFingerprint);
    const incomingLegacyQuotaProjection =
        buildIncomingLegacyQuotaProjection(params);
    // Concurrent material writes retry within the containing transaction's
    // existing deadline; this phase must not fail valid work after five CAS misses.
    for (;;) {
        const captured = await readProviderAccountUsageObservationBasis({
            accountId: params.accountId,
            recordId: params.recordId,
        }, params.client);

        if (!captured) {
            try {
                await params.beforeWrite?.();
                const initialWrite = buildWriteParams(
                    params,
                    {
                        ...(incomingFingerprint
                            ? { materialFingerprint: incomingFingerprint }
                            : {}),
                        ...(incomingLegacyQuotaProjection
                            ? {
                                legacyQuotaCompatibilityProjections: [
                                    incomingLegacyQuotaProjection,
                                ],
                            }
                            : {}),
                    },
                );
                const written = await persistProviderAccountUsageObservation(initialWrite, null, params.client);
                if (!written) continue;
                const { historyChanged } = written;
                publishUsageRecordChange(params.client, { accountId: params.accountId, recordId: params.recordId,
                    ...(historyChanged ? {
                        dayStartAtMs: Math.floor(initialWrite.fetchedAt / PROVIDER_ACCOUNT_USAGE_DAY_MS) * PROVIDER_ACCOUNT_USAGE_DAY_MS,
                        historyFromAtMs: initialWrite.fetchedAt,
                    } : {}) });
                return "written";
            } catch (error) {
                if (isUniqueConstraintError(error)) continue;
                throw error;
            }
        }

        const existing = captured.record;

        const existingFingerprint = normalizeFingerprint(existing.metadata?.materialFingerprint);
        const existingFetchedAt = existing.fetchedAt ?? null;
        const isNewer = existingFetchedAt === null || compareConnectedServiceQuotaObservationRecency({
            existingObservedAtMs: existingFetchedAt,
            incomingObservedAtMs: params.fetchedAt,
            nowMs,
        }) === "incoming_newer";
        const existingErrorAt = existing.status === "error"
            ? existing.snapshot ? getProviderAccountUsageRefreshErrorAt(existing.snapshot) : existing.sealedPayload?.refreshErrorAt
            : undefined;
        const advancesFailure = refreshErrorAt !== undefined
            && (refreshErrorAt > (existingFetchedAt ?? 0)
                || (refreshErrorAt === existingFetchedAt && params.fetchedAt === existingFetchedAt))
            && (existingErrorAt === undefined || refreshErrorAt > existingErrorAt);
        const nextFetchedAt = isNewer ? params.fetchedAt : (existingFetchedAt ?? params.fetchedAt);
        const nextErrorAt = advancesFailure ? refreshErrorAt
            : existingErrorAt !== undefined && existingErrorAt > nextFetchedAt ? existingErrorAt : undefined;
        const previousSubscription = existing.snapshot?.subscription;
        const incomingSubscription = params.snapshot?.subscription;
        const mergedSubscription = mergeProviderAccountSubscription(previousSubscription, incomingSubscription);
        const previousSealedSubscription = existing.sealedPayload?.subscription;
        const incomingSealedSubscription = params.sealedPayload?.subscription;
        const mergedSealedSubscription = incomingSealedSubscription
            && (!previousSealedSubscription
                || incomingSealedSubscription.observedAtMs > previousSealedSubscription.observedAtMs)
            ? incomingSealedSubscription
            : previousSealedSubscription;
        const subscriptionAdvanced =
            mergedSealedSubscription !== previousSealedSubscription
            || JSON.stringify(mergedSubscription) !== JSON.stringify(previousSubscription);
        const existingLegacyQuotaProjections =
            existing.metadata?.legacyQuotaCompatibilityProjections ?? [];
        const nextLegacyQuotaProjections =
            isNewer
                ? incomingLegacyQuotaProjection
                    ? [incomingLegacyQuotaProjection]
                    : []
                : incomingLegacyQuotaProjection
                    ? mergeLegacyQuotaProjection(
                        existingLegacyQuotaProjections,
                        incomingLegacyQuotaProjection,
                    )
                    : existingLegacyQuotaProjections;
        const compatibilityProjectionChanged =
            !sameLegacyQuotaProjections(
                existingLegacyQuotaProjections,
                nextLegacyQuotaProjections,
            );
        const sameFingerprint = incomingFingerprint !== undefined && existingFingerprint === incomingFingerprint;
        const refreshRequestedAt = existing.refreshRequestedAt;
        const clearsRefreshRequest = refreshRequestedAt !== undefined
            && (params.addressedRefreshRequestedAt !== undefined
                ? params.addressedRefreshRequestedAt === refreshRequestedAt
                : Math.max(nextFetchedAt, nextErrorAt ?? -1) >= refreshRequestedAt);
        const preservesRefreshRequest = refreshRequestedAt !== undefined && !clearsRefreshRequest;
        const nextStatus = nextErrorAt !== undefined ? "error"
            : isNewer || existing.status === "refresh_requested" ? params.status : existing.status;
        if (!isNewer && !subscriptionAdvanced && !advancesFailure && !(sameFingerprint && compatibilityProjectionChanged)) {
            if (!clearsRefreshRequest) return sameFingerprint ? "noop" : "stale";
            if (nextStatus === existing.status) {
                await params.beforeWrite?.();
                if (!await settleProviderAccountUsageRefresh({
                    accountId: params.accountId, recordId: params.recordId, refreshRequestedAt,
                }, params.client)) continue;
                publishUsageRecordChange(params.client, { accountId: params.accountId, recordId: params.recordId });
                return "written";
            }
        }
        // Recency chooses the observation once. A failure or independent facet
        // can advance without replacing newer provider data or its clocks.
        const baseSnapshot = isNewer ? params.snapshot : existing.snapshot;
        const errorSnapshot = advancesFailure ? params.snapshot : existing.snapshot;
        const acceptsIncomingPayload = isNewer || (advancesFailure && params.fetchedAt === existingFetchedAt);
        const basePayload = acceptsIncomingPayload ? params.sealedPayload : existing.sealedPayload;
        // An independent subscription may advance against the same sealed quota.
        // Carry the incoming full fingerprint only when its facets were accepted.
        const incomingPayload = params.sealedPayload;
        const acceptsIncomingFingerprint = incomingFingerprint !== undefined && basePayload && incomingPayload
            && basePayload.format === incomingPayload.format
            && basePayload.ciphertext === incomingPayload.ciphertext
            && basePayload.recoveryCreditDetails?.ciphertext === incomingPayload.recoveryCreditDetails?.ciphertext
            && mergedSealedSubscription === incomingSealedSubscription;
        const materialFingerprint = acceptsIncomingFingerprint ? incomingFingerprint
            : basePayload && !sameFingerprint && mergedSealedSubscription !== basePayload.subscription ? undefined
                : acceptsIncomingPayload ? incomingFingerprint : existingFingerprint;
        let nextWrite: UpsertProviderAccountUsageRecordParams = buildWriteParams(params, {
            status: nextStatus,
            fetchedAt: nextFetchedAt,
            staleAfterMs: isNewer ? params.staleAfterMs : (existing.staleAfterMs ?? params.staleAfterMs),
            snapshot: baseSnapshot ? {
                ...baseSnapshot,
                ...(mergedSubscription ? { subscription: mergedSubscription } : {}),
                ...(nextErrorAt !== undefined && errorSnapshot ? {
                    state: "error_last_known_good" as const, diagnostics: errorSnapshot.diagnostics,
                } : {}),
            } : undefined,
            sealedPayload: basePayload ? {
                ...basePayload, refreshErrorAt: nextErrorAt,
                ...(mergedSealedSubscription ? { subscription: mergedSealedSubscription } : {}),
            } : undefined,
            materialFingerprint,
            legacyQuotaCompatibilityProjections: nextLegacyQuotaProjections,
            ...(preservesRefreshRequest ? { refreshRequestedAt: existing.refreshRequestedAt } : {}),
        });

        // Bring legacy pending days forward in the first accepted head update.
        // Equal replays leave metadata untouched and readers can discover legacy days.
        const daySummaryPendingDays = existing.metadata?.daySummaryPendingDays
            ?? await readProviderAccountUsageLegacyPendingDays(params, params.client);
        nextWrite = { ...nextWrite, metadata: { ...nextWrite.metadata, daySummaryPendingDays } };
        await params.beforeWrite?.();
        const written = await persistProviderAccountUsageObservation(nextWrite, captured.guard, params.client, existing);
        if (written) {
            const { historyChanged } = written;
            // An accepted observation or independently changed subscription
            // must wake the record's readers even when no history row was needed.
            if (historyChanged || isNewer || subscriptionAdvanced || clearsRefreshRequest || advancesFailure) {
                publishUsageRecordChange(params.client, { accountId: params.accountId, recordId: params.recordId,
                    ...(historyChanged ? { dayStartAtMs: Math.floor(nextFetchedAt / PROVIDER_ACCOUNT_USAGE_DAY_MS) * PROVIDER_ACCOUNT_USAGE_DAY_MS,
                        historyFromAtMs: nextFetchedAt } : {}) });
            }
            return "written";
        }
    }

}

export async function writeProviderAccountUsageRecordWithPolicy(
    params: ProviderAccountUsageWritePolicyParams,
): Promise<"written" | "noop" | "stale"> {
    if (params.client) {
        return await writeProviderAccountUsageRecordWithPolicyInClient({
            ...params,
            client: params.client,
        });
    }
    return await inTx(async (tx) => await writeProviderAccountUsageRecordWithPolicyInClient({
        ...params,
        client: tx,
    }), { /* Account admission and the observation CAS protect same-timestamp merges. */ isolationLevel: "ReadCommitted" });
}
