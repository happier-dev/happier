import { carryActionFailureDiagnostic, readActionOutputDiagnostic } from '../../actions/executor/actionFailureDiagnostic.js';
import { AgentRuntimeJsonValueV1Schema } from '../../runtime/agentSessionV1.js';
import { parseActionExecuteFailure } from '../../actions/actionExecutionResult.js';
import type { JsonValue as StrictJsonValue } from '../../json/strictJsonValue.js';
import { isPluginError } from '../errors.js';

export const PLUGIN_ACTION_FAILURE_FALLBACK_CODE = 'plugin_action_execution_failed';
export const PLUGIN_ACTION_FAILURE_FALLBACK_MESSAGE = 'Plugin operation failed';

/**
 * Stable, non-secret Action failure projection shared by every realm that
 * reconstructs a plugin handler error. Hosts apply credential and local-path
 * redaction before calling this message projector; that privacy work remains
 * host-owned rather than becoming an SDK behavior.
 */
export function projectPluginActionFailureCode(value: unknown): string {
  return typeof value === 'string'
    && /^[a-z][a-z0-9_.:-]{0,119}$/iu.test(value)
    ? value
    : PLUGIN_ACTION_FAILURE_FALLBACK_CODE;
}

export function projectPluginActionFailureMessage(
  value: unknown,
): string {
  try {
    if (typeof value !== 'string') return PLUGIN_ACTION_FAILURE_FALLBACK_MESSAGE;
    const trimmed = value.trim();
    if (!trimmed) return PLUGIN_ACTION_FAILURE_FALLBACK_MESSAGE;
    return trimmed;
  } catch {
    return PLUGIN_ACTION_FAILURE_FALLBACK_MESSAGE;
  }
}

/**
 * Only a proven canonical PluginError may publish an author-chosen failure
 * code, `retryable` signal and contract payload. Plugins are trusted code, so
 * the author's own structured detail is the failure a caller receives rather
 * than a bare taxonomy code.
 *
 * `data` is the SDK-published contract representation, so it is the one thing
 * projected: `cause` is an Error rather than contract data and never becomes a
 * JSON payload. The payload passes the same JSON-safety admission as every
 * Action input and result; invalid JSON data is omitted without suppressing
 * the proven failure code.
 */
export function readPluginActionError(error: unknown): Readonly<{
  code: string;
  message: string;
  retryable: boolean;
  data?: StrictJsonValue;
}> | null {
  if (!isPluginError(error)) {
    const publicFailure = parseActionExecuteFailure(error);
    const diagnostic = readActionOutputDiagnostic(error);
    const failureCause = publicFailure?.failureCause ?? diagnostic?.failureCause;
    if (!failureCause) return null;
    return Object.freeze(carryActionFailureDiagnostic({ code: publicFailure?.errorCode ?? PLUGIN_ACTION_FAILURE_FALLBACK_CODE,
      message: projectPluginActionFailureMessage(publicFailure?.error ?? diagnostic?.exception?.message),
      retryable: false, data: { failureCause: { ...failureCause } } }, error));
  }
  const data = AgentRuntimeJsonValueV1Schema.safeParse(error.data);
  const failure = Object.freeze({
    code: projectPluginActionFailureCode(error.code),
    message: projectPluginActionFailureMessage(error.message),
  });
  return Object.freeze(carryActionFailureDiagnostic({
    code: failure.code,
    message: failure.message,
    retryable: error.retryable,
    ...(data.success ? { data: data.data } : {}),
  }, error));
}
