import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierMetadata, HappierSkeletonBlock, happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton, RoundButtonSizeScope } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { MeterBar } from '@/components/ui/lists/MeterBar';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { t } from '@/text';
import type { MachineSetupV1 } from '@happier-dev/protocol/machines/managed/machineSetupV1';
import { describeMachineSetup } from './MachineSetupSection';

import {
  ManagedMachineKeepControl,
  type ManagedMachineKeepControlProps,
} from './ManagedMachineKeepControl';
import {
  type ManagedReceiptCost,
  type ManagedReceiptFact,
} from './managedMachineDisplay';
import { formatPriceSource, formatPriceUnit, formatProviderAmount, presentManagedCost } from '@/components/ui/presentation/providerCostPresentation';

export type ManagedReceiptAction = Readonly<{
  label: string;
  onPress: () => void;
  icon?: React.ReactNode;
  disabled?: boolean;
  /** Why it can't be pressed, on hover and to assistive technology. */
  disabledReason?: string;
  loading?: boolean;
  testID?: string;
}>;

/** The one summary of a machine's choices (plan 51): configurator, preset and created machine. */
export type ManagedReceiptModel = Readonly<{
  /**
   * "Your new machine", "Made from Build box · revision 3 · Oct 4", "Each one is made like this · revision 4". Empty for
   * a cloud computer the Home made: this person never saw a preset it came from.
   */
  caption: string;
  mark: React.ReactNode;
  name: string;
  spec: string;
  onRename?: () => void;
  facts: readonly ManagedReceiptFact[];
  /** `null` for a resource that no longer exists: nothing runs or bills, so the receipt is only its record. */
  cost: ManagedReceiptCost | null;
  /**
   * `lead` (default): the cost is the receipt's figure, where a machine is being chosen or runs. `fact`: a preset's
   * receipt describes each machine it will make, so its cost reads at fact weight (lab `p/editor` puts it in a row).
   */
  costPlacement?: 'lead' | 'fact';
  /** The exact reviewed launch; rendering is owned by the shared Environment section. */
  setup?: MachineSetupV1;
  keep?: Omit<
    ManagedMachineKeepControlProps,
    'presentation' | 'testID' | 'showLabel'
  >;
  /**
   * One quiet line under the secondary actions: what they leave out or when they apply (a one-off
   * deadline is not saved into a preset; a preset's edits reach only new machines).
   */
  secondaryNote?: string;
  /** Configurator: the one primary action and its billing footnote. */
  primary?: ManagedReceiptAction & Readonly<{ footnote?: string }>;
  /** Created machine: quiet power actions at the foot, where the consequence is stated. */
  secondary?: readonly (ManagedReceiptAction &
    Readonly<{ tone?: 'bordered' | 'text' }>)[];
}>;

/**
 * The receipt: identity, the facts that were chosen, what it costs (a provider price with when it was
 * checked, a share of this computer, or "billed directly"), Keep it, and the action. One component for
 * every place a machine's choices are summarized; read-only callers simply omit the editable parts.
 */
export const MachineConfigurationReceipt = React.memo(
  function MachineConfigurationReceipt(
    props: Readonly<{
      model: ManagedReceiptModel;
      /** `flat` inside a surface that is already a card (the phone's receipt sheet): no second border, dividers kept. */
      surface?: 'card' | 'flat';
      testID: string;
    }>,
  ) {
    const { model } = props;
    const { theme } = useUnistyles();
    const presentationTheme = usePluginUiTheme(theme);
    const facts = [...model.facts, ...describeMachineSetup(model.setup)];
    return (
      <ItemGroup accessibilityLabel={model.caption || model.name} surface={props.surface === 'flat' ? 'none' : undefined}>
        <SectionContentRow>
          {model.caption ? <Text style={styles.caption}>{model.caption}</Text> : null}
          <View style={styles.identity}>
            {model.mark ? <View style={styles.mark}>{model.mark}</View> : null}
            <View style={styles.identityText}>
              <View style={styles.nameRow}>
                <Text style={styles.name} numberOfLines={1}>
                  {model.name}
                </Text>
                {model.onRename ? (
                  <IconButton
                    testID={`${props.testID}:rename`}
                    iconName="pencil-simple"
                    accessibilityLabel={t('managedMachines.receipt.rename')}
                    variant="plain"
                      onPress={model.onRename}
                  />
                ) : null}
              </View>
              {model.spec ? (
                <Text style={styles.spec} numberOfLines={2}>
                  {model.spec}
                </Text>
              ) : null}
            </View>
          </View>
        </SectionContentRow>
        {facts.length > 0 ? (
        <SectionContentRow>
          <HappierMetadata
            theme={presentationTheme}
            testID={`${props.testID}:facts`}
            entries={facts.map((fact) => ({
              label: fact.label,
              value: fact.value ?? '',
              testID: `${props.testID}:fact:${fact.id}`,
              // A fact reads label-then-value: the label is the quiet half, the value carries the weight.
              // A value wraps whole in the narrow aside (an image file name runs three lines), never clipped mid-name.
              labelContent: <Text style={styles.factLabel}>{fact.label}</Text>,
              valueContent: fact.value === null ? undefined : fact.note ? (
                // Nested text, so both lines keep the side the metadata sets its values on.
                <Text style={styles.factText}>{fact.value}{'\n'}<Text style={styles.factNote}>{fact.note}</Text></Text>
              ) : (
                <Text style={styles.factText} numberOfLines={3}>{fact.value}</Text>
              ),
              leading: fact.value === null
                ? <ReceiptPendingValue testID={`${props.testID}:fact:${fact.id}:pending`} />
                : fact.leading,
            }))}
          />
        </SectionContentRow>
        ) : null}
        {model.cost ? (
          <SectionContentRow testID={`${props.testID}:cost`}>
            <ReceiptCost cost={model.cost} placement={model.costPlacement ?? 'lead'} />
          </SectionContentRow>
        ) : null}
        {model.keep ? (
          <SectionContentRow>
            <ManagedMachineKeepControl
              {...model.keep}
              presentation="choices"
              showLabel
              testID={`${props.testID}:keep`}
            />
          </SectionContentRow>
        ) : null}
        {model.primary ? (
          <SectionContentRow>
            <RoundButton
              testID={model.primary.testID ?? `${props.testID}:primary`}
              title={model.primary.label}
              disabled={model.primary.disabled}
              loading={model.primary.loading}
              onPress={model.primary.onPress}
            />
            {model.primary.footnote ? (
              <Text style={styles.footnote}>{model.primary.footnote}</Text>
            ) : null}
          </SectionContentRow>
        ) : null}
        {model.secondary && model.secondary.length > 0 ? (
          <SectionContentRow>
            {/* One action group, one geometry: a bordered Stop and a quiet Delete are the same size. */}
            <RoundButtonSizeScope size="normal" presentation="uniform">
            <View style={styles.secondary}>
              {model.secondary.map((action) => (
                <RoundButton
                  key={action.label}
                  testID={action.testID}
                  size="normal"
                  display={action.tone === 'text' ? 'inverted' : 'secondary'}
                  title={action.label}
                  leading={action.icon}
                  disabled={action.disabled}
                  disabledReason={action.disabledReason}
                  loading={action.loading}
                  onPress={action.onPress}
                />
              ))}
            </View>
            </RoundButtonSizeScope>
            {model.secondaryNote ? (
              <Text testID={`${props.testID}:secondary-note`} style={styles.secondaryNote}>
                {model.secondaryNote}
              </Text>
            ) : null}
          </SectionContentRow>
        ) : null}
      </ItemGroup>
    );
  },
);

function ReceiptCost(props: Readonly<{ cost: ManagedReceiptCost; placement: 'lead' | 'fact' }>) {
  const { theme } = useUnistyles();
  const { cost } = props;
  const figure = props.placement === 'lead' ? styles.big : styles.figure;
  const figureUnit = props.placement === 'lead' ? styles.bigUnit : styles.quietLine;
  const headline = presentManagedCost(cost);
  if (cost.kind === 'unpriced') {
    return (
      <Text style={styles.quietLine}>
        {headline.value}
      </Text>
    );
  }
  if (cost.kind === 'price') {
    // One hero price, later prices as a sentence ("About €7.49 a month while it exists"), one source line.
    const [hero, ...more] = cost.prices;
    const label = (price: (typeof cost.prices)[number]) =>
      price.label === undefined ? null : typeof price.label === 'string' ? price.label : price.label.fallback;
    return (
      <View style={styles.cost}>
        {hero && label(hero) !== null ? <Text style={styles.quietLine}>{label(hero)}</Text> : null}
        {hero ? (
          <View style={styles.bigRow}>
            <Text style={figure}>{headline.value}</Text>
            <Text style={figureUnit}>{headline.unit}</Text>
          </View>
        ) : null}
        {more.map((price, index) => (
          <Text key={index} style={styles.quietLine}>
            {/* The hero's own monthly equivalent reads as a sentence; other line items keep their label. */}
            {price.unit === 'month' && label(price) === label(hero!)
              ? t('managedMachines.price.aboutMonthly', { amount: formatProviderAmount(price) })
              : [label(price), `${formatProviderAmount(price)} ${formatPriceUnit(price.unit)}`].filter(Boolean).join(' · ')}
          </Text>
        ))}
        {/* Provenance once, credited to the provider by name and timed by the hero price: each price's `source`
            is the provider's evidence reference (an API URL or an id), never shown. */}
        {hero ? (
          <View style={styles.source}>
            <Icon name="clock" size={13} color={theme.colors.text.tertiary} />
            <Text style={styles.sourceText}>{formatPriceSource(hero, cost.provider ?? null)}</Text>
          </View>
        ) : null}
        {cost.billedTo ? (
          <Text style={styles.quietLine}>{cost.billedTo}</Text>
        ) : null}
      </View>
    );
  }
  return (
    <View style={styles.cost}>
      {/* Where it runs labels the figure, as a price's label does; beside it, the two read as one phrase. */}
      {cost.computer === null ? <ReceiptPendingValue /> : (
        <Text style={styles.quietLine}>{t('managedMachines.price.runsOn', { computer: cost.computer })}</Text>
      )}
      {/* A local machine bills no one: its cost is a plain statement at row weight, never a display figure. */}
      <View style={styles.bigRow}>
        <Text style={styles.figure}>{headline.value}</Text>
      </View>
      {cost.meters.map((meter) => (
        <View
          key={meter.id}
          style={styles.meter}
          accessibilityLabel={`${meter.label}, ${meter.value}`}
        >
          <View style={styles.meterLabels}>
            <Text style={styles.meterLabel}>{meter.label}</Text>
            <Text style={styles.meterValue}>{meter.value}</Text>
          </View>
          <MeterBar tone="warning" fillFraction={meter.fraction} height={5} />
        </View>
      ))}
      {cost.note ? (
        <View style={styles.source}>
          <Icon name="info" size={13} color={theme.colors.text.tertiary} />
          <Text style={styles.sourceText}>{cost.note}</Text>
        </View>
      ) : null}
    </View>
  );
}

/** A value still being read holds its line with the shared pending bar, never a "Loading…" word in the copy. */
function ReceiptPendingValue(props: Readonly<{ testID?: string }>) {
  const { theme } = useUnistyles();
  const reducedMotion = useReducedMotionPreference();
  return (
    <View style={styles.pendingValue} testID={props.testID}>
      <HappierSkeletonBlock width={96} height={8} color={theme.colors.surface.skeleton} reducedMotion={reducedMotion} />
    </View>
  );
}

const meta = happierPageTextMetrics('meta');
const rowDescription = happierPageTextMetrics('rowDescription');

const styles = StyleSheet.create((theme) => ({
  caption: {
    ...Typography.default(),
    ...meta,
    color: theme.colors.text.tertiary,
    marginBottom: theme.space.s8,
  },
  identity: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s12,
  },
  mark: {
    width: 28,
    alignItems: 'center',
  },
  identityText: {
    flex: 1,
    minWidth: 0,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
  },
  name: {
    ...Typography.default('semiBold'),
    ...happierPageTextMetrics('sectionTitle'),
    color: theme.colors.text.primary,
    flexShrink: 1,
  },
  spec: {
    ...Typography.default(),
    ...Typography.tabular(),
    ...rowDescription,
    color: theme.colors.text.secondary,
  },
  factLabel: {
    ...Typography.default(),
    ...rowDescription,
    color: theme.colors.text.secondary,
  },
  pendingValue: {
    height: rowDescription.lineHeight,
    justifyContent: 'center',
  },
  factText: {
    ...Typography.default('medium'),
    ...rowDescription,
    color: theme.colors.text.primary,
    textAlign: 'right',
  },
  factNote: {
    ...Typography.default(),
    ...rowDescription,
    color: theme.colors.text.secondary,
  },
  cost: {
    gap: theme.space.s6,
  },
  bigRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: theme.space.s6,
    flexWrap: 'wrap',
  },
  big: {
    ...Typography.default('bold'),
    ...Typography.tabular(),
    ...happierPageTextMetrics('heroTitle'),
    color: theme.colors.text.primary,
  },
  figure: {
    ...Typography.default('medium'),
    ...Typography.tabular(),
    ...happierPageTextMetrics('rowTitle'),
    color: theme.colors.text.primary,
  },
  bigUnit: {
    ...Typography.default(),
    ...happierPageTextMetrics('pageDescription'),
    color: theme.colors.text.secondary,
  },
  quietLine: {
    ...Typography.default(),
    ...rowDescription,
    color: theme.colors.text.secondary,
  },
  source: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.space.s6,
  },
  sourceText: {
    ...Typography.default(),
    ...meta,
    color: theme.colors.text.tertiary,
    flex: 1,
  },
  meter: {
    gap: theme.space.s4,
  },
  meterLabels: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  meterLabel: {
    ...Typography.default(),
    ...meta,
    color: theme.colors.text.secondary,
  },
  meterValue: {
    ...Typography.default('medium'),
    ...Typography.tabular(),
    ...meta,
    color: theme.colors.text.primary,
  },
  footnote: {
    ...Typography.default(),
    ...meta,
    color: theme.colors.text.tertiary,
    textAlign: 'center',
    marginTop: theme.space.s10,
  },
  // Sits under left-aligned actions, so it starts on their edge; a primary's footnote centres under its full width.
  secondaryNote: {
    ...Typography.default(),
    ...meta,
    color: theme.colors.text.tertiary,
    marginTop: theme.space.s10,
  },
  secondary: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: theme.space.s10,
  },
}));
