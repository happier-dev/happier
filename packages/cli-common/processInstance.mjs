import { execFile, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const WINDOWS_CIM_FALLBACK = '[happier] Windows process fingerprint: .NET StartTime unavailable; using slower CIM probe.';

function normalizePid(pid) {
  const value = Number(pid);
  return Number.isInteger(value) && value > 1 ? value : null;
}

function runProbe(command, args, { spawnSyncImpl, stderr = 'ignore' }) {
  const result = spawnSyncImpl(command, args, {
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', stderr],
  });
  if (result?.error || result?.status !== 0) return null;
  const value = String(result?.stdout ?? '').trim();
  return value || null;
}

function parseLinuxProcessFingerprint(stat) {
  const closingParen = stat.lastIndexOf(')');
  const fieldsAfterCommand = closingParen >= 0 ? stat.slice(closingParen + 1).trim().split(/\s+/) : [];
  const startTimeTicks = fieldsAfterCommand[19];
  return /^\d+$/.test(startTimeTicks ?? '') ? `linux-proc:${startTimeTicks}` : null;
}

function processStartProbe(normalizedPid, platform) {
  if (platform === 'win32') {
    // The synchronous reader also uses this probe on the daemon's event loop.
    // The WMI/CIM query is the slow part (6-14 s observed on a managed Windows 11 laptop), while
    // .NET's Process.StartTime reads the same kernel creation time directly (~1-2 s, mostly
    // PowerShell startup). WMI reports CreationDate with microsecond precision, so truncating the
    // .NET value to whole microseconds produces exactly the same "O"-formatted string, and existing
    // fingerprints keep matching. A missing process (ArgumentException) exits 3 like the CIM path;
    // any other .NET failure (for example access denied) falls back to the original CIM query.
    const script = [
      `$t = $null; try { $t = [System.Diagnostics.Process]::GetProcessById(${normalizedPid}).StartTime.ToUniversalTime() } catch [System.ArgumentException] { exit 3 } catch { $t = $null }`,
      'if ($null -ne $t) { $t = [DateTime]::new($t.Ticks - ($t.Ticks % 10), [DateTimeKind]::Utc) } else {',
      `[Console]::Error.WriteLine("${WINDOWS_CIM_FALLBACK}")`,
      `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${normalizedPid}" -ErrorAction Stop`,
      'if ($null -eq $p) { exit 3 }',
      '$t = $p.CreationDate.ToUniversalTime() }',
      '$t.ToString("O")',
    ].join('; ');
    return {
      command: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-Command', script],
      prefix: 'win32-cim',
      stderr: 'inherit',
    };
  }
  return {
    command: 'ps',
    args: ['-o', 'lstart=', '-p', String(normalizedPid)],
    prefix: `${platform}-ps`,
    stderr: 'ignore',
  };
}

export function readProcessInstanceFingerprintSync(pid, {
  platform = process.platform,
  spawnSyncImpl = spawnSync,
  readFileSyncImpl = readFileSync,
} = {}) {
  const normalizedPid = normalizePid(pid);
  if (!normalizedPid) return null;

  if (platform === 'linux') {
    try {
      const fingerprint = parseLinuxProcessFingerprint(String(readFileSyncImpl(`/proc/${normalizedPid}/stat`, 'utf8')));
      if (fingerprint) return fingerprint;
    } catch {
      // Fall through to the portable POSIX probe.
    }
  }

  const { command, args, prefix, stderr } = processStartProbe(normalizedPid, platform);
  const value = runProbe(command, args, { spawnSyncImpl, stderr });
  return value ? `${prefix}:${value}` : null;
}

/** Read the same process identity without blocking the supervising event loop. */
export async function readProcessInstanceFingerprint(pid) {
  const normalizedPid = normalizePid(pid);
  if (!normalizedPid) return null;

  if (process.platform === 'linux') {
    try {
      const fingerprint = parseLinuxProcessFingerprint(await readFile(`/proc/${normalizedPid}/stat`, 'utf8'));
      if (fingerprint) return fingerprint;
    } catch {
      // Fall through to the portable POSIX probe.
    }
  }

  const { command, args, prefix } = processStartProbe(normalizedPid, process.platform);
  try {
    const { stdout, stderr } = await execFileAsync(command, args, { encoding: 'utf8', windowsHide: true });
    if (stderr.includes(WINDOWS_CIM_FALLBACK)) console.error(WINDOWS_CIM_FALLBACK);
    const value = stdout.trim();
    return value ? `${prefix}:${value}` : null;
  } catch (error) {
    if (typeof error?.stderr === 'string' && error.stderr.includes(WINDOWS_CIM_FALLBACK)) {
      console.error(WINDOWS_CIM_FALLBACK);
    }
    return null;
  }
}

export function processInstanceFingerprintMatches(expected, observed) {
  const normalizedExpected = String(expected ?? '').trim();
  const normalizedObserved = String(observed ?? '').trim();
  return Boolean(normalizedExpected && normalizedObserved && normalizedExpected === normalizedObserved);
}
