import type { ReactElement, ReactNode } from 'react';

import { HappierMetadata } from '../../presentation/content/Foundation.js';
import {
  HappierRadioChoiceList,
  type HappierRadioChoiceOption,
} from '../../presentation/form/RadioChoiceList.js';
import { Icon } from '../Icon.js';
import {
  usePluginTheme,
  usePluginTranslation,
} from '../PluginUiProvider.js';
import type { AlwaysOnOffer } from './alwaysOnOffer.js';
import { alwaysOnPlanAdvantages, type AlwaysOnFocus } from './alwaysOnPlanAdvantages.js';

/** Where something that must stay online runs: one of the person's machines, or Always-On on their Home. */
export type AlwaysOnPlacement = 'machine' | 'alwaysOn';

const K = 'happier.plugin-ui.alwaysOn';

/** The quiet unit after every Always-On price. Monthly only (plan r3). */
export function useAlwaysOnPriceUnit(): string {
  return usePluginTranslation()(`${K}.perMonth`, '/mo');
}

export type AlwaysOnPlacementChoiceProps = Readonly<{
  /** The Home's offer. `unavailable` draws nothing: the surface keeps its machine-only setup. */
  offer: AlwaysOnOffer;
  value: AlwaysOnPlacement;
  onChange: (placement: AlwaysOnPlacement) => void;
  focus: AlwaysOnFocus;
  /** The surface's own one-line meaning of each choice ("One of your machines listens while it's online."). */
  machineDescription: string;
  alwaysOnDescription: string;
  /** What the machine row opens in place once chosen (the machine field). */
  machineDetail?: ReactNode;
  /**
   * What the Always-On row opens in place once chosen. Absent: the perks list while Always-On is still for sale,
   * nothing when it is Active or self-hosted. A surface passes its own detail only for a decision it owns (over cap).
   */
  alwaysOnDetail?: ReactNode;
  /** Whether this placement requires the plan for sale. */
  showPlanOffer?: boolean;
  /** Phone: shorter perk values so no leader truncates at 390. */
  compact?: boolean;
  accessibilityLabel: string;
  disabled?: boolean;
  testIDPrefix?: string;
}>;

/**
 * The one "where does it run" choice for every Always-On surface: On a machine (free, first) and Always-On on the
 * active Home. The Home's offer alone decides the second row: a price and perks while it is for sale, an "Active"
 * tag and no price once subscribed, and on a self-hosted Home a plain "Always-On on your Home" with no price.
 */
export function AlwaysOnPlacementChoice(
  props: AlwaysOnPlacementChoiceProps,
): ReactElement | null {
  const theme = usePluginTheme();
  const t = usePluginTranslation();
  const unit = useAlwaysOnPriceUnit();
  const { offer } = props;
  if (offer.kind === 'unavailable') return null;
  const hosted = offer.kind === 'hosted' ? offer : null;
  const forSale = props.showPlanOffer ?? hosted?.status === 'available';
  const perks =
    hosted && forSale ? (
      <HappierMetadata
        presentation="leaders"
        theme={theme}
        entries={alwaysOnPlanAdvantages(hosted, t, {
          focus: props.focus,
          ...(props.compact ? { compact: true } : {}),
        })}
        testID={`${props.testIDPrefix ?? 'always-on'}-perks`}
      />
    ) : null;
  const alwaysOnDetail = props.alwaysOnDetail ?? perks;
  const options: HappierRadioChoiceOption<AlwaysOnPlacement>[] = [
    {
      id: 'machine',
      title: t(`${K}.machine.title`, 'On a machine'),
      description: props.machineDescription,
      leading: <Icon name="desktop" size="small" tone="secondary" />,
      // Free is the contrast to a price; a self-hosted Home has no prices to contrast with.
      ...(hosted ? { trailing: t(`${K}.free`, 'Free') } : {}),
      ...(props.value === 'machine' && props.machineDetail
        ? { detail: props.machineDetail }
        : {}),
    },
    {
      id: 'alwaysOn',
      title: hosted
        ? t(`${K}.hosted.title`, 'Always-On on {home}', {
            home: hosted.homeName,
          })
        : t(`${K}.selfHosted.title`, 'Always-On on your Home'),
      description: props.alwaysOnDescription,
      leading: <Icon name="globe" size="small" tone="secondary" />,
      ...(hosted?.status === 'active'
        ? { tag: t(`${K}.active`, 'Active') }
        : {}),
      ...(forSale && hosted?.price
        ? { trailing: hosted.price.amount, trailingUnit: unit }
        : {}),
      ...(props.value === 'alwaysOn' && alwaysOnDetail
        ? { detail: alwaysOnDetail }
        : {}),
    },
  ];
  return (
    <HappierRadioChoiceList
      presentation="rows"
      theme={theme}
      options={options}
      value={props.value}
      onChange={props.onChange}
      accessibilityLabel={props.accessibilityLabel}
      testIDPrefix={props.testIDPrefix ?? 'always-on-placement'}
      {...(props.disabled ? { disabled: true } : {})}
    />
  );
}
