import type { PluginAgentSkillsCapabilityV2 } from '@happier-dev/protocol';
import type { AgentPreflightSessionControlsContributionV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import type { NativeSkillScanV1 } from '@happier-dev/protocol/prompts/library/skills/resolveSessionSkillPlanV1';
import { readSkillFrontmatterV1 } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';
import { lstat, readFile, readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { computePromptBundleDirectoryDigestAsync } from '@/prompts/assets/shared/promptBundleDirectory';
import { canonicalAbsolutePathsEqual, expandHomeDirPath, isCanonicalAbsolutePathInsideRoot, isHomeDirPath, resolveHomeDirFromEnvironment } from '@/utils/path/expandHomeDirPath';
import { sessionProcessEnvironment, sessionWorkingDirectory } from '@/agent/runtime/lifecycle/hostedSessionScope';

type NativeRoots = PluginAgentSkillsCapabilityV2['nativeRoots'];
type MaskingScanInput = Readonly<{ purpose?: 'masking'; nativeRoots: NativeRoots; directory?: string | null; home?: string | null;
  additionalProjectDirectories?: readonly string[] }>;
type NativePluginRootsResolver = NonNullable<AgentPreflightSessionControlsContributionV1['resolveNativePluginSkillRoots']>;
type FoundNativePluginRootsResolver = (
  ...args: Parameters<NativePluginRootsResolver>
) => Promise<Awaited<ReturnType<NativePluginRootsResolver>> | undefined>;
export type FoundNativeSkillScanInput = Readonly<{
  purpose: 'found'; agents: readonly Readonly<{ agentId: string; nativeRoots?: NativeRoots;
    resolveNativePluginSkillRoots?: FoundNativePluginRootsResolver }>[];
  directory?: string | null; home?: string; skillPath?: string; signal?: AbortSignal;
}>;
export type FoundNativeSkillRoot = Readonly<{
  path: string; scope: 'user' | 'project' | 'plugin'; agents: readonly string[]; status: 'ok' | 'failed';
}>;
export type FoundNativeSkillItem = Readonly<{
  name: string; description: string | null; path: string; digest: string; userInvocable: boolean;
  agents: readonly string[]; scope: FoundNativeSkillRoot['scope']; pluginOwned: Readonly<{ pluginName: string }> | null;
}>;
export type FoundNativeSkillScan = Readonly<{ roots: readonly FoundNativeSkillRoot[]; items: readonly FoundNativeSkillItem[] }>;
type ScanRoot = {
  path: string; scope: FoundNativeSkillRoot['scope']; agents: string[]; status: 'ok' | 'failed';
  pluginName: string | null; confinementRoot?: string; layout?: 'collection' | 'skill';
};

function missing(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && Reflect.get(error, 'code') === 'ENOENT');
}

function isAbsentSkillEntry(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && ['ENOENT', 'ENOTDIR'].includes(String(Reflect.get(error, 'code'))));
}

function isPermissionError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && ['EACCES', 'EPERM'].includes(String(Reflect.get(error, 'code'))));
}

async function resolveContentRoot(path: string, confinementRoot?: string): Promise<string> {
  const contentRoot = await realpath(path);
  if (confinementRoot && !isCanonicalAbsolutePathInsideRoot(confinementRoot, contentRoot)) {
    throw new Error('Plugin skill path leaves its declared root');
  }
  return contentRoot;
}

/** Expand declared patterns for Agents without an installed-plugin root contribution. */
async function expandPluginRoots(home: string, pattern: readonly string[]): Promise<Array<{
  path: string; status: 'ok' | 'failed'; pluginName: string | null; confinementRoot: string;
}>> {
  const dynamicIndex = pattern.findIndex(segment => segment === '*' || segment === '{plugin}');
  const base = join(home, ...pattern.slice(0, dynamicIndex < 0 ? pattern.length : dynamicIndex));
  let confinementRoot: string;
  try { confinementRoot = await realpath(base); }
  catch (error) { return [{ path: base, status: missing(error) ? 'ok' : 'failed', pluginName: null, confinementRoot: base }]; }
  const failures: Array<{ path: string; status: 'failed'; pluginName: string | null; confinementRoot: string }> = [];
  let candidates: Array<{ path: string; pluginName: string | null; modifiedAtMs: number }> = [{ path: base, pluginName: null, modifiedAtMs: 0 }];
  for (const segment of pattern.slice(dynamicIndex < 0 ? pattern.length : dynamicIndex)) {
    const next: typeof candidates = [];
    const candidateChildren = await Promise.all(candidates.map(async candidate => {
      try {
        const children = segment === '*' || segment === '{plugin}' ? (await readdir(candidate.path)).sort() : [segment];
        return { candidate, children, error: null as unknown };
      } catch (error) {
        return { candidate, children: null, error };
      }
    }));
    for (const { candidate, children, error } of candidateChildren) {
      if (!children) {
        if (!missing(error)) failures.push({ path: candidate.path, status: 'failed', pluginName: candidate.pluginName, confinementRoot });
        continue;
      }
      const resolvedChildren = await Promise.all(children.map(async child => {
        const path = join(candidate.path, child);
        try {
          const contentRoot = await resolveContentRoot(path, confinementRoot);
          const metadata = await stat(contentRoot);
          if (!metadata.isDirectory()) return null;
          return { ok: true as const, entry: { path, pluginName: segment === '{plugin}' ? child : candidate.pluginName,
            modifiedAtMs: segment === '*' && candidate.pluginName !== null ? metadata.mtimeMs : candidate.modifiedAtMs } };
        } catch (childError) {
          return missing(childError) ? null : { ok: false as const, path };
        }
      }));
      for (const resolvedChild of resolvedChildren) {
        if (!resolvedChild) continue;
        if (resolvedChild.ok) next.push(resolvedChild.entry);
        else failures.push({ path: resolvedChild.path, status: 'failed', pluginName: candidate.pluginName, confinementRoot });
      }
    }
    candidates = next;
  }
  const newest = new Map<string, (typeof candidates)[number]>();
  for (const candidate of candidates) {
    if (candidate.pluginName === null) {
      failures.push({ path: candidate.path, status: 'failed', pluginName: null, confinementRoot });
      continue;
    }
    const incumbent = newest.get(candidate.pluginName);
    if (!incumbent || candidate.modifiedAtMs > incumbent.modifiedAtMs) newest.set(candidate.pluginName, candidate);
  }
  return [...failures, ...[...newest.values()].map(candidate => ({ path: candidate.path, status: 'ok' as const,
    pluginName: candidate.pluginName, confinementRoot }))];
}

type InternalFoundScanOptions = Readonly<{
  scopes?: ReadonlySet<FoundNativeSkillRoot['scope']>;
  targetRealpath?: string | null;
  computeDigests?: boolean;
}>;

/** Masking reads only the Agent's declared user/project roots; plugin-owned roots belong to Found. */
export function scanNativeSkillRoots(input: MaskingScanInput): Promise<NativeSkillScanV1>;
export function scanNativeSkillRoots(input: FoundNativeSkillScanInput): Promise<FoundNativeSkillScan>;
export async function scanNativeSkillRoots(input: MaskingScanInput | FoundNativeSkillScanInput): Promise<NativeSkillScanV1 | FoundNativeSkillScan> {
  if (input.purpose === 'found' && input.skillPath) {
    const targetRealpath = await realpath(input.skillPath).catch(() => null);
    if (targetRealpath === null) return { roots: [], items: [] };
    return runNativeSkillScan(input, { targetRealpath, computeDigests: true });
  }
  return runNativeSkillScan(input);
}

/** Single-skill authority lookup for Found downloads: avoids scanning/hashing unrelated skills or rescanning user/plugin roots on project paths. */
export async function findFoundNativeSkillForPath(input: Readonly<{
  home?: string;
  agents: FoundNativeSkillScanInput['agents'];
  skillPath: string;
  signal?: AbortSignal;
}>): Promise<Readonly<{ item: Omit<FoundNativeSkillItem, 'digest'>; contentRoot: string }> | null> {
  input.signal?.throwIfAborted();
  const targetRealpath = await realpath(input.skillPath).catch(() => null);
  input.signal?.throwIfAborted();
  if (targetRealpath === null) return null;
  const defaultScan = await runNativeSkillScan(
    { purpose: 'found', home: input.home, agents: input.agents, skillPath: input.skillPath, signal: input.signal },
    { scopes: new Set(['user', 'plugin']), targetRealpath, computeDigests: false },
  ) as FoundNativeSkillScan;
  input.signal?.throwIfAborted();
  const defaultMatch = defaultScan.items.find(item => canonicalAbsolutePathsEqual(item.path, input.skillPath));
  if (defaultMatch) return { item: defaultMatch, contentRoot: targetRealpath };
  // A user root that already owns this physical directory shadows project roots in declaration order.
  if (defaultScan.items.some(item => item.scope === 'user')) return null;
  const projectScan = await runNativeSkillScan(
    { purpose: 'found', home: input.home, agents: input.agents, directory: dirname(input.skillPath), skillPath: input.skillPath, signal: input.signal },
    { scopes: new Set(['project']), targetRealpath, computeDigests: false },
  ) as FoundNativeSkillScan;
  input.signal?.throwIfAborted();
  const projectMatch = projectScan.items.find(item => canonicalAbsolutePathsEqual(item.path, input.skillPath));
  return projectMatch ? { item: projectMatch, contentRoot: targetRealpath } : null;
}

async function runNativeSkillScan(
  input: MaskingScanInput | FoundNativeSkillScanInput,
  internal?: InternalFoundScanOptions,
): Promise<NativeSkillScanV1 | FoundNativeSkillScan> {
  const agents = input.purpose === 'found' ? input.agents : [{ agentId: '', nativeRoots: input.nativeRoots }];
  const environment = sessionProcessEnvironment();
  const workingDirectory = sessionWorkingDirectory();
  const home = input.home ?? resolveHomeDirFromEnvironment(environment);
  const projectOnly = input.home === null;
  const permissionSkipped = (error: unknown) => projectOnly && isPermissionError(error);
  const pathEnvironment = { ...environment, HOME: home, USERPROFILE: home };
  const projectDirectory = input.directory ? resolve(workingDirectory, expandHomeDirPath(input.directory, pathEnvironment)) : workingDirectory;
  const roots = new Map<string, ScanRoot>();
  const failed: string[] = [];
  const serviceHomes = input.purpose !== 'found' && projectOnly && input.nativeRoots?.project?.length
    ? await Promise.all([...new Set([homedir(), home])].map(path => realpath(path).catch(() => path)))
    : [];
  const atOrAboveServiceHome = (directory: string) =>
    serviceHomes.some(serviceHome => isCanonicalAbsolutePathInsideRoot(directory, serviceHome));

  async function checkProjectDirectory(directory: string): Promise<'scan' | 'missing' | 'stop'> {
    if (serviceHomes.length === 0) return 'scan';
    if (atOrAboveServiceHome(directory)) return 'stop';
    try {
      return atOrAboveServiceHome(await realpath(directory)) ? 'stop' : 'scan';
    } catch (error) {
      if (isAbsentSkillEntry(error)) return 'missing';
      if (!permissionSkipped(error)) failed.push(directory);
      return 'stop';
    }
  }
  const includeScope = (scope: FoundNativeSkillRoot['scope']) => !internal?.scopes || internal.scopes.has(scope);
  function addRoot(path: string, scope: ScanRoot['scope'], agentIds: readonly string[], options?: Partial<Pick<ScanRoot, 'status' | 'pluginName' | 'confinementRoot' | 'layout'>>) {
    const key = resolve(path);
    let root = roots.get(key);
    if (!root) {
      root = { path, scope, agents: [], status: 'ok', pluginName: null, ...options };
      roots.set(key, root);
    } else if (options?.status === 'failed') root.status = 'failed';
    for (const agentId of agentIds) if (agentId && !root.agents.includes(agentId)) root.agents.push(agentId);
  }
  if (!projectOnly && includeScope('user')) {
    for (const agent of agents) for (const segments of agent.nativeRoots?.user ?? []) addRoot(join(home, ...segments), 'user', [agent.agentId]);
  }
  if (input.purpose !== 'found') for (const extra of input.additionalProjectDirectories ?? []) {
    if (projectOnly && isHomeDirPath(extra)) continue;
    const directory = resolve(projectDirectory, expandHomeDirPath(extra, pathEnvironment));
    if (projectOnly && await checkProjectDirectory(directory) !== 'scan') continue;
    for (const segments of input.nativeRoots?.project ?? []) addRoot(join(directory, ...segments), 'project', []);
  }
  if (input.directory && includeScope('project')) {
    let directory = projectDirectory;
    while (true) {
      const decision = projectOnly ? await checkProjectDirectory(directory) : 'scan';
      if (decision === 'stop') break;
      if (decision === 'scan') {
        for (const agent of agents) for (const segments of agent.nativeRoots?.project ?? []) addRoot(join(directory, ...segments), 'project', [agent.agentId]);
        try { await lstat(join(directory, '.git')); break; }
        catch (error) {
          if (permissionSkipped(error)) break;
          if (!missing(error)) {
            failed.push(directory);
            if (input.purpose === 'found') addRoot(directory, 'project', agents.filter(agent => agent.nativeRoots?.project?.length).map(agent => agent.agentId), { status: 'failed' });
            break;
          }
        }
      }
      const parent = dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
  }
  if (input.purpose === 'found' && includeScope('plugin')) {
    const resolved = await Promise.all(input.agents.map(async agent => {
      try {
        const pluginRoots = await agent.resolveNativePluginSkillRoots?.({
          homeDirectory: home, directory: input.directory, skillPath: input.skillPath, signal: input.signal,
        });
        return { agent, ok: true as const, pluginRoots };
      } catch {
        input.signal?.throwIfAborted();
        return { agent, ok: false as const };
      }
    }));
    input.signal?.throwIfAborted();
    const patterns = new Map<string, { pattern: readonly string[]; agentIds: string[] }>();
    for (const entry of resolved) {
      const { agent } = entry;
      if (!entry.ok) {
        // Failure cannot fall back to a cache inventory that lacks installed/enabled authority.
        addRoot(home, 'plugin', [agent.agentId], { status: 'failed' });
        continue;
      }
      if (entry.pluginRoots !== undefined) {
        for (const root of entry.pluginRoots) addRoot(root.path, 'plugin', [agent.agentId], root);
        continue;
      }
      for (const pattern of agent.nativeRoots?.plugin ?? []) {
        const key = JSON.stringify(pattern);
        let declaration = patterns.get(key);
        if (!declaration) {
          declaration = { pattern, agentIds: [] };
          patterns.set(key, declaration);
        }
        if (!declaration.agentIds.includes(agent.agentId)) declaration.agentIds.push(agent.agentId);
      }
    }
    const expandedPatternRoots = await Promise.all([...patterns.values()].map(async ({ pattern, agentIds }) => ({
      agentIds,
      expanded: await expandPluginRoots(home, pattern),
    })));
    input.signal?.throwIfAborted();
    for (const { agentIds, expanded } of expandedPatternRoots) {
      for (const root of expanded) addRoot(root.path, 'plugin', agentIds, root);
    }
  }
  function markRootFailed(root: ScanRoot): void {
    root.status = 'failed';
    if (!failed.includes(root.path)) failed.push(root.path);
  }
  const targetRealpath = internal?.targetRealpath ?? null;
  const computeDigests = internal?.computeDigests !== false;
  const names: Array<{ name: string; path: string; root: string }> = [];
  const items: Array<Omit<FoundNativeSkillItem, 'agents'> & { agents: string[] }> = [];
  const physicalItems = new Map<string, (typeof items)[number]>();
  const physicalNames = new Set<string>();
  // Root directory and candidate reads are independent across roots. Start them
  // concurrently, then merge in declaration and filename order so the first
  // physical alias still supplies the skill's presentation.
  const scannedRoots = await Promise.all([...roots.values()].map(async root => {
    if (root.status === 'failed') return { root, candidates: [] as const };
    let children: string[] | null;
    try {
      children = root.layout === 'skill' ? [''] : await readdir(root.path);
    } catch (error) {
      if (permissionSkipped(error)) return { root, candidates: [] as const };
      if (missing(error)) {
        // Existing broken aliases must be reported as failed roots.
        try { await lstat(root.path); children = null; }
        catch (metadataError) { children = missing(metadataError) || permissionSkipped(metadataError) ? [] : null; }
      } else {
        children = null;
      }
    }
    if (children === null) return { root, candidates: null };
    const candidates = await Promise.all(children.sort().map(async child => {
      const skillDirectory = join(root.path, child);
      const path = join(skillDirectory, 'SKILL.md');
      try {
        const contentRoot = await resolveContentRoot(skillDirectory, root.confinementRoot);
        if (targetRealpath !== null && contentRoot !== targetRealpath) return null;
        if (root.confinementRoot) await resolveContentRoot(path, root.confinementRoot);
        // Follow native links, rejecting special entries before the content read.
        if (!(await stat(path)).isFile()) throw new Error('Native skill entry is not a regular file');
        const skillMdBuffer = await readFile(path);
        const frontmatter = readSkillFrontmatterV1(skillMdBuffer.toString('utf8'));
        // Native Agents may accept names outside the library's authoring pattern.
        const name = frontmatter.name ?? (child || basename(skillDirectory));
        return { name, path, contentRoot, skillDirectory, frontmatter, skillMdBuffer };
      } catch (error) {
        return isAbsentSkillEntry(error) || permissionSkipped(error) ? null : 'failed' as const;
      }
    }));
    return { root, candidates };
  }));
  const digestPromises = input.purpose === 'found' && computeDigests
    ? new Map<string, Promise<{ ok: true; digest: string } | { ok: false; error: unknown }>>()
    : null;
  if (digestPromises) {
    for (const { candidates } of scannedRoots) {
      if (!candidates) continue;
      for (const candidate of candidates) {
        if (!candidate || candidate === 'failed' || digestPromises.has(candidate.contentRoot)) continue;
        const preloaded = new Map<string, Buffer>([['SKILL.md', candidate.skillMdBuffer]]);
        digestPromises.set(
          candidate.contentRoot,
          computePromptBundleDirectoryDigestAsync(candidate.contentRoot, preloaded).then(
            digest => ({ ok: true as const, digest }),
            error => ({ ok: false as const, error }),
          ),
        );
      }
    }
  }
  for (const { root, candidates } of scannedRoots) {
    if (candidates === null) {
      markRootFailed(root);
      continue;
    }
    for (const candidate of candidates) {
      if (!candidate) continue;
      if (candidate === 'failed') {
        markRootFailed(root);
        continue;
      }
      const { name, path, contentRoot, skillDirectory, frontmatter } = candidate;
      try {
        if (!physicalNames.has(contentRoot)) { names.push({ name, path, root: root.path }); physicalNames.add(contentRoot); }
        if (input.purpose === 'found') {
          // Plugin provenance remains distinct from user/project masking identity.
          const key = JSON.stringify([contentRoot, root.scope === 'plugin' ? 'plugin' : 'native', root.pluginName]);
          const existing = physicalItems.get(key);
          if (existing) {
            for (const agent of root.agents) if (!existing.agents.includes(agent)) existing.agents.push(agent);
          } else {
            let digest = '';
            if (computeDigests) {
              const computed = await digestPromises!.get(contentRoot)!;
              if (!computed.ok) throw computed.error;
              digest = computed.digest;
            }
            const item = { name, description: frontmatter.description ?? null, path: skillDirectory, userInvocable: frontmatter.userInvocable,
              digest,
              agents: [...root.agents], scope: root.scope, pluginOwned: root.pluginName === null ? null : { pluginName: root.pluginName } };
            items.push(item); physicalItems.set(key, item);
          }
        }
      } catch (error) {
        if (!isAbsentSkillEntry(error)) markRootFailed(root);
      }
    }
  }
  if (input.purpose === 'found') return { roots: [...roots.values()].map(({ path, scope, agents, status }) => ({ path, scope, agents, status })), items };
  return failed.length > 0 ? { status: 'failed', roots: [...new Set(failed)], names } : { status: 'ok', names };
}
