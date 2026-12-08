import { useCallback } from 'react';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import {
  ErrorState,
  LoadingState,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';
import { SOCIAL_ACTIONS } from '../../actionIds.js';
import {
  socialSiteFromVisits,
  type SocialPostMetrics,
  type SocialPublishedPost,
  type SocialSiteAttribution,
  type SocialTelemetrySource,
} from '../model.js';
import { providerOperand, socialRef, useSocialRead } from '../surfaceData.js';
import { PerformanceFacts } from './PostDetail.js';
import type { SocialClock } from './postWords.js';

type MetricsRead = Readonly<{ metrics: SocialPostMetrics | 'unsupported'; site: SocialSiteAttribution }>;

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
    /** The Analytics environment of the site the post links to; absent, `published-metrics` cannot count visits. */
    telemetry?: SocialTelemetrySource;
    onAddAnalytics?: () => void;
  }>,
) {
  const t = usePluginTranslation();
  const { post, telemetry } = props;
  const { network, id: accountId, service } = post.account;
  const serverId = telemetry?.serverId;
  const environmentId = telemetry?.environmentId;
  const read = useCallback(
    async (host: PluginUiHostApi, signal: AbortSignal): Promise<MetricsRead> => {
      const result = await host.executeAction(
        socialRef(SOCIAL_ACTIONS.metrics),
        {
          ...providerOperand({ service: service ?? socialRef(network), accountId }),
          postId: post.id,
          scheduledPostId: post.recordId,
          ...(serverId && environmentId ? { telemetry: { serverId, environmentId } } : {}),
        },
        { signal, machineAvailability: 'current' },
      );
      if (!result || typeof result !== 'object' || Array.isArray(result) || !('status' in result)) {
        return { metrics: 'unsupported', site: post.site };
      }
      // The plugin's own Action result: `{ status, asOf?, counts?, siteVisits }` from `posting.ts` `publishedMetrics`.
      const available = result.status === 'available' ? result as unknown as SocialPostMetrics : null;
      return {
        metrics: available ? { asOf: available.asOf, counts: available.counts } : 'unsupported',
        site: socialSiteFromVisits(result.siteVisits, post.site, available?.asOf ?? Date.now()),
      };
    },
    [service, network, accountId, post.id, post.recordId, post.site, serverId, environmentId],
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
  return (
    <PerformanceFacts
      metrics={measured.value.metrics}
      site={measured.value.site}
      clock={props.clock}
      narrow={props.narrow}
      {...(props.onAddAnalytics
        ? { onAddAnalytics: props.onAddAnalytics }
        : {})}
    />
  );
}
