import { isAbsolute } from 'node:path';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';

import { normalizeSafeOutputPath, record } from './exportOutput.js';
import { countDeepSecAuditCandidates } from './run.js';
import { createDeepSecTempFiles } from './tempFiles.js';

export const DEEPSEC_COUNT_ACTION = 'count';

export async function countDeepSecAudit(input: unknown, context: PluginInvocationContext) {
  const { cwd, options } = record(input) ?? {};
  if (typeof cwd !== 'string' || !isAbsolute(cwd)) {
    throw new PluginError({ code: 'deepsec_invalid_scan_root', message: 'Choose a repository folder to count files.' });
  }
  const auditOptions = record(options);
  const folder = auditOptions?.folder;
  const preferredPath = auditOptions?.preferredExecutablePath ?? auditOptions?.executablePath;
  const normalizedFolder = typeof folder === 'string' ? normalizeSafeOutputPath(folder) : undefined;
  if (folder !== undefined && !normalizedFolder) {
    throw new PluginError({ code: 'deepsec_invalid_scan_folder', message: 'DeepSec requires a folder path relative to the repository.' });
  }
  context.signal.throwIfAborted();
  const count = await countDeepSecAuditCandidates({
    cwd,
    folder: normalizedFolder ?? undefined,
    preferredExecutablePath: typeof preferredPath === 'string' ? preferredPath : undefined,
    exec: context.services.exec,
    tempFiles: await createDeepSecTempFiles(),
    signal: context.signal,
  });
  return { count, unit: 'files' as const };
}
