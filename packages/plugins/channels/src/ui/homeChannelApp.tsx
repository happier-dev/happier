import * as React from 'react';
import { Banner, Status } from '@happier-dev/plugin-ui';
import type { PluginUiHomeChannelApps } from '@happier-dev/plugin-ui/advanced';
import type { Translate } from './conversationRows.js';

/** How adding this Home's app is going: approve it in the provider's window, or why that didn't work. */
export function HomeChannelAppProgress(props: Readonly<{
  progress: PluginUiHomeChannelApps['progress'];
  providerName: string;
  t: Translate;
}>): React.ReactElement | null {
  const { progress, t } = props;
  const values = { provider: props.providerName };
  if (progress.kind === 'approving') {
    return (
      <Status
        testID="channels-home-app-approving"
        tone="secondary"
        label={t('plugins.channels.surface.homeAppApproving', 'Approve it in the {provider} window that opened. You’ll continue there.', values)}
      />
    );
  }
  if (progress.kind === 'finishing' || progress.kind === 'added') {
    return (
      <Status
        testID="channels-home-app-finishing"
        tone="secondary"
        pulsing
        label={t('plugins.channels.surface.homeAppFinishing', 'Finishing {provider}…', values)}
      />
    );
  }
  if (progress.kind !== 'failed') return null;
  const reason = progress.code === 'access_denied'
    ? t('plugins.channels.surface.homeAppCancelled', 'It was cancelled in {provider}. Nothing changed.', values)
    : progress.code === 'always_on_required'
      ? t('plugins.channels.surface.homeAppNeedsAlwaysOn', 'This Home’s app needs Always-On. You can still connect {provider} with your own app.', values)
      : progress.code === 'installation_conflict'
        ? t('plugins.channels.surface.homeAppConflict', 'The approval expired, or someone else on this Home already connected that workspace. Try again, or use your own app.', values)
        : progress.reason ?? t('plugins.channels.surface.homeAppFailed', 'Try again, or connect {provider} with your own app.', values);
  return (
    <Banner
      testID="channels-home-app-failed"
      tone="warning"
      title={t('plugins.channels.surface.homeAppFailedTitle', '{provider} isn’t connected yet', values)}
      description={reason}
    />
  );
}
