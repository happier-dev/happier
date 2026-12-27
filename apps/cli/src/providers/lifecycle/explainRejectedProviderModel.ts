import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { MODEL_NOT_IN_PROVIDER_LIST_CAUSE, presentModelNotInProviderList } from '@happier-dev/protocol/providers/refusalTextV1';
import type { SessionProviderBindingMetadataV1, SessionRuntimeIssueV1 } from '@happier-dev/protocol';

import { projectNativeTurnFailureReason } from '@/agent/runtime/session/errors/nativeStartupFailureDetail';
import { createProviderRuntimeStateStore } from '../runtimeState';

/** What the sentence needs of a Session's stored binding; a Run knows the same facts from its launch. */
type RejectedModelBinding = Readonly<{ connectionId: string;
    model?: Pick<NonNullable<SessionProviderBindingMetadataV1['model']>, 'id'>;
    displaySnapshot?: Pick<SessionProviderBindingMetadataV1['displaySnapshot'], 'connectionName'> }>;
type FailureCause = NonNullable<SessionRuntimeIssueV1['failureCause']>;

/** The sentence for a model that the Provider's list, as last loaded on this Machine, doesn't have. */
async function readMissingModelSentence(input: Readonly<{
  happyHomeDir: string; machineId: string; binding: RejectedModelBinding;
}>): Promise<string | undefined> {
  const { connectionId, model, displaySnapshot } = input.binding;
  if (!model) return undefined;
  const { catalogs } = await createProviderRuntimeStateStore(input).read();
  const loaded = catalogs.flatMap(({ key, state }) => key.connectionId === connectionId && state.snapshot ? [state.snapshot] : [])
    .sort((left, right) => right.observedAt - left.observedAt)[0];
  if (!loaded?.models.length || loaded.models.some(({ id, aliases }) => id === model.id || aliases?.includes(model.id))) return undefined;
  return presentModelNotInProviderList(
    createProviderErrorV1('provider_model_not_found', { connectionId, failureCause: MODEL_NOT_IN_PROVIDER_LIST_CAUSE }),
    { modelId: model.id, providerName: displaySnapshot?.connectionName });
}

/**
 * A start never checks the chosen model. When the Provider then turns the request down, its own reason stays first
 * and a loaded list without the model is said after it. Without such a list nothing is added.
 */
export async function explainRejectedProviderModel(cause: FailureCause | undefined, input: Readonly<{
  happyHomeDir: string; machineId: string | undefined; binding: RejectedModelBinding | undefined;
}>): Promise<FailureCause | undefined> {
  const { machineId, binding, happyHomeDir } = input;
  const rejected = cause?.phase === 'turn' && (cause.httpStatus === 400 || cause.httpStatus === 404);
  if (!rejected || !machineId || !binding) return cause;
  // The list only adds help: a file that can't be read leaves the Provider's own reason.
  const missing = await readMissingModelSentence({ happyHomeDir, machineId, binding }).catch(() => undefined);
  if (!missing) return cause;
  const reason = projectNativeTurnFailureReason(cause);
  const failureReason = cause.failureReason === 'unclassified_provider_error' || cause.failureReason === 'unknown'
    ? 'model_selection_invalid' : cause.failureReason;
  return { ...cause, failureReason, providerErrorMessage: reason ? `${reason}${/[.!?]$/u.test(reason) ? '' : '.'} ${missing}` : missing };
}
