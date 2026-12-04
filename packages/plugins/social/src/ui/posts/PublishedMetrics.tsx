import { useCallback } from 'react';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import {
  ErrorState,
  LoadingState,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';
import { SOCIAL_ACTIONS } from '../../actionIds.js';
import type { SocialPostMetrics, SocialPublishedPost } from '../model.js';
import { providerOperand, socialRef, useSocialRead } from '../surfaceData.js';
import { PerformanceFacts } from './PostDetail.js';
import type { SocialClock } from './postWords.js';

/** The network's own numbers for one published post, read when its detail opens; a network without them says so. */
export function PublishedMetrics(
  props: Readonly<{
    host: PluginUiHostApi;
    post: SocialPublishedPost;
    clock: SocialClock;
    narrow: boolean;
    onAddAnalytics?: () => void;
  }>,
) {
  const t = usePluginTranslation();
  const { post } = props;
  const { network, id: accountId, service } = post.account;
  const read = useCallback(
    async (
      host: PluginUiHostApi,
      signal: AbortSignal,
    ): Promise<SocialPostMetrics | 'unsupported'> => {
      const result = await host.executeAction(
        socialRef(SOCIAL_ACTIONS.metrics),
        {
          ...providerOperand({
            service: service ?? socialRef(network),
            accountId,
          }),
          postId: post.id,
        },
        { signal, machineAvailability: 'current' },
      );
      if (
        !result ||
        typeof result !== 'object' ||
        !('status' in result) ||
        result.status !== 'available'
      )
        return 'unsupported';
      // The plugin's own Action result: `{ status: 'available', asOf, counts }` from the provider's metrics read.
      const { asOf, counts } = result as unknown as SocialPostMetrics;
      return { asOf, counts };
    },
    [service, network, accountId, post.id],
  );
  const [metrics, reload] = useSocialRead(props.host, read);
  const title = t('plugins.social.detail.performance', 'Performance');
  if (!metrics) return <LoadingState title={title} layout="line" />;
  if (metrics.status === 'rejected') {
    return (
      <ErrorState
        layout="line"
        title={t(
          'plugins.social.metrics.error',
          'Could not read this post\u2019s numbers',
        )}
        onRetry={reload}
      />
    );
  }
  return (
    <PerformanceFacts
      metrics={metrics.value}
      site={post.site}
      clock={props.clock}
      narrow={props.narrow}
      {...(props.onAddAnalytics
        ? { onAddAnalytics: props.onAddAnalytics }
        : {})}
    />
  );
}
