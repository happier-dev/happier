import * as React from 'react';
import { Button, DetailsPane, DetailsPaneFooter, Action, LoadingState, Stack, Text,
  usePluginHostApi, usePluginTranslation } from '@happier-dev/plugin-ui';
import { growthPlacementHasCloudHistory, type GrowthPlacementDestination, type GrowthPlacementRecord } from '@happier-dev/plugin-sdk/protocol';
import type { Site } from '../sites.js';
import type { readSitePlacement } from '../siteMove.js';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from '../seoActionIds.js';
import { errorCode, seoFailure, useSeoRead, type SeoFailure } from './useSeoRead.js';

const action = (localId: string) => ({ pluginId: SEO_PLUGIN_ID, localId });

export function useSeoSitePlacement(siteId: string | undefined) {
  const host = usePluginHostApi();
  const [read, retry, receive] = useSeoRead(
    siteId ? signal => host.executeAction(action(SEO_ACTION_IDS.sitePlacement), { siteId }, { signal }) as
      ReturnType<typeof readSitePlacement> : null, [host, siteId], true,
  );
  return { read, retry, receive };
}

export function SeoSiteMoveSurface(props: Readonly<{
  site: Site;
  machineName: string;
  placement: ReturnType<typeof useSeoSitePlacement>;
  onClose: () => void;
}>) {
  const text = usePluginTranslation();
  const host = usePluginHostApi();
  const { site, placement: { read: placementRead, retry, receive } } = props;
  const [moved, setMoved] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [failedMove, setFailedMove] = React.useState<{
    execution: SeoFailure;
    destination: GrowthPlacementDestination | null;
  } | null>(null);
  const placement = placementRead.kind === 'ready' ? placementRead.value.placement : null;
  const cloud = growthPlacementHasCloudHistory(placement);
  const rebindPending = placementRead.kind === 'ready' && placementRead.value.rebindPending;
  const destination: GrowthPlacementDestination = failedMove?.destination
    ?? (placement?.placement.kind === 'moving' ? placement.placement.to
      : cloud ? { kind: 'machine', machineId: site.homeMachineId } : { kind: 'cloud' });
  const currentName = cloud ? 'Happier Cloud' : props.machineName;
  const destinationName = destination.kind === 'cloud' ? 'Happier Cloud' : props.machineName;

  const move = React.useCallback(async (target: GrowthPlacementDestination | null) => {
    setBusy(true);
    setFailedMove(null);
    try {
      const result = await host.executeAction(action(SEO_ACTION_IDS.siteMove),
        { siteId: site.id, destination: target }) as GrowthPlacementRecord;
      receive({ placement: result, rebindPending: false });
      setMoved(true);
    } catch (error) {
      if (target === null || errorCode(error) !== 'terms_acceptance_declined') {
        setFailedMove({ execution: seoFailure(error, text), destination: target });
        // A schedule can fail after placement has committed.
        if (target !== null) retry();
      }
    } finally {
      setBusy(false);
    }
  }, [host, site.id, text, retry, receive]);

  return (
    <DetailsPane open title={text('plugins.seo.ui.moveSite', 'Move site')} subtitle={site.displayName} onClose={props.onClose}>
      {placementRead.kind === 'ready' ? (
        <Stack gap="large" testID="seo-site-move">
          <Text variant="label" emphasis="semiBold" value={rebindPending
            ? text('plugins.seo.ui.historyOn', 'History on {machine}', { machine: currentName })
            : text('plugins.seo.ui.nowOn', 'Now on {currentName}', { currentName })} />
          {!rebindPending && !moved ? (
            <Text variant="meta" tone="secondary"
              value={text('plugins.seo.ui.movingTransfersRetainedCrawlAnd', 'Moving transfers retained crawl and Search Console history to {destinationName} and updates daily sync. {machineName} must be online during the transfer.', { destinationName, machineName: props.machineName })} />
          ) : null}
          {failedMove ? (
            <Action.Failure layout="centered"
              title={rebindPending ? undefined : text('plugins.seo.ui.theSiteCouldNotBeMoved', 'The site could not be moved')}
              execution={failedMove.execution}
              onRetry={rebindPending ? undefined : () => move(failedMove.destination)} />
          ) : null}
        </Stack>
      ) : placementRead.kind === 'failed' ? (
        <Action.Failure layout="centered" execution={placementRead.failure} title={text('plugins.seo.ui.sitePlacementCouldNotBe', 'Site placement could not be read')} onRetry={retry} />
      ) : <LoadingState title={text('plugins.seo.ui.readingSitePlacement', 'Reading site placement')} rows={2} />}
      {rebindPending ? (
        <DetailsPaneFooter>
          <Button title={text('plugins.seo.ui.retry', 'Retry')} disabled={busy} onPress={() => move(null)} />
        </DetailsPaneFooter>
      ) : placementRead.kind === 'ready' && !moved && !failedMove ? (
        <DetailsPaneFooter>
          <Button title={text('plugins.seo.ui.moveTo', 'Move to {destinationName}', { destinationName })}
            disabled={busy} onPress={() => move(destination)} testID="seo-site-move-primary" />
        </DetailsPaneFooter>
      ) : null}
    </DetailsPane>
  );
}
