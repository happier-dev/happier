import * as React from 'react';

import { useCopyWebhookUrl } from '@/components/settings/plugins/webhooks/useCopyWebhookUrl';
import type { ManagedConfiguredCheckRow } from '@/components/store/inventory/managedOperationalInventory';
import { Item } from '@/components/ui/lists/Item';
import { createFrontDoorUiActionExecutor } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { t } from '@/text';

/** The address a job pings for a check the Home runs. */
export function HomeHeartbeatAddress({ scope, webhookEndpointId }: Readonly<{
  scope: ManagedConfiguredCheckRow['scope']; webhookEndpointId: string;
}>) {
  const { serverId, accountId } = scope;
  const executeAction = React.useMemo(
    () => createFrontDoorUiActionExecutor(undefined, { serverId, expectedAccountId: accountId }), [serverId, accountId]);
  const { copied, copy } = useCopyWebhookUrl(scope, executeAction);
  const [copying, setCopying] = React.useState(false);
  return <Item testID="services.check.settings.heartbeat" title={t('projects.deployments.monitoring.homeCheck.heartbeatCopy')}
    subtitle={t('projects.deployments.monitoring.homeCheck.heartbeatSecrecy')} subtitleLines={0}
    detail={copied ? t('common.copied') : undefined} loading={copying} disabled={copying} showChevron={false}
    onPress={() => { setCopying(true); void copy(webhookEndpointId).finally(() => setCopying(false)); }} />;
}
