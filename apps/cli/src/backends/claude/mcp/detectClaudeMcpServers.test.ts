import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { detectClaudeMcpServers } from './detectClaudeMcpServers';

describe('detectClaudeMcpServers', () => {
  it('reads the default Claude settings.json from the provided env HOME when no override is configured', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-claude-mcp-home-'));
    const settingsPath = join(root, '.claude', 'settings.json');
    await mkdir(join(root, '.claude'), { recursive: true });
    await writeFile(settingsPath, JSON.stringify({
      mcpServers: {
        alpha: {
          command: 'node',
          args: ['server.js'],
          env: { TOKEN: 'x' },
        },
      },
    }), 'utf8');

    const result = await detectClaudeMcpServers({
      directory: null,
      env: {
        HOME: root,
      },
    });

    expect(result.warnings).toEqual([]);
    expect(result.servers).toEqual([
      {
        provider: 'claude',
        name: 'alpha',
        transport: 'stdio',
        stdio: {
          command: 'node',
          args: ['server.js'],
        },
        envKeys: ['TOKEN'],
        enabled: null,
        source: {
          kind: 'user',
          path: settingsPath,
        },
      },
    ]);
  });

  it('reads user and local scope servers added via `claude mcp add` from ~/.claude.json', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-claude-mcp-home-'));
    const project = await mkdtemp(join(tmpdir(), 'happier-claude-mcp-project-'));
    const rootConfigPath = join(home, '.claude.json');
    await writeFile(rootConfigPath, JSON.stringify({
      numStartups: 3,
      mcpServers: {
        wiki: {
          type: 'http',
          url: 'http://10.0.0.1:3020/wiki/mcp',
          headersHelper: '/home/u/.config/mcp/headers.sh',
        },
      },
      projects: {
        [project]: {
          mcpServers: {
            events: { type: 'sse', url: 'http://10.0.0.1:3020/events/sse', headers: { Authorization: 'Bearer x' } },
          },
        },
        '/some/other/project': {
          mcpServers: { unrelated: { command: 'other' } },
        },
      },
    }), 'utf8');

    const result = await detectClaudeMcpServers({ directory: project, env: { HOME: home } });

    expect(result.warnings).toEqual([]);
    expect(result.servers).toEqual([
      {
        provider: 'claude',
        name: 'wiki',
        transport: 'http',
        remote: { url: 'http://10.0.0.1:3020/wiki/mcp', headers: [] },
        envKeys: [],
        enabled: null,
        source: { kind: 'user', path: rootConfigPath },
      },
      {
        provider: 'claude',
        name: 'events',
        transport: 'sse',
        remote: { url: 'http://10.0.0.1:3020/events/sse', headers: ['Authorization'] },
        envKeys: [],
        enabled: null,
        source: { kind: 'project', path: rootConfigPath, workspaceRoot: project },
      },
    ]);
  });

  it('reads .claude.json from CLAUDE_CONFIG_DIR when the config dir is overridden', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-claude-mcp-home-'));
    const configDir = await mkdtemp(join(tmpdir(), 'happier-claude-mcp-config-'));
    const rootConfigPath = join(configDir, '.claude.json');
    await writeFile(join(home, '.claude.json'), JSON.stringify({ mcpServers: { ignored: { command: 'x' } } }), 'utf8');
    await writeFile(rootConfigPath, JSON.stringify({ mcpServers: { alpha: { command: 'node' } } }), 'utf8');

    const result = await detectClaudeMcpServers({ directory: null, env: { HOME: home, CLAUDE_CONFIG_DIR: configDir } });

    expect(result.servers.map((s) => [s.name, s.source.path])).toEqual([['alpha', rootConfigPath]]);
  });

  it('reports an absolute workspaceRoot without trailing separators', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-claude-mcp-home-'));
    const project = await mkdtemp(join(tmpdir(), 'happier-claude-mcp-project-'));
    await writeFile(join(project, '.mcp.json'), JSON.stringify({ mcpServers: { docs: { command: 'node' } } }), 'utf8');

    const result = await detectClaudeMcpServers({ directory: `${project}/`, env: { HOME: home } });

    expect(result.servers.map((s) => s.source.workspaceRoot)).toEqual([project]);
  });

  it('reads project scope servers from <directory>/.mcp.json', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-claude-mcp-home-'));
    const project = await mkdtemp(join(tmpdir(), 'happier-claude-mcp-project-'));
    const mcpJsonPath = join(project, '.mcp.json');
    await writeFile(mcpJsonPath, JSON.stringify({
      mcpServers: { docs: { type: 'http', url: 'https://example.test/mcp' } },
    }), 'utf8');

    const result = await detectClaudeMcpServers({ directory: project, env: { HOME: home } });

    expect(result.warnings).toEqual([]);
    expect(result.servers).toEqual([
      {
        provider: 'claude',
        name: 'docs',
        transport: 'http',
        remote: { url: 'https://example.test/mcp', headers: [] },
        envKeys: [],
        enabled: null,
        source: { kind: 'project', path: mcpJsonPath, workspaceRoot: project },
      },
    ]);
  });

  it('reports a single parse warning for an unreadable ~/.claude.json', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-claude-mcp-home-'));
    const project = await mkdtemp(join(tmpdir(), 'happier-claude-mcp-project-'));
    const rootConfigPath = join(home, '.claude.json');
    await writeFile(rootConfigPath, '{not json', 'utf8');

    const result = await detectClaudeMcpServers({ directory: project, env: { HOME: home } });

    expect(result.servers).toEqual([]);
    expect(result.warnings).toEqual([{ provider: 'claude', code: 'parse_failed', path: rootConfigPath }]);
  });
});
