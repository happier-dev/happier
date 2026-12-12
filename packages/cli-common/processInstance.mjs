import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

function normalizePid(pid) {
  const value = Number(pid);
  return Number.isInteger(value) && value > 1 ? value : null;
}

function runProbe(command, args, { spawnSyncImpl, env, stderr = 'ignore' }) {
  const result = spawnSyncImpl(command, args, {
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', stderr],
    ...(env ? { env } : {}),
  });
  if (result?.error || result?.status !== 0) return null;
  const value = String(result?.stdout ?? '').trim();
  return value || null;
}

export function readProcessInstanceFingerprintSync(pid, {
  platform = process.platform,
  spawnSyncImpl = spawnSync,
  readFileSyncImpl = readFileSync,
  fixedPsEnvironment = false,
} = {}) {
  const normalizedPid = normalizePid(pid);
  if (!normalizedPid) return null;

  if (platform === 'linux') {
    try {
      const stat = String(readFileSyncImpl(`/proc/${normalizedPid}/stat`, 'utf8'));
      const closingParen = stat.lastIndexOf(')');
      const fieldsAfterCommand = closingParen >= 0
        ? stat.slice(closingParen + 1).trim().split(/\s+/)
        : [];
      const startTimeTicks = fieldsAfterCommand[19];
      if (/^\d+$/.test(String(startTimeTicks ?? ''))) {
        return `linux-proc:${startTimeTicks}`;
      }
    } catch {
      // Fall through to the portable POSIX probe.
    }
  }

  if (platform === 'win32') {
    // This probe is synchronous and runs on the daemon's event loop, so its cost matters.
    // The WMI/CIM query is the slow part (6-14 s observed on a managed Windows 11 laptop), while
    // .NET's Process.StartTime reads the same kernel creation time directly (~1-2 s, mostly
    // PowerShell startup). WMI reports CreationDate with microsecond precision, so truncating the
    // .NET value to whole microseconds produces exactly the same "O"-formatted string, and existing
    // fingerprints keep matching. A missing process (ArgumentException) exits 3 like the CIM path;
    // any other .NET failure (for example access denied) falls back to the original CIM query.
    const script = [
      `$t = $null; try { $t = [System.Diagnostics.Process]::GetProcessById(${normalizedPid}).StartTime.ToUniversalTime() } catch [System.ArgumentException] { exit 3 } catch { $t = $null }`,
      'if ($null -ne $t) { $t = [DateTime]::new($t.Ticks - ($t.Ticks % 10), [DateTimeKind]::Utc) } else {',
      '[Console]::Error.WriteLine("[happier] Windows process fingerprint: .NET StartTime unavailable; using slower CIM probe.")',
      `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${normalizedPid}" -ErrorAction Stop`,
      'if ($null -eq $p) { exit 3 }',
      '$t = $p.CreationDate.ToUniversalTime() }',
      '$t.ToString("O")',
    ].join('; ');
    const value = runProbe('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      script,
    ], { spawnSyncImpl, stderr: 'inherit' });
    return value ? `win32-cim:${value}` : null;
  }

  // `ps` prints lstart in the caller's locale and time zone. Callers that compare fingerprints read in
  // different environments (a service and a terminal) ask for one fixed environment. It is not the
  // default: fingerprints that released versions stored, such as macOS session markers, would stop matching.
  const value = runProbe('ps', ['-o', 'lstart=', '-p', String(normalizedPid)], {
    spawnSyncImpl,
    env: fixedPsEnvironment ? { ...process.env, LC_ALL: 'C', TZ: 'UTC' } : undefined,
  });
  return value ? `${platform}-ps:${value}` : null;
}

export function processInstanceFingerprintMatches(expected, observed) {
  const normalizedExpected = String(expected ?? '').trim();
  const normalizedObserved = String(observed ?? '').trim();
  return Boolean(normalizedExpected && normalizedObserved && normalizedExpected === normalizedObserved);
}
