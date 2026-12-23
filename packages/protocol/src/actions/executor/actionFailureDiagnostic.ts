import { core } from '../../zodRuntimePolicy.js';
import { projectActionFailureCauseV1, readUnexpectedActionErrorDiagnosticV1, type ActionFailureCauseV1, type ActionExecuteFailure } from '../actionExecutionResult.js';
import { redactBugReportSensitiveText } from '../../bugs/reports/redaction.js';

/** In-process diagnostics are deliberately absent from JSON and public failure projection. */
// Author plugins may bundle their own SDK copy in this same process.
const outputDiagnostic = Symbol.for('happier.actionOutputDiagnostic');
export type ActionOutputDiagnostic = Readonly<{
  source: string;
  requestId?: string;
  phase?: string;
  causeKind?: ActionFailureDiagnosticInput['causeKind'];
  exception?: Readonly<{ errorClass: string; message: string }>;
  issues: readonly Readonly<{ path: readonly (string | number)[]; code: string; expected?: string }>[];
  failureCause?: ActionFailureCauseV1;
}>;
type DiagnosticCarrier = { [outputDiagnostic]?: ActionOutputDiagnostic };
type DiagnosticFailure = ActionExecuteFailure & DiagnosticCarrier;
export type ActionFailureDiagnosticInput = Readonly<{
  phase: string;
  causeKind: 'not_found' | 'already_deleted' | 'target_unreachable' | 'binding_missing' | 'native_failure'
    | 'access_denied' | 'server_mismatch' | 'feature_disabled' | 'incomplete' | 'client_required';
  error?: unknown;
}>;

/** Diagnostic prose stays on the private carrier; only the canonical redactor sees it. */
export function withActionFailureDiagnostic<T extends object>(value: T, input: ActionFailureDiagnosticInput,
  record?: (diagnostic: ActionOutputDiagnostic) => void,
): T {
  const carried = readActionOutputDiagnostic(input.error) ?? readActionOutputDiagnostic(value);
  let exception: ActionOutputDiagnostic['exception'];
  try {
    if (input.error instanceof Error) exception = {
      errorClass: readUnexpectedActionErrorDiagnosticV1(input.error).errorClass,
      message: redactBugReportSensitiveText(input.error.message),
    };
  } catch { /* A diagnostic accessor cannot replace the original refusal. */ }
  const diagnostic: ActionOutputDiagnostic = { source: input.phase, issues: [], phase: input.phase, causeKind: input.causeKind,
    ...(exception ? { exception } : {}), ...carried };
  const result = attachDiagnostic(value, diagnostic);
  try { record?.(diagnostic); } catch { /* Logging cannot replace the original refusal. */ }
  return result;
}

/** Output diagnostics retain only reported schema paths/codes, including union branches. */
function projectOutputIssues(error: core.$ZodError): ActionOutputDiagnostic['issues'] {
  const project = (issue: core.$ZodIssue, parent: readonly (string | number)[]): ActionOutputDiagnostic['issues'] => {
    const path = [...parent, ...issue.path.filter((part): part is string | number => typeof part === 'string' || typeof part === 'number')];
    return [{ path, code: issue.code }, ...(issue.code === 'invalid_union'
      ? issue.errors.flatMap(branch => branch.flatMap(child => project(child, path))) : [])];
  };
  return error.issues.flatMap(issue => project(issue, []));
}

/** Terminal boundary failures retain closed cause facts without exception prose. */
export function withActionFailureCauseDiagnostic<T extends object>(value: T, error: unknown, phase: string): T {
  return attachDiagnostic(value, readActionOutputDiagnostic(error) ?? readActionOutputDiagnostic(value)
    ?? (error instanceof core.$ZodError
      ? { source: phase, phase, issues: projectOutputIssues(error) }
      : { source: phase, phase, issues: [], failureCause: projectActionFailureCauseV1(error, phase) }));
}

/** Parsing public fields must not erase the already-projected in-process diagnosis. */
export function carryActionFailureDiagnostic<T extends object>(value: T, from: unknown,
  options?: Readonly<{ enumerable: true }>,
): T {
  const diagnostic = readActionOutputDiagnostic(from);
  if (!diagnostic) return value;
  return attachDiagnostic(value, diagnostic, options?.enumerable);
}

function attachDiagnostic<T extends object>(value: T, diagnostic: ActionOutputDiagnostic, enumerable = false): T & DiagnosticCarrier {
  // Strict JSON admits non-enumerable host sidecars; public members stay unchanged.
  return Object.defineProperty(value instanceof Error ? value : { ...value }, outputDiagnostic,
    { value: diagnostic, configurable: true, enumerable });
}

export function readActionOutputDiagnostic(value: unknown): ActionOutputDiagnostic | undefined {
  try {
    if (!value || typeof value !== 'object') return undefined;
    const direct = (value as DiagnosticFailure)[outputDiagnostic];
    if (direct) return direct;
    const cause = value instanceof Error ? value.cause : undefined;
    return cause && typeof cause === 'object' ? (cause as DiagnosticFailure)[outputDiagnostic] : undefined;
  } catch { return undefined; }
}

/** One output-failure owner, sharing the hidden schema cause carrier. */
export function invalidActionOutputFailure(error?: core.$ZodError, source = 'action.output', thrown?: unknown,
  options?: Readonly<{ issuePaths: 'omit' }>,
): DiagnosticFailure {
  const failure = withActionFailureCauseDiagnostic({ ok: false as const,
    errorCode: 'invalid_action_output', error: 'invalid_action_output' }, error, source);
  const diagnostic = readActionOutputDiagnostic(failure)!;
  // External record keys are response content; those readers deliberately omit paths.
  const issues = error ? diagnostic.issues.map(({ path, code }) => ({
    path: options?.issuePaths === 'omit' ? [] : path, code })) : [];
  // Preserve the existing public failure and enumerable-symbol propagation through native adapters.
  return attachDiagnostic(failure, { source, issues,
    ...(thrown === undefined ? {} : { failureCause: projectActionFailureCauseV1(thrown, source) }) }, true);
}
