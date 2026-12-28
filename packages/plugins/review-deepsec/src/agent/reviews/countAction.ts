import { isAbsolute } from 'node:path';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';

import { normalizeSafeOutputPath, record } from './exportOutput.js';
import { countDeepSecAuditCandidates } from './run.js';
import { readDeepSecAgentCli, resolveAgentCliReadiness } from './modelAccess.js';
import { createDeepSecTempFiles } from './tempFiles.js';

export const DEEPSEC_COUNT_ACTION = 'count';

export async function countDeepSecAudit(input: unknown, context: PluginInvocationContext) {
  const { cwd, options, reviewer } = record(input) ?? {};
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
  const model = record(reviewer);
  const changedOnly = auditOptions?.changedOnly === true;
  const selected = model?.agentId ?? auditOptions?.agentCli;
  const configuredAgentCli = readDeepSecAgentCli(selected);
  // The estimate receives the bundled runner ID from the launcher. Without an
  // explicit runner, use the audit's normal machine readiness selection.
  const requesterAccountId = context.requesterAccount?.accountId;
  const runner = changedOnly && requesterAccountId
    ? (configuredAgentCli === 'claude' || configuredAgentCli === 'codex' ? configuredAgentCli
      : await resolveAgentCliReadiness({ context, configuredAgentCli, cwd, signal: context.signal }))
    : null;
  const count = await countDeepSecAuditCandidates({
    cwd,
    folder: normalizedFolder ?? undefined,
    changedOnly,
    requesterAccountId,
    agentCli: runner === 'both' ? 'codex' : runner ?? undefined,
    model: typeof model?.modelId === 'string' ? model.modelId : undefined,
    auditStorage: changedOnly && context.services.availability('fs').status === 'available' ? context.services.fs : undefined,
    preferredExecutablePath: typeof preferredPath === 'string' ? preferredPath : undefined,
    exec: context.services.exec,
    tempFiles: await createDeepSecTempFiles(),
    signal: context.signal,
  });
  return { count, unit: 'files' as const };
}
