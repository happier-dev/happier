import type { BrowserAutomationErrorCodeV1 } from '@happier-dev/protocol/browser/automation/errors';
import { MACHINE_RPC_TIMEOUT_ERROR_CODE, readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';

import { isBrowserSidecarCdpUnavailable } from '../sidecar/cdpTransport';
import { CdpPolicyViolationError } from '../extensionBridge/cdpPolicy';
import { ExtensionBridgeDisconnectedError, ExtensionBridgeTransportError } from '../extensionBridge/extensionCdpControlTransport';

export function browserCdpOperationFailure(
  context: Readonly<{ signal?: AbortSignal; deadlineMs?: number }>,
  error?: unknown,
): { ok: false; errorCode: BrowserAutomationErrorCodeV1 } {
  if (error instanceof CdpPolicyViolationError) {
    return { ok: false, errorCode: error.code };
  }
  if (error instanceof ExtensionBridgeTransportError) {
    if (
      error.code === 'user_revoked' ||
      error.code === 'debugger_detached' ||
      error.code === 'cdp_method_blocked' ||
      error.code === 'url_scheme_blocked'
    ) {
      return { ok: false, errorCode: error.code };
    }
    if (error.code === 'permission_denied') {
      return { ok: false, errorCode: 'policy_denied' };
    }
    if (error.code === 'request_aborted') {
      return abortedCdpOperationFailure(context.signal);
    }
    if (error.code === 'request_timeout') {
      return { ok: false, errorCode: 'timed_out' };
    }
  }
  if (context.signal?.aborted) return abortedCdpOperationFailure(context.signal);
  if (isBrowserSidecarCdpUnavailable(error)
    || error instanceof ExtensionBridgeDisconnectedError) {
    return { ok: false, errorCode: 'browser_adapter_unavailable' };
  }
  return { ok: false, errorCode: context.deadlineMs !== undefined && Date.now() >= context.deadlineMs ? 'timed_out' : 'runtime_unavailable' };
}

function abortedCdpOperationFailure(signal?: AbortSignal): { ok: false; errorCode: 'timed_out' | 'user_canceled' } {
  return { ok: false, errorCode: readRpcErrorCode(signal?.reason) === MACHINE_RPC_TIMEOUT_ERROR_CODE ? 'timed_out' : 'user_canceled' };
}
