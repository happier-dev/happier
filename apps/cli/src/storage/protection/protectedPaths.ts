import type { StorageReasonV1 } from '@happier-dev/protocol/storage/storageV1';
import { lstat, stat } from 'node:fs/promises';
import { posix, win32 } from 'node:path';
import { homedir } from 'node:os';
import { resolveCanonicalAbsolutePathComparisonIdentity } from '@happier-dev/cli-common/path';
import { resolveCanonicalAbsolutePath } from '@/utils/path/expandHomeDirPath';
import { physicalStoragePathWithoutFollowingLeaf as physicalPathWithoutFollowingLeaf,
  physicalStoragePathsWithoutFollowingLeaf,
  realStoragePathWithAbsentSuffix as realpathWithAbsentSuffix, storageAbsolutePath, storagePathToFs,
  storagePathComparisonBytes, storagePathDirname, storagePathLeaf, storagePathContains } from '../storagePath';
import { createStoragePathComparator, createStoragePathIndex, type StoragePathComparator } from '../storagePath';
import { isPermissionError, mapBounded, STORAGE_FS_WALK_CONCURRENCY } from '../categories/filesystem';
import { timeWebLatencyPhase } from '@/daemon/externalActions/webLatencyTrace';
import { readOwnServerDeploymentStorageRootForPathForHost, type OwnServerDeploymentStoragePaths } from '@/deployments/targets/ownServer/paths';

export type StorageProtectionFacts = Readonly<{
  homeDir: string;
  platform?: NodeJS.Platform;
  dataHomes?: readonly string[];
  /** Host placement from the deployment owner; not caller-supplied cleanup authority. */
  deploymentPaths?: OwnServerDeploymentStoragePaths;
  installPaths?: readonly string[];
  volumeRoots?: readonly string[];
  systemPaths?: readonly string[];
  personalFolders?: readonly string[];
  mainCheckouts?: readonly string[];
  inUsePaths?: readonly string[];
  /** Process cwd/workspace holds protect the folder, its ancestors and ordinary descendants. */
  inUseCwds?: readonly string[];
  /** SCM-resolved child worktree roots and Agent Session logs; only the exact path may bypass an ancestor cwd hold. */
  cwdExemptPaths?: readonly string[];
  /** Session bindings projected from the canonical process ownership roots. */
  inUseSessions?: readonly Readonly<{ path: string; sessionId: string; tree?: boolean }>[];
  agentHomes?: readonly string[];
  browserProfileRoots?: readonly string[];
  userProtectedFolders?: readonly string[];
  cloudSyncedFolders?: readonly string[];
  trashRoots?: readonly string[];
  /** OS-derived paths (Known Folders/XDG), overriding standard home locations. */
  knownFolders?: Readonly<Record<string, string>>;
  env?: NodeJS.ProcessEnv;
  /** Exact current catalog item; this never exempts the data root or an ancestor. */
  managedItemPath?: string;
}>;
export type StoragePathClassification = Readonly<{ inUse?: true }> & (Readonly<{ tier: null; reason?: never; loses?: never }> | Readonly<{
  tier: 'forbidden' | 'keep' | 'caution';
  reason: StorageReasonV1;
  loses?: StorageReasonV1[];
}>);
type Rule = Readonly<{ path: string; tier: 'forbidden' | 'keep' | 'caution'; code: StorageReasonV1['code']; tree: boolean; cwd?: boolean; except?: string; cloudSynced?: boolean; sessionId?: string }>;

/** Scan and Trash share the protection owner's system-tree decision before touching a mount. */
export function storageSystemPartitionReason(path: string): 'system_partition' | undefined {
  return bootPartitionPaths(process.platform, homedir(), process.env).some(root => storagePathContains(root, path))
    ? 'system_partition' : undefined;
}

function bootPartitionPaths(platform: NodeJS.Platform, home: string, env: NodeJS.ProcessEnv): readonly string[] {
  return platform === 'win32' ? [win32.join(env.SystemDrive || win32.parse(home).root, 'Boot')]
    : ['/boot', '/efi'];
}

/** OS facts are inputs; no drive letter, user name or relocated personal-folder path is guessed. */
export function storageProtectionRules(facts: StorageProtectionFacts): readonly Rule[] {
  const platform = facts.platform ?? process.platform;
  const api = platform === 'win32' ? win32 : posix;
  const env = facts.env ?? process.env;
  const home = facts.homeDir;
  const rules: Rule[] = [];
  const add = (paths: readonly string[], tier: Rule['tier'], code: Rule['code'], tree = true) => {
    for (const path of paths.filter(Boolean)) rules.push({ path, tier, code, tree });
  };
  add([api.parse(home).root, ...(facts.volumeRoots ?? [])], 'forbidden', 'root', false);
  add([home], 'forbidden', 'home_folder', false);
  add(facts.dataHomes ?? [], 'forbidden', 'happier_data');
  add(facts.installPaths ?? [], 'forbidden', 'happier_install');
  add(facts.trashRoots ?? [], 'forbidden', 'happier_data');
  add(facts.systemPaths ?? [], 'forbidden', 'system');
  add(bootPartitionPaths(platform, home, env), 'forbidden', 'system');
  if (platform === 'win32') {
    const drive = env.SystemDrive || api.parse(home).root;
    add([api.dirname(home), api.join(drive, 'Users')], 'forbidden', 'system', false);
    add([env.windir ?? env.WINDIR ?? '',
      ...['System Volume Information', 'Recovery', 'pagefile.sys', 'hiberfil.sys', 'swapfile.sys'].map(name => api.join(drive, name)),
      env.ProgramFiles ? api.join(env.ProgramFiles, 'WindowsApps') : '',
      env.ProgramData ? api.join(env.ProgramData, 'Microsoft') : '', api.join(home, 'ntuser.dat')], 'forbidden', 'system');
    add([env.ProgramFiles ?? '', env['ProgramFiles(x86)'] ?? ''], 'caution', 'not_rebuildable', false);
  } else {
    add(['/System', '/bin', '/sbin', '/etc', '/var/lib', '/var/db', '/private/var/db', '/private/var/vm'], 'forbidden', 'system');
    add(['/Users', '/home'], 'forbidden', 'system', false);
    rules.push({ path: '/usr', tier: 'forbidden', code: 'system', tree: true, except: '/usr/local' });
    add(['/srv', '/root', '/nix', '/snap', '/opt', '/mnt', '/media', '/Applications'], 'keep', 'personal_folder', false);
  }
  const personal = ['Documents', 'Desktop', 'Pictures', 'Music', 'Movies', 'Videos', 'Downloads'];
  add(personal.map(name => facts.knownFolders?.[name] ?? api.join(home, name)), 'keep', 'personal_folder', false);
  add(facts.personalFolders ?? [], 'keep', 'personal_folder', false);
  if (platform === 'darwin') {
    add([api.join(home, 'Library')], 'keep', 'personal_folder', false);
    add([api.join(home, 'Library')], 'caution', 'not_rebuildable', false);
    add([api.join(home, 'Library', 'Preferences'), api.join(home, 'Library', 'Keychains'),
      api.join(home, 'Library', 'Mobile Documents')], 'keep', 'credentials');
  } else if (platform === 'win32') {
    add([api.join(home, 'AppData'), env.APPDATA ?? '', env.LOCALAPPDATA ?? ''], 'keep', 'personal_folder', false);
    add([api.join(home, 'AppData')], 'caution', 'not_rebuildable', false);
  }
  add(['.ssh', '.gnupg', '.password-store', '.gitconfig', '.bashrc', '.bash_profile', '.zshrc', '.zprofile', '.profile']
    .map(name => api.join(home, name)), 'keep', 'credentials');
  add(facts.mainCheckouts ?? [], 'keep', 'main_checkout', false);
  // Deduplicate process facts before joining holders: doing this only on the
  // finished rules still repeats every physical-path comparison for descendants.
  const seenHolders = new Set<string>();
  const holders = (facts.inUseSessions ?? []).filter(holder => {
    const key = JSON.stringify([holder.path, holder.sessionId, holder.tree !== false]);
    if (seenHolders.has(key)) return false;
    seenHolders.add(key); return true;
  });
  type Holder = (typeof holders)[number];
  type Binding = { holder: Holder; order: number };
  const inUsePaths = new Set(facts.inUsePaths ?? []);
  const inUseCwds = new Set(facts.inUseCwds ?? []);
  const isBytePath = (path: string) => path.startsWith('bytes:');
  const byIdentity = new Map<string, Binding[]>();
  const byNativeBytes = new Map<string, Binding[]>();
  const hasBytePaths = holders.some(holder => isBytePath(holder.path))
    || [...inUsePaths, ...inUseCwds].some(isBytePath);
  const holderKey = (tree: boolean, identity: string) => JSON.stringify([tree, identity]);
  const bytesKey = (path: string) => storagePathComparisonBytes(path).toString('base64');
  const addBinding = (index: Map<string, Binding[]>, key: string, binding: Binding) => {
    const group = index.get(key);
    if (group) group.push(binding);
    else index.set(key, [binding]);
  };
  for (const [order, holder] of holders.entries()) {
    const tree = holder.tree !== false;
    if (!(tree ? inUsePaths : inUseCwds).size) continue;
    const identity = resolveCanonicalAbsolutePathComparisonIdentity(holder.path);
    if (identity !== null) addBinding(byIdentity, holderKey(tree, identity), { holder, order });
    // Text pairs use lexical identity. Only pairs with a byte spelling use
    // filesystem bytes, which do not fold case or infer Windows path syntax.
    if (hasBytePaths) addBinding(byNativeBytes, holderKey(tree, bytesKey(holder.path)), { holder, order });
  }
  const sessionsAt = (path: string, tree: boolean) => {
    const native = hasBytePaths ? byNativeBytes.get(holderKey(tree, bytesKey(path))) ?? [] : [];
    if (isBytePath(path)) return native.map(binding => binding.holder);
    const identity = resolveCanonicalAbsolutePathComparisonIdentity(path);
    const lexical = identity === null ? [] : byIdentity.get(holderKey(tree, identity)) ?? [];
    const byteHolders = native.filter(binding => isBytePath(binding.holder.path));
    return (byteHolders.length ? [...lexical, ...byteHolders].sort((a, b) => a.order - b.order) : lexical)
      .map(binding => binding.holder);
  };
  for (const path of inUsePaths) {
    const sessions = sessionsAt(path, true);
    if (sessions.length) for (const holder of sessions) rules.push({ path, tier: 'keep', code: 'in_use', tree: true, sessionId: holder.sessionId });
    else add([path], 'keep', 'in_use');
  }
  for (const path of inUseCwds) {
    const sessions = sessionsAt(path, false);
    if (sessions.length) for (const holder of sessions) rules.push({ path, tier: 'keep', code: 'in_use', tree: true, cwd: true, sessionId: holder.sessionId });
    else rules.push({ path, tier: 'keep', code: 'in_use', tree: true, cwd: true });
  }
  add(facts.agentHomes ?? [], 'keep', 'agent_home');
  add(facts.browserProfileRoots ?? [], 'keep', 'credentials', false);
  for (const root of facts.browserProfileRoots ?? []) add(['Cookies', 'Network/Cookies', 'Local Storage'].map(name => api.join(root, name)), 'keep', 'credentials');
  add(facts.userProtectedFolders ?? [], 'keep', 'user_protected');
  for (const path of facts.cloudSyncedFolders ?? []) rules.push({ path, tier: 'caution', code: 'not_rebuildable', tree: true, cloudSynced: true });
  add([api.join(home, '.config'), api.join(home, '.local', 'share')], 'caution', 'not_rebuildable', false);
  // A process tree repeats its cwd/executable facts for each descendant. The
  // same rule adds no protection or confirmation, but multiplies every item read.
  const seen = new Set<string>();
  return rules.filter(rule => {
    const key = JSON.stringify([rule.path, rule.tier, rule.code, rule.tree, rule.cwd, rule.except, rule.cloudSynced, rule.sessionId]);
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
}

export function storagePhysicalPathComparisonKey(path: string, platform: NodeJS.Platform): string {
  if (path.startsWith('bytes:')) return storageAbsolutePath(path);
  let value = path;
  if (platform === 'win32') value = value.replace(/^\\\\\?\\UNC\\/iu, '\\\\').replace(/^\\\\\?\\/u, '');
  if (platform === 'win32' || platform === 'darwin') value = value.normalize('NFC').toLowerCase().normalize('NFC');
  return resolveCanonicalAbsolutePath(value, { platform })?.path ?? value;
}

/** Pure decision over physical facts, also used by platform fixture tables. */
export function classifyPhysicalPath(path: string, facts: StorageProtectionFacts): StoragePathClassification {
  const platform = facts.platform ?? process.platform;
  const readKey = physicalComparisonKeys(platform);
  const relatedRules = createRuleLookup(storageProtectionRules(facts), readKey, platform);
  return classifyAgainstRules(path, facts, relatedRules(path), readKey);
}

function createRuleLookup(rules: readonly Rule[], readKey: (path: string) => string, platform: NodeJS.Platform) {
  const indexPath = (path: string) => {
    const key = readKey(path);
    if (key.startsWith('bytes:')) return platform === 'win32' ? null : key;
    const canonical = resolveCanonicalAbsolutePath(key, { platform });
    // win32.relative resolves a drive-less absolute path against the host drive.
    return canonical && (platform === 'win32' ? win32.resolve(canonical.path) : canonical.path);
  };
  const entries = rules.flatMap(rule => {
    const path = indexPath(rule.path);
    return path === null ? [] : [{ rule, path }];
  });
  const index = createStoragePathIndex(entries, entry => entry.path, platform);
  return (path: string): readonly Rule[] => {
    const indexed = indexPath(readKey(path));
    // Native byte containment can resolve otherwise unindexable rule spellings.
    // Legacy exact equality can also interpret a mixed-separator POSIX name as UNC.
    if (indexed === null || (platform !== 'win32' && indexed.startsWith('/\\'))
        || (indexed.startsWith('bytes:') && entries.length !== rules.length)) return rules;
    return index.related(indexed).map(entry => entry.rule);
  };
}

function physicalComparisonKeys(platform: NodeJS.Platform) {
  const keys = new Map<string, string>();
  return (path: string) => {
    let key = keys.get(path);
    if (key === undefined) { key = storagePhysicalPathComparisonKey(path, platform); keys.set(path, key); }
    return key;
  };
}

function classifyAgainstRules(path: string, facts: StorageProtectionFacts, rules: readonly Rule[],
  readKey?: (path: string) => string, comparison?: StoragePathComparator, cwdExemptKeys?: ReadonlySet<string>): StoragePathClassification {
  const platform = facts.platform ?? process.platform;
  const key = readKey ?? physicalComparisonKeys(platform);
  const comparator = comparison ?? createStoragePathComparator(platform);
  const normalized = key(path);
  const inside = (root: string, child: string) => comparator.contains(key(root), key(child));
  const equal = (left: string, right: string) => comparator.equal(key(left), key(right));
  const managed = facts.managedItemPath && equal(normalized, facts.managedItemPath);
  const exemptAncestorCwd = (cwdExemptKeys ?? new Set((facts.cwdExemptPaths ?? []).map(key))).has(normalized);
  const matches: StoragePathClassification[] = [];
  let inUse = false;
  for (const rule of rules) {
    const ancestor = inside(normalized, rule.path) && !equal(normalized, rule.path);
    const descendant = rule.tree && inside(rule.path, normalized);
    if (!ancestor && !equal(normalized, rule.path) && !descendant) continue;
    if (rule.cwd && exemptAncestorCwd && descendant && !equal(normalized, rule.path)) continue;
    if (rule.except && inside(rule.except, normalized)) continue;
    if (rule.code === 'happier_data' && !facts.trashRoots?.some(root => inside(root, normalized))
      && facts.dataHomes?.some(root => equal(root, rule.path)) && managed && !equal(normalized, rule.path) && !ancestor) continue;
    if (rule.code === 'in_use') inUse = true;
    const detail = { path: rule.path, ...(rule.sessionId ? { sessionId: rule.sessionId } : {}) };
    const reason: StorageReasonV1 = ancestor
      ? { code: rule.tier === 'forbidden' ? 'contains_forbidden' : rule.tier === 'keep' ? 'contains' : rule.code,
        detail: { ...detail, contains: rule.code, ...(rule.cloudSynced ? { cloudSynced: true, containsSyncedFolder: true } : {}) } }
      : { code: rule.code, detail: { ...detail, ...(rule.cloudSynced ? { cloudSynced: true } : {}) } };
    matches.push({ tier: rule.tier, reason, ...(rule.tier === 'keep' ? { loses: [{ code: rule.code, detail }] }
      : rule.tier === 'caution' ? { loses: [reason] } : {}) });
  }
  const match = matches.find(value => value.tier === 'forbidden') ?? matches.find(value => value.tier === 'keep')
    ?? matches.find(value => value.tier === 'caution');
  if (match?.tier === 'forbidden') return inUse ? { ...match, inUse: true } : match;
  const deployment = classifyDeploymentPath(path, facts, key);
  if (deployment) return inUse ? { ...deployment, inUse: true } : deployment;
  if (match?.tier === 'keep' || match?.tier === 'caution') {
    const loses = matches.flatMap(value => value.loses ?? []);
    const seen = new Set<string>();
    return { ...match, ...(inUse ? { inUse: true as const } : {}), loses: loses.filter(value => {
      const path = key(String(value.detail?.path));
      const identity = path.startsWith('bytes:') ? path : resolveCanonicalAbsolutePathComparisonIdentity(path);
      if (identity === null) return false;
      const loss = JSON.stringify([value.code, identity, value.detail?.sessionId, value.detail?.cloudSynced]);
      if (seen.has(loss)) return false;
      seen.add(loss);
      return true;
    }) };
  }
  if (match) return match;
  if (managed) return { tier: null };
  if (normalized.startsWith('bytes:')) {
    const leaf = storagePathLeaf(normalized);
    return Buffer.isBuffer(leaf) && leaf[0] === 46 && equal(storagePathDirname(normalized), facts.homeDir)
      ? { tier: 'caution', reason: { code: 'not_rebuildable', detail: { hiddenFolder: true } } } : { tier: null };
  }
  const api = platform === 'win32' ? win32 : posix;
  const relative = api.relative(storagePhysicalPathComparisonKey(facts.homeDir, platform), normalized);
  return relative.startsWith('.') && !relative.startsWith('..') && api.dirname(normalized) === storagePhysicalPathComparisonKey(facts.homeDir, platform)
    ? { tier: 'caution', reason: { code: 'not_rebuildable', detail: { hiddenFolder: true } } } : { tier: null };
}

function classifyDeploymentPath(path: string, facts: StorageProtectionFacts, key: (path: string) => string): StoragePathClassification | undefined {
  if (!facts.deploymentPaths) return undefined;
  path = key(path);
  const binaryPath = path.startsWith('bytes:');
  // Deployment placement is UTF-8; a lossless native path may have non-UTF8
  // descendants. Classify their nearest UTF-8 ancestor without decoding names.
  while (path.startsWith('bytes:')) path = storagePathDirname(path);
  path = key(path);
  const root = readOwnServerDeploymentStorageRootForPathForHost(path, {
    serversDir: key(facts.deploymentPaths.serversDir), activeServerDir: key(facts.deploymentPaths.activeServerDir),
  }, facts.platform);
  if (root && binaryPath && !storagePathContains(root, path, facts.platform)) return undefined;
  return root ? { tier: 'forbidden', reason: { code: 'happier_data', detail: { path: root } } } : undefined;
}

/** Review/apply retain leaf identity; deployment target aliases are refused too. */
export async function classifyPath(path: string, facts: StorageProtectionFacts): Promise<StoragePathClassification> {
  return (await classifyPaths([{ path, managedItemPath: facts.managedItemPath }], facts))[0];
}

/** Leave whole home and volume roots for an explicit storage read. */
export function storageProtectionBlocksPassiveSizing(reason: StorageReasonV1): boolean {
  const code = reason.code === 'contains_forbidden' ? reason.detail?.contains : reason.code;
  return code === 'root' || code === 'home_folder';
}

/** One read's candidates share physical protection facts, never a cross-read cache. */
export async function classifyPaths(candidates: readonly Readonly<{ path: string; managedItemPath?: string }>[],
  facts: StorageProtectionFacts): Promise<StoragePathClassification[]> {
  return createStoragePathClassifier(facts)(candidates);
}

type StorageClassificationCandidate = Readonly<{ path: string; managedItemPath?: string }>;

/** Scope one classifier to one observation. Review and apply start fresh. */
export function createStoragePathClassifier(facts: StorageProtectionFacts) {
  let compiled: ReturnType<typeof compileStoragePathClassifier> | undefined;
  return async (candidates: readonly StorageClassificationCandidate[]): Promise<StoragePathClassification[]> => {
    if (!candidates.length) return [];
    return (await (compiled ??= compileStoragePathClassifier(facts)))(candidates);
  };
}

/**
 * The same decision for the person's own folders alone, for an owner that already cleans its own
 * files: `protected` lies in such a folder, `contains` has one somewhere below it.
 */
export function createUserProtectedPathCheck(folders: readonly string[]) {
  const facts: StorageProtectionFacts = { homeDir: homedir(), userProtectedFolders: folders };
  let compiled: ReturnType<typeof compileStoragePathClassifier> | undefined;
  return async (paths: readonly string[]): Promise<('protected' | 'contains' | undefined)[]> =>
    (await (await (compiled ??= compileStoragePathClassifier(facts,
      storageProtectionRules(facts).filter(rule => rule.code === 'user_protected'))))(paths.map(path => ({ path })))).map(({ reason }) =>
      reason?.code === 'user_protected' ? 'protected' : reason?.code === 'contains' ? 'contains' : undefined);
}

function isOpaqueDependencyPathError(error: unknown): boolean {
  return isPermissionError(error) || (error as NodeJS.ErrnoException | null)?.code === 'ENAMETOOLONG';
}

async function resolveOpaqueDependencyBoundary(path: string, failure: unknown): Promise<string> {
  const parent = storagePathDirname(path);
  if (parent === path) throw failure;
  try { return await realpathWithAbsentSuffix(parent); }
  catch (error) {
    if (!isOpaqueDependencyPathError(error)) throw error;
    return resolveOpaqueDependencyBoundary(parent, error);
  }
}

async function compileStoragePathClassifier(facts: StorageProtectionFacts, rules: readonly Rule[] = storageProtectionRules(facts)) {
  const platform = facts.platform ?? process.platform;
  const env = { ...(facts.env ?? process.env), HOME: facts.homeDir, USERPROFILE: facts.homeDir };
  const expand = (value: string) => {
    if (value.startsWith('bytes:')) return storageAbsolutePath(value);
    const absolute = resolveCanonicalAbsolutePath(value, { platform, env });
    if (!absolute) throw Object.assign(new Error('Storage path must be absolute'), { code: 'invalid_storage_path' });
    return absolute.path;
  };
  const physicalRules = (await timeWebLatencyPhase('storage.classification.rules', () => mapBounded(rules, STORAGE_FS_WALK_CONCURRENCY, async (rule): Promise<Rule[]> => {
    const path = expand(rule.path);
    let leaf: string;
    let target: string;
    try {
      leaf = await physicalPathWithoutFollowingLeaf(path);
      try { target = await realpathWithAbsentSuffix(path); }
      catch (error) {
        const code = (error as NodeJS.ErrnoException | null)?.code;
        if (code !== 'EACCES' && code !== 'EPERM' && code !== 'EBUSY') throw error;
        // Locked Windows leaves such as pagefile.sys remain protected under
        // their resolved parent even when the target cannot be read.
        target = leaf;
      }
    } catch (error) {
      if (rule.code !== 'in_use' || !isOpaqueDependencyPathError(error)) throw error;
      // Protect the physical branch of an unresolved process hold while
      // serving unrelated rows. An unresolved hold cannot grant a cwd exemption.
      const boundary = await resolveOpaqueDependencyBoundary(path, error);
      return [{ ...rule, path: boundary, tier: 'forbidden', cwd: false }];
    }
    const except = rule.except ? await realpathWithAbsentSuffix(expand(rule.except)) : undefined;
    return [...new Set([leaf, target])].map(path => ({ ...rule, path, except }));
  }))).flat();
  const dataRoots = [...new Set([...(facts.dataHomes ?? []), ...(facts.deploymentPaths
    ? [facts.deploymentPaths.serversDir, facts.deploymentPaths.activeServerDir] : [])])];
  const physicalDataRoots = new Map(await timeWebLatencyPhase('storage.classification.data-homes', () => Promise.all(dataRoots.map(async path =>
    [path, await realpathWithAbsentSuffix(expand(path))] as const))));
  const resolved: StorageProtectionFacts = { ...facts, homeDir: await timeWebLatencyPhase('storage.classification.home', () => realpathWithAbsentSuffix(expand(facts.homeDir))),
    dataHomes: (facts.dataHomes ?? []).map(path => physicalDataRoots.get(path)!),
    ...(facts.deploymentPaths ? { deploymentPaths: {
      serversDir: physicalDataRoots.get(facts.deploymentPaths.serversDir)!,
      activeServerDir: physicalDataRoots.get(facts.deploymentPaths.activeServerDir)!,
    } } : {}) };
  const readKey = physicalComparisonKeys(platform);
  const comparison = createStoragePathComparator(platform);
  const relatedRules = createRuleLookup(physicalRules, readKey, platform);
  const protectedIdentities = new Map<string, Promise<Awaited<ReturnType<typeof readProtectedIdentity>>>>();
  async function readProtectedIdentity(path: string) {
    try { return await stat(storagePathToFs(expand(path)), { bigint: true }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }
  const classify = (candidates: readonly StorageClassificationCandidate[]) => timeWebLatencyPhase('storage.classification.candidates', async () => {
    const expanded = candidates.map(candidate => ({ path: expand(candidate.path),
      managedItemPath: candidate.managedItemPath ?? facts.managedItemPath }));
    const paths = await physicalStoragePathsWithoutFollowingLeaf(expanded.flatMap(candidate => [candidate.path,
      ...(candidate.managedItemPath ? [expand(candidate.managedItemPath)] : [])]).concat(
        (facts.cwdExemptPaths ?? []).map(expand)));
    const cwdExemptKeys = new Set((facts.cwdExemptPaths ?? []).map(path => readKey(paths.get(expand(path))!)));
    return mapBounded(expanded, STORAGE_FS_WALK_CONCURRENCY, async (candidate): Promise<StoragePathClassification> => {
      const physical = paths.get(candidate.path)!;
      const candidateFacts = { ...resolved, managedItemPath: candidate.managedItemPath
        ? paths.get(expand(candidate.managedItemPath)) : undefined };
      const direct = classifyAgainstRules(physical, candidateFacts, relatedRules(physical), readKey, comparison, cwdExemptKeys);
      if (direct.tier === 'forbidden') return direct;
      if (resolved.deploymentPaths) {
        try {
          if ((await lstat(storagePathToFs(physical))).isSymbolicLink()) {
            const deployment = classifyDeploymentPath(await realpathWithAbsentSuffix(physical), resolved, readKey);
            if (deployment) return direct.inUse ? { ...deployment, inUse: true } : deployment;
          }
        } catch (error) { if (!['ENOENT', 'ELOOP'].includes(String((error as NodeJS.ErrnoException).code))) throw error; }
      }
      if (direct.tier === 'keep') return direct;
      // Directory identity catches alternate Unicode/case spellings on APFS/NTFS.
      const ancestors = new Map<string, Awaited<ReturnType<typeof readAncestorIdentity>>>();
      async function readAncestorIdentity(path: string) {
        try { return await lstat(storagePathToFs(path), { bigint: true }); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
          throw error;
        }
      }
      for (const protectedPath of facts.userProtectedFolders ?? []) {
        let identity = protectedIdentities.get(protectedPath);
        if (!identity) { identity = readProtectedIdentity(protectedPath); protectedIdentities.set(protectedPath, identity); }
        const protectedStat = await identity;
        if (!protectedStat) continue;
        let ancestor = physical;
        while (true) {
          if (!ancestors.has(ancestor)) ancestors.set(ancestor, await readAncestorIdentity(ancestor));
          const entry = ancestors.get(ancestor);
          if (entry && !entry.isSymbolicLink() && entry.dev === protectedStat.dev && entry.ino === protectedStat.ino)
            return { tier: 'keep', reason: { code: 'user_protected', detail: { path: protectedPath } }, loses: [{ code: 'user_protected', detail: { path: protectedPath } }] };
          const parent = ancestor.startsWith('bytes:') ? storagePathDirname(ancestor) : (platform === 'win32' ? win32 : posix).dirname(ancestor);
          if (parent === ancestor) break; ancestor = parent;
        }
      }
      return direct;
    });
  });
  return classify;
}
