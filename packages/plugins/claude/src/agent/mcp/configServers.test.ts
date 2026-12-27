import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readClaudeMcpConfigServers } from './configServers.js';

describe('readClaudeMcpConfigServers', () => {
    it.each([false, true])('reads native user, local and project scopes (config override: %s), preserving names but no values', async override => {
        const home = await mkdtemp(join(tmpdir(), 'happier-claude-native-'));
        try {
            const configRoot = join(home, 'alternate');
            const project = join(home, 'project');
            await mkdir(configRoot);
            await mkdir(join(project, '.claude'), { recursive: true });
            const path = join(override ? configRoot : home, '.claude.json');
            await writeFile(path, JSON.stringify({
                mcpServers: { user: { command: 'user-bridge', args: ['--stdio'], env: { API_KEY: 'private-native-value' } } },
                projects: { [project]: { mcpServers: { local: { type: 'sse', url: 'https://example.test/sse', headers: { Authorization: 'private-native-value' } } }, disabledMcpServers: ['user'] },
                    [join(home, 'another-project')]: { mcpServers: { unrelated: { command: 'unrelated' } } } },
            }));
            await writeFile(join(project, '.mcp.json'), JSON.stringify({ mcpServers: { shared: { type: 'http', url: 'https://example.test/mcp' } } }));
            await writeFile(join(project, '.claude', 'settings.json'), JSON.stringify({ mcpServers: { decoy: { command: 'not-native' } } }));
            const result = await readClaudeMcpConfigServers({ directory: project, env: { HOME: home, USERPROFILE: home, ...(override ? { CLAUDE_CONFIG_DIR: '~/alternate' } : {}) } });
            expect(result.warnings).toEqual([]);
            expect(result.servers).toEqual(expect.arrayContaining([
                expect.objectContaining({ name: 'user', transport: 'stdio', enabled: false, stdio: { command: 'user-bridge', args: ['--stdio'] }, envKeys: ['API_KEY'], source: { kind: 'user', path } }),
                expect.objectContaining({ name: 'local', transport: 'sse', remote: { url: 'https://example.test/sse', headers: ['Authorization'] }, source: { kind: 'project', path, workspaceRoot: project } }),
                expect.objectContaining({ name: 'shared', transport: 'http', source: { kind: 'project', path: join(project, '.mcp.json'), workspaceRoot: project } }),
            ]));
            expect(result.servers).toHaveLength(3);
            expect(JSON.stringify(result)).not.toContain('private-native-value');
        } finally { await rm(home, { recursive: true, force: true }); }
    });

    it('accepts the previously supported transport key without overriding the native type', async () => {
        const home = await mkdtemp(join(tmpdir(), 'happier-claude-legacy-mcp-'));
        try {
            await writeFile(join(home, '.claude.json'), JSON.stringify({ mcpServers: {
                legacy: { transport: 'sse', url: 'https://example.test/legacy' },
                native: { type: 'http', transport: 'sse', url: 'https://example.test/native' },
            } }));
            const result = await readClaudeMcpConfigServers({ directory: null, env: { HOME: home } });
            expect(result.warnings).toEqual([]);
            expect(result.servers).toMatchObject([
                { name: 'legacy', transport: 'sse', remote: { url: 'https://example.test/legacy' } },
                { name: 'native', transport: 'http', remote: { url: 'https://example.test/native' } },
            ]);
        } finally { await rm(home, { recursive: true, force: true }); }
    });

    it('uses the Git workspace local registration and the nearest shared config from the selected directory', async () => {
        const home = await mkdtemp(join(tmpdir(), 'happier-claude-workspace-mcp-'));
        try {
            const project = join(home, 'checkout');
            const nested = join(project, 'packages');
            const child = join(nested, 'child');
            const main = join(home, 'main-checkout');
            const worktreeMetadata = join(main, '.git', 'worktrees', 'checkout');
            const config = join(nested, '.mcp.json');
            const userConfig = join(home, '.claude.json');
            await mkdir(child, { recursive: true });
            await mkdir(worktreeMetadata, { recursive: true });
            await writeFile(join(project, '.git'), `gitdir: ${worktreeMetadata}\n`);
            await writeFile(join(worktreeMetadata, 'commondir'), '../..\n');
            await writeFile(join(worktreeMetadata, 'gitdir'), `${join(project, '.git')}\n`);
            await writeFile(join(home, '.mcp.json'), JSON.stringify({ mcpServers: { outer: { command: 'outer-tool' } } }));
            await writeFile(join(project, '.mcp.json'), JSON.stringify({ mcpServers: { shared: { command: 'root-shared' } } }));
            await writeFile(config, JSON.stringify({ mcpServers: { shared: { command: 'nested-tool' } } }));
            await writeFile(userConfig, JSON.stringify({ projects: {
                [main]: { mcpServers: { local: { command: 'main-tool' } } },
                [project]: { mcpServers: { local: { command: 'root-tool' } } },
                [child]: { mcpServers: { local: { command: 'child-tool' } } },
            } }));

            const result = await readClaudeMcpConfigServers({ directory: child, env: { HOME: home } });
            expect(result.warnings).toEqual([]);
            expect(result.servers).toMatchObject([
                { name: 'outer', source: { kind: 'project', path: join(home, '.mcp.json'), workspaceRoot: home } },
                { name: 'shared', stdio: { command: 'nested-tool' }, source: { kind: 'project', path: config, workspaceRoot: nested } },
                { name: 'local', stdio: { command: 'main-tool' }, source: { kind: 'project', path: userConfig, workspaceRoot: project } },
            ]);
        } finally { await rm(home, { recursive: true, force: true }); }
    });

    it('falls back to the native user config when the selected project rejects a shared definition', async () => {
        const home = await mkdtemp(join(tmpdir(), 'happier-claude-rejected-mcp-'));
        try {
            const project = join(home, 'checkout');
            const child = join(project, 'child');
            const config = join(project, '.mcp.json');
            const userPath = join(home, '.claude.json');
            await mkdir(join(project, '.git'), { recursive: true });
            await mkdir(join(project, '.claude'));
            await mkdir(join(child, '.claude'), { recursive: true });
            await writeFile(userPath, JSON.stringify({
                mcpServers: { fallback: { command: 'user-tool' }, disabled: { command: 'user-disabled' } },
                projects: { [project]: { disabledMcpjsonServers: ['private-block'], disabledMcpServers: ['disabled'] } },
            }));
            await writeFile(config, JSON.stringify({ mcpServers: {
                fallback: { command: 'shared-fallback' }, 'private-block': { command: 'shared-private' },
                'root-block': { command: 'shared-root' }, disabled: { command: 'shared-disabled' },
            } }));
            await writeFile(join(project, '.claude', 'settings.json'), JSON.stringify({ disabledMcpjsonServers: ['root-block'] }));
            await writeFile(join(child, '.claude', 'settings.local.json'), JSON.stringify({ disabledMcpjsonServers: ['fallback'] }));

            const result = await readClaudeMcpConfigServers({ directory: child, env: { HOME: home } });
            expect(result.warnings).toEqual([]);
            expect(result.servers).toMatchObject([
                { name: 'fallback', enabled: null, stdio: { command: 'user-tool' }, source: { kind: 'user', path: userPath } },
                { name: 'disabled', enabled: false, stdio: { command: 'shared-disabled' }, source: { kind: 'project', path: config, workspaceRoot: project } },
                { name: 'private-block', enabled: false, source: { workspaceRoot: project } },
                { name: 'root-block', enabled: false, source: { workspaceRoot: project } },
            ]);
        } finally { await rm(home, { recursive: true, force: true }); }
    });

    it('reports malformed native config instead of reporting a silently empty scan', async () => {
        const home = await mkdtemp(join(tmpdir(), 'happier-claude-native-'));
        try {
            await writeFile(join(home, '.claude.json'), '{');
            expect(await readClaudeMcpConfigServers({ directory: null, env: { HOME: home } })).toEqual({ servers: [], warnings: [{ provider: 'claude', code: 'parse_failed', path: join(home, '.claude.json') }] });
        } finally { await rm(home, { recursive: true, force: true }); }
    });
});
