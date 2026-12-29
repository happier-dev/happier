import { formatQualifiedPluginActionId } from '@happier-dev/plugin-sdk/actions';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { socialScheduledList } from '../seoActionIds.js';

/** Social's published Action is the host catalogue's presence check, even when its history Machine is away. */
export function readSocialAvailability(host: PluginUiHostApi, signal: AbortSignal): Promise<unknown> {
  return host.executeAction('action.spec.get',
    { id: formatQualifiedPluginActionId(socialScheduledList), includeOutputSchema: false }, { signal });
}
