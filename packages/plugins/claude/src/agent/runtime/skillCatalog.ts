import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { AgentSessionCatalogControl, AgentSessionOpenRequest, AgentSessionRuntimeContext, AgentSessionSkillDelivery, SkillCatalogItemV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { isCanonicalAbsolutePathInsideRoot } from '@happier-dev/plugin-sdk/fs';
import { readSkillFrontmatterV1 } from '@happier-dev/plugin-sdk/resources';
import { CLAUDE_NATIVE_CATALOG_COMMAND, parseClaudeNativeCatalogsOutput } from '../preflight/catalogs.js';
import { materializeClaudeMcpConfigArgsForSpawn } from '../mcp/materializeConfigArgs.js';
import { resolveClaudeNativePluginSkillRoots } from '../preflight/pluginSkillRoots.js';
import { resolveClaudeConfigDir } from '../environment.js';
import { buildClaudePluginDirArgs } from './pluginDirArgs.js';
import { readClaudeOtherVendorSource } from './connectedAccountKeys.js';
import { resolveClaudeLaunchSettingsOverlayArgs, readClaudeProviderSettingsEnv, resolveClaudeNativeBaseLaunchEnvironment } from './launchSettings.js';

function missing(error: unknown) {
  return Boolean(error && typeof error === 'object' && Reflect.get(error, 'code') === 'ENOENT');
}

/** Membership comes only from native initialization. Files supply source paths,
 * never an independent inventory or a replacement enablement decision.
 */
async function attachSourcePaths(items: readonly SkillCatalogItemV1[], request: AgentSessionOpenRequest, env: NodeJS.ProcessEnv) {
  if (items.length === 0) return [];
  const deliveredByNameAndPath = new Map<string, NonNullable<AgentSessionOpenRequest['skills']>['items'][number]>();
  for (const delivery of request.skills?.items ?? []) {
    const key = `happier:${delivery.name}\0${join(delivery.directory, 'SKILL.md')}`;
    if (!deliveredByNameAndPath.has(key)) deliveredByNameAndPath.set(key, delivery);
  }
  const itemsByName = new Map<string, SkillCatalogItemV1[]>();
  let needsPathLookup = false;
  for (const item of items) {
    if (!item.path) needsPathLookup = true;
    const list = itemsByName.get(item.name);
    if (list) list.push(item);
    else itemsByName.set(item.name, [item]);
  }
  const paths = new Map<string, Set<string>>();
  if (needsPathLookup) {
    type Root = Readonly<{ path: string; prefix: string; source: 'user' | 'project' | 'plugin'; single?: boolean; confinementRoot?: string }>;
    const roots: Root[] = [{ path: join(resolveClaudeConfigDir(env), 'skills'), prefix: '', source: 'user' }];
    for (let directory = request.cwd;;) {
      roots.push({ path: join(directory, '.claude', 'skills'), prefix: '', source: 'project' });
      const parent = dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
    if (request.skills) roots.push({ path: request.skills.skillsRoot, prefix: 'happier:', source: 'plugin' });
    const home = env.HOME ?? env.USERPROFILE;
    if (home) for (const root of await resolveClaudeNativePluginSkillRoots({ homeDirectory: home, directory: request.cwd }, env)) {
      if (root.status !== 'ok') continue;
      roots.push({ path: root.path, prefix: `${root.pluginName}:`, source: 'plugin', single: root.layout === 'skill', confinementRoot: root.confinementRoot });
    }
    const matchesByRoot = await Promise.all(roots.map(async (root) => {
      let directories: readonly string[];
      try { directories = root.single ? [root.path] : (await readdir(root.path)).map(name => join(root.path, name)); }
      catch (error) { if (missing(error)) return []; throw error; }
      const confinementRealPath = root.confinementRoot ? await realpath(root.confinementRoot).catch((error) => {
        if (missing(error) || (error && typeof error === 'object' && Reflect.get(error, 'code') === 'ENOTDIR')) return null;
        throw error;
      }) : undefined;
      if (root.confinementRoot && confinementRealPath === null) return [];
      const matches = await Promise.all(directories.map(async (directory) => {
        const file = join(directory, 'SKILL.md');
        try {
          if (!(await stat(file)).isFile()) return null;
          const path = await realpath(file);
          if (confinementRealPath && !isCanonicalAbsolutePathInsideRoot(confinementRealPath, path)) return null;
          const name = `${root.prefix}${readSkillFrontmatterV1(await readFile(file, 'utf8')).name ?? basename(directory)}`;
          const item = itemsByName.get(name)?.find(candidate => !/\((?:user|project)\)$/.test(candidate.description ?? '')
            || candidate.description!.endsWith(`(${root.source})`));
          if (!item || item.path) return null;
          return { itemId: item.id, file };
        } catch (error) {
          if (missing(error) || (error && typeof error === 'object' && Reflect.get(error, 'code') === 'ENOTDIR')) return null;
          throw error;
        }
      }));
      return matches.filter((match): match is Readonly<{ itemId: string; file: string }> => match !== null);
    }));
    for (const matches of matchesByRoot) {
      for (const { itemId, file } of matches) {
        const candidates = paths.get(itemId) ?? new Set<string>();
        // Preserve the native reference path for host-owned linked delivery trees.
        // Installed plugin confinement above still checks the physical destination.
        candidates.add(file);
        paths.set(itemId, candidates);
      }
    }
  }
  return items.map(item => {
    const candidates = paths.get(item.id);
    // Native versions that omit provenance cannot disambiguate two physical sources.
    const resolved = !item.path && candidates?.size === 1 ? { ...item, path: [...candidates][0]! } : item;
    const delivered = resolved.path ? deliveredByNameAndPath.get(`${item.name}\0${resolved.path}`) : undefined;
    return delivered ? { ...resolved, id: delivered.skillId, origin: 'happier' as const } : resolved;
  });
}

export async function readClaudeSessionNativeCatalog(
  launch: AgentSessionOpenRequest,
  context: Pick<AgentSessionRuntimeContext, 'services'>,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const env = resolveClaudeNativeBaseLaunchEnvironment({ launchEnvironment: launch.launchEnvironment, exec: context.services.exec });
  const command = CLAUDE_NATIVE_CATALOG_COMMAND;
  const [snapshot, resolved] = await Promise.all([
    context.services.settings.forScope({ kind: 'account' }).snapshot(),
    context.services.exec.systemTools.resolve({ toolId: command.toolId, purpose: 'Read Claude Session command and skill catalog', cwd: launch.cwd, signal }),
  ]);
  const values = snapshot.values;
  const otherVendor = readClaudeOtherVendorSource(launch);
  const prepared = command.prepareCommand({ accountSettings: null, environment: {}, pluginSettings: { account: values } });
  // The settings travel in this start's private file, as for every other Claude start.
  const launchArgs = materializeClaudeMcpConfigArgsForSpawn(resolveClaudeLaunchSettingsOverlayArgs({
    args: [...prepared.args, ...buildClaudePluginDirArgs({ skills: launch.skills })],
    interactionKind: 'noninteractive_sdk', permissionMode: null, launchSettings: {}, launchEnv: env,
    cwd: launch.cwd,
    ...(otherVendor ? { providerSettingsEnv: await readClaudeProviderSettingsEnv(env, otherVendor, launch.cwd) } : {}),
    skillOverrides: Object.fromEntries((launch.skills?.nativeDisables ?? []).map(item => [item.name, 'off' as const])),
  }), message => context.services.logger.warn(message), ['--settings']);
  let result;
  try {
    result = await context.services.exec.run({ executable: resolved.executable,
      args: launchArgs.args, cwd: launch.cwd, env,
      stdin: new TextEncoder().encode(command.stdin),
    }, { signal });
  } finally {
    // A file left behind is already reported and doesn't change the list.
    await Promise.resolve().then(launchArgs.cleanup).catch(() => undefined);
  }
  const exitCode = result.termination.observed.kind === 'exit' ? result.termination.observed.exitCode : null;
  const native = parseClaudeNativeCatalogsOutput({ ok: exitCode === 0, exitCode,
    stdout: new TextDecoder().decode(result.stdout), stderr: new TextDecoder().decode(result.stderr) });
  return { native, env };
}

export function createClaudeSessionSkillCatalog() {
  const launches = new Map<string, { request: AgentSessionOpenRequest }>();
  const control: AgentSessionCatalogControl = {
    async list(request, context, options) {
      if (request.kind !== 'skills') return { status: 'unsupported', diagnostic: { code: 'claude_vendor_catalog_unsupported', severity: 'error', message: 'Claude does not expose a vendor plugin mention catalog.' } };
      const launch = launches.get(context.session.id)?.request;
      if (!launch) return { status: 'unavailable', retryable: true, diagnostic: { code: 'claude_skill_catalog_unavailable', severity: 'error', message: 'Claude Session is unavailable.' } };
      const signal = options?.signal ?? context.signal;
      try {
        signal?.throwIfAborted();
        const { native, env } = await readClaudeSessionNativeCatalog(launch, context, signal);
        const items = await attachSourcePaths(native.skills, launch, env);
        signal?.throwIfAborted();
        return { status: 'ok', kind: 'skills', items };
      } catch {
        return { status: 'unavailable', retryable: true, diagnostic: { code: 'claude_skill_catalog_read_failed', severity: 'error', message: 'Claude Session skill catalog could not be read.' } };
      }
    },
  };
  return { control, bind(request: AgentSessionOpenRequest) {
    const binding = { request };
    launches.set(request.sessionId, binding);
    return {
      updateSkills(skills: AgentSessionSkillDelivery) {
        binding.request = { ...binding.request, skills: { ...skills, nativeDisables: request.skills?.nativeDisables ?? [] } };
      },
      dispose() { if (launches.get(request.sessionId) === binding) launches.delete(request.sessionId); },
    };
  } };
}
