import { getSessionListFilterUnsupportedFieldsV1, normalizeSessionListFilterHomeIds, normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { type FileEditorApprovalReview, ScopeActionInputSchemas, type ScopeActionId, type ScopeActionInputById, type ScopeActionOutputById, type SessionsLibraryTab, type ShellColumn, type FileViewMode, type SettingsColumnFilterColumn, type SettingsColumnFilterV1 } from '@happier-dev/protocol/actions/scopeActionFamily';
import { FILE_VIEW_GET_ACTION_ID_V1, FILE_VIEW_SET_ACTION_ID_V1, WORKFLOW_LIBRARY_VIEW_ACTION_IDS, WORKFLOW_RUN_VIEW_ACTION_IDS, isWorkflowLibraryViewActionId, isWorkflowRunViewActionId, isFileEditorMutationActionId } from '@happier-dev/protocol/actions/scopeActionIdsV1';
import type { SessionListFailure } from '@/sync/domains/session/listing/sessionListFailure';
import type { EntityListFilterResultV1 } from '@happier-dev/protocol/collections/filter/entityListFilterV1';
import type { SettingsCollectionFilter } from '@/components/settings/shell/settingsCollectionAdapter';
import type { FileChangesScope } from '@happier-dev/protocol/scm';
import type { SessionListViewFilterController, SessionListViewFilterEditTarget } from '@/components/sessions/shell/search/useSessionListViewFilterController';
import { resolveSessionListViewContextDefaults } from '@/components/sessions/shell/search/sessionListViewFilters';
import { resolveSessionListFilterScopeAvailability } from '@/components/sessions/shell/search/sessionListFilterEditorModel';
import type { WorkflowLibraryViewController } from '@/components/workflows/library/useWorkflowLibraryView';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import type { UniversalSearchScopeSeed } from '@/components/appShell/search/UniversalSearchRuntimeContext';
import type { WorkspaceSymbolSearchInput } from '@/components/appShell/search/workspaceSymbolSearchSource';
import type { DiscussionListFilterV1 } from '@happier-dev/protocol/discussions/listing/discussionListFilterV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { hashBinaryContent } from '@/sync/encryption/binaryContent';
import type { LiveFileEditorReview } from '@/components/workspaces/files/details/workspaceFileDetails/useWorkspaceFileEditorState';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

type SessionListActionFilters = SessionListViewFilterEditTarget & Pick<SessionListViewFilterController,
  'filters' | 'resetFilters' | 'viewContext' | 'viewContextKey' | 'retentionScopeKey' | 'includeInactive'>;

export type SessionListScopeActionController = SessionListActionFilters
  & Pick<SessionListViewFilterController, 'spacesReady' | 'spaceSettingsScope'> & Readonly<{
    selectedSpaceId: string;
    selectSpace?(spaceId: string): boolean;
    coverage: 'complete' | 'partial' | 'unavailable';
    library?: Readonly<{
      lifetime: ServerAccountScopeLifetime | null;
      tab: SessionsLibraryTab;
      selectTab(tab: SessionsLibraryTab): void;
      filtersForTab(tab: SessionsLibraryTab): SessionListViewFilterEditTarget;
      continue?: () => Promise<SessionListFailure | undefined>;
      retry?: () => Promise<SessionListFailure | undefined>;
    }>;
  }>;

type SessionListActionOwner = Readonly<{
  read: () => SessionListScopeActionController;
  retentionScopeKey: string;
}>;
const sessionListOwners = new Map<string, SessionListActionOwner>();
function sessionListOwnerKey(storage: string, contextKey: string): string {
  return JSON.stringify([storage, contextKey]);
}

export function registerSessionListScopeActionOwner(read: () => SessionListScopeActionController): () => void {
  const controller = read();
  const key = sessionListOwnerKey(controller.corpusStorage, controller.viewContextKey);
  const owner = { read, retentionScopeKey: controller.retentionScopeKey };
  sessionListOwners.set(key, owner);
  return () => { if (sessionListOwners.get(key) === owner) sessionListOwners.delete(key); };
}

export type ShellColumnActionOwner = Readonly<{
  present: boolean;
  visible: boolean;
  available: boolean;
  /**
   * Whether a show or hide without a tab changes anything; absent reads as `available`. A phone detail page's
   * columns are surfaces picked from its bar, never panels beside the page (REREVIEW-D-1207).
   */
  toggleAvailable?: boolean;
  tabs?: readonly string[];
  activeTab?: string;
  label?: string;
  items?: ScopeActionOutputById['shell.column.get']['items'];
  /** Presentation borrowed by the existing Navigation Settings operation. */
  openNavigationCustomizer?(): Promise<void>;
  arrangementAvailable?: boolean;
  /** The presented Project's admitted checkout, shared by file-search invocations. */
  searchScope?: UniversalSearchScopeSeed;
  /** Presented UI presses may request work after a tab selection is admitted. */
  onTabPress?(tab: string): void;
  selectTab?(tab: string): void;
  setVisible(visible: boolean): void;
}>;

const columnOwners = new Map<ShellColumn, () => ShellColumnActionOwner>();
// Always-mounted chrome (the title strip's arrangement toggle) re-reads the owners when they change.
const columnOwnerListeners = new Set<() => void>();

/** An owner's readable facts changed (registration, or a fact such as `arrangementAvailable`). */
export function notifyShellColumnActionOwnersChanged(): void {
  for (const listener of columnOwnerListeners) listener();
}

export function subscribeShellColumnActionOwners(listener: () => void): () => void {
  columnOwnerListeners.add(listener);
  return () => { columnOwnerListeners.delete(listener); };
}

type FileActionAddress = Readonly<{
  tabId: string;
  legacyTabId?: string;
}>;

function matchesFileActionAddress(owner: FileActionAddress, tabId: string): boolean {
  return owner.tabId === tabId || owner.legacyTabId === tabId;
}

type FileEditorResolution = FileEditorApprovalReview['resolution'];
type FileEditorMutationId = Extract<ScopeActionId, 'file.editor.save' | 'file.editor.resolve'>;

export type FileEditorReviewSnapshot = Readonly<{
  path: string;
  draft: string;
  base: Readonly<{ text: string; hash: string }>;
}>;

type FileEditorReviewCommands = Readonly<{
  read(resolution: FileEditorResolution): LiveFileEditorReview | null;
  subscribe(listener: () => void): () => void;
  execute(snapshot: LiveFileEditorReview, resolution: FileEditorResolution): Promise<unknown>;
  refuseStale(): void;
}>;

export type FileEditorActionOwner = FileActionAddress & Readonly<{
  serverId: string | null;
  accountId: string | null;
  editing?: boolean;
  file?: Readonly<{
    scope: WorkspaceScopeBase;
    path: string;
    read(): Readonly<{ savedText: string | null; unsaved: boolean; text?: string | null }>;
  }>;
  review?: FileEditorReviewCommands;
  save(): Promise<ScopeActionOutputById['file.editor.save']>;
  resolve(resolution: ScopeActionInputById['file.editor.resolve']['resolution']): Promise<ScopeActionOutputById['file.editor.resolve']>;
}>;
const fileEditorOwners = new Set<Readonly<{ read: () => FileEditorActionOwner }>>();
const fileEditorOwnerListeners = new Set<() => void>();

export function notifyFileEditorActionOwnersChanged(): void {
  for (const listener of fileEditorOwnerListeners) listener();
}

export function subscribeFileEditorActionOwners(listener: () => void): () => void {
  fileEditorOwnerListeners.add(listener);
  return () => { fileEditorOwnerListeners.delete(listener); };
}

/** Resolve commands and text from the mounted P4 owner; no copied document store. */
export function readWorkspaceFileEditorHolder(scope: WorkspaceScopeBase, accountId: string, path: string): FileEditorActionOwner | null {
  return [...fileEditorOwners].map(owner => owner.read()).filter(owner => owner.accountId === accountId
    && owner.serverId === scope.serverId && owner.file?.scope.machineId === scope.machineId
    && owner.file.scope.rootPath === scope.rootPath && owner.file.path === path).at(-1) ?? null;
}

/** The registration exposes commands/readers only; the mounted hook owns the buffer and writes. */
export function registerFileEditorActionOwner(read: () => FileEditorActionOwner): () => void {
  // Each mounted registration has its own cleanup.
  const owner = { read };
  fileEditorOwners.add(owner);
  notifyFileEditorActionOwnersChanged();
  return () => { fileEditorOwners.delete(owner); notifyFileEditorActionOwnersChanged(); };
}

export type FileViewActionOwner = FileActionAddress & Readonly<{
  active: boolean;
  serverId: string | null;
  accountId: string | null;
  mode: FileViewMode;
  changesScope?: FileChangesScope;
  blame: boolean;
  availableModes: readonly FileViewMode[];
  blameAvailable: boolean;
  changesScopeAvailable: boolean;
  /** Presented page facts, independent of DOM focus; the page retains the document holder. */
  search?: Readonly<{ scope: UniversalSearchScopeSeed; symbols?: WorkspaceSymbolSearchInput }>;
  set(patch: Omit<ScopeActionInputById['file.view.set'], 'tabId'>): boolean | Promise<boolean>;
}>;
const fileViewOwners = new Map<string, () => FileViewActionOwner>();

/** Private mounted target retained by one UI invocation through Inbox approval. No copied view state. */
export type MountedScopeActionOwner =
  | Readonly<{ kind: 'shell.column'; column: ShellColumn; read: () => ShellColumnActionOwner }>
  | Readonly<{ kind: 'shell.columns'; columns: Partial<Readonly<Record<ShellColumn, () => ShellColumnActionOwner>>> }>
  | Readonly<{ kind: 'file.view'; read: () => FileViewActionOwner }>;

/** Mounted controller bridge only: the pane tab remains the sole view-state owner. */
export function registerFileViewActionOwner(key: string, read: () => FileViewActionOwner): () => void {
  fileViewOwners.set(key, read);
  return () => { if (fileViewOwners.get(key) === read) fileViewOwners.delete(key); };
}
function selectFileViewActionOwner(tabId: string | undefined,
  context?: Pick<ActionExecutorContext, 'serverId' | 'runtimeAccountId'>): FileViewActionOwner | null {
  const owners = [...fileViewOwners.values()].map(read => read()).filter(owner =>
    (tabId ? matchesFileActionAddress(owner, tabId) : owner.active)
    && (!context?.serverId || areServerProfileIdentifiersEquivalent(owner.serverId, context.serverId))
    && (!context?.runtimeAccountId || owner.accountId === context.runtimeAccountId));
  // Ambiguous unaddressed surfaces cannot choose another page's state.
  return owners.length === 1 ? owners[0]! : null;
}

/** The File page `file.view.get/set` would address with no tab id; the palette reads it to offer its commands. */
export function readActiveFileViewActionOwner(): FileViewActionOwner | null {
  return selectFileViewActionOwner(undefined);
}
type RunViewRead = ScopeActionOutputById[typeof WORKFLOW_RUN_VIEW_ACTION_IDS.get];
type RunViewPatch = Omit<ScopeActionInputById[typeof WORKFLOW_RUN_VIEW_ACTION_IDS.set], 'clientId'>;
export type WorkflowRunViewActionController = Pick<RunViewRead, 'filters' | 'searchQuery' | 'selectedSpaceId'> & Readonly<{
  kind: 'run';
  lifetime: ServerAccountScopeLifetime | null;
  focused: boolean;
  visibleKeys: ReadonlySet<string>;
  filterResult: EntityListFilterResultV1;
  update(patch: RunViewPatch): boolean;
  reset(): boolean;
}>;
type WorkflowViewActionController = WorkflowLibraryViewController | WorkflowRunViewActionController;
const workflowViewOwners = new Set<() => WorkflowViewActionController>();

export type DiscussionListScopeActionController = Readonly<{
  lifetime: ServerAccountScopeLifetime;
  focused: boolean;
  filters: DiscussionListFilterV1;
  searchQuery: string;
  selectedSpaceId: string;
  coverage: 'complete' | 'partial' | 'unavailable';
  update(patch: Readonly<{ filters?: Partial<DiscussionListFilterV1>; searchQuery?: string }>): boolean;
  reset(): boolean;
}>;
const discussionListOwners = new Set<() => DiscussionListScopeActionController>();

export function registerDiscussionListScopeActionOwner(read: () => DiscussionListScopeActionController): () => void {
  discussionListOwners.add(read);
  return () => { discussionListOwners.delete(read); };
}

export type SettingsColumnFilterScopeActionController = Readonly<{
  column: SettingsColumnFilterColumn;
  lifetime: ServerAccountScopeLifetime;
  presented: boolean;
  filters: SettingsCollectionFilter;
  searchQuery?: string;
  setSearchQuery?: (query: string) => void;
  result: EntityListFilterResultV1;
  set(filters: SettingsColumnFilterV1): boolean;
  clear(): void;
}>;
const settingsColumnFilterOwners = new Set<() => SettingsColumnFilterScopeActionController | null>();

/** Readers and commands only: the mounted column keeps the sole transient filter draft. */
export function registerSettingsColumnFilterScopeActionOwner(read: () => SettingsColumnFilterScopeActionController | null): () => void {
  settingsColumnFilterOwners.add(read);
  return () => { settingsColumnFilterOwners.delete(read); };
}

/** Page and column of each view share a draft. Unmount withdraws only that reader. */
export function registerWorkflowViewScopeActionOwner(read: () => WorkflowViewActionController): () => void {
  workflowViewOwners.add(read);
  return () => { workflowViewOwners.delete(read); };
}

function readWorkflowViewOwner<K extends WorkflowViewActionController['kind']>(kind: K,
  context?: Pick<ActionExecutorContext, 'serverId' | 'runtimeAccountId'>) {
  return Array.from(workflowViewOwners, read => read()).reverse().find(
    (controller): controller is Extract<WorkflowViewActionController, { kind: K }> =>
      controller.kind === kind && controller.focused && Boolean(controller.lifetime?.isCurrent()
        && (!context?.serverId || selectActiveServerAccountScopeForServer(controller.lifetime.scope, context.serverId))
        && (!context?.runtimeAccountId || context.runtimeAccountId === controller.lifetime.scope.accountId)),
  );
}

export function registerShellColumnActionOwner(column: ShellColumn, read: () => ShellColumnActionOwner): () => void {
  columnOwners.set(column, read);
  notifyShellColumnActionOwnersChanged();
  return () => {
    if (columnOwners.get(column) !== read) return;
    columnOwners.delete(column);
    notifyShellColumnActionOwnersChanged();
  };
}

export function readShellColumnActionOwner(column: ShellColumn): ShellColumnActionOwner | null {
  return columnOwners.get(column)?.() ?? null;
}

function unavailable(errorCode: 'client_surface_unavailable' | 'client_control_unavailable') {
  return { ok: false, errorCode, error: errorCode };
}

type FileEditorLookupContext = Pick<ActionExecutorContext, 'serverId' | 'runtimeAccountId'>;

function selectFileEditorActionOwner(tabId: string | undefined, context?: FileEditorLookupContext): FileEditorActionOwner | null {
  const owners = [...fileEditorOwners].map(owner => owner.read()).filter(owner =>
    (!context?.serverId || areServerProfileIdentifiersEquivalent(owner.serverId, context.serverId))
    && (!context?.runtimeAccountId || owner.accountId === context.runtimeAccountId));
  const named = tabId ? owners.filter(owner => matchesFileActionAddress(owner, tabId)) : owners;
  // One file can be mounted twice. Two different files under one older pane id are ambiguous.
  if (tabId && new Set(named.map(owner => owner.tabId)).size > 1) return null;
  return named.filter(owner => owner.editing !== false).at(-1) ?? null;
}

function readFileEditorOperands(actionId: FileEditorMutationId, input: unknown) {
  const args = ScopeActionInputSchemas[actionId].parse(input);
  return { tabId: args.tabId, resolution: 'resolution' in args ? args.resolution : undefined };
}

function draftDigest(draft: string): string {
  return hashBinaryContent(new TextEncoder().encode(draft));
}

export function prepareFileEditorApproval(actionId: FileEditorMutationId, input: unknown, context: ActionExecutorContext) {
  const { tabId, resolution } = readFileEditorOperands(actionId, input);
  const owner = selectFileEditorActionOwner(tabId, context);
  if (!owner || !context.runtimeAccountId || !context.serverId) return unavailable('client_surface_unavailable');
  const snapshot = owner.review?.read(resolution);
  if (!snapshot) return unavailable('client_control_unavailable');
  const fileEditorReview: FileEditorApprovalReview = {
    path: snapshot.path, baseHash: snapshot.base.hash, draftDigest: draftDigest(snapshot.draft),
    ...(resolution ? { resolution } : {}),
  };
  return { actionArgs: { tabId: owner.tabId, ...(resolution ? { resolution } : {}) }, fileEditorReview };
}

function readMatchingFileEditorDraft(
  owner: FileEditorActionOwner | null,
  tabId: string | undefined,
  resolution: FileEditorResolution,
  review: FileEditorApprovalReview | undefined,
) {
  if (!review || !tabId || owner?.tabId !== tabId || review.resolution !== resolution) return null;
  const snapshot = owner.review?.read(resolution);
  return snapshot?.path === review.path && snapshot.base.hash === review.baseHash
    && draftDigest(snapshot.draft) === review.draftDigest ? snapshot : null;
}

export function readFileEditorApprovalDraft(
  actionId: FileEditorMutationId, input: unknown, context: FileEditorLookupContext, review: FileEditorApprovalReview | undefined,
) {
  const parsed = ScopeActionInputSchemas[actionId].safeParse(input);
  if (!parsed.success) return { mounted: false, snapshot: null, subscribe: undefined };
  const tabId = parsed.data.tabId;
  const resolution = 'resolution' in parsed.data ? parsed.data.resolution : undefined;
  const owner = selectFileEditorActionOwner(tabId, context);
  return { mounted: Boolean(owner?.review), snapshot: readMatchingFileEditorDraft(owner, tabId, resolution, review),
    subscribe: owner?.review?.subscribe };
}

function staleFileEditorApproval(): ActionExecuteFailure {
  return { ok: false, errorCode: 'approval_stale', error: 'approval_stale', effectAttempted: false };
}

function readSessionListOwner(input: ScopeActionInputById['session.list.view.get']): SessionListScopeActionController | null {
  const view = input.view ?? { kind: 'global' };
  const viewContext = view.kind === 'team' ? { kind: 'team' as const, team: { serverId: view.serverId, teamId: view.teamId } } : view;
  const context = resolveSessionListViewContextDefaults(viewContext, [], 'all');
  const storage = input.storage ?? (view.kind === 'sessionsLibrary'
    && sessionListOwners.has(sessionListOwnerKey('archived', context.contextKey)) ? 'archived' : 'active');
  const owner = sessionListOwners.get(sessionListOwnerKey(storage, context.contextKey));
  const controller = owner?.read();
  return controller?.viewContextKey === context.contextKey && controller.corpusStorage === storage
    && controller.retentionScopeKey === owner?.retentionScopeKey ? controller : null;
}

export async function invokeScopeAction(actionId: ScopeActionId, rawInput: unknown,
  context?: ActionExecutorContext,
  mountedOwner?: MountedScopeActionOwner): Promise<unknown> {
  // Persisted viewer intent belongs to the captured Account adapter, never a mounted view owner.
  if (actionId === 'file.view.preference.set') return unavailable('client_control_unavailable');
  if (actionId === 'settings.column.filter.get' || actionId === 'settings.column.filter.set' || actionId === 'settings.column.filter.clear') {
    const input = ScopeActionInputSchemas[actionId].parse(rawInput);
    const owners = [...settingsColumnFilterOwners].map(read => read()).filter(owner => owner !== null
      && owner.column === input.column && owner.presented && owner.lifetime.isCurrent()
      && areServerProfileIdentifiersEquivalent(owner.lifetime.scope.serverId, input.serverId)
      && owner.lifetime.scope.accountId === input.accountId
      && (!context?.serverId || areServerProfileIdentifiersEquivalent(owner.lifetime.scope.serverId, context.serverId))
      && (!context?.runtimeAccountId || owner.lifetime.scope.accountId === context.runtimeAccountId));
    // A hidden, retired or ambiguous surface cannot be picked by registration order.
    if (owners.length !== 1 || !owners[0]) return unavailable('client_surface_unavailable');
    const owner = owners[0];
    if (actionId === 'settings.column.filter.get') return {
      column: owner.column, serverId: owner.lifetime.scope.serverId, accountId: owner.lifetime.scope.accountId,
      filters: owner.filters, ...owner.result,
      ...(owner.searchQuery !== undefined ? { searchQuery: owner.searchQuery } : {}),
    };
    if (actionId === 'settings.column.filter.clear') {
      owner.clear();
      return { ok: true };
    }
    const next = ScopeActionInputSchemas['settings.column.filter.set'].parse(rawInput);
    // Refuse an unsupported query before changing any conditions.
    if (next.searchQuery !== undefined && !owner.setSearchQuery) return unavailable('client_control_unavailable');
    if (!owner.set(next.filters)) return unavailable('client_control_unavailable');
    if (next.searchQuery !== undefined) owner.setSearchQuery!(next.searchQuery);
    return { ok: true };
  }
  if (isFileEditorMutationActionId(actionId)) {
    const { tabId, resolution } = readFileEditorOperands(actionId, rawInput);
    const owner = selectFileEditorActionOwner(tabId, context);
    if (!owner) return unavailable('client_surface_unavailable');
    if (context?.approvedActionReplay) {
      const snapshot = context.serverId && context.runtimeAccountId
        ? readMatchingFileEditorDraft(owner, tabId, resolution, context.approvedActionReplay.fileEditorReview) : null;
      if (!snapshot || !owner.review) {
        owner.review?.refuseStale();
        return staleFileEditorApproval();
      }
      return owner.review.execute(snapshot, resolution);
    }
    const result = resolution ? await owner.resolve(resolution) : await owner.save();
    // Nothing was written: an approval of it must not read as done.
    return result.status === 'unavailable' ? unavailable('client_control_unavailable') : result;
  }
  if (actionId === FILE_VIEW_GET_ACTION_ID_V1 || actionId === FILE_VIEW_SET_ACTION_ID_V1) {
    const input = ScopeActionInputSchemas[actionId].parse(rawInput);
    const currentVoiceFile = actionId === FILE_VIEW_GET_ACTION_ID_V1 && context?.surface === 'voice';
    const owner = currentVoiceFile ? selectFileViewActionOwner(undefined, context)
      : mountedOwner?.kind === 'file.view' ? mountedOwner.read() : selectFileViewActionOwner(input.tabId, context);
    if (!owner) return unavailable('client_surface_unavailable');
    if ((!currentVoiceFile && input.tabId && !matchesFileActionAddress(owner, input.tabId))
      || (context?.serverId && !areServerProfileIdentifiersEquivalent(owner.serverId, context.serverId))
      || (context?.runtimeAccountId && owner.accountId !== context.runtimeAccountId)) return unavailable('client_surface_unavailable');
    if (actionId === FILE_VIEW_GET_ACTION_ID_V1) return { tabId: owner.tabId, mode: owner.mode, blame: owner.blame,
      ...(owner.changesScope ? { changesScope: owner.changesScope } : {}) };
    const { tabId: _tabId, ...patch } = ScopeActionInputSchemas['file.view.set'].parse(rawInput);
    if ((patch.mode !== undefined && !owner.availableModes.includes(patch.mode))
      || (patch.blame !== undefined && !owner.blameAvailable)
      || (patch.changesScope !== undefined && !owner.changesScopeAvailable)) return unavailable('client_control_unavailable');
    return await owner.set(patch) ? { ok: true } : unavailable('client_control_unavailable');
  }
  if (isWorkflowLibraryViewActionId(actionId)) {
    const controller = readWorkflowViewOwner('library', context);
    if (!controller) return unavailable('client_surface_unavailable');
    const { clientId: _clientId, ...patch } = ScopeActionInputSchemas[actionId].parse(rawInput);
    if (actionId === WORKFLOW_LIBRARY_VIEW_ACTION_IDS.get) return {
      view: controller.view, filters: controller.filters, searchQuery: controller.searchQuery,
      offeredViews: controller.offeredViews, visibleKeys: controller.visibleKeys,
      coverage: controller.filterResult.coverage,
      selectedSpaceId: controller.selectedSpaceId,
    };
    const accepted = actionId === WORKFLOW_LIBRARY_VIEW_ACTION_IDS.reset ? controller.reset() : controller.update(patch);
    return accepted ? { ok: true } : unavailable('client_control_unavailable');
  }
  if (isWorkflowRunViewActionId(actionId)) {
    const controller = readWorkflowViewOwner('run', context);
    if (!controller) return unavailable('client_surface_unavailable');
    const { clientId: _clientId, ...patch } = ScopeActionInputSchemas[actionId].parse(rawInput);
    if (actionId === WORKFLOW_RUN_VIEW_ACTION_IDS.get) return {
      filters: controller.filters, searchQuery: controller.searchQuery, visibleKeys: Array.from(controller.visibleKeys),
      coverage: controller.filterResult.coverage, selectedSpaceId: controller.selectedSpaceId,
    };
    const accepted = actionId === WORKFLOW_RUN_VIEW_ACTION_IDS.reset ? controller.reset() : controller.update(patch);
    return accepted ? { ok: true } : unavailable('client_control_unavailable');
  }
  if (actionId === 'discussion.list.view.get' || actionId === 'discussion.list.view.set' || actionId === 'discussion.list.view.reset') {
    const input = ScopeActionInputSchemas[actionId].parse(rawInput);
    const owners = [...discussionListOwners].map(read => read()).filter(owner => owner.focused && owner.lifetime.isCurrent()
      && areServerProfileIdentifiersEquivalent(owner.lifetime.scope.serverId, input.serverId)
      && owner.lifetime.scope.accountId === input.accountId
      && (!context?.serverId || areServerProfileIdentifiersEquivalent(owner.lifetime.scope.serverId, context.serverId))
      && (!context?.runtimeAccountId || owner.lifetime.scope.accountId === context.runtimeAccountId));
    if (owners.length !== 1) return unavailable('client_surface_unavailable');
    const controller = owners[0]!;
    if (actionId === 'discussion.list.view.get') return {
      serverId: controller.lifetime.scope.serverId,
      accountId: controller.lifetime.scope.accountId,
      filters: controller.filters, searchQuery: controller.searchQuery, selectedSpaceId: controller.selectedSpaceId, coverage: controller.coverage,
    };
    const accepted = actionId === 'discussion.list.view.reset' ? controller.reset()
      : controller.update(ScopeActionInputSchemas['discussion.list.view.set'].parse(rawInput));
    return accepted ? { ok: true } : unavailable('client_control_unavailable');
  }
  if (actionId === 'shell.column.get' || actionId === 'shell.column.set') {
    const input = ScopeActionInputSchemas[actionId].parse(rawInput);
    const columnId = input.column ?? 'navigation';
    const column = mountedOwner?.kind === 'shell.column'
      ? mountedOwner.column === columnId ? mountedOwner.read() : null
      : mountedOwner?.kind === 'shell.columns' && mountedOwner.columns[columnId]
        ? mountedOwner.columns[columnId]!()
        : readShellColumnActionOwner(columnId);
    if (!column) return unavailable('client_surface_unavailable');
    if (actionId === 'shell.column.get') return { present: column.present, visible: column.visible, available: column.available,
      ...(column.tabs ? { tabs: column.tabs } : {}), ...(column.activeTab === undefined ? {} : { activeTab: column.activeTab }),
      ...(column.label === undefined ? {} : { label: column.label }), ...(column.items === undefined ? {} : { items: column.items }) };
    const update = ScopeActionInputSchemas['shell.column.set'].parse(rawInput);
    if (!column.present || !column.available) return unavailable('client_control_unavailable');
    if (update.tab !== undefined) {
      if (!column.selectTab || !column.tabs?.includes(update.tab)
        || column.items?.some(item => item.id === update.tab && !item.available)) return unavailable('client_control_unavailable');
      // Main-page selection is route state: reselecting the active page would clear its nested params.
      // Side companion selection remains an effect because repeated selection may toggle that pane.
      if (columnId !== 'main' || column.activeTab !== update.tab) column.selectTab(update.tab);
      else if (column.visible !== update.visible) {
        if (column.toggleAvailable === false) return unavailable('client_control_unavailable');
        column.setVisible(update.visible);
      }
    } else {
      // The palette and this Action read one owner fact: a column that is not a panel here is never "ok".
      if (column.toggleAvailable === false) return unavailable('client_control_unavailable');
      column.setVisible(update.visible);
    }
    return { ok: true };
  }
  const input = ScopeActionInputSchemas[actionId].parse(rawInput);
  const controller = readSessionListOwner(input);
  const library = controller?.library;
  const scope = library ? library.lifetime?.isCurrent() ? library.lifetime.scope : null : controller?.spaceSettingsScope;
  if (!controller || !scope
    || (context?.serverId && !areServerProfileIdentifiersEquivalent(scope.serverId, context.serverId))
    || (context?.runtimeAccountId && scope.accountId !== context.runtimeAccountId)) {
    return unavailable('client_surface_unavailable');
  }
  if (actionId === 'session.list.view.get') return {
    view: controller.viewContext.kind === 'team' ? { kind: 'team', ...controller.viewContext.team } : { kind: controller.viewContext.kind },
    storage: controller.corpusStorage,
    ...(library ? { tab: library.tab, operations: [
      ...(library.continue ? ['continue' as const] : []),
      ...(library.retry ? ['retry' as const] : []),
    ] } : {}),
    filters: controller.filters,
    selectedSpaceId: controller.selectedSpaceId,
    coverage: controller.coverage,
    includeInactive: controller.includeInactive,
    queryEnabled: controller.queryEnabled,
    followingAvailable: controller.followingAvailable,
    sourceAvailable: controller.sourceAvailable,
    homes: controller.homeOptions,
  };
  if (!library && !controller.spacesReady) return unavailable('client_control_unavailable');
  if (actionId === 'session.list.view.reset') {
    controller.resetFilters();
    return { ok: true };
  }
  const update = ScopeActionInputSchemas['session.list.view.set'].parse(rawInput);
  if (update.operation !== undefined) {
    const operation = library?.[update.operation];
    if (!operation || update.tab !== undefined || update.filters !== undefined || update.spaceId !== undefined) return unavailable('client_control_unavailable');
    const failure = await operation();
    if (!failure) return { ok: true };
    const errorCode = failure.code ?? failure.reason;
    return { ok: false, errorCode, error: errorCode };
  }
  if (update.spaceId !== undefined) {
    if (update.tab !== undefined || update.filters !== undefined || !controller.selectSpace?.(update.spaceId)) {
      return unavailable('client_control_unavailable');
    }
    return { ok: true };
  }
  if (update.tab !== undefined && !library) return unavailable('client_control_unavailable');
  const target = library && update.tab !== undefined ? library.filtersForTab(update.tab) : controller;
  const patch = update.filters ?? {};
  // Admit the changed selections, not an unrelated opaque saved condition retained by this draft.
  const { searchQuery: _searchQuery, ...selections } = patch;
  if (getSessionListFilterUnsupportedFieldsV1(normalizeSessionListFilterV1(selections), 'list').length > 0) {
    return unavailable('client_control_unavailable');
  }
  const requestedHomes = patch.homeServerIds === undefined ? undefined : normalizeSessionListFilterHomeIds(patch.homeServerIds);
  const scopeAvailability = resolveSessionListFilterScopeAvailability(target);
  if ((patch.scope !== undefined && !scopeAvailability[patch.scope])
    || (patch.attention !== undefined && !target.queryEnabled)
    || (patch.audiences !== undefined && !target.queryEnabled)
    || (patch.source !== undefined && !target.sourceAvailable)
    || (patch.includeInactive !== undefined && (target.corpusStorage === 'archived' || library !== undefined))
    || (patch.show !== undefined && library !== undefined)
    || (requestedHomes?.some((id) => !target.homeOptions.some((home) => home.serverId === id)))
    || (target.fixedHomeServerIds && requestedHomes !== undefined
      && (requestedHomes.some((id) => !target.fixedHomeServerIds?.has(id))
        || [...target.fixedHomeServerIds].some((id) => !requestedHomes.includes(id))))) {
    return unavailable('client_control_unavailable');
  }
  if (Object.keys(patch).length > 0) target.updateFilters((current) => ({ ...current, ...patch }));
  if (update.tab !== undefined) library?.selectTab(update.tab);
  return { ok: true };
}
