import { randomUUID } from 'node:crypto';

import { readUsageLimitIssueFailureIdentity, SessionSharedUsageLimitWaitV1Schema, SessionUsageLimitRecoveryResumePromptModeV1Schema, type SessionSharedUsageLimitWaitV1 } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { sameProviderAccountUsageResetClock } from '@happier-dev/protocol/connect/deriveProviderAccountUsagePace';
import type { SessionUsageLimitRecoveryResumePromptModeV1 } from '@happier-dev/protocol';
import type { UsageLimitRecoveryAdmissionV1 } from '@happier-dev/protocol/teams/managedDefaults';

import { notifyDaemonConnectedServiceRuntimeAuthFailure } from '@/daemon/controlClient';
import { logger as defaultLogger } from '@/ui/logger';

import { readUsageLimitPoolHold } from './ConnectedServiceRecoveryPolicy';
import { sanitizeConnectedServiceDiagnosticError } from './sanitizeConnectedServiceDiagnosticString';

import {
  resolveConnectedServiceRuntimeAuthFailureStatusMessage,
} from './resolveConnectedServiceRuntimeAuthFailureStatusMessage';
import {
  normalizeConnectedServiceRuntimeAuthRecoveryProjection,
  type ConnectedServiceRuntimeAuthRecoveryProjection,
  type ConnectedServiceRuntimeAuthRecoveryTranscriptEventV1,
} from './projection/connectedServiceRuntimeAuthRecoveryProjection';
import { sanitizeConnectedServiceRuntimeFailureClassification } from './sanitizeConnectedServiceRuntimeFailureClassification';
import type { ConnectedServiceRuntimeFailureClassification } from './types';
import { readRuntimeAuthFailureReportSourceIdentity } from './runtimeAuthFailureReportIdentity';

type RuntimeAuthFailureNotifyBody = Readonly<{
  reportId: string;
  sessionId: string;
  switchesThisTurn?: number;
  usageLimitRecoveryPreference?: UsageLimitRecoveryAdmissionV1;
  resumePromptMode?: SessionUsageLimitRecoveryResumePromptModeV1;
  classification: unknown;
  modelSourceFailure?: Readonly<{ runtimeIssueFingerprint: string; turnId: string }>;
  requestedSwitch?: true;
  usageLimitContinuation?: true;
  inputLocalId?: string;
  failedTurnId?: string;
}>;

type RuntimeAuthFailureNotifyOptions = Readonly<{
  timeoutMs?: number | null;
  signal?: AbortSignal;
  onJsonLine?: (value: unknown) => void;
}>;

type RuntimeAuthFailureNotify = (
  body: RuntimeAuthFailureNotifyBody,
  options?: RuntimeAuthFailureNotifyOptions,
) => Promise<unknown>;

type RuntimeAuthFailureLogger = Readonly<{
  debug: (message: string, error?: unknown) => void;
}>;

export type ConnectedServiceRuntimeAuthFailureDaemonReport = Readonly<{
  handled: boolean;
  report: unknown | null;
  statusCode: string | null;
  statusMessage: string | null;
  ok?: unknown;
  result?: unknown;
  errorCode?: unknown;
  recoveryReceipt?: Readonly<{
    reportId: string;
    attemptId: string;
  }>;
  resumePromptMode?: SessionUsageLimitRecoveryResumePromptModeV1;
  uxDiagnostic?: ConnectedServiceRuntimeAuthRecoveryProjection['uxDiagnostic'];
  projection?: ConnectedServiceRuntimeAuthRecoveryProjection;
}>;

// The local daemon owns recovery after accepting the report. A fixed
// caller deadline can only manufacture an ambiguous failure while healthy
// multi-session fan-out continues; process exit/caller cancellation still
// settles the underlying local transport.
export const CONNECTED_SERVICE_RUNTIME_AUTH_FAILURE_REPORT_TIMEOUT_MS = null;

// Join concurrent observations only. A settled report must never suppress a new
// failed Retry, even when the provider returns the same failure classification.
type InFlightRuntimeAuthReport = Readonly<{
  resetAtMs: number | null;
  result: Promise<ConnectedServiceRuntimeAuthFailureDaemonReport>;
}>;
const inFlightRuntimeAuthFailureReportsByStableKey = new Map<string, Set<InFlightRuntimeAuthReport>>();

export function resetConnectedServiceRuntimeAuthFailureReportDedupeForTests(): void {
  inFlightRuntimeAuthFailureReportsByStableKey.clear();
}

function readRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : null;
}

function readResumePromptMode(value: unknown): SessionUsageLimitRecoveryResumePromptModeV1 | null {
  const parsed = SessionUsageLimitRecoveryResumePromptModeV1Schema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function readRuntimeAuthRecoveryReceipt(value: unknown): Readonly<{
  reportId: string;
  attemptId: string;
}> | null {
  const record = readRecord(value);
  const reportId = record?.reportId;
  const attemptId = record?.attemptId;
  if (
    typeof reportId !== 'string'
    || reportId.length < 1
    || reportId.length > 256
    || typeof attemptId !== 'string'
    || attemptId.length < 1
    || attemptId.length > 256
  ) {
    return null;
  }
  return { reportId, attemptId };
}

// Prefer the recorded failure. Older reports without it can only compare clocks
// within the existing coalescing scope and while the first report is in flight.
function buildStableRuntimeAuthFailureReportDedupeKey(input: Readonly<{
  sessionId: string;
  switchesThisTurn: number;
  resumePromptMode?: SessionUsageLimitRecoveryResumePromptModeV1;
  classification: ConnectedServiceRuntimeFailureClassification;
  requestedSwitch?: true;
  failedTurnId?: string;
}>): string {
  const { classification } = input;
  const { runtimeIssueFingerprint, ...source } = readRuntimeAuthFailureReportSourceIdentity(classification);
  return JSON.stringify({
    sessionId: input.sessionId,
    switchesThisTurn: input.switchesThisTurn,
    ...(input.failedTurnId ? { failedTurnId: input.failedTurnId } : {}),
    kind: classification.kind ?? null,
    ...source,
    failure: runtimeIssueFingerprint ? readUsageLimitIssueFailureIdentity(runtimeIssueFingerprint) : null,
    limitCategory: classification.limitCategory ?? null,
    providerLimitId: classification.providerLimitId ?? null,
    failingAccessTokenFingerprint: classification.failingAccessTokenFingerprint ?? null,
    recoveryActionKind: classification.recoveryAction?.kind ?? null,
    rejectedInput: classification.rejectedInput ?? null,
    resumePromptMode: input.resumePromptMode ?? null,
    requestedSwitch: input.requestedSwitch ?? false,
  });
}

export async function reportConnectedServiceRuntimeAuthFailureToDaemon(input: Readonly<{
  sessionId: string;
  switchesThisTurn?: number;
  usageLimitRecoveryPreference?: UsageLimitRecoveryAdmissionV1;
  resumePromptMode?: unknown;
  classification: unknown;
  modelSourceFailure?: Readonly<{ runtimeIssueFingerprint: string; turnId: string }>;
  requestedSwitch?: true;
  usageLimitContinuation?: true;
  inputLocalId?: string;
  failedTurnId?: string;
  signal?: AbortSignal;
  onScopedWaitScheduled?: (event: ConnectedServiceRuntimeAuthRecoveryTranscriptEventV1, attemptId: string) => void;
  onScopedWaitPresentation?: (wait: SessionSharedUsageLimitWaitV1 | null, attemptId: string) => void;
  notify?: RuntimeAuthFailureNotify;
  logger?: RuntimeAuthFailureLogger;
  logPrefix?: string;
  createReportId?: () => string;
}>): Promise<ConnectedServiceRuntimeAuthFailureDaemonReport> {
  const notify = input.notify ?? notifyDaemonConnectedServiceRuntimeAuthFailure;
  const logger = input.logger ?? defaultLogger;
  const logPrefix = input.logPrefix ?? '[connected-services]';
  const resumePromptMode = readResumePromptMode(input.resumePromptMode);
  const sanitizedClassification = sanitizeConnectedServiceRuntimeFailureClassification(input.classification);
  if (!sanitizedClassification) {
    logger.debug(`${logPrefix} Dropped connected-service runtime auth failure report with malformed classification`);
    return {
      handled: false,
      report: null,
      statusCode: null,
      statusMessage: null,
      ...(resumePromptMode ? { resumePromptMode } : {}),
    };
  }
  const reportedServiceId = sanitizedClassification.serviceId;
  const waitsForAccountReset = !input.requestedSwitch && readUsageLimitPoolHold({
    kind: sanitizedClassification.kind,
    quotaScope: sanitizedClassification.quotaScope,
    usageLimitRecoveryPreference: input.usageLimitRecoveryPreference,
  }) === 'wait';
  const reportBody: RuntimeAuthFailureNotifyBody = {
    reportId: input.createReportId?.() ?? `runtime-auth-report:${randomUUID()}`,
    sessionId: input.sessionId,
    switchesThisTurn: input.switchesThisTurn ?? 0,
    ...(resumePromptMode ? { resumePromptMode } : {}),
    classification: sanitizedClassification,
    ...(input.modelSourceFailure ? { modelSourceFailure: input.modelSourceFailure } : {}),
    ...(input.requestedSwitch ? { requestedSwitch: true as const } : {}),
    ...(input.usageLimitContinuation ? { usageLimitContinuation: true as const } : {}),
    ...(input.usageLimitRecoveryPreference === undefined ? {} : { usageLimitRecoveryPreference: input.usageLimitRecoveryPreference }),
    ...(input.inputLocalId ? { inputLocalId: input.inputLocalId } : {}),
    ...(input.failedTurnId ? { failedTurnId: input.failedTurnId } : {}),
  };

  async function performReport(): Promise<ConnectedServiceRuntimeAuthFailureDaemonReport> {
    try {
      const report = await notify(reportBody, {
        timeoutMs: CONNECTED_SERVICE_RUNTIME_AUTH_FAILURE_REPORT_TIMEOUT_MS,
        ...(input.signal ? { signal: input.signal } : {}),
        ...(input.onScopedWaitScheduled || input.onScopedWaitPresentation ? { onJsonLine(value: unknown) {
          const frame = readRecord(value);
          const receipt = readRuntimeAuthRecoveryReceipt(frame?.recoveryReceipt);
          if (receipt?.reportId !== reportBody.reportId) return;
          if (input.onScopedWaitPresentation && frame?.ok === true) {
            const wait = SessionSharedUsageLimitWaitV1Schema.safeParse(frame.scopedWaitPresentation);
            if (wait.success && wait.data.runtimeAuthRecoveryAttemptId === receipt.attemptId) {
              input.onScopedWaitPresentation(wait.data, receipt.attemptId);
            } else if (frame.scopedWaitPresentation === null) {
              input.onScopedWaitPresentation(null, receipt.attemptId);
            }
          }
          if (input.onScopedWaitScheduled) {
            const projection = normalizeConnectedServiceRuntimeAuthRecoveryProjection({ report: value, statusNote: null });
            if (projection.transcriptEvent?.status === 'retry_scheduled') {
              input.onScopedWaitScheduled(projection.transcriptEvent, receipt.attemptId);
            }
          }
        } } : {}),
      });
      const statusNote = resolveConnectedServiceRuntimeAuthFailureStatusMessage(report, reportedServiceId, waitsForAccountReset);
      const projection = normalizeConnectedServiceRuntimeAuthRecoveryProjection({
        report,
        statusNote,
      });
      const reportRecord = readRecord(report);
      const recoveryReceipt = readRuntimeAuthRecoveryReceipt(reportRecord?.recoveryReceipt);
      return {
        handled: projection.handled,
        report,
        statusCode: projection.statusCode,
        statusMessage: projection.statusMessage,
        ...(Object.prototype.hasOwnProperty.call(reportRecord ?? {}, 'ok') ? { ok: reportRecord?.ok } : {}),
        ...(Object.prototype.hasOwnProperty.call(reportRecord ?? {}, 'result') ? { result: reportRecord?.result } : {}),
        ...(Object.prototype.hasOwnProperty.call(reportRecord ?? {}, 'errorCode') ? { errorCode: reportRecord?.errorCode } : {}),
        ...(recoveryReceipt ? { recoveryReceipt } : {}),
        ...(resumePromptMode ? { resumePromptMode } : {}),
        ...(projection.uxDiagnostic ? { uxDiagnostic: projection.uxDiagnostic } : {}),
        projection,
      };
    } catch (error) {
      logger.debug(`${logPrefix} Failed to report connected-service runtime auth failure to daemon (non-fatal): ${sanitizeConnectedServiceDiagnosticError(error)}`);
      return {
        handled: false,
        report: null,
        statusCode: null,
        statusMessage: null,
        ...(resumePromptMode ? { resumePromptMode } : {}),
      };
    }
  }

  const stableDedupeKey = buildStableRuntimeAuthFailureReportDedupeKey({
    sessionId: input.sessionId,
    switchesThisTurn: input.switchesThisTurn ?? 0,
    ...(resumePromptMode ? { resumePromptMode } : {}),
    classification: sanitizedClassification,
    ...(input.failedTurnId ? { failedTurnId: input.failedTurnId } : {}),
    ...(input.requestedSwitch ? { requestedSwitch: true as const } : {}),
  });
  const resetAtMs = sanitizedClassification.runtimeIssueFingerprint ? null : sanitizedClassification.resetsAtMs ?? null;
  const reports = inFlightRuntimeAuthFailureReportsByStableKey.get(stableDedupeKey) ?? new Set<InFlightRuntimeAuthReport>();
  const inFlight = [...reports].find(report => sameProviderAccountUsageResetClock(report.resetAtMs, resetAtMs));
  if (inFlight) {
    logger.debug(`${logPrefix} Joined in-flight connected-service runtime auth failure report`);
    return await inFlight.result;
  }
  const report = { resetAtMs, result: performReport() };
  reports.add(report);
  inFlightRuntimeAuthFailureReportsByStableKey.set(stableDedupeKey, reports);
  try {
    return await report.result;
  } finally {
    reports.delete(report);
    if (reports.size === 0 && inFlightRuntimeAuthFailureReportsByStableKey.get(stableDedupeKey) === reports) {
      inFlightRuntimeAuthFailureReportsByStableKey.delete(stableDedupeKey);
    }
  }
}
