import { releaseCompletedServerRequest } from '@/sync/runtime/orchestration/serverScopedRpc/releaseCompletedServerRequest';
import {
    PluginAccountAvailabilityIntentReadAnswerV1,
    PluginAccountAvailabilityIntentsListAnswerV1,
    PluginAccountAvailabilityMaterializationsReadAnswerV1,
    PluginAvailabilityActionHttpPathsV1,
    PluginAvailabilityIntentReadActionOutputV1Schema,
    PluginAvailabilityIntentsListActionOutputV1Schema,
    PLUGIN_ACCOUNT_AVAILABILITY_INTENT_PAGE_SIZE,
    PLUGIN_AVAILABILITY_COMPACT_CENSUS_MEDIA_TYPE,
    PLUGIN_AVAILABILITY_GROUP_REPORT_TIME_QUERY,
    PLUGIN_AVAILABILITY_INCLUDE_INTENT_CENSUS_QUERY,
    PLUGIN_AVAILABILITY_OMIT_INTENT_DECLARATIONS_QUERY,
    type PluginAccountAvailabilityIntentReadResponseV1,
    type PluginAvailabilityIntentReadActionInputV1,
    type PluginAccountDeclarationBodyV1,
    type PluginAvailabilityMaterializationsReadActionOutputV1,
} from '@happier-dev/protocol/plugins/availability';
import type { PluginUiArtifactDigestV1 } from '@happier-dev/protocol/plugins/ui';
import { PluginDomainChangeEntrySchema } from '@happier-dev/protocol/changes';

import { apiSocket } from '@/sync/api/session/apiSocket';
import { ServerFetchReadSupersededError, type ServerFetch } from '@/sync/http/client';
import {
    captureActiveServerAccountScopeLifetime,
    type ActiveServerAccountScopeLifetime,
} from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { captureServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import type { ExactPluginMaterializations, PluginAccountAvailabilitySnapshot } from '@/sync/domains/plugins/availability/reader';
import {
    parsePluginAvailabilityResponse,
    PluginAvailabilityInvalidResponseError,
    isPluginAvailabilityResponseFailure,
    type PluginAvailabilityResponseFailure,
} from '@/sync/domains/plugins/availability/responseFailure';
import { postJson } from './request';

type ProjectionServerSnapshot = Readonly<{
    serverId: string | null;
    generation: number;
}>;

type ProjectionRequestAuthority = Readonly<{
    request: ServerFetch;
    release?: () => Promise<void>;
}>;

export type ActivePluginAccountAvailabilityProjectionHydratorDependencies = Readonly<{
    captureLifetime: () => ActiveServerAccountScopeLifetime | null;
    getServerSnapshot: () => ProjectionServerSnapshot;
    captureRequestAuthority: (
        scope: ServerAccountScope,
    ) => Promise<ProjectionRequestAuthority>;
}>;

export type ActivePluginAccountAvailabilityRefresh = Readonly<{
    scope: ServerAccountScope;
    snapshot: PluginAccountAvailabilitySnapshot;
    failedPluginIds: readonly string[];
    intentCensusIncomplete?: boolean;
    terminalFailure?: PluginAvailabilityResponseFailure;
    /**
     * Present on a row-level read: the snapshot holds only these plugins'
     * facts (every current Account Machine, filtered to them). Absent means
     * a complete read.
     */
    pluginIds?: readonly string[];
}>;

export type ActivePluginAccountAvailabilityProjectionHydrator = Readonly<{
    /** Records closed Availability hints, retires stale reads, and names only affected plugins. */
    invalidate: (changes: readonly unknown[]) => readonly string[];
    /** Mutation receipts and exact semantic demand name the same pending resources as hints. */
    requestPlugins: (pluginIds: readonly string[]) => void;
    /** A structural/unknown/gap request: the next refresh reads the whole Account inventory. */
    requireFullRefresh: () => void;
    /** Clears remembered plugin ids when the Account lifetime/reset owner retires. */
    reset: () => void;
    /**
     * Reads current facts with explicit census failures, or null after scope
     * retirement. Exact consumers name their plugins. A complete discovery
     * consumer gets the full inventory, then applies named changes to it.
     */
    refresh: (options?: Readonly<{
        pluginIds?: readonly string[];
        canMergePlugins?: (scope: ServerAccountScope) => boolean;
        onlyPending?: boolean;
    }>) => Promise<ActivePluginAccountAvailabilityRefresh | null>;
    /**
     * Content-addressed release-less declaration bodies for the named digests,
     * each admitted once by this read; empty after scope retirement. Currentness
     * stays with the projection: a digest names immutable content.
     */
    readDeclarationBodies: (pluginId: string, digests: readonly PluginUiArtifactDigestV1[]) => Promise<readonly PluginAccountDeclarationBodyV1[]>;
    readEventDeclarationIntent: (scope: ServerAccountScope, pluginId: string) => Promise<PluginAccountAvailabilityIntentReadResponseV1 | null>;
    readExactMaterializations: (scope: ServerAccountScope, pluginId: string, signal: AbortSignal) => Promise<ExactPluginMaterializations | null>;
}>;

type NamedIntentRead = Readonly<{
    pluginId: string;
    response: ReturnType<typeof PluginAvailabilityIntentReadActionOutputV1Schema.parse>;
}>;

function scopesEqual(left: ServerAccountScope | null, right: ServerAccountScope): boolean {
    return left?.serverId === right.serverId && left.accountId === right.accountId;
}

function sameServerSnapshot(
    left: ProjectionServerSnapshot,
    right: ProjectionServerSnapshot,
): boolean {
    return left.serverId === right.serverId && left.generation === right.generation;
}

function assertIntentResponseIdentity(input: Readonly<{
    pluginId: string;
    response: ReturnType<typeof PluginAvailabilityIntentReadActionOutputV1Schema.parse>;
}>, scope: ServerAccountScope): void {
    const { response } = input;
    if (response.intent && response.intent.pluginId !== input.pluginId) {
        throw new PluginAvailabilityInvalidResponseError('intent_identity', scope);
    }
    if (response.release && response.release.ref.pluginId !== input.pluginId) {
        throw new PluginAvailabilityInvalidResponseError('intent_identity', scope);
    }
    if (response.uiArtifacts.some((link) => link.release.pluginId !== input.pluginId)) {
        throw new PluginAvailabilityInvalidResponseError('intent_identity', scope);
    }
    if (response.packageAssets.some((link) => link.release.pluginId !== input.pluginId)) {
        throw new PluginAvailabilityInvalidResponseError('intent_identity', scope);
    }
}

function defaultDependencies(addressedLifetime?: ServerAccountScopeLifetime): ActivePluginAccountAvailabilityProjectionHydratorDependencies {
    return {
        // Keep the active-scope import behind the invocation boundary. Sync
        // constructs this hydrator while the sync/store module graph is still
        // initializing, so eagerly reading the imported binding creates a TDZ
        // cycle even though no Availability read has started yet.
        captureLifetime: addressedLifetime ? () => addressedLifetime : () => captureActiveServerAccountScopeLifetime(),
        getServerSnapshot: addressedLifetime ? () => ({ serverId: addressedLifetime.scope.serverId, generation: 0 }) : () => {
            const snapshot = getActiveServerSnapshot();
            return { serverId: snapshot.serverId, generation: snapshot.generation };
        },
        captureRequestAuthority: async (scope) => {
            const authority = await captureServerRequestAuthorityForServerAccountScope({
                scope,
                activeRequest: (path, init, options) => apiSocket.request(path, init, options),
            });
            return { request: authority.request, release: authority.release };
        },
    };
}

/** Returns the unadmitted page body: the caller admits it only while its read is still current. */
async function postIntentList(
    authority: ProjectionRequestAuthority,
    knownPluginIds: readonly string[],
    signal: AbortSignal,
    scope: ServerAccountScope,
    cursor?: string,
): Promise<unknown> {
    const path = PluginAvailabilityActionHttpPathsV1[
        'account.plugins.availability.intents.list'
    ];
    return await postJson(authority, path, {
        // The server merges these identities with its own next page. One
        // lookahead identity lets it own continuation without resending
        // the entire materialized/remembered inventory on every request.
        knownPluginIds: knownPluginIds.filter(pluginId => !cursor || pluginId > cursor)
            .slice(0, PLUGIN_ACCOUNT_AVAILABILITY_INTENT_PAGE_SIZE + 1),
        omitDeclarations: true,
        ...(cursor ? { cursor } : {}),
    }, signal, 'intent_census', scope);
}

/**
 * One active-Account reader for the closed Availability HTTP family. It owns
 * neither the projection nor a second cache/currentness record: callers apply
 * its per-plugin results only after Account scope, server generation, and
 * request supersession have been fenced.
 */
export function createActivePluginAccountAvailabilityProjectionHydrator(
    overrides: Partial<ActivePluginAccountAvailabilityProjectionHydratorDependencies> = {},
    addressedLifetime?: ServerAccountScopeLifetime,
): ActivePluginAccountAvailabilityProjectionHydrator {
    const defaults = defaultDependencies(addressedLifetime);
    const dependencies: ActivePluginAccountAvailabilityProjectionHydratorDependencies = {
        ...defaults,
        ...overrides,
    };
    let trackedScope: ServerAccountScope | null = null;
    let knownPluginIds = new Set<string>();
    let requestEpoch = 0;
    // Plugins named by Availability hints and not yet read. A refresh takes
    // them and puts them back unless its read is returned.
    let pendingPluginIds = new Set<string>();
    // Structural requests are counted so one arriving during a complete read
    // still gets its own complete read afterwards.
    let fullRefreshRequests = 1;
    let fullRefreshesSatisfied = 0;
    const namedRefreshesSatisfied = new Map<string, number>();
    // An intent census retry continues the last full acquisition. An
    // Availability change, a new full request or scope retirement starts over.
    let materializationsForIntentRetry: Readonly<{
        serverSnapshot: ProjectionServerSnapshot;
        result: PluginAvailabilityMaterializationsReadActionOutputV1;
    }> | null = null;

    const requireFullRefresh = (): void => {
        fullRefreshRequests += 1;
        namedRefreshesSatisfied.clear();
        materializationsForIntentRetry = null;
    };

    const reset = (): void => {
        requestEpoch += 1;
        trackedScope = null;
        knownPluginIds = new Set<string>();
        pendingPluginIds = new Set<string>();
        requireFullRefresh();
    };

    const ensureScope = (scope: ServerAccountScope): void => {
        if (scopesEqual(trackedScope, scope)) return;
        trackedScope = scope;
        knownPluginIds = new Set<string>();
        pendingPluginIds = new Set<string>();
        requireFullRefresh();
        requestEpoch += 1;
    };

    const isCurrent = (
        lifetime: ActiveServerAccountScopeLifetime,
        serverSnapshot: ProjectionServerSnapshot,
        epoch: number,
    ): boolean => {
        if (!lifetime.isCurrent() || !scopesEqual(trackedScope, lifetime.scope)
            || !sameServerSnapshot(dependencies.getServerSnapshot(), serverSnapshot)) return false;
        // Same-Account waiters need the replacement attempt to publish before they resume.
        if (requestEpoch !== epoch) throw new ServerFetchReadSupersededError('Plugin Availability read superseded');
        return true;
    };

    const requestPlugins = (pluginIds: readonly string[]): void => {
        const lifetime = dependencies.captureLifetime();
        if (!lifetime) {
            reset();
            return;
        }
        ensureScope(lifetime.scope);
        for (const pluginId of pluginIds) {
            knownPluginIds.add(pluginId);
            pendingPluginIds.add(pluginId);
        }
        if (pluginIds.length > 0) {
            requestEpoch += 1;
            materializationsForIntentRetry = null;
        }
    };

    const invalidate = (changes: readonly unknown[]): readonly string[] => {
        const affectedPluginIds = new Set<string>();
        for (const change of changes) {
            const parsed = PluginDomainChangeEntrySchema.safeParse(change);
            if (!parsed.success || parsed.data.hint.pluginDomain !== 'availability') continue;
            affectedPluginIds.add(parsed.data.hint.pluginId);
        }
        requestPlugins([...affectedPluginIds]);
        return Object.freeze([...affectedPluginIds]);
    };

    /**
     * Exact intent reads for the named plugins: one request per Availability
     * page. Each plugin settles on its own; a failed page fails its plugins.
     */
    const readNamedIntents = async (
        authority: ProjectionRequestAuthority,
        pluginIds: readonly string[],
        scope: ServerAccountScope,
        signal: AbortSignal,
    ): Promise<readonly PromiseSettledResult<NamedIntentRead>[]> => {
        const pages: (readonly string[])[] = [];
        for (let start = 0; start < pluginIds.length; start += PLUGIN_ACCOUNT_AVAILABILITY_INTENT_PAGE_SIZE) {
            pages.push(pluginIds.slice(start, start + PLUGIN_ACCOUNT_AVAILABILITY_INTENT_PAGE_SIZE));
        }
        const pageReads = await Promise.allSettled(pages.map(async page => parsePluginAvailabilityResponse(
            PluginAccountAvailabilityIntentsListAnswerV1,
            await postJson(authority, PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'],
                { pluginIds: page, omitDeclarations: true }, signal, 'intent_census', scope),
            'intent_census', scope,
        )));
        return pages.flatMap((page, index): PromiseSettledResult<NamedIntentRead>[] => {
            const pageRead = pageReads[index]!;
            if (pageRead.status === 'rejected') return page.map(() => ({ status: 'rejected', reason: pageRead.reason }));
            const expected = new Set(page);
            const { intentReads, failedPluginIds, nextCursor } = pageRead.value;
            if (nextCursor || intentReads.some(entry => !expected.has(entry.pluginId)) || failedPluginIds.some(id => !expected.has(id))) {
                const reason = new PluginAvailabilityInvalidResponseError('intent_census', scope);
                return page.map(() => ({ status: 'rejected', reason }));
            }
            const responses = new Map(intentReads.map(entry => [entry.pluginId, entry.response]));
            return page.map((pluginId): PromiseSettledResult<NamedIntentRead> => {
                const response = responses.get(pluginId);
                // The Home reports a plugin it could not read as failed (or omits it).
                if (!response) return { status: 'rejected', reason: undefined };
                try {
                    assertIntentResponseIdentity({ pluginId, response }, scope);
                } catch (error) {
                    return { status: 'rejected', reason: error };
                }
                return { status: 'fulfilled', value: Object.freeze({ pluginId, response }) };
            });
        });
    };

    /**
     * Row-level read for plugins named by Availability hints: their
     * materializations on every current Account Machine (`pluginIds` filter)
     * and their exact intent reads. 'incomplete' means the Home omitted an
     * unreadable Machine, whose rows are then unknown rather than removed.
     */
    const readNamedPlugins = async (
        authority: ProjectionRequestAuthority,
        pluginIds: readonly string[],
        lifetime: ActiveServerAccountScopeLifetime,
        serverSnapshot: ProjectionServerSnapshot,
        epoch: number,
        signal: AbortSignal,
        intentOutcomes: ReturnType<typeof readNamedIntents>,
    ): Promise<ActivePluginAccountAvailabilityRefresh | 'incomplete' | null> => {
        const scope = lifetime.scope;
        const materializationsBody = await postJson(
            authority,
            `${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']}?${PLUGIN_AVAILABILITY_GROUP_REPORT_TIME_QUERY}=1`,
            { pluginIds },
            signal,
            'materializations',
            scope,
            PLUGIN_AVAILABILITY_COMPACT_CENSUS_MEDIA_TYPE,
        );
        const outcomes = await intentOutcomes;
        // Admission (manifest validation) is the cost of a read: a superseded body is dropped unread.
        if (!isCurrent(lifetime, serverSnapshot, epoch)) return null;
        const materializations = parsePluginAvailabilityResponse(PluginAccountAvailabilityMaterializationsReadAnswerV1,
            materializationsBody, 'materializations', scope);
        if (materializations.inventoryComplete === false) return 'incomplete';
        const failedPluginIds: string[] = [];
        const intentReads: PluginAccountAvailabilitySnapshot['intentReads'][number][] = [];
        let terminalFailure: PluginAvailabilityResponseFailure | undefined;
        outcomes.forEach((outcome, index) => {
            if (outcome.status === 'fulfilled') {
                intentReads.push(outcome.value);
                return;
            }
            if (isPluginAvailabilityResponseFailure(outcome.reason)) terminalFailure = outcome.reason;
            failedPluginIds.push(pluginIds[index]!);
        });
        return Object.freeze({
            scope,
            pluginIds: Object.freeze([...pluginIds]),
            failedPluginIds: Object.freeze(failedPluginIds),
            ...(terminalFailure ? { terminalFailure } : {}),
            snapshot: Object.freeze({
                availabilityCursor: materializations.availabilityCursor,
                inventoryComplete: true,
                releases: Object.freeze(materializations.releases ?? []),
                intentReads: Object.freeze(intentReads),
                materializations: Object.freeze(materializations.snapshots.flatMap(
                    (snapshot) => snapshot.materializations,
                )),
                snapshots: Object.freeze(materializations.snapshots.map((snapshot) => Object.freeze({
                    ...snapshot,
                    materializations: Object.freeze([...snapshot.materializations]),
                }))),
            }),
        });
    };

    const refresh = async (options?: Readonly<{
        pluginIds?: readonly string[];
        canMergePlugins?: (scope: ServerAccountScope) => boolean;
        onlyPending?: boolean;
    }>): Promise<ActivePluginAccountAvailabilityRefresh | null> => {
        const lifetime = dependencies.captureLifetime();
        if (!lifetime || !lifetime.isCurrent()) return null;
        ensureScope(lifetime.scope);
        const namedDemand = options?.pluginIds;
        const hasCurrentFullInventory = fullRefreshesSatisfied >= fullRefreshRequests && options?.canMergePlugins?.(lifetime.scope) === true;
        const requestedPlugins = namedDemand?.filter(pluginId => pendingPluginIds.has(pluginId)
            || (!hasCurrentFullInventory && namedRefreshesSatisfied.get(pluginId) !== fullRefreshRequests));
        if (requestedPlugins?.length === 0) return null;
        if (options?.onlyPending && !namedDemand && hasCurrentFullInventory && pendingPluginIds.size === 0
            && materializationsForIntentRetry === null) return null;
        const serverSnapshot = dependencies.getServerSnapshot();
        if (serverSnapshot.serverId !== lifetime.scope.serverId) return null;
        const epoch = ++requestEpoch;
        const fullRequestsAtStart = fullRefreshRequests;
        const takenPluginIds = [...new Set(requestedPlugins ?? pendingPluginIds)].sort();
        for (const pluginId of takenPluginIds) pendingPluginIds.delete(pluginId);
        let materializations = materializationsForIntentRetry
            && sameServerSnapshot(materializationsForIntentRetry.serverSnapshot, serverSnapshot)
            ? materializationsForIntentRetry.result : null;
        // Exact consumers never enumerate other plugins. Complete discovery can
        // apply named hints when it still holds a complete inventory.
        const rowLevel = namedDemand !== undefined || (materializations === null && takenPluginIds.length > 0
            && hasCurrentFullInventory);
        let returned = false;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        let authority: ProjectionRequestAuthority | null = null;
        try {
            authority = await dependencies.captureRequestAuthority(lifetime.scope);
            const capturedAuthority = authority;
            if (!isCurrent(lifetime, serverSnapshot, epoch)) return null;
            // The row-level path needs exact intents and can read them in
            // parallel. A full census already includes the named plugins.
            const namedIntentOutcomes = rowLevel
                ? readNamedIntents(capturedAuthority, takenPluginIds, lifetime.scope, controller.signal)
                : undefined;

            if (rowLevel) {
                const named = await readNamedPlugins(capturedAuthority, takenPluginIds, lifetime, serverSnapshot, epoch, controller.signal,
                    namedIntentOutcomes!);
                if (named === null) return null;
                if (named !== 'incomplete') {
                    for (const { pluginId } of named.snapshot.intentReads) {
                        knownPluginIds.add(pluginId);
                        namedRefreshesSatisfied.set(pluginId, fullRequestsAtStart);
                    }
                    // Failed plugins stay named for the Sync owner's retry.
                    for (const pluginId of named.failedPluginIds) pendingPluginIds.add(pluginId);
                    returned = true;
                    return named;
                }
                if (namedDemand) throw new Error('Named Plugin Availability inventory is incomplete.');
                // An omitted Machine cannot be merged row-level: read everything.
            }

            let firstIntentPage: PluginAvailabilityMaterializationsReadActionOutputV1['intentCensus'];
            if (!materializations) {
                const path = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read'];
                const censusPath = knownPluginIds.size === 0
                    ? `${path}?${PLUGIN_AVAILABILITY_GROUP_REPORT_TIME_QUERY}=1&${PLUGIN_AVAILABILITY_INCLUDE_INTENT_CENSUS_QUERY}=1&${PLUGIN_AVAILABILITY_OMIT_INTENT_DECLARATIONS_QUERY}=1`
                    : `${path}?${PLUGIN_AVAILABILITY_GROUP_REPORT_TIME_QUERY}=1`;
                const materializationsBody = await postJson(
                    capturedAuthority,
                    censusPath,
                    {},
                    controller.signal,
                    'materializations',
                    lifetime.scope,
                    PLUGIN_AVAILABILITY_COMPACT_CENSUS_MEDIA_TYPE,
                );
                // Admission (manifest validation) is the cost of a read: a superseded body is dropped unread.
                if (!isCurrent(lifetime, serverSnapshot, epoch)) return null;
                materializations = parsePluginAvailabilityResponse(PluginAccountAvailabilityMaterializationsReadAnswerV1,
                    materializationsBody, 'materializations', lifetime.scope);
                firstIntentPage = materializations.intentCensus;
            }

            const pluginIds = new Set(knownPluginIds);
            for (const snapshot of materializations.snapshots) {
                for (const materialization of snapshot.materializations) {
                    pluginIds.add(materialization.pluginId);
                }
            }
            const sortedPluginIds = [...pluginIds].sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
            // Materializations discover plugins that have no Account intent row.
            // A bundled first page already includes them; the same paging path
            // handles the remaining ids and servers that answer with inventory only.
            const failedPluginIds = new Set<string>();
            const intentReadsByPluginId = new Map<string, ReturnType<typeof PluginAvailabilityIntentsListActionOutputV1Schema.parse>['intentReads'][number]>();
            const accountedPluginIds = new Set<string>();
            let cursor: string | undefined;
            let intentCensusIncomplete = false;
            let terminalFailure: PluginAvailabilityResponseFailure | undefined;
            do {
                let page: ReturnType<typeof PluginAvailabilityIntentsListActionOutputV1Schema.parse>;
                try {
                    if (firstIntentPage) {
                        page = firstIntentPage;
                        firstIntentPage = undefined;
                    } else {
                        const body = await postIntentList(capturedAuthority, sortedPluginIds, controller.signal, lifetime.scope, cursor);
                        if (!isCurrent(lifetime, serverSnapshot, epoch)) return null;
                        page = parsePluginAvailabilityResponse(PluginAccountAvailabilityIntentsListAnswerV1, body,
                            'intent_census', lifetime.scope);
                    }
                    const previousCursor = cursor;
                    if (previousCursor && (page.intentReads.some(entry => entry.pluginId <= previousCursor)
                        || page.failedPluginIds.some(pluginId => pluginId <= previousCursor))) {
                        throw new PluginAvailabilityInvalidResponseError('intent_census', lifetime.scope);
                    }
                } catch (error) {
                    if (!isCurrent(lifetime, serverSnapshot, epoch)) return null;
                    if (isPluginAvailabilityResponseFailure(error)) terminalFailure = error;
                    intentCensusIncomplete = true;
                    break;
                }
                for (const pluginId of page.pluginIds) pluginIds.add(pluginId);
                for (const pluginId of page.failedPluginIds) {
                    pluginIds.add(pluginId);
                    accountedPluginIds.add(pluginId);
                    failedPluginIds.add(pluginId);
                }
                for (const entry of page.intentReads) {
                    pluginIds.add(entry.pluginId);
                    accountedPluginIds.add(entry.pluginId);
                    try {
                        assertIntentResponseIdentity(entry, lifetime.scope);
                        intentReadsByPluginId.set(entry.pluginId, Object.freeze(entry));
                    } catch (error) {
                        if (error instanceof PluginAvailabilityInvalidResponseError) terminalFailure = error;
                        failedPluginIds.add(entry.pluginId);
                    }
                }
                cursor = page.nextCursor ?? undefined;
            } while (cursor);
            // A failed census page can leave a named demand unanswered. Recover
            // only those intents and reuse the exact reads already made if a
            // row-level inventory fell back to a full census.
            const recoveryIds = takenPluginIds.filter(pluginId => !intentReadsByPluginId.has(pluginId) || failedPluginIds.has(pluginId));
            if (recoveryIds.length > 0) {
                const requestedIds = namedIntentOutcomes ? takenPluginIds : recoveryIds;
                const outcomes = await (namedIntentOutcomes
                    ?? readNamedIntents(capturedAuthority, recoveryIds, lifetime.scope, controller.signal));
                if (!isCurrent(lifetime, serverSnapshot, epoch)) return null;
                const recovery = new Set(recoveryIds);
                outcomes.forEach((outcome, index) => {
                    const pluginId = requestedIds[index]!;
                    if (!recovery.has(pluginId)) return;
                    if (outcome.status === 'fulfilled') {
                        intentReadsByPluginId.set(pluginId, outcome.value);
                        failedPluginIds.delete(pluginId);
                        accountedPluginIds.add(pluginId);
                    } else {
                        failedPluginIds.add(pluginId);
                        if (isPluginAvailabilityResponseFailure(outcome.reason)) terminalFailure = outcome.reason;
                    }
                });
            }
            const intentReads = [...intentReadsByPluginId.values()];
            for (const pluginId of sortedPluginIds) {
                if (!accountedPluginIds.has(pluginId)) failedPluginIds.add(pluginId);
            }
            for (const pluginId of failedPluginIds) {
                pluginIds.add(pluginId);
                pendingPluginIds.add(pluginId);
            }
            knownPluginIds = pluginIds;
            fullRefreshesSatisfied = Math.max(fullRefreshesSatisfied, fullRequestsAtStart);
            materializationsForIntentRetry = intentCensusIncomplete && terminalFailure?.retryable !== false
                && materializations.inventoryComplete !== false && fullRequestsAtStart === fullRefreshRequests
                ? { serverSnapshot, result: materializations } : null;
            returned = true;
            return Object.freeze({
                scope: lifetime.scope,
                failedPluginIds: Object.freeze([...failedPluginIds]),
                ...(intentCensusIncomplete ? { intentCensusIncomplete: true } : {}),
                ...(terminalFailure ? { terminalFailure } : {}),
                snapshot: Object.freeze({
                    availabilityCursor: materializations.availabilityCursor,
                    inventoryComplete: materializations.inventoryComplete !== false,
                    releases: Object.freeze(materializations.releases ?? []),
                    intentReads: Object.freeze(intentReads),
                    materializations: Object.freeze(materializations.snapshots.flatMap(
                        (snapshot) => snapshot.materializations,
                    )),
                    snapshots: Object.freeze(materializations.snapshots.map((snapshot) => Object.freeze({
                        ...snapshot,
                        materializations: Object.freeze([...snapshot.materializations]),
                    }))),
                }),
            });
        } catch (error) {
            if (!isCurrent(lifetime, serverSnapshot, epoch)) return null;
            throw error;
        } finally {
            // A superseded, failed or retired read leaves its named plugins
            // pending for the trailing refresh of the same Account.
            if (!returned && scopesEqual(trackedScope, lifetime.scope)) {
                for (const pluginId of takenPluginIds) pendingPluginIds.add(pluginId);
            }
            await releaseCompletedServerRequest(authority);
            retirement.dispose();
        }
    };

    const readDeclarationIntent = async (
        lifetime: ActiveServerAccountScopeLifetime,
        input: PluginAvailabilityIntentReadActionInputV1,
    ): Promise<PluginAccountAvailabilityIntentReadResponseV1 | null> => {
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        let authority: ProjectionRequestAuthority | null = null;
        try {
            authority = await dependencies.captureRequestAuthority(lifetime.scope);
            if (!lifetime.isCurrent()) return null;
            const body = await postJson(authority, PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read'],
                input, controller.signal, 'intent_census', lifetime.scope);
            if (!lifetime.isCurrent()) return null;
            const response = parsePluginAvailabilityResponse(PluginAccountAvailabilityIntentReadAnswerV1, body,
                'intent_census', lifetime.scope);
            assertIntentResponseIdentity({ pluginId: input.pluginId, response }, lifetime.scope);
            return response;
        } catch (error) {
            if (!lifetime.isCurrent()) return null;
            throw error;
        } finally {
            await releaseCompletedServerRequest(authority);
            retirement.dispose();
        }
    };

    const readDeclarationBodies = async (pluginId: string, digests: readonly PluginUiArtifactDigestV1[]): Promise<readonly PluginAccountDeclarationBodyV1[]> => {
        const lifetime = dependencies.captureLifetime();
        if (!lifetime?.isCurrent() || digests.length === 0) return [];
        const response = await readDeclarationIntent(lifetime, { pluginId, declarationDigests: [...digests] });
        const requested = new Set<string>(digests);
        return Object.freeze((response?.declarationBodies ?? []).filter(entry => requested.has(entry.declarationDigestSha256)
            && entry.manifest.id === pluginId));
    };

    const readEventDeclarationIntent: ActivePluginAccountAvailabilityProjectionHydrator['readEventDeclarationIntent'] = (scope, pluginId) => {
        const lifetime = dependencies.captureLifetime();
        if (!lifetime?.isCurrent() || !scopesEqual(lifetime.scope, scope)) return Promise.resolve(null);
        return readDeclarationIntent(lifetime, { pluginId });
    };

    const readExactMaterializations: ActivePluginAccountAvailabilityProjectionHydrator['readExactMaterializations'] = async (scope, pluginId, signal) => {
        const lifetime = dependencies.captureLifetime();
        if (!lifetime || !scopesEqual(lifetime.scope, scope) || !lifetime.isCurrent() || signal.aborted) return null;
        const controller = new AbortController();
        const cancel = () => controller.abort();
        const retirement = lifetime.onRetire(cancel);
        signal.addEventListener('abort', cancel, { once: true });
        let authority: ProjectionRequestAuthority | null = null;
        try {
            authority = await dependencies.captureRequestAuthority(scope);
            if (controller.signal.aborted) return null;
            const body = await postJson(authority, PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read'],
                { pluginIds: [pluginId] }, controller.signal, 'materializations', scope);
            if (controller.signal.aborted || !lifetime.isCurrent()) return null;
            const response = parsePluginAvailabilityResponse(PluginAccountAvailabilityMaterializationsReadAnswerV1, body,
                'materializations', scope);
            const rows = response.snapshots.flatMap(snapshot => snapshot.materializations);
            if (rows.some(row => row.pluginId !== pluginId || row.uiArtifactSetDigest !== undefined)) {
                throw new PluginAvailabilityInvalidResponseError('materializations', scope);
            }
            return { rows, inventoryComplete: response.inventoryComplete !== false };
        } catch (error) {
            if (controller.signal.aborted || !lifetime.isCurrent()) return null;
            throw error;
        } finally {
            retirement.dispose();
            signal.removeEventListener('abort', cancel);
            await releaseCompletedServerRequest(authority);
        }
    };

    return Object.freeze({
        invalidate, requestPlugins, requireFullRefresh, reset, refresh,
        readDeclarationBodies, readEventDeclarationIntent, readExactMaterializations,
    });
}
