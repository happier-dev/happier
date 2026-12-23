import { spawnSync } from 'node:child_process';

export {
  collectDescendantPids,
  collectDescendantPidsAsync,
  isProcessAlive,
  terminateProcessTreeByPid,
  type CollectDescendantPidsAsyncOptions,
  type CollectDescendantPidsOptions,
  type SpawnProcessList,
  type SpawnProcessListAsync,
  type TerminateProcessTreeOptions,
} from '../../../../../scripts/testing/process/processTree.mjs';

const WINDOWS_PROCESS_QUERY_ARGS = ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command'] as const;

export function inspectWindowsProcessCommand(pid: number):
  | { ok: true; command: string }
  | { ok: false; reason: 'not_found' | 'inspect_failed' } {
  if (!Number.isInteger(pid) || pid <= 1) return { ok: false, reason: 'not_found' };

  const result = spawnSync('powershell.exe', [
    ...WINDOWS_PROCESS_QUERY_ARGS,
    "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; " +
      `$p=Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}'; ` +
      "if ($null -eq $p) { 'null' } elseif (!$p.CommandLine) { 'false' } else { ConvertTo-Json -Compress -InputObject $p.CommandLine }",
  ], { encoding: 'utf8', windowsHide: true });

  if (result.status !== 0) return { ok: false, reason: 'inspect_failed' };
  try {
    const command: unknown = JSON.parse(result.stdout.replace(/^\uFEFF/u, '').trim());
    if (command === null) return { ok: false, reason: 'not_found' };
    if (typeof command === 'string' && command.trim()) return { ok: true, command };
  } catch {
    // Without a verified command the caller must refuse to stop the process.
  }
  return { ok: false, reason: 'inspect_failed' };
}
