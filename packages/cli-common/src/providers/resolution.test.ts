import { describe, expect, it } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';

import {
  readBackendCliSourcePreference,
  resolveProviderCliCommand,
  resolveProviderCliCommandCandidates,
  resolveProviderCliManagedCommandPath,
} from './resolution';

describe('readBackendCliSourcePreference', () => {
  it('prefers target-keyed preferences from the env map', () => {
    expect(readBackendCliSourcePreference('codex', {
      HAPPIER_BACKEND_CLI_SOURCE_PREFERENCES_JSON: JSON.stringify({
        'agent:codex': 'managed-first',
        codex: 'system-first',
      }),
    } as NodeJS.ProcessEnv)).toBe('managed-first');
  });

  it('falls back to legacy id-keyed preferences when target-keyed entries are absent', () => {
    expect(readBackendCliSourcePreference('codex', {
      HAPPIER_BACKEND_CLI_SOURCE_PREFERENCES_JSON: JSON.stringify({
        codex: 'managed-first',
      }),
    } as NodeJS.ProcessEnv)).toBe('managed-first');
  });
});

describe('resolveProviderCliManagedCommandPath', () => {
  it('prefers a complete active managed release over the retained legacy current install on POSIX', () => {
    if (process.platform === 'win32') return;

    const root = mkdtempSync(join(tmpdir(), 'happier-provider-active-release-'));
    const happyHomeDir = join(root, 'home');
    const installRoot = join(happyHomeDir, 'tools', 'providers', 'codex');
    const activeReleaseDir = join(installRoot, '.releases', 'release-one');
    const activeCommandPath = join(activeReleaseDir, 'bin', 'codex');
    const legacyCommandPath = join(installRoot, 'current', 'bin', 'codex');
    try {
      mkdirSync(join(activeReleaseDir, 'bin'), { recursive: true });
      writeFileSync(activeCommandPath, '#!/bin/sh\nexit 0\n', 'utf8');
      chmodSync(activeCommandPath, 0o755);
      mkdirSync(join(installRoot, 'current', 'bin'), { recursive: true });
      writeFileSync(legacyCommandPath, '#!/bin/sh\nexit 0\n', 'utf8');
      chmodSync(legacyCommandPath, 0o755);
      symlinkSync(join('.releases', 'release-one'), join(installRoot, 'active'));

      expect(resolveProviderCliManagedCommandPath('codex', { happyHomeDir })).toBe(
        join(installRoot, 'active', 'bin', 'codex'),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('resolveProviderCliCommandCandidates', () => {
  it.each([
    { agentId: 'goose', envKey: 'GOOSE_BIN_DIR', unixFile: 'goose', windowsFile: 'goose.exe' },
    { agentId: 'pi', envKey: 'PI_CODING_AGENT_DIR', unixFile: 'bin/pi', windowsFile: 'bin/pi.cmd' },
  ] as const)('returns absolute $agentId commands for a relative configured directory', ({ agentId, envKey, unixFile, windowsFile }) => {
    const root = mkdtempSync(join(process.cwd(), '.happier-provider-relative-'));
    const launcher = join(root, process.platform === 'win32' ? windowsFile : unixFile);
    try {
      mkdirSync(dirname(launcher), { recursive: true });
      writeFileSync(launcher, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      const processEnv = { HOME: root, USERPROFILE: root, PATH: '', [envKey]: relative(process.cwd(), root) };
      const expected = { source: 'system', command: launcher };
      expect(resolveProviderCliCommand(agentId, { processEnv })).toEqual(expected);
      expect(resolveProviderCliCommandCandidates(agentId, { processEnv })).toEqual([expected]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('finds the Antigravity vendor install in LOCALAPPDATA outside PATH', () => {
    const root = mkdtempSync(join(tmpdir(), 'happier-agy-vendor-resolution-'));
    const localAppData = join(root, 'redirected local data');
    const launcher = join(localAppData, 'agy', 'bin', process.platform === 'win32' ? 'agy.exe' : 'agy');
    try {
      mkdirSync(dirname(launcher), { recursive: true });
      writeFileSync(launcher, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      const processEnv = { HOME: root, USERPROFILE: root, PATH: '', LOCALAPPDATA: localAppData };
      const expected = { source: 'system', command: launcher };
      expect(resolveProviderCliCommand('agy', { processEnv })).toEqual(expected);
      expect(resolveProviderCliCommandCandidates('agy', { processEnv })).toEqual([expected]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('finds a Goose executable or symlink in its configured installer directory outside PATH', () => {
    const root = mkdtempSync(join(tmpdir(), 'happier-goose-vendor-resolution-'));
    const binDir = join(root, 'vendor bin');
    const launcher = join(binDir, process.platform === 'win32' ? 'goose.exe' : 'goose');
    try {
      mkdirSync(launcher, { recursive: true });
      const env = { HOME: root, USERPROFILE: root, PATH: '', GOOSE_BIN_DIR: binDir };
      expect(resolveProviderCliCommand('goose', { processEnv: env })).toBeNull();

      rmSync(launcher, { recursive: true });
      writeFileSync(launcher, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      expect(resolveProviderCliCommand('goose', { processEnv: env })).toEqual({ source: 'system', command: launcher });
      if (process.platform !== 'win32') {
        const target = join(root, 'goose executable');
        renameSync(launcher, target);
        symlinkSync(target, launcher);
        expect(resolveProviderCliCommand('goose', { processEnv: env })).toEqual({ source: 'system', command: launcher });
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('finds Pi vendor-managed launchers outside PATH and preserves source selection', () => {
    const root = mkdtempSync(join(tmpdir(), 'happier-pi-managed-resolution-'));
    const binaryName = process.platform === 'win32' ? 'pi.cmd' : 'pi';
    const homeLauncher = join(root, '.pi', 'agent', 'bin', binaryName);
    const configuredLauncher = join(root, 'custom-agent', 'bin', binaryName);
    const pathLauncher = join(root, 'path-bin', binaryName);
    const env = { HOME: root, USERPROFILE: root, PATH: '', HAPPIER_HOME_DIR: join(root, 'happier') };
    try {
      for (const candidate of [homeLauncher, configuredLauncher, pathLauncher]) {
        mkdirSync(dirname(candidate), { recursive: true });
        writeFileSync(candidate, process.platform === 'win32' ? '@echo off\r\nexit /b 0\r\n' : '#!/bin/sh\nexit 0\n');
        chmodSync(candidate, 0o755);
      }
      expect(resolveProviderCliCommand('pi', { processEnv: env })).toEqual({ source: 'system', command: homeLauncher });
      const configuredEnv = { ...env, PI_CODING_AGENT_DIR: '~/custom-agent' };
      expect(resolveProviderCliCommand('pi', { processEnv: configuredEnv })).toEqual({ source: 'system', command: configuredLauncher });
      expect(resolveProviderCliCommandCandidates('pi', { processEnv: configuredEnv })).toEqual([
        { source: 'system', command: configuredLauncher },
        { source: 'system', command: homeLauncher },
      ]);
      expect(resolveProviderCliCommand('pi', { processEnv: { ...configuredEnv, PATH: join(root, 'path-bin') } })).toEqual({ source: 'system', command: pathLauncher });
      expect(resolveProviderCliCommand('pi', { processEnv: { ...configuredEnv, HAPPIER_PI_PATH: pathLauncher } })).toEqual({ source: 'override', command: pathLauncher });
      expect(resolveProviderCliCommand('pi', { processEnv: { ...configuredEnv, HAPPIER_PI_PATH: join(root, 'missing') } })).toBeNull();
      if (process.platform === 'win32') rmSync(configuredLauncher);
      else chmodSync(configuredLauncher, 0o644);
      expect(resolveProviderCliCommand('pi', { processEnv: configuredEnv })).toEqual({ source: 'system', command: homeLauncher });
      const managedLauncher = resolveProviderCliManagedCommandPath('pi', { processEnv: env });
      mkdirSync(dirname(managedLauncher), { recursive: true });
      writeFileSync(managedLauncher, process.platform === 'win32' ? '@echo off\r\nexit /b 0\r\n' : '#!/bin/sh\nexit 0\n');
      chmodSync(managedLauncher, 0o755);
      expect(resolveProviderCliCommand('pi', { processEnv: {
        ...env,
        HAPPIER_BACKEND_CLI_SOURCE_PREFERENCES_JSON: JSON.stringify({ 'agent:pi': 'managed-first' }),
      } })).toEqual({ source: 'managed', command: managedLauncher });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('prefers stable opencode over opencode2 while keeping the explicit override authoritative', () => {
    if (process.platform === 'win32') return;
    const root = mkdtempSync(join(tmpdir(), 'happier-opencode-v2-resolution-'));
    const stable = join(root, 'opencode');
    const beta = join(root, 'opencode2');
    try {
      for (const candidate of [stable, beta]) {
        writeFileSync(candidate, '#!/bin/sh\nexit 0\n', 'utf8');
        chmodSync(candidate, 0o755);
      }

      expect(resolveProviderCliCommand('opencode', {
        processEnv: { PATH: root, HOME: root },
      })).toEqual({ source: 'system', command: stable });
      expect(resolveProviderCliCommand('opencode', {
        processEnv: { PATH: root, HOME: root, HAPPIER_OPENCODE_PATH: beta },
      })).toEqual({ source: 'override', command: beta });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('enumerates every distinct matching executable on PATH', () => {
    if (process.platform === 'win32') return;
    const root = mkdtempSync(join(tmpdir(), 'happier-provider-path-candidates-'));
    const firstDir = join(root, 'first-bin');
    const secondDir = join(root, 'second-bin');
    mkdirSync(firstDir, { recursive: true });
    mkdirSync(secondDir, { recursive: true });
    const firstKimi = join(firstDir, 'kimi');
    const secondKimi = join(secondDir, 'kimi');
    try {
      for (const candidate of [firstKimi, secondKimi]) {
        writeFileSync(candidate, '#!/bin/sh\nexit 0\n', 'utf8');
        chmodSync(candidate, 0o755);
      }

      expect(resolveProviderCliCommandCandidates('kimi', {
        processEnv: { PATH: `${firstDir}:${secondDir}`, HOME: root },
      })).toEqual([
        { source: 'system', command: firstKimi },
        { source: 'system', command: secondKimi },
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('enumerates distinct PATH and known-location candidates without semver selection', () => {
    if (process.platform === 'win32') return;
    const root = mkdtempSync(join(tmpdir(), 'happier-provider-candidates-'));
    const pathDir = join(root, 'path-bin');
    const homeDir = join(root, 'home');
    const knownDir = join(homeDir, '.local', 'bin');
    mkdirSync(pathDir, { recursive: true });
    mkdirSync(knownDir, { recursive: true });
    const pathKimi = join(pathDir, 'kimi');
    const knownKimi = join(knownDir, 'kimi');
    try {
      for (const candidate of [pathKimi, knownKimi]) {
        writeFileSync(candidate, '#!/bin/sh\nexit 0\n', 'utf8');
        chmodSync(candidate, 0o755);
      }

      expect(resolveProviderCliCommandCandidates('kimi', {
        processEnv: { PATH: pathDir, HOME: homeDir },
      })).toEqual([
        { source: 'system', command: pathKimi },
        { source: 'system', command: knownKimi },
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('classifies only an explicit path when an override is configured', () => {
    if (process.platform === 'win32') return;
    const root = mkdtempSync(join(tmpdir(), 'happier-provider-override-candidate-'));
    const explicit = join(root, 'kimi-explicit');
    try {
      writeFileSync(explicit, '#!/bin/sh\nexit 0\n', 'utf8');
      chmodSync(explicit, 0o755);
      expect(resolveProviderCliCommandCandidates('kimi', {
        processEnv: { PATH: '', HOME: root, HAPPIER_KIMI_PATH: explicit },
      })).toEqual([{ source: 'override', command: explicit }]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
