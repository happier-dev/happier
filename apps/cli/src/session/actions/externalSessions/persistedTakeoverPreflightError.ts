import { z } from 'zod';
import type { ExternalSessionOperationSocketResponseErrorCodeV1 } from '@happier-dev/protocol/sessions/external/operationActionsV1';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { AgentExternalSessionsFailureCode } from '@happier-dev/plugin-sdk/sessions/external';
import type { ExternalSessionTakeoverRefusal } from '@/api/session/external/takeover/inspectExternalSessionDestructiveQuiescence';

export const TakeoverPreflightRefusalCodeSchema = z.enum([
  'source_unavailable',
  'source_changed',
  'read_failed',
  'required_items_failed',
  'not_allowed',
  'external_process_active',
  'reconciliation_required',
]);

type TakeoverPreflightRefusalCode = z.infer<typeof TakeoverPreflightRefusalCodeSchema>;
type TakeoverSourceRefusalCode = Exclude<
  TakeoverPreflightRefusalCode,
  'not_allowed' | 'external_process_active' | 'reconciliation_required'
>;

export class ExternalSessionTakeoverHomeRefusal extends Error {
  constructor(readonly code: ExternalSessionOperationSocketResponseErrorCodeV1, message: string) {
    super(message);
    this.name = 'ExternalSessionTakeoverHomeRefusal';
  }
}

export const TAKEOVER_LAUNCH_REFUSAL_MESSAGE = 'The Agent refused to prepare the takeover launch.';

export function projectTakeoverLaunchRefusal(code: AgentExternalSessionsFailureCode): ActionFailureCauseV1 {
  return {
    phase: 'external_session.takeover_launch',
    errorClass: 'Error',
    errorCode: null,
    nativeErrorCode: code,
    httpStatus: null,
  };
}

export class ExternalSessionTakeoverLaunchRefusal extends Error {
  readonly failureCause: ActionFailureCauseV1;

  constructor(code: AgentExternalSessionsFailureCode) {
    super(TAKEOVER_LAUNCH_REFUSAL_MESSAGE);
    this.name = 'ExternalSessionTakeoverLaunchRefusal';
    this.failureCause = projectTakeoverLaunchRefusal(code);
  }
}

export class ExternalSessionPersistedTakeoverPreflightError extends Error {
  constructor(
    readonly actionCode: TakeoverPreflightRefusalCode,
    message: string,
  ) {
    super(message);
    this.name = 'ExternalSessionPersistedTakeoverPreflightError';
  }
}

export function externalSessionTakeoverRefusalError(
  refusal: ExternalSessionTakeoverRefusal,
): ExternalSessionPersistedTakeoverPreflightError {
  return new ExternalSessionPersistedTakeoverPreflightError(
    refusal,
    refusal === 'source_unavailable'
      ? 'The linked conversation could not be checked.'
      : 'The conversation is still in use. Close it in the other program or stop its Session, then try again.',
  );
}

export class ExternalSessionPersistedTakeoverSourceAdvancedError extends ExternalSessionPersistedTakeoverPreflightError {
  constructor() {
    super('source_changed', 'Takeover source advanced after final catch-up.');
  }
}

export function readTakeoverSourceRefusal(error: unknown): Readonly<{
  code: TakeoverSourceRefusalCode;
  message: string;
}> | undefined {
  if (!(error instanceof ExternalSessionPersistedTakeoverPreflightError)) return undefined;
  const { actionCode: code, message } = error;
  if (code === 'not_allowed' || code === 'reconciliation_required' || code === 'external_process_active') return undefined;
  return { code, message };
}
