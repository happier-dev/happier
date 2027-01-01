import { t } from '@/text';
import { resolvePluginEventSourceFailureCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { resolveActionExecutionFailureMessage, resolvePluginOwnFailureText } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';

import { EVENT_WATCHER_NOT_OWNED } from './pluginEventAutomationObservationBinding';
import type { PluginEventAutomationSetupFailure } from './pluginEventAutomationSetup';

export function resolvePluginEventSetupFailureCopy(failure: PluginEventAutomationSetupFailure | null, pluginId?: string): string | null {
    if (!failure) return null;
    const pluginCopy = pluginId ? resolvePluginOwnFailureText(failure, pluginId)?.reason ?? null : null;
    const sharedCopy = resolvePluginEventSourceFailureCopy(failure);
    if (sharedCopy) return sharedCopy;
    if (failure.code === 'webhook_endpoint_unavailable' && failure.failureCause) {
        return resolveActionExecutionFailureMessage({ ok: false, errorCode: failure.failureCause.errorCode,
            failureCause: failure.failureCause }, pluginCopy ?? t('automations.form.trigger.sourceUnavailable'));
    }
    if (failure.code === EVENT_WATCHER_NOT_OWNED.code && failure.reason === EVENT_WATCHER_NOT_OWNED.reason) {
        return t('automations.form.trigger.watcherNotOwned');
    }
    return pluginCopy;
}
