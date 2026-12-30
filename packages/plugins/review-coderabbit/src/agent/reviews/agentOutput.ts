import type { ReviewFinding } from '@happier-dev/plugin-sdk/reviews';
import { redactReviewCommentSensitiveText } from '@happier-dev/plugin-sdk/reviews';
import type { PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import { buildAgentProviderAuthDiagnostic, buildAgentProviderLimitDiagnostic } from '@happier-dev/plugin-sdk/agents/runtime';
import { parseCompactDurationMs } from '@happier-dev/plugin-sdk/connected-accounts';

const SEVERITIES = {
  critical: 'blocker', major: 'high', minor: 'medium', trivial: 'nit', info: 'low', none: 'low',
} as const satisfies Record<string, ReviewFinding['severity']>;

type AgentCompletion = Readonly<{
  status: string;
  outcome?: string;
  findings?: number;
  unreviewedFileCount?: number;
  reused?: boolean;
  gate?: Readonly<{ status: 'passed' | 'blocked' | 'incomplete' }>;
  persistence?: Readonly<{ status: 'failed' }>;
}>;

/** Only bounded facts survive: native `message`, `policyGuidance` and `waitTime` text are never published. */
type AgentError = Readonly<{ errorType?: string; code?: string; action?: string; retryable?: boolean; waitMs?: number }>;

const IDENTIFIER = /^[a-z][a-z0-9_]*$/i;

function identifier(value: unknown): string | undefined {
  return typeof value === 'string' && IDENTIFIER.test(value) ? value : undefined;
}

function minutes(ms: number): string {
  const count = Math.max(1, Math.ceil(ms / 60_000));
  return `${count} minute${count === 1 ? '' : 's'}`;
}

function errorGuidance(error: AgentError): string {
  if (error.errorType === 'action_required') {
    return error.action === 'rerun_with_use_credits'
      ? 'CodeRabbit reached its review limit. On-demand credits are available: run the review again with the CodeRabbit CLI --use-credits option to pay with credits, or wait for the limit to reset.'
      : 'CodeRabbit needs a confirmation before it can review. Run the review in the CodeRabbit CLI to answer it.';
  }
  if (error.errorType === 'rate_limit' || error.errorType === 'rate_limit_exceeded') {
    return `CodeRabbit reached its quota. Wait for the vendor reset window, then start another review.${
      error.waitMs === undefined ? '' : ` The limit resets in about ${minutes(error.waitMs)}.`}`;
  }
  if (error.errorType === 'auth' || error.code === 'reauthentication_required') {
    return 'If the review used a connected account, reconnect it in Happier. If it used this machine’s own login, run `coderabbit auth login` on that machine. Then retry the review.';
  }
  return error.retryable === true
    ? 'CodeRabbit hit a temporary failure. Try the review again shortly.'
    : 'CodeRabbit could not complete the review. Check CLI authentication and service availability before retrying.';
}

/**
 * The run failure the host classifies for the account pool. A reached review limit (with its CLI wait) and the
 * paid-credits prompt are usage limits; CodeRabbit may meter the organization or workspace, so the scope stays
 * unknown (research-closed-source-agent-limits.md Agent 11 §1-3; sol-s3 §3.14).
 */
function failureDiagnostic(code: string, message: string, error: AgentError | undefined): PluginDiagnosticData {
  const limit = error?.errorType === 'rate_limit' || error?.errorType === 'rate_limit_exceeded'
    || (error?.errorType === 'action_required' && error.action === 'rerun_with_use_credits');
  if (limit) return { ...buildAgentProviderLimitDiagnostic({ message, limitCategory: 'usage_limit', retryAfterMs: error.waitMs ?? null }), code };
  if (error?.errorType === 'auth' || error?.code === 'reauthentication_required') return { ...buildAgentProviderAuthDiagnostic(message), code };
  return { code, severity: 'error', message };
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? redactReviewCommentSensitiveText(value.trim()) : undefined;
}

function line(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** CodeRabbit CLI 0.9.5: https://docs.coderabbit.ai/cli/agent-mode.
 * Only this external boundary interprets vendor events. Heartbeats never publish review content.
 */
export function createCodeRabbitAgentOutput(publish: (text: string) => void) {
  const decoder = new TextDecoder();
  const findings: ReviewFinding[] = [];
  const errors: AgentError[] = [];
  let pending: string[] = [];
  let invalid = false;
  let completion: AgentCompletion | null = null;

  const acceptLine = (raw: string) => {
    if (!raw.trim()) return;
    let event: Record<string, unknown> | null;
    try { event = record(JSON.parse(raw)); } catch { invalid = true; return; }
    if (!event || typeof event.type !== 'string') { invalid = true; return; }
    switch (event.type) {
      case 'finding': {
        const severity = typeof event.severity === 'string' && Object.hasOwn(SEVERITIES, event.severity)
          ? SEVERITIES[event.severity as keyof typeof SEVERITIES] : null;
        const comment = text(event.comment);
        const suggestion = text(event.codegenInstructions) ?? comment;
        const title = text(event.title) ?? comment?.split('\n')[0] ?? suggestion?.split('\n')[0];
        const filePath = text(event.fileName);
        const startLine = line(event.startLine);
        const endLine = line(event.endLine);
        if (!severity || !title || !filePath
          || (event.startLine !== undefined && startLine === undefined)
          || (event.endLine !== undefined && (endLine === undefined || (startLine !== undefined && endLine < startLine)))) {
          invalid = true; return;
        }
        const finding: ReviewFinding = { id: `coderabbit-${findings.length + 1}`, title, severity, category: 'correctness',
          summary: comment ?? suggestion ?? title, filePath,
          ...(startLine === undefined ? {} : { startLine }), ...(endLine === undefined ? {} : { endLine }),
          ...(suggestion ? { suggestion } : {}),
        };
        findings.push(finding);
        publish((findings.length === 1 ? '{"findings":[' : ',') + JSON.stringify(finding));
        return;
      }
      case 'complete': {
        if (event.status !== 'review_completed' && event.status !== 'review_skipped') { invalid = true; return; }
        for (const field of ['findings', 'unreviewedFileCount'] as const) {
          if (event[field] !== undefined && (typeof event[field] !== 'number' || !Number.isSafeInteger(event[field]) || event[field] < 0)) {
            invalid = true; return;
          }
        }
        const gate = record(event.gate);
        const gateStatus = gate?.status;
        if (gate && gateStatus !== 'passed' && gateStatus !== 'blocked' && gateStatus !== 'incomplete') {
          invalid = true; return;
        }
        const persistence = record(event.persistence);
        completion = { status: event.status,
          ...(typeof event.outcome === 'string' ? { outcome: event.outcome } : {}),
          ...(typeof event.findings === 'number' ? { findings: event.findings } : {}),
          ...(typeof event.unreviewedFileCount === 'number' ? { unreviewedFileCount: event.unreviewedFileCount } : {}),
          ...(event.reused === true ? { reused: true } : {}),
          ...(gateStatus === 'passed' || gateStatus === 'blocked' || gateStatus === 'incomplete' ? { gate: { status: gateStatus } } : {}),
          ...(persistence?.status === 'failed' ? { persistence: { status: 'failed' } } : {}),
        };
        return;
      }
      case 'error': {
        // `metadata.waitTime` is a server duration such as "4 minutes and 30 seconds" (CLI 0.9.5).
        const waitMs = parseCompactDurationMs(record(event.metadata)?.waitTime) ?? undefined;
        const code = identifier(event.code);
        errors.push({ errorType: identifier(event.errorType), ...(code ? { code } : {}),
          ...(typeof event.retryable === 'boolean' ? { retryable: event.retryable } : {}),
          ...(waitMs === undefined ? {} : { waitMs }) });
        return;
      }
      // With on-demand billing available and no --use-credits, CLI 0.9.5 asks for confirmation instead of
      // reporting the rate limit: {type:"action_required", action:"rerun_with_use_credits", ...}.
      case 'action_required': {
        const action = identifier(event.action);
        errors.push({ errorType: 'action_required', ...(action ? { action } : {}) });
        return;
      }
      // Context/status events and future informational types do not establish completion.
      default: return;
    }
  };
  const consume = (value: string) => {
    let start = 0;
    let end: number;
    while ((end = value.indexOf('\n', start)) !== -1) {
      pending.push(value.slice(start, end));
      acceptLine(pending.join(''));
      pending = [];
      start = end + 1;
    }
    if (start < value.length) pending.push(value.slice(start));
  };

  return {
    write(bytes: Uint8Array) { consume(decoder.decode(bytes, { stream: true })); },
    finish(exitCode: number | null, processFailure?: PluginDiagnosticData) {
      consume(decoder.decode());
      acceptLine(pending.join(''));
      pending = [];
      const terminal = completion as AgentCompletion | null;
      const invalidOutput = invalid || (errors.length === 0 && (!terminal || (terminal.findings !== undefined && terminal.findings !== findings.length)));
      const gateBlocked = exitCode === 2 && terminal?.gate?.status === 'blocked';
      const completed = !invalidOutput && errors.length === 0 && (exitCode === 0 || gateBlocked)
        && terminal !== null && terminal.outcome !== 'failed' && (terminal.unreviewedFileCount ?? 0) === 0
        && terminal.gate?.status !== 'incomplete';
      const reviewOutcome = completed ? 'complete' as const : findings.length > 0 ? 'partial' as const : 'failed' as const;
      const errorType = errors[0]?.errorType;
      const code = invalidOutput ? 'coderabbit_invalid_output'
        : errorType ? `coderabbit_${errorType}` : 'coderabbit_review_failed';
      const reported = `CodeRabbit reported ${findings.length === 0 ? 'no findings' : findings.length === 1 ? '1 finding' : `${findings.length} findings`}`;
      const summary = reviewOutcome === 'complete' ? `${reported}.`
        : reviewOutcome === 'partial' ? `${reported} before it stopped.` : 'CodeRabbit could not finish the review.';
      const details = [summary,
        terminal?.unreviewedFileCount ? `${terminal.unreviewedFileCount === 1 ? '1 file was' : `${terminal.unreviewedFileCount} files were`} not reviewed.` : undefined,
        terminal?.reused ? 'CodeRabbit reused an earlier review result.' : undefined,
        terminal?.gate?.status ? `Severity gate: ${terminal.gate.status}.` : undefined,
        terminal?.persistence?.status === 'failed' ? 'Local findings could not be saved. Check local storage permissions and free space.' : undefined,
        errors[0] ? errorGuidance(errors[0]) : undefined,
        invalidOutput ? 'CodeRabbit did not provide valid terminal review evidence.' : undefined,
        !completed && errors.length === 0 && !invalidOutput ? `CodeRabbit exited with code ${exitCode ?? 'unavailable'}.` : undefined,
      ].filter(Boolean).join('\n\n');
      const fields = JSON.stringify({ reviewOutcome, summary, overviewMarkdown: details, questions: [], assumptions: [],
        ...(reviewOutcome === 'failed' ? { error: { code: processFailure?.code ?? code } } : {}),
        ...(processFailure ? { diagnostics: [processFailure] } : {}),
        proposedComments: findings.map(finding => ({ findingId: finding.id, body: finding.summary,
          anchor: finding.startLine === undefined ? { kind: 'file', filePath: finding.filePath }
            : finding.endLine !== undefined && finding.endLine > finding.startLine
              ? { kind: 'range', filePath: finding.filePath, startLine: finding.startLine, endLine: finding.endLine }
              : { kind: 'line', filePath: finding.filePath, line: finding.startLine },
          severity: finding.severity === 'blocker' ? 'critical' : finding.severity === 'high' ? 'error' : finding.severity === 'medium' ? 'warning' : 'info',
          taxonomyIds: ['coderabbit.correctness'], tags: ['coderabbit'],
        })),
      });
      // Close the document started by the findings, or write it whole when there were none.
      publish((findings.length === 0 ? '{"findings":[],' : '],') + fields.slice(1));
      const diagnostic = failureDiagnostic(code, details, invalidOutput ? undefined : errors[0]);
      const partialDiagnostic = !invalidOutput && errors[0] ? diagnostic : processFailure;
      return {
        hasReviewResult: findings.length > 0 || (!invalidOutput && errors.length === 0 && terminal !== null),
        diagnostic,
        ...(reviewOutcome === 'partial' && partialDiagnostic ? { partialDiagnostic } : {}),
      };
    },
  };
}
