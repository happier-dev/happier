import { findActionInputFieldHint } from './actionCatalog.js';
import { ActionIdSchema } from './actionIds.js';
import { getActionSpec } from './actionSpecs.js';

export const NOTIFICATION_CHANNELS_OPTIONS_SOURCE_ID_V1 = 'notifications.channels.available';

/** Whether an options request asks for the requester's notification channels: by source, or as an Action's "Send to" field. */
export function requestsNotificationChannelOptionsV1(actionId: string, input: unknown): boolean {
  if (actionId !== 'action.options.resolve' || typeof input !== 'object' || input === null) return false;
  // A consumer's own field names the source, whatever else the request says.
  if ('consumer' in input && input.consumer !== undefined) return false;
  if (!('actionId' in input)) {
    return 'optionsSourceId' in input && input.optionsSourceId === NOTIFICATION_CHANNELS_OPTIONS_SOURCE_ID_V1;
  }
  const nativeId = ActionIdSchema.safeParse(input.actionId);
  if (!nativeId.success || !('fieldPath' in input) || typeof input.fieldPath !== 'string') return false;
  return findActionInputFieldHint(getActionSpec(nativeId.data), input.fieldPath)?.optionsSourceId
    === NOTIFICATION_CHANNELS_OPTIONS_SOURCE_ID_V1;
}
