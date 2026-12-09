import type { ReactElement } from 'react';

import { HappierMetadata } from '../../presentation/content/Foundation.js';
import { HappierDecisionBlock } from '../../presentation/form/DecisionBlock.js';
import { alwaysOnPlanAdvantages } from './alwaysOnPlanAdvantages.js';
import { usePluginTheme, usePluginTranslation, type PluginTranslate } from '../PluginUiProvider.js';
import { useAlwaysOnPriceUnit } from './AlwaysOnPlacementChoice.js';
import {
  resolveManagedServerBilling,
  type AlwaysOnOffer,
  type AlwaysOnPrice,
} from './alwaysOnOffer.js';

const K = 'happier.plugin-ui.alwaysOn.managedServer';

type HostedOffer = Extract<AlwaysOnOffer, { kind: 'hosted' }>;

const ENGLISH_ORDINAL_SUFFIX = { one: 'st', two: 'nd', few: 'rd', other: 'th' } as const;
let cachedOrdinalPluralRulesCtor: typeof Intl.PluralRules | null = null;
let cachedEnglishOrdinalRules: Intl.PluralRules | null = null;

function getEnglishOrdinalPluralRules(): Intl.PluralRules | null {
  const Ctor = typeof Intl !== 'undefined' ? Intl.PluralRules : undefined;
  if (typeof Ctor !== 'function') return null;
  if (cachedOrdinalPluralRulesCtor !== Ctor || !cachedEnglishOrdinalRules) {
    cachedOrdinalPluralRulesCtor = Ctor;
    cachedEnglishOrdinalRules = new Ctor('en', { type: 'ordinal' });
  }
  return cachedEnglishOrdinalRules;
}

/** "4th" in English; other locales get the number in their own `{ordinal}` template. */
function ordinal(value: number, locale: string | undefined): string {
  if (!locale || !locale.toLowerCase().startsWith('en')) return String(value);
  const rules = getEnglishOrdinalPluralRules();
  if (!rules) return String(value);
  const rule = rules.select(value) as
    | keyof typeof ENGLISH_ORDINAL_SUFFIX
    | 'zero'
    | 'many';
  return `${value}${rule in ENGLISH_ORDINAL_SUFFIX ? ENGLISH_ORDINAL_SUFFIX[rule as keyof typeof ENGLISH_ORDINAL_SUFFIX] : 'th'}`;
}

/** What ending the plan does, once, under the block: the Home stops looking after it; the servers keep running. */
function lapseLine(offer: HostedOffer, t: PluginTranslate): string {
  return offer.planName
    ? t(`${K}.lapse`, 'If {plan} ends, {home} stops looking after it. Your servers keep running.', {
      plan: offer.planName, home: offer.homeName })
    : t(`${K}.lapse.unnamed`, 'If Always-On ends, {home} stops looking after it. Your servers keep running.', {
      home: offer.homeName });
}

export type ManagedServerBillingBlockProps = Readonly<{
  offer: AlwaysOnOffer;
  /**
   * Machines the Home looks after for this Account now. Absent: the count the Home publishes with its offer.
   */
  activeManagedServers?: number;
  /** One extra managed server's monthly price. Absent: the Home's own add-on price from its plan config. */
  extraServerPrice?: AlwaysOnPrice | null;
  locale?: string;
  testID?: string;
}>;

/**
 * The billing decision a server looked after by the Home closes with, embedded by Deployments ("Looked after by")
 * right above the primary: a hairline, what it needs and what it costs once, its facts in the quiet box, and the lapse
 * line under it. It draws nothing on a self-hosted Home or while the Account has spare capacity.
 */
export function ManagedServerBillingBlock(
  props: ManagedServerBillingBlockProps,
): ReactElement | null {
  const theme = usePluginTheme();
  const t = usePluginTranslation();
  const unit = useAlwaysOnPriceUnit();
  const state = resolveManagedServerBilling({
    offer: props.offer,
    activeManagedServers: props.activeManagedServers
      ?? (props.offer.kind === 'hosted' ? props.offer.activeManagedServers ?? 0 : 0),
    ...(props.extraServerPrice === undefined ? {} : { extraServerPrice: props.extraServerPrice }),
  });
  const testID = props.testID ?? 'managed-server-billing';
  if (state.kind === 'none' || props.offer.kind !== 'hosted') return null;
  const offer = props.offer;
  if (state.kind === 'requiresAlwaysOn') {
    return (
      <HappierDecisionBlock
        divided
        frame="quiet"
        theme={theme}
        testID={testID}
        title={offer.planName
          ? t(`${K}.requires.title`, '{home} needs {plan} · Always-On', { home: offer.homeName, plan: offer.planName })
          : t(`${K}.requires.title.unnamed`, '{home} needs Always-On', { home: offer.homeName })}
        {...(state.price ? { price: state.price.amount, priceUnit: unit } : {})}
        lead={t(`${K}.requires.lead`, 'Looking after servers around the clock needs Always-On.')}
        footnote={lapseLine(offer, t)}
      >
        <HappierMetadata presentation="leaders" theme={theme} testID={`${testID}-facts`}
          entries={alwaysOnPlanAdvantages(offer, t)} />
      </HappierDecisionBlock>
    );
  }
  return (
    <HappierDecisionBlock
      divided
      frame="quiet"
      theme={theme}
      testID={testID}
      title={t(`${K}.extra.title`, 'Add a {ordinal} managed server', {
        ordinal: ordinal(state.nextOrdinal, props.locale),
      })}
      {...(state.addOnPrice ? { price: `+${state.addOnPrice.amount}`, priceUnit: unit } : {})}
      lead={t(`${K}.extra.lead`, 'Your {count} servers included in Always-On are in use.', { count: state.included })}
      footnote={lapseLine(offer, t)}
    />
  );
}

export type CloudCheckPackDetailProps = Readonly<{
  includedServerMonitors: number;
  /** The pack the billing owner sells: how many checks and its monthly price. */
  pack: Readonly<{ checks: number; price: AlwaysOnPrice }> | null;
  testID?: string;
}>;

/**
 * Inside the chosen Always-On row when every included cloud check is in use: what continuing adds and its price, under
 * a hairline. Without a pack on sale it states the limit only.
 */
export function CloudCheckPackDetail(
  props: CloudCheckPackDetailProps,
): ReactElement {
  const theme = usePluginTheme();
  const t = usePluginTranslation();
  const unit = useAlwaysOnPriceUnit();
  const P = 'happier.plugin-ui.alwaysOn.checkPack';
  return props.pack ? (
    <HappierDecisionBlock
      divided
      theme={theme}
      testID={props.testID ?? 'cloud-check-pack'}
      title={t(`${P}.title`, 'Add {count} cloud checks', {
        count: props.pack.checks,
      })}
      price={`+${props.pack.price.amount}`}
      priceUnit={unit}
      lead={t(
        `${P}.lead`,
        'Your {count} included checks are in use — continuing adds this pack.',
        { count: props.includedServerMonitors },
      )}
    />
  ) : (
    <HappierDecisionBlock
      divided
      theme={theme}
      testID={props.testID ?? 'cloud-check-pack'}
      title={t(`${P}.full.title`, 'All {count} included checks are in use', {
        count: props.includedServerMonitors,
      })}
      lead={t(
        `${P}.full.lead`,
        'Run this check on a machine, or remove a cloud check first.',
      )}
    />
  );
}
