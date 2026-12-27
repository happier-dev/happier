import { PluginError } from '@happier-dev/plugin-sdk';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { canonicalizePathSync, expandHomePath, resolveHomeDirFromEnvironment } from '@happier-dev/plugin-sdk/fs';
import type { DetectedMcpServerV1, DiscoveryWarning as McpDiscoveryWarningV1 } from '@happier-dev/plugin-sdk/mcp';
import { CLAUDE_CONFIG_DIR_ENV_KEYS, resolveClaudeConfigDirOverride } from '../environment.js';
import { resolveClaudeProjectScope } from '../projectScope.js';

const CLAUDE_MCP_CONFIG_ENV_KEYS = ['HOME', 'USERPROFILE', ...CLAUDE_CONFIG_DIR_ENV_KEYS] as const;

export type ReadClaudeMcpConfigServersResult = Readonly<{
    servers: ReadonlyArray<DetectedMcpServerV1>;
    warnings: ReadonlyArray<McpDiscoveryWarningV1>;
}>;

function record(value: unknown): Readonly<Record<string, unknown>> {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : {};
}

function stringArray(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}

export async function readClaudeMcpConfigServers(params: Readonly<{
    directory: string | null;
    env?: NodeJS.ProcessEnv;
    exec?: Pick<ExecService, 'readEnvironment'>;
}>): Promise<ReadClaudeMcpConfigServersResult> {
    if (params.env === undefined && params.exec && !params.exec.readEnvironment) {
        throw new PluginError({ code: 'plugin_service_unavailable', message: 'Inherited invocation environment is unavailable.' });
    }
    const env = params.env ?? params.exec?.readEnvironment?.(CLAUDE_MCP_CONFIG_ENV_KEYS) ?? process.env;
    const home = resolveHomeDirFromEnvironment(env);
    const override = resolveClaudeConfigDirOverride(env);
    const userPath = join(override ? expandHomePath(override, home) : home, '.claude.json');
    const warnings: McpDiscoveryWarningV1[] = [];
    function read(path: string): Readonly<Record<string, unknown>> {
        let text: string;
        try { text = readFileSync(path, 'utf8'); }
        catch (error) {
            if (record(error).code !== 'ENOENT') warnings.push({ provider: 'claude', code: 'read_failed', path });
            return {};
        }
        try { return record(JSON.parse(text)); }
        catch { warnings.push({ provider: 'claude', code: 'parse_failed', path }); return {}; }
    }
    const user = read(userPath);
    const absoluteDirectory = params.directory && (isAbsolute(params.directory) ? params.directory : expandHomePath(params.directory, home));
    const directory = absoluteDirectory ? canonicalizePathSync(absoluteDirectory) : null;
    const candidates: Array<{ source: DetectedMcpServerV1['source']; servers: Readonly<Record<string, unknown>>; shared?: true }> = [
        { source: { kind: 'user', path: userPath }, servers: record(user.mcpServers) },
    ];
    let disabled = new Set<string>();
    const disabledShared = new Set<string>();
    if (directory) {
        const { workspaceRoot, settingsRoot } = await resolveClaudeProjectScope(directory);
        const local = record(Object.entries(record(user.projects)).find(([path]) =>
            canonicalizePathSync(path) === settingsRoot)?.[1]);
        disabled = new Set(stringArray(local.disabledMcpServers));
        for (const name of stringArray(local.disabledMcpjsonServers)) disabledShared.add(name);
        for (const root of new Set([workspaceRoot, directory])) {
            for (const filename of ['settings.json', 'settings.local.json']) {
                const settings = read(join(root, '.claude', filename));
                for (const name of stringArray(settings.disabledMcpjsonServers)) disabledShared.add(name);
            }
        }
        const shared: typeof candidates = [];
        let current = directory;
        while (true) {
            const path = join(current, '.mcp.json');
            shared.push({ shared: true, source: { kind: 'project', path, workspaceRoot: current }, servers: record(read(path).mcpServers) });
            const parent = dirname(current);
            if (parent === current) break;
            current = parent;
        }
        // Each shared ancestor can contribute names. The closest shared definition wins a collision.
        candidates.push(...shared.reverse(), { source: { kind: 'project', path: userPath, workspaceRoot }, servers: record(local.mcpServers) });
    }
    const servers = new Map<string, DetectedMcpServerV1>();
    for (const { source, servers: configured, shared } of candidates) {
        for (const [name, config] of Object.entries(configured)) {
            const entry = record(config);
            // Claude writes type; retain the older transport spelling when type is absent.
            const transport = entry.type === undefined ? entry.transport : entry.type;
            const rejected = shared && disabledShared.has(name);
            const enabled = disabled.has(name) || rejected ? false : null;
            const envKeys = Object.keys(record(entry.env));
            // Claude falls back to the user definition when a project rejects a shared definition.
            // Keep a disabled shared row visible when there is no user definition to fall back to.
            const preferUser = rejected && servers.get(name)?.source.kind === 'user';
            if ((transport === undefined || transport === 'stdio') && typeof entry.command === 'string' && entry.command.trim()) {
                if (!preferUser) servers.set(name, { provider: 'claude', name, transport: 'stdio', stdio: { command: entry.command.trim(), args: stringArray(entry.args) }, envKeys, enabled, source });
            } else if ((transport === 'http' || transport === 'streamable-http' || transport === 'sse') && typeof entry.url === 'string' && entry.url.trim()) {
                if (!preferUser) servers.set(name, { provider: 'claude', name, transport: transport === 'sse' ? 'sse' : 'http', remote: { url: entry.url.trim(), headers: Object.keys(record(entry.headers)) }, envKeys, enabled, source });
            } else {
                warnings.push({ provider: 'claude', code: 'unsupported', path: source.path });
            }
        }
    }
    return { servers: [...servers.values()], warnings };
}
