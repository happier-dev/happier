import type { HandoffSurfaceV1 } from '@happier-dev/agents';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { logger } from '@/ui/logger';

type ExportFailure = Extract<Awaited<ReturnType<HandoffSurfaceV1['exportBundle']>>, { ok: false }>;

/** Requester metadata can name another person's paths. Only closed diagnostics cross the boundary. */
export function projectSessionHandoffExportFailure(failure: ExportFailure, requester: boolean): ActionExecuteFailure {
  const closedMessage = `Session handoff export failed: ${failure.code}`;
  if (requester && failure.message) {
    logger.warnLocalFile('[session-handoff] requester source export refused', { errorClass: 'Error',
      errorCode: failure.code, message: failure.message });
  }
  return {
    ok: false,
    errorCode: failure.code,
    error: requester ? closedMessage : failure.message ?? closedMessage,
    ...(failure.diagnostics?.length ? { details: { diagnostics: failure.diagnostics } } : {}),
    failureCause: { phase: 'session_handoff.source_export', errorClass: 'Error', errorCode: failure.code, httpStatus: null },
  };
}
