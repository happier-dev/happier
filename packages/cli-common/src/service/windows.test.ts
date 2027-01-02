import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  buildWindowsScheduledTaskLauncherAction,
  buildWindowsScheduledTaskPowerShellAction,
  isWindowsScheduledTaskLauncherActionExpected,
  buildListWindowsScheduledTaskFolderPowerShellCommand,
  parseWindowsScheduledTaskFolderPowerShellJson,
  buildRemoveWindowsScheduledTaskIfPresentPowerShellCommand,
  buildReadWindowsScheduledTaskStatusPowerShellCommand,
  buildSetWindowsScheduledTaskEnabledPowerShellCommand,
  buildStopWindowsScheduledTaskIfRunningPowerShellCommand,
  parseWindowsScheduledTaskStatusPowerShellJson,
  parseWindowsScheduledTaskStatusesPowerShellJson,
  renderWindowsScheduledTaskWrapperPs1,
} from './windows';

// Windows PowerShell 5.1 appends redirected streams as UTF-16LE; PowerShell 7 writes UTF-8.
function readPowerShellLog(path: string): string {
  const bytes = readFileSync(path);
  const isUtf16 = (bytes[0] === 0xff && bytes[1] === 0xfe) || bytes.includes(0);
  return bytes.toString(isUtf16 ? 'utf16le' : 'utf8').replace(/^\uFEFF/u, '');
}

function runWrapperWithWindowsPowerShell(params: Readonly<{
  workingDirectory: string;
  programArgs: readonly string[];
}>): Readonly<{ status: number | null; stdoutLog: string; stderrLog: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'happier-wrapper-ps1-'));
  try {
    const stdoutPath = join(dir, 'out.log');
    const stderrPath = join(dir, 'err.log');
    const wrapperPath = join(dir, 'wrapper.ps1');
    writeFileSync(wrapperPath, renderWindowsScheduledTaskWrapperPs1({
      workingDirectory: params.workingDirectory,
      programArgs: params.programArgs,
      stdoutPath,
      stderrPath,
    }));
    // The scheduled task action runs Windows PowerShell 5.1 (`powershell.exe`), not pwsh.
    const result = spawnSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', wrapperPath,
    ], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
    const readIfPresent = (path: string) => {
      try {
        return readPowerShellLog(path);
      } catch {
        return '';
      }
    };
    return { status: result.status, stdoutLog: readIfPresent(stdoutPath), stderrLog: readIfPresent(stderrPath) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('Windows scheduled-task launcher action', () => {
  it('accepts Windows executable path casing while requiring the exact launcher arguments', () => {
    const paths = {
      launcherPath: 'C:\\Users\\Test\\happier-service-launcher.exe',
      definitionPath: 'C:\\Users\\Test\\daemon.ps1',
      diagnosticLogPath: 'C:\\Users\\Test\\daemon.launcher.log',
    };
    const action = buildWindowsScheduledTaskLauncherAction(paths);
    expect(isWindowsScheduledTaskLauncherActionExpected({
      ...paths,
      taskToRun: `${action.executable.toUpperCase()} ${action.arguments}`,
    })).toBe(true);
    expect(isWindowsScheduledTaskLauncherActionExpected({
      ...paths,
      taskToRun: `${action.executable} ${action.arguments.replace('--wrapper', '--WRAPPER')}`,
    })).toBe(false);
    expect(isWindowsScheduledTaskLauncherActionExpected({
      ...paths,
      taskToRun: `${action.executable}.elsewhere ${action.arguments}`,
    })).toBe(false);
  });

  it('keeps executable and arguments structured with literal Unicode and metacharacters', () => {
    const action = buildWindowsScheduledTaskLauncherAction({
      launcherPath: 'C:\\Users\\Zoë & QA\\launcher.exe',
      definitionPath: 'C:\\Users\\Zoë & QA\\daemon `$1.ps1',
      diagnosticLogPath: 'C:\\Users\\Zoë & QA\\daemon.launcher.log',
    });

    expect(action).toEqual({
      executable: 'C:\\Users\\Zoë & QA\\launcher.exe',
      arguments: '--wrapper "C:\\Users\\Zoë & QA\\daemon `$1.ps1" --diagnostic-log "C:\\Users\\Zoë & QA\\daemon.launcher.log"',
    });
  });
});

describe('Windows scheduled task wrapper script', () => {
  it.runIf(process.platform === 'win32')('keeps the program running when it writes to stderr and propagates its exit code', () => {
    const result = runWrapperWithWindowsPowerShell({
      workingDirectory: tmpdir(),
      programArgs: [
        process.execPath,
        '-e',
        "process.stderr.write('(node) [DEP0169] DeprecationWarning\\n'); setTimeout(() => { process.stdout.write('still-running\\n'); process.exit(3); }, 500);",
      ],
    });

    expect(result.stdoutLog).toContain('still-running');
    expect(result.stderrLog).toContain('DEP0169');
    expect(result.status).toBe(3);
  });

  it.runIf(process.platform === 'win32')('records wrapper setup failures in the stderr log and exits non-zero', () => {
    const result = runWrapperWithWindowsPowerShell({
      workingDirectory: join(tmpdir(), 'happier-wrapper-missing-dir', 'does-not-exist'),
      programArgs: [process.execPath, '-e', "process.stdout.write('should-not-run\\n')"],
    });

    expect(result.status).not.toBe(0);
    expect(result.stdoutLog).not.toContain('should-not-run');
    expect(result.stderrLog).toContain('does-not-exist');
  });

});

describe('Windows scheduled task folder listing PowerShell helper', () => {
  it('lists only the requested task folder instead of enumerating every scheduled task', () => {
    const command = buildListWindowsScheduledTaskFolderPowerShellCommand({ taskFolder: '\\Happier\\' });

    expect(command).toContain('Schedule.Service');
    expect(command).toContain('.GetFolder("\\Happier")');
    expect(command).toContain('ConvertTo-Json');
    expect(command).not.toContain('schtasks');
  });

  it('parses task paths from invariant JSON and rejects anything else', () => {
    expect(parseWindowsScheduledTaskFolderPowerShellJson('["\\\\Happier\\\\happier-daemon.default"]'))
      .toEqual(['\\Happier\\happier-daemon.default']);
    expect(parseWindowsScheduledTaskFolderPowerShellJson('[]')).toEqual([]);
    // The COM producer emits explicit [] for an empty inventory; blank output proves nothing.
    expect(parseWindowsScheduledTaskFolderPowerShellJson('')).toBeNull();
    expect(parseWindowsScheduledTaskFolderPowerShellJson(' \r\n')).toBeNull();
    expect(parseWindowsScheduledTaskFolderPowerShellJson('ERROR: The system cannot find the file specified.')).toBeNull();
    expect(parseWindowsScheduledTaskFolderPowerShellJson('[1]')).toBeNull();
  });

  it.runIf(process.platform === 'win32')('reports a missing task folder as empty without parsing localized errors', () => {
    const result = spawnSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
      buildListWindowsScheduledTaskFolderPowerShellCommand({ taskFolder: `\\HappierMissingFolderTest${process.pid}\\` }),
    ], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });

    expect(result.status).toBe(0);
    expect(parseWindowsScheduledTaskFolderPowerShellJson(result.stdout)).toEqual([]);
  });
});

describe('Windows scheduled task PowerShell status helper', () => {
  it('parses launch post-mortem fields from invariant JSON', () => {
    const parsed = parseWindowsScheduledTaskStatusPowerShellJson(JSON.stringify({
      exists: true,
      enabled: true,
      active: false,
      stateLabel: 'Ready',
      stateValue: 3,
      lastRunTime: '2026-04-29T16:29:54.0000000+02:00',
      lastTaskResult: 267009,
      taskToRun: 'powershell.exe -NoProfile -File C:\\Users\\test\\.happier\\services\\happier-daemon.default.ps1',
    }));

    expect(parsed).toEqual({
      exists: true,
      enabled: true,
      active: false,
      stateLabel: 'Ready',
      stateValue: 3,
      lastRunTime: '2026-04-29T16:29:54.0000000+02:00',
      lastTaskResult: 267009,
      taskToRun: 'powershell.exe -NoProfile -File C:\\Users\\test\\.happier\\services\\happier-daemon.default.ps1',
    });
  });

  it('queries launch post-mortem fields using culture-independent property names', () => {
    const command = buildReadWindowsScheduledTaskStatusPowerShellCommand({
      taskPath: '\\Happier\\',
      taskName: 'happier-daemon.default',
    });

    expect(command).toContain('Get-ScheduledTaskInfo');
    expect(command).toContain('LastTaskResult');
    expect(command).toContain('LastRunTime');
    expect(command).toContain('Actions');
    expect(command).toContain('ConvertTo-Json -Compress');
  });
});

describe('Windows scheduled task lifecycle PowerShell helpers', () => {
  const powerShell = process.env.HAPPIER_TEST_POWERSHELL || (process.platform === 'win32' ? 'powershell.exe' : 'pwsh');
  const canRunPowerShell = spawnSync(powerShell, ['-NoProfile', '-NonInteractive', '-Command', 'exit 0'], { windowsHide: true }).status === 0;
  const taskName = 'happier-daemon.default';
  const definitionPath = process.platform === 'win32' ? 'C:\\happier\\services\\happier-daemon.default.ps1' : '/tmp/happier/services/happier-daemon.default.ps1';
  const queryCommands = [
    ['stop', buildStopWindowsScheduledTaskIfRunningPowerShellCommand({ qualifiedTaskName: `Happier\\${taskName}`, definitionPath })],
    ['remove', buildRemoveWindowsScheduledTaskIfPresentPowerShellCommand({ qualifiedTaskName: `Happier\\${taskName}` })],
    ['status', buildReadWindowsScheduledTaskStatusPowerShellCommand({ taskName })],
    ['enable', buildSetWindowsScheduledTaskEnabledPowerShellCommand({ qualifiedTaskName: `Happier\\${taskName}`, enabled: true })],
  ] as const;

  it.runIf(canRunPowerShell).each(['native', 'legacy'])('only stops the service\'s own processes (%s)', (kind) => {
    const launcherPath = join(tmpdir(), 'happier-service-test', 'launcher-test', 'happier-service-launcher.exe');
    const definitionPath = join(tmpdir(), 'happier-service-test.ps1');
    const diagnosticLogPath = join(tmpdir(), 'happier-service-test.launcher.log');
    const native = kind === 'native';
    const launcher = buildWindowsScheduledTaskLauncherAction({ launcherPath, definitionPath, diagnosticLogPath });
    const executable = native ? launcher.executable : 'powershell.exe';
    const args = native ? launcher.arguments : buildWindowsScheduledTaskPowerShellAction({ definitionPath }).slice('powershell.exe '.length);
    const literal = (text: string) => `'${text.replaceAll("'", "''")}'`;
    const command = buildStopWindowsScheduledTaskIfRunningPowerShellCommand({
      qualifiedTaskName: 'Happier\\happier-service-test',
      definitionPath,
      ...(native ? { launcherPath, diagnosticLogPath } : {}),
    });
    const fixture = [
      '$script:stopped = $false',
      `function Get-ScheduledTask { param($TaskPath, $TaskName, $ErrorAction); @{ State = $(if ($script:stopped) { 3 } else { 4 }); Actions = @(@{ Execute = ${literal(executable)}; Arguments = ${literal(args)} }) } }`,
      'function Get-CimInstance { param($ClassName, $ErrorAction)',
      '  $started = [datetime]"2027-01-02T13:34:15Z"',
      `  [pscustomobject]@{ ProcessId = 2304; ParentProcessId = 1008; CreationDate = $started; CommandLine = ${literal(`powershell -File "${definitionPath}"`)} }`,
      '  [pscustomobject]@{ ProcessId = 2908; ParentProcessId = 2304; CreationDate = $started.AddMinutes(-6) }',
      '  [pscustomobject]@{ ProcessId = 7320; ParentProcessId = 2304; CreationDate = $started.AddMilliseconds(10) }',
      '  [pscustomobject]@{ ProcessId = 5920; ParentProcessId = 2304; CreationDate = $started }',
      '  [pscustomobject]@{ ProcessId = 3210; ParentProcessId = 2304; CreationDate = $null }',
      '}',
      'function Stop-ScheduledTask { param($TaskPath, $TaskName, $ErrorAction); $script:stopped = $true; Write-Output "stop" }',
      'function Start-Process { param($FilePath, $ArgumentList, [switch]$NoNewWindow, [switch]$Wait, [switch]$PassThru); if ($FilePath -ne "taskkill.exe" -or ($ArgumentList -join " ") -ne ("/PID " + $ArgumentList[1] + " /T /F")) { throw "unexpected process request" }; [Console]::WriteLine("kill:" + $ArgumentList[1]); @{ ExitCode = 0 } }',
      'function taskkill.exe { [Console]::WriteLine("kill:" + $args[1]); $global:LASTEXITCODE = 0 }',
      'function Wait-Process { param($Id, $Timeout, $ErrorAction); Write-Output "wait:$Id" }',
      'function Get-Process { param($Id, $ErrorAction); if ($Id -eq 2908) { @{ Id = $Id } } }',
      command,
    ].join("\n");
    const result = spawnSync(powerShell, ['-NoProfile', '-NonInteractive', '-Command', fixture], {
      encoding: 'utf8', windowsHide: true, timeout: 30_000,
    });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim().split(/\r?\n/u)).toEqual(native
      ? ['stop', 'wait:7320', 'wait:5920']
      : ['kill:7320', 'wait:7320', 'kill:5920', 'wait:5920', 'stop']);
  });

  it.runIf(canRunPowerShell).each(queryCommands.flatMap(([action, command]) => [
    { action, command, category: 'PermissionDenied', errorId: 'scheduler-denied', expectedStatus: 1 },
    { action, command, category: 'ObjectNotFound', errorId: 'CommandNotFoundException', expectedStatus: 1 },
    { action, command, category: 'ObjectNotFound', errorId: 'CmdletizationQuery_NotFound_TaskName', expectedStatus: 0 },
  ]))('distinguishes an absent task from failed Windows scheduler queries ($action, $errorId)', ({ command, category, errorId, expectedStatus }) => {
    // Replace only the OS scheduler query; execute the real generated command and typed errors.
    const fixture = [
      'function Get-ScheduledTask { [CmdletBinding()] param($TaskPath, $TaskName)',
      `  Write-Error -Message "scheduler-query-sentinel" -Category ${category} -ErrorId ${errorId}`,
      '}',
      command,
    ].join('\n');
    const result = spawnSync(powerShell, ['-NoProfile', '-NonInteractive', '-Command', fixture], {
      encoding: 'utf8', windowsHide: true, timeout: 30_000,
    });
    expect(result.status, result.stderr || result.stdout).toBe(expectedStatus);
    if (expectedStatus !== 0) expect(result.stderr).toContain('scheduler-query-sentinel');
  });

  it.runIf(canRunPowerShell)('answers independently for readable, denied and missing task names', () => {
    const command = buildReadWindowsScheduledTaskStatusPowerShellCommand({
      taskNames: ['before', 'denied', 'missing', 'after'],
      includeAutostart: true,
    });
    const fixture = [
      'function Get-ScheduledTask { [CmdletBinding()] param($TaskPath, $TaskName)',
      '  if ($TaskName -eq "denied") { Write-Error -Message "scheduler-query-denied" -Category PermissionDenied -ErrorId scheduler-denied }',
      '  if ($TaskName -eq "missing") { Write-Error -Message "scheduler-missing" -Category ObjectNotFound -ErrorId CmdletizationQuery_NotFound_TaskName }',
      '  [pscustomobject]@{ State = 4; Settings = @{ Enabled = $true }; Actions = @(); Triggers = @() }',
      '}',
      'function Get-ScheduledTaskInfo { [CmdletBinding()] param($TaskPath, $TaskName) @{ LastTaskResult = 267009 } }',
      command,
    ].join('\n');
    const result = spawnSync(powerShell, ['-NoProfile', '-NonInteractive', '-Command', fixture], {
      encoding: 'utf8', windowsHide: true, timeout: 30_000,
    });
    expect(result.status, result.stderr).toBe(0);
    const rows = parseWindowsScheduledTaskStatusesPowerShellJson(result.stdout);
    expect(rows.get('before')).toEqual({ status: expect.objectContaining({ exists: true, active: true, enabled: true, lastTaskResult: 267009, autostart: false }) });
    expect(rows.get('denied')).toEqual({ error: 'scheduler-query-denied' });
    expect(rows.get('missing')).toEqual({ status: {
      exists: false, enabled: false, active: false, stateLabel: 'not_installed', stateValue: null,
      lastRunTime: '', lastTaskResult: null, taskToRun: '',
    } });
    expect(rows.get('after')).toEqual(rows.get('before'));
  });

  it('recognizes only the current and released 0.2.1 legacy action argument forms', () => {
    const definitionPath = 'C:\\Users\\test\\.happier\\services\\happier-daemon.default.ps1';
    const command = buildStopWindowsScheduledTaskIfRunningPowerShellCommand({
      qualifiedTaskName: 'Happier\\happier-daemon.default',
      definitionPath,
    });
    const currentArguments = buildWindowsScheduledTaskPowerShellAction({ definitionPath }).slice('powershell.exe '.length);
    const releasedArguments = `-NoProfile -ExecutionPolicy Bypass -File "${definitionPath}"`;
    const quote = (value: string) => `"${value.replaceAll('`', '``').replaceAll('$', '`$').replaceAll('"', '`"')}"`;

    expect(command).toContain(`$expectedLegacyArguments = @(${quote(currentArguments)}, ${quote(releasedArguments)})`);
    expect(command).toContain('$registeredArguments.Equals($_, [StringComparison]::OrdinalIgnoreCase)');
  });

  it.runIf(process.platform === 'win32').each([
    { kind: 'current', executable: 'powershell.exe', extraArguments: '', expectedStatus: 0 },
    { kind: 'released-0.2.1', executable: 'powershell.exe', extraArguments: '', expectedStatus: 0 },
    { kind: 'released-0.2.1', executable: 'powershell.exe', extraArguments: ' -NoExit', expectedStatus: 1 },
    { kind: 'released-0.2.1', executable: 'other.exe', extraArguments: '', expectedStatus: 1 },
  ])('checks the full $kind task action before stopping ($executable, extra "$extraArguments")', ({
    kind, executable, extraArguments, expectedStatus,
  }) => {
    const definitionPath = 'C:\\Users\\test\\.happier\\services\\happier-daemon.default.ps1';
    const argumentsValue = (kind === 'current'
      ? buildWindowsScheduledTaskPowerShellAction({ definitionPath }).slice('powershell.exe '.length)
      : `-NoProfile -ExecutionPolicy Bypass -File "${definitionPath}"`) + extraArguments;
    const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;
    // Task Scheduler and the process inventory are OS boundaries; execute the real generated guard.
    const fixture = [
      '$global:fixtureStopped = $false',
      `function Get-ScheduledTask { param($TaskPath, $TaskName, $ErrorAction); [pscustomobject]@{ State = $(if ($global:fixtureStopped) { 3 } else { 4 }); Actions = @([pscustomobject]@{ Execute = ${literal(executable)}; Arguments = ${literal(argumentsValue)} }) } }`,
      'function Get-CimInstance { param($ClassName, $ErrorAction); @() }',
      'function Stop-ScheduledTask { param($TaskPath, $TaskName, $ErrorAction); $global:fixtureStopped = $true; Write-Output "fixture-stopped" }',
      buildStopWindowsScheduledTaskIfRunningPowerShellCommand({
        qualifiedTaskName: 'Happier\\happier-daemon.default',
        definitionPath,
      }),
    ].join('; ');
    const result = spawnSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', fixture,
    ], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });

    expect(result.status).toBe(expectedStatus);
    expect(result.stdout.includes('fixture-stopped')).toBe(expectedStatus === 0);
  });

  it.each([false, true])('refuses tasks with multiple actions before stopping any process (native launcher: %s)', (native) => {
    const command = buildStopWindowsScheduledTaskIfRunningPowerShellCommand({
      qualifiedTaskName: 'Happier\\happier-daemon.default',
      definitionPath: 'C:\\Users\\test\\.happier\\services\\happier-daemon.default.ps1',
      ...(native ? {
        launcherPath: 'C:\\Users\\test\\.happier\\services\\happier-daemon.default\\launcher-1\\happier-service-launcher.exe',
        diagnosticLogPath: 'C:\\Users\\test\\.happier\\services\\happier-daemon.default.launcher.log',
      } : {}),
    });

    const actionCountGuard = command.indexOf('if ($registeredActions.Count -ne 1)');
    expect(actionCountGuard).toBeGreaterThanOrEqual(0);
    expect(command).toContain('$registeredActions = @($task.Actions)');
    expect(actionCountGuard).toBeLessThan(command.indexOf('$registeredAction = $registeredActions[0]'));
    expect(actionCountGuard).toBeLessThan(command.indexOf('Stop-ScheduledTask'));
    expect(actionCountGuard).toBeLessThan(command.indexOf('Get-CimInstance Win32_Process'));
  });

  it('renders environment values as literal PowerShell strings', () => {
    const wrapper = renderWindowsScheduledTaskWrapperPs1({
      env: {
        HAPPIER_IROH_RELAY_URL: 'https://relay.example/$tenant/$()/back`tick/"quoted"',
      },
    });

    expect(wrapper).toContain(
      '$env:HAPPIER_IROH_RELAY_URL = "https://relay.example/`$tenant/`$()/back``tick/`"quoted`""',
    );
  });

  it('marks a finished wrapper as UTF-8 before any non-ASCII path', () => {
    const wrapper = renderWindowsScheduledTaskWrapperPs1({
      workingDirectory: 'C:\\Users\\Zoë',
    });
    expect([...Buffer.from(wrapper, 'utf8').subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(wrapper.slice(1)).not.toContain('\uFEFF');
    expect(wrapper).toContain('Zoë');
  });

  it('records wrapper startup errors and preserves the managed process exit code', () => {
    const wrapper = renderWindowsScheduledTaskWrapperPs1({
      workingDirectory: 'C:\\Happier',
      programArgs: ['C:\\Happier\\happier-server.exe'],
      stderrPath: 'C:\\Happier\\logs\\server.err.log',
    });

    expect(wrapper).toContain('try {');
    expect(wrapper).toContain('$exitCode = $LASTEXITCODE');
    expect(wrapper).toContain('Add-Content -LiteralPath');
    expect(wrapper).toContain('exit $exitCode');
    expect(wrapper).toContain('exit 1');
    expect(wrapper).not.toContain('1>> ""');
  });

  it('captures native stderr without PowerShell converting its first line into a terminating error', () => {
    const wrapper = renderWindowsScheduledTaskWrapperPs1({
      programArgs: ['C:\\Happier\\happier-server.exe'],
      stdoutPath: 'C:\\Happier\\logs\\server.out.log',
      stderrPath: 'C:\\Happier\\logs\\server.err.log',
    });

    const nativeInvocation = wrapper.indexOf('& "C:\\Happier\\happier-server.exe"');
    const nativeErrorPolicy = wrapper.indexOf('$ErrorActionPreference = "Continue"');
    expect(nativeErrorPolicy).toBeGreaterThan(-1);
    expect(nativeErrorPolicy).toBeLessThan(nativeInvocation);
    expect(wrapper).toContain('$LASTEXITCODE = 1');
    expect(wrapper).toContain('2>> "C:\\Happier\\logs\\server.err.log"');
  });

  it('waits for an existing task child process to exit before reporting the task stopped', () => {
    const command = buildStopWindowsScheduledTaskIfRunningPowerShellCommand({
      qualifiedTaskName: 'Happier\\happier-daemon.default',
      definitionPath: 'C:\\Users\\test\\.happier\\services\\happier-daemon.default.ps1',
    });

    expect(command).toContain('Get-ScheduledTask');
    expect(command).toContain('[int]$task.State -eq 4');
    expect(command).toContain('Get-CimInstance Win32_Process');
    expect(command).toContain('-File `"C:\\Users\\test\\.happier\\services\\happier-daemon.default.ps1`"');
    expect(command).toContain('$taskkillProcess = Start-Process -FilePath "taskkill.exe"');
    expect(command).toContain('-ArgumentList @("/PID", [string]$serviceProcessId, "/T", "/F")');
    expect(command).toContain('-NoNewWindow -Wait -PassThru');
    expect(command).toContain('$taskkillExitCode = $taskkillProcess.ExitCode');
    expect(command).toContain('taskkill exit $taskkillExitCode');
    expect(command).not.toContain('$LASTEXITCODE');
    expect(command).not.toContain('| Out-Null');
    expect(command).toContain('Wait-Process -Id $serviceProcessId -Timeout 10');
    expect(command).toContain('Failed to wait for scheduled task child process');
    expect(command.indexOf('Start-Process')).toBeLessThan(command.indexOf('Wait-Process'));
    expect(command.indexOf('Wait-Process')).toBeLessThan(command.lastIndexOf('Stop-ScheduledTask'));
    expect(command).toContain('Stop-ScheduledTask');
    expect(command).toContain('-ErrorAction Stop');
    expect(command.trim()).toMatch(/exit 0$/);
    expect(command).not.toContain('schtasks');
  });

  it('removes only an existing task without parsing localized command output', () => {
    const command = buildRemoveWindowsScheduledTaskIfPresentPowerShellCommand({
      qualifiedTaskName: 'Happier\\happier-daemon.default',
    });

    expect(command).toContain('Get-ScheduledTask');
    expect(command).toContain('Unregister-ScheduledTask');
    expect(command).toContain('-Confirm:$false');
    expect(command).toContain('-ErrorAction Stop');
    expect(command.trim()).toMatch(/exit 0$/);
    expect(command).not.toContain('schtasks');
  });
});
