export const HAPPIER_CRITICAL_SLICE_NAME = 'happier-critical.slice';
export const HAPPIER_CRITICAL_SLICE_MEMORY_LOW_BYTES = 4 * 1024 * 1024 * 1024;

export function buildSystemdUserRuntimePropertiesArgs(unit: string, properties: readonly string[]): string[] {
  return ['--user', 'set-property', '--runtime', unit, ...properties];
}

function escapeSystemdEnvValue(value: string): string {
  const s = String(value ?? '');
  if (/^[A-Za-z0-9_./:@%+-]+$/.test(s)) return s.includes('%') ? s.replaceAll('%', '%%') : s;
  const escaped = s
    .replaceAll('\\', '\\\\')
    .replaceAll('%', '%%')
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n')
    .replaceAll('\n', '\\n')
    .replaceAll('"', '\\"');
  return `"${escaped}"`;
}

/** `EnvironmentFile=` contents. Unlike `Environment=`, `%` is literal and `$` needs an escape. */
export function renderSystemdEnvironmentFile(env: Readonly<Record<string, string>>): string {
  return Object.entries(env).map(([key, value]) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error(`Invalid systemd environment variable name: ${key}`);
    return `${key}="${String(value ?? '').replace(/[\\"$`]/g, '\\$&')}"\n`;
  }).join('');
}

function assertSingleLineSystemdField(fieldName: string, value: string): string {
  const s = String(value ?? '');
  if (s.includes('\n') || s.includes('\r')) {
    throw new Error(`${fieldName} must not contain newlines`);
  }
  return s;
}

function escapeSystemdExecArg(value: string, isExecutable: boolean): string {
  // systemd resolves the executable path before applying environment substitution to the arguments.
  const s = isExecutable ? value : value.replaceAll('$', () => '$$');
  if (/^[A-Za-z0-9_./:@%+=-]+$/.test(s)) return s.includes('%') ? s.replaceAll('%', '%%') : s;
  const escaped = s
    .replaceAll('\\', '\\\\')
    .replaceAll('%', '%%')
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n')
    .replaceAll('\n', '\\n')
    .replaceAll('"', '\\"');
  return `"${escaped}"`;
}

function systemdEnvLines(env: Record<string, string> | undefined): string[] {
  const entries = Object.entries(env ?? {}).filter(([k]) => String(k ?? '').trim());
  const envKeyPattern = /^[A-Za-z_][A-Za-z0-9_]*$/;
  const lines: string[] = [];
  for (const [kRaw, vRaw] of entries) {
    const k = String(kRaw ?? '').trim();
    if (!k) continue;
    if (!envKeyPattern.test(k)) {
      throw new Error(`Invalid systemd environment variable name: ${k}`);
    }
    lines.push(`Environment=${k}=${escapeSystemdEnvValue(String(vRaw ?? ''))}`);
  }
  return lines;
}

export function renderSystemdServiceUnit(params: Readonly<{
  description: string;
  execStart: string | readonly string[];
  workingDirectory?: string;
  env?: Record<string, string>;
  environmentFile?: string;
  restart?: string;
  killMode?: 'control-group' | 'mixed' | 'process' | 'none';
  slice?: string;
  managedOomPreference?: 'none' | 'avoid' | 'omit';
  runAsUser?: string;
  umask?: string;
  stdoutPath?: string;
  stderrPath?: string;
  wantedBy?: string;
}>): string {
  const desc = assertSingleLineSystemdField(
    'description',
    String(params.description ?? '').trim() || 'Happier Service',
  );
  const restartPolicy = assertSingleLineSystemdField(
    'restart',
    String(params.restart ?? '').trim() || 'always',
  );
  const killMode = assertSingleLineSystemdField(
    'killMode',
    String(params.killMode ?? '').trim(),
  );
  const slice = assertSingleLineSystemdField('slice', String(params.slice ?? '').trim());
  const managedOomPreference = assertSingleLineSystemdField(
    'managedOomPreference',
    String(params.managedOomPreference ?? '').trim(),
  );
  const workDir = assertSingleLineSystemdField('workingDirectory', String(params.workingDirectory ?? '').trim());
  const out = assertSingleLineSystemdField('stdoutPath', String(params.stdoutPath ?? '').trim());
  const err = assertSingleLineSystemdField('stderrPath', String(params.stderrPath ?? '').trim());
  const runAsUser = assertSingleLineSystemdField('runAsUser', String(params.runAsUser ?? '').trim());
  const umask = assertSingleLineSystemdField('umask', String(params.umask ?? '').trim());
  if (umask && !/^[0-7]{4}$/.test(umask)) throw new Error('umask must contain four octal digits');

  const execStart = Array.isArray(params.execStart)
    ? params.execStart.map((a, index) => escapeSystemdExecArg(String(a ?? ''), index === 0)).join(' ')
    : assertSingleLineSystemdField('execStart', String(params.execStart ?? '').trim());
  if (!execStart) {
    throw new Error('execStart is required');
  }

  const environmentFile = assertSingleLineSystemdField('environmentFile', String(params.environmentFile ?? '').trim());
  const envLines = [
    ...systemdEnvLines(params.env),
    ...(environmentFile ? [`EnvironmentFile=${environmentFile.replaceAll('%', '%%')}`] : []),
  ];
  const workDirLine = workDir ? `WorkingDirectory=${workDir}\n` : '';
  const userLine = runAsUser ? `User=${runAsUser}\n` : '';
  const umaskLine = umask ? `UMask=${umask}\n` : '';
  const killModeLine = killMode ? `KillMode=${killMode}\n` : '';
  const sliceLine = slice ? `Slice=${slice}\n` : '';
  const managedOomPreferenceLine =
    managedOomPreference && managedOomPreference !== 'none'
      ? `ManagedOOMPreference=${managedOomPreference}\n`
      : '';
  const outLine = out ? `StandardOutput=append:${out}\n` : '';
  const errLine = err ? `StandardError=append:${err}\n` : '';
  const wantedBy = assertSingleLineSystemdField(
    'wantedBy',
    String(params.wantedBy ?? '').trim() || 'default.target',
  );

  const envBlock = envLines.length ? `\n${envLines.join('\n')}\n` : '\n';

  return `[Unit]
Description=${desc}
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
${workDirLine}${userLine}${umaskLine}${killModeLine}${sliceLine}${managedOomPreferenceLine}${envBlock}ExecStart=${execStart}
Restart=${restartPolicy}
RestartSec=2
${outLine}${errLine}[Install]
WantedBy=${wantedBy}
`;
}
