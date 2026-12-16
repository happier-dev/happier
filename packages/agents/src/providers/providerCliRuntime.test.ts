import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { AGENT_IDS } from '../types.js';
import type { AgentId } from '../types.js';
import {
  getProviderCliBinaryNames,
  getProviderCliRuntimeSpec,
  PROVIDER_CLI_RUNTIME_SPECS,
  resolveProviderCliLatestVersionSource,
  resolveProviderCliNpmPackageName,
} from './providerCliRuntime.js';
import { getProviderCliManualInstallSummaryLines } from './providerCliInstallGuidance.js';

const cursorAgentId = 'cursor' as AgentId;

describe('PROVIDER_CLI_RUNTIME_SPECS', () => {
  it.skipIf(process.platform === 'win32')('propagates a failed vendor download through the Bash pipeline', () => {
    const root = mkdtempSync(join(tmpdir(), 'happier-vendor-bash-'));
    try {
      const startupFile = join(root, 'bash-env');
      // Replace the external download while letting both real Bash processes run.
      writeFileSync(startupFile, 'curl() { return 22; }\n');
      const recipe = getProviderCliRuntimeSpec('droid').manualInstallRecipes?.linux?.[0];
      if (!recipe) throw new Error('Droid must declare a Bash install recipe');
      const result = spawnSync(recipe.cmd, recipe.args, {
        env: { ...process.env, BASH_ENV: startupFile },
      });
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(22);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('marks backend CLIs as system-first by default', () => {
    expect(getProviderCliRuntimeSpec('codex').sourcePreferenceDefault).toBe('system-first');
    expect(getProviderCliRuntimeSpec('gemini').sourcePreferenceDefault).toBe('system-first');
    expect(getProviderCliRuntimeSpec('claude').sourcePreferenceDefault).toBe('system-first');
  });

  it('declares managed binary sources for binary-backed CLIs', () => {
    expect(getProviderCliRuntimeSpec('codex')).toMatchObject({
      sourcePreferenceDefault: 'system-first',
      managedInstall: {
        kind: 'github_release_binary',
        binaryName: 'codex',
        githubRepo: 'openai/codex',
        assetNameByPlatform: {
          win32: {
            arm64: 'codex-package-aarch64-pc-windows-msvc.tar.gz',
            x64: 'codex-package-x86_64-pc-windows-msvc.tar.gz',
          },
        },
      },
    });
  });

  it('declares managed package sources for package-backed CLIs', () => {
    expect(getProviderCliRuntimeSpec('opencode')).toMatchObject({
      binaryName: 'opencode',
      alternativeBinaryNames: ['opencode2'],
      managedInstall: {
        kind: 'managed_package',
        packageName: '@opencode/cli',
        binaryName: 'opencode',
        allowBuild: true,
      },
    });
    expect(getProviderCliRuntimeSpec('gemini')).toMatchObject({
      managedInstall: {
        kind: 'managed_package',
        packageName: '@google/gemini-cli',
        binaryName: 'gemini',
      },
    });
    expect(getProviderCliRuntimeSpec('qwen')).toMatchObject({
      managedInstall: {
        kind: 'managed_package',
        packageName: '@qwen-code/qwen-code',
        binaryName: 'qwen',
      },
    });
  });

  it('keeps vendor-recipe providers without managed installation metadata', () => {
    expect(getProviderCliRuntimeSpec('claude')).toMatchObject({
      title: 'Claude Code CLI',
      managedInstall: null,
      manualInstallKind: 'vendor_recipe',
      manualInstallRecipes: {
        darwin: [expect.objectContaining({ cmd: 'bash' })],
      },
      acceptsJavaScriptFileOverride: true,
      installGuideUrl: 'https://code.claude.com/docs/en/setup',
    });
    expect(getProviderCliRuntimeSpec('qwen')).toMatchObject({
      managedInstall: {
        kind: 'managed_package',
        packageName: '@qwen-code/qwen-code',
        binaryName: 'qwen',
      },
      manualInstallKind: 'command',
      manualInstallRecipes: null,
    });
  });

  it('keeps upstream manual install hints on the runtime catalog for vendor-recipe providers', () => {
    expect(JSON.stringify(getProviderCliRuntimeSpec('claude'))).toContain('claude.ai/install.sh');
    expect(JSON.stringify(getProviderCliRuntimeSpec('kimi'))).toContain('code.kimi.com/kimi-code/install.sh');
  });

  it('keeps provider-specific setup guide links on the runtime catalog when they differ from general docs', () => {
    expect(getProviderCliRuntimeSpec('claude').installGuideUrl).toBe('https://code.claude.com/docs/en/setup');
    expect(getProviderCliRuntimeSpec('opencode').installGuideUrl).toBe('https://dev.opencode.ai/v2/docs/');
    expect(getProviderCliRuntimeSpec('kimi').installGuideUrl).toContain('moonshotai.github.io/kimi-code');
    expect(getProviderCliRuntimeSpec('qwen').installGuideUrl).toBe('https://qwenlm.github.io/qwen-code-docs/');
    expect(getProviderCliRuntimeSpec('pi').installGuideUrl).toBe('https://github.com/badlogic/pi-mono');
    expect(getProviderCliRuntimeSpec('codex').installGuideUrl).toBeNull();
    expect(getProviderCliRuntimeSpec('devin').installGuideUrl).toBe('https://docs.devin.ai/work-with-devin/devin-cli');
  });

  it('declares Devin as a system-first vendor-installed CLI', () => {
    expect(getProviderCliRuntimeSpec('devin')).toMatchObject({
      id: 'devin',
      title: 'Devin CLI',
      binaryName: 'devin',
      knownCommandCandidates: [{ kind: 'homeBinDir', relativeDir: '.local/bin' }],
      sourcePreferenceDefault: 'system-first',
      managedInstall: null,
      manualInstallKind: 'command',
    });
  });

  it('declares FX and Droid as system-first vendor-recipe CLIs', () => {
    expect(getProviderCliRuntimeSpec('fx')).toMatchObject({
      binaryName: 'fx', managedInstall: null, manualInstallKind: 'vendor_recipe',
    });
    expect(JSON.stringify(getProviderCliRuntimeSpec('fx').manualInstallRecipes)).toContain('fx.sh/setup.sh');
    expect(getProviderCliRuntimeSpec('droid')).toMatchObject({
      binaryName: 'droid', managedInstall: null, manualInstallKind: 'vendor_recipe',
    });
    expect(JSON.stringify(getProviderCliRuntimeSpec('droid').manualInstallRecipes)).toContain('app.factory.ai/cli');
  });

  it('declares goose as a system-first CLI installed and updated by its official release tooling', () => {
    const goose = getProviderCliRuntimeSpec('goose');
    expect(goose).toMatchObject({
      id: 'goose',
      binaryName: 'goose',
      sourcePreferenceDefault: 'system-first',
      managedInstall: null,
      manualInstallKind: 'vendor_recipe',
      githubReleaseRepo: 'aaif-goose/goose',
      nativeUpdate: { args: ['update'], installPaths: ['.local/bin/goose', '.local/bin/goose.exe'] },
    });
    // The official scripts run the interactive `goose configure` unless CONFIGURE=false.
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      const recipe = JSON.stringify(goose.manualInstallRecipes?.[platform]);
      expect(recipe).toContain('aaif-goose/goose');
      expect(recipe).toMatch(/CONFIGURE=.?false/);
    }
    // Without pipefail a failed download leaves `bash` reading nothing and exiting 0: a silent non-install.
    for (const platform of ['darwin', 'linux'] as const) {
      expect(goose.manualInstallRecipes?.[platform]?.[0]?.args.at(-1)).toMatch(/^set -o pipefail; curl /);
    }
    expect(goose.knownCommandCandidates).toContainEqual({ kind: 'homeBinDir', relativeDir: '.local/bin' });
  });

  it('declares CodeBuddy Code as a system-first CLI Happier can install from its npm package', () => {
    expect(getProviderCliRuntimeSpec('codebuddy')).toMatchObject({
      id: 'codebuddy',
      binaryName: 'codebuddy',
      sourcePreferenceDefault: 'system-first',
      managedInstall: { kind: 'managed_package', packageName: '@tencent-ai/codebuddy-code', binaryName: 'codebuddy' },
      manualInstallKind: 'command',
    });
  });

  /**
   * Factory's published Windows installer (`https://app.factory.ai/cli/windows`, observed
   * 2026-09-12 at CLI 0.218.1) resolves x64 / x64-baseline / arm64 from one script and copies
   * `droid.exe` into `%USERPROFILE%\bin`, which it then appends to the user PATH.
   */
  it('installs and detects the official Windows Droid CLI binary', () => {
    const droid = getProviderCliRuntimeSpec('droid');
    expect(droid.manualInstallRecipes?.win32).toEqual([
      {
        cmd: 'powershell.exe',
        args: [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          'Invoke-RestMethod https://app.factory.ai/cli/windows | Invoke-Expression',
        ],
      },
    ]);
    expect(droid.knownCommandCandidates).toContainEqual({ kind: 'homePath', relativePath: 'bin/droid.exe' });
  });

  it('captures ordered provider CLI fallback candidates on the runtime catalog', () => {
    expect(getProviderCliRuntimeSpec('claude').knownCommandCandidates).toEqual([
      { kind: 'homeBinDir', relativeDir: '.local/bin' },
      { kind: 'homeVersionedDir', relativeDir: '.local/share/claude/versions' },
      { kind: 'homePath', relativePath: '.claude/local/cli.js' },
      { kind: 'absolutePath', path: '/opt/homebrew/bin/claude' },
      { kind: 'absolutePath', path: '/usr/local/bin/claude' },
      { kind: 'absolutePath', path: '/home/linuxbrew/.linuxbrew/bin/claude' },
      { kind: 'homePath', relativePath: '.bun/bin/claude' },
      { kind: 'homePath', relativePath: 'AppData/Local/Claude/claude.exe' },
      { kind: 'homeVersionedDir', relativeDir: 'AppData/Local/Claude/versions' },
      { kind: 'homePath', relativePath: '.claude/claude.exe' },
      { kind: 'homeVersionedDir', relativeDir: '.claude/versions' },
      { kind: 'homePath', relativePath: '.local/bin/claude.exe' },
    ]);
    expect(getProviderCliRuntimeSpec('kimi').knownCommandCandidates).toEqual([
      { kind: 'homeBinDir', relativeDir: '.local/bin' },
    ]);
    expect(getProviderCliRuntimeSpec('opencode').knownCommandCandidates).toEqual([
      { kind: 'homeBinDir', relativeDir: '.opencode/bin' },
      { kind: 'homeBinDir', relativeDir: '.local/bin' },
      { kind: 'homePath', relativePath: 'AppData/Roaming/npm/opencode.cmd' },
    ]);
    expect(getProviderCliRuntimeSpec('codex').knownCommandCandidates).toBeNull();
    expect(getProviderCliRuntimeSpec('grok').knownCommandCandidates).toEqual([
      { kind: 'homeBinDir', relativeDir: '.grok/bin' },
      { kind: 'homePath', relativePath: '.grok/bin/grok.exe' },
      { kind: 'homeBinDir', relativeDir: '.local/bin' },
      { kind: 'absolutePath', path: '/opt/homebrew/bin/grok' },
      { kind: 'absolutePath', path: '/usr/local/bin/grok' },
    ]);
  });

  it('keeps Grok on the official vendor-install contract without an agent binary fallback', () => {
    expect(getProviderCliRuntimeSpec('grok')).toMatchObject({
      title: 'Grok Build CLI',
      binaryName: 'grok',
      sourcePreferenceDefault: 'system-first',
      managedInstall: null,
      manualInstallKind: 'vendor_recipe',
      acceptsJavaScriptFileOverride: false,
      installGuideUrl: 'https://x.ai/cli',
    });
    expect(getProviderCliRuntimeSpec('grok').alternativeBinaryNames).toBeUndefined();
    expect(JSON.stringify(getProviderCliRuntimeSpec('grok').manualInstallRecipes)).toContain('x.ai/cli/install.sh');
    expect(JSON.stringify(getProviderCliRuntimeSpec('grok').manualInstallRecipes)).toContain('x.ai/cli/install.ps1');
  });

  it('declares Cursor as a system-first CLI with identity-checked fallback candidates', () => {
    expect(getProviderCliRuntimeSpec(cursorAgentId)).toMatchObject({
      id: 'cursor',
      title: 'Cursor Agent CLI',
      binaryName: 'cursor-agent',
      sourcePreferenceDefault: 'system-first',
      managedInstall: null,
      manualInstallKind: 'vendor_recipe',
      acceptsJavaScriptFileOverride: false,
      installGuideUrl: 'https://cursor.com/docs/cli/installation',
      docsUrl: 'https://cursor.com/docs/cli',
      alternativeBinaryIdentityProbe: {
        args: ['about', '--format', 'json'],
        timeoutMs: 2000,
        stdoutJsonStringField: 'cliVersion',
      },
      knownCommandCandidates: [
        { kind: 'homeBinDir', relativeDir: '.local/bin' },
        { kind: 'homeVersionedDir', relativeDir: '.local/share/cursor-agent/versions' },
        { kind: 'homePath', relativePath: 'AppData/Local/Programs/cursor-agent/cursor-agent.exe' },
      ],
      alternativeBinaryNames: ['agent'],
    });
  });

  it('uses directly spawnable Windows PowerShell executables for every vendor recipe', () => {
    for (const providerId of AGENT_IDS) {
      for (const command of getProviderCliRuntimeSpec(providerId).manualInstallRecipes?.win32 ?? []) {
        if (command.args.includes('-Command')) {
          expect(command.cmd, providerId).toBe('powershell.exe');
        }
      }
    }
  });

  it('uses the official native Windows Cursor installer and preserves copyable PowerShell guidance', () => {
    const command = getProviderCliRuntimeSpec(cursorAgentId).manualInstallRecipes?.win32?.[0];
    expect(command?.args.at(-1)).toBe("irm 'https://cursor.com/install?win32=true' | iex");
    expect(getProviderCliManualInstallSummaryLines(cursorAgentId)).toContain(
      "  Windows (PowerShell): irm 'https://cursor.com/install?win32=true' | iex",
    );
  });

  it('filters Cursor fallback binary aliases when the fallback env var is disabled', () => {
    expect(getProviderCliBinaryNames(cursorAgentId, {
      HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED: '0',
    })).toEqual(['cursor-agent']);
    expect(getProviderCliBinaryNames(cursorAgentId, {
      HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED: '1',
    })).toEqual(['cursor-agent', 'agent']);
  });

  it('does not keep a system npm install recipe for OpenCode', () => {
    expect(getProviderCliRuntimeSpec('opencode')).toMatchObject({
      managedInstall: {
        kind: 'managed_package',
        packageName: '@opencode/cli',
        binaryName: 'opencode',
        allowBuild: true,
      },
      manualInstallKind: 'command',
      manualInstallRecipes: null,
    });
  });

  it('does not keep legacy manual install recipes for managed-install providers', () => {
    expect(getProviderCliRuntimeSpec('codex').manualInstallRecipes).toBeNull();
    expect(getProviderCliRuntimeSpec('gemini').manualInstallRecipes).toBeNull();
    expect(getProviderCliRuntimeSpec('auggie').manualInstallRecipes).toBeNull();
    expect(getProviderCliRuntimeSpec('kilo').manualInstallRecipes).toBeNull();
    expect(getProviderCliRuntimeSpec('opencode').manualInstallRecipes).toBeNull();
    expect(getProviderCliRuntimeSpec('pi').manualInstallRecipes).toBeNull();
    expect(getProviderCliRuntimeSpec('copilot').manualInstallRecipes).toBeNull();
    expect(getProviderCliRuntimeSpec('qwen').manualInstallRecipes).toBeNull();
  });

  it('covers every built-in provider', () => {
    expect(Object.keys(PROVIDER_CLI_RUNTIME_SPECS).sort()).toEqual([...AGENT_IDS].sort());
  });

  it('derives the latest-version source from the managed install owner before the npm package fact', () => {
    expect(resolveProviderCliLatestVersionSource(getProviderCliRuntimeSpec('codex'))).toEqual({
      kind: 'github_release',
      githubRepo: 'openai/codex',
    });
    expect(resolveProviderCliLatestVersionSource(getProviderCliRuntimeSpec('opencode'))).toEqual({
      kind: 'npm',
      packageName: '@opencode/cli',
    });
    expect(resolveProviderCliLatestVersionSource(getProviderCliRuntimeSpec('claude'))).toEqual({
      kind: 'npm',
      packageName: '@anthropic-ai/claude-code',
    });
    expect(resolveProviderCliLatestVersionSource(getProviderCliRuntimeSpec('kiro'))).toBeNull();
  });

  it('names the npm package used to prove package-manager installs', () => {
    expect(resolveProviderCliNpmPackageName(getProviderCliRuntimeSpec('codex'))).toBe('@openai/codex');
    expect(resolveProviderCliNpmPackageName(getProviderCliRuntimeSpec('gemini'))).toBe('@google/gemini-cli');
    expect(resolveProviderCliNpmPackageName(getProviderCliRuntimeSpec('cursor'))).toBeNull();
  });
});
