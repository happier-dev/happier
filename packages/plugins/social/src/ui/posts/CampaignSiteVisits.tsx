import { useCallback, useMemo, type ReactElement } from 'react';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { ErrorState, usePluginTranslation } from '@happier-dev/plugin-ui';
import { SOCIAL_ACTIONS } from '../../actionIds.js';
import { socialSiteFromVisits, type SocialCampaign } from '../model.js';
import { socialRef, useSocialRead } from '../surfaceData.js';

/** Reads the site visits of one open campaign's posts together and hands the measured campaign to the page. */
export function CampaignSiteVisits(props: Readonly<{
  host: PluginUiHostApi;
  campaign: SocialCampaign;
  children: (campaign: SocialCampaign, reading: boolean) => ReactElement;
}>): ReactElement {
  const t = usePluginTranslation();
  const { campaign } = props;
  // Only a post with its own link key can be measured. Joined, so an unchanged post list does not read again.
  const postIds = campaign.published.flatMap(post => post.publicToken ? [post.recordId] : []).join('\n');
  const read = useCallback(async (host: PluginUiHostApi, signal: AbortSignal) => {
    const result = await host.executeAction(socialRef(SOCIAL_ACTIONS.siteVisits), { scheduledPostIds: postIds.split('\n') },
      { signal, machineAvailability: 'current' });
    // The plugin's own Action result: `{ items: { scheduledPostId, siteVisits }[] }` from `posting.ts` `publishedSiteVisits`.
    const items = result && typeof result === 'object' && 'items' in result && Array.isArray(result.items)
      ? result.items as unknown as readonly Readonly<{ scheduledPostId: string; siteVisits: unknown }>[] : [];
    return new Map(items.map(item => [item.scheduledPostId, item.siteVisits]));
  }, [postIds]);
  const [visits, reload] = useSocialRead(props.host, postIds ? read : null);
  const measured = useMemo(() => !visits ? campaign : { ...campaign,
    published: campaign.published.map(post => ({ ...post,
      site: visits.status === 'fulfilled'
        ? socialSiteFromVisits(visits.value.get(post.recordId), post.site, Date.now())
        : post.publicToken ? { status: 'notMeasured' as const, reason: 'unavailable' as const } : post.site })) }, [campaign, visits]);
  return (
    <>
      {visits?.status === 'rejected' ? (
        <ErrorState layout="line" onRetry={reload}
          title={t('plugins.social.campaign.site.error', 'Could not read this campaign\u2019s site numbers')} />
      ) : null}
      {props.children(measured, postIds !== '' && visits === undefined)}
    </>
  );
}
