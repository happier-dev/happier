/**
 * Move a site between one of the person's machines and Always-On on the Home. A site's crawls and history live on its
 * history Machine, and no Action moves them on its own, so the move is a guided Session: the pane names where the site
 * is now (from the Home's Always-On enrollments), lets the person choose the other place through the shared Always-On
 * placement choice and the Home's own prices, and opens that Session. It never says the site moved; it keeps showing
 * the current placement until the site's record says otherwise.
 */
import * as React from 'react';
import {
  AlwaysOnPlacementChoice,
  Button,
  DetailsPane,
  DetailsPaneFooter,
  ErrorState,
  LoadingState,
  Stack,
  Text,
  resolveAlwaysOnOffer,
  usePluginHostApi,
  type AlwaysOnOffer,
  type AlwaysOnPlacement,
} from '@happier-dev/plugin-ui';
import type { Site } from '../sites.js';
import { teamSeatLine } from './Learning.js';
import type { SeoAgentIntent } from './model.js';
import { useSeoRead } from './useSeoRead.js';

/** The name a hosted Home goes by when its offer does not name itself. */
const HOSTED_HOME = 'Happier Cloud';

function homeName(offer: AlwaysOnOffer): string {
  return offer.kind === 'hosted' ? offer.homeName : 'your Home';
}

export type SeoSiteMoveProps = Readonly<{
  siteName: string;
  machineName: string;
  /** Where the site runs now: its history Machine, or that Machine looked after by Always-On. */
  current: AlwaysOnPlacement;
  offer: AlwaysOnOffer;
  seatLine: string | null;
  /** The move a Session was opened for in this pane, if any. */
  sent: AlwaysOnPlacement | null;
  onMove: (target: AlwaysOnPlacement) => void;
  onClose: () => void;
}>;

export function SeoSiteMove(props: SeoSiteMoveProps) {
  const { offer, current, machineName } = props;
  const [choice, setChoice] = React.useState<AlwaysOnPlacement>(current);
  const home = homeName(offer);
  const hosted = offer.kind === 'hosted' ? offer : null;
  const target = choice === 'alwaysOn' ? home : 'one of your machines';
  const unchanged = choice === current;
  return (
    <DetailsPane
      open
      title="Move site"
      subtitle={props.siteName}
      onClose={props.onClose}
    >
      <Stack gap="large" testID="seo-site-move">
        <Stack gap="none">
          <Text
            variant="label"
            emphasis="semiBold"
            value={`Now on ${machineName}`}
          />
          <Text
            variant="meta"
            tone="secondary"
            value={
              current === 'alwaysOn'
                ? `Looked after by Always-On on ${home}. Crawls and deploy reviews keep running while your devices sleep.`
                : 'One of your machines. Crawls and deploy reviews run while it is online.'
            }
          />
        </Stack>
        {offer.kind === 'unavailable' ? (
          <Text
            variant="meta"
            tone="secondary"
            value="This Home doesn't offer Always-On, so the site stays on one of your machines."
          />
        ) : (
          <Stack gap="xsmall">
            <AlwaysOnPlacementChoice
              offer={offer}
              value={choice}
              onChange={setChoice}
              focus="deployments"
              machineDescription={`Crawls and history stay on ${machineName} and wait while it sleeps.`}
              alwaysOnDescription={
                hosted?.status === 'available' && hosted.planName
                  ? `Comes with ${hosted.planName}. Crawls and deploy reviews keep running while your machines sleep.`
                  : 'Crawls and deploy reviews keep running while your machines sleep.'
              }
              accessibilityLabel="Where the site runs"
              testIDPrefix="seo-site-move-placement"
            />
            {hosted?.status === 'available' && props.seatLine ? (
              <Text variant="meta" tone="secondary" value={props.seatLine} />
            ) : null}
          </Stack>
        )}
        {props.sent ? (
          <Text
            variant="meta"
            tone="secondary"
            testID="seo-site-move-sent"
            value={`A session is moving ${props.siteName} to ${props.sent === 'alwaysOn' ? home : 'one of your machines'}. History stays on ${machineName} until the session finishes.`}
          />
        ) : (
          <Text
            variant="meta"
            tone="secondary"
            value="An agent session moves the site and its history, and asks before anything that changes your plan."
          />
        )}
      </Stack>
      <DetailsPaneFooter>
        <Button
          title={unchanged ? 'Move site' : `Move to ${target}`}
          disabled={unchanged || offer.kind === 'unavailable'}
          onPress={() => props.onMove(choice)}
          testID="seo-site-move-primary"
        />
      </DetailsPaneFooter>
    </DetailsPane>
  );
}

function moveIntent(
  site: Site,
  machineName: string,
  home: string,
  target: AlwaysOnPlacement,
): SeoAgentIntent {
  return target === 'alwaysOn'
    ? {
        skill: 'seo-growth',
        title: `Move ${site.displayName} to ${home}`,
        prompt: `Use the seo-growth skill to move the SEO site ${site.displayName} (site ${site.id}) to Always-On on ${home}. Its crawls and history live on ${machineName} today. Either turn on Always-On for that Machine, or move the site and its history to a Machine ${home} looks after. Ask me before anything that changes my plan, and confirm with a crawl from the new place.`,
      }
    : {
        skill: 'seo-growth',
        title: `Move ${site.displayName} to one of my machines`,
        prompt: `Use the seo-growth skill to move the SEO site ${site.displayName} (site ${site.id}) off Always-On on ${home} onto one of my machines. Its crawls and history live on ${machineName} today. Ask me which Machine, move the site and its history there, and confirm with a crawl from the new place.`,
      };
}

/** The move pane as mounted: reads the Home's plan once when opened and hands the move to a guided Session. */
export function SeoSiteMoveSurface(
  props: Readonly<{
    site: Site;
    machineName: string;
    onAgent: (intent: SeoAgentIntent) => void;
    onClose: () => void;
  }>,
) {
  const host = usePluginHostApi();
  const { site } = props;
  const [sent, setSent] = React.useState<AlwaysOnPlacement | null>(null);
  const [planRead, retryPlan] = useSeoRead(
    (signal) =>
      host.executeAction('account.plan.get', {}, { signal }) as Promise<
        Parameters<typeof resolveAlwaysOnOffer>[0]['plan']
      >,
    [host],
  );
  if (planRead.kind !== 'ready') {
    return (
      <DetailsPane
        open
        title="Move site"
        subtitle={site.displayName}
        onClose={props.onClose}
      >
        {planRead.kind === 'failed' ? (
          <ErrorState
            title="Your plan could not be read"
            description={planRead.message}
            details={planRead.code}
            onRetry={retryPlan}
          />
        ) : (
          <LoadingState title="Reading your plan" rows={3} />
        )}
      </DetailsPane>
    );
  }
  const plan = planRead.value;
  const offer = resolveAlwaysOnOffer({ plan, homeName: HOSTED_HOME });
  const enrolled =
    offer.kind === 'unavailable' ? undefined : offer.enrolledMachines;
  const current: AlwaysOnPlacement = enrolled?.some(
    (machine) => machine.machineId === site.homeMachineId,
  )
    ? 'alwaysOn'
    : 'machine';
  return (
    <SeoSiteMove
      siteName={site.displayName}
      machineName={props.machineName}
      current={current}
      offer={offer}
      seatLine={teamSeatLine(plan?.offers?.teams)}
      sent={sent}
      onMove={(target) => {
        props.onAgent(
          moveIntent(site, props.machineName, homeName(offer), target),
        );
        setSent(target);
      }}
      onClose={props.onClose}
    />
  );
}
