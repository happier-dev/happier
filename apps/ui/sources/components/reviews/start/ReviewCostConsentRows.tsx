import * as React from 'react';
import { Item } from '@/components/ui/lists/Item';
import { SelectionCheckGlyph } from '@/components/ui/selection/SelectionCheckGlyph';
import { t } from '@/text';
import { useProjectedPluginLocalizedTextResolver } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { ReviewEngineListItem } from '@happier-dev/protocol/reviews/reviewEngines';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';

/**
 * The selected profile's paid consent for this start only, never a saved preference.
 */
export type ReviewCostConsentText = Readonly<Pick<NonNullable<ReviewEngineListItem['costConsent']>, 'title' | 'description' | 'text'>
  & Pick<ReviewEngineListItem, 'profileId'>>;

export type ReviewStartCostConsent = ReviewCostConsentText & Readonly<{
  id: string;
  engine: string;
  estimate?: string;
  accepted: boolean;
  onAcceptedChange: (accepted: boolean) => void;
}>;
export function useReviewCostConsentText() {
  const localize = useProjectedPluginLocalizedTextResolver();
  return <Cost extends ReviewCostConsentText>(cost: Cost): Cost => {
    const identity = cost.text && cost.profileId ? parseQualifiedPluginContributionKey(cost.profileId) : null;
    return identity && cost.text ? {
      ...cost,
      title: localize(identity.pluginId, cost.text.title),
      description: cost.text.description ? localize(identity.pluginId, cost.text.description) : cost.description,
    } : cost;
  };
}

export function ReviewCostConsentRows(props: Readonly<{ costs: readonly ReviewStartCostConsent[]; disabled?: boolean }>) {
  const localizeCost = useReviewCostConsentText();
  const costs = props.costs.map(localizeCost);
  const commands = useCurrentUiContextLocalCommands(props.disabled ? [] : costs.map(cost => ({
    key: `review.start.cost.${cost.id}`,
    title: cost.title,
    description: `review.start.cost.${cost.id} — Set this Review draft's cost acknowledgement with {value: boolean}.`,
    invoke: input => {
      if (!isJsonObject(input) || typeof input.value !== 'boolean') return false;
      cost.onAcceptedChange(input.value);
    },
  })), { unbound: 'local' });
  return <>{costs.map((cost, index) => (
        <Item
          key={cost.id}
          testID={index === 0 ? 'review-start-cost-consent' : `review-start-cost-consent:${cost.id}`}
          leftElement={
            <SelectionCheckGlyph
              state={cost.accepted ? 'checked' : 'unchecked'}
            />
          }
          title={cost.title}
          subtitle={cost.description ?? t('reviewWalkthrough.start.billedTo', {
            engine: cost.engine,
          })}
          subtitleLines={0}
          accessibilityRole="checkbox"
          accessibilityChecked={cost.accepted}
          onPress={() => { void commands.invoke(`review.start.cost.${cost.id}`, { value: !cost.accepted }); }}
          disabled={props.disabled}
          showChevron={false}
        />
  ))}</>;
}
