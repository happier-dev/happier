function psDoubleQuote(s: string): string {
  // PowerShell double-quoted string escapes use the backtick. Escape the
  // escape character first so later escapes remain syntactic.
  return String(s ?? '')
    .replaceAll('`', '``')
    .replaceAll('$', '`$')
    .replaceAll('"', '`"');
}

function psQuoted(s: string): string {
  return `"${psDoubleQuote(s)}"`;
}

/** A CIM query miss is absence; permission, transport, and missing-cmdlet errors are failures. */
function queryWindowsScheduledTaskIfPresent(): string {
  return 'try { $task = Get-ScheduledTask -TaskPath $taskPath -TaskName $taskName -ErrorAction Stop } catch { if ($_.CategoryInfo.Category -eq [System.Management.Automation.ErrorCategory]::ObjectNotFound -and $_.FullyQualifiedErrorId -like "CmdletizationQuery_NotFound*") { $task = $null } else { throw } }';
}

export function splitQualifiedWindowsScheduledTaskName(qualifiedTaskName: string): Readonly<{
  taskName: string;
  taskPath: string;
}> {
  const parts = String(qualifiedTaskName ?? '')
    .trim()
    .replaceAll('/', '\\')
    .split('\\')
    .filter(Boolean);
  const taskName = parts.pop() ?? '';
  if (!taskName) throw new Error('qualifiedTaskName is required for Windows scheduled task control');
  return {
    taskName,
    taskPath: parts.length > 0 ? `\\${parts.join('\\')}\\` : '\\',
  };
}

export type WindowsScheduledTaskAction = Readonly<{
  executable: string;
  arguments: string;
}>;

export function formatWindowsScheduledTaskAction(action: WindowsScheduledTaskAction): string {
  return `${quoteWindowsCommandLineArgument(action.executable)} ${action.arguments}`;
}

export function buildWindowsScheduledTaskLauncherAction(params: Readonly<{
  launcherPath: string;
  definitionPath: string;
  diagnosticLogPath: string;
}>): WindowsScheduledTaskAction {
  const launcherPath = String(params.launcherPath ?? '').trim();
  const definitionPath = String(params.definitionPath ?? '').trim();
  const diagnosticLogPath = String(params.diagnosticLogPath ?? '').trim();
  if (!launcherPath) throw new Error('launcherPath is required for Windows scheduled task action');
  if (!definitionPath) throw new Error('definitionPath is required for Windows scheduled task action');
  if (!diagnosticLogPath) throw new Error('diagnosticLogPath is required for Windows scheduled task action');
  return {
    executable: launcherPath,
    arguments: `--wrapper ${quoteWindowsCommandLineArgument(definitionPath)} --diagnostic-log ${quoteWindowsCommandLineArgument(diagnosticLogPath)}`,
  };
}

export function isWindowsScheduledTaskLauncherActionExpected(params: Readonly<{
  taskToRun: string;
  launcherPath: string;
  definitionPath: string;
  diagnosticLogPath: string;
}>): boolean {
  const taskToRun = String(params.taskToRun ?? '').trim();
  if (!taskToRun) return false;
  const expected = buildWindowsScheduledTaskLauncherAction(params);
  // Windows executable paths ignore casing; option names and arguments retain the
  // launcher's exact contract. Discovery and install verification use this same rule.
  const argumentsSuffix = ` ${expected.arguments}`;
  return taskToRun.endsWith(argumentsSuffix)
    && taskToRun.slice(0, -argumentsSuffix.length).toLowerCase() === expected.executable.toLowerCase();
}

/** Register only the invoking user's interactive task, never an all-users logon trigger. */
export function buildRegisterWindowsUserScheduledTaskPowerShellCommand(params: Readonly<{
  qualifiedTaskName: string;
  definitionPath: string;
  persistent: boolean;
  action?: WindowsScheduledTaskAction;
}>): string {
  const { taskName, taskPath } = splitQualifiedWindowsScheduledTaskName(params.qualifiedTaskName);
  const xmlEscape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');
  const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;
  const action = params.action ?? {
    executable: 'powershell.exe',
    arguments: buildWindowsScheduledTaskPowerShellAction({ definitionPath: params.definitionPath }).slice('powershell.exe '.length),
  };
  const xml = '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">'
    + (params.persistent
      ? '<Triggers><LogonTrigger><Enabled>true</Enabled><UserId>current-user</UserId></LogonTrigger></Triggers>'
      : '<Triggers/>')
    + '<Principals><Principal id="Author"><UserId>current-user</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>'
    + '<Actions Context="Author"><Exec><Command>' + xmlEscape(action.executable) + '</Command><Arguments>'
    + xmlEscape(action.arguments) + '</Arguments></Exec></Actions></Task>';
  return [
    '$ErrorActionPreference = "Stop"',
    '$userId = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
    `[xml]$xml = ${literal(xml)}`,
    '$xml.Task.Principals.Principal.UserId = $userId',
    ...(params.persistent ? ['$xml.Task.Triggers.LogonTrigger.UserId = $userId'] : []),
    '$scheduler = New-Object -ComObject Schedule.Service',
    '$scheduler.Connect()',
    // Create the existing task namespace only when absent; access failures must remain failures.
    '$folder = $scheduler.GetFolder("\\")',
    ...taskPath.split('\\').filter(Boolean).map((part) =>
      `$child = $folder.GetFolders(0) | Where-Object { $_.Name -eq ${literal(part)} }; if ($null -eq $child) { $child = $folder.CreateFolder(${literal(part)}) }; $folder = $child`),
    `$taskName = ${literal(taskName)}`,
    // TASK_CREATE_OR_UPDATE=6, TASK_LOGON_INTERACTIVE_TOKEN=3: no password or elevation.
    '$folder.RegisterTask($taskName, $xml.OuterXml, 6, $userId, $null, 3, $null) | Out-Null',
  ].join('; ');
}

export function buildStopWindowsScheduledTaskIfRunningPowerShellCommand(params: Readonly<{
  qualifiedTaskName: string;
  definitionPath: string;
  launcherPath?: string;
  diagnosticLogPath?: string;
}>): string {
  const { taskName, taskPath } = splitQualifiedWindowsScheduledTaskName(params.qualifiedTaskName);
  const definitionPath = String(params.definitionPath ?? '').trim();
  if (!definitionPath) throw new Error('definitionPath is required for Windows scheduled task stop');
  const wrapperActionToken = `-File "${definitionPath}"`;
  const launcherPath = String(params.launcherPath ?? '').trim();
  const expectedNativeArguments = launcherPath && params.diagnosticLogPath
    ? buildWindowsScheduledTaskLauncherAction({
        launcherPath,
        definitionPath,
        diagnosticLogPath: params.diagnosticLogPath,
      }).arguments
    : '';
  const expectedLegacyArguments = [
    buildWindowsScheduledTaskPowerShellAction({ definitionPath }).slice('powershell.exe '.length),
    // cli-v0.2.1 emitted this action; its registered task can survive later CLI updates.
    `-NoProfile -ExecutionPolicy Bypass -File "${definitionPath}"`,
  ];
  return [
    '$ErrorActionPreference = "Stop"',
    `$taskPath = ${psQuoted(taskPath)}`,
    `$taskName = ${psQuoted(taskName)}`,
    `$definitionPath = ${psQuoted(definitionPath)}`,
    `$wrapperActionToken = ${psQuoted(wrapperActionToken)}`,
    `$launcherPath = ${psQuoted(launcherPath)}`,
    `$expectedNativeArguments = ${psQuoted(expectedNativeArguments)}`,
    `$expectedLegacyArguments = @(${expectedLegacyArguments.map(psQuoted).join(', ')})`,
    '$expectedLauncherRoot = Join-Path (Split-Path -Parent $definitionPath) ([IO.Path]::GetFileNameWithoutExtension($definitionPath))',
    queryWindowsScheduledTaskIfPresent(),
    'if ($null -ne $task -and [int]$task.State -eq 4) {',
    '  $registeredActions = @($task.Actions)',
    '  if ($registeredActions.Count -ne 1) {',
    '    throw "Refusing to stop scheduled task because it does not have exactly one registered action"',
    '  }',
    '  $registeredAction = $registeredActions[0]',
    '  $registeredExecute = if ($null -ne $registeredAction.Execute) { [string]$registeredAction.Execute } else { "" }',
    '  $registeredArguments = if ($null -ne $registeredAction.Arguments) { [string]$registeredAction.Arguments } else { "" }',
    '  $registeredLauncherParent = if ($registeredExecute) { Split-Path -Parent $registeredExecute } else { "" }',
    '  $registeredLauncherVersionDir = if ($registeredLauncherParent) { Split-Path -Leaf $registeredLauncherParent } else { "" }',
    '  $registeredLauncherRoot = if ($registeredLauncherParent) { Split-Path -Parent $registeredLauncherParent } else { "" }',
    '  $isNativeAction = $launcherPath -and ([IO.Path]::GetFileName($registeredExecute)).Equals("happier-service-launcher.exe", [StringComparison]::OrdinalIgnoreCase) -and $registeredLauncherRoot.Equals($expectedLauncherRoot, [StringComparison]::OrdinalIgnoreCase) -and $registeredLauncherVersionDir -match "^launcher-[A-Za-z0-9._-]+$" -and $registeredArguments.Equals($expectedNativeArguments, [StringComparison]::Ordinal)',
    '  $isExpectedLegacyArguments = @($expectedLegacyArguments | Where-Object { $registeredArguments.Equals($_, [StringComparison]::OrdinalIgnoreCase) }).Count -gt 0',
    '  if (-not $isNativeAction -and (-not $registeredExecute.Equals("powershell.exe", [StringComparison]::OrdinalIgnoreCase) -or -not $isExpectedLegacyArguments)) {',
    '    throw "Refusing to stop scheduled task because its registered action is not the expected Happier launcher or legacy wrapper"',
    '  }',
    // Snapshot ownership before the registered action exits. The native job
    // contains descendants, with intentional breakaways, so only its wrapper's
    // direct children need the fallback. The legacy action has no job.
    '  $allProcesses = @(Get-CimInstance Win32_Process -ErrorAction Stop)',
    '  $parents = [Collections.Generic.Queue[object]]::new()',
    '  $children = [Collections.Generic.List[object]]::new()',
    '  $seen = [Collections.Generic.HashSet[int]]::new()',
    '  foreach ($process in $allProcesses) {',
    '    if ($process.Name -ieq "powershell.exe" -and $null -ne $process.CreationDate -and ([string]$process.CommandLine).TrimEnd().EndsWith($wrapperActionToken, [StringComparison]::OrdinalIgnoreCase)) {',
    '      $parents.Enqueue($process)',
    '      [void]$seen.Add([int]$process.ProcessId)',
    '    }',
    '  }',
    '  while ($parents.Count -gt 0) {',
    '    $parent = $parents.Dequeue()',
    '    foreach ($process in $allProcesses) {',
    '      if ($process.ParentProcessId -eq $parent.ProcessId -and $null -ne $process.CreationDate -and $process.CreationDate -ge $parent.CreationDate -and $seen.Add([int]$process.ProcessId)) {',
    '        $children.Add($process)',
    '        if (-not $isNativeAction) { $parents.Enqueue($process) }',
    '      }',
    '    }',
    '  }',
    '  Stop-ScheduledTask -TaskPath $taskPath -TaskName $taskName -ErrorAction Stop',
    '  foreach ($row in $children) {',
    '    $child = Get-Process -Id $row.ProcessId -ErrorAction SilentlyContinue',
    '    if ($null -eq $child) { continue }',
    '    try {',
    // Pin the Windows handle before reading identity, terminating, or waiting.
    // CIM CreationDate has microsecond precision, Win32 FILETIME has 100 ns.
    '      try { [void]$child.Handle } catch { if ($child.HasExited) { continue }; throw }',
    '      $handleStartedTicks = $child.StartTime.ToUniversalTime().Ticks',
    '      if (($handleStartedTicks - ($handleStartedTicks % 10)) -ne $row.CreationDate.ToUniversalTime().Ticks) { continue }',
    '      if (-not $child.HasExited) {',
    '        try { $child.Kill() } catch { if (-not $child.HasExited) { throw } }',
    '      }',
    '      $child.WaitForExit()',
    '    } finally { $child.Dispose() }',
    '  }',
    '}',
    // A confirmed missing task is the intended no-op.
    'exit 0',
  ].join('; ');
}

export function buildSetWindowsScheduledTaskEnabledPowerShellCommand(params: Readonly<{
  qualifiedTaskName: string;
  enabled: boolean;
}>): string {
  const { taskName, taskPath } = splitQualifiedWindowsScheduledTaskName(params.qualifiedTaskName);
  const command = params.enabled ? 'Enable-ScheduledTask' : 'Disable-ScheduledTask';
  return [
    '$ErrorActionPreference = "Stop"',
    `$taskPath = ${psQuoted(taskPath)}`,
    `$taskName = ${psQuoted(taskName)}`,
    queryWindowsScheduledTaskIfPresent(),
    `if ($null -ne $task) { ${command} -TaskPath $taskPath -TaskName $taskName -ErrorAction Stop | Out-Null }`,
    'exit 0',
  ].join('; ');
}

export function buildRemoveWindowsScheduledTaskIfPresentPowerShellCommand(params: Readonly<{
  qualifiedTaskName: string;
}>): string {
  const { taskName, taskPath } = splitQualifiedWindowsScheduledTaskName(params.qualifiedTaskName);
  return [
    '$ErrorActionPreference = "Stop"',
    `$taskPath = ${psQuoted(taskPath)}`,
    `$taskName = ${psQuoted(taskName)}`,
    queryWindowsScheduledTaskIfPresent(),
    'if ($null -ne $task) {',
    '  Unregister-ScheduledTask -TaskPath $taskPath -TaskName $taskName -Confirm:$false -ErrorAction Stop',
    '}',
    'exit 0',
  ].join('; ');
}

/**
 * List the tasks in one Task Scheduler folder as invariant JSON (`["\\Happier\\task", ...]`).
 *
 * `schtasks /Query` without `/TN` enumerates every task on the machine, which can exceed the
 * schtasks timeout on hosts with many tasks; with `/TN <folder>` a missing folder is only a
 * localized error message. The scheduler API reports a missing folder as FileNotFoundException.
 */
export function buildListWindowsScheduledTaskFolderPowerShellCommand(params: Readonly<{
  taskFolder: string;
}>): string {
  const folderPath = `\\${String(params.taskFolder ?? '').split(/[\\/]+/u).filter(Boolean).join('\\')}`;
  return [
    '$ErrorActionPreference = "Stop"',
    '$scheduler = New-Object -ComObject Schedule.Service',
    '$scheduler.Connect()',
    `try { $folder = $scheduler.GetFolder(${psQuoted(folderPath)}) } catch [System.IO.FileNotFoundException] { "[]"; exit 0 }`,
    // TASK_ENUM_HIDDEN=1 so hidden tasks are listed too.
    'ConvertTo-Json -Compress -InputObject @(@($folder.GetTasks(1)) | ForEach-Object { [string]$_.Path })',
  ].join('; ');
}

export function parseWindowsScheduledTaskFolderPowerShellJson(text: string): readonly string[] | null {
  const trimmed = String(text ?? '').trim();
  // Missing and empty folders both produce explicit []; blank output cannot establish absence.
  if (!trimmed) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!Array.isArray(parsed) || !parsed.every((value) => typeof value === 'string')) return null;
    return parsed;
  } catch {
    return null;
  }
}

export type WindowsScheduledTaskStatusSnapshot = Readonly<{
  exists: boolean;
  enabled: boolean;
  active: boolean;
  stateLabel: string;
  stateValue: number | null;
  lastRunTime: string;
  lastTaskResult: number | null;
  taskToRun: string;
  autostart?: boolean | null;
}>;

export function buildReadWindowsScheduledTaskStatusPowerShellCommand(params: Readonly<{
  taskPath?: string;
  includeAutostart?: boolean;
}> & ({ taskName: string } | { taskNames: readonly string[] })): string {
  const taskPath = String(params.taskPath ?? '\\Happier\\').trim() || '\\Happier\\';
  const singleTask = 'taskName' in params;
  return [
    '$ErrorActionPreference = "Stop"',
    `$taskPath = ${psQuoted(taskPath)}`,
    ...(singleTask
      ? [`$taskName = ${psQuoted(String(params.taskName ?? '').trim())}`, '$taskNames = @($taskName)']
      : [`$taskNames = @(${params.taskNames.map((name) => psQuoted(name.trim())).join(', ')})`]),
    '$batchResults = foreach ($taskName in $taskNames) {',
    'try {',
    queryWindowsScheduledTaskIfPresent(),
    'if ($null -eq $task) {',
    '  $taskStatus = [pscustomobject]@{ exists = $false; enabled = $false; active = $false; stateLabel = "not_installed"; stateValue = $null; lastRunTime = ""; lastTaskResult = $null; taskToRun = "" }',
    '} else {',
    '$taskInfo = Get-ScheduledTaskInfo -TaskPath $taskPath -TaskName $taskName -ErrorAction Stop',
    '$stateLabel = if ($null -ne $task.State) { $task.State.ToString() } elseif ($null -ne $taskInfo.State) { $taskInfo.State.ToString() } else { "" }',
    '$stateValue = if ($null -ne $task.State) { [int]$task.State } elseif ($null -ne $taskInfo.State) { [int]$taskInfo.State } else { $null }',
    '$enabled = if ($null -ne $task.Settings) { [bool]$task.Settings.Enabled } else { $false }',
    '$active = $stateValue -eq 4',
    '$lastRunTime = if ($null -ne $taskInfo.LastRunTime) { $taskInfo.LastRunTime.ToString("o") } else { "" }',
    '$lastTaskResult = if ($null -ne $taskInfo.LastTaskResult) { [int64]$taskInfo.LastTaskResult } else { $null }',
    '$taskToRun = (@($task.Actions | ForEach-Object { $execute = if ($null -ne $_.Execute) { $_.Execute.ToString() } else { "" }; $arguments = if ($null -ne $_.Arguments) { $_.Arguments.ToString() } else { "" }; if ($execute.Trim()) { ($execute + " " + $arguments).Trim() } else { $_.ToString() } }) -join "; ")',
    ...(params.includeAutostart ? ['$autostart = @($task.Triggers | Where-Object { $_.Enabled -ne $false -and $_.CimClass.CimClassName -in @("MSFT_TaskLogonTrigger", "MSFT_TaskBootTrigger") }).Count -gt 0'] : []),
    `$taskStatus = [pscustomobject]@{ exists = $true; enabled = $enabled; active = $active; stateLabel = $stateLabel; stateValue = $stateValue; lastRunTime = $lastRunTime; lastTaskResult = $lastTaskResult; taskToRun = $taskToRun${params.includeAutostart ? '; autostart = $autostart' : ''} }`,
    '}',
    '[pscustomobject]@{ taskName = $taskName; status = $taskStatus }',
    '} catch {',
    singleTask ? 'throw' : '[pscustomobject]@{ taskName = $taskName; error = $_.Exception.Message }',
    '}',
    '}',
    singleTask ? '$batchResults.status | ConvertTo-Json -Compress' : 'ConvertTo-Json -Compress -Depth 4 -InputObject @($batchResults)',
  ].join('; ');
}

function parseWindowsScheduledTaskStatus(value: unknown): WindowsScheduledTaskStatusSnapshot | null {
  if (typeof value !== 'object' || value === null || !('exists' in value) || typeof value.exists !== 'boolean') return null;
  const parsed = value as {
    enabled?: unknown;
    active?: unknown;
    stateLabel?: unknown;
    stateValue?: unknown;
    lastRunTime?: unknown;
    lastTaskResult?: unknown;
    taskToRun?: unknown;
    autostart?: unknown;
  };
  const stateValue = typeof parsed.stateValue === 'number' && Number.isInteger(parsed.stateValue)
    ? parsed.stateValue
    : null;
  const lastTaskResult = typeof parsed.lastTaskResult === 'number' && Number.isInteger(parsed.lastTaskResult)
    ? parsed.lastTaskResult
    : null;
  return {
    exists: value.exists,
    enabled: parsed.enabled === true,
    active: parsed.active === true || stateValue === 4,
    stateLabel: typeof parsed.stateLabel === 'string' ? parsed.stateLabel.trim() : '',
    stateValue,
    lastRunTime: typeof parsed.lastRunTime === 'string' ? parsed.lastRunTime.trim() : '',
    lastTaskResult,
    taskToRun: typeof parsed.taskToRun === 'string' ? parsed.taskToRun.trim() : '',
    ...('autostart' in parsed ? { autostart: typeof parsed.autostart === 'boolean' ? parsed.autostart : null } : {}),
  };
}

export function parseWindowsScheduledTaskStatusPowerShellJson(text: string): WindowsScheduledTaskStatusSnapshot | null {
  try {
    return parseWindowsScheduledTaskStatus(JSON.parse(text));
  } catch {
    return null;
  }
}

export type WindowsScheduledTaskStatusResult =
  | Readonly<{ status: WindowsScheduledTaskStatusSnapshot }>
  | Readonly<{ error: string }>;

export function parseWindowsScheduledTaskStatusesPowerShellJson(text: string): ReadonlyMap<string, WindowsScheduledTaskStatusResult> {
  const results = new Map<string, WindowsScheduledTaskStatusResult>();
  let rows: unknown;
  try {
    rows = JSON.parse(text);
  } catch {
    return results;
  }
  if (!Array.isArray(rows)) return results;
  for (const row of rows as unknown[]) {
    if (typeof row !== 'object' || row === null || !('taskName' in row) || typeof row.taskName !== 'string') continue;
    if ('error' in row && typeof row.error === 'string') {
      results.set(row.taskName, { error: row.error });
    } else if ('status' in row) {
      const status = parseWindowsScheduledTaskStatus(row.status);
      if (status) results.set(row.taskName, { status });
    }
  }
  return results;
}

export function buildWindowsScheduledTaskPowerShellAction(params: Readonly<{
  definitionPath: string;
}>): string {
  const definitionPath = String(params.definitionPath ?? '').trim();
  if (!definitionPath) throw new Error('definitionPath is required for Windows scheduled task action');
  return `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "${definitionPath}"`;
}

function quoteWindowsCommandLineArgument(value: string): string {
  const source = String(value ?? '');
  return `"${source.replace(/(\\*)"/gu, '$1$1\\"').replace(/(\\+)$/gu, '$1$1')}"`;
}

type WindowsScheduledTaskWrapperParams = Readonly<{
  workingDirectory?: string;
  programArgs?: readonly string[];
  env?: Record<string, string>;
  stdoutPath?: string;
  stderrPath?: string;
}>;

/** Windows PowerShell 5.1 needs a BOM to read non-ASCII UTF-8 literals. */
export function formatWindowsPowerShellScriptFile(body: string): string {
  return '\uFEFF' + body;
}

export function renderWindowsScheduledTaskWrapperPs1(params: WindowsScheduledTaskWrapperParams): string {
  return formatWindowsPowerShellScriptFile(renderWindowsScheduledTaskWrapperPs1Body(params));
}

export function renderWindowsScheduledTaskWrapperPs1Body(params: WindowsScheduledTaskWrapperParams): string {
  const wd = String(params.workingDirectory ?? '').trim();
  const args = Array.isArray(params.programArgs) ? params.programArgs.map((a) => String(a ?? '')).filter(Boolean) : [];
  const out = String(params.stdoutPath ?? '').trim();
  const err = String(params.stderrPath ?? '').trim();

  const envLines = Object.entries(params.env ?? {})
    .filter(([k]) => String(k ?? '').trim())
    .map(([k, v]) => `$env:${String(k).trim()} = ${psQuoted(String(v ?? ''))}`)
    .join('\n');

  const cmd = args.length ? `& ${args.map(psQuoted).join(' ')}` : '';
  const redirect = out && out === err
    ? `*>> ${psQuoted(out)}`
    : [
        out ? `1>> ${psQuoted(out)}` : '',
        err ? `2>> ${psQuoted(err)}` : '',
      ].filter(Boolean).join(' ');
  const body = [
    wd ? `Set-Location -LiteralPath ${psQuoted(wd)}` : '',
    envLines,
    cmd ? '$LASTEXITCODE = 1' : '',
    cmd ? '$ErrorActionPreference = "Continue"' : '',
    cmd ? `${cmd}${redirect ? ` ${redirect}` : ''}` : '',
    cmd ? '$exitCode = $LASTEXITCODE' : '',
    cmd ? 'exit $exitCode' : '',
  ].filter(Boolean);
  const diagnosticPath = err || out;

  return [
    '$ErrorActionPreference = "Stop"',
    'try {',
    ...body.map((line) => line.split('\n').map((part) => `  ${part}`).join('\n')),
    '} catch {',
    diagnosticPath
      ? `  ($_ | Out-String) | Add-Content -LiteralPath ${psQuoted(diagnosticPath)}`
      : '  Write-Error ($_ | Out-String)',
    '  exit 1',
    '}',
    '',
  ]
    .join('\n');
}
/**
 * Apply the Task Scheduler settings a long-running background process needs.
 *
 * systemd gets `Restart=` and launchd gets `KeepAlive`; a scheduled task created
 * with `schtasks /Create` gets none of that, so a Happier daemon or relay that
 * exits on Windows stays dead until the next logon or boot. These settings close
 * that gap and three neighbouring Task Scheduler defaults that are wrong for a
 * service:
 *
 * - tasks are stopped after three days (`ExecutionTimeLimit`);
 * - tasks refuse to start on battery and are stopped when the machine unplugs;
 * - a trigger missed while the machine was off never fires.
 */
export function buildApplyWindowsScheduledTaskServicePolicyPowerShellCommand(params: Readonly<{
  qualifiedTaskName: string;
  /** `no` keeps the hardening but does not restart a failed run. */
  restartPolicy: 'always' | 'on-failure' | 'no';
  restartIntervalMinutes?: number;
  restartCount?: number;
  /** No missed-start catch-up for an on-demand task. */
  catchUpMissedStart?: boolean;
}>): string {
  const { taskName, taskPath } = splitQualifiedWindowsScheduledTaskName(params.qualifiedTaskName);
  const restartIntervalMinutes = Number.isFinite(params.restartIntervalMinutes)
    ? Math.max(1, Math.trunc(Number(params.restartIntervalMinutes)))
    : 1;
  const restartCount = Number.isFinite(params.restartCount)
    ? Math.max(1, Math.trunc(Number(params.restartCount)))
    : 3;

  // Task Scheduler only models restart-on-failure, so `always` and `on-failure`
  // resolve to the same settings. `no` opts out of restarting only.
  const restartArgs = params.restartPolicy === 'no'
    ? []
    : [
      `-RestartCount ${restartCount}`,
      `-RestartInterval (New-TimeSpan -Minutes ${restartIntervalMinutes})`,
    ];

  const settingsArgs = [
    ...restartArgs,
    // Zero means "no limit" — without it the task is killed after three days.
    '-ExecutionTimeLimit (New-TimeSpan -Seconds 0)',
    '-AllowStartIfOnBatteries',
    '-DontStopIfGoingOnBatteries',
    ...(params.catchUpMissedStart === false ? [] : ['-StartWhenAvailable']),
    '-MultipleInstances IgnoreNew',
  ].join(' ');

  return [
    '$ErrorActionPreference = "Stop"',
    `$taskPath = ${psQuoted(taskPath)}`,
    `$taskName = ${psQuoted(taskName)}`,
    `$settings = New-ScheduledTaskSettingsSet ${settingsArgs}`,
    'Set-ScheduledTask -TaskPath $taskPath -TaskName $taskName -Settings $settings | Out-Null',
  ].join('; ');
}

export type WindowsScheduledTaskDefinition = Readonly<{
  wrapperPath: string;
  actionKind: 'native-launcher' | 'legacy-powershell';
  launcherPath?: string;
  /** Registered arguments of a native-launcher action, compared exactly against the expected action. */
  launcherArguments?: string;
  /** XML observes the full action set; LIST does not expose its shape. */
  hasSingleExecAction?: boolean;
}>;

function decodeWindowsTaskXmlText(value: string): string {
  return String(value ?? '')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', '\'')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
}

function parseWindowsScheduledTaskDefinitionFromAction(executable: string, argumentsText: string): WindowsScheduledTaskDefinition | null {
  const argumentsValue = String(argumentsText ?? '').trim();
  const nativeQuoted = /--wrapper\s+"([^"]+\.ps1)"/iu.exec(argumentsValue);
  const nativeBare = /--wrapper\s+([^\s]+\.ps1)/iu.exec(argumentsValue);
  const nativeWrapperPath = nativeQuoted?.[1]?.trim() || nativeBare?.[1]?.trim() || null;
  if (nativeWrapperPath) {
    return {
      wrapperPath: nativeWrapperPath,
      actionKind: 'native-launcher',
      launcherPath: String(executable ?? '').trim().replace(/^"|"$/gu, ''),
      launcherArguments: argumentsValue,
    };
  }

  const legacyQuoted = /-File\s+"([^"]+\.ps1)"/iu.exec(argumentsValue);
  const legacyBare = /-File\s+([^\s]+\.ps1)/iu.exec(argumentsValue);
  const legacyWrapperPath = legacyQuoted?.[1]?.trim() || legacyBare?.[1]?.trim() || null;
  return legacyWrapperPath
    ? { wrapperPath: legacyWrapperPath, actionKind: 'legacy-powershell' }
    : null;
}

export function parseWindowsScheduledTaskDefinitionFromXml(contents: string): WindowsScheduledTaskDefinition | null {
  const actions = /<Actions\b[^>]*>([\s\S]*?)<\/Actions>/iu.exec(String(contents ?? ''))?.[1];
  const execAction = /<Exec\b[^>]*>([\s\S]*?)<\/Exec>/iu.exec(actions ?? '');
  if (!execAction) return null;
  const executable = decodeWindowsTaskXmlText(
    /<Command>([\s\S]*?)<\/Command>/iu.exec(execAction[1] ?? '')?.[1] ?? '',
  );
  const argumentsMatch = /<Arguments>([\s\S]*?)<\/Arguments>/iu.exec(execAction[1] ?? '');
  if (!argumentsMatch) return null;
  const definition = parseWindowsScheduledTaskDefinitionFromAction(
    executable,
    decodeWindowsTaskXmlText(argumentsMatch[1] ?? ''),
  );
  return definition ? { ...definition, hasSingleExecAction: actions?.trim() === execAction[0] } : null;
}

export function parseWindowsScheduledTaskDefinitionFromTaskToRun(taskToRunText: string): WindowsScheduledTaskDefinition | null {
  const taskToRun = String(taskToRunText ?? '').trim();
  if (!taskToRun) return null;
  // `schtasks /FO LIST /V` reports the action as one localized field among many, so locate the
  // native action by its own shape on its line instead of by field label.
  for (const line of taskToRun.split(/\r?\n/u)) {
    const nativeAction = /("?(?:[A-Za-z]:)?[\\/][^"\r\n]*?happier-service-launcher\.exe"?)\s+(--wrapper\s.*)$/iu.exec(line);
    if (nativeAction) {
      return parseWindowsScheduledTaskDefinitionFromAction(nativeAction[1] ?? '', nativeAction[2] ?? '');
    }
  }
  return parseWindowsScheduledTaskDefinitionFromAction('', taskToRun);
}
