import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { redactBugReportSensitiveText } from '@happier-dev/protocol/bugs/reports/redaction';
import { PluginError, isPluginError } from '@happier-dev/plugin-sdk/errors';
import { projectActionFailureCauseV1, readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

/** Private same-binary boundary preserves the canonical owner's typed refusal. */
export function privateSyncEffectError(error: unknown): Error {
  if (isPluginError(error)) return error;
  const code = readRpcErrorCode(error) ?? readActionErrorCodeV1(error) ?? 'action_failed';
  const message = error instanceof Error ? redactBugReportSensitiveText(error.message) : 'Private workspace Sync is unavailable';
  return new PluginError({ code, message,
    failureCause: projectActionFailureCauseV1(error, 'native_execution_effect', { allowUnknownErrorCode: true }),
    details: { reason: code, phase: 'native_execution_effect' } });
}
