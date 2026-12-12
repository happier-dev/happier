/**
 * Learning shows deploy takeaways and the Home's Always-On offer for scheduled work.
 */
import { useState, type ReactNode } from 'react';
import {
  Button,
  ErrorState,
  Item,
  ItemGroup,
  Stack,
  Toggle,
  Text,
  formatMinorAmount,
  resolveAlwaysOnOffer,
  useAlwaysOnPriceUnit,
  useExecutePluginAction,
  usePluginHostApi,
  type AlwaysOnOffer,
} from '@happier-dev/plugin-ui';
import type { learnDeployImpact } from '../deployLearning.js';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from '../seoActionIds.js';
import { useSeoRead } from './useSeoRead.js';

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
      artifactId?: string;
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

/**
 * What Always-On would add, as information only. The deploy review always runs on the site's Machine, so there is
 * nothing to choose here; the plan prices come from the Home's catalog through `resolveAlwaysOnOffer`.
 */
function AlwaysOnNote(
  props: Readonly<{ offer: Exclude<AlwaysOnOffer, { kind: 'unavailable' }>; seatLine: string | null; machineName: string }>,
) {
  const unit = useAlwaysOnPriceUnit();
  const { offer } = props;
  const title = offer.kind === 'hosted' ? `Always-On on ${offer.homeName}` : 'Always-On on your Home';
  const hosted = offer.kind === 'hosted' ? offer : null;
  const offerLine = !hosted
    ? 'Your Home runs Always-On on your own server. Scheduled work that supports it keeps running while your machines sleep.'
    : hosted.status === 'active'
      ? 'Always-On is active on this Account. Scheduled work that supports it keeps running while your machines sleep.'
      : hosted.price
        ? `Always-On is included in ${hosted.planName ?? 'a paid plan'} at ${hosted.price.amount}${unit}. It keeps supported scheduled work running while your machines sleep.`
        : `Always-On is included in ${hosted.planName ?? 'a paid plan'}. It keeps supported scheduled work running while your machines sleep.`;
  return (
    <ItemGroup
      title={title}
      description={`Deploy reviews run on ${props.machineName} today, while it is online.`}
      testID="seo-learning-always-on"
    >
      <Stack gap="xsmall">
        <Text variant="meta" tone="secondary" value={offerLine} />
        {hosted?.status === 'available' && props.seatLine ? (
          <Text variant="meta" tone="secondary" value={props.seatLine} testID="seo-learning-seat-line" />
        ) : null}
      </Stack>
    </ItemGroup>
  );
}

export type SeoLearningProps = Readonly<{
  templates?: readonly SeoLearningTemplate[];
  onToggle?: (id: SeoLearningTemplate['id'], enabled: boolean) => void;
  reviewAction?: ReactNode;
  offer: AlwaysOnOffer;
  seatLine: string | null;
  machineName: string;
  takeaways: Readonly<{ title: string; onOpen: () => void }> | null;
  result: SeoLearningResult;
}>;

export function SeoLearning(props: SeoLearningProps) {
  const { result } = props;
  return (
    <Stack gap="large" testID="seo-learning">
      {props.templates?.length ? <ItemGroup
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
              <Toggle label={template.title} value={template.enabled} disabled={!template.available} onChange={(enabled) => props.onToggle?.(template.id, enabled)} testID={`seo-learning-${template.id}`} />
            }
          />
        ))}
      </ItemGroup> : null}
      {props.offer.kind !== 'unavailable' ? (
        <AlwaysOnNote offer={props.offer} seatLine={props.seatLine} machineName={props.machineName} />
      ) : null}
      <ItemGroup
        title="Deploy impact"
        description="Pages changed 14 to 28 days ago, compared over like-for-like windows."
        testID="seo-learning-result"
      >
        {props.reviewAction}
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

export function SeoSiteLearning({ siteId, machineName, connectedAccount, latestLearningArtifactId }: Readonly<{
  siteId: string;
  machineName: string;
  connectedAccount: NonNullable<Parameters<typeof learnDeployImpact>[0]['connectedAccount']> | null;
  latestLearningArtifactId?: string;
}>) {
  const host = usePluginHostApi();
  const [result, setResult] = useState<SeoLearningResult>({ kind: 'none' });
  const [planRead] = useSeoRead(
    signal => host.executeAction('account.plan.get', {}, { signal }) as Promise<
      Parameters<typeof resolveAlwaysOnOffer>[0]['plan']
    >,
    [host],
  );
  const plan = planRead.kind === 'ready' ? planRead.value : null;
  const offer = resolveAlwaysOnOffer({ plan, homeName: 'your Home' });
  const review = useExecutePluginAction({ pluginId: SEO_PLUGIN_ID, localId: SEO_ACTION_IDS.deployLearning });

  async function runReview() {
    const outcome = await review.execute({ siteId, connectedAccount });
    if (outcome.status !== 'success') return;
    const value = outcome.result as Awaited<ReturnType<typeof learnDeployImpact>>;
    if ('status' in value && value.status === 'written') {
      setResult({ kind: 'written', changedPages: value.changedPages, insufficientSample: value.insufficientSample,
        artifactId: value.artifactId });
    } else if ('status' in value && value.status === 'no_eligible_deploys') {
      setResult({ kind: 'noEligibleDeploys' });
    }
  }

  const artifactId = (result.kind === 'written' ? result.artifactId : undefined) ?? latestLearningArtifactId;
  return (
    <SeoLearning
      offer={offer}
      seatLine={teamSeatLine(plan?.offers?.teams)}
      machineName={machineName}
      result={result}
      takeaways={artifactId ? {
        title: 'Deploy takeaways',
        onOpen: async () => {
          try { await host.openResource({ kind: 'artifact', artifactId }); }
          catch { await host.notify('Deploy takeaways could not be opened.', { severity: 'error' }); }
        },
      } : null}
      reviewAction={
        <Stack gap="small" align="flex-start">
          <Button title="Run deploy review" onPress={runReview} busy={review.execution.status === 'pending'} />
          {review.execution.status === 'error' || review.execution.status === 'outcomeUnknown'
            ? <ErrorState title={review.execution.message} details={review.execution.code} />
            : null}
        </Stack>
      }
    />
  );
}
