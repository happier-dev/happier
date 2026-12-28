import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { HappierMetadata } from '@happier-dev/plugin-ui/presentation';
import { readNextTeamSeatChargeV1, type TeamSeatsV1 } from '@happier-dev/protocol/teams';

import { formatMinorAmount } from '@/components/plans/planSurfaceCopy';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Icon } from '@/components/ui/icons/Icon';
import { t } from '@/text';

import { shownTeamSeatPrice, teamNextBill } from './teamPlanOverviewSummary';

export type TeamSeatCost = Readonly<{
  /** Paid seats before and after one more seated person. */
  paidSeats: number;
  seats: number;
  buysSeat: boolean;
  purchaseShown?: string;
  /** The seat turns the renewal of an ending plan on again. */
  renewsAgain: boolean;
  dueNow: string | null;
  nextTotal: string | null;
  /** What the seat adds to each monthly bill; nothing for a seat that ends with the plan. */
  monthlyIncrease: string | null;
}>;

/** What one more seated person costs this Team, from the billing owner's read. */
export function readTeamSeatCost(value: TeamSeatsV1, locale: string): TeamSeatCost {
  const { paidSeats, nextSeatDueNowMinor } = value;
  const price = shownTeamSeatPrice(value);
  const { seatedAfter, buysSeat, renewsPlan, purchaseShown } = readNextTeamSeatChargeV1(value);
  const nextTotal = teamNextBill(renewsPlan ? { ...value, billingActions: undefined } : value, locale, seatedAfter);
  const dueNowAmount = price && nextSeatDueNowMinor !== undefined
    ? formatMinorAmount(nextSeatDueNowMinor, price.currency, locale)
    : null;
  return {
    paidSeats,
    seats: Math.max(paidSeats, seatedAfter),
    buysSeat,
    purchaseShown,
    renewsAgain: renewsPlan,
    // A discount, an open balance or the moment of the charge can move it a little; a paid seat costs nothing for certain.
    dueNow: dueNowAmount && buysSeat ? t('teams.billing.aboutAmount', { amount: dueNowAmount }) : dueNowAmount,
    nextTotal,
    monthlyIncrease: price && nextTotal ? formatMinorAmount(price.amountMinor, price.currency, locale) : null,
  };
}

/** The receipt beside an owner's yes to a seat: the seats, what is due today and the next bill. */
export function TeamSeatReceipt({ cost, testID }: Readonly<{ cost: TeamSeatCost; testID: string }>) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  if (!cost.dueNow && !cost.nextTotal) return null;
  const glyph = (name: React.ComponentProps<typeof Icon>['name']) => (
    <Icon name={name} size={13} color={theme.colors.text.secondary} />
  );
  return (
    <HappierMetadata
      presentation="leaders"
      theme={pluginTheme}
      testID={testID}
      entries={[
        {
          label: t('teams.billing.receiptSeats'),
          value: cost.buysSeat ? `${cost.paidSeats} → ${cost.seats}` : `${cost.seats}`,
          glyph: glyph('users'),
        },
        ...(cost.dueNow ? [{
          label: t('planSurface.estimatedBeforeTax'),
          value: cost.dueNow,
          glyph: glyph('credit-card'),
        }] : []),
        ...(cost.nextTotal ? [{
          label: t('teams.billing.receiptNextBill'),
          value: t('teams.billing.perMonth', { amount: cost.nextTotal }),
          glyph: glyph('calendar'),
        }] : []),
      ]}
    />
  );
}
