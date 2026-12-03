import type { ReactElement } from 'react';

import { HappierMetadata } from '../../presentation/content/Foundation.js';
import { HappierDecisionBlock } from '../../presentation/form/DecisionBlock.js';
import { Icon } from '../Icon.js';
import { usePluginTheme, usePluginTranslation } from '../PluginUiProvider.js';
import { useAlwaysOnPriceUnit } from './AlwaysOnPlacementChoice.js';
import {
  resolveManagedServerBilling,
  type AlwaysOnOffer,
  type AlwaysOnPrice,
} from './alwaysOnOffer.js';

const K = 'happier.plugin-ui.alwaysOn.managedServer';

/** "4th" in English; other locales get the number in their own `{ordinal}` template. */
function ordinal(value: number, locale: string | undefined): string {
  if (!locale || !locale.toLowerCase().startsWith('en')) return String(value);
  const suffix = { one: 'st', two: 'nd', few: 'rd', other: 'th' } as const;
  const rule = new Intl.PluralRules('en', { type: 'ordinal' }).select(value) as
    | keyof typeof suffix
    | 'zero'
    | 'many';
  return `${value}${rule in suffix ? suffix[rule as keyof typeof suffix] : 'th'}`;
}

export type ManagedServerBillingBlockProps = Readonly<{
  offer: AlwaysOnOffer;
  /** Machines that host at least one deployment environment; coding machines and sandboxes never count. */
  activeManagedServers: number;
  /** One extra managed server's monthly price, from the billing owner. Without it the block names the limit only. */
  extraServerPrice?: AlwaysOnPrice | null;
  /** Phone: shorter fact values so no leader truncates at 390. */
  compact?: boolean;
  locale?: string;
  testID?: string;
}>;

/**
 * The billing decision a managed-server deploy closes with, embedded by Deployments under "Runs on" right above the
 * primary: a hairline, then what it needs and what it costs, once. It draws nothing on a self-hosted Home or while
 * the Account is under its allowance.
 */
export function ManagedServerBillingBlock(
  props: ManagedServerBillingBlockProps,
): ReactElement | null {
  const theme = usePluginTheme();
  const t = usePluginTranslation();
  const unit = useAlwaysOnPriceUnit();
  const state = resolveManagedServerBilling({
    offer: props.offer,
    activeManagedServers: props.activeManagedServers,
    ...(props.extraServerPrice === undefined
      ? {}
      : { extraServerPrice: props.extraServerPrice }),
  });
  const testID = props.testID ?? 'managed-server-billing';
  if (state.kind === 'none') return null;
  if (state.kind === 'requiresAlwaysOn') {
    return (
      <HappierDecisionBlock
        divided
        theme={theme}
        testID={testID}
        title={t(`${K}.requires.title`, 'Managed servers require Always-On')}
        {...(state.price ? { price: state.price.amount, priceUnit: unit } : {})}
        lead={t(
          `${K}.requires.lead`,
          'Deploying apps to a managed server needs Always-On.',
        )}
      >
        <HappierMetadata
          presentation="leaders"
          theme={theme}
          testID={`${testID}-facts`}
          entries={[
            {
              label: t(`${K}.fact.servers`, 'managed servers'),
              value: t(
                'happier.plugin-ui.alwaysOn.perk.included',
                '{count} included',
                { count: state.includedManagedServers },
              ),
              glyph: <Icon name="database" size="small" tone="secondary" />,
              tone: 'neutral',
            },
            ...(state.includedServerMonitors > 0
              ? [
                  {
                    label: t(`${K}.fact.channelsChecks`, 'channels & checks'),
                    value: props.compact
                      ? t(
                          `${K}.fact.channelsChecks.valueShort`,
                          '24/7 + {count} checks',
                          { count: state.includedServerMonitors },
                        )
                      : t(
                          `${K}.fact.channelsChecks.value`,
                          '24/7 + {count} cloud checks',
                          { count: state.includedServerMonitors },
                        ),
                    glyph: (
                      <Icon
                        name="conversations"
                        size="small"
                        tone="secondary"
                      />
                    ),
                  },
                ]
              : []),
            {
              label: props.compact
                ? t(`${K}.fact.machines.short`, 'machines & sandboxes')
                : t(`${K}.fact.machines`, 'coding machines & sandboxes'),
              value: t(
                'happier.plugin-ui.alwaysOn.perk.machines.value',
                'Free · Unlimited',
              ),
              glyph: <Icon name="desktop" size="small" tone="secondary" />,
            },
          ]}
        />
      </HappierDecisionBlock>
    );
  }
  return (
    <HappierDecisionBlock
      divided
      theme={theme}
      testID={testID}
      title={t(`${K}.extra.title`, 'Add a {ordinal} managed server', {
        ordinal: ordinal(state.nextOrdinal, props.locale),
      })}
      {...(state.addOnPrice
        ? { price: `+${state.addOnPrice.amount}`, priceUnit: unit }
        : {})}
      lead={t(
        `${K}.extra.lead`,
        'Your {count} servers included in Always-On are in use.',
        { count: state.included },
      )}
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
