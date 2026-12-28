import {
  createFiniteExecutionRunHostRuntime,
  type AgentExecutionRunOpenRequest,
  type AgentExecutionRunRuntime,
  type AgentExecutionRunRuntimeFactory,
  type AgentRuntimeContext,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import {
  REVIEW_SCM_SCOPE_INPUT_KEY,
  ReviewScmScopeV1Schema,
  type ReviewScmScopeV1,
  ReviewStartInputSchema,
  readReviewEngineOptionsV1,
  type ReviewFinding,
  type ReviewFindingsV2,
} from '@happier-dev/plugin-sdk/reviews';

import { markdownCode, parseDeepSecExport, type DeepSecExportFinding } from './exportOutput.js';
import { isDeepSecOpenAiAccessProgram, isDeepSecReviewMode, isDeepSecThinkingLevel, type DeepSecOpenAiAccessProgram, type DeepSecReviewMode, type DeepSecThinkingLevel } from './command.js';
import { DEEPSEC_DEFAULT_CONCURRENCY } from './profile.js';
import { resolveDeepSecProfileMode } from './profileMode.js';
import { normalizeDeepSecFindings, withDeepSecFindingKeys } from './findings.js';
import {
  runDeepSecReview,
  usesDeepSecBundledClaude,
  type DeepSecReviewRunResult,
  type DeepSecScopedPathListDiagnostic,
} from './run.js';
import { createDeepSecTempFiles } from './tempFiles.js';
import { prepareDeepSecModelAccess, resolveAgentCliReadiness, readDeepSecAgentCli, DeepSecProviderHarnessMismatchError, type DeepSecAgentCli } from './modelAccess.js';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk';
import type { DeepSecPrerequisite } from './readiness.js';
import { DEEPSEC_SCOPE_FAILED, preflightDeepSecReviewScope } from './scopePreflight.js';
import { buildDeepSecCostWarning } from './costWarning.js';

type NormalizedDeepSecStart = Readonly<{
  mode: DeepSecReviewMode;
  instructions?: string;
  scmScope?: ReviewScmScopeV1 | null;
  confirmedCostWarning: boolean;
  preferredExecutablePath?: string | null;
  agentCli?: DeepSecAgentCli | null;
  thinkingLevel?: DeepSecThinkingLevel;
  accessProgram?: DeepSecOpenAiAccessProgram;
  concurrency: number;
  limit?: number;
  changedOnly: boolean;
  folder?: string;
  projectId?: string;
  workspaceId?: string;
}>;

function readRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function readBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function readScmReviewScope(intentRecord: Record<string, unknown>): ReviewScmScopeV1 | null {
  const parsed = ReviewScmScopeV1Schema.safeParse(intentRecord[REVIEW_SCM_SCOPE_INPUT_KEY]);
  return parsed.success ? parsed.data : null;
}

function readMode(
  engineConfig: Record<string, unknown>,
  intentRecord: Record<string, unknown>,
  profileId: string,
): DeepSecReviewMode {
  const mode = readString(engineConfig.mode) ?? readString(intentRecord.mode);
  if (isDeepSecReviewMode(mode)) return mode;
  return resolveDeepSecProfileMode(
    readString(engineConfig.profileId)
    ?? readString(intentRecord.profileId)
    ?? profileId,
  );
}

function normalizeReviewStartInput(params: Readonly<{
  intentInput: unknown;
  fallbackInstructions: string;
}>): Record<string, unknown> {
  const parsed = ReviewStartInputSchema.safeParse(params.intentInput ?? {});
  if (parsed.success) return parsed.data as Record<string, unknown>;

  const rawIntent = readRecord(params.intentInput) ?? {};
  const instructions = (readString(rawIntent.instructions) ?? params.fallbackInstructions.trim()) || 'Run DeepSec review.';
  return ReviewStartInputSchema.parse({
    ...rawIntent,
    ...(rawIntent.reviewers === undefined || Array.isArray(rawIntent.reviewers) && rawIntent.reviewers.length === 0
      ? { reviewers: [{ kind: 'engine', engineId: 'deepsec' }] } : {}),
    instructions,
  }) as Record<string, unknown>;
}

function normalizeDeepSecStart(params: Readonly<{
  intentInput: unknown;
  fallbackInstructions: string;
  profileId: string;
  agentId: string;
}>): NormalizedDeepSecStart {
  const reviewInput = normalizeReviewStartInput(params);
  const scmScope = readScmReviewScope(reviewInput);
  const engineConfig = readRecord(readReviewEngineOptionsV1(reviewInput, params.agentId)) ?? {};
  const mode = readMode(engineConfig, reviewInput, params.profileId);
  const thinkingLevel = engineConfig.thinkingLevel;
  if (thinkingLevel !== undefined && !isDeepSecThinkingLevel(thinkingLevel)) {
    throw new Error('The selected DeepSec thinking level is unsupported.');
  }

  return {
    mode,
    instructions: readString(reviewInput.instructions),
    concurrency: typeof engineConfig.concurrency === 'number' ? engineConfig.concurrency : DEEPSEC_DEFAULT_CONCURRENCY,
    limit: typeof engineConfig.limit === 'number' ? engineConfig.limit : undefined,
    folder: mode === 'repository_security_audit' ? readString(engineConfig.folder) : undefined,
    changedOnly: mode === 'repository_security_audit' && engineConfig.changedOnly === true,
    ...(scmScope ? { scmScope } : {}),
    confirmedCostWarning:
      readBoolean(engineConfig.confirmedCostWarning)
      ?? readBoolean(reviewInput.confirmedCostWarning)
      ?? false,
    preferredExecutablePath:
      readString(engineConfig.preferredExecutablePath)
      ?? readString(engineConfig.executablePath)
      ?? null,
    agentCli: readDeepSecAgentCli(engineConfig.agentCli) ?? readDeepSecAgentCli(reviewInput.agentCli) ?? null,
    ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
    ...(isDeepSecOpenAiAccessProgram(engineConfig.openAiAccess) ? { accessProgram: engineConfig.openAiAccess } : {}),
    ...(readString(reviewInput.projectId) ? { projectId: readString(reviewInput.projectId) } : {}),
    ...(readString(reviewInput.workspaceId) ? { workspaceId: readString(reviewInput.workspaceId) } : {}),
  };
}

type SelectedScopeResolution =
  | Readonly<{ status: 'ready'; paths: readonly string[] }>
  | Readonly<{ status: 'failed'; diagnostics: readonly DeepSecScopedPathListDiagnostic[] }>;

function selectedScopeUnavailable(path?: string): SelectedScopeResolution {
  return {
    status: 'failed',
    diagnostics: [{
      code: path ? 'scope_path_unavailable' : 'scope_unavailable',
      severity: 'error',
      messageKey: 'plugins.fs.scopedPathList.scopeUnavailable',
      ...(path ? { path } : {}),
    }],
  };
}

/**
 * SCM owns selected paths relative to its worktree; the plugin runtime owns
 * the admitted execution cwd. Bridge those two coordinate systems once, then
 * let the host filesystem boundary, the one containment decider, prove each
 * resolved path stays inside that cwd (traversal, absolute and symlink escapes).
 */
async function resolveSelectedScopePaths(params: Readonly<{
  context: AgentRuntimeContext;
  cwd: string;
  scope: ReviewScmScopeV1 | null | undefined;
  signal: AbortSignal;
}>): Promise<SelectedScopeResolution> {
  const scope = params.scope ?? null;
  const worktreeRoot = typeof scope?.worktreeRoot === 'string' ? scope.worktreeRoot.trim() : '';
  const cwd = params.cwd.trim();
  if (!scope || !worktreeRoot || !cwd || !isAbsolute(worktreeRoot) || !isAbsolute(cwd)) {
    return selectedScopeUnavailable();
  }
  if (params.context.services.availability('fs').status !== 'available') {
    return selectedScopeUnavailable();
  }
  // DeepSec reads files, so a deleted one has nothing for it to review.
  const deleted = new Set(scope.changedPaths.filter(change => change.kind === 'deleted').map(change => change.path));
  const readablePaths = scope.selectedPaths.filter(path => !deleted.has(path));
  if (readablePaths.length === 0) return selectedScopeUnavailable();

  const selected = await Promise.all(readablePaths.map(async (selectedPath): Promise<SelectedScopeResolution> => {
    if (params.signal.aborted) throw params.signal.reason;
    const relativePath = relative(cwd, resolve(worktreeRoot, selectedPath));
    // DeepSec treats every backslash as a separator. On POSIX it can instead
    // belong to the filename, so refuse that identity before portable fs access.
    if (sep !== '\\' && relativePath.includes('\\')) return selectedScopeUnavailable(selectedPath);
    const normalizedPath = relativePath.split(sep).join('/');
    try {
      const stat = await params.context.services.fs.stat({
        root: 'workspace',
        relativePath: normalizedPath,
      }, { signal: params.signal });
      if (params.signal.aborted) throw params.signal.reason;
      if (stat.kind !== 'file') return selectedScopeUnavailable(selectedPath);
    } catch (error) {
      if (params.signal.aborted) throw params.signal.reason;
      if (isPluginError(error)) throw error;
      // The host's scoped filesystem service resolves real paths before its
      // containment check, so this also refuses symlink escapes without a
      // plugin-owned filesystem policy.
      return selectedScopeUnavailable(selectedPath);
    }
    return { status: 'ready', paths: [normalizedPath] };
  }));
  const failed = selected.find(result => result.status === 'failed');
  if (failed) return failed;
  return { status: 'ready', paths: Object.freeze(selected.flatMap(result => result.status === 'ready' ? result.paths : [])) };
}

function createOutput(params: Readonly<{
  runId: string;
  findings: ReturnType<typeof normalizeDeepSecFindings>;
  runResult: DeepSecReviewRunResult;
  folder?: string;
  configuredAgentCli?: DeepSecAgentCli | null;
}>): ReviewFindingsV2 {
  const count = params.findings.length;
  const readiness = params.runResult.status === 'readiness_failed'
    ? params.runResult.readiness
    : undefined;
  const selectedScopeDiagnostics = params.runResult.status === 'selected_scope_failed'
    ? params.runResult.diagnostics
    : undefined;
  const partialDiagnostics = params.runResult.status === 'partial'
    ? params.runResult.diagnostics
    : undefined;
  const failureDiagnostics = params.runResult.status === 'failed'
    ? [params.runResult.diagnostic]
    : undefined;
  const failureMessage = failureDiagnostics?.[0]?.message;
  const overviewMarkdown = failureMessage ?? (readiness
    ? readinessFailureText(readiness.missing, params.configuredAgentCli)
    : selectedScopeDiagnostics
      ? 'DeepSec could not validate the selected file scope, so no scan was launched.'
      : partialDiagnostics
        ? `DeepSec reported ${findingCount(count)} before it stopped early.${partialDiagnostics[0]?.message ? ` ${partialDiagnostics[0].message}` : ''}`
        : count > 0
          ? `DeepSec reported ${findingCount(count)}.`
          : 'DeepSec reported no findings.');
  const usageNotice = params.runResult.usageUnavailable === 'not_reported'
    ? 'DeepSec did not report usage for this review.'
    : params.runResult.usageUnavailable === 'unavailable' ? 'DeepSec usage was unavailable for this review.' : undefined;
  const incompletePaths = params.runResult.incompletePaths;
  const coverageNotice = !incompletePaths ? undefined
    : incompletePaths.length === 0 ? 'DeepSec did not fully read some files.'
      : `DeepSec did not fully read ${incompletePaths.length === 1 ? '1 file' : `${incompletePaths.length} files`}: ${incompletePaths.map(markdownCode).join(', ')}`;
  const limitedCoverage = params.runResult.limitedCoverage;
  const limitedCoverageNotice = limitedCoverage
    ? `DeepSec reviewed ${limitedCoverage.reviewed} of ${limitedCoverage.total} files from the scan.` : undefined;
  const auditReuse = params.runResult.auditReuse;
  const reuseNotice = auditReuse?.previous === 'missing'
    ? 'No earlier audit was found. DeepSec considered all files in this scan.'
    : auditReuse?.previous === 'unavailable'
      ? 'DeepSec could not read previous audit results. It considered all files in this scan.'
      : auditReuse
        ? `DeepSec carried over ${auditReuse.retained} ${auditReuse.retained === 1 ? 'file' : 'files'} from the last audit.`
        : undefined;
  const output: ReviewFindingsV2 = {
    runRef: {
      runId: params.runId,
      callId: `deepsec:${params.runId}`,
      backendId: 'deepsec',
    },
    reviewOutcome: params.runResult.status === 'completed' ? (params.folder || incompletePaths || limitedCoverage ? 'partial' : 'complete')
      : params.runResult.status === 'partial' ? 'partial' : 'failed',
    summary: failureMessage ?? (readiness
      ? 'DeepSec review readiness failed.'
      : selectedScopeDiagnostics
        ? 'DeepSec selected-file scope validation failed.'
        : partialDiagnostics
          ? `DeepSec reported ${findingCount(count)} before it stopped early.`
          : `DeepSec reported ${findingCount(count)}.`),
    overviewMarkdown: [overviewMarkdown, reuseNotice, limitedCoverageNotice, coverageNotice, usageNotice].filter(Boolean).join('\n\n'),
    findings: [...params.findings],
    questions: [],
    assumptions: [],
    proposedComments: params.findings.flatMap((finding) => {
      const filePath = finding.filePath?.trim();
      const body = finding.summary.trim();
      if (!filePath || !body) return [];
      const anchor = typeof finding.startLine === 'number'
        ? { kind: 'line' as const, filePath, line: finding.startLine }
        : { kind: 'file' as const, filePath };
      const severity = finding.severity === 'blocker'
        ? 'critical' as const
        : finding.severity === 'high'
          ? 'error' as const
          : finding.severity === 'medium'
            ? 'warning' as const
            : 'info' as const;
      return [{
        findingId: finding.id,
        body,
        anchor,
        severity,
        taxonomyIds: [`deepsec.${finding.category}`],
        tags: ['deepsec'],
      }];
    }),
    generatedAtMs: Date.now(),
    ...(readiness
      ? { status: 'failed', error: { code: 'deepsec_readiness_failed' } }
      : selectedScopeDiagnostics
        ? { status: 'failed', error: { code: DEEPSEC_SCOPE_FAILED } }
        : failureDiagnostics
          ? { status: 'failed', error: { code: failureDiagnostics[0].code } }
          : {}),
    ...(readiness ? { readiness } : {}),
    ...(selectedScopeDiagnostics
      ? { diagnostics: selectedScopeDiagnostics }
      : partialDiagnostics
        ? { diagnostics: partialDiagnostics }
        : failureDiagnostics
          ? { diagnostics: failureDiagnostics }
          : {}),
    ...(params.runResult.status === 'partial' || incompletePaths || limitedCoverage
      ? { limits: { findingsTruncated: true, patchesTruncated: false } }
      : {}),
  };
  return output;
}


function createRuntime(
  request: Extract<AgentExecutionRunOpenRequest, { kind: 'create' }>,
  context: AgentRuntimeContext,
): AgentExecutionRunRuntime {
  return createFiniteExecutionRunHostRuntime({
    request,
    signal: context.signal,
    unsupportedSendDiagnostic: {
      code: 'deepsec_follow_up_unsupported',
      severity: 'error',
      message: 'DeepSec execution runs are single-shot',
    },
    mapFailure(error) {
      return {
        code: isPluginError(error) ? error.code : error instanceof DeepSecProviderHarnessMismatchError
          ? 'deepsec_provider_harness_mismatch' : 'deepsec_execution_failed',
        severity: 'error',
        message: error instanceof Error ? error.message : 'DeepSec execution failed',
      };
    },
    async execute({ signal, emit }) {
      if (context.services.availability('exec').status !== 'available') {
        throw new Error('DeepSec execution requires the host process service');
      }
      const startInput = normalizeDeepSecStart({
        intentInput: request.input.structuredInput ?? {},
        fallbackInstructions: request.input.text,
        profileId: `${request.profile.pluginId}/${request.profile.localId}`,
        agentId: context.agent.id,
      });
      const warning = buildDeepSecCostWarning({ mode: startInput.mode, confirmedCostWarning: startInput.confirmedCostWarning });
      if (warning.status === 'requires_confirmation') {
        emit({
          kind: 'output-delta',
          channel: 'assistant',
          text: JSON.stringify({
            runRef: { runId: request.runId, callId: `deepsec:${request.runId}`, backendId: 'deepsec' },
            status: 'failed',
            error: { code: 'deepsec_confirmation_required' },
            summary: 'DeepSec review requires confirmation.',
            overviewMarkdown: 'DeepSec review requires confirmation before launch.',
            findings: [],
            questions: [],
            assumptions: [],
            generatedAtMs: Date.now(),
            warning,
          }),
        });
        return { status: 'failed' as const, diagnostic: { code: 'deepsec_confirmation_required', severity: 'error' as const,
          message: 'DeepSec uses paid model access. Accept its charges, then start the review again.' } };
      }
      const mode = preflightDeepSecReviewScope({ mode: startInput.mode, scope: startInput.scmScope, signal });
      const selectedScope = startInput.mode === 'selected_files' || startInput.mode === 'current_diff'
        || Boolean(startInput.scmScope?.comparison || startInput.scmScope?.revisionRange)
        ? await resolveSelectedScopePaths({ context, cwd: request.cwd, scope: startInput.scmScope, signal })
        : null;
      if (selectedScope?.status === 'failed') {
        const runResult: DeepSecReviewRunResult = {
          status: 'selected_scope_failed',
          diagnostics: selectedScope.diagnostics,
        };
        emit({
          kind: 'output-delta',
          channel: 'assistant',
          text: JSON.stringify(createOutput({ runId: request.runId, findings: [], runResult })),
        });
        const unreadable = selectedScope.diagnostics.find(diagnostic => diagnostic.path)?.path;
        return { status: 'failed', diagnostic: { code: DEEPSEC_SCOPE_FAILED, severity: 'error', message: unreadable
          ? `DeepSec cannot read ${unreadable} in this folder.` : 'There are no files for DeepSec to read in this change.' } };
      }
      const modelAccess = prepareDeepSecModelAccess(request, startInput.agentCli);
      if (startInput.accessProgram && !modelAccess.nativeLogin) throw new PluginError({
        code: 'deepsec_openai_access_unsupported',
        message: 'OpenAI security access needs a ChatGPT login, but this review uses an API key or gateway. Connect your ChatGPT account and choose it, or set OpenAI security access to Codex default.',
      });
      const agentCli = usesDeepSecBundledClaude(modelAccess) ? 'claude' : await resolveAgentCliReadiness({
        context,
        configuredAgentCli: modelAccess.agentCli,
        cwd: request.cwd,
        projectId: startInput.projectId,
        workspaceId: startInput.workspaceId,
        signal,
      });
      const findings: ReviewFinding[] = [];
      const delivered = new Map<string, number>();
      const normalize = async (entries: readonly DeepSecExportFinding[], hashes?: ReadonlyMap<string, string>) => {
        const normalized = normalizeDeepSecFindings(entries, findings.length);
        return hashes && context.services.availability('fs').status === 'available'
          ? await withDeepSecFindingKeys(normalized, hashes, context.services.fs, signal)
          : normalized;
      };
      const publish = (next: readonly ReviewFinding[]) => {
        for (const finding of next) {
          const prefix = findings.length ? ',' : '{"findings":[';
          emit({ kind: 'output-delta', channel: 'assistant', text: prefix + JSON.stringify(finding) });
          findings.push(finding);
        }
      };
      const runResult = await runDeepSecReview({
        cwd: request.cwd,
        mode,
        instructions: startInput.instructions,
        selectedFiles: selectedScope?.paths,
        preferredExecutablePath: startInput.preferredExecutablePath,
        thinkingLevel: startInput.thinkingLevel,
        accessProgram: startInput.accessProgram,
        concurrency: startInput.concurrency,
        limit: startInput.limit,
        folder: startInput.folder,
        changedOnly: startInput.changedOnly,
        requesterAccountId: context.requesterAccount?.accountId,
        auditStorage: context.services.availability('fs').status === 'available' ? context.services.fs : undefined,
        onAuditStateFailure: () => emit({ kind: 'output-delta', channel: 'reasoning',
          text: 'DeepSec could not save files for future audits. The review result is preserved.\n' }),
        agentCli: agentCli === 'both' ? 'codex' : agentCli ?? undefined,
        exec: context.services.exec,
        tempFiles: await createDeepSecTempFiles(),
        openReviewWork: request.openReviewWork,
        environment: modelAccess.environment,
        provider: modelAccess.provider,
        claudeSubscription: modelAccess.claudeSubscription,
        gateway: modelAccess.gateway,
        nativeLogin: modelAccess.nativeLogin,
        model: request.providerBinding?.model.id ?? request.modelSelection?.modelId,
        readiness: {
          agentCli,
        },
        signal,
        invocationSignal: context.signal,
        observeUsage: emit,
        onProgress: label => {
          emit({ kind: 'run-progress' });
          emit({ kind: 'output-delta', channel: 'reasoning', text: `${label}\n` });
        },
        onFindings: async (entries, hashes) => {
          const next = await normalize(entries, hashes);
          signal.throwIfAborted();
          publish(next);
          for (const entry of entries) {
            const key = JSON.stringify(entry);
            delivered.set(key, (delivered.get(key) ?? 0) + 1);
          }
        },
        onCleanupFailure: () => emit({ kind: 'output-delta', channel: 'reasoning',
          text: 'DeepSec temporary-file cleanup failed. The original review result is preserved.\n' }),
      });
      if (signal.aborted) {
        return { status: 'cancelled' };
      }

      const exported = 'exportedEntries' in runResult ? runResult.exportedEntries ?? [] : [];
      const remaining = exported.filter(entry => {
        const key = JSON.stringify(entry);
        const count = delivered.get(key) ?? 0;
        if (count > 0) delivered.set(key, count - 1);
        return count === 0;
      });
      const restored = runResult.restoredPaths;
      if (restored?.size) remaining.sort((a, b) =>
        Number(restored.has(b.anchor.filePath)) - Number(restored.has(a.anchor.filePath)));
      const next = await normalize(remaining, runResult.scannedFileHashes);
      signal.throwIfAborted();
      const streamed = findings.length > 0;
      if (streamed) publish(next);
      else findings.push(...next);
      const output = createOutput({ runId: request.runId, findings, runResult, folder: startInput.folder,
        configuredAgentCli: modelAccess.agentCli });
      const { findings: _published, ...fields } = output;
      emit({ kind: 'output-delta', channel: 'assistant',
        text: streamed ? '],' + JSON.stringify(fields).slice(1) : JSON.stringify(output) });
      if (runResult.status === 'failed') {
        return { status: 'failed', diagnostic: runResult.diagnostic };
      }
      return runResult.status === 'completed' || runResult.status === 'partial'
        ? { status: 'complete' }
        : { status: 'failed', diagnostic: runResult.status === 'readiness_failed'
          ? { code: 'deepsec_readiness_failed', severity: 'error',
            message: readinessFailureText(runResult.readiness.missing, modelAccess.agentCli) }
          : { code: DEEPSEC_SCOPE_FAILED, severity: 'error', message: 'DeepSec could not validate the selected file scope, so no scan was launched.' } };
    },
  });
}

const PREREQUISITE_STEPS: Readonly<Record<DeepSecPrerequisite, string>> = {
  deepsec: 'Install DeepSec on this Machine.',
  'node>=22': 'DeepSec needs Node.js 22 or later on this Machine.',
  'claude-or-codex': 'DeepSec needs Claude or Codex installed and signed in on this Machine.',
};

function readinessFailureText(
  missing: readonly DeepSecPrerequisite[],
  configuredAgentCli?: DeepSecAgentCli | null,
): string {
  return missing.map(prerequisite => {
    if (prerequisite === 'claude-or-codex' && configuredAgentCli === 'codex') {
      return 'Install the OpenAI Codex CLI on this Machine and make codex available on PATH. If you use Machine login, sign in with Codex.';
    }
    return PREREQUISITE_STEPS[prerequisite];
  }).join(' ');
}

function findingCount(count: number): string {
  return count === 0 ? 'no findings' : count === 1 ? '1 finding' : `${count} findings`;
}

export function createDeepSecExecutionRunFactory(): AgentExecutionRunRuntimeFactory {
  return Object.freeze({
    readSavedReview(document: string) {
      const findings = normalizeDeepSecFindings(parseDeepSecExport(document));
      // The export lists findings and has no scan completion or coverage field.
      return { summary: `DeepSec reported ${findingCount(findings.length)}.`, reviewOutcome: 'partial' as const, findings };
    },
    open(request: AgentExecutionRunOpenRequest, context: AgentRuntimeContext) {
      if (request.kind !== 'create') throw new Error('DeepSec execution runs support create only');
      return createRuntime(request, context);
    },
  });
}
