import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { resolveHomeDirFromEnvironment } from '@happier-dev/cli-common/providers';
import type { DaemonMcpServersDetectWarningV1, DetectedMcpServerV1 } from '@happier-dev/protocol';

import { createRealpathNormalizer } from '@/mcp/servers/createRealpathNormalizer';
import { inspectGitRepositoryIdentity } from '@/scm/backends/git/checkoutIdentity';

import { resolveClaudeConfigDirOverride } from '../utils/resolveClaudeConfigDirOverride';
import { resolveConfiguredClaudeConfigDir } from '../utils/resolveConfiguredClaudeConfigDir';

export type DetectClaudeMcpServersResult = Readonly<{
  servers: ReadonlyArray<DetectedMcpServerV1>;
  warnings: ReadonlyArray<DaemonMcpServersDetectWarningV1>;
}>;

function safeReadJson(path: string): { ok: true; value: unknown } | { ok: false; warning: DaemonMcpServersDetectWarningV1 } {
  try {
    const raw = readFileSync(path, 'utf8');
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false, warning: { provider: 'claude', code: 'parse_failed', path } };
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry === 'string') out.push(entry);
  }
  return out;
}

function normalizeRecordKeys(value: unknown): string[] {
  const record = asRecord(value);
  return record ? Object.keys(record) : [];
}

function normalizeDetectedServer(params: Readonly<{
  name: string;
  config: unknown;
  source: DetectedMcpServerV1['source'];
  disabled: boolean;
}>): DetectedMcpServerV1 | null {
  const obj = asRecord(params.config);
  if (!obj) return null;

  const common = {
    provider: 'claude',
    name: params.name,
    envKeys: normalizeRecordKeys(obj.env),
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : null,
    ...(params.disabled ? { disabledInSelectedDirectory: true } : {}),
    source: params.source,
  } satisfies Pick<DetectedMcpServerV1, 'provider' | 'name' | 'envKeys' | 'enabled' | 'disabledInSelectedDirectory' | 'source'>;

  const command = typeof obj.command === 'string' && obj.command.trim().length > 0 ? obj.command.trim() : null;
  const args = normalizeStringArray(obj.args);

  if (command) {
    return {
      ...common,
      transport: 'stdio',
      stdio: { command, args },
    };
  }

  const url = typeof obj.url === 'string' && obj.url.trim().length > 0 ? obj.url.trim() : null;
  if (!url) return null;
  // Claude Code writes the transport as `type` ("http" | "sse"); `transport` is kept for older entries.
  const transport = (obj.type ?? obj.transport) === 'sse' ? 'sse' : 'http';
  const headerKeys = normalizeRecordKeys(obj.headers);
  return {
    ...common,
    transport,
    remote: { url, headers: headerKeys },
  };
}

/**
 * Claude Code keeps `claude mcp add` servers in its root config file (`~/.claude.json`, or
 * `$CLAUDE_CONFIG_DIR/.claude.json` when the config dir is overridden), not in settings.json.
 */
function resolveClaudeRootConfigPath(env: NodeJS.ProcessEnv): string {
  const override = resolveClaudeConfigDirOverride(env);
  return join(override || resolveHomeDirFromEnvironment(env), '.claude.json');
}

function readDetectedServers(
  config: Record<string, unknown> | null,
  source: DetectedMcpServerV1['source'],
  isDisabled: (name: string) => boolean,
): DetectedMcpServerV1[] {
  const entries = asRecord(config?.mcpServers) ?? asRecord(config?.mcp_servers);
  if (!entries) return [];
  const servers: DetectedMcpServerV1[] = [];
  for (const [rawName, serverConfig] of Object.entries(entries)) {
    const name = rawName.trim();
    if (!name) continue;
    const server = normalizeDetectedServer({ name, config: serverConfig, source, disabled: isDisabled(name) });
    if (server) servers.push(server);
  }
  return servers;
}

function listDirectoryAncestors(directory: string): string[] {
  const ancestors = [directory];
  for (let current = directory; dirname(current) !== current; current = dirname(current)) {
    ancestors.push(dirname(current));
  }
  return ancestors;
}

async function resolveClaudePrivateProjectKey(
  projectRoot: string,
  warnings: DaemonMcpServersDetectWarningV1[],
): Promise<string> {
  const gitMarker = join(projectRoot, '.git');
  try {
    // Linked checkouts use a .git file. Claude reads their private config through the main checkout key.
    if (!statSync(gitMarker, { throwIfNoEntry: false })?.isFile()) return projectRoot;
    return (await inspectGitRepositoryIdentity({ cwd: projectRoot }))?.rootPath ?? projectRoot;
  } catch {
    warnings.push({ provider: 'claude', code: 'read_failed', path: gitMarker });
    return projectRoot;
  }
}

export async function detectClaudeMcpServers(params: Readonly<{
  directory: string | null;
  env?: NodeJS.ProcessEnv;
}>): Promise<DetectClaudeMcpServersResult> {
  const env = params.env ?? process.env;
  const configDir = resolveConfiguredClaudeConfigDir({ env });
  const rootConfigPath = resolveClaudeRootConfigPath(env);
  const warnings: DaemonMcpServersDetectWarningV1[] = [];
  const readConfig = (path: string): Record<string, unknown> | null => {
    if (!existsSync(path)) return null;
    const parsed = safeReadJson(path);
    if (parsed.ok) return asRecord(parsed.value);
    warnings.push(parsed.warning);
    return null;
  };

  const normalizeDirectory = createRealpathNormalizer();
  const directory = typeof params.directory === 'string' && params.directory.trim() ? normalizeDirectory(params.directory) : null;
  const ancestors = directory ? listDirectoryAncestors(directory) : [];
  const gitRoot = ancestors.find(path => existsSync(join(path, '.git')));
  const projectRoot = gitRoot ?? directory;
  const rootConfig = readConfig(rootConfigPath);
  const projects = asRecord(rootConfig?.projects);
  const nativeKey = gitRoot && projects ? await resolveClaudePrivateProjectKey(gitRoot, warnings) : projectRoot;
  const privateKey = nativeKey && nativeKey !== projectRoot ? normalizeDirectory(nativeKey) : nativeKey;
  const localConfig = privateKey && nativeKey && projects
    ? asRecord(projects[privateKey] ?? projects[nativeKey])
    : null;

  const settingsByPath = new Map<string, DetectedMcpServerV1['source']>();
  const userSettingsPath = join(configDir, 'settings.json');
  settingsByPath.set(userSettingsPath, { kind: 'user', path: userSettingsPath });
  for (const workspaceRoot of [projectRoot, directory]) {
    if (!workspaceRoot) continue;
    for (const filename of ['settings.json', 'settings.local.json']) {
      const path = join(workspaceRoot, '.claude', filename);
      if (!settingsByPath.has(path)) settingsByPath.set(path, { kind: 'project', path, workspaceRoot });
    }
  }

  const disabled = new Set(normalizeStringArray(localConfig?.disabledMcpServers));
  const rejectedShared = new Set(normalizeStringArray(localConfig?.disabledMcpjsonServers));
  const isDisabled = (name: string) => disabled.has(name);
  const legacyServers: DetectedMcpServerV1[] = [];
  for (const source of settingsByPath.values()) {
    const settings = readConfig(source.path);
    for (const name of normalizeStringArray(settings?.disabledMcpjsonServers)) rejectedShared.add(name);
    legacyServers.push(...readDetectedServers(settings, source, isDisabled));
  }

  const projectServers = ancestors.reverse().flatMap(workspaceRoot => {
    const path = join(workspaceRoot, '.mcp.json');
    return readDetectedServers(readConfig(path), { kind: 'project', path, workspaceRoot }, name => isDisabled(name) || rejectedShared.has(name));
  });
  const userServers = readDetectedServers(rootConfig, { kind: 'user', path: rootConfigPath }, isDisabled);
  const localServers = projectRoot
    ? readDetectedServers(localConfig, { kind: 'project', path: rootConfigPath, workspaceRoot: projectRoot }, isDisabled)
    : [];

  // Preview takes the last definition for each name. Preserve lower-priority and rejected rows for import.
  return {
    servers: [
      ...legacyServers,
      ...projectServers.filter(server => rejectedShared.has(server.name)),
      ...userServers,
      ...projectServers.filter(server => !rejectedShared.has(server.name)),
      ...localServers,
    ],
    warnings,
  };
}
