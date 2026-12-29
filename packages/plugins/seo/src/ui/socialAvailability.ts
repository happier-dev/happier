import { formatQualifiedPluginActionId } from '@happier-dev/plugin-sdk/actions';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { socialScheduledList } from '../seoActionIds.js';
import { errorCode } from './useSeoRead.js';

/** Social's published Action is the host catalogue's presence check, even when its history Machine is away. */
export async function readSocialAvailability(host: PluginUiHostApi, signal: AbortSignal): Promise<boolean> {
  try {
    await host.executeAction('action.spec.get',
      { id: formatQualifiedPluginActionId(socialScheduledList), includeOutputSchema: false }, { signal });
    return true;
  } catch (error) {
    if (errorCode(error) === 'plugin_action_unavailable') return false;
    throw error;
  }
}
