import type { AgentId } from '../types.js';
import { parseBooleanEnv } from '@happier-dev/protocol';

export type ProviderCliSourcePreference = 'system-first' | 'managed-first';
export type ProviderCliManualInstallKind = 'command' | 'vendor_recipe' | 'none';
export type ProviderCliInstallPlatform = 'darwin' | 'linux' | 'win32';

export type ProviderCliInstallCommand = Readonly<{
  cmd: string;
  args: ReadonlyArray<string>;
  requiresAdmin?: boolean;
  note?: string | null;
}>;

export type ProviderCliManualInstallRecipes =
  | Partial<Record<ProviderCliInstallPlatform, ReadonlyArray<ProviderCliInstallCommand>>>
  | null;

export type ProviderCliManagedArchiveEntry = Readonly<{
  archivePath: string;
  destinationPath: string;
}>;

export type ProviderCliManagedAssetNameByPlatform = Readonly<
  Record<ProviderCliInstallPlatform, Readonly<Record<'arm64' | 'x64', string>>>
>;

export type ProviderCliManagedInstallSpec =
  | Readonly<{
      kind: 'github_release_binary';
      githubRepo: string;
      binaryName: string;
      assetNameByPlatform?: ProviderCliManagedAssetNameByPlatform;
      archiveExtractionPolicy?: 'verified-release';
      archiveEntriesByPlatform?: Readonly<
        Record<ProviderCliInstallPlatform, ReadonlyArray<ProviderCliManagedArchiveEntry>>
      >;
    }>
  | Readonly<{
      kind: 'managed_package';
      packageName: string;
      binaryName: string;
      /** Approve only this package's lifecycle build; dependencies remain unapproved. */
      allowBuild?: boolean;
    }>;

export type ProviderCliKnownCommandCandidate =
  | Readonly<{
      kind: 'envBinDir';
      envVar: string;
      relativeDir: string;
    }>
  | Readonly<{
      kind: 'homeBinDir';
      relativeDir: string;
    }>
  | Readonly<{
      kind: 'homePath';
      relativePath: string;
    }>
  | Readonly<{
      kind: 'absolutePath';
      path: string;
    }>
  | Readonly<{
      kind: 'homeVersionedDir';
      relativeDir: string;
    }>;

export type ProviderCliAlternativeBinaryIdentityProbe = Readonly<{
  args: ReadonlyArray<string>;
  timeoutMs: number;
  stdoutJsonStringField: string;
}>;

/**
 * Who owns an installed agent CLI, derived from its resolved path. Only `managed`
 * and `native` (with a declared vendor updater) can be updated by Happier; the
 * package-manager sources are surfaced with a copyable command instead.
 */
export type ProviderCliInstallSource = 'managed' | 'native' | 'npm' | 'pnpm' | 'bun' | 'brew' | 'other';

/**
 * The vendor's own updater, verified from vendor documentation or source. It runs
 * against the resolved executable only when that executable lives under one of
 * `installPaths` (home-relative, `/`-separated; the resolved path or its real
 * path must equal or sit under an entry), so Happier never asks a vendor updater
 * to replace an install that a package manager owns.
 */
export type ProviderCliNativeUpdateSpec = Readonly<{
  args: ReadonlyArray<string>;
  installPaths: ReadonlyArray<string>;
}>;

export type ProviderCliLatestVersionSource =
  | Readonly<{ kind: 'npm'; packageName: string }>
  | Readonly<{ kind: 'github_release'; githubRepo: string }>;

export type ProviderCliRuntimeSpec = Readonly<{
  id: AgentId;
  title: string;
  binaryName: string;
  alternativeBinaryNames?: ReadonlyArray<string>;
  alternativeBinaryFallbackEnabledEnvVar?: string | null;
  alternativeBinaryIdentityProbe?: ProviderCliAlternativeBinaryIdentityProbe | null;
  knownCommandCandidates?: ReadonlyArray<ProviderCliKnownCommandCandidate> | null;
  sourcePreferenceDefault: ProviderCliSourcePreference;
  managedInstall: ProviderCliManagedInstallSpec | null;
  manualInstallKind: ProviderCliManualInstallKind;
  manualInstallRecipes: ProviderCliManualInstallRecipes;
  acceptsJavaScriptFileOverride: boolean;
  installGuideUrl?: string | null;
  docsUrl?: string | null;
  /** The vendor's npm package, when the CLI is also published to npm and it is not already the managed package. */
  npmPackageName?: string | null;
  /** The vendor's GitHub repository whose latest release tag is the CLI version, when no managed or npm source owns "latest". */
  githubReleaseRepo?: string | null;
  nativeUpdate?: ProviderCliNativeUpdateSpec | null;
}>;

function bashCurlPipe(url: string): ProviderCliInstallCommand {
  return { cmd: 'bash', args: ['-lc', `curl -fsSL ${url} | bash`] };
}

function powershellInstall(command: string): ProviderCliInstallCommand {
  return {
    cmd: 'powershell.exe',
    args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command],
  };
}

// pipefail: a failed download otherwise leaves `bash` reading nothing and exiting 0, which the
// installer would report as a successful install.
const GOOSE_UNIX_INSTALL: ProviderCliInstallCommand = {
  cmd: 'bash',
  args: ['-lc', 'set -o pipefail; curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | CONFIGURE=false bash'],
};

export const PROVIDER_CLI_RUNTIME_SPECS: Readonly<Record<AgentId, ProviderCliRuntimeSpec>> = {
  claude: {
    id: 'claude',
    title: 'Claude Code CLI',
    binaryName: 'claude',
    knownCommandCandidates: [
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
    ],
    sourcePreferenceDefault: 'system-first',
    managedInstall: null,
    manualInstallKind: 'vendor_recipe',
    manualInstallRecipes: {
      darwin: [bashCurlPipe('https://claude.ai/install.sh')],
      linux: [bashCurlPipe('https://claude.ai/install.sh')],
      win32: [powershellInstall('irm https://claude.ai/install.ps1 | iex')],
    },
    acceptsJavaScriptFileOverride: true,
    installGuideUrl: 'https://code.claude.com/docs/en/setup',
    docsUrl: 'https://claude.ai',
    npmPackageName: '@anthropic-ai/claude-code',
    // https://code.claude.com/docs/en/setup ("Update manually": `claude update`). The native
    // installer links ~/.local/bin/claude into ~/.local/share/claude/versions/ and, on Windows,
    // installs %USERPROFILE%\.local\bin\claude.exe beside ~/.local/share/claude.
    nativeUpdate: {
      args: ['update'],
      installPaths: ['.local/share/claude', '.local/bin/claude.exe'],
    },
  },
  codex: {
    id: 'codex',
    title: 'OpenAI Codex CLI',
    binaryName: 'codex',
    knownCommandCandidates: null,
    sourcePreferenceDefault: 'system-first',
    managedInstall: {
      kind: 'github_release_binary',
      githubRepo: 'openai/codex',
      binaryName: 'codex',
      archiveExtractionPolicy: 'verified-release',
      assetNameByPlatform: {
        darwin: {
          arm64: 'codex-package-aarch64-apple-darwin.tar.gz',
          x64: 'codex-package-x86_64-apple-darwin.tar.gz',
        },
        linux: {
          arm64: 'codex-package-aarch64-unknown-linux-musl.tar.gz',
          x64: 'codex-package-x86_64-unknown-linux-musl.tar.gz',
        },
        win32: {
          arm64: 'codex-package-aarch64-pc-windows-msvc.tar.gz',
          x64: 'codex-package-x86_64-pc-windows-msvc.tar.gz',
        },
      },
      // OpenAI Codex rust-v0.147.0's canonical package layout. Keep this an
      // explicit runtime allowlist: package metadata, rg, and other bundled
      // files are not part of Happier's managed provider installation.
      archiveEntriesByPlatform: {
        darwin: [
          { archivePath: 'bin/codex', destinationPath: 'bin/codex' },
          { archivePath: 'bin/codex-code-mode-host', destinationPath: 'bin/codex-code-mode-host' },
        ],
        linux: [
          { archivePath: 'bin/codex', destinationPath: 'bin/codex' },
          { archivePath: 'bin/codex-code-mode-host', destinationPath: 'bin/codex-code-mode-host' },
        ],
        win32: [
          { archivePath: 'bin/codex.exe', destinationPath: 'bin/codex.exe' },
          { archivePath: 'bin/codex-code-mode-host.exe', destinationPath: 'bin/codex-code-mode-host.exe' },
          {
            archivePath: 'codex-resources/codex-command-runner.exe',
            destinationPath: 'codex-resources/codex-command-runner.exe',
          },
          {
            archivePath: 'codex-resources/codex-windows-sandbox-setup.exe',
            destinationPath: 'codex-resources/codex-windows-sandbox-setup.exe',
          },
        ],
      },
    },
    manualInstallKind: 'command',
    manualInstallRecipes: null,
    acceptsJavaScriptFileOverride: false,
    installGuideUrl: null,
    docsUrl: 'https://github.com/openai/codex',
    npmPackageName: '@openai/codex',
    // openai/codex `codex-rs/cli/src/main.rs` declares the `update` subcommand; the standalone
    // installer (`scripts/install/install.sh`) keeps its payload in $CODEX_HOME/packages/standalone
    // (default ~/.codex). A custom CODEX_HOME is not attributed and stays a manual update.
    nativeUpdate: {
      args: ['update'],
      installPaths: ['.codex/packages/standalone'],
    },
  },
  opencode: {
    id: 'opencode',
    title: 'OpenCode CLI',
    binaryName: 'opencode',
    alternativeBinaryNames: ['opencode2'],
    knownCommandCandidates: [
      { kind: 'homeBinDir', relativeDir: '.opencode/bin' },
      { kind: 'homeBinDir', relativeDir: '.local/bin' },
      { kind: 'homePath', relativePath: 'AppData/Roaming/npm/opencode.cmd' },
    ],
    sourcePreferenceDefault: 'system-first',
    managedInstall: {
      kind: 'managed_package',
      packageName: '@opencode/cli',
      binaryName: 'opencode',
      allowBuild: true,
    },
    manualInstallKind: 'command',
    manualInstallRecipes: null,
    acceptsJavaScriptFileOverride: false,
    installGuideUrl: 'https://dev.opencode.ai/v2/docs/',
    npmPackageName: 'opencode-ai',
    docsUrl: 'https://opencode.ai',
    // https://opencode.ai/docs/cli/ (`opencode upgrade`); the official install script uses
    // INSTALL_DIR=$HOME/.opencode/bin.
    nativeUpdate: {
      args: ['upgrade'],
      installPaths: ['.opencode/bin'],
    },
  },
  gemini: {
    id: 'gemini',
    title: 'Google Gemini CLI',
    binaryName: 'gemini',
    knownCommandCandidates: null,
    sourcePreferenceDefault: 'system-first',
    managedInstall: {
      kind: 'managed_package',
      packageName: '@google/gemini-cli',
      binaryName: 'gemini',
    },
    manualInstallKind: 'command',
    manualInstallRecipes: null,
    acceptsJavaScriptFileOverride: false,
    docsUrl: 'https://goo.gle/gemini-cli-auth-docs',
  },
  auggie: {
    id: 'auggie',
    title: 'Auggie CLI',
    binaryName: 'auggie',
    knownCommandCandidates: null,
    sourcePreferenceDefault: 'system-first',
    managedInstall: {
      kind: 'managed_package',
      packageName: '@augmentcode/auggie',
      binaryName: 'auggie',
    },
    manualInstallKind: 'command',
    manualInstallRecipes: null,
    acceptsJavaScriptFileOverride: false,
    docsUrl: 'https://augmentcode.com',
  },
  qwen: {
    id: 'qwen',
    title: 'Qwen CLI',
    binaryName: 'qwen',
    knownCommandCandidates: null,
    sourcePreferenceDefault: 'system-first',
    managedInstall: {
      kind: 'managed_package',
      packageName: '@qwen-code/qwen-code',
      binaryName: 'qwen',
    },
    manualInstallKind: 'command',
    manualInstallRecipes: null,
    acceptsJavaScriptFileOverride: false,
    installGuideUrl: 'https://qwenlm.github.io/qwen-code-docs/',
    docsUrl: null,
  },
  kimi: {
    id: 'kimi',
    title: 'Kimi Code CLI',
    binaryName: 'kimi',
    knownCommandCandidates: [{ kind: 'homeBinDir', relativeDir: '.local/bin' }],
    sourcePreferenceDefault: 'system-first',
    managedInstall: null,
    manualInstallKind: 'vendor_recipe',
    manualInstallRecipes: {
      darwin: [bashCurlPipe('https://code.kimi.com/kimi-code/install.sh')],
      linux: [bashCurlPipe('https://code.kimi.com/kimi-code/install.sh')],
      win32: [powershellInstall('Invoke-RestMethod https://code.kimi.com/kimi-code/install.ps1 | Invoke-Expression')],
    },
    acceptsJavaScriptFileOverride: false,
    installGuideUrl: 'https://moonshotai.github.io/kimi-code/en/guides/getting-started',
    docsUrl: 'https://moonshotai.github.io/kimi-code/en/',
  },
  kiro: {
    id: 'kiro',
    title: 'Kiro CLI',
    binaryName: 'kiro-cli',
    knownCommandCandidates: null,
    sourcePreferenceDefault: 'system-first',
    managedInstall: null,
    manualInstallKind: 'command',
    manualInstallRecipes: null,
    acceptsJavaScriptFileOverride: false,
    docsUrl: 'https://kiro.dev/docs/cli/acp/',
  },
  devin: {
    id: 'devin',
    title: 'Devin CLI',
    binaryName: 'devin',
    knownCommandCandidates: [{ kind: 'homeBinDir', relativeDir: '.local/bin' }],
    sourcePreferenceDefault: 'system-first',
    managedInstall: null,
    manualInstallKind: 'command',
    manualInstallRecipes: null,
    acceptsJavaScriptFileOverride: false,
    installGuideUrl: 'https://docs.devin.ai/work-with-devin/devin-cli',
    docsUrl: 'https://docs.devin.ai/work-with-devin/devin-cli',
  },
  customAcp: {
    id: 'customAcp',
    title: 'Custom ACP',
    binaryName: 'custom-acp',
    knownCommandCandidates: null,
    sourcePreferenceDefault: 'system-first',
    managedInstall: null,
    manualInstallKind: 'none',
    manualInstallRecipes: null,
    acceptsJavaScriptFileOverride: false,
    docsUrl: null,
  },
  kilo: {
    id: 'kilo',
    title: 'Kilo CLI',
    binaryName: 'kilo',
    knownCommandCandidates: null,
    sourcePreferenceDefault: 'system-first',
    managedInstall: {
      kind: 'managed_package',
      packageName: '@kilocode/cli',
      binaryName: 'kilo',
    },
    manualInstallKind: 'command',
    manualInstallRecipes: null,
    acceptsJavaScriptFileOverride: false,
    docsUrl: 'https://kilo.ai/docs/cli',
  },
  pi: {
    id: 'pi',
    title: 'Pi Coding Agent CLI',
    binaryName: 'pi',
    knownCommandCandidates: [
      { kind: 'envBinDir', envVar: 'PI_CODING_AGENT_DIR', relativeDir: 'bin' },
      { kind: 'homeBinDir', relativeDir: '.pi/agent/bin' },
    ],
    sourcePreferenceDefault: 'system-first',
    managedInstall: {
      kind: 'managed_package',
      packageName: '@earendil-works/pi-coding-agent',
      binaryName: 'pi',
    },
    manualInstallKind: 'command',
    manualInstallRecipes: null,
    acceptsJavaScriptFileOverride: false,
    installGuideUrl: 'https://github.com/badlogic/pi-mono',
    docsUrl: null,
  },
  copilot: {
    id: 'copilot',
    title: 'GitHub Copilot CLI',
    binaryName: 'copilot',
    knownCommandCandidates: null,
    sourcePreferenceDefault: 'system-first',
    managedInstall: {
      kind: 'managed_package',
      packageName: '@github/copilot',
      binaryName: 'copilot',
    },
    manualInstallKind: 'command',
    manualInstallRecipes: null,
    acceptsJavaScriptFileOverride: false,
    docsUrl: 'https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli',
  },
  cursor: {
    id: 'cursor',
    title: 'Cursor Agent CLI',
    binaryName: 'cursor-agent',
    alternativeBinaryNames: ['agent'],
    alternativeBinaryFallbackEnabledEnvVar: 'HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED',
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
    sourcePreferenceDefault: 'system-first',
    managedInstall: null,
    manualInstallKind: 'vendor_recipe',
    manualInstallRecipes: {
      darwin: [bashCurlPipe('https://cursor.com/install')],
      linux: [bashCurlPipe('https://cursor.com/install')],
      win32: [powershellInstall("irm 'https://cursor.com/install?win32=true' | iex")],
    },
    acceptsJavaScriptFileOverride: false,
    installGuideUrl: 'https://cursor.com/docs/cli/installation',
    docsUrl: 'https://cursor.com/docs/cli',
    // https://cursor.com/docs/cli/installation ("agent update"); `agent` and `cursor-agent` are
    // the same installed executable under ~/.local/share/cursor-agent/versions/.
    nativeUpdate: {
      args: ['update'],
      installPaths: ['.local/share/cursor-agent'],
    },
  },
  grok: {
    id: 'grok',
    title: 'Grok Build CLI',
    binaryName: 'grok',
    knownCommandCandidates: [
      { kind: 'homeBinDir', relativeDir: '.grok/bin' },
      { kind: 'homePath', relativePath: '.grok/bin/grok.exe' },
      { kind: 'homeBinDir', relativeDir: '.local/bin' },
      { kind: 'absolutePath', path: '/opt/homebrew/bin/grok' },
      { kind: 'absolutePath', path: '/usr/local/bin/grok' },
    ],
    sourcePreferenceDefault: 'system-first',
    managedInstall: null,
    manualInstallKind: 'vendor_recipe',
    manualInstallRecipes: {
      darwin: [bashCurlPipe('https://x.ai/cli/install.sh')],
      linux: [bashCurlPipe('https://x.ai/cli/install.sh')],
      win32: [powershellInstall('irm https://x.ai/cli/install.ps1 | iex')],
    },
    acceptsJavaScriptFileOverride: false,
    installGuideUrl: 'https://x.ai/cli',
    docsUrl: 'https://x.ai',
  },
  agy: {
    id: 'agy',
    title: 'Antigravity CLI',
    binaryName: 'agy',
    knownCommandCandidates: [{ kind: 'homeBinDir', relativeDir: '.local/bin' }],
    sourcePreferenceDefault: 'system-first',
    // `agy` stays system/vendor installed and serves every Happier session (`agy acp`).
    managedInstall: null,
    manualInstallKind: 'vendor_recipe',
    manualInstallRecipes: {
      darwin: [bashCurlPipe('https://antigravity.google/cli/install.sh')],
      linux: [bashCurlPipe('https://antigravity.google/cli/install.sh')],
      win32: [powershellInstall('irm https://antigravity.google/cli/install.ps1 | iex')],
    },
    acceptsJavaScriptFileOverride: false,
    installGuideUrl: 'https://antigravity.google/docs/cli/install',
    docsUrl: 'https://antigravity.google/docs/cli/install',
    // Google publishes every agy release (tag = version, e.g. `1.5.18`) on this repository.
    githubReleaseRepo: 'google-antigravity/antigravity-cli',
    // `agy update` ("Update CLI" in `agy help`, 1.5.18). The official installers place the binary at
    // ~/.local/bin/agy (install.sh) and %LOCALAPPDATA%\agy\bin\agy.exe (install.ps1); agy's own
    // background updater runs only from interactive agy, so Happier-only users need this path.
    nativeUpdate: {
      args: ['update'],
      installPaths: ['.local/bin/agy', 'AppData/Local/agy/bin'],
    },
  },
  fx: {
    id: 'fx',
    title: 'FX CLI',
    binaryName: 'fx',
    knownCommandCandidates: [{ kind: 'homeBinDir', relativeDir: '.local/bin' }],
    sourcePreferenceDefault: 'system-first',
    managedInstall: null,
    manualInstallKind: 'vendor_recipe',
    manualInstallRecipes: {
      darwin: [bashCurlPipe('https://fx.sh/setup.sh')],
      linux: [bashCurlPipe('https://fx.sh/setup.sh')],
    },
    acceptsJavaScriptFileOverride: false,
    installGuideUrl: 'https://fx.sh/docs/getting-started/installation',
    docsUrl: 'https://fx.sh/docs',
  },
  droid: {
    id: 'droid',
    title: 'Factory Droid CLI',
    binaryName: 'droid',
    knownCommandCandidates: [
      { kind: 'homeBinDir', relativeDir: '.local/bin' },
      // Factory's Windows installer copies `droid.exe` into `%USERPROFILE%\bin` for every
      // published architecture (x64, x64-baseline, arm64) and appends that directory to PATH.
      { kind: 'homePath', relativePath: 'bin/droid.exe' },
    ],
    sourcePreferenceDefault: 'system-first',
    managedInstall: null,
    manualInstallKind: 'vendor_recipe',
    manualInstallRecipes: {
      darwin: [bashCurlPipe('https://app.factory.ai/cli')],
      linux: [bashCurlPipe('https://app.factory.ai/cli')],
      win32: [powershellInstall('Invoke-RestMethod https://app.factory.ai/cli/windows | Invoke-Expression')],
    },
    acceptsJavaScriptFileOverride: false,
    installGuideUrl: 'https://docs.factory.ai/cli/getting-started/quickstart',
    docsUrl: 'https://docs.factory.ai/ide-integrations',
  },
  codebuddy: {
    id: 'codebuddy',
    title: 'CodeBuddy Code CLI',
    binaryName: 'codebuddy',
    knownCommandCandidates: null,
    sourcePreferenceDefault: 'system-first',
    managedInstall: {
      kind: 'managed_package',
      packageName: '@tencent-ai/codebuddy-code',
      binaryName: 'codebuddy',
    },
    manualInstallKind: 'command',
    manualInstallRecipes: null,
    acceptsJavaScriptFileOverride: false,
    installGuideUrl: 'https://www.codebuddy.ai/docs/cli/quickstart',
    docsUrl: 'https://www.codebuddy.ai/docs/cli/acp',
  },
  goose: {
    id: 'goose',
    title: 'goose CLI',
    binaryName: 'goose',
    // The official installers place the binary in ~/.local/bin (download_cli.sh) and
    // %USERPROFILE%\.local\bin (download_cli.ps1).
    knownCommandCandidates: [{ kind: 'homeBinDir', relativeDir: '.local/bin' }],
    sourcePreferenceDefault: 'system-first',
    managedInstall: null,
    manualInstallKind: 'vendor_recipe',
    // CONFIGURE=false: the scripts otherwise end in the interactive `goose configure`.
    manualInstallRecipes: {
      darwin: [GOOSE_UNIX_INSTALL],
      linux: [GOOSE_UNIX_INSTALL],
      win32: [powershellInstall(
        "$env:CONFIGURE='false'; Invoke-RestMethod https://raw.githubusercontent.com/aaif-goose/goose/main/download_cli.ps1 | Invoke-Expression",
      )],
    },
    acceptsJavaScriptFileOverride: false,
    installGuideUrl: 'https://goose-docs.ai/docs/getting-started/installation',
    docsUrl: 'https://goose-docs.ai/docs/guides/goose-cli-commands',
    githubReleaseRepo: 'aaif-goose/goose',
    // `goose update` (goose 1.63.0 `goose --help`) replaces the release binary in place.
    nativeUpdate: {
      args: ['update'],
      installPaths: ['.local/bin/goose', '.local/bin/goose.exe'],
    },
  },
} as const;

export function getProviderCliRuntimeSpec(id: AgentId): ProviderCliRuntimeSpec {
  return PROVIDER_CLI_RUNTIME_SPECS[id];
}

export function resolveProviderCliNpmPackageName(spec: ProviderCliRuntimeSpec): string | null {
  if (spec.managedInstall?.kind === 'managed_package') return spec.managedInstall.packageName;
  return spec.npmPackageName ?? null;
}

/**
 * Where "latest" comes from: the source the managed install owner would install
 * from, else the vendor's npm package, else the vendor's GitHub releases. `null` means no
 * verified latest source.
 */
export function resolveProviderCliLatestVersionSource(spec: ProviderCliRuntimeSpec): ProviderCliLatestVersionSource | null {
  if (spec.managedInstall?.kind === 'github_release_binary') {
    return { kind: 'github_release', githubRepo: spec.managedInstall.githubRepo };
  }
  const packageName = resolveProviderCliNpmPackageName(spec);
  if (packageName) return { kind: 'npm', packageName };
  return spec.githubReleaseRepo ? { kind: 'github_release', githubRepo: spec.githubReleaseRepo } : null;
}

export function getProviderCliBinaryNames(
  id: AgentId,
  processEnv: NodeJS.ProcessEnv = process.env,
): ReadonlyArray<string> {
  const runtimeSpec = getProviderCliRuntimeSpec(id);
  const fallbackEnabled = runtimeSpec.alternativeBinaryFallbackEnabledEnvVar
    ? parseBooleanEnv(processEnv[runtimeSpec.alternativeBinaryFallbackEnabledEnvVar], true)
    : true;
  return [
    runtimeSpec.binaryName,
    ...(fallbackEnabled ? (runtimeSpec.alternativeBinaryNames ?? []) : []),
  ];
}
