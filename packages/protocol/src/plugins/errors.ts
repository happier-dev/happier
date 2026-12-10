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

/**
 * Canonical terminal code for a present user who DECLINED the confirmation.
 *
 * A decline is a decision, not an absence: it must stay distinguishable from
 * "this Action is not available" all the way to the caller, otherwise an
 * autonomous caller (Voice) reads a deliberate "no" as a transient gap and
 * asks again. Every realm that reports a rejected current intent uses this
 * one spelling so the projection at each caller boundary can recognize it.
 */
export const PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE = 'plugin_action_current_intent_rejected';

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
