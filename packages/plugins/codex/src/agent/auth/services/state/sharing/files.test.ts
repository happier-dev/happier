import { describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  resolveCodexConfiguredSqliteHome,
  resolveCodexRuntimeHomeEnvironment,
  resolveCodexRuntimeStore,
} from './files.js';

import { sanitizeCodexRetainedMaterializedHome } from './sanitizeRetainedMaterializedHome.js';

describe('Codex state sharing files', () => {
  it('keeps rollout state when the stopped native home drops shell snapshots', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-codex-retained-home-'));
    try {
      const home = join(root, 'codex');
      const snapshotDirectory = join(home, 'shell_snapshots');
      const rolloutDirectory = join(home, 'sessions');
      await mkdir(snapshotDirectory, { recursive: true });
      await mkdir(rolloutDirectory);
      await writeFile(join(snapshotDirectory, 'shell.sh'), 'export EXAMPLE=value');
      await writeFile(join(rolloutDirectory, 'rollout.jsonl'), '{}');

      await sanitizeCodexRetainedMaterializedHome(root);

      expect(await readdir(home)).toEqual(['sessions']);
      expect(await readFile(join(rolloutDirectory, 'rollout.jsonl'), 'utf8')).toBe('{}');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('retains predecessor shared affinity and keeps isolated homes independent of ambient SQLite', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-codex-home-affinity-'));
    try {
      const codexHome = join(root, 'pool');
      const nativeHome = join(root, 'native');
      await mkdir(codexHome);
      const manifestPath = join(codexHome, '.happier-codex-home-sharing.json');
      // 0.2's existing manifest contains the sharing mode but no root projection.
      await writeFile(manifestPath, JSON.stringify({ v: 1, requestedStateMode: 'shared', effectiveStateMode: 'shared', stateEntries: ['sessions'] }));
      const resolveHome = (env: Readonly<Record<string, string | undefined>>) => resolveCodexRuntimeHomeEnvironment({
        env, codexHome, cwd: root, expandHomePath: path => path,
      });
      expect((await resolveHome({ CODEX_HOME: nativeHome })).CODEX_SQLITE_HOME).toBe(nativeHome);
      expect((await resolveHome({ CODEX_HOME: codexHome, HOME: root })).CODEX_SQLITE_HOME).toBe(join(root, '.codex'));
      expect((await resolveHome({ CODEX_SQLITE_HOME: 'custom' })).CODEX_SQLITE_HOME).toBe(join(root, 'custom'));
      await writeFile(manifestPath, JSON.stringify({ v: 1, effectiveStateMode: 'isolated' }));
      expect((await resolveHome({ CODEX_SQLITE_HOME: 'custom' })).CODEX_SQLITE_HOME).toBe(codexHome);
      await rm(manifestPath);
      expect((await resolveCodexRuntimeHomeEnvironment({
        env: { CODEX_SQLITE_HOME: 'custom' }, codexHome, home: 'connectedService', cwd: root, expandHomePath: path => path,
      })).CODEX_SQLITE_HOME).toBe(codexHome);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('expands a user home in the native SQLite config before selecting the runtime store', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-codex-sqlite-config-'));
    try {
      const codexHome = join(home, 'native');
      const cwd = join(home, 'project');
      await mkdir(codexHome);
      await mkdir(cwd);
      await writeFile(join(codexHome, 'config.toml'), 'sqlite_home = "~/sqlite"\n');
      const store = await resolveCodexRuntimeStore({
        env: { HOME: home, USERPROFILE: home, CODEX_HOME: codexHome, CODEX_SQLITE_HOME: 'unused' }, cwd,
      });
      expect(store.sqliteHome).toBe(join(home, 'sqlite'));
    } finally { await rm(home, { recursive: true, force: true }); }
  });

  it('resolves configured SQLite state homes without owning generic env expansion', () => {
    const expandHomePath = (raw: string) => raw.replace(/^~(?=\/|$)/, '/Users/alice');
    expect(resolveCodexConfiguredSqliteHome({
      codexSqliteHome: '/tmp/codex-sqlite-home',
      fallbackCodexHome: '/tmp/codex-home',
      cwd: '/work/repo',
      expandHomePath,
    })).toBe('/tmp/codex-sqlite-home');

    expect(resolveCodexConfiguredSqliteHome({
      codexSqliteHome: '   ',
      fallbackCodexHome: '/tmp/codex-home',
      cwd: '/work/repo',
      expandHomePath,
    })).toBe('/tmp/codex-home');

    expect(resolveCodexConfiguredSqliteHome({
      codexSqliteHome: '~/.codex-state',
      fallbackCodexHome: '/tmp/codex-home',
      cwd: '/work/repo',
      expandHomePath,
    })).toBe('/Users/alice/.codex-state');

    expect(resolveCodexConfiguredSqliteHome({
      codexSqliteHome: 'relative-sqlite',
      fallbackCodexHome: '/tmp/codex-home',
      cwd: '/work/repo',
      expandHomePath,
    })).toBe('/work/repo/relative-sqlite');
  });
});
