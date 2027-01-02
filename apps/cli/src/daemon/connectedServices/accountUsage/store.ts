import { buildProviderAccountUsageRecordId, ProviderAccountUsageSnapshotV1Schema } from '@happier-dev/protocol/connect/account-usage-primitives';
import { compareConnectedServiceQuotaObservationRecency } from '@happier-dev/protocol/connect/quotaObservationTime';
import { isProviderAccountUsageIdentityMatch, isProviderAccountUsageOrganizationContextMatch, type ProviderAccountUsageOrganizationContext } from '@happier-dev/protocol/connect/accountUsage';
import { ConnectedServiceUsageSourceV1Schema } from '@happier-dev/protocol/connect/connected-service-schemas';
import { ConnectedAccountServiceKeyIngressSchema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { mergeProviderAccountSubscription } from '@happier-dev/protocol/connect/accountSubscription';
import type { ConnectedServiceUsageSourceV1, PluginConnectedAccountDescriptorContributionV2, ProviderAccountUsageRecordKeyV1, ProviderAccountUsageRecordId, ProviderAccountUsageSnapshotV1 } from '@happier-dev/protocol';
import {
    ProviderAccountUsageAdoptionV1Schema,
    type ProviderAccountUsageAdoptionV1,
} from './adoption';
import { computeProviderAccountUsageSnapshotMaterialRevision } from './fingerprint';

export type ProviderAccountUsageObservation = Readonly<{
    sources?: readonly ConnectedServiceUsageSourceV1[];
    live?: boolean;
}>;

export type ProviderAccountUsageStoreMutationStatus =
    | 'snapshot_advanced'
    | 'source_linked'
    | 'duplicate'
    | 'older';

export type ProviderAccountUsageStoreMutationResult = Readonly<{
    status: ProviderAccountUsageStoreMutationStatus;
    recordId: ProviderAccountUsageRecordId;
    snapshotAdvanced: boolean;
    sourceLinked: boolean;
}>;

export function isProviderAccountUsageStoreMutationAccepted(
    result: Readonly<{ status: string }>,
): boolean {
    return result.status === 'snapshot_advanced' || result.status === 'source_linked';
}

export type ProviderAccountUsageAdoptionResult = Readonly<{
    status: 'adopted' | 'already_adopted';
    fromRecordId: ProviderAccountUsageRecordId;
    toRecordId: ProviderAccountUsageRecordId;
}>;

export type PreparedProviderAccountUsageAdoption = Readonly<{
    status: ProviderAccountUsageAdoptionResult['status'];
    fromRecordId: ProviderAccountUsageRecordId;
    toRecordId: ProviderAccountUsageRecordId;
    snapshot: ProviderAccountUsageSnapshotV1 | null;
    observation: ProviderAccountUsageObservation;
    commit(): ProviderAccountUsageAdoptionResult;
}>;

export type QuotaClearedPool = Readonly<{
    serviceId: ConnectedServiceUsageSourceV1['serviceId'];
    groupId: string;
    accountRefusalCleared?: true;
}>;

type SnapshotAdvancedListener = (
    previous: ProviderAccountUsageSnapshotV1 | null, snapshot: ProviderAccountUsageSnapshotV1,
    clearedPools: readonly QuotaClearedPool[],
) => void;

export type ProviderAccountUsageStore = Readonly<{
    recordSnapshot(
        snapshot: ProviderAccountUsageSnapshotV1,
        observation?: ProviderAccountUsageObservation,
    ): ProviderAccountUsageStoreMutationResult;
    resolveRecordId(recordId: string): ProviderAccountUsageSnapshotV1 | null;
    subscribeToAdvancedSnapshots(listener: SnapshotAdvancedListener): () => void;
    publishAdvancedSnapshot(
        previous: ProviderAccountUsageSnapshotV1 | null,
        snapshot: ProviderAccountUsageSnapshotV1,
        clearedPools?: readonly QuotaClearedPool[],
    ): void;
    resolveBySource(source: ConnectedServiceUsageSourceV1): ProviderAccountUsageSnapshotV1 | null;
    removeSource(source: ConnectedServiceUsageSourceV1): void;
    listSnapshots(): readonly ProviderAccountUsageSnapshotV1[];
    retainSourcesForProfile(input: Readonly<{
        serviceId: ConnectedServiceUsageSourceV1['serviceId'];
        profileId: string;
        context: ProviderAccountUsageOrganizationContext | null;
        usageIdentity?: PluginConnectedAccountDescriptorContributionV2['usageIdentity'];
    }>): void;
    prepareAdoption(adoption: ProviderAccountUsageAdoptionV1): PreparedProviderAccountUsageAdoption;
}>;

const CONNECTED_SERVICE_PROFILE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_:-]{0,63}$/;
const MAX_CANONICAL_SERVICE_KEY_CACHE = 256;
const canonicalServiceKeyCache = new Map<string, ConnectedServiceUsageSourceV1['serviceId']>();

function resolveCanonicalServiceKeyFast(raw: unknown): ConnectedServiceUsageSourceV1['serviceId'] | null {
    if (typeof raw !== 'string' || raw.length === 0) return null;
    const cached = canonicalServiceKeyCache.get(raw);
    if (cached !== undefined) return cached;
    const parsed = ConnectedAccountServiceKeyIngressSchema.safeParse(raw);
    if (!parsed.success) return null;
    if (canonicalServiceKeyCache.size >= MAX_CANONICAL_SERVICE_KEY_CACHE) {
        canonicalServiceKeyCache.clear();
    }
    canonicalServiceKeyCache.set(raw, parsed.data);
    return parsed.data;
}

function parseUsageSourceFast(source: ConnectedServiceUsageSourceV1): ConnectedServiceUsageSourceV1 {
    if (typeof source !== 'object' || source === null || Array.isArray(source)) {
        return ConnectedServiceUsageSourceV1Schema.parse(source);
    }
    const record = source as Record<string, unknown>;
    const bindingKind = record.bindingKind;
    if (bindingKind !== 'profile' && bindingKind !== 'group_member') {
        return ConnectedServiceUsageSourceV1Schema.parse(source);
    }
    const profileId = record.profileId;
    if (typeof profileId !== 'string' || !CONNECTED_SERVICE_PROFILE_ID_RE.test(profileId)) {
        return ConnectedServiceUsageSourceV1Schema.parse(source);
    }
    const serviceId = resolveCanonicalServiceKeyFast(record.serviceId);
    if (serviceId === null) {
        return ConnectedServiceUsageSourceV1Schema.parse(source);
    }
    let keyCount = 0;
    if (bindingKind === 'profile') {
        for (const key in record) {
            if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
            keyCount += 1;
            if (key !== 'serviceId' && key !== 'profileId' && key !== 'bindingKind') {
                return ConnectedServiceUsageSourceV1Schema.parse(source);
            }
        }
        if (keyCount !== 3) return ConnectedServiceUsageSourceV1Schema.parse(source);
        return serviceId === record.serviceId
            ? source
            : { serviceId, profileId, bindingKind: 'profile' };
    }
    const groupId = record.groupId;
    if (typeof groupId !== 'string' || groupId.length === 0 || groupId !== groupId.trim()) {
        return ConnectedServiceUsageSourceV1Schema.parse(source);
    }
    const groupGeneration = record.groupGeneration;
    const hasGroupGeneration = Object.prototype.hasOwnProperty.call(record, 'groupGeneration');
    if (
        groupGeneration !== undefined
        && (typeof groupGeneration !== 'number' || !Number.isInteger(groupGeneration) || groupGeneration < 0)
    ) {
        return ConnectedServiceUsageSourceV1Schema.parse(source);
    }
    for (const key in record) {
        if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
        keyCount += 1;
        if (
            key !== 'serviceId'
            && key !== 'profileId'
            && key !== 'bindingKind'
            && key !== 'groupId'
            && key !== 'groupGeneration'
        ) {
            return ConnectedServiceUsageSourceV1Schema.parse(source);
        }
    }
    const expectedKeys = hasGroupGeneration ? 5 : 4;
    if (keyCount !== expectedKeys) return ConnectedServiceUsageSourceV1Schema.parse(source);
    return serviceId === record.serviceId
        ? source
        : {
            serviceId,
            profileId,
            bindingKind: 'group_member',
            groupId,
            ...(groupGeneration !== undefined ? { groupGeneration } : {}),
        };
}

function sourceKeyOfParsed(parsed: ConnectedServiceUsageSourceV1): string {
    return parsed.bindingKind === 'profile'
        ? `p:${parsed.serviceId.length}:${parsed.serviceId}:${parsed.profileId}`
        : `g:${parsed.serviceId.length}:${parsed.serviceId}:${parsed.profileId.length}:${parsed.profileId}:${parsed.groupId.length}:${parsed.groupId}:${parsed.groupGeneration ?? ''}`;
}

function sourceKey(source: ConnectedServiceUsageSourceV1): string {
    return sourceKeyOfParsed(parseUsageSourceFast(source));
}

function normalizeObservation(
    rawSnapshot: ProviderAccountUsageSnapshotV1,
    observation?: ProviderAccountUsageObservation,
): Readonly<{
    snapshot: ProviderAccountUsageSnapshotV1;
    sources: readonly ConnectedServiceUsageSourceV1[];
    sourceEntries: ReadonlyMap<string, ConnectedServiceUsageSourceV1>;
}> {
    const sourceMap = new Map<string, ConnectedServiceUsageSourceV1>();
    for (const source of observation?.sources ?? []) {
        const parsed = parseUsageSourceFast(source);
        sourceMap.set(sourceKeyOfParsed(parsed), parsed);
    }
    return {
        snapshot: ProviderAccountUsageSnapshotV1Schema.parse(rawSnapshot),
        sources: [...sourceMap.values()],
        sourceEntries: sourceMap,
    };
}

export function createProviderAccountUsageStore(): ProviderAccountUsageStore {
    const snapshotAdvancedListeners = new Set<SnapshotAdvancedListener>();
    const snapshotsByRecordId = new Map<string, ProviderAccountUsageSnapshotV1>();
    const redirectsByRecordId = new Map<string, string>();
    const stableRecordKeysByRecordId = new Map<string, ProviderAccountUsageRecordKeyV1>();
    const sourcesByRecordId = new Map<string, readonly ConnectedServiceUsageSourceV1[]>();
    const sourceRecordIdsByKey = new Map<string, string>();

    function resolveRedirect(recordId: string): string {
        let current = recordId;
        const seen = new Set<string>();
        while (redirectsByRecordId.has(current) && !seen.has(current)) {
            seen.add(current);
            current = redirectsByRecordId.get(current) ?? current;
        }
        return current;
    }

    function redirectChainContains(startRecordId: string, targetRecordId: string): boolean {
        let current = startRecordId;
        const seen = new Set<string>();
        while (!seen.has(current)) {
            if (current === targetRecordId) return true;
            seen.add(current);
            const next = redirectsByRecordId.get(current);
            if (!next) return false;
            current = next;
        }
        return false;
    }

    function setRecordSources(recordId: string, sources: readonly ConnectedServiceUsageSourceV1[]): void {
        sourcesByRecordId.set(recordId, sources);
        for (const source of sources) {
            sourceRecordIdsByKey.set(sourceKeyOfParsed(source), recordId);
        }
    }

    function mergeParsedSources(
        left: readonly ConnectedServiceUsageSourceV1[],
        right: readonly ConnectedServiceUsageSourceV1[],
    ): readonly ConnectedServiceUsageSourceV1[] {
        const merged = new Map<string, ConnectedServiceUsageSourceV1>();
        for (const source of left) {
            merged.set(sourceKeyOfParsed(source), source);
        }
        for (const source of right) {
            merged.set(sourceKeyOfParsed(source), source);
        }
        return [...merged.values()];
    }

    function recordSnapshot(
        rawSnapshot: ProviderAccountUsageSnapshotV1,
        observation?: ProviderAccountUsageObservation,
    ): ProviderAccountUsageStoreMutationResult {
        const normalized = normalizeObservation(rawSnapshot, observation);
        const parsed = normalized.snapshot;
        const targetRecordId = resolveRedirect(parsed.recordId);
        const existing = snapshotsByRecordId.get(targetRecordId);
        const targetRecordKey =
            targetRecordId === parsed.recordId
                ? parsed.recordKey
                : existing?.recordKey ?? stableRecordKeysByRecordId.get(targetRecordId);

        if (!targetRecordKey) {
            throw new Error(`Missing provider account usage adoption target key for ${targetRecordId}`);
        }

        const existingSources = sourcesByRecordId.get(targetRecordId) ?? [];
        const existingSourceKeys = new Set(existingSources.map(sourceKeyOfParsed));
        let sourceLinked = false;
        for (const key of normalized.sourceEntries.keys()) {
            if (!existingSourceKeys.has(key)) {
                sourceLinked = true;
                break;
            }
        }
        const sources = sourceLinked
            ? mergeParsedSources(existingSources, normalized.sources)
            : existingSources;

        const recency = existing
            ? compareConnectedServiceQuotaObservationRecency({
                existingObservedAtMs: existing.fetchedAtMs,
                incomingObservedAtMs: parsed.fetchedAtMs,
                nowMs: Date.now(),
            })
            : 'incoming_newer';
        if (existing && (recency === 'incoming_older' || recency === 'incoming_future')) {
            if (sourceLinked) setRecordSources(targetRecordId, sources);
            if (targetRecordId !== parsed.recordId) {
                snapshotsByRecordId.delete(parsed.recordId);
                sourcesByRecordId.delete(parsed.recordId);
            }
            return {
                status: sourceLinked ? 'source_linked' : 'older',
                recordId: targetRecordId as ProviderAccountUsageRecordId,
                snapshotAdvanced: false,
                sourceLinked,
            };
        }

        const { subscription: incomingSubscription, ...usage } = parsed;
        const subscription = mergeProviderAccountSubscription(
            existing?.subscription,
            incomingSubscription,
        );
        const next = targetRecordId === parsed.recordId && subscription === incomingSubscription
            ? parsed
            : ProviderAccountUsageSnapshotV1Schema.parse({
                ...usage,
                ...(subscription ? { subscription } : {}),
                recordId: targetRecordId,
                recordKey: targetRecordKey,
                providerId: targetRecordKey.providerId,
                accountSubject: targetRecordId === parsed.recordId
                    ? parsed.accountSubject
                    : existing?.accountSubject ?? {
                        kind: 'providerSubject',
                        id: targetRecordKey.accountSubjectId,
                    },
            });
        const snapshotAdvanced = !existing
            || recency === 'incoming_newer'
            // Facet freshness is latest state, but not a new material history sample.
            || (subscription !== existing.subscription && JSON.stringify(subscription) !== JSON.stringify(existing.subscription))
            || (
                recency !== 'incoming_future'
                && computeProviderAccountUsageSnapshotMaterialRevision(next)
                    !== computeProviderAccountUsageSnapshotMaterialRevision(existing)
            );
        if (snapshotAdvanced) snapshotsByRecordId.set(targetRecordId, next);
        if (sourceLinked || !existing) setRecordSources(targetRecordId, sources);

        if (targetRecordId !== parsed.recordId) {
            snapshotsByRecordId.delete(parsed.recordId);
            sourcesByRecordId.delete(parsed.recordId);
        }
        if (snapshotAdvanced && observation?.live) publishAdvancedSnapshot(existing ?? null, next);
        return {
            status: snapshotAdvanced ? 'snapshot_advanced' : sourceLinked ? 'source_linked' : 'duplicate',
            recordId: targetRecordId as ProviderAccountUsageRecordId,
            snapshotAdvanced,
            sourceLinked,
        };
    }

    function prepareAdoption(adoption: ProviderAccountUsageAdoptionV1): PreparedProviderAccountUsageAdoption {
        const parsed = ProviderAccountUsageAdoptionV1Schema.parse(adoption);
        const expectedToRecordId = buildProviderAccountUsageRecordId(parsed.stableRecordKey);
        if (expectedToRecordId !== parsed.toRecordId) {
            throw new Error('Provider account usage adoption target record id mismatch');
        }
        const existingRedirect = resolveRedirect(parsed.fromRecordId);
        if (existingRedirect !== parsed.fromRecordId) {
            if (existingRedirect === parsed.toRecordId) {
                const snapshot = snapshotsByRecordId.get(parsed.toRecordId) ?? null;
                return {
                    status: 'already_adopted',
                    fromRecordId: parsed.fromRecordId,
                    toRecordId: parsed.toRecordId,
                    snapshot,
                    observation: {
                        sources: sourcesByRecordId.get(parsed.toRecordId) ?? [],
                    },
                    commit: () => {
                        if (resolveRedirect(parsed.fromRecordId) !== parsed.toRecordId) {
                            throw new Error(
                                `Provider account usage adoption ${parsed.fromRecordId} changed before commit`,
                            );
                        }
                        return {
                            status: 'already_adopted',
                            fromRecordId: parsed.fromRecordId,
                            toRecordId: parsed.toRecordId,
                        };
                    },
                };
            }
            throw new Error(`Provider account usage record ${parsed.fromRecordId} is already adopted to ${existingRedirect}`);
        }
        if (redirectChainContains(parsed.toRecordId, parsed.fromRecordId)) {
            throw new Error(`Provider account usage adoption would create a redirect cycle from ${parsed.fromRecordId} to ${parsed.toRecordId}`);
        }
        if (parsed.stableRecordKey.subjectKind === 'unknown') {
            throw new Error('Provider account usage adoption requires a stable target subject');
        }

        const fromSnapshot = snapshotsByRecordId.get(parsed.fromRecordId);
        if (!fromSnapshot) {
            throw new Error('Provider account usage adoption source record is unavailable');
        }
        if (fromSnapshot.recordKey.providerId !== parsed.stableRecordKey.providerId) {
            throw new Error('Provider account usage adoption cannot cross providers');
        }
        if (
            fromSnapshot.recordKey.quotaScope !== 'unknown'
            && parsed.stableRecordKey.quotaScope !== 'unknown'
            && (
                fromSnapshot.recordKey.quotaScope !== parsed.stableRecordKey.quotaScope
                || (
                    fromSnapshot.recordKey.quotaScopeId !== undefined
                    && parsed.stableRecordKey.quotaScopeId !== undefined
                    && fromSnapshot.recordKey.quotaScopeId !== parsed.stableRecordKey.quotaScopeId
                )
            )
        ) {
            throw new Error('Provider account usage adoption cannot cross quota scopes');
        }
        if (fromSnapshot.accountSubject.kind !== 'provisionalLocalSubject') {
            throw new Error(`Provider account usage adoption source ${parsed.fromRecordId} is not provisional`);
        }
        const toSnapshot = snapshotsByRecordId.get(parsed.toRecordId);
        const hadFromSources = sourcesByRecordId.has(parsed.fromRecordId);
        const hadToSources = sourcesByRecordId.has(parsed.toRecordId);
        const fromSources = sourcesByRecordId.get(parsed.fromRecordId) ?? [];
        const toSources = sourcesByRecordId.get(parsed.toRecordId) ?? [];
        const targetSources = mergeParsedSources(
            toSources,
            fromSources,
        );
        const snapshot = toSnapshot
            ? ProviderAccountUsageSnapshotV1Schema.parse({
                ...toSnapshot,
                recordId: parsed.toRecordId,
                recordKey: parsed.stableRecordKey,
                providerId: parsed.providerId,
                accountSubject: {
                    kind: 'providerSubject',
                    id: parsed.stableRecordKey.accountSubjectId,
                },
            })
            : ProviderAccountUsageSnapshotV1Schema.parse({
                ...fromSnapshot,
                recordId: parsed.toRecordId,
                recordKey: parsed.stableRecordKey,
                providerId: parsed.providerId,
                accountSubject: {
                    kind: 'providerSubject',
                    id: parsed.stableRecordKey.accountSubjectId,
                },
            });
        const targetRedirect = redirectsByRecordId.get(parsed.toRecordId);
        const targetStableRecordKey = stableRecordKeysByRecordId.get(parsed.toRecordId);
        const targetSourceRecordIds = new Map(
            targetSources.map((source) => {
                const key = sourceKeyOfParsed(source);
                return [key, sourceRecordIdsByKey.get(key)] as const;
            }),
        );

        return {
            status: 'adopted',
            fromRecordId: parsed.fromRecordId,
            toRecordId: parsed.toRecordId,
            snapshot,
            observation: { sources: targetSources },
            commit: () => {
                const currentFromRecordId = resolveRedirect(parsed.fromRecordId);
                if (currentFromRecordId !== parsed.fromRecordId) {
                    if (currentFromRecordId === parsed.toRecordId) {
                        return {
                            status: 'already_adopted',
                            fromRecordId: parsed.fromRecordId,
                            toRecordId: parsed.toRecordId,
                        };
                    }
                    throw new Error(
                        `Provider account usage record ${parsed.fromRecordId} changed before adoption commit`,
                    );
                }
                if (
                    snapshotsByRecordId.get(parsed.fromRecordId) !== fromSnapshot
                    || snapshotsByRecordId.get(parsed.toRecordId) !== toSnapshot
                    || sourcesByRecordId.has(parsed.fromRecordId) !== hadFromSources
                    || sourcesByRecordId.has(parsed.toRecordId) !== hadToSources
                    || (hadFromSources && sourcesByRecordId.get(parsed.fromRecordId) !== fromSources)
                    || (hadToSources && sourcesByRecordId.get(parsed.toRecordId) !== toSources)
                    || redirectsByRecordId.get(parsed.toRecordId) !== targetRedirect
                    || stableRecordKeysByRecordId.get(parsed.toRecordId) !== targetStableRecordKey
                    || [...targetSourceRecordIds].some(
                        ([key, recordId]) => sourceRecordIdsByKey.get(key) !== recordId,
                    )
                ) {
                    throw new Error(
                        `Provider account usage adoption ${parsed.fromRecordId} changed before commit`,
                    );
                }
                if (redirectChainContains(parsed.toRecordId, parsed.fromRecordId)) {
                    throw new Error(
                        `Provider account usage adoption would create a redirect cycle from ${parsed.fromRecordId} to ${parsed.toRecordId}`,
                    );
                }

                redirectsByRecordId.set(parsed.fromRecordId, parsed.toRecordId);
                stableRecordKeysByRecordId.set(parsed.toRecordId, parsed.stableRecordKey);
                setRecordSources(parsed.toRecordId, targetSources);
                snapshotsByRecordId.set(parsed.toRecordId, snapshot);
                snapshotsByRecordId.delete(parsed.fromRecordId);
                sourcesByRecordId.delete(parsed.fromRecordId);

                return {
                    status: 'adopted',
                    fromRecordId: parsed.fromRecordId,
                    toRecordId: parsed.toRecordId,
                };
            },
        };
    }

    function resolveRecordId(recordId: string): ProviderAccountUsageSnapshotV1 | null {
        return snapshotsByRecordId.get(resolveRedirect(recordId)) ?? null;
    }

    function listSnapshots(): readonly ProviderAccountUsageSnapshotV1[] {
        return [...snapshotsByRecordId.entries()]
            .filter(([recordId]) => resolveRedirect(recordId) === recordId)
            .map(([, snapshot]) => snapshot)
            .sort((left, right) => left.recordId.localeCompare(right.recordId));
    }

    function resolveBySource(source: ConnectedServiceUsageSourceV1): ProviderAccountUsageSnapshotV1 | null {
        const recordId = sourceRecordIdsByKey.get(sourceKey(source));
        if (!recordId) return null;
        return snapshotsByRecordId.get(resolveRedirect(recordId)) ?? null;
    }

    function retainSourcesForProfile(input: Parameters<ProviderAccountUsageStore['retainSourcesForProfile']>[0]): void {
        const serviceId = ConnectedAccountServiceKeyIngressSchema.parse(input.serviceId);
        for (const [recordId, sources] of sourcesByRecordId) {
            const snapshot = snapshotsByRecordId.get(recordId);
            if (snapshot && (input.usageIdentity
                ? isProviderAccountUsageIdentityMatch(snapshot.recordKey, input.context, input.usageIdentity)
                : isProviderAccountUsageOrganizationContextMatch(snapshot.recordKey, input.context))) continue;
            const retained = sources.filter((source) => {
                if (source.serviceId !== serviceId || source.profileId !== input.profileId) return true;
                const key = sourceKeyOfParsed(source);
                if (sourceRecordIdsByKey.get(key) === recordId) sourceRecordIdsByKey.delete(key);
                return false;
            });
            if (retained.length !== sources.length) sourcesByRecordId.set(recordId, retained);
        }
    }

    function removeSource(source: ConnectedServiceUsageSourceV1): void {
        const key = sourceKey(source);
        const recordId = sourceRecordIdsByKey.get(key);
        if (!recordId) return;
        sourceRecordIdsByKey.delete(key);
        const sources = sourcesByRecordId.get(recordId) ?? [];
        sourcesByRecordId.set(recordId, sources.filter(candidate => sourceKeyOfParsed(candidate) !== key));
    }

    function publishAdvancedSnapshot(
        previous: ProviderAccountUsageSnapshotV1 | null,
        snapshot: ProviderAccountUsageSnapshotV1,
        clearedPools: readonly QuotaClearedPool[] = [],
    ): void {
        const isCurrent = snapshotsByRecordId.get(snapshot.recordId) === snapshot;
        if (!isCurrent && clearedPools.length === 0) return;
        // A newer reading can arrive while a committed pool clear is being written.
        for (const listener of snapshotAdvancedListeners) listener(isCurrent ? previous : snapshot, snapshot, clearedPools);
    }

    return {
        recordSnapshot,
        subscribeToAdvancedSnapshots(listener) {
            snapshotAdvancedListeners.add(listener);
            return () => { snapshotAdvancedListeners.delete(listener); };
        },
        publishAdvancedSnapshot,
        resolveRecordId,
        resolveBySource,
        removeSource,
        listSnapshots,
        retainSourcesForProfile,
        prepareAdoption,
    };
}
