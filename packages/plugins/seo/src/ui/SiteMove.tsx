import * as React from 'react';
import { Button, DetailsPane, DetailsPaneFooter, ErrorState, LoadingState, Stack, Text,
  usePluginHostApi, usePluginTranslation } from '@happier-dev/plugin-ui';
import type { GrowthPlacementDestination, GrowthPlacementRecord } from '@happier-dev/plugin-sdk/protocol';
import type { Site } from '../sites.js';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from '../seoActionIds.js';
import { useSeoRead } from './useSeoRead.js';

const action = (localId: string) => ({ pluginId: SEO_PLUGIN_ID, localId });

function currentDestination(record: GrowthPlacementRecord | null, homeMachineId: string): GrowthPlacementDestination {
  if (!record) return { kind: 'machine', machineId: homeMachineId };
  return record.placement.kind === 'moving' ? record.placement.from : record.placement;
}

export function SeoSiteMoveSurface(props: Readonly<{ site: Site; machineName: string; onClose: () => void }>) {
  const text = usePluginTranslation();
  const host = usePluginHostApi();
  const { site } = props;
  const [placementRead, retry] = useSeoRead(
    signal => host.executeAction(action(SEO_ACTION_IDS.sitePlacement), { siteId: site.id }, { signal }) as
      Promise<{ placement: GrowthPlacementRecord | null }>, [host, site.id],
  );
  const [moved, setMoved] = React.useState<GrowthPlacementDestination | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [failure, setFailure] = React.useState<string | null>(null);
  const placement = placementRead.kind === 'ready' ? placementRead.value.placement : null;
  const current = moved ?? currentDestination(placement, site.homeMachineId);
  const destination: GrowthPlacementDestination = current.kind === 'cloud'
    ? { kind: 'machine', machineId: site.homeMachineId } : { kind: 'cloud' };
  const currentName = current.kind === 'cloud' ? 'Happier Cloud' : props.machineName;
  const destinationName = destination.kind === 'cloud' ? 'Happier Cloud' : props.machineName;

  async function move() {
    setBusy(true);
    setFailure(null);
    try {
      const result = await host.executeAction(action(SEO_ACTION_IDS.siteMove),
        { siteId: site.id, destination }) as { placement: GrowthPlacementDestination };
      setMoved(result.placement);
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error
        && error.code === 'terms_acceptance_declined') return;
      setFailure(typeof error === 'object' && error !== null && 'code' in error
        && error.code === 'scheduled_posts_pending'
        ? text('plugins.seo.ui.cancelTheScheduledSocialPosts', 'Cancel the scheduled Social posts for this site in Social, then try moving it again.')
        : error instanceof Error ? error.message : text('plugins.seo.ui.theSiteCouldNotBe', 'The site could not be moved.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <DetailsPane open title={text('plugins.seo.ui.moveSite', 'Move site')} subtitle={site.displayName} onClose={props.onClose}>
      {placementRead.kind === 'ready' ? (
        <Stack gap="large" testID="seo-site-move">
          <Text variant="label" emphasis="semiBold" value={text('plugins.seo.ui.nowOn', 'Now on {currentName}', { currentName })} />
          <Text variant="meta" tone="secondary"
            value={text('plugins.seo.ui.movingTransfersRetainedCrawlAnd', 'Moving transfers retained crawl and Search Console history to {destinationName} and updates daily sync. {machineName} must be online during the transfer.', { destinationName, machineName: props.machineName })} />
          {failure ? <ErrorState title={text('plugins.seo.ui.theSiteCouldNotBeMoved', 'The site could not be moved')} description={failure} onRetry={move} /> : null}
        </Stack>
      ) : placementRead.kind === 'failed' ? (
        <ErrorState title={text('plugins.seo.ui.sitePlacementCouldNotBe', 'Site placement could not be read')} description={placementRead.message}
          details={placementRead.code} onRetry={retry} />
      ) : <LoadingState title={text('plugins.seo.ui.readingSitePlacement', 'Reading site placement')} rows={2} />}
      {placementRead.kind === 'ready' ? (
        <DetailsPaneFooter>
          <Button title={text('plugins.seo.ui.moveTo', 'Move to {destinationName}', { destinationName })} disabled={busy} onPress={move} testID="seo-site-move-primary" />
        </DetailsPaneFooter>
      ) : null}
    </DetailsPane>
  );
}
