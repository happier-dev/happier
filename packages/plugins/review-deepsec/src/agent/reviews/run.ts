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
import { buildDeepSecCommand, DEEPSEC_REVIEW_PROJECT_ID, type DeepSecReviewMode, type DeepSecOpenAiAccessProgram, type DeepSecThinkingLevel } from './command.js';
import { resolveDeepSecExecutable } from './executable.js';
import { checkDeepSecReadiness, type DeepSecReadiness } from './readiness.js';
import type { DeepSecProviderRoute } from '../providerBinding.js';
import { normalizeSafeOutputPath, parseDeepSecExport, record, type DeepSecExportFinding } from './exportOutput.js';
import { latestDeepSecAnalysis, readDeepSecCoverage, readDeepSecFileRecords } from './tempFiles.js';
import { projectDeepSecRecordFindings } from './fileRecordFindings.js';
import type { FileSystemService } from '@happier-dev/plugin-sdk/fs';

import { deepSecAuditStatePath, openDeepSecAuditState, selectDeepSecAuditFiles } from './auditState.js';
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

export type DeepSecReviewRunResult = Readonly<{
  usageUnavailable?: DeepSecUsageUnavailable;
  incompletePaths?: readonly string[];
  scannedFileHashes?: ReadonlyMap<string, string>;
  auditReuse?: Readonly<{ retained: number; previous: 'available' | 'missing' | 'unavailable' }>;
  restoredPaths?: ReadonlySet<string>;
  limitedCoverage?: Readonly<{ reviewed: number; total: number }>;
}> & (
  | Readonly<{
      status: 'completed';
      result: PluginProcessResult;
      exportedEntries: readonly DeepSecExportFinding[];
    }>
  | Readonly<{
      status: 'failed';
      exportedEntries?: readonly DeepSecExportFinding[];
      diagnostic: PluginDiagnosticData;
      result: PluginProcessResult;
    }>
  | Readonly<{
      status: 'partial';
      stage: 'process';
      diagnostics: readonly PluginDiagnosticData[];
      result: PluginProcessResult;
      exportedEntries: readonly DeepSecExportFinding[];
    }>
  | Readonly<{
      status: 'readiness_failed';
      readiness: Extract<DeepSecReadiness, { status: 'missing' }>;
    }>
  | Readonly<{
      status: 'selected_scope_failed';
      diagnostics: readonly DeepSecScopedPathListDiagnostic[];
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
  exec: Pick<ExecService, 'systemTools' | 'run' | 'spawn' | 'readEnvironment'>;
  tempFiles: DeepSecTempFiles;
  openReviewWork?: Extract<AgentExecutionRunOpenRequest, { kind: 'create' }>['openReviewWork'];
  environment?: Readonly<Record<string, string>>;
  provider?: DeepSecProviderRoute;
  claudeSubscription?: boolean;
  gateway?: boolean;
  nativeLogin?: boolean;
  model?: string;
  thinkingLevel?: DeepSecThinkingLevel;
  accessProgram?: DeepSecOpenAiAccessProgram;
  concurrency?: number;
  limit?: number;
  folder?: string;
  agentCli?: 'claude' | 'codex';
  changedOnly?: boolean;
  requesterAccountId?: string;
  auditStorage?: Pick<FileSystemService, 'getPluginDataDirectory' | 'readFile'>;
  onAuditStateFailure?: () => void;
  readiness?: Readonly<{
    toolRuntime?: DeepSecReadiness['toolRuntime'];
    agentCli?: 'claude' | 'codex' | 'both' | null;
  }>;
  signal?: AbortSignal;
  invocationSignal?: AbortSignal;
  observeUsage?: (event: DeepSecUsageEvent) => void;
  onProgress?: (progress: Readonly<{ index: number; total: number }>) => void;
  onFindings?: (entries: readonly DeepSecExportFinding[], hashes: ReadonlyMap<string, string>) => Promise<void>;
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

function commandFailed(result: PluginProcessResult, directFindingExit = false): boolean {
  const observed = result.termination.observed;
  return result.termination.requestedBy.kind !== 'none'
    || observed.kind !== 'exit'
    || (observed.exitCode !== 0 && !(observed.exitCode === 1 && directFindingExit));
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

const PROCESS_PROJECT = /^(?:Direct process|Processing) project ([A-Za-z0-9][A-Za-z0-9._-]{0,63})\r?$/mu;
const PROCESS_RUN = /^Processing complete\. Run: (\d{14}-[a-f0-9]{16})\r?$/mu;
const OPENAI_SECURITY_REFUSAL_TEXT = 'This content was flagged for possible cybersecurity risk.';

const BATCH_COMPLETE = /^[ \t]*Batch \d+\/\d+ complete:/u;
const BATCH_FAILURE = /^[ \t]*Batch \d+\/\d+ failed: (.+)$/mu;
const DIRECT_FINDING_EXIT = /^\d+ new finding\(s\) \u2014 exiting 1\r?$/mu;

/** DeepSec 2.3.16 identifies the completed process in stdout and writes its
 * measurements to that process's run record, including failed batches.
 * Scan and export have no Usage. */
async function readProcessUsage(
  projectId: string | undefined,
  runId: string | undefined,
  dataRoot: string,
  readText: DeepSecTempFiles['readText'],
): Promise<DeepSecUsageEvent | DeepSecUsageUnavailable> {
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
  streamedBatchFailure?: string,
): PluginDiagnosticData {
  if (result.termination.observed.kind === 'failed') return result.termination.observed.diagnostic;
  const termination = readTermination(result);
  const decoder = new TextDecoder();
  const stdout = stripVTControlCharacters(decoder.decode(result.stdout)).trim();
  // DeepSec writes failed batches to stdout while the nested Claude SDK can
  // emit a launcher deprecation to stderr during the same process.
  const batchFailure = phase === 'process' ? streamedBatchFailure ?? BATCH_FAILURE.exec(stdout)?.[1]?.trim() : undefined;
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

async function prepareDeepSecCommandWorkspace(tempFiles: DeepSecTempFiles) {
  const exportPath = await tempFiles.createTextFile({ suffix: '.findings.json', contents: '' });
  const directory = dirname(exportPath);
  // An inert config ends DeepSec's upward search before it can load a foreign config.
  await tempFiles.writeText(join(directory, 'deepsec.config.mjs'), 'export default { projects: [] };\n');
  return { directory, exportPath, dataRoot: `${exportPath}.data` };
}

export async function countDeepSecAuditCandidates(params: Pick<RunDeepSecReviewParams,
  'cwd' | 'exec' | 'tempFiles' | 'folder' | 'preferredExecutablePath' | 'signal' | 'changedOnly' | 'auditStorage' | 'agentCli' | 'model' | 'requesterAccountId'
>): Promise<number> {
  try {
    const grant = await resolveDeepSecExecutable({
      systemTools: params.exec.systemTools,
      cwd: params.cwd,
      preferredExecutablePath: params.preferredExecutablePath,
      signal: params.signal,
    });
    const { directory, dataRoot } = await prepareDeepSecCommandWorkspace(params.tempFiles);
    const result = await params.exec.run({
      executable: grant.executable,
      args: buildDeepSecCommand({ mode: 'repository_security_audit', rootPath: params.cwd }),
      cwd: directory,
      env: { DEEPSEC_DATA_ROOT: dataRoot },
    }, { signal: params.signal });
    params.signal?.throwIfAborted();
    if (commandFailed(result)) {
      const diagnostic = processFailureDiagnostic(result, 'scan');
      throw new PluginError({ code: diagnostic.code, message: diagnostic.message, diagnostics: [diagnostic] });
    }
    const files = join(dataRoot, DEEPSEC_REVIEW_PROJECT_ID, 'files');
    const previous = params.changedOnly ? await readPreviousAudit(params) : undefined;
    const selection = await selectDeepSecAuditFiles({ directory: files, folder: params.folder, previous, signal: params.signal });
    return selection.candidates - selection.retained;
  } finally {
    try { await params.tempFiles.cleanup(); }
    catch { /* Preserve the scan result or its failure. */ }
  }
}

type DeepSecAuditScope = Pick<RunDeepSecReviewParams, 'cwd' | 'folder' | 'agentCli' | 'model' | 'signal' | 'auditStorage' | 'requesterAccountId'>;

async function getAuditState(params: DeepSecAuditScope) {
  const { auditStorage, agentCli, requesterAccountId } = params;
  if (!auditStorage?.getPluginDataDirectory || !agentCli || !requesterAccountId) return undefined;
  const folder = params.folder ? normalizeSafeOutputPath(params.folder) ?? undefined : undefined;
  return openDeepSecAuditState(auditStorage, deepSecAuditStatePath({ ...params, folder, agentCli, requesterAccountId }), params.signal);
}

async function readPreviousAudit(params: DeepSecAuditScope) {
  try { return await (await getAuditState(params))?.read(); }
  catch {
    params.signal?.throwIfAborted();
    return undefined;
  }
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
      };
    }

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
        };
      }
      filesFromPath = selectedFileList.path;
    }
    const { directory, exportPath, dataRoot } = await prepareDeepSecCommandWorkspace(params.tempFiles);
    const work = params.mode === 'repository_security_audit' ? await params.openReviewWork?.() : undefined;
    // Direct reviews also write native project data. Keep it with the temporary
    // report, while repository audits can reuse the host's saved work.
    const dataEnvironment = { ...params.environment, DEEPSEC_DATA_ROOT: work?.directory ?? dataRoot };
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
    const launch = (args: readonly string[]) => ({
      executable: grant.executable,
      args,
      cwd: directory,
      env: environment,
    });
    const run = (args: readonly string[]) => params.exec.run(launch(args), { signal: params.signal });
    const project = join(dataEnvironment.DEEPSEC_DATA_ROOT, DEEPSEC_REVIEW_PROJECT_ID);
    const files = join(project, 'files');
    const restoredRecords = new Map<string, Record<string, unknown>>();
    const restoredPaths = new Set<string>();
    const publishedFiles = new Set<string>();
    async function readFinishedBatch() {
      if (!params.onFindings) return;
      const config = await params.tempFiles.readText(join(project, 'project.json'))
        .then(value => record(JSON.parse(value))).catch(() => undefined);
      const repoUrl = typeof config?.githubUrl === 'string' ? config.githubUrl : undefined;
      const completed: { path: string; file: Record<string, unknown>; at: string }[] = [];
      for await (const { path, file } of readDeepSecFileRecords(files, { skipPaths: publishedFiles })) {
        params.signal?.throwIfAborted();
        if (restoredRecords.has(path) || file.status !== 'analyzed') continue;
        const at = latestDeepSecAnalysis(file)?.investigatedAt;
        if (typeof at === 'string') completed.push({ path, file, at });
      }
      const accepted: string[] = [];
      const entries: DeepSecExportFinding[] = [];
      const hashes = new Map<string, string>();
      const append = (path: string, file: Record<string, unknown>) => {
        if (publishedFiles.has(path)) return;
        try {
          const findings = projectDeepSecRecordFindings(file, DEEPSEC_REVIEW_PROJECT_ID, repoUrl);
          if (typeof file.fileHash === 'string') {
            for (const entry of findings) hashes.set(entry.anchor.filePath, file.fileHash);
          }
          entries.push(...findings);
          accepted.push(path);
        } catch { /* Leave an unreadable native record for the final export. */ }
      };
      for (const [path, file] of restoredRecords) append(path, file);
      // The notification has no filenames. Native investigation timestamps
      // retain the delivery order when another batch finishes during this read.
      completed.sort((a, b) => a.at.localeCompare(b.at));
      for (const { path, file } of completed) append(path, file);
      if (entries.length) await params.onFindings(entries, hashes);
      for (const path of accepted) publishedFiles.add(path);
    }
    const runProcess = async (args: readonly string[]) => {
      const child = await params.exec.spawn({ ...launch(args), stdin: new Uint8Array() }, { signal: params.signal });
      const decoder = new TextDecoder();
      let pending = '';
      let projectId: string | undefined;
      let runId: string | undefined;
      let batchFailure: string | undefined;
      let openAiSecurityRefusal = false;
      let directFindingExit = false;
      let finishedBatch = false;
      let batchReadPending = false;
      let batchRead: Promise<void> | undefined;
      const readBatch = () => {
        if (!params.onFindings) return;
        batchReadPending = true;
        batchRead ??= (async () => {
          while (batchReadPending && !params.signal?.aborted) {
            batchReadPending = false;
            await readFinishedBatch().catch(() => { /* Keep the final exporter authoritative. */ });
          }
        })().finally(() => { batchRead = undefined; });
      };
      const consume = (text: string) => {
        pending += text;
        let end: number;
        while ((end = pending.indexOf('\n')) !== -1) {
          const line = stripVTControlCharacters(pending.slice(0, end));
          pending = pending.slice(end + 1);
          projectId ??= PROCESS_PROJECT.exec(line)?.[1];
          runId ??= PROCESS_RUN.exec(line)?.[1];
          const failure = BATCH_FAILURE.exec(line)?.[1]?.trim();
          batchFailure ??= failure;
          openAiSecurityRefusal ||= failure?.includes(OPENAI_SECURITY_REFUSAL_TEXT) === true;
          directFindingExit ||= DIRECT_FINDING_EXIT.test(line);
          const batch = /^Batch (\d+)\/(\d+)(?=:)/u.exec(line);
          if (batch) params.onProgress?.({ index: Number(batch[1]), total: Number(batch[2]) });
          if (BATCH_COMPLETE.test(line)) {
            finishedBatch = true;
            readBatch();
          }
        }
      };
      const subscription = child.onOutput(chunk => {
        if (chunk.stream === 'stdout') consume(decoder.decode(chunk.data, { stream: true }));
      });
      let result: PluginProcessResult;
      try {
        result = await child.wait();
        consume(decoder.decode() + '\n');
      } finally {
        subscription.dispose();
        try { await child.dispose(); }
        catch { params.onCleanupFailure?.(); }
        await batchRead;
      }
      // A child can emit its initial project line before the subscription is attached.
      // Capture can restore an early line, while streaming retains the final Run ID.
      const nativeExit = result.termination.observed;
      const possibleFindingExit = params.mode !== 'repository_security_audit' && nativeExit.kind === 'exit' && nativeExit.exitCode === 1;
      const captured = !projectId || !runId || possibleFindingExit || !openAiSecurityRefusal
        ? stripVTControlCharacters(decoder.decode(result.stdout)) : '';
      if (captured) {
        projectId ??= PROCESS_PROJECT.exec(captured)?.[1];
        runId ??= PROCESS_RUN.exec(captured)?.[1];
        directFindingExit ||= !result.stdoutTruncated && DIRECT_FINDING_EXIT.test(captured);
        openAiSecurityRefusal ||= captured.split('\n').some(line =>
          BATCH_FAILURE.exec(line)?.[1]?.includes(OPENAI_SECURITY_REFUSAL_TEXT));
      }
      const usage = await readProcessUsage(projectId, runId, dataEnvironment.DEEPSEC_DATA_ROOT, params.tempFiles.readText);
      const observation = { result, batchFailure, directFindingExit, openAiSecurityRefusal, finishedBatch };
      if (typeof usage === 'string') return { ...observation, usageUnavailable: usage };
      params.observeUsage?.(usage);
      return { ...observation, usageUnavailable: undefined };
    };
    const audit = params.mode === 'repository_security_audit';
    const folder = params.folder ? normalizeSafeOutputPath(params.folder) ?? undefined : undefined;
    const state = audit ? await getAuditState(params).catch(() => {
      params.signal?.throwIfAborted();
      params.onAuditStateFailure?.();
      return undefined;
    }) : undefined;
    let auditReuse: DeepSecReviewRunResult['auditReuse'];
    if (audit && work?.phase !== 'continue') {
      const scanResult = await run(buildDeepSecCommand({ mode: params.mode, rootPath: params.cwd }));
      if (commandFailed(scanResult)) {
        return { status: 'failed', diagnostic: processFailureDiagnostic(scanResult, 'scan'), result: scanResult };
      }
      if (params.changedOnly) {
        let previousStatus: NonNullable<DeepSecReviewRunResult['auditReuse']>['previous'] = state ? 'missing' : 'unavailable';
        const previous = await state?.read().catch(() => {
          params.signal?.throwIfAborted();
          previousStatus = 'unavailable';
          return undefined;
        });
        let retained = 0;
        if (previous) {
          previousStatus = 'available';
          ({ retained } = await selectDeepSecAuditFiles({
            directory: files, folder, previous, signal: params.signal,
            async restore(path, file) {
              await params.tempFiles.writeText(path, JSON.stringify(file));
              restoredRecords.set(path, file);
              if (typeof file.filePath === 'string') {
                const relative = normalizeSafeOutputPath(file.filePath);
                if (relative) restoredPaths.add(relative);
              }
            },
          }));
        }
        auditReuse = { retained, previous: previousStatus };
      }
      await work?.markPrepared();
    }
    const { result: processResult, usageUnavailable, batchFailure, directFindingExit, openAiSecurityRefusal, finishedBatch } = await runProcess(buildDeepSecCommand({
      mode: audit ? 'repository_security_audit_process' : params.mode,
      filesFromPath,
      provider: params.provider,
      claudeSubscription: params.claudeSubscription,
      gateway: params.gateway,
      nativeLogin: params.nativeLogin,
      model: params.model,
      thinkingLevel: params.thinkingLevel,
      accessProgram: params.accessProgram,
      concurrency: params.concurrency,
      limit: params.limit,
      folder: params.folder,
      agentCli: params.agentCli,
      rootPath: params.cwd,
    }));
    if (processResult.termination.requestedBy.kind !== 'none') {
      if (processResult.termination.requestedBy.kind === 'abort' && finishedBatch && state && params.invocationSignal) {
        const { coverage, checkpoint } = readCoverage([]);
        const partial = await coverage.catch(() => undefined);
        if (partial) await saveAudit(partial, checkpoint, params.invocationSignal);
      }
      return { status: 'failed', diagnostic: processFailureDiagnostic(processResult, 'process', 'error', batchFailure), result: processResult, usageUnavailable };
    }
    // DeepSec direct mode exits 1 after successful findings as well as on batch
    // failures. It prints this line only after its quota and batch error checks.
    const processFailed = commandFailed(processResult, !audit && directFindingExit);
    const exportResult = await run(buildDeepSecCommand({ mode: 'export', exportPath }));
    const blockedByOpenAi = openAiSecurityRefusal && processResult.termination.observed.kind === 'exit';
    if (!blockedByOpenAi && commandFailed(exportResult)) {
      return processFailed
        ? { status: 'failed', diagnostic: processFailureDiagnostic(processResult, 'process', 'error', batchFailure), result: processResult, usageUnavailable }
        : { status: 'failed', diagnostic: processFailureDiagnostic(exportResult, 'export'), result: exportResult, usageUnavailable };
    }
    let exportedEntries: readonly DeepSecExportFinding[] = [];
    if (!commandFailed(exportResult)) {
      try { exportedEntries = parseDeepSecExport(await params.tempFiles.readText(exportPath)); }
      catch (error) {
        if (!blockedByOpenAi) throw error;
      }
    }
    const { coverage: coverageRead, checkpoint } = readCoverage(exportedEntries);
    const restored = restoredPaths.size ? { restoredPaths } : {};
    if (blockedByOpenAi) {
      const diagnostic = {
        code: 'deepsec_openai_security_refusal',
        severity: 'error' as const,
        message: "The review was blocked by OpenAI’s safety check for security work. Retrying won't lift this. Check whether your OpenAI account has approved Daybreak access.",
        remediation: { kind: 'openUrl' as const, url: 'https://help.openai.com/en/articles/20001259-daybreak-trusted-access-troubleshooting' },
      };
      // Optional coverage must not replace the typed refusal.
      const coverage = await coverageRead.catch(() => undefined);
      if (coverage) await saveAudit(coverage, checkpoint);
      return { status: 'failed', diagnostic, result: processResult, exportedEntries, usageUnavailable, auditReuse, ...restored, ...coverage };
    }
    const coverage = await coverageRead;
    await saveAudit(coverage, checkpoint);
    if (processFailed) {
      if (!audit && exportedEntries.length === 0) {
        return { status: 'failed', diagnostic: processFailureDiagnostic(processResult, 'process', 'error', batchFailure), result: processResult, usageUnavailable };
      }
      return {
        status: 'partial',
        stage: 'process',
        diagnostics: [processFailureDiagnostic(processResult, 'process', 'warning', batchFailure)],
        result: processResult,
        exportedEntries,
        usageUnavailable,
        auditReuse,
        ...restored,
        ...coverage,
      };
    }
    return { status: 'completed', result: exportResult, exportedEntries, usageUnavailable, auditReuse, ...restored, ...coverage };

    function readCoverage(entries: readonly DeepSecExportFinding[]) {
      const checkpoint: Record<string, unknown>[] = [];
      const coverage = readDeepSecCoverage(
        files,
        audit && (params.limit !== undefined || params.changedOnly) ? { folder, countIncomplete: params.changedOnly } : undefined,
        new Set(entries.filter(entry => entry.ruleId && entry.anchor.kind === 'line').map(entry => entry.anchor.filePath)),
        state ? file => {
          if (typeof file.filePath === 'string' && (!folder || file.filePath.startsWith(`${folder}/`))) {
            checkpoint.push(file);
          }
        } : undefined,
      );
      return { checkpoint, coverage };
    }

    async function saveAudit(coverage: Awaited<ReturnType<typeof readDeepSecCoverage>>,
      checkpoint: readonly Record<string, unknown>[], signal = params.signal) {
      if (!state || !params.auditStorage) return;
      try { await state.save(checkpoint, new Set(coverage.incompletePaths), params.auditStorage, signal); }
      catch { if (!signal?.aborted) params.onAuditStateFailure?.(); }
    }
  } finally {
    try { await params.tempFiles.cleanup(); }
    catch { params.onCleanupFailure?.(); }
  }
}
