import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, relative, resolve } from 'node:path';
import { SESSION_MCP_BEARER_ENV, SESSION_MCP_CONTEXT_FILE_ENV, SESSION_MCP_REGISTRATION_ENV } from '../../apps/cli/src/mcp/runtime/sessionMcpEnvironment.ts';
import { createTestTempDirectory } from './process/temporaryDirectories.mjs';

// Capture the worker's installed tools before isolating HOME. Only native
// preparation needs these paths, so leave the test environment unchanged.
export function resolveTestRustEnvironment() {
  return {
    CARGO_HOME: process.env.CARGO_HOME ?? join(homedir(), '.cargo'),
    RUSTUP_HOME: process.env.RUSTUP_HOME ?? join(homedir(), '.rustup'),
  };
}

// Shared by config-time admission and worker setup. Keep application runtime
// imports out so configuration and its readers only see disposable roots.
export function createTestHomeEnvironment() {
  const temporary = createTestTempDirectory('happier-home-');
  const env = resolveTestHomeEnvironment(temporary.root);
  mkdirSync(env.HAPPIER_HOME_DIR, { recursive: true });
  mkdirSync(env.HOME, { recursive: true });
  return { env, cleanup: temporary.cleanup };
}

// Playwright finds its installed browsers relative to HOME, which isolation replaces. Keep the
// location the runner installed into (`playwright install`); an inherited isolated Home already
// carries it from the first resolution.
function resolvePlaywrightBrowsersPath() {
  const inherited = process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (inherited) return inherited;
  const userHome = process.env.HOME || process.env.USERPROFILE;
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || (userHome && join(userHome, 'AppData', 'Local'));
    return localAppData ? join(localAppData, 'ms-playwright') : undefined;
  }
  if (process.platform === 'linux' && process.env.XDG_CACHE_HOME) {
    return join(process.env.XDG_CACHE_HOME, 'ms-playwright');
  }
  return userHome ? join(userHome, process.platform === 'darwin' ? 'Library/Caches' : '.cache', 'ms-playwright') : undefined;
}

export function resolveTestHomeEnvironment(root) {
  const playwrightBrowsersPath = resolvePlaywrightBrowsersPath();
  const env = {
    ...(playwrightBrowsersPath ? { PLAYWRIGHT_BROWSERS_PATH: playwrightBrowsersPath } : {}),
    HAPPIER_TEST_HOME_ROOT: root,
    HOME: join(root, 'user'),
    USERPROFILE: join(root, 'user'),
    HAPPIER_HOME_DIR: join(root, 'cli'),
    HAPPIER_STACK_CLI_HOME_DIR: join(root, 'cli'),
    HAPPIER_DAEMON_SERVICE_HAPPIER_HOME_DIR: join(root, 'cli'),
    HAPPIER_DAEMON_SERVICE_USER_HOME_DIR: join(root, 'user'),
    HAPPIER_SELF_HOST_INSTALL_ROOT: join(root, 'self-host-install'),
    HAPPIER_SELF_HOST_CONFIG_DIR: join(root, 'self-host'),
    HAPPIER_SELF_HOST_LOG_DIR: join(root, 'self-host-logs'),
    HAPPIER_CLAUDE_CONFIG_DIR: join(root, 'claude'),
    CLAUDE_CONFIG_DIR: '',
    // Override the calling Agent's Session before the config or worker loads CLI code.
    [SESSION_MCP_CONTEXT_FILE_ENV]: '',
    [SESSION_MCP_BEARER_ENV]: '',
    [SESSION_MCP_REGISTRATION_ENV]: '',
    CODEX_HOME: join(root, 'codex'),
    XDG_CONFIG_HOME: join(root, 'config'),
    // Servers a test starts in-process or as a child are not self-hosted installs.
    HAPPIER_INSTANCE_PING: '0',
  };
  return env;
}

export function applyTestHomeEnvironment(env, root) {
  Object.assign(env, resolveTestHomeEnvironment(root));
  // Config-time env guards an early import, but a worker's safe default user
  // Home must not shadow a fixture's explicit Home via an optional override.
  // A relay a test starts reads an empty Session input as a broken one.
  for (const key of ['HAPPIER_SELF_HOST_INSTALL_ROOT', 'HAPPIER_SELF_HOST_CONFIG_DIR', 'HAPPIER_SELF_HOST_LOG_DIR',
    SESSION_MCP_CONTEXT_FILE_ENV, SESSION_MCP_BEARER_ENV, SESSION_MCP_REGISTRATION_ENV]) {
    delete env[key];
  }
}

export function assertTestHomePath(homeDir, root = process.env.HAPPIER_TEST_HOME_ROOT) {
  const inside = root && relative(root, homeDir);
  if (!root || inside === '' || inside === '..' || inside.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) || isAbsolute(inside)) {
    throw new Error('Test configuration escaped its disposable Happier Home root');
  }
}

// Agent suites need real OS utilities and machine CLIs without discovering
// installed coding agents. Project selected tools into a disposable bin and drop the inherited PATH.
function isolateTestExecutables(root) {
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  const hostPath = String(process.env.PATH ?? '').split(delimiter).filter(Boolean);
  const tools = ['node', 'git', 'gh', 'op', 'sh', 'bash', 'env', 'ps', 'stat', 'date', 'sed', 'awk', 'grep',
    'cat', 'readlink', 'realpath', 'sleep', 'mktemp', 'mkdir', 'rmdir', 'mkfifo', 'rm', 'chmod', 'dirname', 'basename',
    'head', 'tail', 'tr', 'cut', 'sort', 'uniq', 'find', 'xargs', 'wc', 'cp', 'mv', 'ln', 'od', 'tar', 'gzip', 'which', 'id', 'uname', 'getent',
    'nohup', 'true', 'flock', 'sha256sum', 'shasum', 'rg', 'stty', 'go', 'setfacl', 'pnpm', 'npm',
    'python3', 'ssh-keygen',
    // The real tmux suites are asked for by name; without the tool they would all skip.
    ...(process.env.HAPPIER_CLI_TMUX_INTEGRATION === '1' ? ['tmux'] : []),
    ...(process.platform === 'linux' && (process.env.HAPPIER_RUN_SESSION_HOST_GATE === '1'
      || process.env.HAPPIER_LINUX_SCOPE_LIVE_TEST === '1') ? ['systemctl', 'systemd-run'] : [])];
  for (const name of tools) {
    const extensions = process.platform === 'win32' ? ['.exe', '.cmd', '.bat'] : [''];
    const executable = name === 'node' ? process.execPath : hostPath
      .flatMap(dir => extensions.map(ext => join(dir, name + ext)))
      .find(candidate => existsSync(candidate));
    if (!executable) continue;
    const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
    const contents = process.platform === 'win32'
      ? `@echo off\r\n"${executable}" %*\r\n`
      : `#!/bin/sh\nexec ${quote(executable)} "$@"\n`;
    writeFileSync(join(bin, name + (process.platform === 'win32' ? '.cmd' : '')), contents, { mode: 0o755 });
  }
  // Explicit binary overrides are test inputs too; opt in after setup, never
  // borrow a launcher override exported by the developer's active session.
  for (const key of Object.keys(process.env)) {
    // A HAPPIER_TEST_ path is no launcher: whoever started the tests handed it to them.
    if (/^HAPPIER_(?!TEST_)[A-Z0-9_]+_PATH$/.test(key)) delete process.env[key];
  }
  const directories = [bin];
  const systemRoot = process.env.SystemRoot;
  if (process.platform === 'win32' && systemRoot && isAbsolute(systemRoot)) {
    // Native process and service checks need the Windows system tools.
    const systemDirectory = join(systemRoot, 'System32');
    directories.push(systemDirectory, join(systemDirectory, 'WindowsPowerShell', 'v1.0'));
  }
  process.env.PATH = directories.join(delimiter);
}

export function installTestHomeEnvironment({ isolateExecutables = false } = {}) {
  // Test workers cannot borrow a daemon's selected server/Stack identity.
  // Cases that exercise these inputs set them explicitly after setup.
  for (const key of Object.keys(process.env)) {
    if (key === 'HAPPIER_ACTIVE_SERVER_ID' || key === 'HAPPIER_SERVER_ID'
      || key === 'HAPPIER_LOCAL_SERVER_URL' || key === 'HAPPIER_PUBLIC_SERVER_URL'
      || key === 'HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID' || key.startsWith('HAPPIER_STACK_')) {
      delete process.env[key];
    }
  }
  const home = createTestHomeEnvironment();
  applyTestHomeEnvironment(process.env, home.env.HAPPIER_TEST_HOME_ROOT);
  assertTestHomePath(process.env.HAPPIER_HOME_DIR);
  if (isolateExecutables) isolateTestExecutables(home.env.HAPPIER_TEST_HOME_ROOT);
  return home;
}
