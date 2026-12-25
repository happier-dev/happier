import { useCallback } from 'react';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import {
  ErrorState,
  LoadingState,
  Stack,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';
import { SOCIAL_ACTIONS } from '../../actionIds.js';
import {
  socialSiteFromVisits,
  type SocialPostMetrics,
  type SocialPublishedPost,
} from '../model.js';
import { providerOperand, socialRef, useSocialRead } from '../surfaceData.js';
import { PerformanceFacts } from './PostDetail.js';
import type { SocialClock } from './postWords.js';

type MetricsRead = Readonly<{ metrics: SocialPostMetrics | 'unsupported' | 'failed'; siteVisits?: Readonly<{ visits: unknown; asOf: number }> }>;

/**
 * The network's own numbers for one published post, read when its detail opens, and the site visits Happier Analytics
 * counted for its tagged link when the post's site names an Analytics environment. A count nobody measured says so.
 */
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
  const servicePluginId = service?.pluginId;
  const serviceLocalId = service?.localId;
  // Keyed by the publication's identity, so a re-projected post list does not read the same numbers again.
  const read = useCallback(
    async (host: PluginUiHostApi, signal: AbortSignal): Promise<MetricsRead> => {
      const result = await host.executeAction(
        socialRef(SOCIAL_ACTIONS.metrics),
        {
          ...providerOperand({
            service: servicePluginId && serviceLocalId ? { pluginId: servicePluginId, localId: serviceLocalId } : socialRef(network),
            accountId,
          }),
          postId: post.id,
          scheduledPostId: post.recordId,
        },
        { signal, machineAvailability: 'current' },
      );
      if (!result || typeof result !== 'object' || Array.isArray(result) || !('status' in result)) {
        return { metrics: 'unsupported' };
      }
      // The plugin's own Action result: `{ status, asOf?, counts?, siteVisits }` from `posting.ts` `publishedMetrics`.
      const available = result.status === 'available' ? result as unknown as SocialPostMetrics : null;
      return {
        metrics: available ? { asOf: available.asOf, counts: available.counts } : result.status === 'failed' ? 'failed' : 'unsupported',
        siteVisits: { visits: result.siteVisits, asOf: available?.asOf ?? Date.now() },
      };
    },
    [servicePluginId, serviceLocalId, network, accountId, post.id, post.recordId],
  );
  const [measured, reload] = useSocialRead(props.host, read);
  const title = t('plugins.social.detail.performance', 'Performance');
  if (!measured) return <LoadingState title={title} layout="line" />;
  if (measured.status === 'rejected') {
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
  const { metrics } = measured.value;
  const facts = (
    <PerformanceFacts
      metrics={metrics === 'failed' ? null : metrics}
      site={measured.value.siteVisits
        ? socialSiteFromVisits(measured.value.siteVisits.visits, post.site, measured.value.siteVisits.asOf)
        : post.site}
      clock={props.clock}
      narrow={props.narrow}
      {...(props.onAddAnalytics
        ? { onAddAnalytics: props.onAddAnalytics }
        : {})}
    />
  );
  if (metrics !== 'failed') return facts;
  return (
    <Stack gap="small">
      {facts}
      <ErrorState
        layout="line"
        title={t('plugins.social.metrics.networkError', 'Could not read the network\u2019s numbers')}
        onRetry={reload}
      />
    </Stack>
  );
}
