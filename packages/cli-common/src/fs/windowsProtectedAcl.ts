import { execFile, spawnSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { win32 } from 'node:path';

import { resolveRuntimeRootFromEntrypointPath } from '../firstPartyRuntime/runtimePaths.js';
import { resolveProcessCustodySupportExecutable } from '../process/processCustodySupportExecutable.js';
import { toWindowsExtendedLengthPathForFs } from '../firstPartyRuntime/runtimeFsPath.js';
import { requireWindowsSystemToolPath } from '../process/windows/windowsSystemToolPath.js';

export type WindowsProtectedPathKind = 'directory' | 'file';
type WindowsProtectedPath = Readonly<{ path: string; kind: WindowsProtectedPathKind }>;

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
  userSid?: unknown;
  protected: boolean;
  reparsePoint: boolean;
  rules: readonly Readonly<{
    sid: string;
    type: string;
    inherited: boolean;
    rights: string;
    appliesTo: string;
  }>[];
}>;

const LOCAL_SYSTEM_SID = 'S-1-5-18';
const ADMINISTRATORS_SID = 'S-1-5-32-544';
/** Every file and folder made inside gets the same two entries. */
const WINDOWS_ACL_FOLDER_AND_CONTENTS = 'ContainerInherit, ObjectInherit/None';
const WINDOWS_SID_PATTERN = /^S-\d(?:-\d+)+$/u;
const WINDOWS_ACL_STDERR_LIMIT = 512;
const WINDOWS_ACL_POWERSHELL_ERROR_POLICY = [
  '$ErrorActionPreference = "Stop"',
  'trap { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }',
].join('\n');
// Loading PowerShell's own access-rule and JSON commands takes three times as long as this whole
// step, so both scripts use .NET directly. SIDs, rights and flags need no JSON escaping.
const WINDOWS_ACL_READ_LINES = [
  '$acl = $item.GetAccessControl()',
  '$sidType = [System.Security.Principal.SecurityIdentifier]',
  '$rules = foreach ($rule in $acl.GetAccessRules($true, $true, $sidType)) {',
  `  '{"sid":"' + $rule.IdentityReference.Value + '","type":"' + $rule.AccessControlType + '","inherited":' + $rule.IsInherited.ToString().ToLowerInvariant() +`,
  `    ',"rights":"' + $rule.FileSystemRights + '","appliesTo":"' + $rule.InheritanceFlags + '/' + $rule.PropagationFlags + '"}'`,
  '}',
  '$reparsePoint = ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0',
  `[Console]::Out.Write('{"ownerSid":"' + $acl.GetOwner($sidType).Value + '","protected":' + $acl.AreAccessRulesProtected.ToString().ToLowerInvariant() +`,
  `  ',"reparsePoint":' + $reparsePoint.ToString().ToLowerInvariant() + ',"rules":[' + ($rules -join ',') + ']}')`,
];
const WINDOWS_ACL_ITEM_LINE = '$item = if ($Kind -eq "directory") { [System.IO.DirectoryInfo]::new($Path) } else { [System.IO.FileInfo]::new($Path) }';
const WINDOWS_ACL_INSPECTION_SCRIPT = [
  WINDOWS_ACL_POWERSHELL_ERROR_POLICY,
  '& {',
  'param([string]$Path, [string]$Kind)',
  WINDOWS_ACL_ITEM_LINE,
  ...WINDOWS_ACL_READ_LINES,
  '}',
].join('\n');
/** Sets the rules and answers with what Windows then has, in one start. */
const WINDOWS_ACL_APPLY_SCRIPT = [
  WINDOWS_ACL_POWERSHELL_ERROR_POLICY,
  '& {',
  'param([string]$Path, [string]$Sid, [string]$SystemSid, [string]$Kind)',
  WINDOWS_ACL_ITEM_LINE,
  // Only the access rules are written; the owner and the audit rules stay.
  '$changed = $item.GetAccessControl()',
  '$inheritance = if ($Kind -eq "directory") { "OICI" } else { "" }',
  '$sddl = "D:P(A;$inheritance;FA;;;$Sid)(A;$inheritance;FA;;;$SystemSid)"',
  '$changed.SetSecurityDescriptorSddlForm($sddl, [System.Security.AccessControl.AccessControlSections]::Access)',
  '$item.SetAccessControl($changed)',
  ...WINDOWS_ACL_READ_LINES,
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

function resolveCommandPath(command: string): string {
  return win32.isAbsolute(command) ? command : requireWindowsSystemToolPath(command as WindowsProtectedAclToolName);
}

function defaultRunCommand(command: string, args: readonly string[]): Promise<WindowsProtectedAclCommandResult> {
  const nativeCommand = resolveCommandPath(command);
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
  const nativeCommand = resolveCommandPath(command);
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
      || typeof rule.appliesTo !== 'string'
    ) {
      throw new Error('Windows protected ACL verification returned an invalid rule');
    }
  }
  return candidate as WindowsAclSnapshot;
}

/**
 * A folder carries its own two entries and hands them to everything made inside it.
 * A file may carry them itself or have them from such a folder; what counts is that nobody else
 * is named. Windows makes Administrators the owner of what an elevated process creates.
 */
function verifyWindowsAclSnapshot(
  snapshot: WindowsAclSnapshot,
  currentUserSid: string,
  { path, kind }: Readonly<{ path: string; kind: WindowsProtectedPathKind }>,
): void {
  const inherits = kind === 'file' && !snapshot.protected;
  if (snapshot.ownerSid !== currentUserSid && !(inherits && snapshot.ownerSid === ADMINISTRATORS_SID)) {
    throw new Error('Windows protected path has an unexpected owner SID');
  }
  if (kind === 'directory' && !snapshot.protected) throw new Error('Windows protected path still inherits ACL entries');
  if (snapshot.reparsePoint) throw new Error('Windows protected path must not be a reparse point');
  const details = `path=${JSON.stringify(path)}, rules=${JSON.stringify(snapshot.rules)}`;
  if (snapshot.rules.length !== 2) throw new Error(`Windows protected path has unexpected ACL entries (${details})`);

  const expectedSids = new Set([currentUserSid, LOCAL_SYSTEM_SID]);
  for (const rule of snapshot.rules) {
    if (
      !expectedSids.delete(rule.sid)
      || rule.type !== 'Allow'
      || rule.inherited !== inherits
      || rule.rights !== 'FullControl'
    ) {
      throw new Error(`Windows protected path has an unsafe ACL entry (${details})`);
    }
  }
  if (expectedSids.size !== 0) throw new Error(`Windows protected path is missing a required ACL entry (${details})`);
}

/**
 * The folders this process has found protected. Each check starts Windows programs, and what is
 * made inside a protected folder is protected by it, so a folder is set and checked once per
 * process. A folder put in its place is another one and is checked again.
 */
function createProtectedFolders(): Readonly<{ has(path: string): boolean; add(path: string): void }> {
  const folders = new Map<string, string>();
  const identify = (path: string): string | null => {
    const stats = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    return stats?.isDirectory() && stats.ino !== 0n ? `${stats.dev}:${stats.ino}` : null;
  };
  return {
    has: (path: string) => folders.has(path) && folders.get(path) === identify(path),
    add(path: string) {
      const identity = identify(path);
      if (identity) folders.set(path, identity);
    },
  };
}

// icacls.exe and Windows PowerShell fail with "path not found" past MAX_PATH unless they
// receive the extended-length form, while Node opens those paths natively.
function toolPath(path: string): string {
  return toWindowsExtendedLengthPathForFs(path, 'win32');
}

function applyArgs(input: Readonly<{ path: string; kind: WindowsProtectedPathKind }>, sid: string): string[] {
  return ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_ACL_APPLY_SCRIPT, toolPath(input.path), sid, LOCAL_SYSTEM_SID, input.kind];
}

function inspectionArgs({ path, kind }: WindowsProtectedPath): string[] {
  return ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_ACL_INSPECTION_SCRIPT, toolPath(path), kind];
}

function resolveWindowsAclHelper(): string | null {
  if (process.platform !== 'win32') return null;
  const helper = resolveProcessCustodySupportExecutable('win32');
  if (helper) return helper;
  // A managed payload can also run under the Node executable during development.
  const nodeRuntimeRoot = resolveRuntimeRootFromEntrypointPath(process.argv[1]);
  return nodeRuntimeRoot
    ? resolveProcessCustodySupportExecutable('win32', (...segments) => win32.join(nodeRuntimeRoot, ...segments))
    : null;
}

function readNativeAclResult(command: string, result: WindowsProtectedAclCommandResult): WindowsProtectedAclCommandResult | null {
  // Process custody uses exit 2 for unknown commands and exit 5 for ACL errors.
  if (result.exitCode === 2) return null;
  if (result.exitCode !== 0) throw commandFailure(command, result);
  return result;
}

/** Refuses the path, or says whether what is made inside gets its rules. */
function verifyInspectionResult(input: WindowsProtectedPath, sid: string, result: WindowsProtectedAclCommandResult): boolean {
  return verifyAclRules(input, sid, parseWindowsAclSnapshot(result));
}

function verifyAclRules(input: WindowsProtectedPath, sid: string, snapshot: WindowsAclSnapshot): boolean {
  verifyWindowsAclSnapshot(snapshot, sid, input);
  return input.kind === 'file' || snapshot.rules.every(rule => rule.appliesTo === WINDOWS_ACL_FOLDER_AND_CONTENTS);
}

function verifyNativeProtectionResult(input: WindowsProtectedPath, result: WindowsProtectedAclCommandResult): void {
  const snapshot = parseWindowsAclSnapshot(result);
  if (typeof snapshot.userSid !== 'string' || !WINDOWS_SID_PATTERN.test(snapshot.userSid)) {
    throw new Error('Unable to resolve the current Windows user SID');
  }
  if (!verifyAclRules(input, snapshot.userSid, snapshot)) {
    throw new Error(`Windows protected folder does not pass on its ACL entries (path=${JSON.stringify(input.path)})`);
  }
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
  const folders = createProtectedFolders();
  const inspect = async (input: WindowsProtectedPath) => {
    const helper = params.runCommand === undefined ? resolveWindowsAclHelper() : null;
    if (helper) {
      const result = readNativeAclResult(helper, await runCommand(helper, ['windows-protected-acl', toolPath(input.path)]));
      if (result) return result;
    }
    return runChecked('powershell.exe', inspectionArgs(input));
  };
  const apply = async (input: WindowsProtectedPath, sid: string) => {
    const result = await runChecked('powershell.exe', applyArgs(input, sid));
    if (!verifyInspectionResult(input, sid, result)) throw new Error(`Windows protected folder does not pass on its ACL entries (path=${JSON.stringify(input.path)})`);
    if (input.kind === 'directory') folders.add(input.path);
  };
  return Object.freeze({
    async applyAndVerify(input) {
      if (input.kind === 'directory' && folders.has(input.path)) return;
      const helper = params.runCommand === undefined ? resolveWindowsAclHelper() : null;
      if (helper) {
        const result = readNativeAclResult(helper, await runCommand(helper, ['windows-protect-acl', toolPath(input.path), input.kind]));
        if (result) {
          verifyNativeProtectionResult(input, result);
          if (input.kind === 'directory') folders.add(input.path);
          return;
        }
      }
      const sid = await resolveSid();
      await runChecked('icacls.exe', [toolPath(input.path), '/setowner', `*${sid}`]);
      await apply(input, sid);
    },
    async verify(input) {
      if (input.kind === 'directory' && folders.has(input.path)) return;
      const sid = await resolveSid();
      // Nobody else gets into a folder that keeps its rules to itself, but what is made in it would lack them: set them again.
      if (!verifyInspectionResult(input, sid, await inspect(input))) await apply(input, sid);
      else if (input.kind === 'directory') folders.add(input.path);
    },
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
  const folders = createProtectedFolders();
  const inspect = (input: WindowsProtectedPath) => {
    const helper = params.runCommand === undefined ? resolveWindowsAclHelper() : null;
    if (helper) {
      const result = readNativeAclResult(helper, runCommand(helper, ['windows-protected-acl', toolPath(input.path)]));
      if (result) return result;
    }
    return runChecked('powershell.exe', inspectionArgs(input));
  };
  const apply = (input: WindowsProtectedPath, sid: string) => {
    const result = runChecked('powershell.exe', applyArgs(input, sid));
    if (!verifyInspectionResult(input, sid, result)) throw new Error(`Windows protected folder does not pass on its ACL entries (path=${JSON.stringify(input.path)})`);
    if (input.kind === 'directory') folders.add(input.path);
  };
  return Object.freeze({
    applyAndVerify(input) {
      if (input.kind === 'directory' && folders.has(input.path)) return;
      const helper = params.runCommand === undefined ? resolveWindowsAclHelper() : null;
      if (helper) {
        const result = readNativeAclResult(helper, runCommand(helper, ['windows-protect-acl', toolPath(input.path), input.kind]));
        if (result) {
          verifyNativeProtectionResult(input, result);
          if (input.kind === 'directory') folders.add(input.path);
          return;
        }
      }
      const sid = resolveSid();
      runChecked('icacls.exe', [toolPath(input.path), '/setowner', `*${sid}`]);
      apply(input, sid);
    },
    verify(input) {
      if (input.kind === 'directory' && folders.has(input.path)) return;
      const sid = resolveSid();
      // Nobody else gets into a folder that keeps its rules to itself, but what is made in it would lack them: set them again.
      if (!verifyInspectionResult(input, sid, inspect(input))) apply(input, sid);
      else if (input.kind === 'directory') folders.add(input.path);
    },
  });
}
