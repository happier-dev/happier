import { defineProtocolJsonValue } from '@happier-dev/plugin-sdk/protocol';
import { readPluginActionFailureAuthorPayload, type ActionExecuteResult } from '@happier-dev/plugin-sdk/actions';
import { isActionApprovalDeclinedErrorCode, isActionOutcomeUnknownErrorCodeV1, isPluginErrorData } from '@happier-dev/plugin-sdk/errors';
import { isPluginError, readPluginErrorRequestIdV1 } from '@happier-dev/plugin-sdk';
import type { PluginUiActionControlExecution } from '@happier-dev/plugin-sdk/ui';

import type { PluginTranslate } from '../environment/translation.js';
import { isPluginUiAccessDeniedCode } from './accessDenied.js';

type PluginActionFailureAuthorPayloadV1 = ReturnType<typeof readPluginActionFailureAuthorPayload>;
const StrictJsonValueSchema = defineProtocolJsonValue();

/**
 * The settled fact about one execution (§3.9).
 *
 * `outcomeUnknown` preserves the client's explicit dispatched-timeout fact.
 * A generic rejection does not prove whether the action ran; only an explicit
 * domain result can establish no effect. Neither rejection is replayed here.
 */
export type PluginActionExecution<Result = unknown> =
  | Readonly<{ status: 'idle' }>
  | Readonly<{ status: 'pending' }>
  | Readonly<{ status: 'success'; result: Result; requestId?: string }>
  | Readonly<PluginActionFailureAuthorPayloadV1 & { effectAttempted?: boolean; status: 'error'; code: string; message: string; authoredMessage?: string; retryable: boolean; requestId?: string }>
  | Readonly<PluginActionFailureAuthorPayloadV1 & { effectAttempted?: boolean; status: 'outcomeUnknown'; code: string; message: string; authoredMessage?: string; requestId?: string; retryable?: true }>;

/**
 * The rejection codes that mean "the request reached the host and we stopped
 * waiting", as opposed to "the host declined it".
 *
 * These are the canonical `@happier-dev/plugin-sdk/ui` client's own codes:
 * `timeout` fires after the request was written to the transport, and `aborted`
 * settles an already-dispatched request when the caller's signal fires. Neither
 * tells the author whether the action ran.
 *
 * Read structurally from `error.code` and never with `instanceof` (§3.5): a
 * hosted-web surface receives its errors as postMessage payloads from another
 * realm, and a packed React Native plugin carries its own copy of the error
 * class, so identity is false across exactly the boundaries that matter.
 */
const OUTCOME_UNKNOWN_ERROR_CODES: ReadonlySet<string> = new Set(['timeout', 'aborted']);

const UNKNOWN_ERROR_CODE = 'plugin_action_failed';
const CONFIRMATION_DECLINED_CODE = 'plugin_action_current_intent_rejected';

/** A settled host decision, consumed without decoding transport diagnostics again. */
export function isPluginActionConfirmationDeclined(execution: PluginActionExecution<unknown>): boolean {
  return execution.status === 'error' && execution.code === CONFIRMATION_DECLINED_CODE;
}

function readErrorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code.trim() !== '' ? code : UNKNOWN_ERROR_CODE;
}

/**
 * Synchronous fallback sentences for callers that read `execution.message`.
 *
 * Host API refusals cross the mount as a bare `{ code }`, so the client error's
 * `message` is the code itself (`unavailable`). A page that shows
 * `execution.message` must read as words in the reader's language, so a missing
 * message, or one that only repeats its code, becomes the host-translated
 * sentence for that code. An author's or a host's real sentence is kept as is.
 */
const REFUSAL_SENTENCES: Readonly<Record<string, readonly [key: string, fallback: string]>> = {
  unavailable: ['happier.plugin-ui.action.error.unavailable', 'This isn\u2019t available right now. Try again in a moment.'],
  expired_resource: ['happier.plugin-ui.action.error.stale', 'This page is out of date. Reopen it and try again.'],
  timeout: ['happier.plugin-ui.action.error.noAnswer', 'No answer came back in time, so it may still finish.'],
  aborted: ['happier.plugin-ui.action.error.noAnswer', 'No answer came back in time, so it may still finish.'],
};
const DENIED_SENTENCE = ['happier.plugin-ui.action.error.denied', 'This isn\u2019t allowed here.'] as const;
const FAILED_SENTENCE = ['happier.plugin-ui.state.error', 'Something went wrong'] as const;

function readAuthoredMessage(message: unknown, code: string): string | undefined {
  if (typeof message !== 'string') return undefined;
  const normalized = message.trim();
  return normalized === '' || normalized === code ? undefined : message;
}

function translateRefusal(code: string, translate: PluginTranslate): string {
  if (isPluginUiAccessDeniedCode(code)) return translate(...DENIED_SENTENCE);
  const [key, fallback] = Object.hasOwn(REFUSAL_SENTENCES, code) ? REFUSAL_SENTENCES[code]! : FAILED_SENTENCE;
  return translate(key, fallback);
}

/** The same transport settlement for controllers that dispatch through an admitted domain executor. */
export function projectPluginActionRejectionV1<Result>(error: unknown, translate: PluginTranslate): PluginActionExecution<Result> {
  const code = readErrorCode(error);
  // The host has withdrawn this mount's occurrence and is establishing its
  // successor. Readiness/rebinding owns recovery; never replay an Action here.
  if (code === 'stale_surface') return { status: 'pending' };
  const diagnostics = (error as { diagnostics?: unknown } | null)?.diagnostics;
  // The host binds this diagnostic to a declined confirmation. A generic
  // permission denial remains an error rather than being treated as consent.
  const confirmationDeclined = isActionApprovalDeclinedErrorCode(code) || code === 'denied' && Array.isArray(diagnostics)
    && diagnostics.some(diagnostic => typeof diagnostic === 'string'
      ? diagnostic === CONFIRMATION_DECLINED_CODE
      : diagnostic !== null && typeof diagnostic === 'object'
        && Reflect.get(diagnostic, 'code') === CONFIRMATION_DECLINED_CODE);
  const details = (error as { details?: unknown } | null)?.details;
  const actionRequestId = (error as { requestId?: unknown } | null)?.requestId;
  const requestId = typeof actionRequestId === 'string' ? actionRequestId : readPluginErrorRequestIdV1(error);
  const pluginError = isPluginError(error) ? error : undefined;
  const authoredMessage = readAuthoredMessage(pluginError?.data.message ?? (error as { message?: unknown } | null)?.message, code);
  const message = authoredMessage ?? translateRefusal(code, translate);
  // A thrown Action failure carries its public payload on the Error's own enumerable fields.
  const authored = pluginError ? { success: true as const, data: pluginError.data }
    : StrictJsonValueSchema.safeParse(error && typeof error === 'object' && !Array.isArray(error) ? { ...error } : error);
  const { details: carriedDetails, ...author } = readPluginActionFailureAuthorPayload(authored.success ? authored.data : undefined);
  // Immediate contributed failures carry PluginError data where recorded failures can carry the author details directly.
  const authorPayload = isPluginErrorData(carriedDetails) && carriedDetails.code === code
    ? readPluginActionFailureAuthorPayload(carriedDetails)
    : carriedDetails === undefined ? {} : { details: carriedDetails };
  const effectAttempted = (error as { effectAttempted?: unknown } | null)?.effectAttempted ?? pluginError?.data.effectAttempted
    ?? (details && typeof details === 'object' ? Reflect.get(details, 'effectAttempted') : undefined);
  const metadata = { ...authorPayload, ...author,
    ...(authoredMessage === undefined ? {} : { authoredMessage }),
    ...(typeof effectAttempted === 'boolean' ? { effectAttempted } : {}),
  };
  const receiptLost = details !== null && typeof details === 'object' && !Array.isArray(details)
    && Reflect.get(details, 'layer') === 'transport'
    && Reflect.get(details, 'phase') === 'settlement';
  const retryable = (error as { retryable?: unknown } | null)?.retryable === true;
  if (OUTCOME_UNKNOWN_ERROR_CODES.has(code) || isActionOutcomeUnknownErrorCodeV1(code)
    || (error as { effectAttempted?: unknown } | null)?.effectAttempted === true || receiptLost) {
    return { ...metadata, status: 'outcomeUnknown', code, message,
      ...(retryable ? { retryable: true } : {}), ...(requestId === undefined ? {} : { requestId }) };
  }
  return {
    ...metadata,
    status: 'error',
    code: confirmationDeclined ? CONFIRMATION_DECLINED_CODE : code,
    message,
    retryable,
    ...(requestId === undefined ? {} : { requestId }),
  };
}

/** Presents the original host settlement through the same owner as raw Action rejections. */
export function projectPluginActionControlExecutionV1(
  execution: PluginUiActionControlExecution | Extract<ActionExecuteResult, { ok: false }>,
  translate: PluginTranslate,
): PluginActionExecution {
  if (execution.ok) return { status: 'success', result: execution.result };
  return projectPluginActionRejectionV1({ ...execution, code: execution.errorCode, message: execution.error }, translate);
}
