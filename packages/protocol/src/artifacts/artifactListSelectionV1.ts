import { ANALYTICS_VIEW_ARTIFACT_KIND_V1, deriveArtifactCoarseKindV1, deriveArtifactKindV1, doesArtifactIndexedKindMatchV1, isArtifactKindAlwaysStoredV1, type ArtifactCoarseKindV1, type ArtifactKindCoverageV1,
  type ArtifactTeamResourceKindV1 } from './artifactKindV1.js';
import { deriveApprovalArtifactQueryHintsV1, isApprovalArtifactKindV1, type ApprovalArtifactStateV1 } from '../approvals/approvalArtifactKindV1.js';
import { throwIfAborted } from '../abortSignal.js';
import { getArtifactKindPolicyV1 } from './artifactSharingV1.js';
import type { ArtifactRevisionProvenanceV1 } from './artifactBinaryV1.js';
import type { ArtifactActionInputV1 } from './artifactActionsV1.js';
import { matchesReturnedResultSelectionV1 } from './artifactReturnedV1.js';
import type { ArtifactLockedAvailabilityV1 } from './artifactAccessV1.js';
import { BOT_TEMPLATE_ARTIFACT_KIND_V1 } from '../bots/templates/botTemplateV1.js';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1 } from '../activity/accountNoticeArtifactKindsV1.js';

import { ARTIFACT_LIST_PAGE_MAX_ITEMS_V1, compareArtifactStoredSizeV1, type ArtifactListSortV1 } from './artifactListPageV1.js';
export { ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 } from './artifactListPageV1.js';

export type ArtifactListSelectionOptionsV1 = Readonly<{
  audience?: 'received';
  sharedWithTeamId?: string;
  sharedFolderId?: string;
  teamResourceKind?: ArtifactTeamResourceKindV1;
  limit?: number; cursor?: string; search?: string; kind?: string;
  kinds?: readonly string[];
  approvalStates?: readonly ApprovalArtifactStateV1[];
  approvalSessionIds?: readonly string[];
  /** Canonical kind-policy complement, including unknown and untyped ordinary documents. */
  browserListed?: true;
  /** Server-visible exact index hints; private-header matching remains owned by `kinds`/`headerFilter`. */
  indexedKinds?: readonly string[];
  coarseKind?: ArtifactCoarseKindV1;
  ownerAccountId?: string;
  /** Keyholding host selection over admitted private headers; never a wire filter. */
  headerFilter?: (header: Readonly<Record<string, unknown>>) => boolean;
  detailsFilter?: (details: ArtifactRevisionProvenanceV1 | undefined) => boolean;
  /** Async host authority checked before paging/body demand and on fresh headers; never sent over transport. */
  headerAdmission?: (header: Readonly<Record<string, unknown>>) => Promise<boolean>;
  sort?: ArtifactListSortV1; includeBody?: boolean; includeBinaryBodyPresence?: true; includeFiling?: true; signal?: AbortSignal;
}>;

export type ArtifactListPageOptionsV1 = Readonly<Pick<ArtifactListSelectionOptionsV1,
  'audience' | 'sharedWithTeamId' | 'sharedFolderId' | 'teamResourceKind' | 'limit' | 'cursor' | 'includeBody' | 'includeBinaryBodyPresence' | 'coarseKind' | 'kinds' | 'approvalStates' | 'approvalSessionIds' | 'browserListed' | 'indexedKinds' | 'ownerAccountId' | 'signal'> & { unclassified?: boolean | 'coarse' | 'approval'; includeStoredSize?: boolean; includeProvenance?: true }>;

/** Public hosts select membership before paging. The executor admits private approval callers. */
export function artifactActionListSelectionV1(input: ArtifactActionInputV1<'artifact.list'> & Readonly<{ signal?: AbortSignal }>): ArtifactListSelectionOptionsV1 {
  const { kind, kinds, approvalStates, projectKey, returned, ...options } = input;
  const requested = kinds ?? (kind === undefined ? undefined : [kind]);
  const sort = input.sort ?? 'updated_desc';
  const returnedSelection = returned && { sessionIds: new Set(returned.sessionIds), since: returned.since };
  const selection: ArtifactListSelectionOptionsV1 = projectKey === undefined && returnedSelection === undefined
    ? { ...options, sort }
    : { ...options, sort,
      detailsFilter: details => (projectKey === undefined || details?.projectKey === projectKey)
        && (returnedSelection === undefined || (details?.returned !== undefined
          && matchesReturnedResultSelectionV1(details.returned, returnedSelection))),
    };
  if (requested === undefined) return { ...selection, ...(input.sharedWithTeamId ? {} : { browserListed: true }) };
  const selected = requested.filter(value => (kind === undefined || value === kind)
    && (getArtifactKindPolicyV1(value).browserListed || isApprovalArtifactKindV1(value)
      || value === BOT_TEMPLATE_ARTIFACT_KIND_V1 || value === ANALYTICS_VIEW_ARTIFACT_KIND_V1
      || value === ACCOUNT_NOTICE_ARTIFACT_KIND_V1));
  return { ...selection, kinds: selected,
    ...(selected.some(isApprovalArtifactKindV1) && approvalStates !== undefined ? { approvalStates } : {}) };
}

type ArtifactListHeader = Readonly<{
  artifactId: string; header: Readonly<Record<string, unknown>>; createdAt: number; updatedAt: number;
  provenance?: ArtifactRevisionProvenanceV1;
  storedSizeBytes?: number; availability?: ArtifactLockedAvailabilityV1;
}>;
type ArtifactListPage<T> = Readonly<{ items: readonly T[]; nextCursor?: string; coverage?: 'complete' | 'partial';
  kindCoverage?: ArtifactKindCoverageV1; hasUnclassified?: boolean }>;

/** Exact membership requires the current typed witness; a Boolean cannot certify absence. */
export function requireArtifactKindCoverageV1(coverage: ArtifactKindCoverageV1 | undefined): ArtifactKindCoverageV1 {
  if (coverage === undefined) throw Object.assign(new Error('Artifact header membership is unavailable'),
    { code: 'artifact_content_unavailable', retryable: false });
  return coverage;
}

/** Older Homes can ignore the filter while still returning a valid ordinary page. */
export function requireArtifactSharedFolderListScopeV1(folderId: string | undefined, response: unknown): void {
  if (folderId !== undefined && (!response || typeof response !== 'object' || Reflect.get(response, 'sharedFolderId') !== folderId)) {
    throw Object.assign(new Error('Shared folder contents are unavailable'), { code: 'artifact_content_unavailable', retryable: false });
  }
}

const defaultStringCompare: (left: string, right: string) => number =
  typeof Intl !== 'undefined' && typeof Intl.Collator === 'function'
    ? new Intl.Collator().compare
    : (left, right) => left.localeCompare(right);

function artifactHeaderSelection(options: ArtifactListSelectionOptionsV1 = {}) {
  if (options.browserListed && (options.kind !== undefined || options.kinds !== undefined
    || options.indexedKinds !== undefined || options.coarseKind !== undefined)) {
    throw new TypeError('Browser selection cannot be combined with other kind selectors');
  }
  const requestedKinds = options.kinds ?? (options.kind ? [options.kind] : undefined);
  const kinds = requestedKinds === undefined ? undefined
    : [...new Set(requestedKinds.filter(kind => !options.kind || kind === options.kind))].sort();
  const kindSet = kinds === undefined ? undefined : new Set(kinds);
  const search = options.search?.trim().toLocaleLowerCase();
  const title = (item: ArtifactListHeader) => typeof item.header.title === 'string' ? item.header.title : '';
  const updatedOrder = options.sort === undefined || options.sort === 'updated_desc';
  const approvalSelection = options.approvalStates !== undefined || options.approvalSessionIds !== undefined;
  const approvalStateSet = options.approvalStates === undefined ? undefined : new Set(options.approvalStates);
  const sessionIds = options.approvalSessionIds === undefined ? undefined : new Set(options.approvalSessionIds);
  const indexedKinds = approvalSelection && options.indexedKinds !== undefined ? new Set(options.indexedKinds) : undefined;
  const matchesApproval = (header: ArtifactListHeader['header'], includeUnknownState: boolean) => {
    if (!approvalSelection) return true;
    const hints = deriveApprovalArtifactQueryHintsV1(header);
    return (sessionIds === undefined || (hints.approvalSessionId !== null && sessionIds.has(hints.approvalSessionId)))
      && (approvalStateSet === undefined || !isApprovalArtifactKindV1(header.kind)
        || (hints.approvalState === null ? includeUnknownState : approvalStateSet.has(hints.approvalState)));
  };
  const matchesKind = (item: ArtifactListHeader, includeUnknownState: boolean) => {
    const header = item.header;
    if (options.kind && header.kind !== options.kind) return false;
    let derivedKindHint: string | null | undefined;
    const readKindHint = () => derivedKindHint === undefined ? (derivedKindHint = deriveArtifactKindV1(header).kindHint) : derivedKindHint;
    if (kindSet && !(typeof header.kind === 'string' && kindSet.has(header.kind))) {
      const hint = readKindHint();
      if (hint === null || !(kindSet.has(hint) || kinds?.some(kind => doesArtifactIndexedKindMatchV1(kind, hint)) === true)) return false;
    }
    if (indexedKinds && !(typeof header.kind === 'string' && indexedKinds.has(header.kind))
      && !indexedKinds.has(readKindHint() ?? '')) return false;
    return matchesApproval(header, includeUnknownState)
      && (!options.browserListed || getArtifactKindPolicyV1(header.kind).browserListed)
      && (!options.coarseKind || deriveArtifactCoarseKindV1(header) === options.coarseKind);
  };
  const matchesSelection = (item: ArtifactListHeader, includeUnknownState: boolean, indexedPage = false) => {
    // The indexed page already applied structural selectors to opaque rows.
    // Legacy pages and fresh body reads still need their own header evidence.
    const opaqueIndexedHeader = indexedPage && item.availability?.kind === 'locked' && typeof item.header.kind !== 'string';
    return (opaqueIndexedHeader || matchesKind(item, includeUnknownState))
      && (!options.headerFilter || options.headerFilter(item.header))
      && (!options.detailsFilter || options.detailsFilter(item.provenance))
      && (!search || title(item).toLocaleLowerCase().includes(search));
  };
  const matches = (item: ArtifactListHeader) => matchesSelection(item, false);
  const matchesIndexedPage = (item: ArtifactListHeader) => matchesSelection(item, false, true);
  const unknownApprovalStateMatches = (item: ArtifactListHeader) => approvalSelection
    && isApprovalArtifactKindV1(item.header.kind) && deriveApprovalArtifactQueryHintsV1(item.header).approvalState === null
    && matchesSelection(item, true);
  const compare = (left: ArtifactListHeader, right: ArtifactListHeader) => {
    const primary = options.sort === 'title_asc' ? defaultStringCompare(title(left), title(right))
      : options.sort === 'size_desc' ? compareArtifactStoredSizeV1(left.storedSizeBytes, right.storedSizeBytes, title(left), title(right))
      : options.sort === 'created_desc' ? right.createdAt - left.createdAt : right.updatedAt - left.updatedAt;
    return primary || (updatedOrder ? defaultStringCompare(right.artifactId, left.artifactId) : defaultStringCompare(left.artifactId, right.artifactId));
  };
  return { kinds, updatedOrder, matches, matchesIndexedPage, compare, approvalSelection, unknownApprovalStateMatches };
}

type ArtifactHeaderPageInput<T> = Readonly<{
  items: readonly T[]; options?: Omit<ArtifactListSelectionOptionsV1, 'headerAdmission'>; encodeCursor: (item: T) => string;
  hasMorePhysicalRows?: boolean;
}>;

function pageSelectedArtifactHeaders<T>(params: ArtifactHeaderPageInput<T>): Readonly<{ items: readonly T[]; nextCursor?: string }> {
  const all = params.items;
  const index = params.options?.cursor ? all.findIndex(item => params.encodeCursor(item) === params.options?.cursor) : -1;
  if (params.options?.cursor && index < 0) throw Object.assign(new Error('artifact_list_cursor_invalid'), { code: 'invalid_cursor' });
  const items = params.options?.limit === undefined ? all.slice(index + 1) : all.slice(index + 1, index + 1 + params.options.limit);
  const last = items.at(-1);
  return { items, ...(last && (params.hasMorePhysicalRows || index + 1 + items.length < all.length)
    ? { nextCursor: params.encodeCursor(last) } : {}) };
}

/** Pure paging of an already-admitted projection; never acquires or certifies inventory membership. */
export function selectArtifactHeaderPageV1<T extends ArtifactListHeader>(params: ArtifactHeaderPageInput<T>): Readonly<{ items: readonly T[]; nextCursor?: string }> {
  throwIfAborted(params.options?.signal);
  const { matches, compare } = artifactHeaderSelection(params.options);
  return pageSelectedArtifactHeaders({ ...params, items: params.items.filter(matches).sort(compare) });
}

/** Decrypted selection shared by keyholding hosts; transport pages retain their own codecs and custody. */
export async function listArtifactHeadersV1<T extends ArtifactListHeader>(params: Readonly<{
  options?: ArtifactListSelectionOptionsV1;
  /** Apply indexed selectors before paging; report readable legacy membership. */
  readPage: (options?: ArtifactListPageOptionsV1) => Promise<ArtifactListPage<T>>;
  readBodies?: (items: readonly T[]) => Promise<readonly T[]>;
  encodeCursor: (item: T) => string;
}>): Promise<Readonly<{ items: readonly T[]; nextCursor?: string; coverage: 'complete' | 'partial'; kindCoverage?: ArtifactKindCoverageV1 }>> {
  const options = params.options;
  throwIfAborted(options?.signal);
  if (options?.headerAdmission && options.includeBody && !params.readBodies) {
    throw new TypeError('Header admission requires separate body reads');
  }
  const { kinds, updatedOrder, matches, matchesIndexedPage, compare, approvalSelection, unknownApprovalStateMatches } = artifactHeaderSelection(options);
  const received = options?.audience === 'received';
  const sizeSelection = options?.sort === 'size_desc' ? { includeStoredSize: true as const } : {};
  const folderId = options?.sharedFolderId;
  const opensDetails = options?.detailsFilter !== undefined || options?.includeFiling === true;
  const pageProjection = {
    ...(folderId === undefined ? {} : { sharedFolderId: folderId }),
    ...(options?.includeBinaryBodyPresence ? { includeBinaryBodyPresence: true as const } : {}),
    ...(opensDetails ? { includeProvenance: true as const } : {}),
  };
  const readPage = folderId === undefined && !options?.includeBinaryBodyPresence && !opensDetails
    ? params.readPage
    : (page?: ArtifactListPageOptionsV1) => params.readPage({ ...page, ...pageProjection });
  if (kinds?.length === 0 || options?.approvalSessionIds?.length === 0) {
    if (folderId !== undefined) await readPage({ ...options, kinds: [], limit: 1 });
    return { items: [], coverage: 'complete' };
  }
  const admittedHeaders = async (items: readonly T[], select = matches): Promise<T[]> => {
    const selected = items.filter(select);
    if (!options?.headerAdmission || selected.length === 0) return selected;
    throwIfAborted(options.signal);
    const decisions = await Promise.all(selected.map(item => options.headerAdmission!(item.header)));
    throwIfAborted(options.signal);
    const admitted: T[] = [];
    for (let i = 0; i < selected.length; i += 1) {
      if (decisions[i]) admitted.push(selected[i]!);
    }
    return admitted;
  };
  const openBodies = async (items: readonly T[], admit: (items: readonly T[]) => Promise<readonly T[]>) => {
    const locked = items.filter(item => item.availability?.kind === 'locked');
    const openable = items.filter(item => !item.availability);
    const opened = openable.length ? await admit(await params.readBodies!(openable)) : [];
    return [...locked, ...opened].sort(compare);
  };
  // The server owns Team bucket membership, including locked and legacy rows.
  // Preserve its structural frontier instead of filling a page from the library.
  if (options?.sharedWithTeamId !== undefined && updatedOrder) {
    const page = await readPage({ sharedWithTeamId: options.sharedWithTeamId,
      ...(options.teamResourceKind === undefined ? {} : { teamResourceKind: options.teamResourceKind }),
      limit: Math.min(options.limit ?? ARTIFACT_LIST_PAGE_MAX_ITEMS_V1, ARTIFACT_LIST_PAGE_MAX_ITEMS_V1),
      ...(options.cursor ? { cursor: options.cursor } : {}),
      ...(options.ownerAccountId === undefined ? {} : { ownerAccountId: options.ownerAccountId }),
      ...(options.audience === undefined ? {} : { audience: options.audience }),
      ...(options.browserListed ? { browserListed: true as const } : options.indexedKinds !== undefined ? { indexedKinds: options.indexedKinds }
        : kinds !== undefined ? { kinds } : options.coarseKind ? { coarseKind: options.coarseKind } : {}),
      ...(options.approvalStates === undefined ? {} : { approvalStates: options.approvalStates }),
      ...(options.approvalSessionIds === undefined ? {} : { approvalSessionIds: options.approvalSessionIds }),
      ...(options.includeBody ? { includeBody: !params.readBodies } : {}),
      ...(options.signal ? { signal: options.signal } : {}) });
    const items = await admittedHeaders(page.items, matchesIndexedPage);
    const selected = options.includeBody && params.readBodies ? await openBodies(items, async opened => opened) : items;
    throwIfAborted(options.signal);
    return { ...page, items: selected, coverage: page.coverage ?? 'complete' };
  }
  // Received discovery is a demanded structural page, including when a private
  // search is sparse. Its frontier belongs to transport, never a logical fill
  // or legacy-inventory walk. Other sort orders use the header walk below.
  if (received && updatedOrder) {
    const page = await readPage({ audience: 'received', limit: Math.min(options.limit ?? ARTIFACT_LIST_PAGE_MAX_ITEMS_V1, ARTIFACT_LIST_PAGE_MAX_ITEMS_V1),
      ...(options.sharedWithTeamId === undefined ? {} : { sharedWithTeamId: options.sharedWithTeamId, teamResourceKind: options.teamResourceKind }),
      ...(options.cursor ? { cursor: options.cursor } : {}),
      ...(options.browserListed ? { browserListed: true as const } : options.indexedKinds !== undefined ? { indexedKinds: options.indexedKinds }
        : kinds !== undefined ? { kinds } : options.coarseKind ? { coarseKind: options.coarseKind } : {}),
      ...(options.ownerAccountId === undefined ? {} : { ownerAccountId: options.ownerAccountId }),
      ...(options.approvalStates === undefined ? {} : { approvalStates: options.approvalStates }),
      ...(options.approvalSessionIds === undefined ? {} : { approvalSessionIds: options.approvalSessionIds }),
      ...(options.signal ? { signal: options.signal } : {}) });
    throwIfAborted(options.signal);
    const kindCoverage = requireArtifactKindCoverageV1(page.kindCoverage);
    const items = await admittedHeaders(page.items, matchesIndexedPage);
    throwIfAborted(options.signal);
    return { items, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}), kindCoverage,
      coverage: page.coverage === 'partial' || kindCoverage.status === 'partial' ? 'partial' : 'complete' };
  }
  const coarseSelection = options?.coarseKind !== undefined && kinds === undefined
    && options.indexedKinds === undefined && !approvalSelection;
  // The incumbent /v1/artifacts route admits at most 500 structural rows per request.
  if (!options || (options.limit !== undefined && options.limit <= ARTIFACT_LIST_PAGE_MAX_ITEMS_V1
    && options.search === undefined && options.kind === undefined && kinds === undefined && options.indexedKinds === undefined
    && options.browserListed === undefined && options.coarseKind === undefined && !options.headerFilter && !options.detailsFilter && !options.headerAdmission && !approvalSelection
    && (options.sort === undefined || options.sort === 'updated_desc'))) {
    const page = await readPage(options);
    throwIfAborted(options?.signal);
    return { ...page, coverage: page.coverage ?? 'complete' };
  }
  const all: T[] = [];
  let coverage: 'complete' | 'partial' = 'complete';
  let kindCoverage: ArtifactKindCoverageV1 | undefined;
  let hasUnclassifiedCoarseRows = false;
  // The transport keyset is updatedAt-desc / id-desc. Only other orderings
  // need a complete header view before applying their logical cursor.
  let cursor = updatedOrder ? options.cursor : undefined;
  let hasMorePhysicalRows = false;
  do {
    const page = await readPage({ limit: ARTIFACT_LIST_PAGE_MAX_ITEMS_V1, ...(cursor ? { cursor } : {}),
      ...sizeSelection,
      ...(received ? { audience: 'received' as const } : {}),
      ...(options.sharedWithTeamId === undefined ? {} : { sharedWithTeamId: options.sharedWithTeamId, teamResourceKind: options.teamResourceKind }),
      ...(options.browserListed ? { browserListed: true as const } : options.indexedKinds !== undefined ? { indexedKinds: options.indexedKinds }
        : kinds !== undefined ? { kinds } : options.coarseKind ? { coarseKind: options.coarseKind } : {}),
      ...(options.ownerAccountId !== undefined ? { ownerAccountId: options.ownerAccountId } : {}),
      ...(options.approvalStates !== undefined ? { approvalStates: options.approvalStates } : {}),
      ...(options.approvalSessionIds !== undefined ? { approvalSessionIds: options.approvalSessionIds } : {}),
      ...(!received && options.includeBody && !params.readBodies ? { includeBody: true } : {}), ...(options.signal ? { signal: options.signal } : {}) });
    throwIfAborted(options.signal);
    if (received || kinds !== undefined || options.indexedKinds !== undefined || options.browserListed || approvalSelection) requireArtifactKindCoverageV1(page.kindCoverage);
    // Indexed classification lag is resolved by the legacy header pass below;
    // classification lag is not itself unreadable content.
    if (coarseSelection && (page.hasUnclassified === true || page.kindCoverage?.status === 'partial')) hasUnclassifiedCoarseRows = true;
    if (page.hasUnclassified === true && !options.browserListed && !coarseSelection
      && ((kinds === undefined && !approvalSelection) || !page.kindCoverage)) coverage = 'partial';
    if (page.coverage === 'partial') coverage = 'partial';
    if (approvalSelection && coverage !== 'partial' && page.items.some(unknownApprovalStateMatches)) coverage = 'partial';
    if (page.kindCoverage) {
      if (!received || kindCoverage?.status !== 'partial') kindCoverage = page.kindCoverage;
      if (received && kindCoverage.status === 'partial') coverage = 'partial';
      if (kindCoverage.status === 'partial' && kinds === undefined && !options.browserListed && !approvalSelection && !coarseSelection) coverage = 'partial';
    }
    all.push(...await admittedHeaders(page.items, matchesIndexedPage));
    cursor = page.nextCursor;
    hasMorePhysicalRows = cursor !== undefined;
    if (updatedOrder && options.limit !== undefined && all.length >= options.limit) break;
    if (!cursor) break;
  } while (true);
  // Legacy membership is resolved only under the server's current typed witness.
  // This same header reader never repairs hints or opens unrelated bodies.
  if (!received && kinds?.every(isArtifactKindAlwaysStoredV1) !== true && (kinds !== undefined || approvalSelection || coarseSelection) && (options.indexedKinds === undefined || approvalSelection)
    && (kindCoverage?.status === 'partial' || hasUnclassifiedCoarseRows)) {
    let legacyCursor = updatedOrder ? options.cursor : undefined;
    const selectedIds = new Set(all.map(item => item.artifactId));
    do {
      const page = await readPage({ limit: ARTIFACT_LIST_PAGE_MAX_ITEMS_V1,
        ...sizeSelection,
        ...(options.sharedWithTeamId === undefined ? {} : { sharedWithTeamId: options.sharedWithTeamId, teamResourceKind: options.teamResourceKind }),
        unclassified: approvalSelection ? 'approval' : coarseSelection ? 'coarse' : true,
        ...(legacyCursor ? { cursor: legacyCursor } : {}),
        ...(options.ownerAccountId !== undefined ? { ownerAccountId: options.ownerAccountId } : {}),
        ...(options.signal ? { signal: options.signal } : {}) });
      throwIfAborted(options.signal);
      // Coarse list responses carry a Boolean; the existing unclassified route
      // supplies the typed witness before readable headers certify membership.
      if (coarseSelection) kindCoverage = requireArtifactKindCoverageV1(page.kindCoverage);
      if (page.coverage === 'partial') coverage = 'partial';
      if (approvalSelection && coverage !== 'partial' && page.items.some(unknownApprovalStateMatches)) coverage = 'partial';
      for (const item of await admittedHeaders(page.items.filter(item => !selectedIds.has(item.artifactId)
        && !isArtifactKindAlwaysStoredV1(item.header.kind)))) {
        all.push(item);
        selectedIds.add(item.artifactId);
      }
      legacyCursor = page.nextCursor;
    } while (legacyCursor);
  }
  all.sort(compare);
  const page = pageSelectedArtifactHeaders({ items: all, options: updatedOrder ? { ...options, cursor: undefined } : options,
    encodeCursor: params.encodeCursor, hasMorePhysicalRows });
  const pageItems = page.items;
  // Only this page needs content. Recheck fresh returned headers rather than
  // attaching a new body to the earlier header/revision or disclosing a kind
  // that changed during the read. Continuation uses the structural frontier.
  const shouldReadBodies = !received && options.includeBody === true && params.readBodies !== undefined && pageItems.length > 0;
  const items = shouldReadBodies ? await openBodies(pageItems, opened => {
    if (approvalSelection && coverage !== 'partial' && opened.some(unknownApprovalStateMatches)) coverage = 'partial';
    return admittedHeaders(opened);
  }) : pageItems;
  throwIfAborted(options.signal);
  return { items, coverage, ...(kindCoverage ? { kindCoverage } : {}), ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) };
}
