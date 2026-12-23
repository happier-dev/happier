import { execFile, spawnSync } from 'node:child_process';
import { win32 } from 'node:path';

import { toWindowsExtendedLengthPathForFs } from '../firstPartyRuntime/runtimeFsPath.js';
import { requireWindowsSystemToolPath } from '../process/windows/windowsSystemToolPath.js';

export type WindowsProtectedPathKind = 'directory' | 'file';

export type WindowsProtectedAclCommandResult = Readonly<{
  exitCode: number;
  stdout: string;
  stderr: string;
}>;

/** The System32 tools this boundary runs; resolved by the shared Windows system-tool owner. */
type WindowsProtectedAclToolName = 'whoami.exe' | 'icacls.exe' | 'powershell.exe';

export type WindowsProtectedAclCommandRunner = (
  command: string,
  args: readonly string[],
) => Promise<WindowsProtectedAclCommandResult>;

export type WindowsProtectedAclCommandRunnerSync = (
  command: string,
  args: readonly string[],
) => WindowsProtectedAclCommandResult;

export type WindowsProtectedAclBoundary = Readonly<{
  applyAndVerify(input: Readonly<{ path: string; kind: WindowsProtectedPathKind }>): Promise<void>;
  verify(input: Readonly<{ path: string; kind: WindowsProtectedPathKind }>): Promise<void>;
}>;

export type WindowsProtectedAclBoundarySync = Readonly<{
  applyAndVerify(input: Readonly<{ path: string; kind: WindowsProtectedPathKind }>): void;
  verify(input: Readonly<{ path: string; kind: WindowsProtectedPathKind }>): void;
}>;

type WindowsAclSnapshot = Readonly<{
  ownerSid: string;
  protected: boolean;
  reparsePoint: boolean;
  rules: readonly Readonly<{
    sid: string;
    type: string;
    inherited: boolean;
    rights: string;
  }>[];
}>;

const LOCAL_SYSTEM_SID = 'S-1-5-18';
const WINDOWS_SID_PATTERN = /^S-\d(?:-\d+)+$/u;
const WINDOWS_ACL_STDERR_LIMIT = 512;
const WINDOWS_ACL_POWERSHELL_ERROR_POLICY = [
  '$ErrorActionPreference = "Stop"',
  'trap { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }',
].join('\n');
const WINDOWS_ACL_INSPECTION_SCRIPT = [
  WINDOWS_ACL_POWERSHELL_ERROR_POLICY,
  '& {',
  'param([string]$Path)',
  '$acl = Get-Acl -LiteralPath $Path -ErrorAction Stop',
  '$attributes = [System.IO.File]::GetAttributes($Path)',
  '$rules = @($acl.Access | ForEach-Object {',
  '  [pscustomobject]@{',
  '    sid = $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value',
  '    type = $_.AccessControlType.ToString()',
  '    inherited = $_.IsInherited',
  '    rights = $_.FileSystemRights.ToString()',
  '  }',
  '})',
  '[pscustomobject]@{',
  '  ownerSid = ([System.Security.Principal.NTAccount]::new($acl.Owner)).Translate([System.Security.Principal.SecurityIdentifier]).Value',
  '  protected = $acl.AreAccessRulesProtected',
  '  reparsePoint = (($attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)',
  '  rules = $rules',
  '} | ConvertTo-Json -Depth 5 -Compress',
  '} ',
].join('\n');
const WINDOWS_ACL_APPLY_SCRIPT = [
  WINDOWS_ACL_POWERSHELL_ERROR_POLICY,
  '& {',
  'param([string]$Path, [string]$Sid, [string]$SystemSid, [string]$Kind)',
  '$acl = Get-Acl -LiteralPath $Path -ErrorAction Stop',
  '$inheritance = if ($Kind -eq "directory") { "OICI" } else { "" }',
  '$sddl = "D:P(A;$inheritance;FA;;;$Sid)(A;$inheritance;FA;;;$SystemSid)"',
  '$acl.SetSecurityDescriptorSddlForm($sddl, [System.Security.AccessControl.AccessControlSections]::Access)',
  // Persist only the modified DACL. The PowerShell file-system provider can
  // attempt to write the audit ACL even when callers have changed only access rules.
  '$item = if ($Kind -eq "directory") { [System.IO.DirectoryInfo]::new($Path) } else { [System.IO.FileInfo]::new($Path) }',
  '$item.SetAccessControl($acl)',
  '}',
].join('\n');

function summarizeCommandStderr(stderr: string): string {
  const normalized = stderr.trim().replace(/\s+/gu, ' ');
  if (!normalized) return '<empty>';
  if (normalized.length <= WINDOWS_ACL_STDERR_LIMIT) return normalized;
  return `${normalized.slice(0, WINDOWS_ACL_STDERR_LIMIT)}…`;
}

function commandFailure(command: string, result: WindowsProtectedAclCommandResult): Error {
  return new Error(
    `Windows protected ACL command failed: ${command} (exit ${result.exitCode}, stderr ${JSON.stringify(summarizeCommandStderr(result.stderr))})`,
  );
}

function resolveWindowsProtectedAclCommandEnvironment(command: string, nativeCommand: string): NodeJS.ProcessEnv | undefined {
  if (command !== 'powershell.exe') return undefined;
  // Both command runners must load modules from the selected Windows
  // PowerShell installation, regardless of the launching shell's version.
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === 'psmodulepath') delete env[key];
  }
  return { ...env, PSModulePath: win32.join(win32.dirname(nativeCommand), 'Modules') };
}

function defaultRunCommand(command: string, args: readonly string[]): Promise<WindowsProtectedAclCommandResult> {
  const nativeCommand = requireWindowsSystemToolPath(command as WindowsProtectedAclToolName);
  return new Promise((resolve, reject) => {
    execFile(nativeCommand, [...args], {
      encoding: 'utf8',
      env: resolveWindowsProtectedAclCommandEnvironment(command, nativeCommand),
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    }, (error, stdout, stderr) => {
      if (error && typeof error.code !== 'number') {
        reject(new Error(`Windows protected ACL command could not start: ${nativeCommand}`));
        return;
      }
      resolve({
        exitCode: typeof error?.code === 'number' ? error.code : 0,
        stdout: String(stdout),
        stderr: String(stderr),
      });
    });
  });
}

function defaultRunCommandSync(command: string, args: readonly string[]): WindowsProtectedAclCommandResult {
  const nativeCommand = requireWindowsSystemToolPath(command as WindowsProtectedAclToolName);
  const result = spawnSync(nativeCommand, [...args], {
    encoding: 'utf8',
    env: resolveWindowsProtectedAclCommandEnvironment(command, nativeCommand),
    windowsHide: true,
    maxBuffer: 1024 * 1024,
  });
  if (result.error) {
    throw new Error(`Windows protected ACL command could not start: ${nativeCommand}`);
  }
  return {
    exitCode: result.status ?? 1,
    stdout: String(result.stdout ?? ''),
    stderr: String(result.stderr ?? ''),
  };
}

function parseCurrentUserSid(stdout: string): string {
  const match = stdout.match(/S-\d(?:-\d+)+/u);
  if (!match || !WINDOWS_SID_PATTERN.test(match[0])) {
    throw new Error('Unable to resolve the current Windows user SID');
  }
  return match[0];
}

function parseWindowsAclSnapshot(result: WindowsProtectedAclCommandResult): WindowsAclSnapshot {
  let value: unknown;
  try {
    value = JSON.parse(result.stdout);
  } catch {
    throw new Error(`Windows protected ACL verification returned invalid JSON (stderr ${JSON.stringify(summarizeCommandStderr(result.stderr))})`);
  }
  if (typeof value !== 'object' || value === null) {
    throw new Error('Windows protected ACL verification returned an invalid snapshot');
  }
  const candidate = value as Partial<WindowsAclSnapshot>;
  if (
    typeof candidate.ownerSid !== 'string'
    || typeof candidate.protected !== 'boolean'
    || typeof candidate.reparsePoint !== 'boolean'
    || !Array.isArray(candidate.rules)
  ) {
    throw new Error('Windows protected ACL verification returned an invalid snapshot');
  }
  for (const rule of candidate.rules) {
    if (
      typeof rule !== 'object'
      || rule === null
      || typeof rule.sid !== 'string'
      || typeof rule.type !== 'string'
      || typeof rule.inherited !== 'boolean'
      || typeof rule.rights !== 'string'
    ) {
      throw new Error('Windows protected ACL verification returned an invalid rule');
    }
  }
  return candidate as WindowsAclSnapshot;
}

function verifyWindowsAclSnapshot(snapshot: WindowsAclSnapshot, currentUserSid: string, path: string): void {
  if (snapshot.ownerSid !== currentUserSid) throw new Error('Windows protected path has an unexpected owner SID');
  if (!snapshot.protected) throw new Error('Windows protected path still inherits ACL entries');
  if (snapshot.reparsePoint) throw new Error('Windows protected path must not be a reparse point');
  const details = `path=${JSON.stringify(path)}, rules=${JSON.stringify(snapshot.rules)}`;
  if (snapshot.rules.length !== 2) throw new Error(`Windows protected path has unexpected ACL entries (${details})`);

  const expectedSids = new Set([currentUserSid, LOCAL_SYSTEM_SID]);
  for (const rule of snapshot.rules) {
    if (
      !expectedSids.delete(rule.sid)
      || rule.type !== 'Allow'
      || rule.inherited
      || rule.rights !== 'FullControl'
    ) {
      throw new Error(`Windows protected path has an unsafe ACL entry (${details})`);
    }
  }
  if (expectedSids.size !== 0) throw new Error(`Windows protected path is missing a required ACL entry (${details})`);
}

// icacls.exe and Windows PowerShell fail with "path not found" past MAX_PATH unless they
// receive the extended-length form, while Node opens those paths natively.
function toolPath(path: string): string {
  return toWindowsExtendedLengthPathForFs(path, 'win32');
}

function applyArgs(input: Readonly<{ path: string; kind: WindowsProtectedPathKind }>, sid: string): string[] {
  return ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_ACL_APPLY_SCRIPT, toolPath(input.path), sid, LOCAL_SYSTEM_SID, input.kind];
}

function inspectionArgs(path: string): string[] {
  return ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_ACL_INSPECTION_SCRIPT, toolPath(path)];
}

export function createWindowsProtectedAclBoundary(params: Readonly<{
  runCommand?: WindowsProtectedAclCommandRunner;
}> = {}): WindowsProtectedAclBoundary {
  const runCommand = params.runCommand ?? defaultRunCommand;
  let currentUserSidPromise: Promise<string> | null = null;
  const runChecked = async (command: string, args: readonly string[]) => {
    const result = await runCommand(command, args);
    if (result.exitCode !== 0) throw commandFailure(command, result);
    return result;
  };
  const resolveSid = () => currentUserSidPromise ??= runChecked('whoami.exe', ['/user', '/fo', 'csv', '/nh'])
    .then((result) => parseCurrentUserSid(result.stdout));
  const verify = async (input: Readonly<{ path: string; kind: WindowsProtectedPathKind }>) => {
    const sid = await resolveSid();
    const result = await runChecked('powershell.exe', inspectionArgs(input.path));
    verifyWindowsAclSnapshot(parseWindowsAclSnapshot(result), sid, input.path);
  };
  return Object.freeze({
    async applyAndVerify(input) {
      const sid = await resolveSid();
      await runChecked('icacls.exe', [toolPath(input.path), '/setowner', `*${sid}`]);
      await runChecked('powershell.exe', applyArgs(input, sid));
      await verify(input);
    },
    verify,
  });
}

export function createWindowsProtectedAclBoundarySync(params: Readonly<{
  runCommand?: WindowsProtectedAclCommandRunnerSync;
}> = {}): WindowsProtectedAclBoundarySync {
  const runCommand = params.runCommand ?? defaultRunCommandSync;
  let currentUserSid: string | null = null;
  const runChecked = (command: string, args: readonly string[]) => {
    const result = runCommand(command, args);
    if (result.exitCode !== 0) throw commandFailure(command, result);
    return result;
  };
  const resolveSid = () => currentUserSid ??= parseCurrentUserSid(
    runChecked('whoami.exe', ['/user', '/fo', 'csv', '/nh']).stdout,
  );
  const verify = (input: Readonly<{ path: string; kind: WindowsProtectedPathKind }>) => {
    const sid = resolveSid();
    const result = runChecked('powershell.exe', inspectionArgs(input.path));
    verifyWindowsAclSnapshot(parseWindowsAclSnapshot(result), sid, input.path);
  };
  return Object.freeze({
    applyAndVerify(input) {
      const sid = resolveSid();
      runChecked('icacls.exe', [toolPath(input.path), '/setowner', `*${sid}`]);
      runChecked('powershell.exe', applyArgs(input, sid));
      verify(input);
    },
    verify,
  });
}
