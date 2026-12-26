import { readPlacedStackControl } from '../../runtime/shared/source_selection_rollback.mjs';
import { resolveStackSourceRuntimeDir } from '../../runtime/shared/runtime_paths.mjs';
import { projectRemoteGuestCliPayloadEnvironment } from '../../runtime/shared/source_bundle_record.mjs';
export { projectRemoteGuestCliPayloadEnvironment };
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { isAbsolute, posix, win32 } from 'node:path';

import { buildStackStableScopeId } from '../auth/stable_scope_id.mjs';
import { decodeJwtPayloadUnsafe } from '../auth/decode_jwt_payload_unsafe.mjs';
import { REQUIRED_MANAGED_LIMA_GUEST_TOOLCHAIN } from '../managed_lima/guest_toolchain.mjs';
import { resolveRemoteStackStorageDir } from './stack_paths.mjs';
import { sourceWebExportDiagnosticEnv } from '../../build/sourceWebExportArgs.mjs';
import { parseEnvToObject } from '../env/dotenv.mjs';
import { buildRuntimeSnapshotObservationExpression } from './runtime_snapshot_observation.mjs';
import { LONG_LIVED_SSH_SERVER_ALIVE } from './ssh_liveness.mjs';
import { resolveRemoteServerRuntimeConfig, projectRemoteIrohEnvironment, projectDevTargetDiagnosticsEnvironment } from './server_environment.mjs';
export { resolveRemoteServerRuntimeConfig } from './server_environment.mjs';

export function posixQuote(value) {
  return `'${String(value).replace(/'/g, `'\"'\"'`)}'`;
}

export function powershellQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

export function powershellNativeArgument(value) {
  const escaped = String(value).replace(/(\\*)"/g, (_match, backslashes) => (
    `${backslashes}${backslashes}\\"`
  ));
  return powershellQuote(escaped);
}

export function buildRemotePowerShellCommand(script) {
  return `powershell.exe -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(String(script), 'utf16le').toString('base64')}`;
}

export function prependRemotePath(target, script) {
  const entries = Array.isArray(target.remotePath) ? target.remotePath.map(String) : [];
  const workerHome = String(target.cliHomeDir ?? '').replace(/[\\/]+$/, '');
  if (workerHome) entries.unshift(`${workerHome}/cache/pnpm-toolchain${target.platform === 'windows' ? '' : '/bin'}`);
  if (entries.length === 0) return script;
  if (target.platform === 'windows') {
    return `$env:PATH = ${powershellQuote(entries.join(';'))} + [IO.Path]::PathSeparator + $env:PATH; ${script}`;
  }
  return `export PATH=${posixQuote(entries.join(':'))}:"$PATH"; ${script}`;
}

function requireRemoteRelativeWorkingDirectory(target, cwd) {
  const raw = String(cwd ?? '.').trim() || '.';
  if (/\0|\r|\n/.test(raw)) {
    throw new Error('[dev-targets] invalid remote working directory');
  }
  const slashNormalized = raw.replace(/\\/g, '/');
  if (
    slashNormalized.startsWith('/')
    || /^[A-Za-z]:\//.test(slashNormalized)
    || slashNormalized.split('/').some((segment) => segment === '..')
  ) {
    throw new Error('[dev-targets] remote working directory must stay inside the synchronized repository');
  }
  const segments = slashNormalized.split('/').filter((segment) => segment && segment !== '.');
  const root = String(target.repoDir).replace(/[\\/]+$/, '');
  return segments.length ? `${root}/${segments.join('/')}` : root;
}

function normalizeRemoteEnvironment(environment) {
  const result = [];
  for (const [key, value] of Object.entries(environment ?? {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      throw new Error(`[dev-targets] invalid remote environment key: ${key}`);
    }
    const normalized = String(value ?? '');
    if (normalized.includes('\0')) {
      throw new Error(`[dev-targets] invalid remote environment value for ${key}`);
    }
    result.push([key, normalized]);
  }
  return result;
}

function requireRemoteExecutionId(executionId) {
  const normalized = String(executionId ?? '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/.test(normalized)) {
    throw new Error('[dev-targets] remote execution id must be a path-safe opaque identifier');
  }
  return normalized;
}

function resolveRemoteExecutionPidFile(target, executionId) {
  const normalizedHome = String(target.cliHomeDir).replace(/[\\/]+$/, '');
  return `${normalizedHome}/remote-exec/${requireRemoteExecutionId(executionId)}.pid`;
}

export function buildRemoteExecCommand(
  target,
  { executionId, cwd = '.', commandArgs, environment = {}, lifetimeStdin = false, controlStdin = false, toolingRepoDir } = {},
) {
  if (toolingRepoDir) target = { ...target, repoDir: toolingRepoDir };
  const args = Array.isArray(commandArgs) ? commandArgs.map(String) : [];
  if (args.length === 0 || !args[0]) {
    throw new Error('[dev-targets] remote command is required');
  }
  if (args.some((value) => value.includes('\0'))) {
    throw new Error('[dev-targets] remote command arguments cannot contain NUL bytes');
  }
  const workingDirectory = requireRemoteRelativeWorkingDirectory(target, cwd);
  const environmentEntries = normalizeRemoteEnvironment(environment);
  const normalizedExecutionId = requireRemoteExecutionId(executionId);
  const pidFile = resolveRemoteExecutionPidFile(target, normalizedExecutionId);
  if (target.platform === 'windows') {
    return wrapRemoteScript(
      target,
      [
        '$ErrorActionPreference = "Stop"',
        "$ProgressPreference = 'SilentlyContinue'",
        `$pidFile = ${powershellQuote(pidFile)}`,
        'New-Item -ItemType Directory -Force -Path (Split-Path -Parent $pidFile) | Out-Null',
        '$selfProcess = Get-Process -Id $PID',
        '"$PID|$($selfProcess.StartTime.ToUniversalTime().Ticks)" | Set-Content -LiteralPath $pidFile -Encoding Ascii -NoNewline',
        'try { '
          + `Set-Location -LiteralPath ${powershellQuote(workingDirectory)}; `
          + environmentEntries.map(([key, value]) => `$env:${key} = ${powershellQuote(value)}; `).join('')
          + `& ${args.map(powershellNativeArgument).join(' ')}; `
          + '$commandStatus = $LASTEXITCODE; '
          + 'if ($null -eq $commandStatus) { $commandStatus = 0 }; '
          + 'exit $commandStatus '
          + '} finally { Remove-Item -Force -ErrorAction SilentlyContinue -LiteralPath $pidFile }',
      ].join('; '),
    );
  }
  const body = [
      'set -euo pipefail',
      `cd -- ${posixQuote(workingDirectory)}`,
      ...environmentEntries.map(([key, value]) => `export ${key}=${posixQuote(value)}`),
      `exec ${args.map(posixQuote).join(' ')}`,
  ].join('; ');
  const custody = `${requireRemoteRelativeWorkingDirectory(target, '.')}/apps/stack/scripts/utils/dev_targets/remote_execution_custody.sh`;
  // Custody must let the browser worker finish closing its detached Chromium
  // session after controller loss, just as the foreground browser owner does.
  const browserKind = environment.HAPPIER_STACK_PROCESS_KIND === 'browser' ? 'HAPPIER_STACK_PROCESS_KIND=browser ' : '';
  return wrapRemoteScript(target, `exec env ${lifetimeStdin ? 'HAPPIER_REMOTE_EXEC_LIFELINE=1 ' : ''}${controlStdin ? 'HAPPIER_REMOTE_EXEC_CONTROL_STDIN=1 ' : ''}${browserKind}bash ${posixQuote(custody)} run ${posixQuote(pidFile)} ${posixQuote(normalizedExecutionId)} bash -c ${posixQuote(body)}`);
}

export function buildRemoteQaBrowserStopCommand(target, { stackName, ownerStartedAt }) {
  if (target.platform !== 'posix') throw new Error('[dev-targets] QA browser retirement requires a POSIX host');
  const paths = resolveRemoteStackStatePaths(target, { stackName, runtimeMode: 'controlled' });
  const helper = `${String(target.repoDir).replace(/[\\/]+$/, '')}/apps/stack/scripts/utils/dev_targets/qa_browser_retirement.mjs`;
  // Retirement only needs OS ownership/lifecycle leaves. Neither mirror admission
  // nor an inherited source-runtime preload may acquire dependency custody here.
  // Replace the login shell on both paths so its EXIT/logout hooks cannot
  // overwrite the unavailable-helper status before SSH returns it.
  // An older helper must never interpret scoped retirement as a full Stack sweep.
  const scope = ownerStartedAt === undefined ? '--stop-stack' : '--stop-owner';
  const ownerArg = ownerStartedAt === undefined ? '' : ` ${posixQuote(ownerStartedAt)}`;
  return wrapRemoteScript(target, `set -e; if ! test -f ${posixQuote(helper)}; then echo 'browser cleanup helper unavailable' >&2; exec /bin/sh -c 'exit 127'; fi; exec env -u NODE_OPTIONS node --experimental-strip-types ${posixQuote(helper)} ${scope} ${posixQuote(stackName)} ${posixQuote(paths.stackEnvPath)}${ownerArg}`);
}

export function buildRemoteCancelCommand(target, { executionId, toolingRepoDir } = {}) {
  if (toolingRepoDir) target = { ...target, repoDir: toolingRepoDir };
  const normalizedExecutionId = requireRemoteExecutionId(executionId);
  const pidFile = resolveRemoteExecutionPidFile(target, normalizedExecutionId);
  if (target.platform === 'windows') {
    return wrapRemoteScript(
      target,
      [
        '$ErrorActionPreference = "Stop"',
        "$ProgressPreference = 'SilentlyContinue'",
        `$pidFile = ${powershellQuote(pidFile)}`,
        'if (-not (Test-Path -LiteralPath $pidFile)) { exit 0 }',
        'try { '
          + '$identity = (Get-Content -Raw -LiteralPath $pidFile).Trim().Split(\'|\'); '
          + 'if ($identity.Count -ne 2) { exit 0 }; '
          + '[int]$remoteProcessId = 0; [long]$remoteStartTicks = 0; '
          + 'if (-not [int]::TryParse($identity[0], [ref]$remoteProcessId)) { exit 0 }; '
          + 'if (-not [long]::TryParse($identity[1], [ref]$remoteStartTicks)) { exit 0 }; '
          + '$remoteProcess = Get-Process -Id $remoteProcessId -ErrorAction SilentlyContinue; '
          + 'if ($null -eq $remoteProcess -or $remoteProcess.StartTime.ToUniversalTime().Ticks -ne $remoteStartTicks) { '
          + 'Remove-Item -Force -ErrorAction SilentlyContinue -LiteralPath $pidFile; exit 0 }; '
          + 'taskkill.exe /PID $remoteProcessId /T /F | Out-Null; '
          + 'if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; '
          + 'Remove-Item -Force -ErrorAction SilentlyContinue -LiteralPath $pidFile; '
          + 'exit 0 '
          + '} catch { Write-Error $_; exit 1 }',
      ].join('; '),
    );
  }
  const custody = `${requireRemoteRelativeWorkingDirectory(target, '.')}/apps/stack/scripts/utils/dev_targets/remote_execution_custody.sh`;
  return wrapRemoteScript(target, `bash ${posixQuote(custody)} cancel ${posixQuote(pidFile)} ${posixQuote(normalizedExecutionId)}`);
}

export function wrapRemoteScript(target, script) {
  const wrappedScript = prependRemotePath(target, script);
  if (target.platform === 'windows') {
    return buildRemotePowerShellCommand(wrappedScript);
  }
  // Replace SSH's shell so its logout hook cannot replace the actual status.
  return `exec bash -lc ${posixQuote(wrappedScript)}`;
}

function buildWindowsOrphanedMutagenCleanupScript() {
  return [
    'try {',
    `  $mutagenAgents = @(Get-CimInstance -ClassName Win32_Process -Filter "Name = 'mutagen-agent.exe'" -ErrorAction SilentlyContinue);`,
    '  foreach ($agent in $mutagenAgents) {',
    '    $launcher = Get-CimInstance -ClassName Win32_Process -Filter ("ProcessId = {0}" -f $agent.ParentProcessId) -ErrorAction SilentlyContinue;',
    "    if ($null -eq $launcher -or $launcher.Name -ne 'cmd.exe') { continue };",
    '    $sshParentPid = [int]$launcher.ParentProcessId;',
    '    if (-not (Get-Process -Id $sshParentPid -ErrorAction SilentlyContinue)) {',
    '      & taskkill.exe /PID ([string]$launcher.ProcessId) /T /F | Out-Null',
    '    }',
    '  }',
    '} catch { }',
  ].join(' ');
}

export function buildRemoteEnsureDirectoriesCommand(target, options = {}) {
  const additional = usesRetainedRemoteStackState(options.runtimeMode)
    ? (() => { const paths = resolveRemoteStackStatePaths(target, options); return [paths.stackBaseDir, paths.cliHomeDir, paths.workspaceDir]; })()
    : [];
  if (target.platform === 'windows') {
    return wrapRemoteScript(
      target,
      [
        '$ErrorActionPreference = "Stop"',
        "$ProgressPreference = 'SilentlyContinue'",
        buildWindowsOrphanedMutagenCleanupScript(),
        `New-Item -ItemType Directory -Force -Path ${powershellQuote(target.repoDir)} | Out-Null`,
        `New-Item -ItemType Directory -Force -Path ${powershellQuote(target.cliHomeDir)} | Out-Null`,
        ...additional.map(path => `New-Item -ItemType Directory -Force -Path ${powershellQuote(path)} | Out-Null`),
      ].join('; '),
    );
  }
  return wrapRemoteScript(
    target,
    `set -euo pipefail; mkdir -p -- ${[target.repoDir, target.cliHomeDir, ...additional].map(posixQuote).join(' ')}`,
  );
}

export const REMOTE_DOCTOR_RUNTIME_TARGET_PREFIX = '__HAPPIER_RUNTIME_TARGET__=';

export function buildRemoteDoctorCommand(target) {
  const runtimeTargetExpression = JSON.stringify(REMOTE_DOCTOR_RUNTIME_TARGET_PREFIX)
    + ' + JSON.stringify({platform:process.platform,arch:process.arch})';
  if (target.platform === 'windows') {
    return wrapRemoteScript(
      target,
      [
        '$ErrorActionPreference = "Stop"',
        ...REQUIRED_MANAGED_LIMA_GUEST_TOOLCHAIN.map(({ command, label }) => (
          `if (-not (Get-Command ${command} -ErrorAction SilentlyContinue)) { throw "${label} is required on the remote target" }`
        )),
        ...REQUIRED_MANAGED_LIMA_GUEST_TOOLCHAIN.flatMap(({ command }) => [
          `${command} --version`,
          'if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }',
        ]),
        `node -p ${powershellNativeArgument(runtimeTargetExpression)}`,
        'exit $LASTEXITCODE',
      ].join('; '),
    );
  }
  return wrapRemoteScript(
    target,
    [
      'set -euo pipefail',
      ...REQUIRED_MANAGED_LIMA_GUEST_TOOLCHAIN.map(({ command, label }) => (
        `command -v ${command} >/dev/null || { echo "${label} is required on the remote target" >&2; exit 127; }`
      )),
      ...REQUIRED_MANAGED_LIMA_GUEST_TOOLCHAIN.map(({ command }) => `${command} --version`),
      `node -p ${posixQuote(runtimeTargetExpression)}`,
    ].join('; '),
  );
}

/**
 * Reads a Stack's own server identity record on a target, or with `serverIdentityId` replaces it
 * there (private directory and file, atomic rename). The record carry owner supplies the path.
 */
export function buildRemoteServerIdentityRecordCommand(target, { recordPath, serverIdentityId = null }) {
  const expression = serverIdentityId === null ? [
    "const fs = require('node:fs');",
    `try { process.stdout.write(fs.readFileSync(${JSON.stringify(recordPath)}, 'utf8')); }`,
    "catch (error) { if (error.code !== 'ENOENT') throw error; }",
  ].join('\n') : [
    "const fs = require('node:fs'), path = require('node:path');",
    `const recordPath = ${JSON.stringify(recordPath)};`,
    'fs.mkdirSync(path.dirname(recordPath), { recursive: true, mode: 0o700 });',
    'const temporaryPath = `${recordPath}.${process.pid}.tmp`;',
    `fs.writeFileSync(temporaryPath, ${JSON.stringify(`${serverIdentityId}\n`)}, { mode: 0o600 });`,
    'fs.renameSync(temporaryPath, recordPath);',
  ].join('\n');
  if (target.platform === 'windows') {
    return wrapRemoteScript(target, ['$ErrorActionPreference = "Stop"', `node -e ${powershellNativeArgument(expression)}`,
      'exit $LASTEXITCODE'].join('; '));
  }
  return wrapRemoteScript(target, ['set -euo pipefail', `exec node -e ${posixQuote(expression)}`].join('; '));
}

export function buildRemoteInstallCredentialCommand(target, { stagedPath, finalPath, clearAll = false }) {
  // Preserve target enrollment within an Account, but carry an explicit
  // controller re-login across Accounts. CLI auth owns selecting the Machine
  // for the new token subject; do not copy or rewrite its settings here.
  // Inline the existing decoder: credential seeding can precede mirror refresh.
  const expression = stagedPath === null ? [
    "const fs = require('node:fs'), path = require('node:path');",
    `const finalPath = ${JSON.stringify(finalPath)};`,
    'const home = path.dirname(path.dirname(path.dirname(finalPath)));',
    "fs.rmSync(finalPath, { force: true });",
    "fs.rmSync(path.join(home, 'access.key'), { force: true });",
    ...(clearAll ? [
      "const servers = path.join(home, 'servers');",
      "if (fs.existsSync(servers)) for (const entry of fs.readdirSync(servers, { withFileTypes: true })) {",
      "  if (entry.isDirectory()) fs.rmSync(path.join(servers, entry.name, 'access.key'), { force: true });",
      '}',
    ] : []),
  ].join('\n') : [
    "const fs = require('node:fs'), path = require('node:path');",
    `const decodeJwtPayloadUnsafe = ${decodeJwtPayloadUnsafe.toString()};`,
    `const stagedPath = ${JSON.stringify(stagedPath)}, finalPath = ${JSON.stringify(finalPath)};`,
    "const seed = fs.readFileSync(stagedPath, 'utf8');",
    "const existing = fs.existsSync(finalPath) ? fs.readFileSync(finalPath, 'utf8') : '';",
    'const accountId = raw => {',
    '  try {',
    '    const sub = decodeJwtPayloadUnsafe(JSON.parse(raw).token)?.sub;',
    "    return typeof sub === 'string' && sub.trim() ? sub.trim() : null;",
    '  } catch { return null; }',
    '};',
    'const seedAccountId = accountId(seed), existingAccountId = accountId(existing);',
    'if (!existing || (seedAccountId && existingAccountId && seedAccountId !== existingAccountId)) {',
    '  fs.mkdirSync(path.dirname(finalPath), { recursive: true, mode: 0o700 });',
    "  if (process.platform !== 'win32') {",
    '    fs.chmodSync(path.dirname(finalPath), 0o700);',
    '    fs.chmodSync(stagedPath, 0o600);',
    '  }',
    '  fs.renameSync(stagedPath, finalPath);',
    '} else { fs.unlinkSync(stagedPath); }',
  ].join('\n');
  if (target.platform === 'windows') {
    return wrapRemoteScript(
      target,
      [
        '$ErrorActionPreference = "Stop"',
        `node -e ${powershellNativeArgument(expression)}`,
        'exit $LASTEXITCODE',
      ].join('; '),
    );
  }
  return wrapRemoteScript(
    target,
    [
      'set -euo pipefail',
      `exec node -e ${posixQuote(expression)}`,
    ].join('; '),
  );
}

function requireServicePort(value, label, { optional = false } = {}) {
  if (optional && value == null) return null;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error(`[dev-targets] ${label} must be an integer from 1024 to 65535`);
  }
  return port;
}

function normalizeRemoteServerRuntimeConfig(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('[dev-targets] remote server placement requires a supported server runtime configuration');
  }
  const environment = config.environment ?? {};
  if (!environment || typeof environment !== 'object' || Array.isArray(environment)) {
    throw new Error('[dev-targets] remote server semantic environment must be an object');
  }
  const envProvider = environment.HAPPIER_DB_PROVIDER;
  if (
    config.dbProvider != null
    && envProvider != null
    && String(config.dbProvider).trim().toLowerCase() !== String(envProvider).trim().toLowerCase()
  ) {
    throw new Error('[dev-targets] remote server runtime DB provider configuration conflicts');
  }
  return resolveRemoteServerRuntimeConfig({
    serverComponentName: config.serverComponentName,
    env: {
      ...environment,
      ...(config.dbProvider != null ? { HAPPIER_DB_PROVIDER: config.dbProvider } : {}),
    },
  });
}

function requireStableOuterServerUrl(value, { label = '--server-public-url' } = {}) {
  const urlText = String(value ?? '').trim();
  if (!urlText || /[\0\r\n]/.test(urlText)) {
    throw new Error(`[dev-targets] remote server placement requires a stable outer ${label}`);
  }
  let url;
  try {
    url = new URL(urlText);
  } catch {
    throw new Error(`[dev-targets] remote server placement requires an HTTP(S) ${label}`);
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error(`[dev-targets] remote server placement requires an HTTP(S) ${label}`);
  }
  return urlText;
}

function buildRemoteDevArgs({ services, serverUrl, publicServerUrl, startMobile }) {
  const args = [];
  if (!services.server) args.push('--no-server');
  if (!services.expo) args.push('--no-ui');
  if (!services.daemon) args.push('--no-daemon');
  args.push('--no-browser', '--no-dev-targets', '--watch');
  if (services.expo && startMobile) args.push('--mobile');
  if (services.server) {
    if (publicServerUrl) args.push(`--server-public-url=${publicServerUrl}`);
  } else {
    args.push(`--server-url=${serverUrl}`);
    if (publicServerUrl) args.push(`--server-public-url=${publicServerUrl}`);
  }
  return args;
}

function formatPosixDevArg(arg) {
  const separator = arg.indexOf('=');
  if (separator < 0) return arg;
  return `${arg.slice(0, separator + 1)}${posixQuote(arg.slice(separator + 1))}`;
}

function formatPowerShellDevArg(arg) {
  const separator = arg.indexOf('=');
  if (separator < 0) return arg;
  return `${arg.slice(0, separator + 1)}${powershellQuote(arg.slice(separator + 1))}`;
}

function resolveRemoteTargetStackName(target, { stackName } = {}) {
  const controllerStackName = String(stackName ?? '').trim();
  const targetName = String(target?.name ?? '').trim().toLowerCase();
  if (!controllerStackName || !targetName) {
    throw new Error('[dev-targets] remote Stack identity requires controller Stack and target names');
  }
  const targetToken = targetName
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'target';
  const fingerprint = createHash('sha256')
    .update(`${controllerStackName}\0${targetName}\0${String(target.repoDir ?? '')}\0${String(target.cliHomeDir ?? '')}`)
    .digest('hex')
    .slice(0, 16);
  return `dev-target-${targetToken}-${fingerprint}`;
}

export function usesRetainedRemoteStackState(runtimeMode) {
  return runtimeMode === 'controlled' || runtimeMode === 'source-snapshot';
}

export function resolveRemoteStackStatePaths(target, { stackName, runtimeMode = 'source' } = {}) {
  const retainedState = usesRetainedRemoteStackState(runtimeMode);
  if (retainedState) {
    const pathApi = target.platform === 'windows' ? win32 : posix;
    const relativeHome = pathApi.relative(String(target.repoDir).replaceAll('\\', '/'), String(target.cliHomeDir).replaceAll('\\', '/'));
    if (!pathApi.isAbsolute(relativeHome) && relativeHome !== '..' && !relativeHome.startsWith(`..${pathApi.sep}`)) {
      throw new Error('[dev-targets] controlled CLI state and workspace must be outside the one-way source replica; configure an external target cli-home-dir');
    }
  }
  const remoteStackName = retainedState ? stackName : resolveRemoteTargetStackName(target, { stackName });
  const stackStorageDir = resolveRemoteStackStorageDir(target.cliHomeDir);
  const stackBaseDir = `${stackStorageDir}/${remoteStackName}`;
  return {
    activeServerId: buildStackStableScopeId({
      stackName: remoteStackName,
      cliIdentity: 'default',
    }),
    stackName: remoteStackName,
    stackStorageDir,
    stackBaseDir,
    stackEnvPath: `${stackBaseDir}/env`,
    cliHomeDir: retainedState ? `${stackBaseDir}/cli` : String(target.cliHomeDir).replace(/[\\/]+$/, ''),
    workspaceDir: `${stackBaseDir}/workspace`,
    serverLightDataDir: `${stackBaseDir}/server-light`,
  };
}

export function buildRemoteStackRetirementProbeCommand(target, { stackName, runtimeMode = 'source', preserveDaemon = false } = {}) {
  const { stackBaseDir, stackName: remoteStackName, stackEnvPath, cliHomeDir } = resolveRemoteStackStatePaths(target, { stackName, runtimeMode });
  const runtimeStatePath = `${stackBaseDir}/stack.runtime.json`;
  // Reboots leave state files behind. Runtime ownership, not file presence,
  // proves whether recorded processes still require retirement. Legacy Expo
  // records are checked separately because they can outlive their runner.
  const expression = [
    "const fs = require('node:fs'), path = require('node:path');",
    '(async () => {',
    `if (fs.existsSync(${JSON.stringify(runtimeStatePath)})) {`,
    ...remoteStackControlImports(target, { stackBaseDir, runtimeMode }),
    "  const { readStackRuntimeStateFile, hasTrustedStackRuntimeLifecycle } = await importStackControl('apps/stack/scripts/utils/stack/runtime_state.mjs');",
    `  const state = await readStackRuntimeStateFile(${JSON.stringify(runtimeStatePath)});`,
    '  if (!state) {',
    // A reboot retires the prior process lifetime even when its last state
    // write was lost. Current-boot corruption still cannot prove absence.
    `    fs.readFileSync(${JSON.stringify(runtimeStatePath)}, 'utf8');`,
    "    const bootedAt = Date.now() - require('node:os').uptime() * 1000;",
    `    if (!(fs.statSync(${JSON.stringify(runtimeStatePath)}).mtimeMs < bootedAt)) process.exit(1);`,
    '  }',
    // An interrupted full Stop must still account for a preserved daemon, but
    // its request alone cannot keep an already-retired runtime alive forever.
    `  if (await hasTrustedStackRuntimeLifecycle(state, ${JSON.stringify({ stackName: remoteStackName, envPath: stackEnvPath, cliHomeDir })}, { preserveDaemon: ${preserveDaemon === true} && !state?.stopRequest })) process.exit(1);`,
    '}',
    `const base = ${JSON.stringify(stackBaseDir)};`,
    "for (const [kind, file] of [['expo-dev','expo.state.json'],['mobile','expo.state.json'],['ui-dev','ui.state.json'],['mobile-dev','mobile.state.json']]) {",
    "  const root = path.join(base, kind); if (!fs.existsSync(root)) continue;",
    "  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {",
    "    if (!entry.isDirectory()) continue; const state = path.join(root, entry.name, file);",
    "    if (!fs.existsSync(state)) continue; const pid = Number(JSON.parse(fs.readFileSync(state, 'utf8')).pid);",
    "    if (!Number.isInteger(pid) || pid <= 1) continue;",
    "    try { process.kill(pid, 0); process.exit(1); } catch (error) { if (error.code !== 'ESRCH') throw error; }",
    '  }',
    '}',
    '})().catch(error => { console.error(error); process.exit(1); });',
  ].join('\n');
  return buildRemoteStackInlineCommand(target, runtimeMode, expression);
}

export function buildRemoteRuntimeSnapshotImportCommand(target, { stackName, archivePath, snapshotId, requiredComponents }) {
  const paths = resolveRemoteStackStatePaths(target, { stackName, runtimeMode: 'controlled' });
  const args = ['./apps/stack/scripts/utils/dev_targets/runtime_artifact_transfer.mjs', `--archive=${archivePath}`, `--stack-base-dir=${paths.stackBaseDir}`, `--snapshot-id=${snapshotId}`,
    ...(requiredComponents ? [`--required-components=${requiredComponents.join(',')}`] : [])];
  const quote = target.platform === 'windows' ? powershellQuote : posixQuote;
  return wrapRemoteScript(target, target.platform === 'windows'
    ? `$ErrorActionPreference = 'Stop'; Set-Location -LiteralPath ${quote(target.repoDir)}; node ${args.map(quote).join(' ')}; exit $LASTEXITCODE`
    : `set -euo pipefail; cd -- ${quote(target.repoDir)}; exec node ${args.map(quote).join(' ')}`);
}

export function buildRemoteStackDatabaseIdentityCommand(target, { stackName, configuredOnly = true }) {
  const runtimeMode = 'source-snapshot';
  const paths = resolveRemoteStackStatePaths(target, { stackName, runtimeMode });
  const controlImports = remoteStackControlImports(target, { ...paths, runtimeMode, controlComponent: 'server' });
  const expression = configuredOnly ? [
    '(async () => {',
    "const { readFile } = require('node:fs/promises');",
    ...controlImports,
    "const { parseEnvToObject } = await importStackControl('apps/stack/scripts/utils/env/dotenv.mjs');",
    "const { readLocalStackDatabaseIdentity } = await importStackControl('apps/stack/scripts/stack/stack_database_identity.mjs');",
    `const env = parseEnvToObject(await readFile(${JSON.stringify(paths.stackEnvPath)}, 'utf8'));`,
    `const identity = await readLocalStackDatabaseIdentity({ env, stackBaseDir: ${JSON.stringify(paths.stackBaseDir)} });`,
    'process.stdout.write(JSON.stringify(identity));',
    '})().catch(() => { process.exitCode = 1; });',
  ].join('\n') : [
    'function fail() { process.exitCode = 1; }',
    buildRuntimeSnapshotObservationExpression({ target, paths, services: { server: true }, databaseOnly: true, controlImports }),
  ].join('\n');
  return buildRemoteStackInlineCommand(target, runtimeMode, expression);
}

export function buildRemoteRuntimeSnapshotProbeCommand(target, { stackName, snapshotId, runtimeMode = 'controlled', services = {}, sourceUi = 'export', includeDaemonServerUrl = false, observeLive = false }) {
  const paths = resolveRemoteStackStatePaths(target, { stackName, runtimeMode });
  const statePath = paths.stackBaseDir + '/stack.runtime.json';
  const components = ['server', 'daemon'].filter(component => services[component] === true);
  const daemonEndpointProbe = includeDaemonServerUrl ? [
    'const daemonServerUrl = s.serverConnection?.internalServerUrl ?? (s.ports?.server ? `http://127.0.0.1:${s.ports.server}` : null);',
    "if (typeof daemonServerUrl !== 'string' || !daemonServerUrl) fail('daemon_server_endpoint_missing');",
    'observed.daemonServerUrl = daemonServerUrl;',
    'observed.serverPort = s.ports?.server ?? null;',
  ] : [];
  const sourceProbe = [
    'const sourceRuntimeIdentities = {};',
    `for (const component of ${JSON.stringify(components)}) {`,
    '  const identity = s.sourceRuntimeIdentities?.[component];',
    "  if (typeof identity?.selected !== 'string' || !identity.selected) fail('runtime_identity_missing', { component });",
    "  if (identity.loaded !== identity.selected) fail('runtime_identity_not_loaded', { component });",
    '  sourceRuntimeIdentities[component] = { selected: identity.selected, loaded: identity.loaded };',
    '}',
    "if (!Object.keys(sourceRuntimeIdentities).length) fail('runtime_identity_missing');",
    'const observed = { sourceRuntimeIdentities, startedAt: s.startedAt };',
    ...daemonEndpointProbe,
    ...(services.server ? [
      sourceUi === 'auto'
        ? "if (s.sourceUi !== 'export' && s.sourceUi !== 'borrowed') fail('runtime_ui_mode_mismatch'); observed.sourceUi = s.sourceUi;"
        : `if (s.sourceUi !== ${JSON.stringify(sourceUi === 'export' ? 'export' : 'disabled')}) fail('runtime_ui_mode_mismatch'); observed.sourceUi = s.sourceUi;`,
      "if (s.sourceUi === 'export') {",
      "  if (typeof s.sourceUiLaunch?.uiDir !== 'string' || !s.sourceUiLaunch.uiDir.trim()) fail('runtime_ui_launch_missing');",
      '  observed.sourceUiLaunch = { uiDir: s.sourceUiLaunch.uiDir };',
      '}',
    ] : []),
    'process.stdout.write(JSON.stringify(observed));',
  ].join('\n');
  const expression = [
    "const fs=require('node:fs');",
    `const statePath=${JSON.stringify(statePath)};`,
    "function fail(code, details = {}) { process.stderr.write(JSON.stringify({ ok: false, error: { code, statePath, ...details, recovery: 'Inspect this target with dev-targets status/doctor and recover the named Stack through stack start --restart.' } }) + '\\n'); process.exit(1); }",
    "let raw; try { raw=fs.readFileSync(statePath,'utf8'); } catch(error) { fail(error.code === 'ENOENT' ? 'runtime_state_missing' : 'runtime_state_unreadable', { causeCode: error.code }); }",
    "if (!raw.trim()) fail('runtime_state_empty');",
    "let s; try { s=JSON.parse(raw); } catch { fail('runtime_state_invalid'); }",
    "if (!s || typeof s !== 'object' || Array.isArray(s)) fail('runtime_state_invalid');",
    observeLive && runtimeMode === 'source-snapshot'
      ? buildRuntimeSnapshotObservationExpression({ target, paths, services,
        controlImports: remoteStackControlImports(target, { ...paths, runtimeMode,
          controlComponent: services.server ? 'server' : 'daemon' }) })
      : runtimeMode === 'source-snapshot'
      ? sourceProbe
      : includeDaemonServerUrl ? ['const observed = {};', ...daemonEndpointProbe, 'process.stdout.write(JSON.stringify(observed));'].join('\n')
        : `if (s.runtimeSnapshotId!==${JSON.stringify(snapshotId)}) fail('runtime_snapshot_mismatch');`,
  ].join('');
  return buildRemoteStackInlineCommand(target, runtimeMode, expression);
}

// These belong to the target's Stack wrapper/initializer even when the current
// service selection does not emit them. Other explicit stack env entries are
// operator configuration, rather than inherited controller process state.
const REMOTE_STACK_ENV_FILE_KEYS = {
  server: 'HAPPIER_STACK_REMOTE_SERVER_ENV_FILE',
  daemon: 'HAPPIER_STACK_REMOTE_DAEMON_ENV_FILE',
};

// The placed source selection supplies its tooling pin in the worker launcher.
const REMOTE_STACK_TOOLING_PIN = 'HAPPIER_STACK_COMMITTED_TOOLING_REPO';
const REMOTE_STACK_SOURCE_NODE_ARGS = ['--conditions=happier-source', '--import=./packages/cli-common/registerSourceRuntime.mjs'];

const REMOTE_STACK_PLACEMENT_ENV_KEYS = new Set([
  REMOTE_STACK_TOOLING_PIN,
  ...Object.values(REMOTE_STACK_ENV_FILE_KEYS),
  'PATH', 'HOME', 'USERPROFILE', 'PWD', 'OLDPWD',
  'HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID',
  'HAPPIER_STACK_HOME_DIR', 'HAPPIER_STACK_STORAGE_DIR', 'HAPPIER_STACK_WORKSPACE_DIR',
  'HAPPIER_STACK_RUNTIME_DIR', 'HAPPIER_STACK_RUNTIME_STATE_PATH', 'HAPPIER_STACK_ENV_FILE',
  'HAPPIER_STACK_STACK', 'HAPPIER_STACK_REPO_DIR', 'HAPPIER_STACK_CLI_HOME_DIR',
  'HAPPIER_STACK_PM_CACHE_BASE_DIR', 'HAPPIER_STACK_INVOKED_CWD', 'HAPPIER_STACK_UI_BUILD_DIR',
  'HAPPIER_STACK_LOG_TEE_DIR', 'HAPPIER_STACK_RUNNER_LOG_PATH', 'HAPPIER_STACK_CLI_ROOT_DISABLE',
  'HAPPIER_STACK_SYNC_BUNDLED_WORKSPACES', 'HAPPIER_STACK_UPDATE_CHECK', 'HAPPIER_STACK_SOURCE_MIRROR',
  'HAPPIER_STACK_SERVER_COMPONENT', 'HAPPIER_STACK_SERVER_PORT', 'HAPPIER_DB_PROVIDER',
  'HAPPIER_SERVER_LIGHT_DATA_DIR', 'HAPPIER_SERVER_LIGHT_FILES_DIR', 'HAPPIER_SERVER_LIGHT_DB_DIR',
  'HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_CANONICAL_SERVER_URL',
  'HAPPIER_STACK_DAEMON_WAIT_FOR_AUTH', 'HAPPIER_DEV_TARGET_EXECUTION',
  'HAPPIER_STACK_EXPO_DEV_PORT', 'HAPPIER_STACK_EXPO_DEV_PORT_STRATEGY', 'HAPPIER_STACK_EXPO_HOST',
  'HAPPIER_STACK_EXPO_PUBLIC_PORT', 'EXPO_PACKAGER_PROXY_URL', 'HAPPIER_STACK_EXPO_SOURCE_STACK',
  // This is an invocation-only diagnostic, not retained Stack configuration.
  'HAPPIER_STACK_SERVER_CPU_PROF',
]);

// stack new creates these worker-local defaults. Storage, identity, auth-seed
// ownership and managed-infrastructure credentials must survive projection;
// arbitrary worker hand edits are not another operator configuration source.
const REMOTE_STACK_RETAINED_ENV_KEYS = [
  ...REMOTE_STACK_PLACEMENT_ENV_KEYS,
  'HAPPIER_STACK_STACK_REMOTE', 'HAPPIER_STACK_AUTO_AUTH_SEED', 'HAPPIER_STACK_AUTH_SEED_FROM',
  'HAPPIER_STACK_QA_DAEMON_TARGETS', 'HAPPIER_STACK_QA_BROWSER_TARGETS', 'HAPPIER_STACK_RUNTIME_MODE',
  'HAPPIER_STACK_MANAGED_INFRA', 'HAPPIER_STACK_PG_USER', 'HAPPIER_STACK_PG_PASSWORD', 'HAPPIER_STACK_PG_DATABASE',
  'HAPPIER_STACK_HANDY_MASTER_SECRET_FILE', 'HAPPIER_STACK_SERVER_BACKEND_PORT',
  'HAPPIER_STACK_PG_PORT', 'HAPPIER_STACK_REDIS_PORT', 'HAPPIER_STACK_MINIO_PORT', 'HAPPIER_STACK_MINIO_CONSOLE_PORT',
  'DATABASE_URL', 'REDIS_URL', 'S3_ACCESS_KEY', 'S3_SECRET_KEY', 'S3_BUCKET',
  'S3_HOST', 'S3_PORT', 'S3_USE_SSL', 'S3_PUBLIC_URL',
];

function selectRemoteOperatorStackEnvironment(entries, excludedKeys) {
  return entries.filter(([key, value]) => {
    // The host relay and target-local SQLite storage belong to their own owners.
    if (key === 'HAPPIER_STACK_IROH_RELAY' || excludedKeys.has(key)) return false;
    return key !== 'DATABASE_URL' || !value.trim().startsWith('file:');
  });
}

function readRemoteOperatorStackEnvironment(target, env, stackEnvLines, services) {
  const envPath = env.HAPPIER_STACK_ENV_FILE;
  if (!envPath) return { entries: [], workerFiles: [] };
  let stackEnv;
  try { stackEnv = parseEnvToObject(readFileSync(envPath, 'utf8')); }
  catch {
    throw Object.assign(new Error('[dev-targets] Cannot read the controller stack env file; restore it before starting placed services.'),
      { code: 'remote_stack_env_unreadable', retryable: false, phase: 'environment' });
  }
  const normalizeName = key => target.platform === 'windows' ? key.toUpperCase() : key;
  const excludedKeys = new Set([...REMOTE_STACK_PLACEMENT_ENV_KEYS,
    ...stackEnvLines.map(line => normalizeName(line.slice(0, line.indexOf('='))))]);
  const normalized = Object.entries(stackEnv).map(([key, value]) => [normalizeName(key), value]);
  const entries = selectRemoteOperatorStackEnvironment(normalized, excludedKeys);
  for (const [key, value] of entries) {
    if (/[\0]/.test(key) || /[\0]/.test(value)) {
      throw Object.assign(new Error('[dev-targets] Invalid operator stack env entry; environment names and values cannot contain NUL.'),
        { code: 'remote_stack_env_invalid', retryable: false, phase: 'environment' });
    }
  }
  const config = new Map(normalized);
  const workerFiles = Object.entries(REMOTE_STACK_ENV_FILE_KEYS)
    .filter(([service, variable]) => services[service] && config.has(variable))
    .map(([, variable]) => ({ variable, path: config.get(variable) }));
  return { entries, workerFiles };
}

const REMOTE_STACK_ENV_PATH_RECOVERY = 'Provision a readable file or directory at the configured path on this target, then update the controller stack env if its target path differs and start again. Files are not copied automatically.';

export function parseRemoteStackEnvironmentRefusal(line) {
  if (!line.startsWith('{"ok":false,"error":{"code":"remote_stack_env_path_unavailable",')) return null;
  let result;
  try { result = JSON.parse(line); } catch { return null; }
  const error = result?.error;
  if (result?.ok !== false || error?.code !== 'remote_stack_env_path_unavailable'
    || error.phase !== 'environment' || error.retryable !== false
    || typeof error.variable !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(error.variable)) return null;
  // Consume only the closed reason and variable name, never target-supplied
  // prose or payloads that might include an operator's environment value.
  const missingManagedNode = error.variable === 'HAPPIER_MANAGED_NODE_BIN' && error.reason === 'not_found'
    && typeof error.path === 'string' && error.path.length > 0;
  const detail = missingManagedNode
    ? ` Configured path ${JSON.stringify(error.path)} does not exist. Remove or correct HAPPIER_MANAGED_NODE_BIN in the controller stack env, then start again.`
    : ` ${REMOTE_STACK_ENV_PATH_RECOVERY}`;
  return Object.assign(new Error(`[dev-targets] ${error.code}: ${error.variable}.${detail}`), {
    code: error.code, phase: 'environment', retryable: false, variable: error.variable,
    ...(missingManagedNode ? { path: error.path, reason: error.reason } : {}),
    recovery: REMOTE_STACK_ENV_PATH_RECOVERY,
  });
}

function prepareRemoteOperatorStackEnvironment(target, entries) {
  const fileVariables = new Set(['NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'GIT_SSL_CAINFO',
    'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'CURL_CA_BUNDLE', 'REQUESTS_CA_BUNDLE', 'HAPPIER_MANAGED_NODE_BIN']);
  const configured = new Map(entries);
  const targetPath = target.platform === 'windows' ? win32 : posix;
  const delimiter = target.platform === 'windows' ? ';' : ':';
  const paths = [];
  const environment = entries.map(([variable, value]) => {
    const index = /^GIT_CONFIG_VALUE_(\d+)$/.exec(variable)?.[1];
    const gitSetting = index === undefined ? '' : configured.get(`GIT_CONFIG_KEY_${index}`) ?? '';
    const file = fileVariables.has(variable) || /^http(?:\..+)?\.sslCAInfo$/i.test(gitSetting);
    const directory = variable === 'NODE_PATH' || variable === 'GIT_SSL_CAPATH' || /^http(?:\..+)?\.sslCAPath$/i.test(gitSetting);
    // An arbitrary value starting with '/' may be an HTTP prefix or another
    // scalar. Only settings with file/directory semantics are interpreted here.
    if (!value || (!file && !directory)) return [variable, value];
    const values = variable === 'NODE_PATH' ? value.split(delimiter).filter(Boolean) : [value];
    const resolved = values.map(value => targetPath.resolve(target.repoDir, value));
    paths.push(...resolved.map(path => ({ variable, path, file })));
    return [variable, resolved.join(variable === 'NODE_PATH' ? delimiter : '')];
  });
  return { environment, paths };
}

function refuseRemoteStackEnvironmentPath(variable, detail = {}) {
  process.stderr.write(JSON.stringify({ ok: false, error: {
    code: 'remote_stack_env_path_unavailable', phase: 'environment', retryable: false, variable, ...detail,
  } }) + '\n');
}

async function readWorkerStackEnvironmentFiles(files, parseDotenv) {
  const { stat, readFile } = require('node:fs/promises');
  const { isAbsolute } = require('node:path');
  const entries = [];
  for (const { variable, path } of files) {
    try {
      if (!isAbsolute(path) || !(await stat(path)).isFile()) throw new Error();
      const contents = await readFile(path, 'utf8');
      if (contents.includes('\0')) throw new Error();
      for (const [key, value] of parseDotenv(contents)) {
        entries.push([process.platform === 'win32' ? key.toUpperCase() : key, value]);
      }
    } catch {
      refuseRemoteStackEnvironmentPath(variable);
      return null;
    }
  }
  return entries;
}

function buildRemoteStackEnvironmentCommands(target, {
  operatorPaths, stackEnvPath, projectOperatorEnvironment, stackEnvLines, workerFiles,
  stackName, stackServerComponent, stackDbProvider, runtimeMode,
}) {
  const windows = target.platform === 'windows';
  // The frame is ASCII so Windows PowerShell can pipe it to Node using its default encoding.
  const readFrame = 'set +x; unset stackEnvironment; IFS= read -r stackEnvironment';
  const checkExit = 'if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }';
  const pipeFrame = windows ? '$stackEnvironment | ' : `printf '%s' "$stackEnvironment" | `;
  // The program comes from the controller, like the surrounding SSH command.
  // Streaming the program too keeps the Windows process invocation short and
  // lets a new controller use an already-selected worker Stack checkout.
  const source = [
    'try {',
    "  const { frame, programs } = JSON.parse(Buffer.from(require('node:fs').readFileSync(0, 'utf8').trim(), 'base64').toString('utf8'));",
    '  eval(programs.project);',
    '} catch { process.stderr.write("[dev-targets] Stack environment projection failed.\\n"); process.exitCode = 1; }',
  ].join(' ');
  const nodeWithFrame = pipeFrame + 'node -e ' + (windows ? powershellNativeArgument(source) : posixQuote(source));
  const stackNewArgs = [
    ...(runtimeMode === 'source-snapshot' ? REMOTE_STACK_SOURCE_NODE_ARGS : []),
    './apps/stack/bin/hstack.mjs', 'stack', 'new', stackName,
    `--server=${stackServerComponent}`, `--db-provider=${stackDbProvider}`, `--repo=${target.repoDir}`,
    '--no-copy-auth', '--non-interactive', '--if-missing'];
  const pathCheck = [
    'for (const entry of frame.paths) {',
    '  try {',
    '    fs.accessSync(entry.path, fs.constants.R_OK);',
    // Git's explicit /dev/null configuration is a readable file input too.
    '    const directory = fs.statSync(entry.path).isDirectory();',
    '    if (entry.file ? directory : !directory) throw new Error();',
    '  } catch (error) {',
    "    const detail = entry.variable === 'HAPPIER_MANAGED_NODE_BIN' && error.code === 'ENOENT' ? { path: entry.path, reason: 'not_found' } : {};",
    '    refuseRemoteStackEnvironmentPath(entry.variable, detail);',
    '    process.exit(1);',
    '  }',
    '}',
  ].join('\n');
  const project = [
    refuseRemoteStackEnvironmentPath.toString(),
    "const fs = require('node:fs');",
    pathCheck,
    selectRemoteOperatorStackEnvironment.toString(),
    readWorkerStackEnvironmentFiles.toString(),
    "import('./apps/stack/scripts/utils/env/env_file.mjs').then(async ({ ensureEnvFileMutated }) => {",
    '  const updates = frame.lines.map(entry => {',
    "    const equals = entry.indexOf('='); return { key: entry.slice(0, equals), value: entry.slice(equals + 1) };",
    '  });',
    // Only the operator's stdin projection authorizes the database at creation.
    '  const operatorDatabaseUrl = updates.findLast(({ key }) => key === "DATABASE_URL")?.value;',
    '  const files = frame.workerFiles;',
    '  if (files.length) {',
    "    const { parseDotenv } = await import('./apps/stack/scripts/utils/env/dotenv.mjs');",
    '    const workerEntries = await readWorkerStackEnvironmentFiles(files, parseDotenv);',
    '    if (workerEntries === null) { process.exitCode = 1; return; }',
    `    const excluded = new Set([...${JSON.stringify([...REMOTE_STACK_PLACEMENT_ENV_KEYS])}, ...updates.map(({ key }) => key)]);`,
    '    for (const [key, value] of selectRemoteOperatorStackEnvironment(workerEntries, excluded)) updates.push({ key, value });',
    '  }',
    `  const envPath = ${JSON.stringify(stackEnvPath)};`,
    '  if (!fs.existsSync(envPath)) {',
    "    const { spawnSync } = require('node:child_process');",
    `    const args = ${JSON.stringify(stackNewArgs)};`,
    '    if (operatorDatabaseUrl) args.push("--database-url-stdin");',
    '    const result = spawnSync(process.execPath, args, { input: operatorDatabaseUrl ?? "", stdio: ["pipe", "inherit", "inherit"] });',
    '    if (result.error) throw result.error;',
    '    if (result.status !== 0) { process.exitCode = result.status ?? 1; return; }',
    '  }',
    '  if ((files.length || operatorDatabaseUrl) && process.platform !== "win32") await fs.promises.chmod(envPath, 0o600);',
    `  await ensureEnvFileMutated({ envPath, updates, removeKeys: [${JSON.stringify(REMOTE_STACK_TOOLING_PIN)}], retainKeys: ${JSON.stringify(projectOperatorEnvironment ? REMOTE_STACK_RETAINED_ENV_KEYS : null)} });`,
    '}).catch(() => { process.stderr.write("[dev-targets] Stack environment projection failed.\\n"); process.exitCode = 1; });',
  ].join('\n');
  return {
    payload: {
      frame: { lines: stackEnvLines, paths: operatorPaths, workerFiles },
      programs: { project },
    },
    startup: [
      ...(windows ? [] : [readFrame]),
      nodeWithFrame,
      ...(windows ? [checkExit, 'Remove-Variable stackEnvironment'] : ['unset stackEnvironment']),
      ...(runtimeMode === 'source-snapshot' ? [windows
        ? `$env:HAPPIER_STACK_REPO_DIR = ${powershellQuote(target.repoDir)}`
        : `export HAPPIER_STACK_REPO_DIR=${posixQuote(target.repoDir)}`] : []),
    ],
  };
}

function resolveRemoteStackStartInvocation(target, {
  services,
  env = process.env,
  serverUrl,
  publicServerUrl = '',
  canonicalServerUrl = '',
  stackName,
  remoteServerPort = null,
  remoteExpoPort = null,
  expoPublicPort = null,
  expoPublicUrl = '',
  startMobile = false,
  resolveServerPublicUrlOnTarget = false,
  resolveExpoPublicUrlOnTarget = false,
  remoteServerRuntimeConfig = null,
  deferDaemonStartUntilCredentials = false,
  attended = false,
  runtimeMode = 'source',
  runtimeSnapshotId = null,
  borrowedExpoProducerStackName = '',
  sourceUi = 'export',
  reuseSourceRuntime = false,
  refreshSourceRuntime = false,
  sourceUiLaunch = null,
  preparedSourceReload = false,
  sourceSelectionRollback = false,
  sourceStartRequestId,
  sourceCapturedAfter,
}) {
  const normalizedServices = {
    server: services?.server === true,
    expo: services?.expo === true,
    daemon: services?.daemon === true,
  };
  if (!Object.values(normalizedServices).some(Boolean)) {
    throw new Error('[dev-targets] remote Stack command requires at least one service');
  }
  const serverPort = normalizedServices.server
    ? requireServicePort(remoteServerPort, 'remote server port')
    : null;
  // Retained daemon-only commands still need their selected reverse-forward
  // port after a signed-out native worker has retired its runtime publication.
  const stackServerPort = serverPort ?? (usesRetainedRemoteStackState(runtimeMode) && normalizedServices.daemon
    ? remoteServerPort : null);
  const serverRuntimeConfig = normalizedServices.server
    ? normalizeRemoteServerRuntimeConfig(remoteServerRuntimeConfig)
    : null;
  const stablePublicServerUrl = normalizedServices.server
    ? (resolveServerPublicUrlOnTarget ? '' : requireStableOuterServerUrl(publicServerUrl))
    : publicServerUrl;
  // The signed auth audience belongs to the originating Stack: every client reaches this server
  // through the origin's canonical origin, so the remote server and daemon must consume that one instead of the
  // canonical origin the target would derive from its own Stack name and forwarded port.
  const originCanonicalServerUrl = (normalizedServices.server || normalizedServices.daemon) && String(canonicalServerUrl ?? '').trim()
    ? requireStableOuterServerUrl(canonicalServerUrl, { label: 'canonical server URL' })
    : '';
  const expoPort = normalizedServices.expo
    ? requireServicePort(remoteExpoPort, 'remote Expo port')
    : null;
  const stablePublicExpoPort = normalizedServices.expo && resolveExpoPublicUrlOnTarget
    ? requireServicePort(expoPublicPort, 'public Expo port')
    : null;
  const {
    activeServerId,
    stackName: remoteStackName,
    stackStorageDir,
    stackBaseDir,
    stackEnvPath,
    cliHomeDir,
    workspaceDir,
  } = resolveRemoteStackStatePaths(target, { stackName, runtimeMode });
  const stackServerComponent = serverRuntimeConfig?.serverComponentName ?? 'happier-server-light';
  const stackDbProvider = serverRuntimeConfig?.dbProvider ?? 'sqlite';
  const serviceEnvironment = { ...(serverRuntimeConfig?.environment ?? {}), ...projectRemoteIrohEnvironment(env) };
  if (runtimeMode === 'source-snapshot' && env.HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK) {
    serviceEnvironment.HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK = env.HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK;
  }
  if (runtimeMode === 'source-snapshot' && normalizedServices.server) Object.assign(serviceEnvironment, sourceWebExportDiagnosticEnv(env));
  // Co-located and separately placed services consume the same dev-only default.
  if (normalizedServices.daemon) serviceEnvironment.HAPPIER_WEB_LATENCY_TRACE ??= projectDevTargetDiagnosticsEnvironment(env).HAPPIER_WEB_LATENCY_TRACE;
  // The operator's source-built guest CLI (a path on this target) reaches the
  // daemon's managed installer, which reads it before any release download.
  if (normalizedServices.daemon) Object.assign(serviceEnvironment, projectRemoteGuestCliPayloadEnvironment(env));
  const stackEnvLines = [
    `HAPPIER_STACK_REPO_DIR=${target.repoDir}`,
    `HAPPIER_STACK_CLI_HOME_DIR=${cliHomeDir}`,
    ...(usesRetainedRemoteStackState(runtimeMode) ? [
      'HAPPIER_STACK_SYNC_BUNDLED_WORKSPACES=0',
      'HAPPIER_STACK_UPDATE_CHECK=0',
      // The repository is this host's mirror: revisions come only from the controller.
      'HAPPIER_STACK_SOURCE_MIRROR=1',
      `HAPPIER_STACK_INVOKED_CWD=${workspaceDir}`,
      ...(borrowedExpoProducerStackName ? [`HAPPIER_STACK_EXPO_SOURCE_STACK=${borrowedExpoProducerStackName}`] : []),
    ] : []),
    `HAPPIER_STACK_SERVER_COMPONENT=${stackServerComponent}`,
    `HAPPIER_DB_PROVIDER=${stackDbProvider}`,
    ...Object.entries(serviceEnvironment).map(([key, value]) => `${key}=${value}`),
    'HAPPIER_DEV_TARGET_EXECUTION=1',
    ...(normalizedServices.daemon && deferDaemonStartUntilCredentials
      ? ['HAPPIER_STACK_DAEMON_WAIT_FOR_AUTH=1']
      : []),
    ...(stackServerPort ? [`HAPPIER_STACK_SERVER_PORT=${stackServerPort}`] : []),
    ...(usesRetainedRemoteStackState(runtimeMode) && stablePublicServerUrl ? [`HAPPIER_PUBLIC_SERVER_URL=${stablePublicServerUrl}`] : []),
    ...(originCanonicalServerUrl ? [`HAPPIER_CANONICAL_SERVER_URL=${originCanonicalServerUrl}`] : []),
    ...(expoPort ? [
      `HAPPIER_STACK_EXPO_DEV_PORT=${expoPort}`,
      'HAPPIER_STACK_EXPO_DEV_PORT_STRATEGY=stable',
      'HAPPIER_STACK_EXPO_HOST=localhost',
    ] : []),
    ...(stablePublicExpoPort ? [`HAPPIER_STACK_EXPO_PUBLIC_PORT=${stablePublicExpoPort}`] : []),
    ...(expoPublicUrl && !resolveExpoPublicUrlOnTarget ? [`EXPO_PACKAGER_PROXY_URL=${expoPublicUrl}`] : []),
  ];
  const { entries: operatorEntries, workerFiles } = readRemoteOperatorStackEnvironment(target, env, stackEnvLines, normalizedServices);
  const { environment: operatorEnvironment, paths: operatorPaths } = prepareRemoteOperatorStackEnvironment(target, operatorEntries);
  stackEnvLines.push(...operatorEnvironment.map(([key, value]) => `${key}=${value}`));
  const devArgs = usesRetainedRemoteStackState(runtimeMode)
    ? [runtimeMode === 'source-snapshot' ? '--runtime=source' : '--runtime', '--no-dev-targets', '--no-browser',
      // Leave automatic selection to the serving host's shared publication.
      // Explicit export continues to request finite producer work.
      ...(runtimeMode === 'source-snapshot' && normalizedServices.server && sourceUi === 'export' ? ['--ui=export'] : []),
      ...(runtimeMode === 'source-snapshot' && sourceCapturedAfter != null ? [`--source-after=${sourceCapturedAfter}`] : []),
      ...(runtimeMode === 'source-snapshot' && sourceStartRequestId ? [`--source-start-request-id=${sourceStartRequestId}`] : []),
      ...(runtimeMode === 'source-snapshot' ? ['--restart'] : []),
      ...(runtimeMode === 'source-snapshot' && reuseSourceRuntime && !refreshSourceRuntime ? ['--reuse-source-runtime',
        ...(preparedSourceReload ? ['--prepared-source-reload', ...(sourceSelectionRollback ? ['--source-selection-rollback'] : [])] : []),
        ...(normalizedServices.server && sourceUi === 'export' && sourceUiLaunch?.uiDir
          ? [`--source-ui-dir=${sourceUiLaunch.uiDir}`] : [])] : []),
      ...(!normalizedServices.server ? ['--no-server', `--server-url=${serverUrl}`] : []),
      ...(!normalizedServices.daemon ? ['--no-daemon'] : []),
      ...(!normalizedServices.server || (runtimeMode === 'source-snapshot'
        ? sourceUi !== 'export' && sourceUi !== 'auto' : Boolean(borrowedExpoProducerStackName)) ? ['--no-ui'] : [])]
    : buildRemoteDevArgs({
    services: normalizedServices,
    serverUrl,
    publicServerUrl: stablePublicServerUrl,
    startMobile,
  });
  // Per-start diagnostics travel as arguments, never retained Stack environment.
  if (normalizedServices.server && env.HAPPIER_STACK_SERVER_CPU_PROF === '1') devArgs.push('--server-cpu-prof');
  return {
    activeServerId,
    attended: attended === true,
    runtimeMode,
    runtimeSnapshotId,
    controlComponent: normalizedServices.server ? 'server' : 'daemon',
    sourceSelectionRollback,
    cliHomeDir,
    workspaceDir,
    devArgs,
    stackBaseDir,
    stackEnvLines,
    projectOperatorEnvironment: Boolean(env.HAPPIER_STACK_ENV_FILE),
    operatorPaths,
    workerFiles,
    stackEnvPath,
    stackServerComponent,
    stackDbProvider,
    stackName: remoteStackName,
    stackStorageDir,
  };
}

function remoteStackControlDirectory(target, { stackBaseDir, runtimeMode, controlComponent, sourceSelectionRollback }) {
  const mirror = JSON.stringify(target.repoDir);
  if (runtimeMode !== 'source-snapshot') return mirror;
  return `((${readPlacedStackControl.toString()})(${JSON.stringify({ sourceRoot: resolveStackSourceRuntimeDir(stackBaseDir),
    component: controlComponent,
    rollback: sourceSelectionRollback })}, { readFileSync: require('node:fs').readFileSync,
    existsSync: require('node:fs').existsSync, join: require('node:path').join })?.root ?? ${mirror})`;
}

export function remoteStackControlImports(target, invocation) {
  return [
    `const root = ${remoteStackControlDirectory(target, invocation)};`,
    "const controlUrl = relative => require('node:url').pathToFileURL(require('node:path').join(root, relative)).href;",
    "const importStackControl = relative => import(controlUrl(relative));",
    ...(invocation.runtimeMode === 'source-snapshot'
      ? ["await importStackControl('packages/cli-common/registerSourceRuntime.mjs');"] : []),
  ];
}

export function buildRemoteStackInlineCommand(target, runtimeMode, expression) {
  const windows = target.platform === 'windows';
  const source = runtimeMode === 'source-snapshot';
  const quote = windows ? (source ? powershellNativeArgument : powershellQuote) : posixQuote;
  return wrapRemoteScript(target, windows
    ? `${source ? "$env:NODE_OPTIONS = ''; node --conditions=happier-source" : 'node'} -e ${quote(expression)}; exit $LASTEXITCODE`
    : `${source ? 'exec env -u NODE_OPTIONS node --conditions=happier-source' : 'exec node'} -e ${quote(expression)}`);
}

function remoteStackWorkingDirectory(target, invocation) {
  const windows = target.platform === 'windows';
  const quote = windows ? powershellQuote : posixQuote;
  if (invocation.runtimeMode !== 'source-snapshot') return [windows
    ? `Set-Location -LiteralPath ${quote(target.repoDir)}` : `cd -- ${quote(target.repoDir)}`];
  const source = `process.stdout.write(${remoteStackControlDirectory(target, invocation)});`;
  // Resolve control custody without the replica's inherited preload. The
  // selected retained root already owns its install, just like preparation.
  return windows ? [
    "$env:NODE_OPTIONS = ''", `$stackControlRoot = node -e ${powershellNativeArgument(source)}`,
    'if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }',
    `if ($stackControlRoot -ne ${quote(target.repoDir)}) { $env:${REMOTE_STACK_TOOLING_PIN} = $stackControlRoot } else { $env:${REMOTE_STACK_TOOLING_PIN} = $null }`,
    'Set-Location -LiteralPath $stackControlRoot',
  ] : [
    'unset NODE_OPTIONS', `stackControlRoot=$(node -e ${quote(source)})`,
    `if [ "$stackControlRoot" != ${quote(target.repoDir)} ]; then export ${REMOTE_STACK_TOOLING_PIN}="$stackControlRoot"; else unset ${REMOTE_STACK_TOOLING_PIN}; fi`,
    'cd -- "$stackControlRoot"',
  ];
}

function buildWindowsRemoteStackPrelude(target, invocation) {
  return [
    '$ErrorActionPreference = "Stop"',
    `$env:HAPPIER_HOME_DIR = ${powershellQuote(invocation.cliHomeDir)}`,
    `$env:HAPPIER_STACK_HOME_DIR = ${powershellQuote(target.cliHomeDir)}`,
    `$env:HAPPIER_STACK_CLI_HOME_DIR = ${powershellQuote(invocation.cliHomeDir)}`,
    `$env:HAPPIER_STACK_STORAGE_DIR = ${powershellQuote(invocation.stackStorageDir)}`,
    `$env:HAPPIER_STACK_PM_CACHE_BASE_DIR = ${powershellQuote(`${String(target.cliHomeDir).replace(/[\\/]+$/, '')}/cache`)}`,
    ...(invocation.runtimeMode === 'source-snapshot' ? ["$env:HAPPIER_STACK_CLI_ROOT_DISABLE = '1'"] : []),
    `$env:HAPPIER_STACK_STACK = ${powershellQuote(invocation.stackName)}`,
    `$env:HAPPIER_ACTIVE_SERVER_ID = ${powershellQuote(invocation.activeServerId)}`,
    `$env:HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID = ${powershellQuote(invocation.activeServerId)}`,
    ...(invocation.attended ? ["$env:HAPPIER_STACK_TUI = '1'"] : []),
    ...remoteStackWorkingDirectory(target, invocation),
    ...(usesRetainedRemoteStackState(invocation.runtimeMode) ? [
      `New-Item -ItemType Directory -Force -Path ${powershellQuote(invocation.cliHomeDir)},${powershellQuote(invocation.workspaceDir)} | Out-Null`,
      "$env:HAPPIER_STACK_SYNC_BUNDLED_WORKSPACES = '0'",
      "$env:HAPPIER_STACK_UPDATE_CHECK = '0'",
    ] : []),
  ];
}

function buildPosixRemoteStackPrelude(target, invocation) {
  return [
    'set -euo pipefail',
    `export HAPPIER_HOME_DIR=${posixQuote(invocation.cliHomeDir)}`,
    `export HAPPIER_STACK_HOME_DIR=${posixQuote(target.cliHomeDir)}`,
    `export HAPPIER_STACK_CLI_HOME_DIR=${posixQuote(invocation.cliHomeDir)}`,
    `export HAPPIER_STACK_STORAGE_DIR=${posixQuote(invocation.stackStorageDir)}`,
    `export HAPPIER_STACK_PM_CACHE_BASE_DIR=${posixQuote(`${String(target.cliHomeDir).replace(/[\\/]+$/, '')}/cache`)}`,
    ...(invocation.runtimeMode === 'source-snapshot' ? ['export HAPPIER_STACK_CLI_ROOT_DISABLE=1'] : []),
    `export HAPPIER_STACK_STACK=${posixQuote(invocation.stackName)}`,
    `export HAPPIER_ACTIVE_SERVER_ID=${posixQuote(invocation.activeServerId)}`,
    `export HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID=${posixQuote(invocation.activeServerId)}`,
    ...(invocation.attended ? ['export HAPPIER_STACK_TUI=1'] : []),
    ...remoteStackWorkingDirectory(target, invocation),
    ...(usesRetainedRemoteStackState(invocation.runtimeMode) ? [
      `mkdir -p -- ${posixQuote(invocation.cliHomeDir)} ${posixQuote(invocation.workspaceDir)}`,
      'export HAPPIER_STACK_SYNC_BUNDLED_WORKSPACES=0',
      'export HAPPIER_STACK_UPDATE_CHECK=0',
    ] : []),
  ];
}

function remoteStackLauncher(invocation, { quiet = false, scriptPath } = {}) {
  // Resolve tooling imports against the selected root before Node links the
  // entry. Stack entry points retain their existing dependency admission.
  if (invocation.runtimeMode === 'source-snapshot') {
    return `node ${REMOTE_STACK_SOURCE_NODE_ARGS.join(' ')} ${scriptPath ?? './apps/stack/bin/hstack.mjs'}`;
  }
  return scriptPath ? `node ${scriptPath}` : `pnpm ${quiet ? '--silent ' : ''}--filter @happier-dev/stack run`;
}

export function buildRemoteStackStopCommand(target, options) {
  const { runtimeMode = 'source', attended = false, preserveDaemon = false } = options;
  const preserveDaemonArg = preserveDaemon === true ? ' --preserve-daemon' : '';
  // Retirement uses recorded Stack custody, not the service configuration
  // required to start it. Share the identity owner with startup and probes.
  const invocation = {
    ...resolveRemoteStackStatePaths(target, options),
    runtimeMode,
    attended: attended === true,
  };
  if (target.platform === 'windows') {
    return wrapRemoteScript(
      target,
      [
        ...buildWindowsRemoteStackPrelude(target, invocation),
        "$env:HAPPIER_STACK_SYNC_BUNDLED_WORKSPACES = '0'",
        "$env:HAPPIER_STACK_UPDATE_CHECK = '0'",
        `${remoteStackLauncher(invocation, { quiet: true })} stack stop ${powershellQuote(invocation.stackName)} --yes --no-docker${preserveDaemonArg} --json`,
        'exit $LASTEXITCODE',
      ].join('; '),
    );
  }
  return wrapRemoteScript(
    target,
    [
      ...buildPosixRemoteStackPrelude(target, invocation),
      'export HAPPIER_STACK_SYNC_BUNDLED_WORKSPACES=0',
      'export HAPPIER_STACK_UPDATE_CHECK=0',
      `exec ${remoteStackLauncher(invocation, { quiet: true })} stack stop ${posixQuote(invocation.stackName)} --yes --no-docker${preserveDaemonArg} --json`,
    ].join('; '),
  );
}

export function buildRemoteStackCommand(target, options) {
  const invocation = resolveRemoteStackStartInvocation(target, options);
  const projection = buildRemoteStackEnvironmentCommands(target, invocation);
  const encode = payload => Buffer.from(JSON.stringify(payload)).toString('base64') + '\n';
  if (target.platform === 'windows') {
    // The default Windows SSH shell is cmd.exe. Keep its command line short
    // even when the Stack launch options or paths make the script long.
    const startupScript = prependRemotePath(target, [
      ...buildWindowsRemoteStackPrelude(target, invocation),
      ...projection.startup,
      `${remoteStackLauncher(invocation)} stack ${usesRetainedRemoteStackState(invocation.runtimeMode) ? 'start' : 'dev'} ${powershellQuote(invocation.stackName)} --background ${invocation.devArgs.map(formatPowerShellDevArg).join(' ')}`,
      'if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }',
      remoteStackObserverInvocation(target, invocation, true),
      'exit $LASTEXITCODE',
    ].join('; '));
    const command = buildRemotePowerShellCommand([
      '$ErrorActionPreference = "Stop"',
      '$stackEnvironment = [Console]::ReadLine()',
      'if (-not $stackEnvironment) { exit 1 }',
      'try { $startup = [ScriptBlock]::Create(([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($stackEnvironment)) | ConvertFrom-Json).startupScript) } catch { [Console]::Error.WriteLine("[dev-targets] Stack environment projection failed."); exit 1 }',
      '. $startup',
    ].join('; '));
    return { command, input: encode({ ...projection.payload, startupScript }) };
  }
  const command = wrapRemoteScript(target, [
    ...buildPosixRemoteStackPrelude(target, invocation),
    ...projection.startup,
    `${remoteStackLauncher(invocation)} stack ${usesRetainedRemoteStackState(invocation.runtimeMode) ? 'start' : 'dev'} ${posixQuote(invocation.stackName)} --background ${invocation.devArgs.map(formatPosixDevArg).join(' ')}`,
    `exec ${remoteStackObserverInvocation(target, invocation, true)}`,
  ].join('; '));
  return { command, input: encode(projection.payload) };
}

function remoteStackObserverInvocation(target, invocation, observeStdin = false) {
  const quote = target.platform === 'windows' ? powershellQuote : posixQuote;
  const launcher = remoteStackLauncher(invocation, { scriptPath: './apps/stack/scripts/utils/dev_targets/runtime_observer.mjs' });
  return `${launcher} ${quote(invocation.stackBaseDir + '/stack.runtime.json')}${observeStdin ? ' --stdin-lifetime' : ''}`;
}

export function buildRemoteStackAttachCommand(target, { stackName, runtimeMode = 'source' }) {
  const invocation = { ...resolveRemoteStackStatePaths(target, { stackName, runtimeMode }), runtimeMode };
  return wrapRemoteScript(target, target.platform === 'windows'
    ? [...buildWindowsRemoteStackPrelude(target, invocation), remoteStackObserverInvocation(target, invocation), 'exit $LASTEXITCODE'].join('; ')
    : [...buildPosixRemoteStackPrelude(target, invocation), `exec ${remoteStackObserverInvocation(target, invocation)}`].join('; '));
}

export function buildRemoteStackHappierCommand(target, { stackName, runtimeMode = 'source', passthrough = [] }) {
  return buildRemoteStackOperationCommand(target, { stackName, runtimeMode, passthrough, operation: 'happier' });
}

export function buildRemoteStackOperationCommand(target, { stackName, runtimeMode = 'source', passthrough = [], operation, quiet = false }) {
  if (!['happier', 'daemon', 'build', 'auth', 'server-readiness', 'server-data-check'].includes(operation)) throw new Error('[dev-targets] unsupported remote Stack operation');
  const invocation = { ...resolveRemoteStackStatePaths(target, { stackName, runtimeMode }), runtimeMode,
    controlComponent: ['happier', 'daemon', 'auth'].includes(operation) ? 'daemon' : 'server' };
  const quote = target.platform === 'windows' ? powershellQuote : posixQuote;
  const command = operation === 'server-readiness'
    ? remoteStackLauncher(invocation, { scriptPath: './apps/stack/scripts/utils/server/readiness_probe.mjs' })
    : operation === 'server-data-check'
      ? remoteStackLauncher(invocation, { scriptPath: './apps/stack/scripts/utils/dev_targets/retained_server_data.mjs' })
      : `${remoteStackLauncher(invocation, { quiet })} stack ${operation} ${quote(invocation.stackName)}`;
  if (target.platform === 'windows') {
    return wrapRemoteScript(target, [
      ...buildWindowsRemoteStackPrelude(target, invocation),
      "$env:HAPPIER_DEV_TARGET_EXECUTION = '1'",
      `${command} ${passthrough.map(quote).join(' ')}`,
      'exit $LASTEXITCODE',
    ].join('; '));
  }
  return wrapRemoteScript(target, [
    ...buildPosixRemoteStackPrelude(target, invocation),
    'export HAPPIER_DEV_TARGET_EXECUTION=1',
    `exec ${command} ${passthrough.map(quote).join(' ')}`,
  ].join('; '));
}

export function buildRemoteForwardProbeCommand(target, { remoteServerPort }) {
  const port = Math.trunc(Number(remoteServerPort));
  if (target.platform === 'windows') {
    return wrapRemoteScript(
      target,
      [
        '$ErrorActionPreference = "Stop"',
        '$client = [System.Net.Sockets.TcpClient]::new()',
        `try { $client.Connect('127.0.0.1', ${port}) } finally { $client.Dispose() }`,
      ].join('; '),
    );
  }
  return wrapRemoteScript(
    target,
    [
      'set -euo pipefail',
      `exec 3<>/dev/tcp/127.0.0.1/${port}`,
      'exec 3>&-',
    ].join('; '),
  );
}

export function buildRemoteDaemonReadinessProbeCommand(target, { stackName, runtimeMode = 'source' }) {
  const { activeServerId, cliHomeDir, stackBaseDir } = resolveRemoteStackStatePaths(target, { stackName, runtimeMode });
  const pathApi = target.platform === 'windows' ? win32 : posix;
  const expression = [
    '(async () => {',
    ...remoteStackControlImports(target, { stackBaseDir, runtimeMode, controlComponent: 'daemon' }),
    "const { readDaemonReadiness } = await importStackControl('apps/stack/scripts/utils/dev_targets/daemon_readiness.mjs');",
    ...(runtimeMode === 'source-snapshot' ? [
      "const { readStackRuntimeStateFile } = await importStackControl('apps/stack/scripts/utils/stack/runtime_state.mjs');",
      `const runtime = await readStackRuntimeStateFile(${JSON.stringify(pathApi.join(stackBaseDir, 'stack.runtime.json'))});`,
    ] : []),
    `const readiness = await readDaemonReadiness({ cliHomeDir: ${JSON.stringify(cliHomeDir)}, activeServerId: ${JSON.stringify(activeServerId)}${runtimeMode === 'source-snapshot' ? ', sourceRuntimeIdentity: runtime?.sourceRuntimeIdentities?.daemon ?? {}' : ''} });`,
    'process.stdout.write(JSON.stringify(readiness));',
    "process.exit(readiness.state === 'running' ? 0 : readiness.state === 'sign-in-required' ? 2 : 1);",
    '})().catch(() => process.exit(1));',
  ].join('\n');
  return buildRemoteStackInlineCommand(target, runtimeMode, expression);
}

// Persistent listeners follow their owner's lifetime. A controller/network
// stall must not retire them on a 45-second silence deadline, but a forward to
// a dead or rebooted host must end instead of holding dead listeners forever.
const FORWARD_SSH_SERVER_ALIVE = LONG_LIVED_SSH_SERVER_ALIVE;

function formatSshForward(forward) {
  const direction = forward?.direction;
  if (direction !== 'local' && direction !== 'reverse' && direction !== 'reverse-dynamic') {
    throw new Error('[dev-targets] SSH forward direction must be local, reverse or reverse-dynamic');
  }
  const listenHost = String(forward.listenHost ?? '127.0.0.1').trim();
  const targetHost = String(forward.targetHost ?? '127.0.0.1').trim();
  if (!/^[A-Za-z0-9.:[\]-]+$/.test(listenHost) || !/^[A-Za-z0-9.:[\]-]+$/.test(targetHost)) {
    throw new Error('[dev-targets] invalid SSH forward host');
  }
  // OpenSSH treats `0.0.0.0` as IPv4-only, while `*` is its native dual-stack
  // wildcard. LAN-exposed local forwards (notably remote Metro) must remain
  // reachable when a device resolves this Mac through IPv6/Tailscale.
  const effectiveListenHost = direction === 'local' && listenHost === '0.0.0.0'
    ? '*'
    : listenHost;
  const listenPort = requireServicePort(forward.listenPort, 'SSH forward listen port');
  if (direction === 'reverse-dynamic') {
    return { flag: '-R', specification: `${effectiveListenHost}:${listenPort}` };
  }
  const targetPort = requireServicePort(forward.targetPort, 'SSH forward target port');
  return {
    flag: direction === 'local' ? '-L' : '-R',
    specification: `${effectiveListenHost}:${listenPort}:${targetHost}:${targetPort}`,
  };
}

export function buildSshForwardArgs(target, { forwards, sshArgs = [], observeReadiness = false } = {}) {
  if (!Array.isArray(forwards) || forwards.length === 0) {
    throw new Error('[dev-targets] at least one SSH forward is required');
  }
  // Keep browser SOCKS/CDP and service listeners under their foreground owner;
  // killing a multiplex client cannot retire master-owned forward listeners.
  return [
    ...(observeReadiness ? ['-v'] : []),
    '-T',
    '-o',
    'ControlMaster=no',
    '-o',
    'ControlPath=none',
    ...sshArgs,
    '-o',
    'BatchMode=yes',
    '-o',
    'ExitOnForwardFailure=yes',
    '-o',
    `ServerAliveInterval=${FORWARD_SSH_SERVER_ALIVE.intervalSeconds}`,
    '-o',
    `ServerAliveCountMax=${FORWARD_SSH_SERVER_ALIVE.countMax}`,
    ...forwards.flatMap((forward) => {
      const formatted = formatSshForward(forward);
      return [formatted.flag, formatted.specification];
    }),
    '-N',
    target.ssh,
  ];
}

// A transient stall must not expire admitted work, but a dead or rebooted
// worker must end it: without probes an idle client never learns the peer is
// gone and its custody lifeline never closes (linux1, 2026-11-17).
const PAYLOAD_SSH_SERVER_ALIVE = LONG_LIVED_SSH_SERVER_ALIVE;

export function buildSshWorkerArgs(
  target,
  { remoteCommand, sshArgs = [], tty = target.platform !== 'windows' },
) {
  // Runtime observation and command custody can hold a session for the whole
  // worker lifetime. Other lanes must not exhaust its shared master's slots.
  return [
    tty ? '-tt' : '-T',
    '-o',
    'ControlMaster=no',
    '-o',
    'ControlPath=none',
    ...sshArgs,
    '-o',
    'BatchMode=yes',
    '-o',
    `ServerAliveInterval=${PAYLOAD_SSH_SERVER_ALIVE.intervalSeconds}`,
    '-o',
    `ServerAliveCountMax=${PAYLOAD_SSH_SERVER_ALIVE.countMax}`,
    target.ssh,
    remoteCommand,
  ];
}
