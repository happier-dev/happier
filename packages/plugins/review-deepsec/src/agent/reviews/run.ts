import type {
  ExecService,
  PluginProcessResult,
  ResolvedSystemTool as PluginResolvedSystemTool,
  SystemToolDiagnostic as PluginSystemToolDiagnostic,
} from '@happier-dev/plugin-sdk/exec';
import { delimiter, basename, dirname, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { PluginError, projectPluginFailureText, type PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import type { AgentExecutionRunOpenRequest, AgentFiniteExecutionRunProgressEvent } from '@happier-dev/plugin-sdk/agents/runtime';

import { buildDeepSecClaudeLauncherSource, findDeepSecBundledClaude } from './claudeLauncher.js';
import { buildDeepSecCommand, DEEPSEC_REVIEW_PROJECT_ID, type DeepSecReviewMode, type DeepSecThinkingLevel } from './command.js';
import { resolveDeepSecExecutable } from './executable.js';
import { checkDeepSecReadiness, type DeepSecReadiness } from './readiness.js';
import type { DeepSecProviderRoute } from '../providerBinding.js';
import type { ParsedDeepSecCommentOutEntry } from './commentOut.js';
import { parseDeepSecExport } from './exportOutput.js';
import { DEEPSEC_SCOPE_FAILED } from './scopePreflight.js';

export type DeepSecTempFileRequest = Readonly<{
  suffix: string;
  contents: string;
}>;

export type DeepSecScopedPathListDiagnostic = Readonly<{
  code: string;
  severity: 'warning' | 'error';
  messageKey: string;
  path?: string;
}>;

export type DeepSecScopedPathListFileInput = Readonly<{
  suffix: string;
  paths: readonly string[];
}>;

export type DeepSecScopedPathListFileResult =
  | Readonly<{ status: 'created'; path: string; paths: readonly string[] }>
  | Readonly<{ status: 'blocked'; diagnostics: readonly DeepSecScopedPathListDiagnostic[] }>;

export type DeepSecTempFiles = Readonly<{
  createTextFile(request: DeepSecTempFileRequest): Promise<string>;
  createScopedPathListFile?(request: DeepSecScopedPathListFileInput): Promise<DeepSecScopedPathListFileResult>;
  readText(path: string): Promise<string>;
  writeText(path: string, contents: string): Promise<void>;
  /** An empty home owned by this Run, removed by `cleanup`. */
  createPrivateHome(): Promise<string>;
  cleanup(): Promise<void>;
}>;

type DeepSecUsageEvent = Extract<AgentFiniteExecutionRunProgressEvent, { kind: 'usage-observed' }>;
type DeepSecUsageUnavailable = 'not_reported' | 'unavailable';

export type DeepSecReviewRunResult = Readonly<{ usageUnavailable?: DeepSecUsageUnavailable }> & (
  | Readonly<{
      status: 'completed';
      result: PluginProcessResult;
      commentOutMarkdown: string;
      exportedEntries?: readonly ParsedDeepSecCommentOutEntry[];
    }>
  | Readonly<{
      status: 'failed';
      diagnostic: PluginDiagnosticData;
      result: PluginProcessResult;
      commentOutMarkdown: string;
      exportedEntries?: readonly ParsedDeepSecCommentOutEntry[];
    }>
  | Readonly<{
      status: 'partial';
      stage: 'process';
      diagnostics: readonly PluginDiagnosticData[];
      result: PluginProcessResult;
      commentOutMarkdown: string;
      exportedEntries?: readonly ParsedDeepSecCommentOutEntry[];
    }>
  | Readonly<{
      status: 'readiness_failed';
      readiness: Extract<DeepSecReadiness, { status: 'missing' }>;
      commentOutMarkdown: '';
    }>
  | Readonly<{
      status: 'selected_scope_failed';
      diagnostics: readonly DeepSecScopedPathListDiagnostic[];
      commentOutMarkdown: '';
    }>);

/** Keep the plugin-root name while the SDK owns the diagnostic shape. */
export type DeepSecRuntimeDiagnostic = PluginDiagnosticData;

export type RunDeepSecReviewParams = Readonly<{
  cwd: string;
  mode: DeepSecReviewMode;
  /** The Role's instructions with the person's own words. */
  instructions?: string;
  /** Workspace-relative paths already admitted by the host filesystem. */
  selectedFiles?: readonly string[];
  preferredExecutablePath?: string | null;
  exec: Pick<ExecService, 'systemTools' | 'run' | 'readEnvironment'>;
  tempFiles: DeepSecTempFiles;
  openReviewWork?: Extract<AgentExecutionRunOpenRequest, { kind: 'create' }>['openReviewWork'];
  environment?: Readonly<Record<string, string>>;
  provider?: DeepSecProviderRoute;
  claudeSubscription?: boolean;
  gateway?: boolean;
  nativeLogin?: boolean;
  model?: string;
  thinkingLevel?: DeepSecThinkingLevel;
  concurrency?: number;
  folder?: string;
  agentCli?: 'claude' | 'codex';
  readiness?: Readonly<{
    toolRuntime?: DeepSecReadiness['toolRuntime'];
    agentCli?: 'claude' | 'codex' | 'both' | null;
  }>;
  signal?: AbortSignal;
  observeUsage?: (event: DeepSecUsageEvent) => void;
  /** Report cleanup separately so it cannot replace the review result. */
  onCleanupFailure?: () => void;
}>;

/** Containment and path identity are already admitted by the host filesystem.
 * Native 2.3.12 splits --files-from on newlines and trims entries, so only
 * representability in that format belongs here. */
function selectedFilesForNativeList(selectedFiles: readonly string[] | undefined): readonly string[] {
  if (!selectedFiles || selectedFiles.length === 0) {
    throw new PluginError({ code: DEEPSEC_SCOPE_FAILED, message: 'selectedFiles must include at least one file path', retryable: false });
  }
  if (selectedFiles.some(filePath => !filePath || filePath !== filePath.trim() || /[\r\n]/.test(filePath))) {
    throw new PluginError({ code: DEEPSEC_SCOPE_FAILED,
      message: 'selectedFiles must be non-empty single-line paths without leading or trailing whitespace', retryable: false });
  }
  return selectedFiles;
}

function commandFailed(result: PluginProcessResult, directFindingReport = false): boolean {
  const observed = result.termination.observed;
  return result.termination.requestedBy.kind !== 'none'
    || observed.kind !== 'exit'
    || (observed.exitCode !== 0 && !(observed.exitCode === 1 && directFindingReport));
}

function readTermination(result: PluginProcessResult): Readonly<{ exitCode: number | null; signal: string | null }> {
  const observed = result.termination.observed;
  if (observed.kind === 'exit') return { exitCode: observed.exitCode, signal: null };
  if (observed.kind === 'signal') return { exitCode: null, signal: observed.signal };
  return { exitCode: null, signal: null };
}

function readMeasuredTokens(value: unknown): number | null {
  // DeepSec's counters also use zero as the default for an unreported value.
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** DeepSec 2.3.16 identifies the completed process in stdout and writes its
 * measurements to that process's run record, including failed batches.
 * Scan and export have no Usage. */
async function readProcessUsage(
  result: PluginProcessResult,
  dataRoot: string,
  readText: DeepSecTempFiles['readText'],
): Promise<DeepSecUsageEvent | DeepSecUsageUnavailable> {
  const stdout = stripVTControlCharacters(new TextDecoder().decode(result.stdout));
  const projectId = /^(?:Direct process|Processing) project ([A-Za-z0-9][A-Za-z0-9._-]{0,63})\r?$/mu.exec(stdout)?.[1];
  const runId = /^Processing complete\. Run: (\d{14}-[a-f0-9]{16})\r?$/mu.exec(stdout)?.[1];
  if (!projectId || !runId) return 'unavailable';

  let record: unknown;
  try { record = JSON.parse(await readText(join(dataRoot, projectId, 'runs', `${runId}.json`))); }
  catch { return 'unavailable'; }
  if (!record || typeof record !== 'object' || !('runId' in record) || record.runId !== runId
    || !('projectId' in record) || record.projectId !== projectId || !('type' in record) || record.type !== 'process'
    || !('phase' in record) || record.phase !== 'done' || !('stats' in record) || !record.stats
    || typeof record.stats !== 'object') return 'unavailable';

  const stats = record.stats;
  const input = readMeasuredTokens('totalInputTokens' in stats ? stats.totalInputTokens : undefined);
  const output = readMeasuredTokens('totalOutputTokens' in stats ? stats.totalOutputTokens : undefined);
  const tokens = input !== null || output !== null
    ? { input, output, reasoning: null, cacheRead: null, cacheWrite: null, total: null }
    : undefined;
  const amount = 'totalCostUsd' in stats ? stats.totalCostUsd : undefined;
  const processor = 'processorConfig' in record ? record.processorConfig : undefined;
  const agentType = processor && typeof processor === 'object' && 'agentType' in processor ? processor.agentType : undefined;
  let cost: DeepSecUsageEvent['cost'];
  if (typeof amount === 'number' && Number.isFinite(amount) && amount > 0) {
    // DeepSec records the Claude SDK backend and its API-equivalent cost. It prices Codex itself.
    if (agentType === 'claude-agent-sdk') {
      cost = { reportedUsd: amount, estimatedUsd: null, currency: 'USD', costSource: 'provider_reported_api_equivalent' };
    } else if (agentType === 'codex') {
      cost = { reportedUsd: null, estimatedUsd: amount, currency: 'USD', costSource: 'pricing_estimate' };
    }
  }
  if (!tokens && !cost) return 'not_reported';

  return {
    kind: 'usage-observed',
    observationId: `deepsec:${runId}`,
    source: 'deepsec-process',
    scope: 'turn_delta',
    ...(tokens ? { tokens } : {}),
    ...(cost ? { cost } : {}),
  };
}

function processFailureDiagnostic(
  result: PluginProcessResult,
  phase: 'scan' | 'process' | 'export',
  severity: 'warning' | 'error' = 'error',
): PluginDiagnosticData {
  if (result.termination.observed.kind === 'failed') return result.termination.observed.diagnostic;
  const termination = readTermination(result);
  const decoder = new TextDecoder();
  const stdout = stripVTControlCharacters(decoder.decode(result.stdout)).trim();
  // DeepSec writes failed batches to stdout while the nested Claude SDK can
  // emit a launcher deprecation to stderr during the same process.
  const batchFailure = phase === 'process' ? /^[ \t]*Batch \d+\/\d+ failed: (.+)$/mu.exec(stdout)?.[1]?.trim() : undefined;
  const reason = batchFailure || decoder.decode(result.stderr).trim() || stdout;
  const message = reason ? `DeepSec ${phase} failed: ${projectPluginFailureText(new Error(reason))}`
    : termination.signal ? `DeepSec ${phase} stopped with signal ${termination.signal}.`
      : `DeepSec ${phase} exited with code ${termination.exitCode}.`;
  return {
    code: 'deepsec_process_failed',
    severity,
    message,
    details: { ...termination, phase, stdoutTruncated: result.stdoutTruncated, stderrTruncated: result.stderrTruncated },
  };
}

function resolveReadinessAgentCli(
  readiness: RunDeepSecReviewParams['readiness'],
): 'claude' | 'codex' | 'both' | null {
  return readiness && 'agentCli' in readiness ? readiness.agentCli ?? null : 'both';
}

function readDiagnosticString(
  diagnostic: PluginSystemToolDiagnostic,
  key: string,
): string | null {
  const value = diagnostic.detail?.[key];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function readDiagnosticNumber(
  diagnostic: PluginSystemToolDiagnostic,
  key: string,
): number | null {
  const value = diagnostic.detail?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function resolveToolRuntimeFromGrant(grant: PluginResolvedSystemTool): DeepSecReadiness['toolRuntime'] {
  const runtimeDiagnostics = (grant.diagnostics ?? []).filter((diagnostic) => (
    diagnostic.code === 'system_tool_runtime_unknown'
    || diagnostic.code === 'system_tool_runtime_node'
  ));
  const nodeDiagnostic = runtimeDiagnostics.find((diagnostic) => diagnostic.code === 'system_tool_runtime_node');
  if (nodeDiagnostic) {
    const version = readDiagnosticString(nodeDiagnostic, 'version');
    const majorVersion = readDiagnosticNumber(nodeDiagnostic, 'majorVersion');
    if (version && majorVersion !== null) {
      return {
        kind: 'node',
        version,
        majorVersion,
        diagnostics: Object.freeze(runtimeDiagnostics),
      };
    }
  }
  return {
    kind: 'unknown',
    diagnostics: Object.freeze(runtimeDiagnostics),
  };
}

function missingScopedPathListDiagnostic(): DeepSecScopedPathListDiagnostic {
  return {
    code: 'scope_unavailable',
    severity: 'error',
    messageKey: 'plugins.fs.scopedPathList.scopeUnavailable',
  };
}

export function usesDeepSecBundledClaude(route: Readonly<{
  provider?: DeepSecProviderRoute;
  claudeSubscription?: boolean;
  gateway?: boolean;
  agentCli?: 'claude' | 'codex' | 'both' | null;
}>): boolean {
  return route.provider?.agent === 'claude' || route.claudeSubscription === true
    || (route.gateway === true && route.agentCli === 'claude');
}

export async function runDeepSecReview(params: RunDeepSecReviewParams): Promise<DeepSecReviewRunResult> {
  try {
    const selectedFiles = params.mode === 'selected_files' || params.mode === 'current_diff'
      ? selectedFilesForNativeList(params.selectedFiles)
      : undefined;

    const grant = await resolveDeepSecExecutable({
      systemTools: params.exec.systemTools,
      cwd: params.cwd,
      preferredExecutablePath: params.preferredExecutablePath,
      signal: params.signal,
    });
    const readiness = checkDeepSecReadiness({
      executablePath: grant.executablePath,
      toolRuntime: params.readiness?.toolRuntime ?? resolveToolRuntimeFromGrant(grant),
      agentCli: resolveReadinessAgentCli(params.readiness),
    });
    if (readiness.status !== 'ready') {
      return {
        status: 'readiness_failed',
        readiness,
        commentOutMarkdown: '',
      };
    }

    let commentOutPath: string | undefined;
    let filesFromPath: string | undefined;
    if (selectedFiles) {
      const selectedFileList = await params.tempFiles.createScopedPathListFile?.({
        suffix: '.files.txt',
        paths: selectedFiles ?? [],
      }) ?? { status: 'blocked' as const, diagnostics: [missingScopedPathListDiagnostic()] };
      if (selectedFileList.status === 'blocked') {
        return {
          status: 'selected_scope_failed',
          diagnostics: selectedFileList.diagnostics,
          commentOutMarkdown: '',
        };
      }
      filesFromPath = selectedFileList.path;
    }
    commentOutPath = await params.tempFiles.createTextFile({
      suffix: '.comments.md',
      contents: '',
    });
    const commandArgs = buildDeepSecCommand({
      mode: params.mode,
      commentOutPath,
      filesFromPath,
      provider: params.provider,
      claudeSubscription: params.claudeSubscription,
      gateway: params.gateway,
      nativeLogin: params.nativeLogin,
      model: params.model,
      thinkingLevel: params.thinkingLevel,
      concurrency: params.concurrency,
      agentCli: params.agentCli,
      rootPath: params.cwd,
    });
    const work = params.mode === 'repository_security_audit' ? await params.openReviewWork?.() : undefined;
    // Direct reviews also write native project data. Keep it with the temporary
    // report, while repository audits can reuse the host's saved work.
    const dataEnvironment = { ...params.environment, DEEPSEC_DATA_ROOT: work?.directory ?? `${commentOutPath}.data` };
    if (params.instructions) await params.tempFiles.writeText(
      join(dataEnvironment.DEEPSEC_DATA_ROOT, DEEPSEC_REVIEW_PROJECT_ID, 'INFO.md'), params.instructions);
    // DeepSec's nested Claude applies user, project and local `env` settings above the process environment
    // it is given, which sent the admitted key to whatever origin a settings file named (probe 12-07, DeepSec
    // 2.3.16). A Provider-bound, subscription or Gateway Claude review starts it through a launcher that adds the
    // route DeepSec passed as a --settings layer, which outranks those files; a Provider-bound review also runs
    // in an empty home. A native-login review keeps the user's own Claude configuration.
    const privateHome = params.provider?.agent === 'claude' ? await params.tempFiles.createPrivateHome() : undefined;
    let environment: Readonly<Record<string, string>> = privateHome ? { ...dataEnvironment, HOME: privateHome, USERPROFILE: privateHome } : dataEnvironment;
    if (usesDeepSecBundledClaude(params)) {
      const bundledClaude = await findDeepSecBundledClaude(grant.executablePath);
      if (!bundledClaude) throw new PluginError({ code: 'deepsec_claude_launcher_unavailable',
        message: 'DeepSec does not bundle a Claude binary Happier can start with the selected route. Reinstall DeepSec or choose another model access route.' });
      const launcherPath = await params.tempFiles.createTextFile({ suffix: '.claude-launcher.mjs',
        contents: buildDeepSecClaudeLauncherSource({ executable: bundledClaude }) });
      environment = { ...environment, CLAUDE_CODE_EXECUTABLE: launcherPath };
      // DeepSec's SDK starts the .mjs launcher as `node launcher.mjs` with the PATH DeepSec forwards. Put the
      // runtime Happier itself runs on first so the launcher never depends on a system Node.
      const inheritedPath = environment.PATH ?? params.exec.readEnvironment?.(['PATH']).PATH;
      if (/^node(?:\.exe)?$/iu.test(basename(process.execPath)) && inheritedPath !== undefined) {
        environment = { ...environment, PATH: `${dirname(process.execPath)}${delimiter}${inheritedPath}` };
      }
    }
    const run = (args: readonly string[]) => params.exec.run({
      executable: grant.executable,
      args,
      cwd: { root: 'workspace', relativePath: '' },
      env: environment,
    }, { signal: params.signal });
    const runProcess = async (args: readonly string[]) => {
      const result = await run(args);
      const usage = await readProcessUsage(result, dataEnvironment.DEEPSEC_DATA_ROOT, params.tempFiles.readText);
      if (typeof usage === 'string') return { result, usageUnavailable: usage };
      params.observeUsage?.(usage);
      return { result };
    };
    if (params.mode === 'repository_security_audit') {
      if (work?.phase !== 'continue') {
        const scanResult = await run(commandArgs);
        if (commandFailed(scanResult)) {
          return { status: 'failed', diagnostic: processFailureDiagnostic(scanResult, 'scan'),
            result: scanResult, commentOutMarkdown: await params.tempFiles.readText(commentOutPath) };
        }
        await work?.markPrepared();
      }
      const { result: processResult, usageUnavailable } = await runProcess(buildDeepSecCommand({
        mode: 'repository_security_audit_process',
        commentOutPath,
        provider: params.provider,
        claudeSubscription: params.claudeSubscription,
        gateway: params.gateway,
        nativeLogin: params.nativeLogin,
        model: params.model,
        thinkingLevel: params.thinkingLevel,
        concurrency: params.concurrency,
        folder: params.folder,
        agentCli: params.agentCli,
        rootPath: params.cwd,
      }));
      // Successful batches are persisted even when another batch fails. The
      // existing export reads those records independently of the process exit.
      const exportPath = `${commentOutPath}.json`;
      const exportResult = await run(buildDeepSecCommand({ mode: 'repository_security_audit_export', exportPath }));
      if (commandFailed(exportResult)) return { status: 'failed', diagnostic: processFailureDiagnostic(exportResult, 'export'),
        result: exportResult, commentOutMarkdown: '', usageUnavailable };
      const exportedEntries = parseDeepSecExport(await params.tempFiles.readText(exportPath));
      if (commandFailed(processResult)) {
        return {
          status: 'partial',
          stage: 'process',
          diagnostics: [processFailureDiagnostic(processResult, 'process', 'warning')],
          result: processResult,
          commentOutMarkdown: '',
          exportedEntries,
          usageUnavailable,
        };
      }
      return { status: 'completed', result: exportResult, commentOutMarkdown: '', exportedEntries, usageUnavailable };
    }
    const { result, usageUnavailable } = await runProcess(commandArgs);
    const commentOutMarkdown = await params.tempFiles.readText(commentOutPath);
    // DeepSec direct mode writes this newly-created report only after agent
    // error/quota checks. Exit 1 alone also represents those failures.
    return commandFailed(result, Boolean(commentOutMarkdown.trim()))
      ? { status: 'failed', diagnostic: processFailureDiagnostic(result, 'process'),
          result, commentOutMarkdown, usageUnavailable }
      : { status: 'completed', result, commentOutMarkdown, usageUnavailable };
  } finally {
    try { await params.tempFiles.cleanup(); }
    catch { params.onCleanupFailure?.(); }
  }
}
