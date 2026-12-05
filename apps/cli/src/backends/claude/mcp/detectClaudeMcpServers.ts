import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { resolveHomeDirFromEnvironment } from '@happier-dev/cli-common/providers';
import type { DaemonMcpServersDetectWarningV1, DetectedMcpServerV1 } from '@happier-dev/protocol';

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

function readClaudeMcpServersFromSettingsJson(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const root = value as any;
  const direct = root.mcpServers;
  if (direct && typeof direct === 'object' && !Array.isArray(direct)) return direct;
  const legacy = root.mcp_servers;
  if (legacy && typeof legacy === 'object' && !Array.isArray(legacy)) return legacy;
  return null;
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
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  return Object.keys(value as Record<string, unknown>);
}

function normalizeDetectedServer(params: Readonly<{
  name: string;
  config: unknown;
  source: DetectedMcpServerV1['source'];
}>): DetectedMcpServerV1 | null {
  const cfg = params.config;
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return null;
  const obj = cfg as any;

  const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : null;

  const command = typeof obj.command === 'string' && obj.command.trim().length > 0 ? obj.command.trim() : null;
  const args = normalizeStringArray(obj.args);
  const envKeys = normalizeRecordKeys(obj.env);

  if (command) {
    return {
      provider: 'claude',
      name: params.name,
      transport: 'stdio',
      stdio: { command, args },
      envKeys,
      enabled,
      source: params.source,
    };
  }

  const url = typeof obj.url === 'string' && obj.url.trim().length > 0 ? obj.url.trim() : null;
  if (!url) return null;
  // Claude Code writes the transport as `type` ("http" | "sse"); `transport` is kept for older entries.
  const transport = (obj.type ?? obj.transport) === 'sse' ? 'sse' : 'http';
  const headerKeys = normalizeRecordKeys(obj.headers);
  return {
    provider: 'claude',
    name: params.name,
    transport,
    remote: { url, headers: headerKeys },
    envKeys,
    enabled,
    source: params.source,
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

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function readLocalScopeMcpServers(rootConfig: unknown, directory: string): unknown {
  const projects = asRecord(asRecord(rootConfig)?.projects);
  if (!projects) return null;
  return readClaudeMcpServersFromSettingsJson(projects[directory] ?? projects[resolve(directory)]);
}

type Candidate = Readonly<{
  kind: 'user' | 'project';
  path: string;
  read: (value: unknown) => unknown;
  workspaceRoot?: string;
}>;

export async function detectClaudeMcpServers(params: Readonly<{
  directory: string | null;
  env?: NodeJS.ProcessEnv;
}>): Promise<DetectClaudeMcpServersResult> {
  const env = params.env ?? process.env;
  const configDir = resolveConfiguredClaudeConfigDir({ env });
  const rootConfigPath = resolveClaudeRootConfigPath(env);

  const candidates: Candidate[] = [
    { kind: 'user', path: join(configDir, 'settings.json'), read: readClaudeMcpServersFromSettingsJson },
    { kind: 'user', path: rootConfigPath, read: readClaudeMcpServersFromSettingsJson },
  ];

  if (typeof params.directory === 'string' && params.directory.trim().length > 0) {
    const root = params.directory.trimStart(); // a directory name may end with a space
    // Report the project explicitly: it can't be derived from the shared ~/.claude.json path, and
    // path-based inference misreads dot-prefixed project directories (e.g. /work/.proj/.mcp.json).
    // Settings require an absolute, canonical workspace root (no relative input, no trailing separator).
    const workspaceRoot = resolve(root);
    const project = (path: string, read: Candidate['read']): Candidate => ({ kind: 'project', path, read, workspaceRoot });
    candidates.push(project(join(root, '.mcp.json'), readClaudeMcpServersFromSettingsJson));
    candidates.push(project(join(root, '.claude', 'settings.json'), readClaudeMcpServersFromSettingsJson));
    candidates.push(project(join(root, '.claude', 'settings.local.json'), readClaudeMcpServersFromSettingsJson));
    candidates.push(project(rootConfigPath, (value) => readLocalScopeMcpServers(value, root)));
  }

  const servers: DetectedMcpServerV1[] = [];
  const warnings: DaemonMcpServersDetectWarningV1[] = [];
  // `.claude.json` is a candidate twice (user scope + local scope); parse it once.
  const parsedByPath = new Map<string, ReturnType<typeof safeReadJson>>();

  for (const candidate of candidates) {
    if (!existsSync(candidate.path)) continue;
    let parsed = parsedByPath.get(candidate.path);
    if (!parsed) {
      parsed = safeReadJson(candidate.path);
      parsedByPath.set(candidate.path, parsed);
      if (!parsed.ok) warnings.push(parsed.warning);
    }
    if (!parsed.ok) continue;

    const rawServers = candidate.read(parsed.value);
    if (!rawServers || typeof rawServers !== 'object' || Array.isArray(rawServers)) continue;

    for (const [nameRaw, config] of Object.entries(rawServers as Record<string, unknown>)) {
      const name = typeof nameRaw === 'string' ? nameRaw.trim() : '';
      if (!name) continue;

      const detected = normalizeDetectedServer({
        name,
        config,
        source: candidate.workspaceRoot
          ? { kind: candidate.kind, path: candidate.path, workspaceRoot: candidate.workspaceRoot }
          : { kind: candidate.kind, path: candidate.path },
      });
      if (!detected) continue;
      servers.push(detected);
    }
  }

  return { servers, warnings };
}
