import {
    buildQualifiedAudienceSelectionKey,
    buildQualifiedTagAddressKey,
    normalizeSessionListFilterV1,
    MY_WORK_LIST_KINDS_V1,
    SESSION_LIST_KINDS_V1,
    normalizeSessionListFilterHomeIds as dedupeIds,
    ALL_SESSION_LIST_STARTERS_V1,
    type QualifiedAudienceSelection,
    type QualifiedTagAddress,
    type SessionListFilterV1,
    type SessionListFilterDefaultsInputV1,
} from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import type { QualifiedProjectKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { SetSelectionV1 } from '@happier-dev/protocol/collections/filter/entityListFilterV1';

export { buildQualifiedAudienceSelectionKey, buildQualifiedTagAddressKey };
export type { QualifiedAudienceSelection, QualifiedTagAddress };
import type {
    SessionListQueryV1,
} from '@happier-dev/protocol/sessions/listing/query';
import { sessionListMembershipFilterFromQuery } from '@happier-dev/protocol/sessions/listing/query';
import type { SessionListSpaceMembership } from '@/sync/domains/session/listing/sessionListWorkFilter';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { buildSessionListQueryKey } from '@/sync/domains/session/listing/sessionListQueryKey';
import { projectSessionListFilterHomeQueriesV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterQueryV1';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import {
    canSessionListOrdinaryPageAnswerQuery,
    type SessionListOrdinaryPageAdapter,
} from '@/sync/domains/session/listing/sessionListQueryController';
import {
    createTeamAddress,
    teamAddressKey,
    type TeamAddress,
} from '@/sync/domains/teams/teamAddress';

export type SessionListViewContext =
    | Readonly<{ kind: 'global' }>
    | Readonly<{ kind: 'sessionsLibrary' }>
    | Readonly<{
        kind: 'team';
        team: TeamAddress;
        /**
         * The Team's loaded name, from the existing Team directory/detail
         * projection. Display metadata only: it never enters query, cache,
         * selection or context identity, and it is absent until the Home answers
         * so chrome can fall back to the immutable id truthfully.
         */
        teamDisplayName?: string | null;
    }>;

export type SessionListViewFilters = SessionListFilterV1 & Readonly<{ searchQuery: string }>;

export function supportsMyWorkSources(input: Readonly<{
    viewContext: SessionListViewContext;
    corpusStorage: 'active' | 'archived';
    filters: SessionListViewFilters;
    fixedShow?: SessionListViewFilters['show'][number];
}>): boolean {
    return input.viewContext.kind === 'global' && input.corpusStorage === 'active'
        && input.filters.scope === 'my_work' && input.fixedShow === undefined;
}

/** My work exposes its source kinds even when the current selection has not loaded their rows. */
export function getMyWorkKindOptions(input: Parameters<typeof supportsMyWorkSources>[0]) {
    return supportsMyWorkSources(input) ? MY_WORK_LIST_KINDS_V1 : undefined;
}

export type SessionListViewFilterDefaultsInput = SessionListFilterDefaultsInputV1 & Readonly<{
    searchQuery?: string;
}>;

export type SessionListFilterDeletedSelections = Readonly<{
    deletedHomeServerIds?: readonly string[];
    deletedAudiences?: readonly QualifiedAudienceSelection[];
    deletedTagIds?: readonly QualifiedTagAddress[];
}>;

export type SessionListSelectionScopeEligibility = Readonly<{
    eligibleHomeServerIds: readonly string[];
    eligibleAudiences: readonly QualifiedAudienceSelection[];
    eligibleTagIds: readonly QualifiedTagAddress[];
}>;

export type SessionListFilterQueryHome = Readonly<{
    serverId: string;
    queryKey: string;
    query: SessionListQueryV1;
}>;

function normalizeId(raw: unknown): string {
    return typeof raw === 'string' ? raw.trim() : '';
}

export function createSessionListViewFilterDefaults(
    input: SessionListViewFilterDefaultsInput = {},
): SessionListViewFilters {
    const { searchQuery, ...selection } = input;
    return {
        ...normalizeSessionListFilterV1(selection),
        searchQuery: searchQuery ?? '',
    };
}

export function resolveSessionListViewContextDefaults(
    viewContext: SessionListViewContext,
    mountedHomeServerIds: readonly string[],
    source: SessionListViewFilters['source'],
): Readonly<{
    contextKey: string;
    defaults: SessionListViewFilters;
}> {
    const allStarters = viewContext.kind === 'global' ? undefined : ALL_SESSION_LIST_STARTERS_V1;
    if (viewContext.kind === 'team') {
        const team = createTeamAddress(viewContext.team.serverId, viewContext.team.teamId);
        if (team) {
            return {
                contextKey: `team:${teamAddressKey(team)}`,
                defaults: createSessionListViewFilterDefaults({
                    scope: 'all_accessible',
                    homeServerIds: [team.serverId],
                    audiences: { include: [{ serverId: team.serverId, kind: 'team', teamId: team.teamId }], exclude: [] },
                    startedBy: allStarters,
                    source,
                }),
            };
        }
    }

    return {
        contextKey: viewContext.kind === 'sessionsLibrary' ? 'sessionsLibrary' : 'global',
        defaults: createSessionListViewFilterDefaults({
            scope: viewContext.kind === 'sessionsLibrary' ? 'all_accessible' : 'my_work',
            homeServerIds: mountedHomeServerIds,
            source,
            ...(viewContext.kind === 'sessionsLibrary' ? {
                show: SESSION_LIST_KINDS_V1, includeInactive: true,
                startedBy: allStarters,
            } : viewContext.kind === 'global' ? { show: MY_WORK_LIST_KINDS_V1 } : {}),
        }),
    };
}

/**
 * Whether this device has the Team's exact Home mounted, and what to seed the
 * visible Home-group editor with if it does not.
 *
 * This is a mount/selection question only. Whether the Home can serve Team
 * listing at all is the canonical feature owner's decision, projected by
 * `resolveTeamSessionsSurfaceState`; duplicating it here would create a second
 * feature evaluator with its own idea of "unsupported".
 */
export function resolveTeamSessionsHomeSelection(input: Readonly<{
    team: TeamAddress;
    mountedHomeServerIds: readonly string[];
    focusedHomeServerId: string | null | undefined;
}>): Readonly<
    | { kind: 'mounted' }
    | { kind: 'not_mounted'; initialGroupServerIds: readonly string[] }
> {
    const team = createTeamAddress(input.team.serverId, input.team.teamId);
    const mountedHomeServerIds = dedupeIds(input.mountedHomeServerIds);
    if (team && mountedHomeServerIds.includes(team.serverId)) {
        return { kind: 'mounted' };
    }

    return {
        kind: 'not_mounted',
        initialGroupServerIds: dedupeIds([
            ...mountedHomeServerIds,
            normalizeId(input.focusedHomeServerId),
            team?.serverId ?? '',
        ]),
    };
}

/**
 * What the Team Sessions destination should show for one exact Home right now.
 *
 * The four unavailable-looking situations are deliberately distinct: a cold
 * feature probe, a probe that failed, a Home that decided the listing is off, and
 * an enabled Home this device has not mounted are four different problems with
 * four different recoveries. Collapsing them into one "unavailable" screen tells a
 * Team member their Team has no Sessions when the app simply has not asked yet.
 *
 * Feature probing itself is owned by the canonical feature runtime; this resolver
 * only projects that owner's decision plus the incumbent mount/selection helper.
 */
export type TeamSessionsSurfaceState =
    | Readonly<{ kind: 'loading' }>
    | Readonly<{ kind: 'probe_failed' }>
    | Readonly<{ kind: 'unavailable' }>
    | Readonly<{ kind: 'home_not_mounted'; initialGroupServerIds: readonly string[] }>
    | Readonly<{ kind: 'ready' }>;

export function resolveTeamSessionsSurfaceState(input: Readonly<{
    decision: Readonly<{ state: 'enabled' | 'disabled' | 'unsupported' | 'unknown'; blockerCode: string }> | null;
    homeSelection: ReturnType<typeof resolveTeamSessionsHomeSelection>;
}>): TeamSessionsSurfaceState {
    const decision = input.decision;
    if (!decision) return { kind: 'loading' };
    if (decision.state === 'unknown') {
        return decision.blockerCode === 'probe_failed'
            ? { kind: 'probe_failed' }
            : { kind: 'loading' };
    }
    if (decision.state !== 'enabled') return { kind: 'unavailable' };
    if (input.homeSelection.kind === 'not_mounted') {
        return {
            kind: 'home_not_mounted',
            initialGroupServerIds: input.homeSelection.initialGroupServerIds,
        };
    }
    return { kind: 'ready' };
}

export function normalizeSessionListViewFilters(
    input: SessionListViewFilters,
    viewContext?: SessionListViewContext,
    fixedShow?: SessionListViewFilters['show'][number],
    fixedIncludeInactive?: true,
): SessionListViewFilters {
    const show = fixedShow ? [fixedShow] : viewContext?.kind === 'sessionsLibrary'
        ? SESSION_LIST_KINDS_V1.filter(kind => input.show.includes(kind)) : input.show;
    const filters = createSessionListViewFilterDefaults({
        ...input,
        show,
        ...(fixedIncludeInactive || viewContext?.kind === 'sessionsLibrary' ? { includeInactive: true } : {}),
    });
    if (viewContext?.kind !== 'team') return filters;
    const team = createTeamAddress(viewContext.team.serverId, viewContext.team.teamId);
    if (!team) return filters;
    const inTeam = (audience: QualifiedAudienceSelection) => (
        audience.serverId === team.serverId
        && audience.kind !== 'outside_teams'
        && audience.teamId === team.teamId
    );
    const audiences = filters.audiences.include.filter(inTeam);
    // Groups narrow the fixed destination; clearing its last narrowing returns
    // to that Team, never to all accessible Sessions on the Home. A removed Home
    // stays removed rather than being reintroduced by the destination default.
    return {
        ...filters,
        audiences: { include: !filters.homeServerIds.includes(team.serverId)
            ? []
            : audiences.length > 0
                ? audiences
                : [{ serverId: team.serverId, kind: 'team', teamId: team.teamId }],
            exclude: filters.homeServerIds.includes(team.serverId) ? filters.audiences.exclude.filter(inTeam) : [] },
    };
}

export function removeHomeFromSessionListViewFilters(
    filters: SessionListViewFilters,
    serverIdRaw: string,
): SessionListViewFilters {
    const serverId = normalizeId(serverIdRaw);
    if (!serverId || !filters.homeServerIds.includes(serverId)) return filters;
    return {
        ...filters,
        homeServerIds: filters.homeServerIds.filter((value) => value !== serverId),
        audiences: filterSelection(filters.audiences, value => value.serverId !== serverId),
        tagIds: filterSelection(filters.tagIds, value => value.serverId !== serverId),
    };
}

function filterSelection<T>(selection: SetSelectionV1<T>, keep: (value: T) => boolean): SetSelectionV1<T> {
    return { include: selection.include.filter(keep), exclude: selection.exclude.filter(keep) };
}

function buildFastPairKey(first: string, second: string): string {
    return `${first.length}:${first}\u0000${second}`;
}

function buildFastAudienceKey(audience: QualifiedAudienceSelection): string | null {
    const serverId = normalizeId(audience.serverId);
    if (!serverId) return null;
    if (audience.kind === 'outside_teams') return `0:${serverId}`;
    const teamId = normalizeId(audience.teamId);
    if (!teamId) return null;
    if (audience.kind === 'team') return `1:${serverId.length}:${serverId}\u0000${teamId}`;
    const groupId = normalizeId(audience.groupId);
    if (!groupId) return null;
    return `2:${serverId.length}:${serverId}\u0000${teamId.length}:${teamId}\u0000${groupId}`;
}

function buildFastTagKey(tag: QualifiedTagAddress): string | null {
    const serverId = normalizeId(tag.serverId);
    const tagId = normalizeId(tag.tagId);
    if (!serverId || !tagId) return null;
    return `${serverId.length}:${serverId}\u0000${tagId}`;
}

export function removeUnavailableSessionListFilterSelections(
    filters: SessionListViewFilters,
    deleted: SessionListFilterDeletedSelections,
    viewContext?: SessionListViewContext,
): SessionListViewFilters {
    const deletedHomes = new Set<string>();
    for (const raw of deleted.deletedHomeServerIds ?? []) {
        const value = normalizeId(raw);
        if (value) deletedHomes.add(value);
    }
    const deletedAudiences = new Set<string>();
    for (const audience of deleted.deletedAudiences ?? []) {
        const key = buildFastAudienceKey(audience);
        if (key !== null) deletedAudiences.add(key);
    }
    if (viewContext?.kind === 'team') {
        // The route's fixed Team identity is not an optional catalog selection.
        // Keeping it also makes repeated missing-Team publications a no-op.
        const fixedTeamKey = buildFastAudienceKey({ ...viewContext.team, kind: 'team' });
        if (fixedTeamKey !== null) deletedAudiences.delete(fixedTeamKey);
    }
    const deletedTags = new Set<string>();
    for (const tag of deleted.deletedTagIds ?? []) {
        const key = buildFastTagKey(tag);
        if (key !== null) deletedTags.add(key);
    }
    if (deletedHomes.size === 0 && deletedAudiences.size === 0 && deletedTags.size === 0) return filters;

    const homeServerIds = deletedHomes.size > 0
        ? filters.homeServerIds.filter((serverId) => !deletedHomes.has(serverId))
        : filters.homeServerIds;
    const audiences = deletedHomes.size > 0 || deletedAudiences.size > 0
        ? filterSelection(filters.audiences, (audience) => {
            if (deletedHomes.has(audience.serverId)) return false;
            if (deletedAudiences.size === 0) return true;
            const key = buildFastAudienceKey(audience);
            return key === null || !deletedAudiences.has(key);
        })
        : filters.audiences;
    const tagIds = deletedHomes.size > 0 || deletedTags.size > 0
        ? filterSelection(filters.tagIds, (tag) => {
            if (deletedHomes.has(tag.serverId)) return false;
            if (deletedTags.size === 0) return true;
            const key = buildFastTagKey(tag);
            return key === null || !deletedTags.has(key);
        })
        : filters.tagIds;
    if (
        homeServerIds.length === filters.homeServerIds.length
        && audiences.include.length === filters.audiences.include.length
        && audiences.exclude.length === filters.audiences.exclude.length
        && tagIds.include.length === filters.tagIds.include.length
        && tagIds.exclude.length === filters.tagIds.exclude.length
    ) {
        return filters;
    }
    return normalizeSessionListViewFilters({ ...filters, homeServerIds, audiences, tagIds }, viewContext);
}

export function buildSessionListFilterQueryHomes(
    filters: SessionListViewFilters,
    options: Readonly<{
        storage: SessionListQueryV1['storage'];
        includeInactive: boolean;
        /** Exhaustive readers already visit attention rows in the ordinary corpus. */
        includeAttention?: boolean;
        /** Homes currently mounted by the canonical Home-selection owner. */
        mountedHomeServerIds: readonly string[];
        /** Page policy for this surface. Absent means the Home's released default. */
        limit?: number;
        /**
         * Where the tag predicate is applied. `query` is the structural default.
         * `local` belongs to the legacy owner/direct adapter, whose released GET
         * cannot express tags: the request omits them and the loaded rows are
         * narrowed by the same qualified selection on the client.
         */
        tagFacet?: 'query' | 'local';
        /** Where the Project predicate is applied; `query` asks the Home for the Project's Sessions only. */
        projectFacet?: 'query' | 'local';
        /** Ordinary GET adapters do not prove Section membership before paging. */
        sectionFacet?: 'query' | 'local';
        folderPlacement?: SessionListQueryV1['folderPlacement'];
        spaceMembership?: SessionListSpaceMembership;
        viewerAccountIdByServerId?: ReadonlyMap<string, string>;
        /** The Account's checkouts, so a selected Project asks for every key its Sessions may carry (owner 11-08). */
        workspaceRefs?: readonly WorkspaceRefV1[];
    }>,
): SessionListFilterQueryHome[] {
    const space = options.spaceMembership;
    // Keep membership candidates held; Kinds narrows the final list projection.
    const smartHomes = new Map(space?.membership.mode === 'filter_or_manual'
        ? projectSessionListFilterHomeQueriesV1(space.filter, { ...options, tagFacet: 'query', sectionFacet: 'query', projectFacet: 'query' })
            .map(home => [home.serverId, home.query] as const) : []);
    return projectSessionListFilterHomeQueriesV1(filters, options).map(({ serverId, query: outer }) => {
        const smart = smartHomes.get(serverId);
        const query = !space ? outer : { ...outer, membership: {
            mode: space.membership.mode,
            tagIds: space.membership.tags.filter(tag => areServerProfileIdentifiersEquivalent(tag.serverId, serverId)
                && tag.accountId === options.viewerAccountIdByServerId?.get(serverId)).map(tag => tag.tagId),
            ...(smart ? { filter: sessionListMembershipFilterFromQuery(smart) } : {}),
        } };
        return { serverId, queryKey: buildSessionListQueryKey(serverId, query), query };
    });
}

/**
 * Source narrows the existing Session corpus without changing its paging owner.
 * Text search and other compatible refinements can use the ordinary per-Home
 * adapter when filtered listing is unavailable. Structural queries require their
 * own server evidence.
 */
export function resolveSessionListFilterOrdinaryPageAdapter(
    filters: SessionListViewFilters,
    query: SessionListQueryV1,
    canReuseManagedOrdinaryCorpus = false,
): SessionListOrdinaryPageAdapter | null {
    if (!canSessionListOrdinaryPageAnswerQuery(query)) return null;
    if (query.storage === 'archived') {
        return { path: '/v2/sessions/archived', allowV1Fallback: false, membership: 'archived' };
    }
    if (
        (
            canReuseManagedOrdinaryCorpus
            || filters.bot !== undefined
            || filters.projects !== undefined
            || Boolean(filters.statuses?.include.length || filters.statuses?.exclude.length)
            || filters.searchQuery.trim().length > 0
            // A tag selection the request does not carry is a local projection over
            // this corpus, like text search.
            || filters.tagIds.include.length + filters.tagIds.exclude.length > 0
        )
        && query.storage === 'active'
    ) {
        return { path: '/v2/sessions', allowV1Fallback: true, membership: 'ordinary' };
    }
    return null;
}

export function shouldUseSessionListFilterQuerySource(
    filters: SessionListViewFilters,
    options: Readonly<{
        mountedHomeServerIds: readonly string[];
        queryEnabled: boolean;
        hasOrdinaryAdapter: boolean;
    }>,
): boolean {
    if (options.queryEnabled || options.hasOrdinaryAdapter) return true;
    const normalized = normalizeSessionListViewFilters(filters);
    const mountedHomeServerIds = dedupeIds(options.mountedHomeServerIds);
    const selectedMountedHomeServerIds = normalized.homeServerIds
        .filter((serverId) => mountedHomeServerIds.includes(serverId));
    return normalized.homeServerIds.length === 0
        || selectedMountedHomeServerIds.length !== mountedHomeServerIds.length
        || normalized.audiences.include.length + normalized.audiences.exclude.length > 0
        || normalized.tagIds.include.length + normalized.tagIds.exclude.length > 0
        || normalized.bot !== undefined
        || normalized.coordinator !== undefined
        || normalized.underSessionId !== undefined
        || normalized.projects !== undefined
        || Boolean(normalized.statuses?.include.length || normalized.statuses?.exclude.length)
        || normalized.attention !== 'any'
        || normalized.scope !== 'my_work';
}

/**
 * The filter owner may certify an empty query only after it has a real mounted
 * Home set to filter. The identical `[]` during initial Home discovery remains
 * non-authoritative and must not turn Search into a permanent empty result.
 */
export function isSessionListEmptyQuerySelectionComplete(input: Readonly<{
    useQuerySource: boolean;
    mountedHomeCount: number;
    queryHomeCount: number;
}>): boolean {
    return input.useQuerySource && input.mountedHomeCount > 0 && input.queryHomeCount === 0;
}

function normalizeSearchQueryIdentity(query: string): string {
    return query.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
}

type CachedStringSet = Readonly<{ length: number; set: ReadonlySet<string> }>;
type CachedEncodedList = Readonly<{ length: number; encoded: string }>;

const eligibleHomesSetCache = new WeakMap<readonly string[], CachedStringSet>();
const eligibleAudiencesSetCache = new WeakMap<readonly QualifiedAudienceSelection[], CachedStringSet>();
const eligibleTagsSetCache = new WeakMap<readonly QualifiedTagAddress[], CachedStringSet>();
const encodedProjectsListCache = new WeakMap<readonly QualifiedProjectKeyV1[], CachedEncodedList>();
const encodedStringsListCache = new WeakMap<readonly string[], CachedEncodedList>();

const HANDLED_SCOPE_SIGNATURE_KEYS = new Set<string>([
    'show',
    'startedBy',
    'scope',
    'attention',
    'bot',
    'coordinator',
    'projects',
    'statuses',
    'underSessionId',
    'source',
    'searchQuery',
    'homeServerIds',
    'audiences',
    'tagIds',
]);

function getEligibleHomesSet(values: readonly string[]): ReadonlySet<string> {
    const cached = eligibleHomesSetCache.get(values);
    if (cached && cached.length === values.length) return cached.set;
    const set = new Set<string>();
    for (let i = 0; i < values.length; i += 1) {
        const id = normalizeId(values[i]);
        if (id) set.add(id);
    }
    eligibleHomesSetCache.set(values, { length: values.length, set });
    return set;
}

function getEligibleAudiencesSet(values: readonly QualifiedAudienceSelection[]): ReadonlySet<string> {
    const cached = eligibleAudiencesSetCache.get(values);
    if (cached && cached.length === values.length) return cached.set;
    const set = new Set<string>();
    for (let i = 0; i < values.length; i += 1) {
        const key = buildFastAudienceKey(values[i]!);
        if (key !== null) set.add(key);
    }
    eligibleAudiencesSetCache.set(values, { length: values.length, set });
    return set;
}

function getEligibleTagsSet(values: readonly QualifiedTagAddress[]): ReadonlySet<string> {
    const cached = eligibleTagsSetCache.get(values);
    if (cached && cached.length === values.length) return cached.set;
    const set = new Set<string>();
    for (let i = 0; i < values.length; i += 1) {
        const key = buildFastTagKey(values[i]!);
        if (key !== null) set.add(key);
    }
    eligibleTagsSetCache.set(values, { length: values.length, set });
    return set;
}

function encodePart(value: string): string {
    return `${value.length}:${value}`;
}

function encodeOptionalPart(value: string | undefined): string {
    return value === undefined ? '-' : `+${value.length}:${value}`;
}

function encodeStringArray(values: readonly string[]): string {
    const len = values.length;
    if (len === 0) return '0:';
    let out = `${len}:`;
    for (let i = 0; i < len; i += 1) {
        const v = values[i]!;
        out += `${v.length}:${v};`;
    }
    return out;
}

function encodeSortedStringsCached(values: readonly string[]): string {
    const len = values.length;
    if (len === 0) return '0:';
    const cached = encodedStringsListCache.get(values);
    if (cached && cached.length === len) return cached.encoded;
    const sorted = len > 1 ? values.slice().sort() : values;
    const encoded = encodeStringArray(sorted);
    encodedStringsListCache.set(values, { length: len, encoded });
    return encoded;
}

function encodeSortedProjectsCached(values: readonly QualifiedProjectKeyV1[]): string {
    const len = values.length;
    if (len === 0) return '0:';
    const cached = encodedProjectsListCache.get(values);
    if (cached && cached.length === len) return cached.encoded;
    const keys = new Array<string>(len);
    for (let i = 0; i < len; i += 1) {
        const project = values[i]!;
        keys[i] = buildFastPairKey(project.serverId, project.projectKey);
    }
    if (len > 1) keys.sort();
    const encoded = encodeStringArray(keys);
    encodedProjectsListCache.set(values, { length: len, encoded });
    return encoded;
}

function encodeEligibleAudiences(
    values: readonly QualifiedAudienceSelection[],
    selectedHomeSet: ReadonlySet<string>,
    eligibleAudiences: ReadonlySet<string>,
): string {
    if (values.length === 0 || selectedHomeSet.size === 0 || eligibleAudiences.size === 0) return '0:';
    const keys: string[] = [];
    for (let i = 0; i < values.length; i += 1) {
        const audience = values[i]!;
        if (!selectedHomeSet.has(audience.serverId)) continue;
        const key = buildFastAudienceKey(audience);
        if (key !== null && eligibleAudiences.has(key)) {
            keys.push(key);
        }
    }
    if (keys.length > 1) keys.sort();
    return encodeStringArray(keys);
}

function encodeEligibleTags(
    values: readonly QualifiedTagAddress[],
    selectedHomeSet: ReadonlySet<string>,
    eligibleTags: ReadonlySet<string>,
): string {
    if (values.length === 0 || selectedHomeSet.size === 0 || eligibleTags.size === 0) return '0:';
    const keys: string[] = [];
    for (let i = 0; i < values.length; i += 1) {
        const tag = values[i]!;
        if (!selectedHomeSet.has(tag.serverId)) continue;
        const key = buildFastTagKey(tag);
        if (key !== null && eligibleTags.has(key)) {
            keys.push(key);
        }
    }
    if (keys.length > 1) keys.sort();
    return encodeStringArray(keys);
}

export function buildSessionListSelectionScopeSignature(
    filters: SessionListViewFilters,
    eligibility: SessionListSelectionScopeEligibility,
): string {
    const eligibleHomes = getEligibleHomesSet(eligibility.eligibleHomeServerIds);
    const selectedHomes: string[] = [];
    const selectedHomeSet = new Set<string>();
    for (let i = 0; i < filters.homeServerIds.length; i += 1) {
        const serverId = filters.homeServerIds[i]!;
        if (eligibleHomes.has(serverId)) {
            selectedHomes.push(serverId);
            selectedHomeSet.add(serverId);
        }
    }
    if (selectedHomes.length > 1) selectedHomes.sort();

    const eligibleAudiences = getEligibleAudiencesSet(eligibility.eligibleAudiences);
    const eligibleTags = getEligibleTagsSet(eligibility.eligibleTagIds);

    const projectsPart = filters.projects === undefined
        ? '-'
        : `+${encodeSortedProjectsCached(filters.projects.include)}|${encodeSortedProjectsCached(filters.projects.exclude)}`;
    const statusesPart = filters.statuses === undefined
        ? '-'
        : `+${encodeSortedStringsCached(filters.statuses.include)}|${encodeSortedStringsCached(filters.statuses.exclude)}`;

    let extrasPart = '';
    const record = filters as Readonly<Record<string, unknown>>;
    let extraKeys: string[] | null = null;
    for (const key in record) {
        if (!HANDLED_SCOPE_SIGNATURE_KEYS.has(key) && record[key] !== undefined) {
            extraKeys ??= [];
            extraKeys.push(key);
        }
    }
    if (extraKeys !== null) {
        if (extraKeys.length > 1) extraKeys.sort();
        let encodedExtras = `${extraKeys.length}:`;
        for (let i = 0; i < extraKeys.length; i += 1) {
            const key = extraKeys[i]!;
            const serialized = JSON.stringify(record[key]);
            encodedExtras += `${encodePart(key)}=${encodePart(serialized ?? 'undefined')};`;
        }
        extrasPart = encodedExtras;
    }

    return [
        encodeSortedStringsCached(filters.show),
        encodeSortedStringsCached(filters.startedBy),
        encodePart(filters.scope),
        encodePart(filters.attention),
        encodeOptionalPart(filters.bot),
        encodeOptionalPart(filters.coordinator),
        projectsPart,
        statusesPart,
        encodeOptionalPart(filters.underSessionId),
        encodePart(filters.source),
        encodePart(normalizeSearchQueryIdentity(filters.searchQuery)),
        encodeStringArray(selectedHomes),
        encodeEligibleAudiences(filters.audiences.include, selectedHomeSet, eligibleAudiences),
        encodeEligibleAudiences(filters.audiences.exclude, selectedHomeSet, eligibleAudiences),
        encodeEligibleTags(filters.tagIds.include, selectedHomeSet, eligibleTags),
        encodeEligibleTags(filters.tagIds.exclude, selectedHomeSet, eligibleTags),
        extrasPart,
    ].join('|');
}

/** "Show all sessions": the same view, widened from the person's own work to everything they can open. */
export function widenToAllAccessible(filters: SessionListViewFilters): SessionListViewFilters {
    return { ...filters, scope: 'all_accessible' };
}
