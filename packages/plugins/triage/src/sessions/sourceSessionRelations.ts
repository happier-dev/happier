import { readAccountDataSourceRecordsV1 } from '../corpus/configuration/accountDataSources.js';
import { readTriageAdmittedSourceIndexV1 } from '../actions/accountDataSources.js';
import type { TriageDataActionContext } from '../actions/dataContext.js';
import { isPluginError, PluginError, readPluginErrorRequestIdV1 } from '@happier-dev/plugin-sdk';
import type { PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import { projectTriageSourceInvocationFailureV1 } from '@happier-dev/triage-sources/runtime';
import {
    TriageSourceLinkSessionResultV1Schema,
    TriageSourceReadSessionLinksResultV1Schema,
    resolveTriageSourceSessionLinkSlicesV1,
    type TriageSourceSessionLinksSliceV1,
    isTriageSourceConnectedAccountInstanceV1,
    type TriageEntryRefV1,
    type TriageEntryLocatorV1,
} from '@happier-dev/triage-protocol/v1';
import { type TriageAdmittedSourceV1 } from '../actions/listEntries.js';
import type { TriageReadSourceSessionLinksResultV1, TriageSourceSessionLinksLaneV1 } from '../actions/sessionLinksProtocol.js';
import type { CorpusCollectionsV1 } from '../corpus/collections/bindCorpusCollections.js';
import type { CorpusSessionLinkRowV1, CorpusSourceInstanceRowV1 } from '../corpus/collections/rows.js';
import type { CorpusRowV1 } from '../corpus/collections/rowCodec.js';
import { readActiveConfiguredSourceRows } from '../corpus/configuration/readConfiguredSourceRows.js';
import { configuredSourceInstanceIsOwnedBy } from '../corpus/configuration/administerConfiguredSourceInstance.js';
import { createTriageConfigureSourceOfferV1 } from '../corpus/configuration/sourceSetupOffer.js';
import { entryReferenceComponents, renderSourceQualifiedId, sameTriageEntryReference } from '../corpus/identity/components.js';
import { linkEntryToSession, unlinkEntryFromSession, type TriageEntrySessionLinkDisplayV1 } from './entrySessionLinks.js';
import { readTriageSessionLinksPageV1, readTriageSessionLinksForEntriesV1, readTriageSessionLinksForSessionsV1, recoverTriageSessionLinksForSessionsV1 } from './readEntrySessionLinks.js';
import { INTERNAL_TASK_SOURCE_RECORD_V1, isInternalTaskConfiguredInstanceV1 } from '../internalTasks/configuration.js';
import { isInternalTaskReferenceV1 } from '../internalTasks/identity.js';
import { INTERNAL_TASK_DESCRIPTOR_V1 } from '../internalTasks/contribution.js';
import { projectInternalTaskSessionLinks, readInternalTaskList, readInternalTaskSessionLinks, type TaskList } from '../internalTasks/source.js';

export type TriageSourceSessionLinkV1 = Readonly<{
    entryRef: TriageEntryRefV1; sessionId: string; linkedAtMs: number; displayPath: string;
    sourceInstanceId?: string;
    sourceInstanceRevision?: number;
    sourceInstanceRowId?: string;
    locator?: TriageEntryLocatorV1;
}>;
export type TriageSessionRelationWriteV1 = Readonly<{
    entryRef: TriageEntryRefV1; sessionId: string; sourceInstanceId?: string;
    display?: TriageEntrySessionLinkDisplayV1; linked: boolean;
}>;

function failedRelationRead(error: unknown): TriageSourceSessionLinksLaneV1['health'] {
    const failure = projectTriageSourceInvocationFailureV1(error, 'sessionLinksReadFailed');
    return {
        kind: 'failed',
        failure,
        ...(isPluginError(error) ? { invocationError: {
            code: failure.code,
            retryable: error.retryable,
            ...(failure.requestId === undefined ? {} : { requestId: failure.requestId }),
        } } : {}),
    };
}

function failedRelationWrite(cause: string | PluginError, retryable?: boolean): Readonly<{ status: 'failed'; failure: PluginError }> {
    return { status: 'failed', failure: typeof cause === 'string'
        ? new PluginError({ code: cause, ...(retryable === undefined ? {} : { retryable }) }) : cause };
}

/** Declaration, rather than a currently executable handle, owns the kind. */
function sourceRelationKinds(source: TriageAdmittedSourceV1): readonly string[] {
    return source.descriptor.sessionRelations !== undefined || source.operations?.linkSession !== undefined || source.operations?.readSessionLinks !== undefined
        ? source.descriptor.sessionRelations?.kindIds ?? source.descriptor.kinds.map((kind) => kind.id) : [];
}
type RelationSelection = Readonly<{ entryRef?: TriageEntryRefV1; sourceInstanceId?: string; sessionId?: string; sessionIds?: readonly string[]; kindId?: string }>;
type RelationLaneIdentity = Pick<TriageSourceSessionLinksLaneV1, 'source' | 'sourceInstanceId' | 'displayLabel'>;
type RelationScope =
    | Readonly<{ kind: 'ready'; row: CorpusSourceInstanceRowV1; source: TriageAdmittedSourceV1 | undefined; lane: RelationLaneIdentity;
        roleKinds: readonly string[]; fallbackKinds: readonly string[] }>
    | Readonly<{ kind: 'diagnostic'; lane: RelationLaneIdentity; health: TriageSourceSessionLinksLaneV1['health'] }>;

function hasUnscopedSessionDemand(input: RelationSelection) {
    return (input.sessionId !== undefined || input.sessionIds !== undefined) && input.entryRef === undefined && input.sourceInstanceId === undefined;
}

function hasNoSessionSourceScopes(input: RelationSelection, scopes: readonly RelationScope[], sources: ReadonlyMap<string, TriageAdmittedSourceV1>) {
    return hasUnscopedSessionDemand(input) && sources.size === 0 && scopes.length === 0;
}

function corpusKindsFor(input: RelationSelection, scopes: readonly RelationScope[], sources: ReadonlyMap<string, TriageAdmittedSourceV1>) {
    const kindsBySource = new Map<string, readonly string[]>();
    const requestedKind = input.entryRef?.kindId ?? input.kindId;
    if (input.sourceInstanceId === undefined) {
        for (const [sourceId, source] of sources) {
            if (input.entryRef !== undefined && sourceId !== renderSourceQualifiedId(input.entryRef.source)) continue;
            const ownedKinds = sourceRelationKinds(source);
            const kinds = source.descriptor.kinds.map(kind => kind.id).filter(kindId => !ownedKinds.includes(kindId)
                && (requestedKind === undefined || requestedKind === kindId));
            if (kinds.length > 0) kindsBySource.set(sourceId, kinds);
        }
    }
    for (const scope of scopes) if (scope.kind === 'ready' && scope.fallbackKinds.length > 0) {
        kindsBySource.set(renderSourceQualifiedId(scope.lane.source), scope.fallbackKinds);
    }
    return kindsBySource;
}

/** One kind-aware relation decision for starts, Actions and all linked readers.
 * Only a definitively non-owned kind reaches the corpus relationship owner. */
export function createTriageSourceSessionRelations(
    context: Pick<TriageDataActionContext, 'signal' | 'invocationId'> & Readonly<{
        services: Pick<TriageDataActionContext['services'], 'actions' | 'targetedContributions'>;
    }>,
    collections: Pick<CorpusCollectionsV1, 'sourceInstances' | 'sessionLinks'>,
    /** Reuse the admitted sources and exact configured lookup, including in-flight reads. */
    selected?: Readonly<{ entryRef: TriageEntryRefV1;
        record?: CorpusRowV1<CorpusSourceInstanceRowV1> | null | Promise<CorpusRowV1<CorpusSourceInstanceRowV1> | null>;
        sources?: ReadonlyMap<string, TriageAdmittedSourceV1> | Promise<ReadonlyMap<string, TriageAdmittedSourceV1>> }>,
    readTaskList?: () => Promise<TaskList | null>,
) {
    const options = { signal: context.signal };
    const current = () => readTriageAdmittedSourceIndexV1(context);
    // One invocation may link several attachments. Resolve its source/configured
    // view once; the host still validates each original operation handle at use.
    let sourcesView: ReturnType<typeof current> | undefined = selected?.sources === undefined
        ? undefined : Promise.resolve(selected.sources);
    let configuredView: ReturnType<typeof readActiveConfiguredSourceRows> | undefined;
    const accountViews = new Map<string, Promise<PluginActionResultById['connectedServices.accounts.list']['accounts'] | undefined>>();
    async function selectConfiguredInstance(instances: readonly CorpusSourceInstanceRowV1[], readEntryRef?: TriageEntryRefV1) {
        if (instances.length < 2) return instances[0];
        const host = instances[0]!.configured.localInstanceKey;
        if (instances.some(instance => instance.configured.localInstanceKey !== host)) return undefined;
        const source = readEntryRef === undefined ? undefined
            : (await readView({ entryRef: readEntryRef })).sources.get(renderSourceQualifiedId(readEntryRef.source));
        const connected = instances.filter(instance => isTriageSourceConnectedAccountInstanceV1(instance.configured));
        // Unknown identity is not a conflicting subject. PR reads prefer
        // a connected binding; writes never supply a read entry and stay strict.
        const pullRequestRead = source?.descriptor.kinds.some(kind => kind.id === readEntryRef?.kindId
            && kind.workflowSubject === 'pullRequest') === true;
        const candidates = pullRequestRead && connected.length > 0 ? connected : instances;
        const identities = await Promise.all(candidates.map(async instance => {
            if (!isTriageSourceConnectedAccountInstanceV1(instance.configured)) return undefined;
            const ref = instance.configured.binding.account;
            const serviceKey = JSON.stringify([ref.service.pluginId, ref.service.localId]);
            let accounts = accountViews.get(serviceKey);
            if (accounts === undefined) {
                // This existing host projection retains authenticated identity;
                // choosing a relation never acquires a provider credential.
                accounts = Promise.resolve().then(() => context.services.actions.execute('connectedServices.accounts.list', { service: ref.service }, options))
                    .then(result => 'accounts' in result ? result.accounts : undefined, () => undefined);
                accountViews.set(serviceKey, accounts);
            }
            return (await accounts)?.find(({ account }) => account.ref.accountId === ref.accountId
                && account.ref.service.pluginId === ref.service.pluginId
                && account.ref.service.localId === ref.service.localId)?.account.providerIdentity?.accountId;
        }));
        const knownIdentities = identities.filter((identity): identity is string => typeof identity === 'string' && identity.length > 0);
        if ((!pullRequestRead && knownIdentities.length !== candidates.length)
            || knownIdentities.some(identity => identity !== knownIdentities[0])) return undefined;
        return candidates.reduce((selected, instance) => instance.configured.instance.sourceInstanceId < selected.configured.instance.sourceInstanceId
            ? instance : selected);
    }
    function isBuiltinSelection(input: RelationSelection | undefined) {
        if (input?.entryRef !== undefined) return configuredSourceInstanceIsOwnedBy(INTERNAL_TASK_SOURCE_RECORD_V1.value, input.entryRef.source);
        return input?.sourceInstanceId === INTERNAL_TASK_SOURCE_RECORD_V1.value.configured.instance.sourceInstanceId;
    }
    function readView(input?: RelationSelection) {
        // This immutable source is already configured by its canonical owner.
        // An exact native record never needs the configured-source inventory.
        const selectedEntry = input?.entryRef !== undefined && selected?.record !== undefined
            && renderSourceQualifiedId(input.entryRef.source) === renderSourceQualifiedId(selected.entryRef.source);
        const configured = selectedEntry
            ? Promise.resolve(selected.record).then(record => ({ rows: record ? [record.value] : [],
                records: record ? [record] : [], status: 'complete' as const }))
            : isBuiltinSelection(input)
            ? Promise.resolve({ rows: [INTERNAL_TASK_SOURCE_RECORD_V1.value], records: [INTERNAL_TASK_SOURCE_RECORD_V1], status: 'complete' as const })
            : configuredView ??= (sourcesView ??= current()).then(sources => readActiveConfiguredSourceRows(collections.sourceInstances, {
                ...options, accountDataSources: readAccountDataSourceRecordsV1(sources),
            }));
        return Promise.all([sourcesView ??= current(), configured])
            .then(([sources, configured]) => ({ sources, configured }));
    }
    async function ownership(entryRef: TriageEntryRefV1): Promise<'source' | 'corpus' | 'unavailable'> {
        const { sources } = await readView({ entryRef });
        const source = sources.get(renderSourceQualifiedId(entryRef.source));
        if (source === undefined || !source.descriptor.kinds.some((kind) => kind.id === entryRef.kindId)) return 'unavailable';
        return sourceRelationKinds(source).includes(entryRef.kindId) ? 'source' : 'corpus';
    }
    type ConfiguredView = Readonly<{
        rows: readonly CorpusSourceInstanceRowV1[];
        records: readonly CorpusRowV1<CorpusSourceInstanceRowV1>[];
    }>;
    /** The read and its dependency observer consume the same admitted slices. */
    function resolveScopes(
        input: RelationSelection,
        sources: ReadonlyMap<string, TriageAdmittedSourceV1>,
        configured: ConfiguredView,
    ): readonly RelationScope[] {
        return configured.rows.filter(row => (input.sourceInstanceId === undefined || row.configured.instance.sourceInstanceId === input.sourceInstanceId)
            && (input.entryRef === undefined || configuredSourceInstanceIsOwnedBy(row, input.entryRef.source))).map((row): RelationScope => {
            const source = sources.get(row.sourceQualifiedId);
            const lane = { source: row.configured.instance.source, sourceInstanceId: row.configured.instance.sourceInstanceId,
                displayLabel: row.configured.locator?.displayLabel ?? source?.descriptor.displayName ?? row.sourceQualifiedId };
            if (row.sourceQualifiedId !== renderSourceQualifiedId(lane.source)) return { kind: 'diagnostic', lane,
                health: { kind: 'failed', failure: { class: 'unsupportedContract', code: 'sourceIdentityMismatch' } } };
            // Native task relations are Account data, not a daemon operation.
            const descriptor = isInternalTaskConfiguredInstanceV1(row.configured) ? INTERNAL_TASK_DESCRIPTOR_V1 : source?.descriptor;
            if (descriptor === undefined) return { kind: 'diagnostic', lane, health: {
                kind: 'failed', failure: { class: 'unsupportedContract', code: 'sessionLinksSourceNotAdmitted' },
            } };
            const requestedKind = input.entryRef?.kindId ?? input.kindId;
            const requestedKinds = descriptor.kinds.map(kind => kind.id).filter(kindId => requestedKind === undefined || requestedKind === kindId);
            if (requestedKinds.length === 0) return { kind: 'diagnostic', lane,
                health: { kind: 'failed', failure: { class: 'unsupportedContract', code: 'sessionLinksKindUnsupported' } } };
            const ownedKinds = source === undefined ? descriptor.sessionRelations?.kindIds ?? [] : sourceRelationKinds(source);
            return { kind: 'ready', row, source, lane, roleKinds: requestedKinds.filter(kindId => ownedKinds.includes(kindId)),
                fallbackKinds: requestedKinds.filter(kindId => !ownedKinds.includes(kindId)) };
        });
    }
    async function readScopes(input: RelationSelection): Promise<readonly RelationScope[]> {
        const { sources, configured } = await readView(input);
        return resolveScopes(input, sources, configured);
    }
    type ResolvedReadContext = Readonly<{
        sources: ReadonlyMap<string, TriageAdmittedSourceV1>;
        configured: ConfiguredView;
        scopes: readonly RelationScope[];
        instanceRevisions: ReadonlyMap<string, number>;
        instancesById: ReadonlyMap<string, CorpusSourceInstanceRowV1>;
    }>;
    const relations = {
        readSources: readView,
        ownership,
        readScopes,
        async hasCorpusReadDemand(input: RelationSelection) {
            const { sources, configured } = await readView(input);
            return corpusKindsFor(input, resolveScopes(input, sources, configured), sources).size > 0 || hasUnscopedSessionDemand(input);
        },
        async findConfiguredInstance(sourceInstanceId: string, entryRef?: TriageEntryRefV1) {
            const { configured } = await readView(entryRef === undefined ? undefined : { entryRef });
            return configured.records.find((record) => record.value.configured.instance.sourceInstanceId === sourceInstanceId) ?? null;
        },
        async write(input: TriageSessionRelationWriteV1): Promise<Readonly<{ status: 'linked'; linkTag?: string }> | Readonly<{ status: 'unlinked' | 'conflict' }>
            | Readonly<{ status: 'failed'; failure: PluginError }>> {
            try {
                const { sources, configured } = await readView(input);
                const source = sources.get(renderSourceQualifiedId(input.entryRef.source));
                const owner = await ownership(input.entryRef);
                if (source === undefined || owner === 'unavailable') return failedRelationWrite('sessionLinksSourceNotAdmitted', false);
                const instances = configured.rows.filter((row) => configuredSourceInstanceIsOwnedBy(row, input.entryRef.source)
                    && row.sourceQualifiedId === renderSourceQualifiedId(input.entryRef.source)
                    && (input.sourceInstanceId === undefined || row.configured.instance.sourceInstanceId === input.sourceInstanceId));
                if (input.sourceInstanceId !== undefined && instances.length !== 1) return failedRelationWrite('sessionLinksSourceInstanceUnavailable', false);
                const operation = source?.operations?.linkSession;
                if (owner === 'source') {
                    if (operation === undefined || source.operations?.readSessionLinks === undefined) return failedRelationWrite('sessionLinksRolesUnsupported', false);
                    const selected = await selectConfiguredInstance(instances);
                    if (selected === undefined) return failedRelationWrite(instances.length > 1
                        ? 'sessionLinksSourceInstanceRequired' : 'sessionLinksSourceInstanceUnavailable', false);
                    const entry = input.entryRef;
                    const result = TriageSourceLinkSessionResultV1Schema.parse(await context.services.actions.executeAdmittedTargetedOperation(operation, {
                        v: 1, instance: selected.configured,
                        localRef: { kindId: entry.kindId, collisionScope: entry.collisionScope, entryId: entry.entryId },
                        sessionId: input.sessionId, linked: input.linked,
                    }, options));
                    if (result.status !== (input.linked ? 'linked' : 'unlinked')) return failedRelationWrite('sessionLinksSourceWriteNotApplied');
                    // A previously persisted duplicate is removed explicitly through
                    // its relation owner after the authoritative source commit.
                    const reconciled = await unlinkEntryFromSession({ collections, entryRef: input.entryRef, sessionId: input.sessionId, signal: context.signal });
                    if (input.linked) {
                        if (reconciled.status !== 'unlinked') {
                            const failure = reconciled.status === 'failed' ? reconciled.failure : undefined;
                            const requestId = readPluginErrorRequestIdV1(failure);
                            console.warn('Triage retained link cleanup failed after linking', {
                                status: reconciled.status,
                                ...(failure === undefined ? {} : { code: failure.code }),
                                ...(requestId === undefined ? {} : { requestId }),
                            });
                        }
                        return { status: 'linked' };
                    }
                    return reconciled.status === 'unlinked' ? { status: 'unlinked' }
                        : failedRelationWrite(reconciled.status === 'failed' ? reconciled.failure ?? 'sessionLinksCorpusWriteNotApplied'
                            : 'sessionLinksCorpusWriteNotApplied');
                }
                if (!input.linked) {
                    const result = await unlinkEntryFromSession({ collections, entryRef: input.entryRef, sessionId: input.sessionId, signal: context.signal });
                    return result.status === 'failed' ? failedRelationWrite(result.failure ?? 'sessionLinksCorpusWriteNotApplied') : result;
                }
                if (input.display === undefined) return failedRelationWrite('sessionLinksDisplayRequired', false);
                const result = await linkEntryToSession({ collections, entryRef: input.entryRef, sessionId: input.sessionId,
                    display: input.display, nowMs: Date.now(), signal: context.signal });
                return result.status === 'failed' ? failedRelationWrite(result.failure ?? 'sessionLinksCorpusWriteNotApplied') : result;
            } catch (error) {
                if (isPluginError(error)) throw error;
                return failedRelationWrite('sessionLinksWriteFailed');
            }
        },
        async read(input: Readonly<{ entryRef?: TriageEntryRefV1; sourceInstanceId?: string; sessionId?: string; sessionIds?: readonly string[]; kindId?: string;
            paged?: boolean; cursor?: string }>, reads?: Readonly<{
                corpus?: () => Promise<Readonly<{ links: readonly CorpusSessionLinkRowV1[]; incomplete?: boolean }>>;
            }>): Promise<TriageReadSourceSessionLinksResultV1> {
            return readResolved(input, reads);
        },
    };
    async function readResolved(
        input: Readonly<{ entryRef?: TriageEntryRefV1; sourceInstanceId?: string; sessionId?: string; sessionIds?: readonly string[]; kindId?: string;
            paged?: boolean; cursor?: string }>,
        reads?: Readonly<{
            corpus?: () => Promise<Readonly<{ links: readonly CorpusSessionLinkRowV1[]; incomplete?: boolean }>>;
        }>,
        resolved?: ResolvedReadContext,
    ): Promise<TriageReadSourceSessionLinksResultV1> {
            const view = resolved ?? await readView(input);
            const { sources, configured } = view;
            const sessionIds = input.sessionIds === undefined ? input.sessionId === undefined ? undefined : new Set([input.sessionId]) : new Set(input.sessionIds);
            const links: TriageSourceSessionLinkV1[] = [];
            const lanes: TriageSourceSessionLinksLaneV1[] = [];
            const corpusLanes: TriageSourceSessionLinksLaneV1[] = [];
            const corpusLaneIndexes: number[] = [];
            const scopes = resolved?.scopes ?? resolveScopes(input, sources, configured);
            const corpusKindsBySource = corpusKindsFor(input, scopes, sources);
            const noSourceScopes = hasNoSessionSourceScopes(input, scopes, sources);
            const instanceRevisions = resolved?.instanceRevisions
                ?? new Map(configured.records.map((record) => [record.value.configured.instance.sourceInstanceId, record.revision]));
            const instancesById = resolved?.instancesById
                ?? new Map(configured.rows.map(row => [row.configured.instance.sourceInstanceId, row]));
            const linkIndexes = new Map<string, number>();
            const duplicateInstances = new Map<number, Set<string>>();
            let nextCursor: string | undefined;
            let unknownCorpusCoverage = false;
            function addLink(link: TriageSourceSessionLinkV1) {
                const key = JSON.stringify([entryReferenceComponents(link.entryRef), link.sessionId]);
                const index = linkIndexes.get(key);
                if (index === undefined) { linkIndexes.set(key, links.length); links.push(link); }
                else if (links[index]!.sourceInstanceId !== link.sourceInstanceId) {
                    const candidates = duplicateInstances.get(index) ?? new Set<string>();
                    const existing = links[index]!.sourceInstanceId;
                    if (existing !== undefined) candidates.add(existing);
                    if (link.sourceInstanceId !== undefined) candidates.add(link.sourceInstanceId);
                    duplicateInstances.set(index, candidates);
                    // The relationship is known, but no selected configured
                    // authority is established by an unscoped duplicate.
                    const unqualified = { ...links[index]! };
                    delete unqualified.sourceInstanceId;
                    delete unqualified.sourceInstanceRevision;
                    delete unqualified.sourceInstanceRowId;
                    links[index] = unqualified;
                }
            }
            const needCorpusRead = corpusKindsBySource.size > 0 || hasUnscopedSessionDemand(input);
            const corpusRelation = input.entryRef !== undefined ? { entryRef: input.entryRef }
                : input.sessionId !== undefined ? { sessionId: input.sessionId } : undefined;
            const corpusPrefetchPromise: Promise<
                | Readonly<{ ok: true; selectedLinks: Awaited<ReturnType<NonNullable<NonNullable<typeof reads>['corpus']>>> | undefined; firstPage?: Awaited<ReturnType<typeof readTriageSessionLinksPageV1>> }>
                | Readonly<{ ok: false; error: unknown }>
            > | undefined = !needCorpusRead ? undefined : (async () => {
                try {
                    const selectedLinks = await reads?.corpus?.();
                    if (selectedLinks !== undefined) return { ok: true as const, selectedLinks };
                    const firstPage = await readTriageSessionLinksPageV1(
                        collections.sessionLinks,
                        { relation: corpusRelation, cursor: input.cursor },
                        options,
                    );
                    return { ok: true as const, selectedLinks: undefined, firstPage };
                } catch (error) {
                    return { ok: false as const, error };
                }
            })();

            const scopeReadsPromise = Promise.all(scopes.map(async (scope) => {
                if (scope.kind === 'diagnostic') return { kind: 'diagnostic' as const, scope };
                const { row, source, lane, roleKinds, fallbackKinds } = scope;
                if (roleKinds.length === 0) return { kind: 'fallbackOnly' as const, lane, fallbackKinds };
                const roleLane = { ...lane, kindIds: roleKinds };
                const operation = source?.operations?.readSessionLinks;
                const nativeAccountRead = isInternalTaskConfiguredInstanceV1(row.configured);
                if (!nativeAccountRead && (operation === undefined || source?.operations?.linkSession === undefined)) {
                    return {
                        kind: 'unsupported' as const,
                        lane,
                        fallbackKinds,
                        roleLane,
                    };
                }
                try {
                    const entry = input.entryRef;
                    const instance = row.configured;
                    const sourceInput = entry !== undefined
                        ? { v: 1, instance, localRef: { kindId: entry.kindId, collisionScope: entry.collisionScope, entryId: entry.entryId } } as const
                        : { v: 1, instance, sessionIds: [...(sessionIds ?? [])] } as const;
                    let raw: unknown;
                    if (nativeAccountRead) {
                        const list = entry !== undefined
                            ? undefined
                            : readTaskList !== undefined
                                ? await readTaskList()
                                : await readInternalTaskList(context);
                        if (entry === undefined && sessionIds === undefined) {
                            raw = list == null ? { kind: 'failed', failure: { class: 'transient', code: 'sessionLinksReadFailed' } }
                                : projectInternalTaskSessionLinks({}, list);
                        } else {
                            raw = await readInternalTaskSessionLinks(sourceInput, context, list);
                        }
                    } else {
                        raw = await context.services.actions.executeAdmittedTargetedOperation(operation!, sourceInput, options);
                    }
                    return { kind: 'read' as const, row, lane, fallbackKinds, roleKinds, roleLane, raw };
                } catch (error) {
                    return { kind: 'error' as const, lane, fallbackKinds, roleLane, error };
                }
            }));

            const [scopeResults, corpusPrefetch] = await Promise.all([scopeReadsPromise, corpusPrefetchPromise]);
            context.signal?.throwIfAborted();

            for (const entryResult of scopeResults) {
                if (entryResult.kind === 'diagnostic') {
                    lanes.push({ ...entryResult.scope.lane, health: entryResult.scope.health });
                    continue;
                }
                const { lane, fallbackKinds } = entryResult;
                if (fallbackKinds.length > 0) {
                    const corpusLane: TriageSourceSessionLinksLaneV1 = { ...lane, kindIds: fallbackKinds, health: { kind: 'complete' } };
                    corpusLaneIndexes.push(lanes.length);
                    lanes.push(corpusLane); corpusLanes.push(corpusLane);
                }
                if (entryResult.kind === 'fallbackOnly') continue;
                if (entryResult.kind === 'unsupported') {
                    lanes.push({ ...entryResult.roleLane, health: { kind: 'failed', failure: { class: 'unsupportedContract', code: 'sessionLinksRolesUnsupported' } } });
                    continue;
                }
                if (entryResult.kind === 'error') {
                    lanes.push({ ...entryResult.roleLane, health: failedRelationRead(entryResult.error) });
                    continue;
                }
                const { row, roleKinds, roleLane, raw } = entryResult;
                const entry = input.entryRef;
                const invalid: TriageSourceSessionLinksSliceV1 = { kind: 'failed',
                    failure: { class: 'unsupportedContract', code: 'sessionLinksInvalidResult' } };
                const slices = entry === undefined && sessionIds !== undefined
                    ? resolveTriageSourceSessionLinkSlicesV1([...sessionIds], raw).slices.map(slice => slice.result)
                    : (() => {
                        const parsed = TriageSourceReadSessionLinksResultV1Schema.safeParse(raw);
                        return [parsed.success && parsed.data.kind !== 'sessionSet' ? parsed.data : invalid];
                    })();
                const unavailableRefs = new Map<string, TriageEntryRefV1>();
                let failure: Extract<TriageSourceSessionLinksSliceV1, { kind: 'failed' }> | undefined;
                const allowed = (localRef: TriageEntryRefV1) => roleKinds.includes(localRef.kindId)
                    && (entry === undefined || sameTriageEntryReference(entry, localRef));
                for (const result of slices) {
                    if (result.kind === 'failed') { failure ??= result; continue; }
                    const refs = result.kind === 'partial' ? result.unavailableRefs.map(ref => ({ source: lane.source, ...ref })) : [];
                    if (refs.some(ref => !allowed(ref)) || result.links.some(link => !allowed({ source: lane.source, ...link.localRef }))) {
                        failure ??= invalid;
                        continue;
                    }
                    for (const ref of refs) unavailableRefs.set(JSON.stringify(entryReferenceComponents(ref)), ref);
                    for (const link of result.links) {
                        addLink({
                            entryRef: { source: lane.source, ...link.localRef },
                            sessionId: link.sessionId, sourceInstanceId: lane.sourceInstanceId,
                            sourceInstanceRevision: instanceRevisions.get(lane.sourceInstanceId),
                            sourceInstanceRowId: row.instanceTag,
                            linkedAtMs: link.linkedAtMs, displayPath: link.displayPath,
                            ...(link.locator === undefined ? {} : { locator: link.locator }),
                        });
                    }
                }
                lanes.push({ ...roleLane, health: failure ?? (unavailableRefs.size > 0
                    ? { kind: 'partial', unavailableRefs: [...unavailableRefs.values()] } : { kind: 'complete' }) });
            }
            if (needCorpusRead && corpusPrefetch !== undefined) {
                try {
                    if (!corpusPrefetch.ok) throw corpusPrefetch.error;
                    // The incumbent index selects the exact entry or Session;
                    // kind identity remains private. Decode its pages once and
                    // admit only corpus-owned kinds, never a scan per kind.
                    const selectedLinks = corpusPrefetch.selectedLinks;
                    unknownCorpusCoverage ||= selectedLinks?.incomplete === true;
                    let cursor = input.cursor;
                    let pendingFirstPage = corpusPrefetch.firstPage;
                    const seen = new Set<string>();
                    const admittedKindIdsBySource = new Map<string, Set<string>>();
                    for (const [sourceKey, sourceEntry] of sources) {
                        admittedKindIdsBySource.set(sourceKey, new Set(sourceEntry.descriptor.kinds.map((kind) => kind.id)));
                    }
                    const corpusKindSetBySource = new Map<string, Set<string>>();
                    for (const [sourceKey, kindIds] of corpusKindsBySource) {
                        corpusKindSetBySource.set(sourceKey, new Set(kindIds));
                    }
                    const corpusCandidateRowsBySourceKind = new Map<string, Array<NonNullable<ReturnType<typeof instancesById.get>>>>();
                    const corpusLaneCountBySourceKind = new Map<string, number>();
                    const corpusSelectedBySourceKind = new Map<string, ReturnType<typeof selectConfiguredInstance>>();
                    for (const lane of corpusLanes) {
                        const laneSourceKey = renderSourceQualifiedId(lane.source);
                        const row = instancesById.get(lane.sourceInstanceId);
                        for (const kindId of lane.kindIds ?? []) {
                            const bucketKey = `${laneSourceKey}\u0000${kindId}`;
                            corpusLaneCountBySourceKind.set(bucketKey, (corpusLaneCountBySourceKind.get(bucketKey) ?? 0) + 1);
                            if (row !== undefined) {
                                let bucket = corpusCandidateRowsBySourceKind.get(bucketKey);
                                if (bucket === undefined) {
                                    bucket = [];
                                    corpusCandidateRowsBySourceKind.set(bucketKey, bucket);
                                }
                                bucket.push(row);
                            }
                        }
                    }
                    do {
                        const page = selectedLinks !== undefined
                            ? { links: selectedLinks.links, nextCursor: undefined }
                            : pendingFirstPage !== undefined
                                ? (() => { const first = pendingFirstPage; pendingFirstPage = undefined; return first; })()
                                : await readTriageSessionLinksPageV1(collections.sessionLinks, { relation: corpusRelation, cursor }, options);
                        const pendingPageLinks: Array<{ link: (typeof page.links)[number]; bucketKey: string }> = [];
                        const newBuckets: Array<{ bucketKey: string; entryRef: (typeof page.links)[number]["entryRef"] }> = [];
                        const queuedNewBuckets = new Set<string>();
                        for (const link of page.links) {
                            if (input.entryRef !== undefined && !sameTriageEntryReference(input.entryRef, link.entryRef)) continue;
                            if (input.sessionId !== undefined && link.sessionId !== input.sessionId) continue;
                            // Unknown retained identities are not proof of absence,
                            // even beside healthy configured sources. Keep them
                            // undisclosed without weakening a selected owner's scope.
                            if (noSourceScopes) { unknownCorpusCoverage = true; continue; }
                            const sourceKey = renderSourceQualifiedId(link.entryRef.source);
                            if (input.sourceInstanceId === undefined && !admittedKindIdsBySource.get(sourceKey)?.has(link.entryRef.kindId)) {
                                unknownCorpusCoverage = true;
                                continue;
                            }
                            if (!corpusKindSetBySource.get(sourceKey)?.has(link.entryRef.kindId)) continue;
                            const bucketKey = `${sourceKey}\u0000${link.entryRef.kindId}`;
                            if ((corpusLaneCountBySourceKind.get(bucketKey) ?? 0) === 0) unknownCorpusCoverage = true;
                            if (!corpusSelectedBySourceKind.has(bucketKey) && !queuedNewBuckets.has(bucketKey)) {
                                queuedNewBuckets.add(bucketKey);
                                newBuckets.push({ bucketKey, entryRef: link.entryRef });
                            }
                            pendingPageLinks.push({ link, bucketKey });
                        }
                        if (newBuckets.length > 0) {
                            const workerCount = Math.min(6, newBuckets.length);
                            let nextBucket = 0;
                            await Promise.all(Array.from({ length: workerCount }, async () => {
                                while (true) {
                                    context.signal?.throwIfAborted();
                                    const index = nextBucket;
                                    nextBucket += 1;
                                    if (index >= newBuckets.length) return;
                                    const { bucketKey, entryRef } = newBuckets[index]!;
                                    const candidateRows = corpusCandidateRowsBySourceKind.get(bucketKey) ?? [];
                                    const selected = await selectConfiguredInstance(candidateRows, entryRef);
                                    corpusSelectedBySourceKind.set(bucketKey, Promise.resolve(selected));
                                }
                            }));
                        }
                        for (const { link, bucketKey } of pendingPageLinks) {
                            const selected = await corpusSelectedBySourceKind.get(bucketKey);
                            addLink({ entryRef: link.entryRef, sessionId: link.sessionId,
                                ...(selected === undefined ? {} : { sourceInstanceId: selected.configured.instance.sourceInstanceId,
                                    sourceInstanceRevision: instanceRevisions.get(selected.configured.instance.sourceInstanceId),
                                    sourceInstanceRowId: selected.instanceTag }),
                                linkedAtMs: link.linkedAtMs, displayPath: link.displayPathAtLink });
                        }
                        if (page.nextCursor !== undefined && seen.has(page.nextCursor)) throw new Error('triage:sessionLinks:cursorDidNotAdvance');
                        if (page.nextCursor !== undefined) seen.add(page.nextCursor);
                        cursor = page.nextCursor;
                        if (input.paged) { nextCursor = cursor; break; }
                    } while (cursor !== undefined);
                    if (nextCursor !== undefined) {
                        for (let i = 0; i < corpusLanes.length; i += 1) {
                            const lane = corpusLanes[i]!;
                            lanes[corpusLaneIndexes[i]!] = { ...lane,
                                health: { kind: 'failed', failure: { class: 'transient', code: 'sessionLinksIncomplete' } } };
                        }
                    }
                } catch (error) {
                    context.signal?.throwIfAborted();
                    unknownCorpusCoverage = true;
                    const health = failedRelationRead(error);
                    for (let i = 0; i < corpusLanes.length; i += 1) {
                        const lane = corpusLanes[i]!;
                        lanes[corpusLaneIndexes[i]!] = { ...lane, health };
                    }
                }
            }
            if (duplicateInstances.size > 0) {
                const dupEntries = [...duplicateInstances.entries()];
                const dupWorkerCount = Math.min(6, dupEntries.length);
                let nextDup = 0;
                const resolvedDups: Array<Awaited<ReturnType<typeof selectConfiguredInstance>>> = new Array(dupEntries.length);
                await Promise.all(Array.from({ length: dupWorkerCount }, async () => {
                    while (true) {
                        context.signal?.throwIfAborted();
                        const pos = nextDup;
                        nextDup += 1;
                        if (pos >= dupEntries.length) return;
                        const [index, candidates] = dupEntries[pos]!;
                        resolvedDups[pos] = await selectConfiguredInstance([...candidates].flatMap(id => {
                            const row = instancesById.get(id);
                            return row === undefined ? [] : [row];
                        }), links[index]!.entryRef);
                    }
                }));
                for (let pos = 0; pos < dupEntries.length; pos += 1) {
                    const [index] = dupEntries[pos]!;
                    const selected = resolvedDups[pos];
                    if (selected !== undefined) links[index] = { ...links[index]!, sourceInstanceId: selected.configured.instance.sourceInstanceId,
                        sourceInstanceRevision: instanceRevisions.get(selected.configured.instance.sourceInstanceId), sourceInstanceRowId: selected.instanceTag };
                }
            }
            let complete = 0;
            for (const [index, lane] of lanes.entries()) {
                if (lane.kindIds !== undefined && lane.health.kind === 'complete') complete++;
                if (context.invocationId !== undefined && lane.health.kind === 'failed' && lane.health.invocationError?.requestId === undefined) {
                    // A setup refusal has no source invocation; correlate the host's real read instead.
                    lanes[index] = { ...lane, health: { ...lane.health, invocationError: {
                        code: lane.health.failure.code, ...lane.health.invocationError, requestId: context.invocationId,
                    } } };
                }
            }
            const completeEmpty = noSourceScopes && !unknownCorpusCoverage && nextCursor === undefined;
            const configureSources = hasUnscopedSessionDemand(input) ? [...sources.values()].flatMap(source => {
                if (!source.descriptor.kinds.some(kind => kind.workflowSubject === 'pullRequest')) return [];
                const offer = createTriageConfigureSourceOfferV1(source.contributor.pluginId, source.descriptor);
                return offer === undefined ? [] : [offer];
            }) : [];
            const result: TriageReadSourceSessionLinksResultV1 = { kind: completeEmpty || (lanes.length > 0 && complete === lanes.length && !unknownCorpusCoverage) ? 'complete'
                : complete > 0 || lanes.some(lane => lane.health.kind === 'partial') || links.length > 0 || nextCursor !== undefined ? 'partial' : 'failed', links, lanes,
                ...(configureSources.length === 0 ? {} : { configureSources }),
                ...(nextCursor === undefined ? {} : { nextCursor }) };
            return result;
    }
    return { ...relations,
        readSessions(sessionIds: readonly string[], recoverCorpusRead = false) {
            return relations.read({ sessionIds }, { corpus: recoverCorpusRead
                ? () => recoverTriageSessionLinksForSessionsV1(collections.sessionLinks, sessionIds, options)
                : async () => ({ links: await readTriageSessionLinksForSessionsV1(collections.sessionLinks, sessionIds, options) }),
            });
        },
        async readEntries(entries: readonly Readonly<{ entryRef: TriageEntryRefV1; sourceInstanceId?: string }>[]) {
            if (entries.length === 0) return [];
            const taskInstanceId = INTERNAL_TASK_SOURCE_RECORD_V1.value.configured.instance.sourceInstanceId;
            const taskSelections = new Set(entries.filter(selection => isInternalTaskReferenceV1(selection.entryRef)
                && (selection.sourceInstanceId === undefined || selection.sourceInstanceId === taskInstanceId)));
            const entryKey = (entry: TriageEntryRefV1) => JSON.stringify(entryReferenceComponents(entry));
            const selectionKey = (selection: Readonly<{ entryRef: TriageEntryRefV1; sourceInstanceId?: string }>) =>
                JSON.stringify([entryReferenceComponents(selection.entryRef), selection.sourceInstanceId ?? null]);
            // The built-in source already owns an Account-wide task/link read.
            // Admit it once for the set in parallel with non-task scope/corpus reads.
            const taskResultPromise = taskSelections.size === 0 ? Promise.resolve(undefined)
                : relations.read({ sourceInstanceId: taskInstanceId, kindId: 'task' })
                    .catch((): TriageReadSourceSessionLinksResultV1 => ({ kind: 'failed', links: [] }));
            const nonTaskEntries = entries.filter(selection => !taskSelections.has(selection));
            const nonTaskResultsPromise = nonTaskEntries.length === 0
                ? Promise.resolve(new Map<string, TriageReadSourceSessionLinksResultV1>())
                : (async () => {
                    const uniqueByKey = new Map<string, Readonly<{ entryRef: TriageEntryRefV1; sourceInstanceId?: string }>>();
                    for (const selection of nonTaskEntries) {
                        const key = selectionKey(selection);
                        if (!uniqueByKey.has(key)) uniqueByKey.set(key, selection);
                    }
                    const uniqueSelections = [...uniqueByKey.entries()];
                    const { sources, configured } = await readView();
                    const instanceRevisions = new Map(configured.records.map((record) => [record.value.configured.instance.sourceInstanceId, record.revision]));
                    const instancesById = new Map(configured.rows.map(row => [row.configured.instance.sourceInstanceId, row]));
                    const resolvedEntries = uniqueSelections.map(([key, selection]) => {
                        const scopes = resolveScopes(selection, sources, configured);
                        return { key, selection, scopes, corpus: corpusKindsFor(selection, scopes, sources).size > 0 };
                    });
                    // Other source-owned roles retain exact selected-entry demand;
                    // corpus-owned relations use their existing indexed set read.
                    let corpusRead: Promise<ReadonlyMap<string, readonly CorpusSessionLinkRowV1[]>> | undefined;
                    const readCorpus = () => corpusRead ??= readTriageSessionLinksForEntriesV1(collections.sessionLinks,
                        resolvedEntries.filter(entry => entry.corpus).map(entry => entry.selection.entryRef), options).then(links => {
                            const byEntry = new Map<string, CorpusSessionLinkRowV1[]>();
                            for (const link of links) {
                                const key = entryKey(link.entryRef);
                                const existing = byEntry.get(key);
                                if (existing === undefined) byEntry.set(key, [link]);
                                else existing.push(link);
                            }
                            return byEntry;
                        });
                    const pairs = await Promise.all(resolvedEntries.map(async ({ key, selection, scopes }) => {
                        let result: TriageReadSourceSessionLinksResultV1;
                        try {
                            result = await readResolved(
                                selection,
                                { corpus: async () => ({ links: (await readCorpus()).get(entryKey(selection.entryRef)) ?? [] }) },
                                { sources, configured, scopes, instanceRevisions, instancesById },
                            );
                        } catch { result = { kind: 'failed', links: [] }; }
                        return [key, result] as const;
                    }));
                    return new Map(pairs);
                })();
            const [taskResult, nonTaskResults] = await Promise.all([taskResultPromise, nonTaskResultsPromise]);
            const taskLinks = new Map<string, TriageSourceSessionLinkV1[]>();
            for (const link of taskResult?.links ?? []) {
                const key = entryKey(link.entryRef);
                const existing = taskLinks.get(key);
                if (existing === undefined) taskLinks.set(key, [link]);
                else existing.push(link);
            }
            const unavailableTasks = new Set(taskResult?.lanes?.flatMap(lane => lane.health.kind === 'partial'
                ? lane.health.unavailableRefs.map(entryKey) : []));
            return entries.map(selection => {
                if (taskSelections.has(selection) && taskResult !== undefined) {
                    const key = entryKey(selection.entryRef);
                    const lanes = taskResult.lanes?.map(lane => lane.health.kind !== 'partial' ? lane : { ...lane,
                        health: unavailableTasks.has(key) ? { kind: 'partial' as const, unavailableRefs: [selection.entryRef] }
                            : { kind: 'complete' as const } });
                    const result: TriageReadSourceSessionLinksResultV1 = { ...taskResult,
                        kind: taskResult.kind === 'partial' && lanes?.every(lane => lane.health.kind === 'complete') ? 'complete' : taskResult.kind,
                        links: taskLinks.get(key) ?? [], ...(lanes === undefined ? {} : { lanes }) };
                    return { ...selection, result };
                }
                return { ...selection, result: nonTaskResults.get(selectionKey(selection)) ?? { kind: 'failed', links: [] } };
            });
        },
    };
}
