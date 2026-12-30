import {
  buildUsageLimitIssueFingerprint,
  ConnectedServiceCredentialRevisionV1Schema,
  SESSION_OPEN_URL_ACTION_LABEL_KEYS,
  type SessionOpenUrlActionV1,
  type SessionRuntimeIssueV1,
} from '@happier-dev/protocol';
import type { StopReason } from '@agentclientprotocol/sdk';
import type { ConnectedServiceRuntimeFailureClassification, ConnectedServiceRuntimeFailureInput } from '@/daemon/connectedServices/runtimeAuth/types';
import type { AcpRuntimeSessionClient } from '@/agent/acp/sessionClient';
import { findConnectedServiceChildSelection } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { reportConnectedServiceRuntimeAuthFailureToDaemon } from '@/daemon/connectedServices/runtimeAuth/reportConnectedServiceRuntimeAuthFailureToDaemon';
import { projectConnectedServiceRuntimeAuthRecoveryReport } from '@/daemon/connectedServices/runtimeAuth/projection/connectedServiceRuntimeAuthRecoverySessionEvent';
import { parseProviderResetAt } from '@/daemon/connectedServices/quotas/normalization';
import { logger } from '@/ui/logger';
import { readAgyTurnErrorRecord } from '../acp/readAgyTurnErrorRecord';
import type { TurnFailureContinuation } from '@/agent/runtime/session/recoverableTurnFailurePolicy';

type Kind = ConnectedServiceRuntimeFailureClassification['kind'];
type LimitCategory = NonNullable<ConnectedServiceRuntimeFailureClassification['limitCategory']>;
/** `linkAction`: the failure text carries the link that resolves it, offered with this label. */
type NativeFailure = Readonly<{ kind: Kind; limitCategory: LimitCategory; quotaScope: 'account' | 'organization' | 'model'; linkAction?: Readonly<{ labelKey?: string }> }>;

/**
 * `agy acp` reports no structured error for a failed turn: it sends one assistant chunk
 * `\n⚠ <error>\n` and answers `session/prompt` with `end_turn` (observed on 1.5.18 for an
 * invalid API key and an executor failure), except an exhausted quota, which ends with the stop
 * reason `refusal`. The Google API error behind the chunk, with its ErrorInfo reason, reset fields
 * and verification link, is recorded as the conversation's last step (`readAgyTurnErrorRecord`).
 */
const FAILURE_RECORD = /(?:^|\n)⚠ ([^\n]+)\s*$/u;
/** CLI notice lines that share the `⚠` rendering but end a finished turn (changelog literal). */
const NOTICE_RECORD = /^The .+ plugin needs you to sign in\. Open \/plugin to sign in\.$/u;

/** Matched against the failure text, in order. Messages are the CLI's own literals (binary + changelog). */
const NATIVE_FAILURES: ReadonlyArray<readonly [RegExp, NativeFailure]> = [
  // Observed: Gemini API executor error carrying google.rpc.ErrorInfo reason API_KEY_INVALID.
  [/\breason:API_KEY_INVALID\b/u, { kind: 'auth_expired', limitCategory: 'auth_invalid', quotaScope: 'account' }],
  // Observed (agy acp, 2026-11-27): "Individual quota reached. Please upgrade your subscription to
  // increase your limits. Resets in 142h7m6s." — the account's plan quota, with its reset countdown.
  [/Individual quota reached\./u, { kind: 'usage_limit', limitCategory: 'usage_limit', quotaScope: 'account' }],
  // Inferred rendering: CLI literal for an exhausted model quota.
  [/You have exhausted your quota on this model\./u, { kind: 'usage_limit', limitCategory: 'usage_limit', quotaScope: 'model' }],
  // ErrorInfo reason in the Go-map details (`reason:QUOTA_EXHAUSTED`) or the recorded HTTP JSON body (observed).
  [/\breason"?\s*:\s*"?QUOTA_EXHAUSTED\b/u, { kind: 'usage_limit', limitCategory: 'usage_limit', quotaScope: 'account' }],
  // google.rpc status of a 429: executor-error `Status: RESOURCE_EXHAUSTED` (inferred), recorded
  // `RESOURCE_EXHAUSTED (code 429)` and `"status": "RESOURCE_EXHAUSTED"` (observed).
  [/\bRESOURCE_EXHAUSTED\b/u, { kind: 'usage_limit', limitCategory: 'usage_limit', quotaScope: 'account' }],
  // Inferred rendering: CLI literal for an empty Gemini Enterprise prepaid wallet.
  [/Your organization's prepaid balance is insufficient\./u, { kind: 'plan', limitCategory: 'plan_invalid', quotaScope: 'organization' }],
  // Recoverable identity verification (VALIDATION_REQUIRED). Observed (agy acp, 2026-11-27, new account):
  // the bare line "Verification required" with no link; the longer forms are the CLI's own literals.
  // The recorded error carries the ErrorInfo reason (observed).
  [/^Verification required\.?$|Verification required\. Please complete verification in your browser to continue\.|Verify your account to continue\.|\breason"?\s*:\s*"?VALIDATION_REQUIRED\b/imu,
    { kind: 'validation', limitCategory: 'validation_failed', quotaScope: 'account', linkAction: { labelKey: SESSION_OPEN_URL_ACTION_LABEL_KEYS.verifyAccount } }],
  // Inferred rendering: CLI literal for the permanent Terms of Service block; the appeal link is the action.
  [/Your account is blocked due to a Terms of Service violation\./u,
    { kind: 'account_disabled', limitCategory: 'disabled', quotaScope: 'account', linkAction: {} }],
];

function record(value: unknown): Record<string, unknown> | null { return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null; }
function nonEmpty(value: unknown): string | null { return typeof value === 'string' && value.trim() ? value.trim() : null; }

function failureText(error: unknown): string | null {
  return typeof error === 'string' ? error : error instanceof Error ? error.message : nonEmpty(record(error)?.message);
}

/**
 * Only an https link on a Google-owned host is ever shown. Observed and CLI-proto evidence:
 * ErrorInfo `validation_url` (accounts.google.com sign-in continuation) and the ToS appeal link
 * on support.google.com.
 */
function readGoogleAccountLink(value: unknown): string | null {
  if (typeof value !== 'string' || !URL.canParse(value.trim())) return null;
  const url = new URL(value.trim());
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  return host === 'google.com' || host.endsWith('.google.com') ? url.toString() : null;
}

/** ErrorInfo `validation_url`, from the recorded JSON body (a JSON string literal) or Go-map details. */
function readValidationUrl(text: string): string | null {
  const literal = /"validation_url"\s*:\s*("(?:[^"\\]|\\.)*")/u.exec(text)?.[1];
  if (literal) {
    try {
      return readGoogleAccountLink(JSON.parse(literal));
    } catch {
      return null;
    }
  }
  return readGoogleAccountLink(/\bvalidation_url:([^\s\]]+)/u.exec(text)?.[1]);
}

/**
 * The link that resolves the failure: the recorded `validation_url`, else the first https URL the
 * CLI printed with the message (inferred). Model output can imitate the failure line, so only a
 * Google account link becomes an action.
 */
function readLink(evidence: string, message: string): string | null {
  return readValidationUrl(evidence)
    ?? readGoogleAccountLink(message.match(/https:\/\/[^\s<>"']+/u)?.[0]?.replace(/[.,;:)\]]+$/u, ''));
}

/** The CLI maps only an exhausted quota (QUOTA_EXHAUSTED) to the ACP stop reason `refusal`. */
const REFUSAL_FAILURE: NativeFailure = { kind: 'usage_limit', limitCategory: 'usage_limit', quotaScope: 'account' };

type AgyFailureEvidence = Readonly<{
  /** The CLI's failure message (the `⚠` chunk, or a runtime error's message). */
  message: string;
  /** The error agy recorded for the turn, when available. */
  record?: string | null;
  refusal?: boolean;
  selection?: unknown;
}>;

function classifyAgyFailureEvidence(evidence: AgyFailureEvidence): ConnectedServiceRuntimeFailureClassification | null {
  const text = evidence.record ? `${evidence.message}\n${evidence.record}` : evidence.message;
  const failure = NATIVE_FAILURES.find(([pattern]) => pattern.test(text))?.[1] ?? (evidence.refusal ? REFUSAL_FAILURE : null);
  if (!failure) return null;
  const selection = record(evidence.selection);
  const revision = ConnectedServiceCredentialRevisionV1Schema.safeParse(selection?.credentialRevision);
  const link = failure.linkAction ? readLink(text, evidence.message) : null;
  const timing = failure.kind === 'usage_limit'
    ? parseProviderResetAt({ nowMs: Date.now(), body: { message: text } })
    : { resetAtMs: null, retryAfterMs: null };
  return {
    kind: failure.kind, limitCategory: failure.limitCategory, serviceId: 'antigravity',
    profileId: nonEmpty(selection?.activeProfileId ?? selection?.profileId), groupId: nonEmpty(selection?.groupId),
    groupGeneration: typeof selection?.generation === 'number' ? selection.generation : null,
    credentialRevision: revision.success ? revision.data : null,
    sourceProviderAccountId: nonEmpty(selection?.providerAccountId), sourceAccountLabel: nonEmpty(selection?.providerEmail),
    failingAccessTokenFingerprint: nonEmpty(selection?.credentialFingerprint),
    resetsAtMs: timing.resetAtMs, retryAfterMs: timing.retryAfterMs, quotaScope: failure.quotaScope, planType: null,
    rateLimits: { limitCategory: failure.limitCategory, resetAtMs: timing.resetAtMs, retryAfterMs: timing.retryAfterMs, quotaScope: failure.quotaScope },
    ...(link ? { action: { kind: 'open_url', url: link, ...failure.linkAction } satisfies SessionOpenUrlActionV1 } : {}),
    source: 'stable_provider_message',
  };
}

export function classifyAgyRuntimeFailure(input: ConnectedServiceRuntimeFailureInput): ConnectedServiceRuntimeFailureClassification | null {
  const message = failureText(input.error);
  return message ? classifyAgyFailureEvidence({ message, selection: input.selection }) : null;
}

/**
 * An upstream 404 in the Google API error agy recorded or printed: `NOT_FOUND (code 404)` (observed,
 * agy 1.5.x with a Google account) or the executor rendering `Error 404, Message: …`.
 */
const NOT_FOUND_FAILURE = /\bNOT_FOUND \(code 404\)|\bError 404, Message: /u;

/**
 * Before the model answers, a 404 means an unknown or unentitled model; after it answered in the same
 * turn (typically right after a mid-turn steer) it is a transient edge error that one continuation
 * prompt recovers.
 */
const TRANSIENT_NOT_FOUND_CONTINUATION: TurnFailureContinuation = { notice: 'Continued after a temporary Antigravity error.' };

/** A failed agy turn; its classification, when one applies, travels to the turn-failure report. */
class AgyTurnFailure extends Error {
  constructor(
    message: string,
    readonly runtimeAuthClassification?: ConnectedServiceRuntimeFailureClassification,
    readonly turnFailureContinuation?: TurnFailureContinuation,
  ) {
    super(message);
    this.name = 'AgyTurnFailure';
  }
}

/** Whether the model wrote anything in the turn before the failure line (which ends the turn's output). */
function modelAnsweredBeforeFailure(turnText: string | undefined, failureLine: string): boolean {
  const output = turnText ?? '';
  const failureAt = output.lastIndexOf(`⚠ ${failureLine}`);
  return (failureAt >= 0 ? output.slice(0, failureAt) : '').trim().length > 0;
}

/**
 * Fail on a refusal or the CLI's terminal failure chunk. A warning after assistant text also
 * needs a native error record for this turn, since an ordinary reply can end in a warning quote.
 * If the store is unreadable, keep a generic failure without triggering account recovery or a retry.
 */
export function classifyAgyAssistantTurnFailure(params: Readonly<{
  text: string; lastMessageText?: string; turnText?: string; processEnv?: NodeJS.ProcessEnv; stopReason?: StopReason | null; providerSessionId?: string | null;
}>): Error | null {
  const line = FAILURE_RECORD.exec(params.text)?.[1] ?? FAILURE_RECORD.exec(params.lastMessageText ?? '')?.[1];
  const chunk = line && !NOTICE_RECORD.test(line.trim()) ? line : undefined;
  const refusal = params.stopReason === 'refusal';
  if (!chunk && !refusal) return null;
  const processEnv = params.processEnv ?? process.env;
  const selection = findConnectedServiceChildSelection(processEnv, 'antigravity');
  const message = chunk ?? 'Antigravity refused the turn (exhausted quota).';
  const evidence = readAgyTurnErrorRecord(processEnv, params.providerSessionId ?? null);
  const record = evidence?.kind === 'recorded' ? evidence.message : null;
  const answeredBeforeWarning = chunk !== undefined
    && modelAnsweredBeforeFailure(params.turnText ?? params.text, chunk);
  if (answeredBeforeWarning && !refusal && !record) {
    // The warning is already in the transcript. Only verified evidence belongs in
    // the failure used by the shared session recovery classifier.
    return evidence?.kind === 'unreadable' ? new AgyTurnFailure('Antigravity reported a turn failure. The native error record could not be read.') : null;
  }
  const classification = classifyAgyFailureEvidence({ message, record, refusal, selection });
  const transient = !classification && !refusal && chunk !== undefined
    && NOT_FOUND_FAILURE.test(record ? `${chunk}\n${record}` : chunk)
    && answeredBeforeWarning;
  return new AgyTurnFailure(message, classification ?? undefined, transient ? TRANSIENT_NOT_FOUND_CONTINUATION : undefined);
}

/** Report the accepted failure of a connected-account turn; the daemon owns recovery. */
export async function reportAgyTurnFailure(params: Readonly<{ error: unknown; issue?: SessionRuntimeIssueV1 | null; sessionId: string | null; session: AcpRuntimeSessionClient; processEnv: NodeJS.ProcessEnv }>): Promise<void> {
  const selection = findConnectedServiceChildSelection(params.processEnv, 'antigravity');
  if (!selection || !params.sessionId) return;
  // A failed turn carries the classification made from all of its evidence; other errors are read here.
  const classified = params.error instanceof AgyTurnFailure
    ? params.error.runtimeAuthClassification ?? null
    : classifyAgyRuntimeFailure({ target: { agentId: 'agy' }, error: params.error, selection });
  if (!classified) return;
  const classification = params.issue ? { ...classified, runtimeIssueFingerprint: buildUsageLimitIssueFingerprint(params.issue) } : classified;
  const report = await reportConnectedServiceRuntimeAuthFailureToDaemon({ sessionId: params.sessionId, classification, switchesThisTurn: 0, logPrefix: '[agy]' });
  if (report.report === null) logger.warn('[agy] Connected-account recovery could not reach the daemon');
  const send = (message: string) => {
    if (!params.session.sendSessionEvent) return false;
    params.session.sendSessionEvent({ type: 'message', message });
    return true;
  };
  // A pool that moved the session to another account keeps its own switch message.
  if (classification.kind === 'validation' && report.statusCode !== 'switch_attempted_switched') {
    // The failure row already offers a link agy printed with the failure.
    if (classification.action) return;
    // Duplicate triggers of one failure coalesce onto the same daemon report.
    if (verificationReportsShown.has(report)) return;
    verificationReportsShown.add(report);
    send(VERIFICATION_NOTICE);
    return;
  }
  projectConnectedServiceRuntimeAuthRecoveryReport({ report, classification, sendGenericStatusMessage: send });
}

const verificationReportsShown = new WeakSet<object>();

/** Without a link in the failure evidence, the account is told where to verify; Happier never asks Google for one. */
const VERIFICATION_NOTICE = 'Google needs to verify this Antigravity account before it can be used. '
  + 'Verify it with Google (sign in with this account in the Antigravity app or `agy`), then resend your message.';
