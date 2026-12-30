import type { ProviderErrorV1 } from '@happier-dev/protocol';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { MachineAvailabilityDiagnosticV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';

import type { ForegroundAgentRuntimeAdmissionResponseV1 } from '@/daemon/agentRuntime/foregroundAdmissionContract';

export class DirectProviderLaunchError extends Error {
  readonly providerError: ProviderErrorV1;

  constructor(providerError: ProviderErrorV1) {
    const cause = providerError.failureCause;
    super(cause
      ? `${providerError.code} (${cause.phase}: ${cause.errorCode ?? cause.errorClass})`
      : providerError.code);
    this.name = 'DirectProviderLaunchError';
    this.providerError = providerError;
  }
}

/** Carry a Session start's typed refusal unchanged; Home's Machine diagnostic names its reason. */
export function createForegroundActionExecutionError(
  failure: Pick<ActionExecuteFailure, 'error' | 'errorCode' | 'details'>,
): Error {
  const diagnostic = MachineAvailabilityDiagnosticV1Schema.safeParse(failure.details);
  return Object.assign(new Error(diagnostic.success ? diagnostic.data.reason : failure.error), {
    code: failure.errorCode, ...(failure.details === undefined ? {} : { details: failure.details }),
  });
}

/** Adapt the admitted refusal vocabulary without reclassifying its cause. */
export function createForegroundAdmissionError(
  error: Extract<ForegroundAgentRuntimeAdmissionResponseV1, { ok: false }>['error'],
): Error {
  if ('kind' in error) {
    const message = error.code === 'account_encryption_mode_unavailable' ? error.message : `${error.code}: ${error.message}`;
    return Object.assign(new Error(message), {
      code: error.code, ...(error.policyPath === undefined ? {} : { policyPath: error.policyPath }),
      ...(error.accountRecipientRefusal ? { details: error.accountRecipientRefusal } : {}),
    });
  }
  if (error.code === 'project_agent_launch_refused') {
    const reason = error.reason;
    const recovery = reason === 'child_required'
      ? 'Open this Project in its Devcontainer child.'
      : reason === 'project_setup_consent_required' || reason === 'project_setup_effect_changed'
        ? 'Allow this Project’s setup in Happier, then start the Agent again.'
        : 'Review this Project’s setup and native environment before trying again.';
    return new Error(`Project launch refused (${reason}). ${recovery}`);
  }
  return new DirectProviderLaunchError(error);
}
