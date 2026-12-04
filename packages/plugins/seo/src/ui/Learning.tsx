/**
 * Learning: the two optional look-back templates (deploy impact for this site, weekly Social), the editable takeaways
 * Artifact, and the latest result in its honest state ("Too few samples yet"). Where a template runs is the shared
 * Always-On placement choice; its price and perks come from the Home's plan offer, never from this plugin.
 */
import {
  AlwaysOnPlacementChoice,
  Button,
  Item,
  ItemGroup,
  Stack,
  Toggle,
  Text,
  formatMinorAmount,
  type AlwaysOnOffer,
  type AlwaysOnPlacement,
} from '@happier-dev/plugin-ui';

export type SeoLearningTemplate = Readonly<{
  id: 'seo-deploy-impact-learning' | 'social-weekly-learning';
  title: string;
  line: string;
  enabled: boolean;
  /** Null when the Social plugin that owns this template is not installed. */
  available: boolean;
}>;

export type SeoLearningResult =
  | Readonly<{ kind: 'none' }>
  | Readonly<{ kind: 'noEligibleDeploys' }>
  | Readonly<{
      kind: 'written';
      changedPages: number;
      insufficientSample: boolean;
    }>;

/** Team seats from the Home's published plan catalog, as "$24 a seat"; null when the Home sells no Team seat. */
export function teamSeatLine(
  teams:
    | Readonly<{
        seatPrices: readonly Readonly<{
          interval: string;
          amountMinor: number;
          currency: string;
        }>[];
      }>
    | null
    | undefined,
  locale?: string,
): string | null {
  const seat = teams?.seatPrices.find((price) => price.interval === 'month');
  return seat
    ? `On a Team it comes with every seat, ${formatMinorAmount(seat.amountMinor, seat.currency, locale)} a seat.`
    : null;
}

export type SeoLearningProps = Readonly<{
  templates: readonly SeoLearningTemplate[];
  onToggle: (id: SeoLearningTemplate['id'], enabled: boolean) => void;
  offer: AlwaysOnOffer;
  seatLine: string | null;
  placement: AlwaysOnPlacement;
  onPlacementChange: (placement: AlwaysOnPlacement) => void;
  machineName: string;
  takeaways: Readonly<{ title: string; onOpen: () => void }> | null;
  result: SeoLearningResult;
}>;

export function SeoLearning(props: SeoLearningProps) {
  const { result } = props;
  return (
    <Stack gap="large" testID="seo-learning">
      <ItemGroup
        title="Look-back reviews"
        description="Two optional reviews that write down what worked. Nothing runs until you turn one on."
      >
        {props.templates.map((template) => (
          <Item
            key={template.id}
            title={template.title}
            subtitle={
              template.available ? template.line : 'Needs the Social plugin.'
            }
            accessory={
              <Toggle label={template.title} value={template.enabled} disabled={!template.available} onChange={(enabled) => props.onToggle(template.id, enabled)} testID={`seo-learning-${template.id}`} />
            }
          />
        ))}
      </ItemGroup>
      <ItemGroup
        title="Where it runs"
        description="A review can run on one of your machines or keep running while they sleep."
      >
        <AlwaysOnPlacementChoice
          offer={props.offer}
          value={props.placement}
          onChange={props.onPlacementChange}
          focus="deployments"
          machineDescription={`Runs on ${props.machineName} when it is online.`}
          alwaysOnDescription="Happier Cloud writes the takeaways while your machines sleep."
          accessibilityLabel="Where the review runs"
          testIDPrefix="seo-learning-placement"
        />
        {props.offer.kind === 'hosted' && props.seatLine ? (
          <Text
            variant="meta"
            tone="secondary"
            value={props.seatLine}
            testID="seo-learning-seat-line"
          />
        ) : null}
      </ItemGroup>
      <ItemGroup
        title="Deploy impact"
        description="Pages changed 14 to 28 days ago, compared over like-for-like windows."
        testID="seo-learning-result"
      >
        {result.kind === 'none' ? (
          <Text variant="meta" tone="secondary" value="No run yet." />
        ) : result.kind === 'noEligibleDeploys' ? (
          <Text
            variant="meta"
            tone="secondary"
            value="No deploy is old enough to compare yet."
          />
        ) : (
          <Stack gap="xsmall">
            <Text
              variant="label"
              value={
                result.insufficientSample
                  ? 'Too few samples yet'
                  : `${result.changedPages} changed pages compared`
              }
            />
            {result.insufficientSample ? (
              <Text
                variant="meta"
                tone="secondary"
                value={`${result.changedPages} pages changed, but too few searches or visits came in to conclude anything. A dash is a signal that wasn't measured, never a zero.`}
              />
            ) : null}
          </Stack>
        )}
        {props.takeaways ? (
          <Item
            title={props.takeaways.title}
            subtitle="Editable takeaways · the next run reads your edits"
            accessory={
              <Button
                title="Open"
                variant="secondary"
                size="small"
                onPress={props.takeaways.onOpen}
              />
            }
          />
        ) : null}
      </ItemGroup>
    </Stack>
  );
}
