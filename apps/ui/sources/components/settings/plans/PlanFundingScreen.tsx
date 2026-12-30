import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import type { AccountPlanResponseV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import type { PublicProviderOfferV1 } from '@happier-dev/protocol/plans/providerOffersV1';

import {
  formatMinorAmount,
  monthlyPrice,
} from '@/components/plans/planSurfaceCopy';
import { SettingRow } from '@/components/settings/shell/SettingRow';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { ConnectedServiceMark } from '@/components/settings/connectedServices/ConnectedServiceMark';
import { resolveQualifiedConnectedServiceRegistryDisplayName } from '@/components/settings/connectedServices/model/resolveConnectedServiceDisplayName';
import { useProjectedConnectedServicesRegistry, useProjectedPluginLocalizedTextResolver } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import {
  readProviderOfferPlatformMode,
  useProviderOffers,
} from '@/hooks/server/useProviderOffers';
import {
  useAccountPlan,
  type AccountPlanEntry,
} from '@/sync/domains/plans/accountPlanResource';
import { partitionFundingOffers } from '@/sync/domains/providerOffers/signupLink';
import { showsHostedPrices } from '@/sync/domains/purchases/purchaseFlow';
import { useSettingMutable } from '@/sync/store/hooks';
import { t } from '@/text';

import { PLAN_FUNDING_SETTINGS } from './planFundingSettings';
import { PlanFootnote, PlanFootnotes } from './PlanFootnote';

type PlanOffers = NonNullable<AccountPlanResponseV1['offers']>;
const selectOffers = (entry: AccountPlanEntry): PlanOffers | null =>
  entry.data?.offers ?? null;

type Charge = Readonly<{
  id: string;
  icon: IconName;
  title: string;
  subtitle: string;
  price: string | null;
}>;

function lowestAddOnPrice(offers: PlanOffers) {
  const alwaysOn = offers.alwaysOn;
  const currency = alwaysOn?.alwaysOn.currency;
  const alwaysOnPrices = [alwaysOn?.managedServers.unitPriceCents, alwaysOn?.serverMonitors.packPriceCents]
    .flatMap(amountMinor => amountMinor && currency ? [{ amountMinor, currency }] : []);
  let lowest: Readonly<{ amountMinor: number; currency: string }> | null = null;
  for (const offer of [...alwaysOnPrices, ...(offers.voicePacks ?? []), ...(offers.backupVault ?? [])]) {
    if (!lowest || offer.amountMinor < lowest.amountMinor) lowest = offer;
  }
  return lowest;
}

/**
 * "What Happier charges for": prices from the plan read, with a public catalog fallback for plans, seats and Supporter.
 * Prices show only where this app may show web prices (`showsHostedPrices`); native apps name what Happier
 * charges for, and their store sheet shows its own prices.
 */
function buildCharges(offers: PlanOffers | null): readonly Charge[] {
  const priced = showsHostedPrices();
  const catalog = HAPPIER_CLOUD_PLANS_CATALOG_V1;
  const prices = (priced ? offers?.plans ?? catalog.config.plans : [])
    .flatMap((plan) => {
      const price = monthlyPrice(plan);
      return price && price.amountMinor > 0 ? [price] : [];
    })
    .sort((left, right) => left.amountMinor - right.amountMinor);
  const cheapest = prices[0];
  const dearest = prices[prices.length - 1];
  const seatPrices = offers ? offers.teams?.seatPrices ?? [] : catalog.config.teams?.seatPrices ?? [];
  const seat = priced ? monthlyPrice({ prices: seatPrices }) : null;
  const addOnFrom = priced && offers ? lowestAddOnPrice(offers) : null;
  const supporterFromMinor = priced
    ? offers?.supporter?.minimumMinor ?? (offers === null ? catalog.config.supporter?.minimumMinor ?? null : null)
    : null;
  return [
    {
      id: 'plans',
      icon: 'credit-card',
      title: t('planSurface.funding.cloudPlansTitle'),
      subtitle: t('planSurface.funding.cloudPlansSubtitle'),
      price:
        cheapest && dearest
          ? cheapest.amountMinor === dearest.amountMinor
            ? t('planSurface.funding.perMonth', { price: formatMinorAmount(cheapest.amountMinor, cheapest.currency) })
            : t('planSurface.funding.rangePerMonth', {
                from: formatMinorAmount(cheapest.amountMinor, cheapest.currency),
                to: formatMinorAmount(dearest.amountMinor, dearest.currency),
              })
          : null,
    },
    {
      id: 'seats',
      icon: 'users',
      title: t('planSurface.funding.teamSeatsTitle'),
      subtitle: t('planSurface.funding.teamSeatsSubtitle'),
      price: seat
        ? t('planSurface.funding.perSeat', {
            price: formatMinorAmount(seat.amountMinor, seat.currency),
          })
        : null,
    },
    {
      id: 'addOns',
      icon: 'archive',
      title: t('planSurface.funding.addOnsTitle'),
      subtitle: t('planSurface.funding.addOnsSubtitle'),
      price:
        addOnFrom === null
          ? null
          : t('planSurface.funding.from', {
              price: formatMinorAmount(addOnFrom.amountMinor, addOnFrom.currency),
            }),
    },
    {
      id: 'supporters',
      icon: 'heart',
      title: t('planSurface.funding.supportersTitle'),
      subtitle: t('planSurface.funding.supportersSubtitle'),
      price:
        supporterFromMinor === null
          ? null
          : t('planSurface.funding.from', {
              price: formatMinorAmount(
                supporterFromMinor,
                offers?.supporter?.currency ?? catalog.currency,
              ),
            }),
    },
  ];
}

/**
 * Settings › Plans › How Happier is funded (C3, lab arFunding b): what Happier charges for, the
 * referral-link preference with the services that have one, and the offers that only help the person.
 * The Plans feature decision controls entry to this route.
 */
export function PlanFundingScreen() {
  const { theme } = useUnistyles();
  const presented = useLayoutPresentationActive();
  const planOffers = useAccountPlan(selectOffers, { enabled: presented });
  const charges = React.useMemo(() => buildCharges(planOffers), [planOffers]);
  const offers = useProviderOffers(presented);
  const platformMode = readProviderOfferPlatformMode();
  const { referral, promos } = React.useMemo(
    () => partitionFundingOffers(offers.offers, platformMode),
    [offers.offers, platformMode],
  );
  const [showReferralLinks, setShowReferralLinks] =
    useSettingMutable('showReferralLinks');
  const iconColor = theme.colors.text.secondary;

  return (
    <ItemList pageColumn="reading" testID="plan-funding-screen">
      <SettingsPageHeader description={t('planSurface.funding.description')} />

      <ItemGroup
        title={t('planSurface.funding.chargesTitle')}
        description={t('planSurface.funding.chargesDescription')}
        testID="plan-funding-charges"
      >
        {charges.map((charge) => (
          <Item
            key={charge.id}
            testID={`plan-funding-charge-${charge.id}`}
            icon={<Icon name={charge.icon} size={22} color={iconColor} />}
            title={charge.title}
            subtitle={charge.subtitle}
            subtitleLines={0}
            {...(charge.price ? { detail: charge.price } : {})}
            showChevron={false}
          />
        ))}
      </ItemGroup>

      <ItemGroup
        title={t('planSurface.funding.referralTitle')}
        description={t('planSurface.funding.referralDescription')}
        testID="plan-funding-referral"
      >
        <SettingRow
          setting={PLAN_FUNDING_SETTINGS.settings.showReferralLinks}
          subtitleLines={0}
          showChevron={false}
          rightElement={
            <Switch
              testID="plan-funding-referral-switch"
              value={showReferralLinks}
              onValueChange={setShowReferralLinks}
              accessibilityLabel={t('planSurface.funding.referralSwitchTitle')}
            />
          }
        />
      </ItemGroup>

      <ItemGroup
        title={t('planSurface.funding.servicesTitle')}
        titleRole="label"
        testID="plan-funding-services"
      >
        {offers.status === 'error' && referral.length === 0 ? (
          <Item
            testID="plan-funding-services-error"
            title={t('planSurface.funding.servicesError')}
            showChevron={false}
            rightElement={
              <RoundButton
                size="small"
                display="secondary"
                title={t('common.retry')}
                onPress={offers.retry}
              />
            }
          />
        ) : offers.status === 'loading' ? (
          <Item
            testID="plan-funding-services-loading"
            title={t('common.loading')}
            showChevron={false}
          />
        ) : referral.length === 0 ? (
          <Item
            testID="plan-funding-services-empty"
            title={t('planSurface.funding.servicesEmpty')}
            showChevron={false}
          />
        ) : (
          referral.map((offer) => (
            <FundingServiceRow
              key={`${offer.pluginId}/${offer.descriptorId}`}
              offer={offer}
            />
          ))
        )}
      </ItemGroup>
      {/* The lock line belongs to the list above it, on the page's text edge like the Plans footnotes. */}
      <ItemGroup surface="none" header="none" testID="plan-funding-lock-group">
        <PlanFootnotes>
          <PlanFootnote icon="lock" testID="plan-funding-lock">
            {t('planSurface.funding.lockNote')}
          </PlanFootnote>
        </PlanFootnotes>
      </ItemGroup>

      {promos.length > 0 ? (
        <ItemGroup
          title={t('planSurface.funding.offersTitle')}
          description={t('planSurface.funding.offersDescription')}
          testID="plan-funding-offers"
        >
          {promos.map((offer) => (
            <FundingServiceRow
              key={`${offer.pluginId}/${offer.descriptorId}`}
              offer={offer}
            />
          ))}
        </ItemGroup>
      ) : null}
    </ItemList>
  );
}

/** One service: its mark and name, then what its link does (referral) or what it gives (promo). */
function FundingServiceRow(props: Readonly<{ offer: PublicProviderOfferV1 }>) {
  const { offer } = props;
  const registry = useProjectedConnectedServicesRegistry();
  const localizePluginText = useProjectedPluginLocalizedTextResolver();
  const service = { pluginId: offer.pluginId, localId: offer.descriptorId };
  const name = resolveQualifiedConnectedServiceRegistryDisplayName(
    registry,
    service,
    t,
    localizePluginText,
  );
  const promo = offer.kind === 'promo';
  return (
    <Item
      testID={`plan-funding-service-${offer.pluginId}/${offer.descriptorId}`}
      icon={
        <ConnectedServiceMark
          legacyServiceId={null}
          service={service}
          pluginId={offer.pluginId}
        />
      }
      title={name}
      {...(promo && offer.userBenefit ? { subtitle: offer.userBenefit } : {})}
      {...(promo
        ? {}
        : {
            detail: t(
              offer.kind === 'referral_credit'
                ? 'planSurface.funding.kindReferralCredit'
                : 'planSurface.funding.kindAffiliate',
            ),
          })}
      showChevron={false}
    />
  );
}

/** Settings › Plans: the row that opens How Happier is funded (lab arFunding bEntry). */
export function PlanFundingEntry(props: Readonly<{ onPress: () => void }>) {
  const { theme } = useUnistyles();
  return (
    <Item
      testID="plan-funding-entry"
      icon={
        <Icon
          name="currency-dollar"
          size={22}
          color={theme.colors.text.secondary}
        />
      }
      title={t('planSurface.funding.title')}
      subtitle={t('planSurface.funding.rowSubtitle')}
      onPress={props.onPress}
    />
  );
}
