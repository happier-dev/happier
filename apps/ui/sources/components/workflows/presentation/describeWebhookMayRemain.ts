import { GITHUB_CONNECTED_ACCOUNT_SERVICE, GITLAB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';

import { readBundledPluginName } from '@/sync/domains/plugins/ui/installedPluginText';
import { t } from '@/text';
import { joinChoices, joinList } from '@/utils/text/joinList';

const providerNames = (pluginIds: readonly string[]) => [...new Set(pluginIds)].flatMap(id => readBundledPluginName(id) ?? []);

/** A provider didn't confirm that it deleted the webhook Happier had added. A caller that can't tell which one names both. */
export function describeWebhookMayRemain(pluginIds: readonly string[] = []): string {
    const names = providerNames(pluginIds);
    return t('workflows.triggers.section.webhookMayRemain', { provider: names.length > 0 ? joinList(names)
        : joinChoices(providerNames([GITHUB_CONNECTED_ACCOUNT_SERVICE.pluginId, GITLAB_CONNECTED_ACCOUNT_SERVICE.pluginId])) });
}
