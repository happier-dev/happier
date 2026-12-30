import { OpenProjectInputV1Schema, suggestProjectOpenCloneDestinationV1, type OpenProjectInputV1 } from '@happier-dev/protocol/projects/openProjectV1';
import { readWorkspacePathSpellingV1 } from '@happier-dev/protocol/workspaces/workspacePathSpellingV1';
import { OpenProjectDraftSelectionV1Schema, type OpenProjectDraftSelectionV1 } from '@happier-dev/protocol/projects/openProjectDraftV1';
import { normalizeProjectSourceSubdirV1, type ProjectSourceV1, type ProjectSourceRepositorySelectorV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { isManagedWorkspaceRefV2, type WorkspaceAddressV2, type WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { findWorkspaceProjectCandidatesV1, resolveWorkspacePathBasenameV1, workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { readScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import type { ScmRepositoryDiscoverMatch, ScmRepositoryDiscoverRequest } from '@happier-dev/protocol/scm/repositoryDiscovery';
import { createWorkspaceContentPolicyForTransfer } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { buildSessionHandoffWorkspaceAction, defaultProjectWorkspaceContentSelection } from '@/sync/domains/sessionHandoff/sessionHandoffDefaults';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { resolveWorkspaceRefByAddress, resolveWorkspaceRefById } from '@/sync/domains/workspaces/workspaceRefs';

import { isAtRoot } from '@/utils/path/browseSegments';
import { resolveAbsolutePath } from '@/utils/path/pathUtils';

export type ProjectOpenSubject =
  | Readonly<{ kind: 'source'; source: Pick<ProjectSourceV1, 'id' | 'revision' | 'repository' | 'defaultRef' | 'subdir'> & Partial<Pick<ProjectSourceV1, 'name'>> }>
  | Readonly<{ kind: 'repository'; selector: ProjectSourceRepositorySelectorV1 }>
  | Readonly<{ kind: 'folder'; path: string }>
  | Readonly<{ kind: 'workspace'; workspace: WorkspaceAddressV2 }>;
export type ProjectOpenUse = 'existing' | 'worktree' | 'clone' | 'copy';
export type ProjectOpenChoiceState = Readonly<{
  serverId: string;
  machineId: string | null;
  machineHomeDir: string | null;
  subject: ProjectOpenSubject | null;
  ref: string | null;
  subdir?: string | null;
  /** Unresolved header directory intent is retained text, never a chosen Source. */
  folderPath?: string;
  use: ProjectOpenUse | null;
  /** The canonical activation union remains authoritative for undisplayed choices. */
  materialization?: OpenProjectDraftSelectionV1['materialization'];
  branch: string;
  destination: string;
  /** An explicit checkout choice, never a shortest-path or repository-identity guess. */
  checkoutId?: string | null;
  checkoutAddress?: WorkspaceAddressV2 | null;
  checkouts: readonly WorkspaceRefV1[];
}>;
export type ProjectOpenUseOption = Readonly<{
  use: ProjectOpenUse;
  from: WorkspaceRefV1 | null;
  /** Multiple candidates require an explicit exact checkout selection. */
  candidates: readonly WorkspaceRefV1[];
}>;

/** Construct only an explicit Find request; rendering choices performs no filesystem work. */
export function buildProjectOpenCloneDiscoveryRequest(input: Readonly<{
  folderPath: string;
  sources: readonly Pick<ProjectSourceV1, 'repository'>[];
}>): ScmRepositoryDiscoverRequest {
  const repositories = input.sources.flatMap(source => {
    if (!source.repository) return [];
    const identity = readScmHostingRepositoryIdentity({ ...source.repository.provider,
      nameWithOwner: source.repository.repository.nameWithOwner });
    return identity ? [identity] : [];
  });
  return { cwd: input.folderPath, repositories };
}

/** A discovered path is a Folder attach choice until the existing Open owner registers it. */
export function selectProjectOpenDiscoveredClone(
  state: ProjectOpenChoiceState,
  clone: ScmRepositoryDiscoverMatch,
): ProjectOpenChoiceState {
  return { ...state, subject: { kind: 'folder', path: clone.rootPath }, folderPath: clone.rootPath,
    use: 'existing', checkoutId: null, checkoutAddress: null, materialization: { kind: 'attach' } };
}

export { projectCheckoutParentPath } from '@happier-dev/protocol/projects/openProjectV1';

export function suggestProjectOpenDestination(
  state: Pick<ProjectOpenChoiceState, 'machineId' | 'machineHomeDir' | 'subject' | 'checkouts'>,
  occupiedPaths?: readonly string[],
): string {
  if (!state.subject || !state.machineHomeDir) return '';
  const name = state.subject.kind === 'source'
    ? state.subject.source.repository?.repository.nameWithOwner.split('/').pop()
    : state.subject.kind === 'repository' ? state.subject.selector.repository.nameWithOwner.split('/').pop()
    : state.subject.kind === 'workspace'
      ? resolveWorkspacePathBasenameV1(state.subject.workspace.rootPath) : null;
  if (!name) return '';
  const clone = suggestProjectOpenCloneDestinationV1({
    machineId: state.machineId, homeDir: state.machineHomeDir, name, checkouts: state.checkouts, occupiedPaths,
  });
  return `${clone.destinationParentPath}/${clone.destinationDirectoryName}`;
}

export function resolveProjectOpenUseOptions(state: ProjectOpenChoiceState): readonly ProjectOpenUseOption[] {
  if (!state.subject || !state.machineId) return [];
  if (state.subject.kind === 'source' && !state.subject.source.repository) return [];
  if (state.subject.kind === 'folder') return [
    { use: 'existing', from: null, candidates: [] },
    // A canonical SCM entrance may carry an explicitly chosen worktree intent.
    ...(state.use === 'worktree' ? [{ use: 'worktree' as const, from: null, candidates: [] }] : []),
  ];
  if (state.subject.kind === 'repository') return [{ use: 'clone', from: null, candidates: [] }];
  const subject = state.subject;
  const home = resolveServerProfileScopeIdForIdentifier(state.serverId);
  let candidates: readonly WorkspaceRefV1[];
  if (subject.kind === 'workspace') {
    const result = resolveWorkspaceRefByAddress(state.checkouts, subject.workspace);
    candidates = result.kind === 'resolved' && resolveServerProfileScopeIdForIdentifier(result.ref.serverId) === home
      ? [result.ref] : result.kind === 'ambiguous'
        ? result.candidates.filter(ref => resolveServerProfileScopeIdForIdentifier(ref.serverId) === home) : [];
  } else {
    // Provenance and resolved repository identity offer candidates, never a new accepted anchor.
    const selector = subject.source.repository;
    const repositoryIdentity = selector ? readScmHostingRepositoryIdentity({ ...selector.provider,
      nameWithOwner: selector.repository.nameWithOwner }) : null;
    candidates = findWorkspaceProjectCandidatesV1(state.checkouts, { serverId: home,
      source: { sourceId: subject.source.id, revision: subject.source.revision },
      ...(repositoryIdentity ? { repositoryIdentity } : {}),
    }, { normalizeServerId: resolveServerProfileScopeIdForIdentifier });
  }
  const option = (use: ProjectOpenUse, refs: readonly WorkspaceRefV1[]): ProjectOpenUseOption => {
    const selected = state.checkoutAddress && state.checkoutAddress.workspaceId === state.checkoutId
      ? resolveWorkspaceRefByAddress(refs, state.checkoutAddress)
      : state.checkoutId ? resolveWorkspaceRefById(refs, state.checkoutId, state.serverId) : null;
    return { use, candidates: refs, from: selected?.kind === 'resolved' ? selected.ref
      : !state.checkoutId && refs.length === 1 ? refs[0]! : null };
  };
  const here = candidates.filter(ref => ref.machineId === state.machineId);
  const elsewhere = candidates.filter(ref => ref.machineId !== state.machineId);
  return [
    ...(here.length ? [option('existing', here), option('worktree', here)] : []),
    ...(subject.kind === 'source' ? [{ use: 'clone' as const, from: null, candidates: [] }] : []),
    ...(elsewhere.length ? [option('copy', elsewhere)] : []),
  ];
}

/**
 * The way to open a form starts on when the person has not chosen one yet (lab p-open OPEN preselects):
 * the existing checkout on the chosen Machine, else the first reachable way. Exactly one candidate checkout
 * is named; several are the person's choice (plans 10 ID-1, 11 OPEN-4) — the row asks and Open waits, and
 * nothing is guessed. A choice the person made is kept, so this returns only what to fill in.
 */
export function resolveProjectOpenDefaults(state: ProjectOpenChoiceState): Partial<Pick<ProjectOpenChoiceState, 'use' | 'checkoutId' | 'checkoutAddress'>> {
  const options = resolveProjectOpenUseOptions(state);
  if (options.length === 0) return {};
  const kept = state.use !== null && options.some(option => option.use === state.use);
  const use = kept ? state.use! : (options.find(option => option.use === 'existing') ?? options[0]!).use;
  const patch: Partial<Pick<ProjectOpenChoiceState, 'use' | 'checkoutId' | 'checkoutAddress'>> = kept ? {} : { use };
  const option = options.find(candidate => candidate.use === use);
  // Capture the sole shown checkout, including an implicit selection, so the draft can execute it.
  if ((use === 'existing' || use === 'worktree' || use === 'copy') && option && option.candidates.length === 1
    && (!option.from || !state.checkoutId)) {
    return { ...patch, checkoutId: option.candidates[0]!.id,
      checkoutAddress: workspaceAddressFromRefV2(option.candidates[0]!) };
  }
  return patch;
}

function splitDestination(path: string, machineHomeDir?: string | null): { parent: string; name: string } | null {
  const trimmed = resolveAbsolutePath(path.trim(), machineHomeDir ?? undefined).replace(/[\\/]+$/u, '');
  const at = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  if (at < 0 || at === trimmed.length - 1) return null;
  const throughSeparator = trimmed.slice(0, at + 1);
  const parent = at === 0 || (at === 2 && isAtRoot(throughSeparator)) ? throughSeparator : trimmed.slice(0, at);
  return { parent, name: trimmed.slice(at + 1) };
}

/** Retain every unfinished choice. Building this document executes nothing. */
export function buildProjectOpenDraft(state: ProjectOpenChoiceState): OpenProjectDraftSelectionV1 {
  const subject = state.subject;
  const option = resolveProjectOpenUseOptions(state).find(candidate => candidate.use === state.use);
  const chosen = option?.from;
  const exact = subject?.kind === 'source' && state.use === 'copy'
    ? chosen ? workspaceAddressFromRefV2(chosen) : undefined
    : chosen && (subject?.kind === 'workspace' || state.checkoutId === chosen.id)
      ? workspaceAddressFromRefV2(chosen)
      : subject?.kind === 'workspace' ? subject.workspace
        : state.checkoutAddress?.workspaceId === state.checkoutId ? state.checkoutAddress : undefined;
  const source = subject?.kind === 'source' && subject.source.repository ? {
    kind: 'source' as const, id: subject.source.id, revision: subject.source.revision, selector: subject.source.repository,
    ...(subject.source.defaultRef ? { defaultRef: subject.source.defaultRef } : {}),
    ...(subject.source.subdir ? { subdir: subject.source.subdir } : {}),
  } : subject?.kind === 'repository' ? { kind: 'repository' as const, selector: subject.selector }
    : subject?.kind === 'workspace' ? { kind: 'workspace' as const, workspaceId: subject.workspace.workspaceId }
    : subject?.kind === 'folder' ? { kind: 'folder' as const, path:
      OpenProjectInputV1Schema.shape.source.def.options[1].shape.path.safeParse(subject.path).success ? subject.path : '' } : undefined;
  let materialization: OpenProjectDraftSelectionV1['materialization'];
  switch (state.use) {
    case 'existing': materialization = state.materialization?.kind === 'attach' ? state.materialization : { kind: 'attach' }; break;
    case 'worktree': {
      const retained = state.materialization?.kind === 'worktree' ? state.materialization : null;
      const candidate = { ...retained, kind: 'worktree' as const, checkout: {
        ...(retained?.checkout ?? { kind: 'git_worktree' as const, branchMode: 'new' as const }),
        displayName: state.branch.trim(), baseRef: state.ref?.trim() || null } };
      const parsed = OpenProjectDraftSelectionV1Schema.shape.materialization.safeParse(candidate);
      materialization = parsed.success ? candidate : { ...candidate, checkout: {
        ...candidate.checkout, displayName: '', baseRef: null } };
      break;
    }
    case 'clone': {
      const destination = splitDestination(state.destination, state.machineHomeDir);
      const candidate = { kind: 'clone' as const, destinationParentPath: destination?.parent ?? '',
        destinationDirectoryName: destination?.name ?? '' };
      const parsed = OpenProjectDraftSelectionV1Schema.shape.materialization.safeParse(candidate);
      materialization = parsed.success ? candidate : { kind: 'clone', destinationParentPath: '', destinationDirectoryName: '' };
      break;
    }
    case 'copy': {
      const workspaceAction = state.materialization?.kind === 'sync' ? state.materialization.workspaceAction
        : buildSessionHandoffWorkspaceAction({ workspaceSyncMode: 'copy_once',
          contentSelection: defaultProjectWorkspaceContentSelection(Boolean(option?.from?.repositoryIdentity
            || subject?.kind === 'source' && subject.source.repository || subject?.kind === 'repository')),
          includeIgnoredMode: 'exclude', ignoredIncludeGlobs: [] });
      // Copy is an explicit Sync operation, never the handoff helper's no-copy arm.
      if (!workspaceAction || workspaceAction.kind === 'none') throw new Error('project_open_copy_action_unavailable');
      const candidate = { kind: 'sync' as const, targetPath: readWorkspacePathSpellingV1(state.destination) ?? '',
        workspaceAction };
      const parsed = OpenProjectDraftSelectionV1Schema.shape.materialization.safeParse(candidate);
      materialization = parsed.success ? candidate : { ...candidate, targetPath: '' };
      break;
    }
  }
  const subdir = state.subdir?.trim();
  const parsedSubdir = OpenProjectInputV1Schema.shape.subdir.safeParse(subdir || undefined);
  const parsedRef = OpenProjectInputV1Schema.shape.ref.safeParse(state.ref?.trim() || undefined);
  return {
    serverId: state.serverId, ...(state.machineId ? { machineId: state.machineId } : {}),
    ...(source ? { source } : {}), ...(parsedRef.success && parsedRef.data ? { ref: parsedRef.data } : {}),
    ...(materialization ? { materialization } : {}),
    ...(parsedSubdir.success && parsedSubdir.data ? { subdir: parsedSubdir.data } : {}),
    editing: { branch: state.branch, destination: state.destination,
      ...(state.ref !== null ? { ref: state.ref } : {}),
      ...(state.subdir != null ? { subdir: state.subdir } : {}), ...(exact ? { checkout: exact } : {}),
      ...(subject?.kind === 'folder' ? { folderPath: subject.path }
        : state.folderPath !== undefined ? { folderPath: state.folderPath } : {}) },
  };
}

/** Project retained editing choices to a strict executable Open request. */
export function buildProjectOpenInput(selection: OpenProjectDraftSelectionV1, checkouts: readonly WorkspaceRefV1[], machineHomeDir?: string | null): OpenProjectInputV1 | null {
  const { editing, ...input } = selection;
  const needsCheckout = selection.source?.kind === 'workspace'
    || selection.source?.kind === 'source' && selection.materialization?.kind !== 'clone'
      && selection.source.checkoutPath === undefined;
  const capturedCheckout = selection.source?.kind === 'source' || selection.source?.kind === 'workspace'
    ? selection.source.checkout : undefined;
  const selectedCheckout = selection.materialization?.kind === 'clone' && selection.source?.kind === 'source'
    ? undefined : editing?.checkout ?? capturedCheckout;
  if (needsCheckout && !selectedCheckout) return null;
  let checkout: WorkspaceAddressV2 | undefined;
  if (selectedCheckout) {
    const resolved = resolveWorkspaceRefByAddress(checkouts, selectedCheckout);
    if (resolved.kind !== 'resolved') return null;
    checkout = { ...selectedCheckout, serverId: resolveServerProfileScopeIdForIdentifier(resolved.ref.serverId) };
  }
  if (checkout && (resolveServerProfileScopeIdForIdentifier(checkout.serverId)
    !== resolveServerProfileScopeIdForIdentifier(selection.serverId)
    || (selection.materialization?.kind !== 'sync'
      && (isManagedWorkspaceRefV2(checkout) || checkout.machineId !== selection.machineId)))) return null;
  let materialization = input.materialization;
  // Retained raw text is the displayed editing authority, not an older normalized sibling.
  if (materialization?.kind === 'clone' && editing?.destination !== undefined) {
    const destination = splitDestination(editing.destination, machineHomeDir);
    if (!destination) return null;
    materialization = { ...materialization, destinationParentPath: destination.parent, destinationDirectoryName: destination.name };
  } else if (materialization?.kind === 'worktree' && editing?.branch !== undefined) {
    materialization = { ...materialization, checkout: { ...materialization.checkout, displayName: editing.branch.trim(),
      ...(editing.ref !== undefined ? { baseRef: editing.ref.trim() || null } : {}) } };
  } else if (materialization?.kind === 'sync' && editing?.destination !== undefined) {
    materialization = { ...materialization, targetPath: readWorkspacePathSpellingV1(editing.destination) ?? '' };
  }
  const capturedSource = selection.source?.kind === 'source' ? {
    kind: 'source' as const, id: selection.source.id, revision: selection.source.revision,
    selector: selection.source.selector,
    ...(selection.source.defaultRef ? { defaultRef: selection.source.defaultRef } : {}),
    ...(selection.source.subdir ? { subdir: selection.source.subdir } : {}),
    ...(checkout ? { checkout } : {}),
    ...(selection.source.checkoutPath !== undefined ? { checkoutPath: selection.source.checkoutPath } : {}),
  } : undefined;
  const parsed = OpenProjectInputV1Schema.safeParse({ ...input,
    serverId: resolveServerProfileScopeIdForIdentifier(selection.serverId),
    materialization,
    ...(editing?.ref !== undefined ? { ref: editing.ref.trim() || undefined } : {}),
    ...(editing?.subdir !== undefined ? { subdir: editing.subdir.trim() || undefined } : {}),
    ...(input.source?.kind === 'folder' && editing?.folderPath !== undefined
      ? { source: { ...input.source, path: editing.folderPath } } : {}),
    ...(selection.source?.kind === 'workspace' ? { source: { ...selection.source, checkout } } : {}),
    ...(capturedSource ? { source: capturedSource } : {}) });
  if (!parsed.success) return null;
  // A cleared field means "not set": no key at all, because the attempt is retained as strict JSON.
  const { ref, subdir, ...request } = parsed.data;
  const ready = request.materialization;
  if (ready.kind === 'sync' && 'contentPolicy' in ready.workspaceAction) {
    return { ...request, ...(ref ? { ref } : {}), ...(subdir ? { subdir } : {}),
      materialization: { ...ready, workspaceAction: { ...ready.workspaceAction,
        contentPolicy: createWorkspaceContentPolicyForTransfer(ready.workspaceAction.contentPolicy) } } };
  }
  return { ...request, ...(ref ? { ref } : {}), ...(subdir ? { subdir } : {}) };
}

/** Hydration uses captured values, not refreshed mutable Source catalog defaults. */
export function projectOpenChoiceStateFromDraft(
  selection: OpenProjectDraftSelectionV1,
  checkouts: readonly WorkspaceRefV1[],
  machineHomeDir: string | null,
): ProjectOpenChoiceState {
  const source = selection.source;
  const editing = selection.editing;
  const checkout = editing?.checkout ?? (source?.kind === 'source' || source?.kind === 'workspace' ? source.checkout : undefined);
  let subject: ProjectOpenSubject | null = null;
  if (source?.kind === 'source') subject = { kind: 'source', source: {
    id: source.id, revision: source.revision, repository: source.selector,
    ...(source.defaultRef ? { defaultRef: source.defaultRef } : {}), subdir: normalizeProjectSourceSubdirV1(source.subdir),
  } };
  else if (source?.kind === 'folder') subject = { kind: 'folder', path: editing?.folderPath ?? source.path };
  else if (source?.kind === 'repository') subject = { kind: 'repository', selector: source.selector };
  else if (source?.kind === 'workspace') {
    const resolved = checkout ? resolveWorkspaceRefByAddress(checkouts, checkout)
      : resolveWorkspaceRefById(checkouts, source.workspaceId, selection.serverId);
    if (resolved.kind === 'resolved') subject = { kind: 'workspace', workspace: workspaceAddressFromRefV2(resolved.ref) };
    else if (checkout) subject = { kind: 'workspace', workspace: checkout };
  }
  const materialization = selection.materialization;
  return { serverId: selection.serverId, machineId: selection.machineId || null, machineHomeDir, subject,
    checkouts, checkoutId: checkout?.workspaceId ?? null, checkoutAddress: checkout ?? null,
    ref: editing?.ref ?? selection.ref ?? (materialization?.kind === 'worktree' ? materialization.checkout.baseRef : null),
    subdir: editing?.subdir ?? selection.subdir ?? null,
    materialization,
    folderPath: editing?.folderPath,
    use: !materialization ? null : materialization.kind === 'attach' ? 'existing' : materialization.kind === 'sync' ? 'copy' : materialization.kind,
    branch: editing?.branch ?? (materialization?.kind === 'worktree' ? materialization.checkout.displayName : ''),
    destination: editing?.destination ?? (materialization?.kind === 'clone'
      // A clone with no folder yet has none; joining two empty parts would read as the root "/".
      ? [materialization.destinationParentPath, materialization.destinationDirectoryName].every(part => part === '') ? ''
        : `${materialization.destinationParentPath}/${materialization.destinationDirectoryName}`
      : materialization?.kind === 'sync' ? materialization.targetPath : ''),
  };
}
