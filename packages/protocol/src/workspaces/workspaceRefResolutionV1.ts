import { z } from '../zodRuntimePolicy.js';
import { isPosixAbsoluteWorkspacePathV1, readWorkspacePathSpellingV1 } from './workspacePathSpellingV1.js';
export { readWorkspacePathSpellingV1 } from './workspacePathSpellingV1.js';
import type { MachineWorkspaceRefV1, ManagedWorkspaceLocatorV2, ManagedWorkspaceRefV2, ProjectKeyV1, QualifiedProjectKeyV1, WorkspaceAddressV1, WorkspaceAddressV2, WorkspaceProjectFactsV1, WorkspaceRefV1 } from './workspaceRefV1.js';
import { isManagedWorkspaceRefV2 } from './workspaceRefV1.js';
import { normalizeScmHostingRepositoryIdentity, sameScmHostingRepositoryIdentity } from '../scm/hostingRepositoryIdentity.js';
import { resolveSessionWorkspaceRootForMachine } from '../sessions/metadata/sessionWorkspaceLocationV1.js';
import { readSessionDirectoryKind } from '../sessions/metadata/sessionDirectoryV1.js';

export type WorkspaceRefResolutionV1<T extends WorkspaceRefV1 = WorkspaceRefV1> =
  | Readonly<{ kind: 'resolved'; ref: T }>
  | Readonly<{ kind: 'missing' }>
  | Readonly<{ kind: 'ambiguous'; candidates: readonly T[] }>
  | Readonly<{ kind: 'invalid'; reason: string }>;

export type WorkspaceRefResolutionContextV1 = Readonly<{
  normalizeServerId?: (serverId: string) => string;
  normalizeRootPath?: (rootPath: string, ref?: WorkspaceRefV1) => string | null;
  rootsEqual?: (left: string, right: string) => boolean;
  /** Accepted non-content Session row projection, independent of private metadata/ref availability. */
  projectKey?: string | null;
  /** Supplied refs are a complete admitted census unless explicitly marked incomplete. */
  censusComplete?: boolean;
  /** Collection-owned index over this same admitted census; never a second identity decision. */
  sessionProjectKeyResolver?: (metadata: unknown, serverId: string, projectKey?: string | null) => SessionProjectKeyResolutionV1;
}>;

/** Existing checkout display semantics, shared by clients and native Project labels. */
export function resolveWorkspacePathBasenameV1(path: string): string | null {
  const posix = isPosixAbsoluteWorkspacePathV1(path);
  const normalized = path.replace(posix ? /\/+$/u : /[\\/]+$/u, '');
  const segments = normalized.split(posix ? '/' : /[\\/]/u);
  const terminalSegment = segments.at(-1) ?? '';
  return terminalSegment.length > 0 ? terminalSegment : null;
}

/** The Project display baseline is the oldest accepted checkout, then the lowest id. */
export function isEarlierProjectBaselineRefV1(candidate: WorkspaceRefV1, current: WorkspaceRefV1): boolean {
  return candidate.createdAtMs < current.createdAtMs
    || candidate.createdAtMs === current.createdAtMs && candidate.id.localeCompare(current.id) < 0;
}

type ProjectDisplayTitleFactsV1 = Readonly<{
  title: string | null;
  machineId?: string;
  machineName?: string;
  rootPath?: string | null;
}>;

// Compact titles must agree across hosts even when the system locales differ.
function compareProjectTitleKeys(left: string, right: string): number {
  return left === right ? 0 : left < right ? -1 : 1;
}

/**
 * Qualify only colliding Project titles using the baseline Machine and checkout.
 * Compact lists prefer a short checkout place when it distinguishes the Projects, and
 * also resolve collisions between generated titles and other final readings.
 */
export function qualifyCollidingProjectTitlesV1(
  facts: ReadonlyMap<string, ProjectDisplayTitleFactsV1>,
  options?: Readonly<{ compact?: boolean }>,
): ReadonlyMap<string, string | null> {
  return resolveQualifiedProjectTitlesV1(facts, options).titles;
}

/** A Machine qualifier carries the baseline identity selected by the title owner. */
export function resolveQualifiedProjectTitlesV1(
  facts: ReadonlyMap<string, ProjectDisplayTitleFactsV1>,
  { compact = false }: Readonly<{ compact?: boolean }> = {},
): Readonly<{ titles: ReadonlyMap<string, string | null>; qualifiedMachineIds: ReadonlyMap<string, string> }> {
  const titles = new Map<string, string | null>();
  const qualifiedMachineIds = new Map<string, string>();
  const byTitle = new Map<string, string[]>();
  for (const [key, { title }] of facts) {
    titles.set(key, title);
    if (!title) continue;
    const matches = byTitle.get(title);
    if (matches) matches.push(key);
    else byTitle.set(title, [key]);
  }

  let qualified = false;
  const compareKeys = compact ? compareProjectTitleKeys : (left: string, right: string) => left.localeCompare(right);
  for (const [title, keys] of byTitle) {
    if (keys.length < 2) continue;
    qualified = true;
    const counts = new Map<string, number>();
    const shortPlaceCounts = new Map<string, number>();
    const candidates = keys.map(key => {
      const { machineName: machine, machineId, rootPath } = facts.get(key)!;
      const path = compact ? rootPath?.replace(/[\\/]+$/, '') ?? '' : rootPath;
      const details = [machine, path, machine && path ? `${machine} · ${path}` : undefined];
      for (const detail of new Set(details)) if (detail) counts.set(detail, (counts.get(detail) ?? 0) + 1);
      const root = compact ? path ?? '' : '';
      const parentEnd = Math.max(root.lastIndexOf('/'), root.lastIndexOf('\\'));
      const parent = parentEnd > 0 ? resolveWorkspacePathBasenameV1(root.slice(0, parentEnd)) : null;
      // A numeric parent alone looks like an ordinal. Keep its checkout segment so it reads as a place.
      const shortPlace = parent && /^\d+$/.test(parent.trim()) ? `${parent}/${root.slice(parentEnd + 1)}` : parent;
      if (shortPlace) shortPlaceCounts.set(shortPlace, (shortPlaceCounts.get(shortPlace) ?? 0) + 1);
      return { key, details, shortPlace, machineId };
    });
    // If human facts coincide, assign a stable ordinal without printing the Project identities.
    candidates.sort((left, right) => compareKeys(left.key, right.key));
    for (const [index, { key, details, shortPlace, machineId }] of candidates.entries()) {
      const [machine, path, machinePath] = details;
      const uniqueShortPlace = shortPlace && shortPlaceCounts.get(shortPlace) === 1 && !counts.has(shortPlace);
      const qualifier = machine && counts.get(machine) === 1 ? { text: machine, machineId }
        : uniqueShortPlace ? { text: shortPlace }
        : path && counts.get(path) === 1 ? { text: path }
        : machinePath && counts.get(machinePath) === 1 ? { text: machinePath, machineId }
        : { text: String(index + 1) };
      titles.set(key, `${title} · ${qualifier.text}`);
      if (qualifier.machineId) qualifiedMachineIds.set(key, qualifier.machineId);
    }
  }

  if (compact && qualified) {
    // Reserve every final reading first. A literal title takes precedence
    // when a generated reading in another group happens to spell it.
    const byFinalTitle = new Map<string, string[]>();
    for (const [key, title] of titles) {
      if (!title) continue;
      const matches = byFinalTitle.get(title);
      if (matches) matches.push(key);
      else byFinalTitle.set(title, [key]);
    }
    const occupied = new Set(byFinalTitle.keys());
    const nextOrdinal = new Map<string, number>();
    for (const [title, keys] of [...byFinalTitle].filter(([, keys]) => keys.length > 1)
      .sort(([left], [right]) => compareKeys(left, right))) {
      keys.sort((left, right) => Number(facts.get(right)?.title === title) - Number(facts.get(left)?.title === title)
        || compareKeys(left, right));
      for (const key of keys.slice(1)) {
        const base = facts.get(key)!.title!;
        let ordinal = nextOrdinal.get(base) ?? 1;
        let candidate = `${base} · ${ordinal}`;
        while (occupied.has(candidate)) {
          ordinal += 1;
          candidate = `${base} · ${ordinal}`;
        }
        nextOrdinal.set(base, ordinal + 1);
        occupied.add(candidate);
        titles.set(key, candidate);
        qualifiedMachineIds.delete(key);
      }
    }
  }
  return { titles, qualifiedMachineIds };
}



/** Comparable target-platform spelling only; never expands a remote home on this machine. */
export function normalizeWorkspaceRootPathV1(value: unknown, platform?: 'win32' | 'posix' | null): string | null {
  const spelling = readWorkspacePathSpellingV1(value, platform);
  if (!spelling) return null;
  if (isPosixAbsoluteWorkspacePathV1(spelling, platform)) {
    return spelling.replace(/\/{2,}/g, '/').replace(/\/+$/, '') || '/';
  }
  const path = spelling.replace(/\\/g, '/');
  const device = /^\/\/\?\/unc\//i.test(path) ? `//${path.slice(8)}` : path.replace(/^\/\/\?\//, '');
  const unc = device.startsWith('//');
  const collapsed = unc ? `//${device.slice(2).replace(/\/{2,}/g, '/')}` : device.replace(/\/{2,}/g, '/');
  const trimmed = /^[a-z]:\/$/i.test(collapsed) ? collapsed : collapsed.replace(/\/+$/, '') || collapsed;
  const caseInsensitive = platform === 'win32' || (platform == null && (/^[a-z]:(?:\/|$)/i.test(collapsed) || unc));
  return caseInsensitive ? trimmed.toLowerCase() : trimmed;
}

/** Absolute-root admission shares normalization, including drive roots and device prefixes. */
export function isAbsoluteWorkspaceRootPathV1(value: unknown): boolean {
  const normalized = normalizeWorkspaceRootPathV1(value);
  return normalized !== null && (normalized.startsWith('/') || /^[a-z]:\//i.test(normalized));
}

/** Comparison only: roots and display values retain their original spelling. */
export function isWorkspacePathWithinRootV1(directory: string, root: string, platform?: 'win32' | 'posix' | null): boolean {
  const normalizedDirectory = normalizeWorkspaceRootPathV1(directory, platform);
  const normalizedRoot = normalizeWorkspaceRootPathV1(root, platform);
  if (!normalizedDirectory || !normalizedRoot) return false;
  return normalizedDirectory === normalizedRoot
    || normalizedDirectory.startsWith(normalizedRoot.endsWith('/') ? normalizedRoot : `${normalizedRoot}/`);
}

export type WorkspaceSubpathResolutionV1 =
  | Readonly<{ ok: true; path: string }>
  | Readonly<{ ok: false; reason: 'outside_root' | 'invalid_path' }>;

function normalizeAbsolutePathSegmentsV1(rawPath: string, sep: '/' | '\\', posix: boolean): string | null {
  const slash = posix ? rawPath : rawPath.replace(/\\/g, '/');
  let prefix: string;
  let rest: string;
  if (/^\/\/\?\//u.test(slash)) {
    if (/^\/\/\?\/unc(?:\/|$)/iu.test(slash)) {
      const extUnc = /^\/\/\?\/unc\/([^/]+)\/([^/]+)(?:\/(.*))?$/iu.exec(slash);
      if (!extUnc) return null;
      prefix = `${sep}${sep}?${sep}UNC${sep}${extUnc[1]}${sep}${extUnc[2]}`;
      rest = extUnc[3] ?? '';
    } else {
      const extDrive = /^\/\/\?\/([a-zA-Z]:)\/(.*)$/u.exec(slash);
      if (!extDrive) return null;
      prefix = `${sep}${sep}?${sep}${extDrive[1]!.toLowerCase()}${sep}`;
      rest = extDrive[2] ?? '';
    }
  } else {
    const drive = /^([a-zA-Z]:)\/(.*)$/u.exec(slash);
    if (drive) {
      prefix = `${drive[1]}${sep}`;
      rest = drive[2] ?? '';
    } else if (slash.startsWith('//')) {
      const parts = slash.slice(2).split('/').filter(Boolean);
      if (parts.length < 2) return null;
      prefix = `${sep}${sep}${parts[0]}${sep}${parts[1]}`;
      rest = parts.slice(2).join('/');
    } else if (slash.startsWith('/')) {
      prefix = '/';
      rest = slash.slice(1);
    } else {
      return null;
    }
  }
  const stack: string[] = [];
  for (const segment of rest.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (stack.length === 0) return null;
      stack.pop();
    } else {
      stack.push(segment);
    }
  }
  if (stack.length === 0) return prefix;
  return prefix.endsWith(sep) ? `${prefix}${stack.join(sep)}` : `${prefix}${sep}${stack.join(sep)}`;
}

/**
 * Resolves a relative or absolute working directory against a canonical
 * workspace root while strictly enforcing containment within `rootPath`.
 */
export function resolveWorkspaceSubpathV1(
  rootPath: string,
  candidatePath: string,
): WorkspaceSubpathResolutionV1 {
  const root = readWorkspacePathSpellingV1(rootPath);
  const candidate = readWorkspacePathSpellingV1(candidatePath);
  if (!root || !candidate || root.includes('\0') || candidate.includes('\0')) {
    return { ok: false, reason: 'invalid_path' };
  }
  if (!isAbsoluteWorkspaceRootPathV1(root)) {
    return { ok: false, reason: 'invalid_path' };
  }
  if (/^[a-zA-Z]:(?![\\/])/u.test(candidate)) {
    return { ok: false, reason: 'invalid_path' };
  }
  const isWindowsRoot = /^(?:[\\/]{2}\?[\\/])?[a-zA-Z]:[\\/]/u.test(root) || root.startsWith('\\\\') || root.startsWith('//');
  const sep: '/' | '\\' = isWindowsRoot && (root.includes('\\') || candidate.startsWith('\\\\')) ? '\\' : '/';

  const posix = isPosixAbsoluteWorkspacePathV1(root);
  if (isAbsoluteWorkspaceRootPathV1(candidate) && !(posix && candidate.startsWith('\\') && !candidate.startsWith('\\\\'))) {
    const normalizedAbs = normalizeAbsolutePathSegmentsV1(candidate, sep, posix && isPosixAbsoluteWorkspacePathV1(candidate));
    if (!normalizedAbs || !isWorkspacePathWithinRootV1(normalizedAbs, root)) {
      return { ok: false, reason: 'outside_root' };
    }
    return { ok: true, path: normalizedAbs };
  }

  const relativeStack: string[] = [];
  for (const segment of (posix ? candidatePath : candidate).split(posix ? /\/+/u : /[\\/]+/u)) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (relativeStack.length === 0) {
        return { ok: false, reason: 'outside_root' };
      }
      relativeStack.pop();
    } else {
      relativeStack.push(segment);
    }
  }

  const baseRoot = root === '/' || root === '\\' || /^(?:[\\/]{2}\?[\\/])?[a-zA-Z]:[\\/]$/u.test(root)
    ? root
    : root.replace(posix ? /\/+$/u : /[\\/]+$/u, '');
  const resolved = relativeStack.length === 0
    ? baseRoot
    : baseRoot.endsWith('/') || (!posix && baseRoot.endsWith('\\'))
      ? `${baseRoot}${relativeStack.join(sep)}`
      : `${baseRoot}${sep}${relativeStack.join(sep)}`;
  if (!isWorkspacePathWithinRootV1(resolved, root)) {
    return { ok: false, reason: 'outside_root' };
  }
  return { ok: true, path: resolved };
}

/** One exact checkout decision. An unqualified id preserves all Homes as candidates. */
export function resolveWorkspaceRefV1<T extends WorkspaceRefV1>(
  refs: readonly T[], target: (WorkspaceAddressV1 | Extract<ProjectKeyV1, { machineId: string }>) & { kind?: never },
  context?: WorkspaceRefResolutionContextV1,
): WorkspaceRefResolutionV1<Extract<T, MachineWorkspaceRefV1>>;
export function resolveWorkspaceRefV1<T extends WorkspaceRefV1>(
  refs: readonly T[], target: ProjectKeyV1 | WorkspaceAddressV2 | ManagedWorkspaceLocatorV2,
  context?: WorkspaceRefResolutionContextV1,
): WorkspaceRefResolutionV1<T>;
export function resolveWorkspaceRefV1<T extends WorkspaceRefV1>(
  refs: readonly T[], target: ProjectKeyV1 | WorkspaceAddressV2 | ManagedWorkspaceLocatorV2,
  context: WorkspaceRefResolutionContextV1 = {},
): WorkspaceRefResolutionV1<T> {
  if ('projectKey' in target) return { kind: 'invalid', reason: 'A Project anchor does not select an exact checkout' };
  const server = (value: string) => (context.normalizeServerId?.(value.trim()) ?? value.trim());
  const id = 'workspaceId' in target ? target.workspaceId.trim() : 'id' in target ? target.id.trim() : null;
  const serverId = target.serverId === undefined ? null : server(target.serverId);
  const hasRoot = 'rootPath' in target;
  const managedTarget = isManagedWorkspaceRefV2(target) ? target : null;
  const normalizeRoot = context.normalizeRootPath ?? ((path: string) => normalizeWorkspaceRootPathV1(path));
  const rootPath = hasRoot ? normalizeRoot(target.rootPath) : null;
  const machineId = hasRoot && !isManagedWorkspaceRefV2(target) ? target.machineId.trim() : null;
  if ((id !== null && !id) || (target.serverId !== undefined && !serverId)
      || (hasRoot && (!serverId || !rootPath || (managedTarget
        ? !managedTarget.managedId.trim() || !managedTarget.controller.machineId.trim() || !managedTarget.controller.installationId.trim()
        : !machineId)))) {
    return { kind: 'invalid', reason: 'Workspace address is incomplete' };
  }
  const candidates = refs.filter(ref => {
    const identity: WorkspaceRefV1 = ref;
    if (serverId !== null && server(ref.serverId) !== serverId) return false;
    if (id !== null && ref.id.trim() !== id) return false;
    if (!hasRoot) return true;
    if (managedTarget) {
      if (!isManagedWorkspaceRefV2(ref) || ref.managedId.trim() !== managedTarget.managedId.trim()
        || ref.controller.machineId.trim() !== managedTarget.controller.machineId.trim()
        || ref.controller.installationId.trim() !== managedTarget.controller.installationId.trim()) return false;
    } else if (isManagedWorkspaceRefV2(identity) || identity.machineId.trim() !== machineId) return false;
    return context.rootsEqual
      ? context.rootsEqual(normalizeRoot(ref.rootPath, ref) ?? ref.rootPath, rootPath!)
      : normalizeRoot(ref.rootPath, ref) === rootPath;
  });
  return resolveWorkspaceRefCandidatesV1(candidates);
}

function resolveWorkspaceRefCandidatesV1<T extends WorkspaceRefV1>(candidates: readonly T[]): WorkspaceRefResolutionV1<T> {
  const first = candidates[0];
  if (!first) return { kind: 'missing' };
  return candidates.length === 1 ? { kind: 'resolved', ref: first } : { kind: 'ambiguous', candidates };
}

export function projectWorkspaceRefV1(ref: WorkspaceRefV1): QualifiedProjectKeyV1 {
  return { serverId: ref.serverId, projectKey: ref.projectKey ?? ref.id };
}

/** Find the one checkout this Machine already has in the exact accepted Project. */
export function resolveProjectCheckoutOnMachineV1(
  refs: readonly WorkspaceRefV1[],
  project: QualifiedProjectKeyV1,
  machineId: string,
): WorkspaceRefResolutionV1<MachineWorkspaceRefV1> {
  return resolveWorkspaceRefCandidatesV1(refs.filter((ref): ref is MachineWorkspaceRefV1 =>
    !isManagedWorkspaceRefV2(ref) && ref.machineId === machineId
      && ref.serverId === project.serverId && projectWorkspaceRefV1(ref).projectKey === project.projectKey));
}

export type SessionProjectKeyResolutionV1<T extends WorkspaceRefV1 = WorkspaceRefV1> =
  | Readonly<{ kind: 'resolved'; projectKey: QualifiedProjectKeyV1; ref?: T }>
  | Readonly<{ kind: 'none' }>
  | Readonly<{ kind: 'unavailable' }>;

/**
 * Which Project a stamped key belongs to now (owner 11-08): a key that is a Project's anchor is that Project; otherwise
 * the Project of the checkout whose own id it is. This is the membership `projectScopeKeysV1` gives a Project (its
 * anchor plus each member's own id), read in the other direction. A key no checkout carries stays as it is.
 */
export function createProjectAnchorOfKeyV1(
  refs: readonly WorkspaceRefV1[] | undefined,
  context: Pick<WorkspaceRefResolutionContextV1, 'normalizeServerId'> = {},
): (serverId: string, key: string) => string {
  const normalizeServerId = context.normalizeServerId ?? ((value: string) => value.trim());
  // This census and its lookups share one normalization per distinct Home identifier.
  const homes = new Map<string, string>();
  const home = (identifier: string) => {
    const known = homes.get(identifier);
    if (known !== undefined) return known;
    const normalized = normalizeServerId(identifier);
    homes.set(identifier, normalized);
    return normalized;
  };
  const anchors = new Set<string>();
  const anchorById = new Map<string, string>();
  for (const ref of refs ?? []) {
    const anchor = ref.projectKey ?? ref.id;
    anchors.add(JSON.stringify([home(ref.serverId), anchor]));
    anchorById.set(JSON.stringify([home(ref.serverId), ref.id]), anchor);
  }
  return (serverId, key) => {
    const qualified = JSON.stringify([home(serverId), key]);
    return anchors.has(qualified) ? key : anchorById.get(qualified) ?? key;
  };
}

/**
 * One accepted Project association for row grouping, filtering and private Project consumers. With the census, a
 * Session stamped before its checkout joined or left a Project resolves to the Project it belongs to now.
 */
export function resolveSessionProjectKeyV1<T extends WorkspaceRefV1>(
  metadata: unknown,
  serverId: string,
  refs?: readonly T[],
  context: WorkspaceRefResolutionContextV1 = {},
): SessionProjectKeyResolutionV1<T> {
  return resolveSessionProjectKeyUsingV1(metadata, serverId, refs, context,
    target => resolveWorkspaceRefV1(refs ?? [], target, context), refs ? createProjectAnchorOfKeyV1(refs, context) : null);
}

export type SessionProjectCheckoutTargetV1 =
  | Extract<ProjectKeyV1, { id: string }>
  | Readonly<{ serverId: string; machineId: string; rootPath: string }>
  | WorkspaceAddressV2
  | ManagedWorkspaceLocatorV2;

/** Exact ID lookups share an operation's qualified and unqualified buckets, including ambiguous IDs. */
export function createWorkspaceRefResolverV1<T extends WorkspaceRefV1>(
  refs: readonly T[] | undefined,
  context: WorkspaceRefResolutionContextV1 = {},
): (target: SessionProjectCheckoutTargetV1) => WorkspaceRefResolutionV1<T> {
  const home = (value: string) => context.normalizeServerId?.(value.trim()) ?? value.trim();
  const normalizeRoot = context.normalizeRootPath ?? ((value: string) => normalizeWorkspaceRootPathV1(value));
  const qualified = new Map<string, T[]>();
  const unqualified = new Map<string, T[]>();
  const append = (index: Map<string, T[]>, key: string, ref: T) => {
    const previous = index.get(key);
    if (previous) previous.push(ref); else index.set(key, [ref]);
  };
  for (const ref of refs ?? []) {
    const id = ref.id.trim();
    append(qualified, JSON.stringify([home(ref.serverId), id]), ref);
    append(unqualified, id, ref);
  }
  const rootKey = (locator: Extract<SessionProjectCheckoutTargetV1, { rootPath: string }> | WorkspaceRefV1, rootPath: string | null) =>
    JSON.stringify(isManagedWorkspaceRefV2(locator)
      ? [home(locator.serverId), locator.managedId.trim(), locator.controller.machineId.trim(), locator.controller.installationId.trim(), rootPath]
      : [home(locator.serverId), locator.machineId.trim(), rootPath]);
  let byRoot: Map<string, T[]> | undefined;
  return (target) => {
    if ('id' in target) {
      const id = target.id.trim();
      const serverId = target.serverId === undefined ? undefined : home(target.serverId);
      if (!id || serverId === '') return { kind: 'invalid', reason: 'Workspace address is incomplete' };
      const candidates = serverId === undefined ? unqualified.get(id) : qualified.get(JSON.stringify([serverId, id]));
      return resolveWorkspaceRefCandidatesV1(candidates ?? []);
    }
    if ('workspaceId' in target) {
      const candidates = qualified.get(JSON.stringify([home(target.serverId), target.workspaceId.trim()]));
      return resolveWorkspaceRefV1(candidates ?? [], target, context);
    }
    if (context.rootsEqual) return resolveWorkspaceRefV1(refs ?? [], target, context);
    if (!byRoot) {
      byRoot = new Map();
      for (const ref of refs ?? []) {
        append(byRoot, rootKey(ref, normalizeRoot(ref.rootPath, ref)), ref);
      }
    }
    const candidates = byRoot.get(rootKey(target, normalizeRoot(target.rootPath)));
    return resolveWorkspaceRefV1(candidates ?? [], target, context);
  };
}

/** A visible collection shares one admitted census index; it retains no Session bodies. */
export function createSessionProjectKeyResolverV1<T extends WorkspaceRefV1>(
  refs: readonly T[] | undefined,
  context: WorkspaceRefResolutionContextV1 = {},
): (metadata: unknown, serverId: string, projectKey?: string | null) => SessionProjectKeyResolutionV1<T> {
  const resolve = createWorkspaceRefResolverV1(refs, context);
  const anchorOf = refs ? createProjectAnchorOfKeyV1(refs, context) : null;
  return (metadata, serverId, projectKey = context.projectKey) => resolveSessionProjectKeyUsingV1(
    metadata, serverId, refs, { ...context, projectKey }, resolve, anchorOf);
}

function resolveSessionProjectKeyUsingV1<T extends WorkspaceRefV1>(
  metadata: unknown,
  serverId: string,
  refs: readonly T[] | undefined,
  context: WorkspaceRefResolutionContextV1,
  resolveRef: (target: SessionProjectCheckoutTargetV1) => WorkspaceRefResolutionV1<T>,
  anchorOf: ((serverId: string, key: string) => string) | null = null,
): SessionProjectKeyResolutionV1<T> {
  const home = context.normalizeServerId ?? ((value: string) => value.trim());
  const qualifiedHome = home(serverId);
  if (!qualifiedHome) return { kind: 'unavailable' };
  if (context.projectKey != null) {
    return context.projectKey.trim()
      ? { kind: 'resolved', projectKey: { serverId: qualifiedHome, projectKey: anchorOf ? anchorOf(qualifiedHome, context.projectKey) : context.projectKey } }
      : { kind: 'unavailable' };
  }
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    return { kind: 'unavailable' };
  }
  const workspaceId: unknown = Reflect.get(metadata, 'workspaceId');
  const projectId: unknown = Reflect.get(metadata, 'projectId');
  const managed = readSessionDirectoryKind(metadata) === 'managed';
  // Managed local allocations have no host checkout. Honor only an accepted
  // managed Workspace and Project stamp from registration.
  if (managed && !(typeof workspaceId === 'string' && workspaceId.trim() && typeof projectId === 'string' && projectId.trim())) {
    return { kind: 'none' };
  }
  if (refs === undefined || context.censusComplete === false) return { kind: 'unavailable' };
  const explicit = workspaceId !== undefined && workspaceId !== null;
  if (explicit && (typeof workspaceId !== 'string' || !workspaceId.trim())) return { kind: 'unavailable' };
  const machineId: unknown = Reflect.get(metadata, 'machineId');
  const path: unknown = Reflect.get(metadata, 'path');
  const target = typeof workspaceId === 'string'
    ? { serverId: qualifiedHome, id: workspaceId }
    : typeof machineId === 'string' && machineId.trim() && typeof path === 'string' && path.trim()
      ? { serverId: qualifiedHome, machineId, rootPath: resolveSessionWorkspaceRootForMachine({ metadata, machineId, candidatePath: path }).machinePath }
      : null;
  if (!target) return { kind: projectId != null ? 'unavailable' : 'none' };
  const resolved = resolveRef(target);
  if (resolved.kind === 'missing' && !explicit && projectId == null) return { kind: 'none' };
  if (resolved.kind !== 'resolved') return { kind: 'unavailable' };
  if (managed && !isManagedWorkspaceRefV2(resolved.ref)) return { kind: 'unavailable' };
  const projectKey = projectWorkspaceRefV1(resolved.ref);
  // A Project id stamped before the checkout joined or left a Project still names it through its current Project.
  const stampedProject = typeof projectId === 'string' && anchorOf ? anchorOf(qualifiedHome, projectId) : projectId;
  if (projectId != null && stampedProject !== projectKey.projectKey) return { kind: 'unavailable' };
  return { kind: 'resolved', projectKey: { ...projectKey, serverId: home(projectKey.serverId) }, ref: resolved.ref };
}

type WorkspaceAddressIdentityV2 = Pick<MachineWorkspaceRefV1, 'id' | 'serverId' | 'machineId' | 'rootPath'>
  | Pick<ManagedWorkspaceRefV2, 'v' | 'kind' | 'id' | 'serverId' | 'managedId' | 'controller' | 'rootPath'>;

export function workspaceAddressFromRefV1(ref: WorkspaceAddressIdentityV2): WorkspaceAddressV1 {
  if (isManagedWorkspaceRefV2(ref)) {
    throw Object.assign(new Error('A managed workspace is not a Machine workspace address'), { code: 'workspace_managed_target_required' });
  }
  return { serverId: ref.serverId, workspaceId: ref.id, machineId: ref.machineId, rootPath: ref.rootPath };
}

export function workspaceAddressFromRefV2(ref: WorkspaceAddressIdentityV2): WorkspaceAddressV2 {
  return isManagedWorkspaceRefV2(ref) ? {
    v: 2, kind: 'managed', serverId: ref.serverId, workspaceId: ref.id,
    managedId: ref.managedId, controller: ref.controller, rootPath: ref.rootPath,
  } : workspaceAddressFromRefV1(ref);
}

export function projectSessionAcceptedWorkspaceV2(ref: WorkspaceRefV1) {
  return { checkout: workspaceAddressFromRefV2(ref),
    ...(ref.repositoryIdentity ? { repository: ref.repositoryIdentity } : {}) };
}

/**
 * Enrichment keeps an accepted anchor, with one moment of grouping (owner 11-08): when a checkout that is still its
 * own Project learns its repository for the first time, it joins that repository's Project
 * (`resolveWorkspaceProjectKeyV1` over `refs`, the accepted census). A known identity never regroups again, so a
 * checkout the person separated stays separate, and a joined checkout (a worktree, a person's grouping) keeps its anchor.
 */
export function enrichWorkspaceRefV1<T extends WorkspaceRefV1>(
  ref: T, facts: WorkspaceProjectFactsV1 = {}, refs?: readonly WorkspaceRefV1[],
  context: Pick<WorkspaceRefResolutionContextV1, 'normalizeServerId'> = {},
): T {
  const anchor = ref.projectKey ?? ref.id;
  const identityArrives = !normalizeScmHostingRepositoryIdentity(ref.repositoryIdentity)
    && normalizeScmHostingRepositoryIdentity(facts.repositoryIdentity) !== null;
  const projectKey = refs && identityArrives && anchor === ref.id
    ? resolveWorkspaceProjectKeyV1(refs.filter(candidate => candidate !== ref && candidate.id !== ref.id),
      { serverId: ref.serverId, id: ref.id, repositoryIdentity: facts.repositoryIdentity }, context)
    : anchor;
  return { ...ref, ...facts, projectKey };
}

/** An executable repository choice must belong to the exact admitted Source pin. */
export function matchesRepositoryWorkspaceIntentV1(ref: WorkspaceRefV1, expected: Readonly<{
  source: NonNullable<WorkspaceRefV1['source']>;
  repositoryIdentity: NonNullable<WorkspaceRefV1['repositoryIdentity']>;
}>): boolean {
  return ref.source?.sourceId === expected.source.sourceId && ref.source.revision === expected.source.revision
    && sameScmHostingRepositoryIdentity(ref.repositoryIdentity, expected.repositoryIdentity);
}

/** Source/repository enrichment suggests candidates; it never chooses an exact checkout or merges accepted anchors. */
export function findWorkspaceProjectCandidatesV1<T extends WorkspaceRefV1>(
  refs: readonly T[], input: Readonly<{ serverId: string }> & WorkspaceProjectFactsV1,
  context: Pick<WorkspaceRefResolutionContextV1, 'normalizeServerId'> = {},
): readonly T[] {
  const server = context.normalizeServerId ?? ((id: string) => id.trim());
  const identity = normalizeScmHostingRepositoryIdentity(input.repositoryIdentity);
  return refs.filter(ref => server(ref.serverId) === server(input.serverId)
    && ((input.source && ref.source?.sourceId === input.source.sourceId)
      || (identity && sameScmHostingRepositoryIdentity(normalizeScmHostingRepositoryIdentity(ref.repositoryIdentity), identity))));
}

const selfProjectKeySeparator = ':self:';

/** New CLI and App workspace refs use native random UUIDs. Grouping may suffix that id on a collision. */
export function isRandomWorkspaceProjectKeyV1(value: string): boolean {
  const [id, suffix, ...extra] = value.split(selfProjectKeySeparator);
  return extra.length === 0 && id === id.toLowerCase() && z.uuid({ version: 'v4' }).safeParse(id).success
    && (suffix === undefined || /^[1-9][0-9]*$/.test(suffix) && value === `${id}${selfProjectKeySeparator}${suffix.trim()}`);
}

/**
 * The person's grouping (owner 11-08, `projects.workspace.update {projectKey}`): join an existing Project of the same
 * Home by its key, or `'self'` to separate the checkout into its own Project. The explicit key it yields wins over
 * upstream grouping, which only happens at accept and when a repository identity first arrives.
 */
export function resolveWorkspaceGroupingV1(
  refs: readonly WorkspaceRefV1[], ref: WorkspaceRefV1, request: string,
  context: Pick<WorkspaceRefResolutionContextV1, 'normalizeServerId'> = {},
): Readonly<{ ok: true; projectKey: string } | { ok: false; code: 'project_not_found' }> {
  const server = context.normalizeServerId ?? ((id: string) => id.trim());
  const home = server(ref.serverId);
  if (request === 'self') {
    const occupied = new Set(refs.filter(candidate => server(candidate.serverId) === home && candidate.id !== ref.id)
      .map(candidate => candidate.projectKey ?? candidate.id));
    let projectKey = ref.id;
    for (let suffix = 1; occupied.has(projectKey); suffix++) projectKey = `${ref.id}${selfProjectKeySeparator}${suffix}`;
    return { ok: true, projectKey };
  }
  const exists = refs.some(candidate => server(candidate.serverId) === home && (candidate.projectKey ?? candidate.id) === request);
  return exists ? { ok: true, projectKey: request } : { ok: false, code: 'project_not_found' };
}

/**
 * The Project a checkout joins when it is accepted or first learns its repository (owner 11-08): the anchor of the
 * earliest-added checkout with the same Source or upstream repository. No match (no remote, local-only, a fork with
 * its own repository): its own Project. Existing Projects are never merged here; the person groups them.
 */
export function resolveWorkspaceProjectKeyV1(
  refs: readonly WorkspaceRefV1[], input: Readonly<{ serverId: string; id: string }> & WorkspaceProjectFactsV1,
  context: Pick<WorkspaceRefResolutionContextV1, 'normalizeServerId'> = {},
): string {
  const earliest = [...findWorkspaceProjectCandidatesV1(refs, input, context)]
    .sort((a, b) => a.createdAtMs - b.createdAtMs || a.id.localeCompare(b.id))[0];
  return earliest ? earliest.projectKey ?? earliest.id : input.id;
}
