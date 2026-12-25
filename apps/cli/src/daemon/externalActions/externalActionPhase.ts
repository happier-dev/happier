import { isCancel } from 'axios';
import { logger } from '@/ui/logger';
import { isWebLatencyTraceEnabled, timeApprovalPhase } from './webLatencyTrace';
import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ActionStartDiagnosticV1 } from '@happier-dev/protocol/actions/executor/actionStartDiagnostics';
import { ExternalActionRequestIdV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ExternalActionPreOpenFailureCodeSchema, type ExternalActionPreOpenFailureCode } from '@happier-dev/protocol/actions/externalActionHttpError';
import { REPORTS_BOARD_DIGEST_ACTION_ID_V1 } from '@happier-dev/protocol/reports/reportDigestActionV1';
import { isManagedEnrollmentPolicyChildActionIdV1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { readRequesterHomeActionFailure } from '@/daemon/sessionEncryption/requesterCurrentness';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { parseActionExecuteFailure, projectActionFailureCauseV1, readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { PluginHttpTraceDiagnostic } from '@happier-dev/cli-common/plugins/http';
import type { TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import type { CurrentIntentMismatchV1 } from '@happier-dev/protocol/actions/executor/approvalReview';
import { resolveCliRuntimeRootPath } from '@/packagedRuntime/assets/resolveCliRuntimeAssetPath';
import { SignedHomeAuthorizationHttpError } from '@/api/client/homeAuthorizationHttpFailure';

const innerStageContext = new AsyncLocalStorage<Readonly<{ actionId: string; rootRequestId: string }>>();

/** UUID-qualified correlation for the existing API diagnostics. */
export function readTracedExternalActionRootRequestId(): string | undefined {
  return innerStageContext.getStore()?.rootRequestId;
}

export type ExternalActionInnerDiagnostic = Readonly<PluginHttpTraceDiagnostic & {
  artifactId?: string;
  approvalStatus?: TargetActionApprovalRequestV1['status'] | null;
  invocationId?: string;
  claimAttemptId?: string;
  claimOccurrenceId?: string;
  claimProducerPid?: number;
  claimProducerKind?: 'daemon' | 'cli';
  claimAbsent?: boolean;
  declarationChanged?: boolean;
  occurrenceChanged?: boolean;
  accountChanged?: boolean;
  availabilityChanged?: boolean;
  collectionId?: string;
  collectionPreparationTriggerKind?: 'declaration-publication' | 'collection-operation' | 'explicit-candidate';
}>;

/** File-only refusal categories reuse the active request correlation, never its operands. */
export function logExternalActionCurrentIntentMismatch(field: CurrentIntentMismatchV1['field'],
  diagnostic?: Readonly<{ lookupBranch: 'account_confirmation'; hasConfirmation: boolean; hasApproval: boolean }>): void {
  try { logger.warnLocalFile('[PluginAction] Current intent refused', {
    ...innerStageContext.getStore(), code: 'plugin_action_current_intent_mismatch', field, ...diagnostic,
  }); } catch { /* File diagnostics cannot change admission. */ }
}

/**
 * Host-only phase facts; never pass plugin input, results, URLs or thrown values.
 * Outside a traced Action the record names no Action rather than guessing one.
 */
export function traceExternalActionInnerStage(stage: string,
  diagnostic: ExternalActionInnerDiagnostic & Readonly<{ elapsedMs?: number }> = {}): void {
  if (!isWebLatencyTraceEnabled()) return;
  try {
    logger.debugLocalFile('[external-action-stage]', {
      ...innerStageContext.getStore(), stage, ...diagnostic,
    });
  } catch { /* Diagnostic failure cannot change execution. */ }
}

export async function runTracedExternalActionInnerStage<T>(stage: string, operation: () => T | Promise<T>,
  diagnostic: ExternalActionInnerDiagnostic = {}): Promise<T> {
  if (!isWebLatencyTraceEnabled()) return await operation();
  const started = performance.now();
  traceExternalActionInnerStage(`${stage}.begin`, diagnostic);
  try { return await operation(); }
  finally { traceExternalActionInnerStage(`${stage}.end`, { ...diagnostic, elapsedMs: performance.now() - started }); }
}

function isUuidDiagnosticRequestId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(value);
}

/** Ordinary CLI input uses an opaque UUID. Authored request ids can contain private text. */
export function readSessionInputAdmissionDiagnostic(input: Readonly<{
  actionId: unknown; requestId: unknown; accountEncryptionMode?: 'plain' | 'e2ee';
}>) {
  if (input.actionId !== 'session.message.send' || !isUuidDiagnosticRequestId(input.requestId)) return undefined;
  return { requestId: input.requestId, actionId: 'session.message.send', accountEncryptionMode: input.accountEncryptionMode };
}

function isTracedRequest(actionId: unknown, rootRequestId: unknown): boolean {
  const validRequestId = ExternalActionRequestIdV1Schema.safeParse(rootRequestId).success;
  return validRequestId && (actionId === 'session.spawn_new'
    || (actionId === 'session.stop' || actionId === 'session.archive' || actionId === 'session.unarchive'
      || actionId === 'session.status.get' || actionId === 'plugins.list' || actionId === 'action.invoke'
      || typeof actionId === 'string' && isManagedEnrollmentPolicyChildActionIdV1(actionId)
      || isWebLatencyTraceEnabled()
        && (actionId === 'session.message.send' || actionId === 'approval.request.decide' || actionId === 'projects.script.run' || actionId === 'projects.compute.exec'
          || actionId === 'projects.inspect' || actionId === 'localServices.launcher.start'
          || actionId === REPORTS_BOARD_DIGEST_ACTION_ID_V1
          || actionId === 'projects.worker.status' || actionId === 'projects.service.relocate'
          || actionId === 'machines.provisioners.list' || actionId === 'machines.provisioners.check' || actionId === 'machines.provisioners.options'))
      && isUuidDiagnosticRequestId(rootRequestId));
}

/** Same UUID-qualified, content-free trace for host and contributed Action work. */
export async function runTracedExternalActionStage<T>(actionId: string, rootRequestId: unknown, stage: string,
  operation: () => T | Promise<T>): Promise<T> {
  // Socket RPC owns this prefix; retain its UUID so completion records join.
  const requestId = typeof rootRequestId === 'string' ? rootRequestId.replace(/^rpc_/u, '') : rootRequestId;
  traceExternalActionStage(actionId, requestId, `${stage}.begin`);
  try {
    return await (isWebLatencyTraceEnabled() && typeof requestId === 'string'
      && isTracedRequest(actionId, requestId)
      ? innerStageContext.run({ actionId, rootRequestId: requestId }, () => timeApprovalPhase(`approval.${stage}`, operation))
      : timeApprovalPhase(`approval.${stage}`, operation));
  }
  finally { traceExternalActionStage(actionId, requestId, `${stage}.end`); }
}

/** Correlates diagnosed admission paths without caller content. */
export function traceExternalActionStage(actionId: unknown, rootRequestId: unknown, stage: string, transportRequestId?: string,
  diagnostic?: Pick<ActionStartDiagnosticV1, 'phase' | 'elapsedMs'>): void {
  if (!isTracedRequest(actionId, rootRequestId)) return;
  try {
    const diagnosticTransportRequestId = transportRequestId?.replace(/^rpc_/u, '');
    logger.debugLocalFile('[external-action-stage]', { actionId, rootRequestId, stage,
      ...(diagnostic ? { phase: diagnostic.phase,
        ...(diagnostic.elapsedMs !== undefined ? { elapsedMs: diagnostic.elapsedMs } : {}) } : {}),
      ...(isUuidDiagnosticRequestId(diagnosticTransportRequestId)
        ? { transportRequestId: diagnosticTransportRequestId } : {}) });
  } catch { /* Diagnostics cannot change the Action outcome. */ }
}

export function createExternalActionStartDiagnosticRecorder(actionId: unknown, rootRequestId: unknown,
  machineId: string, transportRequestId?: string): ((event: ActionStartDiagnosticV1) => void) | undefined {
  if (!isTracedRequest(actionId, rootRequestId)) return undefined;
  return event => {
    traceExternalActionStage(actionId, rootRequestId, 'action_execution.phase', transportRequestId,
      { phase: event.phase, ...(event.elapsedMs !== undefined ? { elapsedMs: event.elapsedMs } : {}) });
    if (event.refusalReason) refuseExternalActionPhase(event.phase, machineId, undefined, {
      requestId: String(rootRequestId), refusalBranch: event.refusalReason,
    });
  };
}

export type ExternalActionPhaseFailure = Readonly<{
  ok: false;
  phase: string;
  errorClass: string;
  message: string;
  executionFailure?: ActionExecuteFailure & Readonly<{ errorCode: ExternalActionPreOpenFailureCode }>;
}>;

type ModuleSourceLocation = Readonly<{ file: string; line: number; column?: number }>;
type PhaseErrorLocation =
  | Readonly<{ kind: 'module_link'; missingExport: string } & ModuleSourceLocation>
  | Readonly<{ kind: 'module_parse' } & Partial<ModuleSourceLocation>>;

function readSourcePosition(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** Node can prefix an ESM loader stack with a source location and a source excerpt. */
function readModuleSourceLocation(sourcePrelude: string): ModuleSourceLocation | undefined {
  const pointer = /^(file:\/\/\/[^\r\n]+?):(\d+)(?::(\d+))?\r?\n/u.exec(sourcePrelude);
  if (!pointer) return undefined;
  const url = new URL(pointer[1]);
  if (url.search || url.hash) return undefined;
  const packageRoot = resolveCliRuntimeRootPath();
  const workspaceRoot = resolve(packageRoot, '../..');
  const root = relative(workspaceRoot, packageRoot) === ['apps', 'cli'].join(sep)
    && existsSync(resolve(workspaceRoot, 'pnpm-workspace.yaml')) ? workspaceRoot : packageRoot;
  const localPath = relative(root, fileURLToPath(url));
  const segments = localPath.split(sep);
  if (isAbsolute(localPath) || segments.some(segment => segment === '.' || segment === '..'
    || !/^[\w.+-]+$/u.test(segment))) return undefined;
  const file = segments.join('/');
  if (!/\.(?:[cm]?js|[cm]?ts|tsx)$/u.test(file)) return undefined;
  const line = readSourcePosition(Number(pointer[2]));
  if (line === undefined) return undefined;
  const caret = /\n([ \t]*)\^+\r?\n?$/u.exec(sourcePrelude);
  const column = pointer[3] === undefined ? (caret ? caret[1].length + 1 : undefined) : readSourcePosition(Number(pointer[3]));
  return column === undefined ? { file, line } : { file, line, column };
}

function readFramelessModuleErrorLocation(error: unknown): PhaseErrorLocation | undefined {
  try {
    if (!(error instanceof SyntaxError)) return undefined;
    const { stack, message } = error;
    if (typeof stack !== 'string' || typeof message !== 'string') return undefined;
    const header = `SyntaxError: ${message}\n`;
    const headerStart = stack.startsWith(header) ? 0 : stack.lastIndexOf(`\n${header}`) + 1;
    if (!stack.startsWith(header, headerStart)) return undefined;
    const frame = stack.slice(headerStart + header.length).split('\n', 1)[0];
    const sourcePrelude = stack.slice(0, headerStart);
    if (/^ +at compileSourceTextModule \(node:internal\/modules\/esm\/utils:\d+:\d+\)$/u.test(frame)) {
      const line = readSourcePosition('lineNumber' in error ? error.lineNumber : undefined);
      const column = readSourcePosition('columnNumber' in error ? error.columnNumber : undefined);
      return { kind: 'module_parse', ...(line === undefined ? {} : { line }), ...(column === undefined ? {} : { column }),
        ...readModuleSourceLocation(sourcePrelude) };
    }
    // Node renames this function between versions; its own loader file is the proof.
    if (!/^ +at [\w.#]*[iI]nstantiate\w* \(node:internal\/modules\/esm\/module_job:\d+:\d+\)$/u.test(frame)) return undefined;
    // The requested specifier can contain arbitrary URL/input data. Project
    // only the source file under the running CLI root and an identifier.
    const missingExport = /^The requested module '[^'\r\n]+' does not provide an export named '([\p{ID_Start}_$][\p{ID_Continue}$]*)'$/u.exec(message)?.[1];
    const location = missingExport === undefined ? undefined : readModuleSourceLocation(sourcePrelude);
    if (location && missingExport !== undefined) return { kind: 'module_link', ...location, missingExport };
  } catch { /* Invalid URLs or hostile accessors leave the failure redacted. */ }
  return undefined;
}

/** Private diagnostics must not serialize a thrown value, even a Zod or HTTP Error. */
export function refuseExternalActionPhase(phase: string, machineId: string | undefined, error?: unknown,
  witness?: Readonly<{ requestId?: string; actionId?: string; refusalBranch?: string; httpStatus?: number;
    accountEncryptionMode?: 'plain' | 'e2ee'; observedAccountEncryptionMode?: 'plain' | 'e2ee'; envelopeVersion?: 1 | 2 }>): ExternalActionPhaseFailure {
  const diagnostic = error === undefined ? undefined : readUnexpectedActionErrorDiagnosticV1(error);
  const errorClass = diagnostic?.errorClass ?? 'PhaseRefused';
  let message = error === undefined ? 'External Action phase refused' : 'External Action phase threw (details redacted)';
  // Preserve the useful Mini-migration discriminator without retaining an
  // arbitrary expression, path, credential or value from a runtime message.
  try {
    if (error instanceof TypeError) {
      const method = /\.(optional|nullable|extend|merge|partial|required|passthrough|strict|pick|omit|refine|transform|default) is not a function$/u.exec(error.message)?.[1];
      if (method) message = `Schema .${method} is not a function`;
    }
  } catch { /* Thrown values can have hostile prototype or message accessors. */ }
  const typedFailure = parseActionExecuteFailure(error);
  const executionFailure: ExternalActionPhaseFailure['executionFailure'] = error instanceof SignedHomeAuthorizationHttpError
    ? { ...error.failure, errorCode: error.code }
    : readRequesterHomeActionFailure(error)
    ?? (typedFailure && (typedFailure.errorCode === 'credential_scope_denied' || typedFailure.errorCode === 'invalid_token')
      ? { ...typedFailure, errorCode: typedFailure.errorCode }
    : typedFailure?.errorCode === 'internal_error' && typedFailure.failureCause
      ? { ok: false, errorCode: 'internal_error', error: 'internal_error', failureCause: typedFailure.failureCause }
      : undefined);
  const failure = { ok: false as const, phase, errorClass, message,
    ...(executionFailure ? { executionFailure } : {}) };
  // File-only: no terminal output or remote diagnostic payload. Logging cannot
  // change the existing public refusal if the filesystem is unavailable.
  const errorLocation = diagnostic?.errorClass === 'SyntaxError' && diagnostic.stackFrames.length === 0
    ? readFramelessModuleErrorLocation(error) : undefined;
  try { logger.warnLocalFile('[external-action-phase]', { ...(machineId !== undefined ? { machineId } : {}), phase, errorClass, message,
    ...diagnostic,
    ...(errorLocation ? { errorLocation } : {}),
    ...(witness?.httpStatus !== undefined ? { httpStatus: witness.httpStatus } : {}),
    ...(witness?.actionId ? { actionId: witness.actionId } : {}),
    ...(witness?.requestId ? { requestId: witness.requestId } : {}),
    ...(witness?.accountEncryptionMode ? { accountEncryptionMode: witness.accountEncryptionMode } : {}),
    ...(witness?.observedAccountEncryptionMode ? { observedAccountEncryptionMode: witness.observedAccountEncryptionMode } : {}),
    ...(witness?.envelopeVersion ? { envelopeVersion: witness.envelopeVersion } : {}),
    ...(witness?.refusalBranch ? { refusalBranch: witness.refusalBranch } : {}) }); } catch { /* Best effort. */ }
  return failure;
}

/** Match the local lifetime or an abort reported by a transport using that lifetime. */
export function isExternalActionRequestAbort(error: unknown, signal?: AbortSignal): boolean {
  return signal?.aborted === true && (error === signal.reason || isCancel(error)
    || (error instanceof Error && error.name === 'AbortError'));
}

/** Keep a masked boundary failure typed until its owner maps it to the public result. */
export async function runExternalActionPhase<T>(phase: string, machineId: string, operation: () => T | Promise<T>, signal?: AbortSignal): Promise<
  Readonly<{ ok: true; value: NonNullable<T> }> | ExternalActionPhaseFailure
> {
  try {
    signal?.throwIfAborted();
    const value = await timeApprovalPhase(`approval.external.${phase}`, operation);
    return value === null || value === undefined || value === false
      ? refuseExternalActionPhase(phase, machineId)
      : { ok: true, value };
  } catch (error) {
    const cancelled = isExternalActionRequestAbort(error, signal);
    const failure = refuseExternalActionPhase(phase, machineId, error);
    if (failure.executionFailure) return failure;
    if (cancelled) return { ...failure, executionFailure: { ok: false, errorCode: 'cancelled', error: 'cancelled', effectAttempted: false } };
    if (phase !== 'requester_prepare') return failure;

    // No Action ciphertext has been opened. Forward only the bounded code
    // and sanitized cause that the daemon relay can carry before open.
    const declared = parseActionExecuteFailure(error);
    const code = ExternalActionPreOpenFailureCodeSchema.safeParse(declared?.errorCode);
    const errorCode = code.success ? code.data : 'internal_error';
    return { ...failure, executionFailure: { ok: false, errorCode, error: errorCode,
      failureCause: projectActionFailureCauseV1(error, 'requester.prepare') } };
  }
}
