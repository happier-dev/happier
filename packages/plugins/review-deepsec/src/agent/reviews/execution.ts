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
  type ReviewFindingsV2,
} from '@happier-dev/plugin-sdk/reviews';

import { parseDeepSecExport } from './exportOutput.js';
import { isDeepSecReviewMode, isDeepSecThinkingLevel, type DeepSecReviewMode, type DeepSecThinkingLevel } from './command.js';
import { DEEPSEC_AGENT_CLIS, DEEPSEC_DEFAULT_CONCURRENCY } from './profile.js';
import { resolveDeepSecProfileMode } from './profileMode.js';
import { normalizeDeepSecFindings, withDeepSecFindingKeys } from './findings.js';
import {
  runDeepSecReview,
  usesDeepSecBundledClaude,
  type DeepSecReviewRunResult,
  type DeepSecScopedPathListDiagnostic,
} from './run.js';
import { markdownCode } from './exportOutput.js';
import { createDeepSecTempFiles } from './tempFiles.js';
import { prepareDeepSecModelAccess, DeepSecProviderHarnessMismatchError } from './modelAccess.js';
import { isPluginError } from '@happier-dev/plugin-sdk';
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
  concurrency: number;
  limit?: number;
  folder?: string;
  projectId?: string;
  workspaceId?: string;
}>;

type DeepSecAgentCli = typeof DEEPSEC_AGENT_CLIS[number];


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

function readAgentCli(value: unknown): DeepSecAgentCli | null {
  return DEEPSEC_AGENT_CLIS.find(agentCli => agentCli === value) ?? null;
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
    ...(scmScope ? { scmScope } : {}),
    confirmedCostWarning:
      readBoolean(engineConfig.confirmedCostWarning)
      ?? readBoolean(reviewInput.confirmedCostWarning)
      ?? false,
    preferredExecutablePath:
      readString(engineConfig.preferredExecutablePath)
      ?? readString(engineConfig.executablePath)
      ?? null,
    agentCli: readAgentCli(engineConfig.agentCli) ?? readAgentCli(reviewInput.agentCli) ?? null,
    ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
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
}>): string {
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
    overviewMarkdown: [overviewMarkdown, limitedCoverageNotice, coverageNotice, usageNotice].filter(Boolean).join('\n\n'),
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
  return JSON.stringify(output);
}

function resolveAgentCliCandidates(agentCli: DeepSecAgentCli | null): readonly string[] {
  if (agentCli === 'claude') return Object.freeze(['claude']);
  if (agentCli === 'codex') return Object.freeze(['codex']);
  return Object.freeze(['claude', 'codex']);
}

function readReadyAgentCli(readiness: Readonly<{ launchable: readonly Readonly<{ agentId: string }>[] }>): DeepSecAgentCli | null {
  const readyAgentIds = new Set(readiness.launchable.map((entry) => entry.agentId));
  const hasClaude = readyAgentIds.has('claude');
  const hasCodex = readyAgentIds.has('codex');
  if (hasClaude && hasCodex) return 'both';
  if (hasClaude) return 'claude';
  if (hasCodex) return 'codex';
  return null;
}

async function resolveAgentCliReadiness(params: Readonly<{
  context: AgentRuntimeContext;
  configuredAgentCli: DeepSecAgentCli | null;
  cwd: string;
  projectId?: string;
  workspaceId?: string;
  signal: AbortSignal;
}>): Promise<DeepSecAgentCli | null> {
  const readiness = await params.context.services.exec.agentCli.checkReadiness({
    candidates: resolveAgentCliCandidates(params.configuredAgentCli),
    requirement: 'any',
    cwd: params.cwd,
    ...(params.projectId ? { projectId: params.projectId } : {}),
    ...(params.workspaceId ? { workspaceId: params.workspaceId } : {}),
    signal: params.signal,
  });
  return readReadyAgentCli(readiness);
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
          text: createOutput({ runId: request.runId, findings: normalizeDeepSecFindings([]), runResult }),
        });
        const unreadable = selectedScope.diagnostics.find(diagnostic => diagnostic.path)?.path;
        return { status: 'failed', diagnostic: { code: DEEPSEC_SCOPE_FAILED, severity: 'error', message: unreadable
          ? `DeepSec cannot read ${unreadable} in this folder.` : 'There are no files for DeepSec to read in this change.' } };
      }
      const modelAccess = prepareDeepSecModelAccess(request, startInput.agentCli);
      const agentCli = usesDeepSecBundledClaude(modelAccess) ? 'claude' : await resolveAgentCliReadiness({
        context,
        configuredAgentCli: modelAccess.agentCli,
        cwd: request.cwd,
        projectId: startInput.projectId,
        workspaceId: startInput.workspaceId,
        signal,
      });
      const runResult = await runDeepSecReview({
        cwd: request.cwd,
        mode,
        instructions: startInput.instructions,
        selectedFiles: selectedScope?.paths,
        preferredExecutablePath: startInput.preferredExecutablePath,
        thinkingLevel: startInput.thinkingLevel,
        concurrency: startInput.concurrency,
        limit: startInput.limit,
        folder: startInput.folder,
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
        observeUsage: emit,
        onProgress: label => {
          emit({ kind: 'run-progress' });
          emit({ kind: 'output-delta', channel: 'reasoning', text: `${label}\n` });
        },
        onCleanupFailure: () => emit({ kind: 'output-delta', channel: 'reasoning',
          text: 'DeepSec temporary-file cleanup failed. The original review result is preserved.\n' }),
      });
      if (signal.aborted) {
        return { status: 'cancelled' };
      }

      const normalizedFindings = normalizeDeepSecFindings('exportedEntries' in runResult ? runResult.exportedEntries ?? [] : []);
      const findings = runResult.scannedFileHashes && context.services.availability('fs').status === 'available'
        ? await withDeepSecFindingKeys(normalizedFindings, runResult.scannedFileHashes, context.services.fs, signal)
        : normalizedFindings;
      emit({
        kind: 'output-delta',
        channel: 'assistant',
        text: createOutput({ runId: request.runId, findings, runResult, folder: startInput.folder,
          configuredAgentCli: modelAccess.agentCli }),
      });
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
