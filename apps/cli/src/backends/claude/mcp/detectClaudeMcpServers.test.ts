import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { mkdtemp, mkdir, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';

import { describe, expect, it } from 'vitest';

import { detectProviderMcpServers } from '@/mcp/providerDetection/detectProviderMcpServers';
import { resolveDetectedMcpPreviewEntries } from '@/mcp/preview/resolveDetectedMcpPreviewEntries';
import { withTempDir } from '@/testkit/fs/tempDir';

import { detectClaudeMcpServers } from './detectClaudeMcpServers';

const systemTempDir = realpathSync(tmpdir());
const runGit = promisify(execFile);

describe('detectClaudeMcpServers', () => {
  it('reads the default Claude settings.json from the provided env HOME when no override is configured', async () => {
    const root = await mkdtemp(join(systemTempDir, 'happier-claude-mcp-home-'));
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
    const home = await mkdtemp(join(systemTempDir, 'happier-claude-mcp-home-'));
    const project = await mkdtemp(join(systemTempDir, 'happier-claude-mcp-project-'));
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
    const home = await mkdtemp(join(systemTempDir, 'happier-claude-mcp-home-'));
    const configDir = await mkdtemp(join(systemTempDir, 'happier-claude-mcp-config-'));
    const rootConfigPath = join(configDir, '.claude.json');
    await writeFile(join(home, '.claude.json'), JSON.stringify({ mcpServers: { ignored: { command: 'x' } } }), 'utf8');
    await writeFile(rootConfigPath, JSON.stringify({ mcpServers: { alpha: { command: 'node' } } }), 'utf8');

    const result = await detectClaudeMcpServers({ directory: null, env: { HOME: home, CLAUDE_CONFIG_DIR: configDir } });

    expect(result.servers.map((s) => [s.name, s.source.path])).toEqual([['alpha', rootConfigPath]]);
  });

  it('reports an absolute workspaceRoot without trailing separators', async () => {
    const home = await mkdtemp(join(systemTempDir, 'happier-claude-mcp-home-'));
    const project = await mkdtemp(join(systemTempDir, 'happier-claude-mcp-project-'));
    await writeFile(join(project, '.mcp.json'), JSON.stringify({ mcpServers: { docs: { command: 'node' } } }), 'utf8');

    const result = await detectClaudeMcpServers({ directory: `${project}/`, env: { HOME: home } });

    expect(result.servers.map((s) => s.source.workspaceRoot)).toEqual([project]);
  });

  it('reads project scope servers from <directory>/.mcp.json', async () => {
    const home = await mkdtemp(join(systemTempDir, 'happier-claude-mcp-home-'));
    const project = await mkdtemp(join(systemTempDir, 'happier-claude-mcp-project-'));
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

  it('uses the closest shared definition and Git-root local config from a nested directory', async () => {
    const root = await mkdtemp(join(systemTempDir, 'happier-claude-mcp-scopes-'));
    const home = join(root, 'home');
    const parent = join(root, 'workspaces');
    const project = join(parent, 'repo');
    const selected = join(project, 'category', 'workspace');
    await mkdir(join(project, '.git'), { recursive: true });
    await mkdir(selected, { recursive: true });
    await mkdir(join(home, '.claude'), { recursive: true });
    await mkdir(join(selected, '.claude'), { recursive: true });
    const userPath = join(home, '.claude.json');
    const ancestorPath = join(parent, '.mcp.json');
    const projectPath = join(project, '.mcp.json');
    const selectedPath = join(selected, '.mcp.json');
    const legacyPath = join(selected, '.claude', 'settings.local.json');
    await writeFile(userPath, JSON.stringify({
      mcpServers: { nativeUser: { command: 'user' }, shared: { command: 'user' } },
      projects: {
        [project]: { mcpServers: { local: { command: 'local' } } },
        [selected]: { mcpServers: { unrelated: { command: 'selected-private' } } },
      },
    }));
    await writeFile(ancestorPath, JSON.stringify({
      mcpServers: { inherited: { command: 'outer-only' }, shared: { command: 'outer' } },
    }));
    await writeFile(projectPath, JSON.stringify({
      mcpServers: { fromGitRoot: { command: 'project-only' }, shared: { command: 'project' }, local: { command: 'project' } },
    }));
    await writeFile(selectedPath, JSON.stringify({ mcpServers: { shared: { command: 'selected' } } }));
    await writeFile(legacyPath, JSON.stringify({
      mcpServers: { legacy: { command: 'legacy' }, nativeUser: { command: 'legacy' }, shared: { enabled: false, command: 'legacy' } },
    }));

    const detected = await detectProviderMcpServers({ providers: ['claude'], directory: selected, env: { HOME: home } });

    expect(detected.warnings).toEqual([]);
    expect(detected.servers).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'inherited', source: { kind: 'project', path: ancestorPath, workspaceRoot: parent } }),
      expect.objectContaining({ name: 'fromGitRoot', source: { kind: 'project', path: projectPath, workspaceRoot: project } }),
      expect.objectContaining({ name: 'local', source: { kind: 'project', path: userPath, workspaceRoot: project } }),
      expect.objectContaining({ name: 'legacy', source: { kind: 'project', path: legacyPath, workspaceRoot: selected } }),
    ]));
    expect(detected.servers.map(server => server.name)).not.toContain('unrelated');
    expect(resolveDetectedMcpPreviewEntries({ agentId: 'claude', servers: detected.servers })
      .map(server => [server.name, server.sourcePath])).toEqual([
      ['fromGitRoot', projectPath], ['inherited', ancestorPath], ['legacy', legacyPath],
      ['local', userPath], ['nativeUser', userPath], ['shared', selectedPath],
    ]);
  });

  it('keeps disabled native definitions importable and falls back to native user scope for rejected shared servers', async () => {
    const root = await mkdtemp(join(systemTempDir, 'happier-claude-mcp-disabled-'));
    const home = join(root, 'home');
    const project = join(root, 'project');
    await mkdir(home);
    await mkdir(join(project, '.claude'), { recursive: true });
    const userPath = join(home, '.claude.json');
    await writeFile(userPath, JSON.stringify({
      mcpServers: { fallback: { command: 'user' }, disabled: { command: 'user' } },
      projects: {
        [project]: { disabledMcpServers: ['disabled'], mcpServers: { disabled: { command: 'local' } } },
      },
    }));
    await writeFile(join(project, '.claude', 'settings.local.json'), JSON.stringify({
      disabledMcpjsonServers: ['fallback', 'rejected'],
    }));
    const projectPath = join(project, '.mcp.json');
    await writeFile(projectPath, JSON.stringify({ mcpServers: {
      fallback: { command: 'project' }, rejected: { command: 'project' }, pending: { command: 'project' },
    } }));

    const detected = await detectClaudeMcpServers({ directory: project, env: { HOME: home } });

    expect(detected.servers).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'rejected', enabled: null, disabledInSelectedDirectory: true }),
      expect.objectContaining({ name: 'pending', enabled: null }),
      expect.objectContaining({ name: 'fallback', enabled: null, disabledInSelectedDirectory: true, source: expect.objectContaining({ path: projectPath }) }),
      expect.objectContaining({ name: 'disabled', enabled: null, disabledInSelectedDirectory: true, source: expect.objectContaining({ kind: 'project' }) }),
      expect.objectContaining({ name: 'disabled', enabled: null, disabledInSelectedDirectory: true, source: expect.objectContaining({ kind: 'user' }) }),
    ]));
    expect(resolveDetectedMcpPreviewEntries({ agentId: 'claude', servers: detected.servers })
      .map(server => [server.name, server.sourcePath])).toEqual([['fallback', userPath], ['pending', projectPath]]);
  });

  it('uses the main checkout for private definitions and the linked worktree for their workspace scope', async () => {
    await withTempDir('happier-claude-mcp-worktree-', async (root) => {
      const main = join(root, 'main');
      const worktree = join(root, 'linked');
      const selected = join(worktree, 'nested');
      await runGit('git', ['init', '-q', main]);
      await runGit('git', ['-C', main, '-c', 'user.name=Happier Test', '-c', 'user.email=test@example.com', 'commit', '-q', '--allow-empty', '-m', 'fixture']);
      await runGit('git', ['-C', main, 'worktree', 'add', '-q', '--detach', worktree]);
      await mkdir(selected);
      const userPath = join(root, '.claude.json');
      const sharedPath = join(worktree, '.mcp.json');
      await writeFile(userPath, JSON.stringify({ projects: {
        [main]: { mcpServers: { 'private-from-main': { command: 'main' } } },
        [worktree]: { mcpServers: { 'private-from-linked': { command: 'linked' } } },
      } }));
      await writeFile(join(main, '.mcp.json'), JSON.stringify({ mcpServers: { 'shared-from-main': { command: 'main' } } }));
      await writeFile(sharedPath, JSON.stringify({ mcpServers: { 'shared-from-linked': { command: 'linked' } } }));

      const result = await detectClaudeMcpServers({ directory: selected, env: { HOME: root } });

      expect(result.warnings).toEqual([]);
      expect(result.servers.map(server => [server.name, server.source])).toEqual([
        ['shared-from-linked', { kind: 'project', path: sharedPath, workspaceRoot: worktree }],
        ['private-from-main', { kind: 'project', path: userPath, workspaceRoot: worktree }],
      ]);
    }, systemTempDir);
  });

  it.skipIf(process.platform === 'win32')('discovers private and inherited servers through a symlinked workspace path', async () => {
    await withTempDir('happier-claude-mcp-symlink-', async (root) => {
      const parent = join(root, 'outer');
      const project = join(parent, 'repo');
      const alias = join(root, 'alias');
      await mkdir(join(project, '.git'), { recursive: true });
      await mkdir(join(project, 'nested'));
      await symlink(project, alias);
      const sharedPath = join(parent, '.mcp.json');
      const userPath = join(root, '.claude.json');
      await writeFile(sharedPath, JSON.stringify({ mcpServers: { shared: { command: 'ancestor' } } }));
      await writeFile(userPath, JSON.stringify({ projects: { [project]: { mcpServers: { local: { command: 'private' } } } } }));

      const result = await detectClaudeMcpServers({ directory: join(alias, 'nested'), env: { HOME: root } });

      expect(result.warnings).toEqual([]);
      expect(result.servers.map(server => [server.name, server.source])).toEqual([
        ['shared', { kind: 'project', path: sharedPath, workspaceRoot: parent }],
        ['local', { kind: 'project', path: userPath, workspaceRoot: project }],
      ]);
    }, systemTempDir);
  });

  it.skipIf(process.platform === 'win32')('discovers project files for the exact POSIX directory through the provider dispatcher', async () => {
    const home = await mkdtemp(join(systemTempDir, 'happier-mcp-home-'));
    const parent = await mkdtemp(join(systemTempDir, 'happier-mcp-path-'));
    const selected = join(parent, 'workspace\\name ');
    await mkdir(join(selected, '.opencode'), { recursive: true });
    const claudePath = join(selected, '.mcp.json');
    const openCodePath = join(selected, '.opencode', 'opencode.json');
    await writeFile(claudePath, JSON.stringify({ mcpServers: { shared: { command: 'claude' } } }));
    await writeFile(openCodePath, JSON.stringify({ mcpServers: { shared: { command: 'opencode' } } }));

    const detected = await detectProviderMcpServers({
      providers: ['claude', 'opencode'], directory: relative(process.cwd(), selected), env: { HOME: home },
    });

    expect(detected.servers.map(server => server.source)).toEqual([
      { kind: 'project', path: claudePath, workspaceRoot: selected },
      { kind: 'project', path: openCodePath, workspaceRoot: selected },
    ]);
  });

  it('reports a single parse warning for an unreadable ~/.claude.json', async () => {
    const home = await mkdtemp(join(systemTempDir, 'happier-claude-mcp-home-'));
    const project = await mkdtemp(join(systemTempDir, 'happier-claude-mcp-project-'));
    const rootConfigPath = join(home, '.claude.json');
    await writeFile(rootConfigPath, '{not json', 'utf8');

    const result = await detectClaudeMcpServers({ directory: project, env: { HOME: home } });

    expect(result.servers).toEqual([]);
    expect(result.warnings).toEqual([{ provider: 'claude', code: 'parse_failed', path: rootConfigPath }]);
  });
});
