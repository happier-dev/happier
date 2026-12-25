import { PluginError } from '@happier-dev/plugin-sdk';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { canonicalizePathSync, expandHomePath, resolveHomeDirFromEnvironment } from '@happier-dev/plugin-sdk/fs';

import type { DetectedMcpServerV1, DiscoveryWarning as McpDiscoveryWarningV1 } from '@happier-dev/plugin-sdk/mcp';

export const CODEX_MCP_CONFIG_ENV_KEYS = ['HOME', 'USERPROFILE', 'CODEX_HOME'] as const;

export type ReadCodexMcpConfigServersResult = Readonly<{
    servers: ReadonlyArray<DetectedMcpServerV1>;
    warnings: ReadonlyArray<McpDiscoveryWarningV1>;
}>;

export function resolveCodexHome(env: Readonly<Record<string, string | undefined>>): string {
    const codexHome = typeof env.CODEX_HOME === 'string' ? env.CODEX_HOME.trim() : '';
    const home = resolveHomeDirFromEnvironment(env);
    return codexHome ? expandHomePath(codexHome, home) : join(home, '.codex');
}

function readRecord(value: unknown): Readonly<Record<string, unknown>> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : null;
}

function readCodexConfig(env: Readonly<Record<string, string | undefined>>, path = join(resolveCodexHome(env), 'config.toml')): Readonly<{
    path: string;
    config: Readonly<Record<string, unknown>>;
    warnings: ReadonlyArray<McpDiscoveryWarningV1>;
}> {
    if (!existsSync(path)) return { path, config: {}, warnings: [] };
    let text: string;
    try {
        text = readFileSync(path, 'utf8');
    } catch {
        return { path, config: {}, warnings: [{ provider: 'codex', code: 'read_failed', path }] };
    }
    try {
        return { path, config: parseToml(text), warnings: [] };
    } catch {
        return { path, config: {}, warnings: [{ provider: 'codex', code: 'parse_failed', path }] };
    }
}

function readCodexMcpConfig(env: Readonly<Record<string, string | undefined>>, path?: string) {
    const { config, ...rest } = readCodexConfig(env, path);
    return { ...rest, entries: readRecord(config.mcp_servers) ?? {} };
}

/** The names a person's Codex config lets its shell commands see; empty when it doesn't limit them. */
export function readCodexShellIncludeOnlyFromConfigToml(env: Readonly<Record<string, string | undefined>>): readonly string[] {
    const names = readRecord(readCodexConfig(env).config.shell_environment_policy)?.include_only;
    return Array.isArray(names) ? names.filter((name): name is string => typeof name === 'string') : [];
}

/** The servers the user's Codex config declares, as quoted TOML keys with the transport each one uses. */
export function readCodexMcpServerKeysFromConfigToml(env: Readonly<Record<string, string | undefined>>): ReadonlyArray<Readonly<{
    key: string;
    transport: 'url' | 'command' | null;
}>> {
    return Object.entries(readCodexMcpConfig(env).entries).sort(([left], [right]) => (left < right ? -1 : 1)).map(([name, value]) => {
        const entry = readRecord(value);
        return {
            key: /^[A-Za-z0-9_-]+$/u.test(name) ? name : JSON.stringify(name),
            transport: entry && 'url' in entry ? 'url' : entry && 'command' in entry ? 'command' : null,
        };
    });
}

export async function readCodexMcpConfigServers(
    params: Readonly<{
        env?: Readonly<Record<string, string | undefined>>;
        exec?: Pick<ExecService, 'readEnvironment'>;
        directory?: string | null;
    }>,
): Promise<ReadCodexMcpConfigServersResult> {
    if (params.env === undefined && params.exec && !params.exec.readEnvironment) {
        throw new PluginError({ code: 'plugin_service_unavailable', message: 'Inherited invocation environment is unavailable.' });
    }
    const env = params.env ?? params.exec?.readEnvironment?.(CODEX_MCP_CONFIG_ENV_KEYS) ?? process.env;
    const selected = params.directory;
    const directory = selected?.trim()
        ? canonicalizePathSync(isAbsolute(selected) ? selected : expandHomePath(selected, resolveHomeDirFromEnvironment(env)))
        : null;
    const candidates = [{ kind: 'user' as const, parsed: readCodexMcpConfig(env) },
        ...(directory ? [{ kind: 'project' as const, parsed: readCodexMcpConfig(env, join(directory, '.codex', 'config.toml')) }] : [])];
    const servers = new Map<string, DetectedMcpServerV1>();
    for (const { kind, parsed } of candidates) {
        for (const [name, value] of Object.entries(parsed.entries)) {
            const entry = readRecord(value);
            if (!entry) continue;
            const source = { kind, path: parsed.path, ...(kind === 'project' && directory ? { workspaceRoot: directory } : {}) };
            const enabled = typeof entry.enabled === 'boolean' ? entry.enabled : null;
            if (typeof entry.url === 'string' && entry.url.trim()) {
                servers.set(name, {
                    provider: 'codex', name, transport: 'http',
                    remote: { url: entry.url.trim(), headers: [...new Set([
                        ...Object.keys(readRecord(entry.http_headers) ?? {}),
                        ...Object.keys(readRecord(entry.env_http_headers) ?? {}),
                        ...(typeof entry.bearer_token_env_var === 'string' ? ['Authorization'] : []),
                    ])] },
                    envKeys: [], enabled, source,
                });
                continue;
            }
            if (typeof entry.command !== 'string' || !entry.command.trim()) continue;
            const args = Array.isArray(entry.args) ? entry.args.filter((arg): arg is string => typeof arg === 'string') : [];
            const forwardedEnvKeys = Array.isArray(entry.env_vars) ? entry.env_vars.flatMap(value => {
                const key = typeof value === 'string' ? value : readRecord(value)?.name;
                return typeof key === 'string' ? [key] : [];
            }) : [];
            servers.set(name, {
                provider: 'codex',
                name,
                transport: 'stdio',
                stdio: { command: entry.command, args },
                envKeys: [...new Set([...Object.keys(readRecord(entry.env) ?? {}), ...forwardedEnvKeys])],
                enabled,
                source,
            });
        }
    }
    return { servers: [...servers.values()], warnings: candidates.flatMap(candidate => candidate.parsed.warnings) };
}
