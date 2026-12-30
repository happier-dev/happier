import { buildServicePath } from './path.js';

export function buildLaunchdPath(params: Readonly<{ execPath?: string; basePath?: string }> = {}): string {
  return buildServicePath({ ...params, platform: 'darwin' });
}

export function resolveLaunchdServiceDomain(scope: 'user' | 'system', uid: number | null): string | null {
  return scope === 'system' ? 'system' : uid !== null ? `gui/${uid}` : null;
}

function xmlEscape(s: string): string {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export function buildLaunchdPlistXml(params: Readonly<{
  label: string;
  programArgs: readonly string[];
  env?: Record<string, string>;
  stdoutPath: string;
  stderrPath: string;
  workingDirectory?: string;
  abandonProcessGroup?: boolean;
  runAtLoad?: boolean;
  keepAliveOnFailure?: boolean;
  /** macOS Login Items attributes the job to these app bundles. */
  associatedBundleIdentifiers?: readonly string[];
  startIntervalSec?: number;
  startCalendarInterval?: Readonly<{ hour: number; minute: number }>;
}>): string {
  const label = String(params.label ?? '').trim();
  if (!label) throw new Error('label is required');

  const programArgs = Array.isArray(params.programArgs)
    ? params.programArgs.map((a) => String(a ?? '')).filter(Boolean)
    : [];
  if (programArgs.length === 0) throw new Error('programArgs is required');

  const envEntries = Object.entries(params.env ?? {}).filter(([k]) => String(k).trim());
  const programArgsXml = programArgs.map((a) => `      <string>${xmlEscape(a)}</string>`).join('\n');
  const envXml = envEntries
    .map(([k, v]) => `      <key>${xmlEscape(k)}</key>\n      <string>${xmlEscape(String(v ?? ''))}</string>`)
    .join('\n');

  const stdoutPath = String(params.stdoutPath ?? '').trim();
  const stderrPath = String(params.stderrPath ?? '').trim();
  const workingDirectory = String(params.workingDirectory ?? '').trim();

  const workingDirXml = workingDirectory
    ? `\n    <key>WorkingDirectory</key>\n    <string>${xmlEscape(workingDirectory)}</string>\n`
    : '\n';
  const abandonProcessGroupXml = params.abandonProcessGroup === true
    ? `\n    <key>AbandonProcessGroup</key>\n    <true/>\n`
    : '';

  const keepAlive = params.keepAliveOnFailure === false
    ? ''
    : (
        `\n    <key>KeepAlive</key>\n` +
        `    <dict>\n` +
        `      <key>SuccessfulExit</key>\n` +
        `      <false/>\n` +
        `    </dict>\n`
      );

  const intervalRaw = Number(params.startIntervalSec);
  const bundleIds = (params.associatedBundleIdentifiers ?? []).map((id) => id.trim()).filter(Boolean);
  const associatedBundleIdentifiersXml = bundleIds.length > 0
    ? `\n    <key>AssociatedBundleIdentifiers</key>\n    <array>\n${bundleIds.map((id) => `      <string>${xmlEscape(id)}</string>`).join('\n')}\n    </array>\n`
    : '';
  const interval = Number.isFinite(intervalRaw) && intervalRaw > 0 ? Math.floor(intervalRaw) : 0;
  const startInterval = interval
    ? `\n    <key>StartInterval</key>\n    <integer>${interval}</integer>\n`
    : '';

  const calendar = params.startCalendarInterval;
  const calHourRaw = Number(calendar?.hour);
  const calMinuteRaw = Number(calendar?.minute);
  const calHour = Number.isFinite(calHourRaw) ? Math.floor(calHourRaw) : NaN;
  const calMinute = Number.isFinite(calMinuteRaw) ? Math.floor(calMinuteRaw) : NaN;
  const hasCalendar = Number.isFinite(calHour)
    && Number.isFinite(calMinute)
    && calHour >= 0
    && calHour <= 23
    && calMinute >= 0
    && calMinute <= 59;
  const startCalendarInterval = hasCalendar
    ? (
        `\n    <key>StartCalendarInterval</key>\n` +
        `    <dict>\n` +
        `      <key>Hour</key>\n` +
        `      <integer>${calHour}</integer>\n` +
        `      <key>Minute</key>\n` +
        `      <integer>${calMinute}</integer>\n` +
        `    </dict>\n`
      )
    : '';

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key>
    <string>${xmlEscape(label)}</string>

    <key>ProgramArguments</key>
    <array>
${programArgsXml}
    </array>

    <key>RunAtLoad</key>
    ${params.runAtLoad === false ? '<false/>' : '<true/>'}
${associatedBundleIdentifiersXml}${keepAlive}
${startCalendarInterval || startInterval}
${abandonProcessGroupXml}
${workingDirXml}    <key>StandardOutPath</key>
    <string>${xmlEscape(stdoutPath)}</string>
    <key>StandardErrorPath</key>
    <string>${xmlEscape(stderrPath)}</string>

    <key>EnvironmentVariables</key>
    <dict>
${envXml}
    </dict>
  </dict>
</plist>
`;
}
