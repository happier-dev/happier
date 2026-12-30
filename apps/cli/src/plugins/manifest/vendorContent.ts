import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { basename, isAbsolute, join, relative } from 'node:path';
import semver from 'semver';
import { z } from 'zod';
import { isPortableRelativePath } from '@happier-dev/protocol/filesystem/portablePathSegment';
import { PluginMcpServerContributionV1Schema } from '@happier-dev/protocol/plugins/contributions/mcp';
import { PluginWorkflowContributionV1Schema } from '@happier-dev/protocol/plugins/contributions/v2';
import type { PluginManifestV2 } from '@happier-dev/protocol/plugins/manifest/v2';
import type { PluginContentNotImportedV1 } from '@happier-dev/protocol/plugins/source-spec';
import { McpRemoteUrlV1Schema } from '@happier-dev/protocol/mcp/remoteUrlV1';
import { readSkillFrontmatterV1 } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';

type Fields = Record<string, unknown>;
type Contributions = NonNullable<PluginManifestV2['contributes']>;
type McpServers = NonNullable<NonNullable<Contributions['mcp']>['servers']>;
const agentPluginsV1 = 'https://agent-plugins.org/schemas/1.0.0/';
const happierExtension = 'dev.happier';
const portableManifest = z.object({
  $schema: z.literal(`${agentPluginsV1}plugin.schema.json`),
  name: z.string().min(1).max(64).regex(/^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/),
  version: z.string().optional(),
  description: z.string().optional(),
  author: z.strictObject({ name: z.string().optional(), email: z.string().optional(), url: z.string().optional() }).optional(),
  homepage: z.string().optional(),
  repository: z.string().optional(),
  license: z.string().optional(),
  keywords: z.array(z.string()).optional(),
  extensions: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
});
const layouts = [
  { manifest: 'plugin.json', mcp: 'mcp.json' },
  { manifest: '.claude-plugin/plugin.json', mcp: '.mcp.json' },
  { manifest: '.codex-plugin/plugin.json', mcp: '.mcp.json' },
  { manifest: '.cursor-plugin/plugin.json', mcp: '.mcp.json' },
] as const;

export type VendorContentProjection = Readonly<{
  manifest: PluginManifestV2;
  files: ReadonlyMap<string, string>;
  contentCounts: Readonly<{ skills: number; commands: number; agents: number; mcpServers: number }>;
  notImported: PluginContentNotImportedV1;
}>;

function fields(value: unknown): Fields | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : undefined;
}

async function confinedPath(root: string, path: string) {
  if (!isPortableRelativePath(path)) return null;
  try {
    const absolute = join(root, path);
    // Check lstat first so missing probes and direct symlinks reject without a redundant realpath syscall.
    const stat = await lstat(absolute);
    if (stat.isSymbolicLink()) return null;
    // Do not dereference a package link outside a person-selected root during preview.
    const actual = await realpath(absolute);
    const fromRoot = relative(root, actual);
    if (isAbsolute(fromRoot) || fromRoot === '..' || fromRoot.startsWith('../') || fromRoot.startsWith('..\\')) return null;
    return { absolute, stat };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function text(root: string, path: string): Promise<string | undefined> {
  const location = await confinedPath(root, path);
  return location?.stat.isFile() ? await readFile(location.absolute, 'utf8') : undefined;
}

async function directory(root: string, path: string) {
  const location = await confinedPath(root, path);
  return location?.stat.isDirectory() ? await readdir(location.absolute, { withFileTypes: true }) : [];
}

async function markdownFiles(root: string, folder: string): Promise<string[]> {
  const entries = await directory(root, folder);
  const parts = await Promise.all(entries.map(async (entry) => {
    const path = `${folder}/${entry.name}`;
    if (entry.isDirectory()) return markdownFiles(root, path);
    if (entry.isFile() && entry.name.endsWith('.md')) return [path];
    return [];
  }));
  return parts.flat();
}

function localId(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function readJson(raw: string | undefined): Fields | undefined {
  if (raw === undefined) return undefined;
  try { return fields(JSON.parse(raw)); } catch { return undefined; }
}

function admitHappierExtension(extensions: Fields | undefined, servers: McpServers, omissions: Set<string>) {
  const workflows: NonNullable<Contributions['workflows']> = [];
  for (const [namespace, raw] of Object.entries(extensions ?? {})) {
    const path = `extensions.${namespace}`;
    const extension = fields(raw);
    if (namespace !== happierExtension || !extension) {
      omissions.add(path);
      continue;
    }
    for (const key of Object.keys(extension)) if (key !== 'contributes') omissions.add(`${path}.${key}`);
    const contributes = fields(extension.contributes);
    if (extension.contributes !== undefined && !contributes) omissions.add(`${path}.contributes`);
    if (!contributes) continue;
    const contributionPath = `${path}.contributes`;
    for (const key of Object.keys(contributes)) {
      if (key !== 'workflows' && key !== 'mcp') omissions.add(`${contributionPath}.${key}`);
    }
    if (Array.isArray(contributes.workflows)) {
      for (const rawWorkflow of contributes.workflows) {
        const workflow = PluginWorkflowContributionV1Schema.safeParse(rawWorkflow);
        if (workflow.success && !workflows.some(existing => existing.id === workflow.data.id)) workflows.push(workflow.data);
        else omissions.add(`${contributionPath}.workflows`);
      }
    } else if (contributes.workflows !== undefined) omissions.add(`${contributionPath}.workflows`);

    const mcp = fields(contributes.mcp);
    if (contributes.mcp !== undefined && !mcp) omissions.add(`${contributionPath}.mcp`);
    if (!mcp) continue;
    for (const key of Object.keys(mcp)) if (key !== 'servers') omissions.add(`${contributionPath}.mcp.${key}`);
    const serverPath = `${contributionPath}.mcp.servers`;
    if (!Array.isArray(mcp.servers)) {
      if (mcp.servers !== undefined) omissions.add(serverPath);
      continue;
    }
    for (const rawServer of mcp.servers) {
      const parsed = PluginMcpServerContributionV1Schema.safeParse(rawServer);
      if (!parsed.success) {
        omissions.add(serverPath);
        continue;
      }
      const server = parsed.data;
      if (server.kind !== 'static' || server.transport.kind !== 'http' || server.transport.url.includes('${')) {
        omissions.add(serverPath);
        continue;
      }
      const index = servers.findIndex(existing => existing.id === server.id);
      const existing = servers[index];
      if (!existing) {
        servers.push(server);
      } else if (existing.kind === 'static' && existing.transport.kind === 'http' && existing.transport.url === server.transport.url) {
        if (server.transport.auth) servers[index] = { ...existing, transport: { ...existing.transport, auth: server.transport.auth } };
      } else {
        omissions.add(serverPath);
      }
    }
  }
  return workflows;
}

export async function projectVendorPluginContent(root: string, identity: string): Promise<VendorContentProjection | null> {
  let metadata: Fields | undefined;
  let mcpPath: string | undefined;
  let portable = false;
  const other = new Set<string>();
  // Wave 1: probe all 4 manifest layouts concurrently and pick the first match in canonical layout order.
  const layoutTexts = await Promise.all(layouts.map(layout => text(root, layout.manifest)));
  for (let index = 0; index < layouts.length; index++) {
    const layout = layouts[index]!;
    const raw = layoutTexts[index];
    if (raw === undefined) continue;
    const candidate = readJson(raw);
    if (layout.manifest === 'plugin.json' && (typeof candidate?.$schema !== 'string' || !candidate.$schema.startsWith('https://agent-plugins.org/'))) continue;
    if (!candidate || typeof candidate.name !== 'string' || !candidate.name.trim()) throw new Error(`Invalid vendor plugin manifest (${layout.manifest})`);
    if (layout.manifest === 'plugin.json') {
      if (candidate.$schema !== portableManifest.shape.$schema.value) throw new Error('Unsupported Agent Plugins specification version');
      const manifest = portableManifest.safeParse(candidate);
      if (!manifest.success) throw new Error(`Invalid Agent Plugins manifest (${manifest.error.issues[0]?.path.join('.') || 'plugin.json'})`);
      for (const key of Object.keys(candidate)) if (!Object.hasOwn(portableManifest.shape, key)) other.add(key);
      metadata = manifest.data;
    } else {
      metadata = candidate;
    }
    mcpPath = layout.mcp;
    portable = layout.manifest === 'plugin.json';
    break;
  }
  if (!metadata || !mcpPath || typeof metadata.name !== 'string') return null;

  const skills: NonNullable<Contributions['skills']> = [];
  const systemTools: NonNullable<Contributions['systemTools']> = [];
  const servers: McpServers = [];
  const files = new Map<string, string>();
  const skillIds = new Set<string>();
  const notImported = { hooks: 0, commands: 0, agents: 0, mcpServers: 0 };
  const appendSkill = (id: string, folder: string) => {
    if (!id || skillIds.has(id)) return false;
    skillIds.add(id);
    skills.push({ id, directory: folder });
    return true;
  };

  const families = ['commands', 'agents'] as const;
  const familyDeclarations = families.map((family) => {
    const rawDeclarations = Array.isArray(metadata[family]) ? metadata[family] : metadata[family] === undefined ? [] : [metadata[family]];
    const dirTargets: string[] = [];
    const items: Array<{ kind: 'invalid' } | { kind: 'file'; path: string } | { kind: 'dir'; dirIndex: number }> = [];
    for (const declaration of rawDeclarations) {
      if (typeof declaration !== 'string') { items.push({ kind: 'invalid' }); continue; }
      const path = declaration.replace(/^\.\//, '').replace(/\/$/, '');
      if (path.endsWith('.md')) items.push({ kind: 'file', path });
      else { items.push({ kind: 'dir', dirIndex: dirTargets.length }); dirTargets.push(path); }
    }
    return { family, dirTargets, items };
  });

  const nativeMcp = metadata.mcpServers;
  const extraMcpPath = typeof nativeMcp === 'string' ? nativeMcp.replace(/^\.\//, '') : undefined;

  // Wave 2: discover skills, commands, agents, MCP, hooks, and sentinel paths concurrently.
  const [skillEntries, familyDiscovery, rawMcp, rawHooks, ruleEntries, appSentinel, lspSentinel] = await Promise.all([
    directory(root, 'skills'),
    Promise.all(familyDeclarations.map(async ({ family, dirTargets }) => {
      const [defaultFiles, declaredDirFiles] = await Promise.all([
        markdownFiles(root, family),
        Promise.all(dirTargets.map(dir => markdownFiles(root, dir))),
      ]);
      return { defaultFiles, declaredDirFiles };
    })),
    text(root, extraMcpPath ?? mcpPath),
    metadata.hooks === undefined ? text(root, 'hooks/hooks.json') : Promise.resolve(undefined),
    directory(root, 'rules'),
    confinedPath(root, '.app.json'),
    confinedPath(root, '.lsp.json'),
  ]);

  const skillPaths = skillEntries.filter(entry => entry.isDirectory()).map(entry => `skills/${entry.name}`);
  const declaredSkills = Array.isArray(metadata.skills) ? metadata.skills : metadata.skills === undefined ? [] : [metadata.skills];
  for (const declaration of declaredSkills) {
    if (typeof declaration === 'string') skillPaths.push(declaration.replace(/^\.\//, '').replace(/\/SKILL\.md$/, '').replace(/\/$/, ''));
    else other.add('skills');
  }
  const uniqueSkillPaths = [...new Set(skillPaths)];

  const familyFileLists = familyDeclarations.map(({ family, items }, index) => {
    const discovered = familyDiscovery[index]!;
    const filesByPath = new Set(discovered.defaultFiles);
    for (const item of items) {
      if (item.kind === 'invalid') { notImported[family]++; continue; }
      if (item.kind === 'file') filesByPath.add(item.path);
      else {
        const found = discovered.declaredDirFiles[item.dirIndex]!;
        if (found.length === 0) notImported[family]++;
        for (const file of found) filesByPath.add(file);
      }
    }
    return { family, paths: [...filesByPath] };
  });

  // Wave 3: read all skill, command, and agent markdown files concurrently, then apply in deterministic order.
  const [skillMarkdowns, familyMarkdowns] = await Promise.all([
    Promise.all(uniqueSkillPaths.map(path => text(root, `${path}/SKILL.md`))),
    Promise.all(familyFileLists.map(({ paths }) => Promise.all(paths.map(path => text(root, path))))),
  ]);

  for (let index = 0; index < uniqueSkillPaths.length; index++) {
    const path = uniqueSkillPaths[index]!;
    const markdown = skillMarkdowns[index];
    if (!markdown || !appendSkill(localId(basename(path)), path)) other.add('skills');
  }

  const contentCounts = { skills: skills.length, commands: 0, agents: 0, mcpServers: 0 };
  for (let familyIndex = 0; familyIndex < familyFileLists.length; familyIndex++) {
    const { family, paths } = familyFileLists[familyIndex]!;
    const markdowns = familyMarkdowns[familyIndex]!;
    for (let index = 0; index < paths.length; index++) {
      const path = paths[index]!;
      const markdown = markdowns[index];
      const name = localId((path.startsWith(`${family}/`) ? path.slice(family.length + 1) : path).slice(0, -3));
      const id = `${family === 'commands' ? 'command' : 'agent'}-${name}`;
      const destination = `.happier-plugin/imported/${id}`;
      if (!markdown || !name || !appendSkill(id, destination)) { notImported[family]++; continue; }
      contentCounts[family]++;
      const description = readSkillFrontmatterV1(markdown).description || `${family === 'commands' ? 'Command' : 'Agent'}: ${basename(path, '.md')}`;
      files.set(`${destination}/SKILL.md`, `---\nname: ${id}\ndescription: ${JSON.stringify(description)}\n---\n${markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/u, '')}`);
    }
  }

  let mcpFile = readJson(rawMcp);
  if (portable && rawMcp !== undefined && (mcpFile?.$schema !== `${agentPluginsV1}mcp.schema.json` || !fields(mcpFile.mcpServers))) {
    notImported.mcpServers++;
    mcpFile = undefined;
  }
  const entries = { ...fields(mcpFile?.mcpServers ?? (portable ? undefined : mcpFile)), ...fields(nativeMcp) };
  const malformedDefaultNativeMcp = !portable && !extraMcpPath && rawMcp !== undefined && !mcpFile;
  if (malformedDefaultNativeMcp || (nativeMcp !== undefined && !fields(nativeMcp) && (!extraMcpPath || !mcpFile))) {
    notImported.mcpServers++;
  }
  for (const [name, raw] of Object.entries(entries)) {
    const entry = fields(raw);
    const id = localId(name);
    if (!id || !entry || servers.some(server => server.id === id)) { notImported.mcpServers++; continue; }
    const http = entry.type === 'streamable-http' || !portable && (entry.type === 'http' || entry.type === undefined);
    if (http && typeof entry.url === 'string' && !entry.url.includes('\${') && entry.headers === undefined
      && McpRemoteUrlV1Schema.safeParse(entry.url).success) {
      const vendorOAuth = portable ? undefined : fields(entry.oauth);
      // The existing Connected Services owner discovers and registers its own OAuth client.
      if (entry.oauth !== undefined && (!vendorOAuth || Object.keys(vendorOAuth).length > 0)) other.add(`mcpServers.${name}.oauth`);
      servers.push({ id, title: name, kind: 'static', transport: { kind: 'http', url: entry.url,
        ...(vendorOAuth ? { auth: { kind: 'oauth' } } : {}) } });
      continue;
    }
    const stdio = entry.type === 'stdio' || !portable && entry.type === undefined;
    if (stdio && typeof entry.command === 'string' && /^[\w.-]+$/.test(entry.command) && entry.env === undefined && entry.cwd === undefined
      && (entry.args === undefined || Array.isArray(entry.args) && entry.args.every(arg => typeof arg === 'string' && !arg.includes('\${') && !arg.includes('\0')))) {
      const toolId = `mcp-${id}`;
      systemTools.push({ id: toolId, title: name, executableNames: [entry.command] });
      servers.push({ id, title: name, kind: 'static', transport: { kind: 'stdio', executable: { kind: 'systemTool', id: toolId },
        ...(Array.isArray(entry.args) ? { args: entry.args } : {}) } });
      continue;
    }
    notImported.mcpServers++;
  }
  const workflows = admitHappierExtension(fields(metadata.extensions), servers, other);
  contentCounts.mcpServers = servers.length;
  const hooks = metadata.hooks ?? readJson(rawHooks)?.hooks;
  notImported.hooks = Array.isArray(hooks) ? hooks.length : Object.keys(fields(hooks) ?? {}).length || (hooks ? 1 : 0);
  for (const key of ['rules', 'lspServers', 'app', 'outputStyles'] as const) if (metadata[key] !== undefined) other.add(key);
  if (ruleEntries.length) other.add('rules');
  if (appSentinel) other.add('app');
  if (lspSentinel) other.add('lspServers');
  const id = createHash('sha256').update(identity).digest('hex');
  return {
    manifest: { schemaVersion: 2, id: `imported.${id}`, displayName: metadata.name.trim(),
      version: typeof metadata.version === 'string' && semver.valid(metadata.version) === metadata.version ? metadata.version : '0.0.0',
      ...(typeof metadata.description === 'string' ? { description: metadata.description } : {}),
      contributes: { skills, systemTools, mcp: { servers }, ...(workflows.length ? { workflows } : {}) } },
    files,
    contentCounts,
    notImported: { ...notImported, ...(other.size ? { other: [...other] } : {}) },
  };
}
