import { readActionFailureCauseV1, type ActionFailureCauseV1 } from '../actions/actionExecutionResult.js';
import { readDaemonPluginSecretConflictDetailsV1 } from './settingsAdministration.js';
import {
  isPluginError,
  isPluginErrorData,
  type PluginErrorContract,
  type PluginErrorContractData,
  type PluginErrorIdentityData,
} from './errorPredicate.js';

export {
  isPluginError,
  isPluginErrorData,
  type PluginErrorContract,
  type PluginErrorContractData,
};

/** Restore only the public RPC projection, without importing an SDK class or author details. */
export function restorePluginErrorFromWire(data: PluginErrorIdentityData & Readonly<{
  details?: unknown;
  failureCause?: unknown;
}>): PluginErrorContract & Readonly<{
  failureCause?: ActionFailureCauseV1;
}> {
  const failureCause = data.failureCause === undefined ? undefined : readActionFailureCauseV1(data.failureCause);
  const details = readDaemonPluginSecretConflictDetailsV1(data.code, data.details);
  const projected = {
    name: 'PluginError', code: data.code,
    ...(data.message === undefined ? {} : { message: data.message }),
    ...(data.retryable === undefined ? {} : { retryable: data.retryable }),
    ...(failureCause === undefined ? {} : { failureCause }),
    ...(details === undefined ? {} : { details }),
  } satisfies PluginErrorContractData & Readonly<{ details?: typeof details }>;
  return Object.assign(new Error(data.message ?? data.code), {
    name: 'PluginError', code: data.code, retryable: data.retryable ?? false, data: projected,
    ...(failureCause === undefined ? {} : { failureCause }),
    ...(details === undefined ? {} : { details }),
  });
}
