import * as React from 'react';
import { Button, DetailsPane, DetailsPaneFooter, Action, LoadingState, Stack, Text,
  usePluginHostApi, usePluginTranslation } from '@happier-dev/plugin-ui';
import type { GrowthPlacementDestination, GrowthPlacementRecord } from '@happier-dev/plugin-sdk/protocol';
import type { Site } from '../sites.js';
import type { readSitePlacement } from '../siteMove.js';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from '../seoActionIds.js';
import { errorCode, seoFailure, useSeoRead, type SeoFailure } from './useSeoRead.js';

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
      ReturnType<typeof readSitePlacement>, [host, site.id],
  );
  const [moved, setMoved] = React.useState<GrowthPlacementDestination | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [failure, setFailure] = React.useState<SeoFailure | null>(null);
  const placement = placementRead.kind === 'ready' ? placementRead.value.placement : null;
  const current = moved ?? currentDestination(placement, site.homeMachineId);
  const rebindPending = placementRead.kind === 'ready' && placementRead.value.rebindPending;
  const destination: GrowthPlacementDestination = current.kind === 'cloud'
    ? { kind: 'machine', machineId: site.homeMachineId } : { kind: 'cloud' };
  const currentName = current.kind === 'cloud' ? 'Happier Cloud' : props.machineName;
  const destinationName = destination.kind === 'cloud' ? 'Happier Cloud' : props.machineName;

  const move = React.useCallback(async (target: GrowthPlacementDestination | null) => {
    setBusy(true);
    setFailure(null);
    try {
      const result = await host.executeAction(action(SEO_ACTION_IDS.siteMove),
        { siteId: site.id, destination: target }) as { placement: GrowthPlacementDestination };
      setMoved(result.placement);
    } catch (error) {
      if (target === null || errorCode(error) !== 'terms_acceptance_declined') setFailure(seoFailure(error, text));
    } finally {
      setBusy(false);
    }
  }, [host, site.id, text]);

  React.useEffect(() => {
    if (rebindPending && !busy && !moved && !failure) void move(null);
  }, [rebindPending, busy, moved, failure, move]);

  return (
    <DetailsPane open title={text('plugins.seo.ui.moveSite', 'Move site')} subtitle={site.displayName} onClose={props.onClose}>
      {placementRead.kind === 'ready' ? (
        <Stack gap="large" testID="seo-site-move">
          <Text variant="label" emphasis="semiBold" value={text('plugins.seo.ui.nowOn', 'Now on {currentName}', { currentName })} />
          {!rebindPending && !moved ? (
            <Text variant="meta" tone="secondary"
              value={text('plugins.seo.ui.movingTransfersRetainedCrawlAnd', 'Moving transfers retained crawl and Search Console history to {destinationName} and updates daily sync. {machineName} must be online during the transfer.', { destinationName, machineName: props.machineName })} />
          ) : null}
          {failure ? <Action.Failure layout="centered" title={text('plugins.seo.ui.theSiteCouldNotBeMoved', 'The site could not be moved')} execution={failure} onRetry={() => move(rebindPending ? null : destination)} /> : null}
        </Stack>
      ) : placementRead.kind === 'failed' ? (
        <Action.Failure layout="centered" execution={placementRead.failure} title={text('plugins.seo.ui.sitePlacementCouldNotBe', 'Site placement could not be read')} onRetry={retry} />
      ) : <LoadingState title={text('plugins.seo.ui.readingSitePlacement', 'Reading site placement')} rows={2} />}
      {placementRead.kind === 'ready' && !rebindPending && !moved && !failure ? (
        <DetailsPaneFooter>
          <Button title={text('plugins.seo.ui.moveTo', 'Move to {destinationName}', { destinationName })}
            disabled={busy} onPress={() => move(destination)} testID="seo-site-move-primary" />
        </DetailsPaneFooter>
      ) : null}
    </DetailsPane>
  );
}
