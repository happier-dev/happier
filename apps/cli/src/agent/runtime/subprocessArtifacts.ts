import { chmod, mkdir } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { dirname, join } from 'node:path';
import { finished } from 'node:stream/promises';

import { redactBugReportSensitiveText } from '@happier-dev/protocol/bugs/reports/redaction';

import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import { ensureProtectedLocalStateDirectory } from '@/utils/fs/protectedLocalState';
import { sessionProcessEnvironment } from './lifecycle/hostedSessionScope';

function sanitizePathSegment(value: string): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+/, '')
    .replace(/-+$/, '') || 'unknown';
}

function sanitizeEnvKeySegment(value: string): string {
  return String(value ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+/, '')
    .replace(/_+$/, '') || 'UNKNOWN';
}

function parseEnvBoundedInt(name: string, opts: Readonly<{ min: number; max: number; fallback: number }>): number {
  const raw = sessionProcessEnvironment()[name];
  if (typeof raw !== 'string' || raw.trim().length === 0) return opts.fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return opts.fallback;
  return Math.min(opts.max, Math.max(opts.min, parsed));
}

export type BoundedTextFileAppender = Readonly<{
  path: string;
  append: (text: string) => void;
  close: () => Promise<void>;
}>;

export function resolveSubprocessArtifactsDir(params: Readonly<{
  agentName: string;
  envOverrides?: ReadonlyArray<string>;
}>): string {
  const agentName = sanitizePathSegment(params.agentName);
  const upper = sanitizeEnvKeySegment(params.agentName);

  const perAgentKey = `HAPPIER_${upper}_DEBUG_ARTIFACTS_DIR`;
  const overrideKeys = [perAgentKey, ...(params.envOverrides ?? [])];
  for (const key of overrideKeys) {
    const raw = sessionProcessEnvironment()[key];
    if (typeof raw === 'string' && raw.trim().length > 0) {
      return raw.trim();
    }
  }

  const globalRoot = sessionProcessEnvironment().HAPPIER_DEBUG_ARTIFACTS_DIR;
  if (typeof globalRoot === 'string' && globalRoot.trim().length > 0) {
    return join(globalRoot.trim(), 'subprocess', agentName);
  }

  return join(configuration.happyHomeDir, 'cli', 'logs', 'subprocess', agentName);
}

type TextFileAppenderOptions = Readonly<{
  filePath: string;
  maxBytes: number;
  redactLine?: (line: string) => string;
}>;

export async function createBoundedTextFileAppender(params: TextFileAppenderOptions): Promise<BoundedTextFileAppender> {
  await mkdir(dirname(params.filePath), { recursive: true, mode: 0o700 });
  return openBoundedTextFileAppender(params);
}

function openBoundedTextFileAppender(params: TextFileAppenderOptions): BoundedTextFileAppender {
  const stream = createWriteStream(params.filePath, { flags: 'a', mode: 0o600 });
  const settled = finished(stream, { cleanup: true }).catch(() => {
    // Diagnostic capture is optional.
  });
  let bytesWritten = 0;
  let truncationWritten = false;
  const maxBytes = Math.max(0, Math.floor(params.maxBytes));

  const writeTruncation = () => {
    if (truncationWritten) return;
    truncationWritten = true;
    try {
      stream.write('\n...[truncated]\n');
    } catch {
      // Diagnostic capture is optional.
    }
  };

  const write = (text: string) => {
    if (stream.destroyed || stream.writableEnded) return;
    if (!text) return;

    const buf = Buffer.from(String(text));
    if (maxBytes > 0 && bytesWritten >= maxBytes) {
      writeTruncation();
      return;
    }

    const remaining = maxBytes > 0 ? Math.max(0, maxBytes - bytesWritten) : buf.length;
    const slice = maxBytes > 0 ? buf.subarray(0, remaining) : buf;
    bytesWritten += slice.length;
    try {
      stream.write(slice);
    } catch {
      // ignore
    }
  };

  const closeFile = async () => {
    if (!stream.destroyed && !stream.writableEnded) stream.end();
    await settled;
  };

  const { redactLine } = params;
  if (!redactLine) return { path: params.filePath, append: write, close: closeFile };

  let pendingLine: string | null = '';
  const flushLine = (ending: string) => {
    if (pendingLine === null) {
      // A line longer than the artifact budget cannot be safely written in pieces.
      writeTruncation();
    } else {
      const cr = ending && pendingLine.endsWith('\r') ? '\r' : '';
      const line = cr ? pendingLine.slice(0, -1) : pendingLine;
      write(redactLine(line) + cr + ending);
    }
    pendingLine = '';
  };

  const append = (text: string) => {
    if (stream.destroyed || stream.writableEnded) return;
    let start = 0;
    while (start < text.length) {
      if (maxBytes > 0 && bytesWritten >= maxBytes) {
        writeTruncation();
        return;
      }
      const newline = text.indexOf('\n', start);
      const end = newline === -1 ? text.length : newline;
      if (pendingLine !== null) {
        pendingLine = maxBytes > 0 && pendingLine.length + end - start > maxBytes
          ? null
          : pendingLine + text.slice(start, end);
      }
      if (newline === -1) break;
      flushLine('\n');
      start = end + 1;
    }
  };

  const close = async () => {
    if (!stream.destroyed && !stream.writableEnded && pendingLine !== '') flushLine('');
    await closeFile();
  };

  return { path: params.filePath, append, close };
}

type OpenSubprocessStderrAppender = (pid: number | null) => BoundedTextFileAppender;

// Prepare the directory before spawning so opening the log never yields while stderr is flowing.
export async function prepareSubprocessStderrAppender(params: Readonly<{
  agentName: string;
  label: string;
  envOverrides?: ReadonlyArray<string>;
}>): Promise<OpenSubprocessStderrAppender | null> {
  const enabledRaw = sessionProcessEnvironment().HAPPIER_SUBPROCESS_ARTIFACTS_ENABLED;
  if (typeof enabledRaw === 'string' && ['0', 'false', 'no'].includes(enabledRaw.trim().toLowerCase())) {
    return null;
  }

  const maxBytes = parseEnvBoundedInt('HAPPIER_SUBPROCESS_STDERR_MAX_BYTES', { min: 0, max: 10_000_000, fallback: 1_000_000 });
  if (maxBytes === 0) return null;
  try {
    const dir = resolveSubprocessArtifactsDir({ agentName: params.agentName, envOverrides: params.envOverrides });
    if (dir === join(configuration.happyHomeDir, 'cli', 'logs', 'subprocess', sanitizePathSegment(params.agentName))) {
      const cliRoot = join(configuration.happyHomeDir, 'cli');
      await mkdir(cliRoot, { recursive: true, mode: 0o711 });
      if (process.platform !== 'win32') await chmod(cliRoot, 0o711);
      await ensureProtectedLocalStateDirectory(join(cliRoot, 'logs'), { authority: 'owned' });
    }
    await mkdir(dir, { recursive: true, mode: 0o700 });
    return pid => {
      const pidSuffix = typeof pid === 'number' && Number.isFinite(pid) ? `-pid-${pid}` : '';
      const filePath = join(dir, `${sanitizePathSegment(params.label)}-stderr-${Date.now()}${pidSuffix}.log`);
      return openBoundedTextFileAppender({ filePath, maxBytes, redactLine: redactBugReportSensitiveText });
    };
  } catch (error) {
    logger.debug('[subprocessArtifacts] Failed to create stderr appender (non-fatal)', error);
    return null;
  }
}

export async function createSubprocessStderrAppender(params: Readonly<{
  agentName: string;
  pid: number | null;
  label: string;
  envOverrides?: ReadonlyArray<string>;
}>): Promise<BoundedTextFileAppender | null> {
  try {
    const openAppender = await prepareSubprocessStderrAppender(params);
    return openAppender?.(params.pid) ?? null;
  } catch (error) {
    logger.debug('[subprocessArtifacts] Failed to create stderr appender (non-fatal)', error);
    return null;
  }
}
