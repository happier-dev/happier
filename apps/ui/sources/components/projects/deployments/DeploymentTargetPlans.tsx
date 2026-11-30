import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS, Popover } from '@/components/ui/popover';
import { resolveThemeHairlineBorderStyle } from '@/components/ui/surfaces/resolveThemeHairlineBorderStyle';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { formatDeclaredPlanPrice, formatDeclaredPlanSource, presentOwnMachineDeployCost } from '@/components/ui/presentation/providerCostPresentation';
import { useQualifiedConnectedAccountQuota } from '@/hooks/server/connectedServices/useQualifiedConnectedAccountQuota';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';

import type { DeploymentPlatformTarget } from './platformTargetLink';
import { PluginMark } from '@/components/settings/plugins/PluginMark';
import { Modal } from '@/modal';
import { FLOW_CARD_DIMENSIONS } from '@/modal/components/card/commandSurfaceCard';
import type { CustomModalInjectedProps } from '@/modal/types';

type Plans = NonNullable<DeploymentPlatformTarget['plans']>;

const sourceLine = (source: Plans[number]['source']) => formatDeclaredPlanSource(source);

const words = (value: string) => value.trim().toLowerCase().split(/[\s_-]+/).filter(Boolean).join(' ');

/**
 * The declared plan the connected account is on: the provider's plan name matched to a declared plan's id or title,
 * ignoring case and separators ("Workers Paid" is the plan id `workers-paid`). A plugin names an account-wide plan by
 * its own plan id, so a Workers plan never reads as the Pages plan. An unmapped or absent name matches nothing, and
 * the facts stand alone (deploy auto-mode U4).
 */
export function matchAccountPlan(plans: Plans, planLabel: string | null | undefined): Plans[number] | null {
  const name = planLabel ? words(planLabel) : '';
  if (!name) return null;
  return plans.find((plan) => words(plan.id) === name || words(plan.title) === name) ?? null;
}

/** A plan as its first line reads: its name, then its price through the shared cost presenter ("Free $0.00 a month"). */
export const declaredPlanLine = (plan: Plans[number]) => plan.price ? `${plan.title} ${formatDeclaredPlanPrice(plan.price)}` : plan.title;

/** A fact's value: a priced fact through the shared cost presenter, any other as the plugin wrote it. */
const factValue = (fact: Plans[number]['facts'][number]) => 'price' in fact ? formatDeclaredPlanPrice(fact.price) : fact.value;

/**
 * A platform's declared plans in its Where card (journey-deploy where): each plan's title, its price through the shared
 * cost presenter, its facts as the plugin wrote them, and where and when they were read; What's included opens them
 * side by side (wherePeek). These are dated declared facts (Protocol DeploymentTargetPlanV1), never a live quote.
 */
type DeploymentTargetPlansProps = Readonly<{
  plans: Plans;
  /** The platform's name, for the comparison's title. */
  platform: string;
  columns: boolean;
  phone: boolean;
  /** The card's test id; the link and the comparison take `:included` and `:compare`. */
  testID: string;
  /** The plan the connected account reports, by the provider's name for it ("Pro"); shown only when it is declared. */
  accountPlanLabel?: string | null;
}>;

/**
 * The plans with the plan the connected account is on (deploy auto-mode U4, F8): one read through the account's
 * existing quota owner while shown, then one more when that owner pushes a change for the account (a connection added
 * just before Review gets its plan from the Machine's first acquisition) or reads again on its own reconnect or
 * foreground return; never on a GET timer; no account, no read.
 */
export function DeploymentTargetPlansForAccount(props: Omit<DeploymentTargetPlansProps, 'accountPlanLabel'>
  & Readonly<{ account: QualifiedConnectedAccountRef }>) {
  const { account, ...plans } = props;
  const quota = useQualifiedConnectedAccountQuota(account);
  return <DeploymentTargetPlans {...plans} accountPlanLabel={quota.snapshot?.planLabel ?? null} />;
}

/**
 * Setup's result line cost (lab deploy-target-step-1129 dt11 "· $0 on your Free plan"): the declared price of the plan the
 * connected account reports, through the same quota owner read as Review's plans. Nothing when the account reports no
 * plan or no declared plan matches it: the line never guesses a price.
 */
export function DeploymentAccountPlanCost(props: Readonly<{ account: QualifiedConnectedAccountRef; plans: Plans; testID: string }>) {
  const { theme } = useUnistyles();
  const quota = useQualifiedConnectedAccountQuota(props.account);
  const plan = matchAccountPlan(props.plans, quota.snapshot?.planLabel ?? null);
  // A paid plan's price is the account's subscription, not what this deploy costs: only a plan that costs nothing says
  // what this deploy costs on it (DESIGN-REVIEW-WIZARD-1130 D22). Billing in Details names the account and plan.
  if (!plan?.price || Number(plan.price.amount) !== 0) return null;
  return (
    <Text testID={props.testID} variant="body" style={{ color: theme.colors.text.secondary }}>
      {` · ${t('newApp.deploy.resultPlanCost', { price: formatDeclaredPlanPrice(plan.price), plan: plan.title })}`}
    </Text>
  );
}

export function DeploymentTargetPlans(props: DeploymentTargetPlansProps) {
  const { theme } = useUnistyles();
  const [comparing, setComparing] = React.useState(false);
  const anchorRef = React.useRef<View>(null);
  const title = t('newApp.deploy.plan.includedTitle', { platform: props.platform });
  const yourPlan = matchAccountPlan(props.plans, props.accountPlanLabel);
  return (
    <View style={styles.body}>
      {yourPlan ? (
        <Text testID={`${props.testID}:yourPlan`} variant="meta" emphasis="medium" style={{ color: theme.colors.text.primary }}>
          {`${t('newApp.deploy.plan.yourPlan')} · ${yourPlan.title}`}
        </Text>
      ) : null}
      <View style={[styles.plans, props.columns ? styles.plansColumns : null]}>
        {props.plans.map((plan) => (
          // One grid per plan (owner 11-29): the name and each fact label share the label column; the price and each
          // value share the value column, so the price stands on the values' edge (PAGE-ACCEPT-176 R3-D4).
          <View key={plan.id} style={props.columns ? styles.planColumn : null}>
            <PlanRow label={plan.title} value={plan.price ? formatDeclaredPlanPrice(plan.price) : null} lead
              valueAccessibilityLabel={plan.price ? `${t('newApp.deploy.plan.price')} ${formatDeclaredPlanPrice(plan.price)}` : undefined} />
            {plan.facts.map((fact, index) => <PlanRow key={`${index}:${fact.label}`} label={fact.label} value={factValue(fact)} />)}
          </View>
        ))}
      </View>
      {/* Where the facts were read, once per card (jdF-where): plans read from one page share one line. */}
      {[...new Set(props.plans.map((plan) => sourceLine(plan.source)))].map((line) => (
        <Text key={line} variant="meta" style={{ color: theme.colors.text.secondary }}>{line}</Text>
      ))}
      <View ref={anchorRef} collapsable={false} style={styles.peek}>
        <TextLinkButton testID={`${props.testID}:included`} size="meta" label={t('newApp.deploy.plan.whatsIncluded')}
          onPress={() => setComparing(true)} />
      </View>
      {comparing ? (
        // On demand (wherePeek): anchored to its link on a wide window, the shared bottom sheet on a phone.
        <Popover open anchorRef={anchorRef} boundaryRef={null} placement="auto-vertical" phonePresentation="sheet"
          accessibilityLabel={title} portal={MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS}
          onRequestClose={() => setComparing(false)}>
          {({ maxHeight, maxWidth }) => (
            <FloatingOverlay maxHeight={maxHeight} surfaceChrome="theme" containerStyle={{ width: maxWidth }}>
              <DeploymentTargetPlanComparison plans={props.plans} title={props.phone ? null : title}
                testID={`${props.testID}:compare`} />
            </FloatingOverlay>
          )}
        </Popover>
      ) : null}
    </View>
  );
}

type ComparedPlace = Readonly<{ key: string; title: string; pluginId: string; plans: Plans }>;

/**
 * Deploy an app's Where: one "Compare plans" line under the places (lab deploy-target-step-1129 dt10/dt12), opening every
 * offered platform's declared plans side by side in one sheet. Dated declared facts only, as each Where card had them.
 */
export function DeploymentComparePlansLine(props: Readonly<{ places: readonly ComparedPlace[]; testID: string }>) {
  const { theme } = useUnistyles();
  const places = props.places.filter((place) => place.plans.length > 0);
  if (places.length === 0) return null;
  return (
    <View style={styles.compareLine}>
      <TextLinkButton testID={props.testID} size="row" label={t('newApp.deploy.comparePlans')}
        onPress={() => showDeploymentComparePlans(places, props.testID)} />
      <Text variant="body" style={{ color: theme.colors.text.secondary }}>{t('newApp.deploy.comparePlansHint')}</Text>
    </View>
  );
}

/** Compare plans, side by side: one sheet for Where's line and Setup's place menu. */
export function showDeploymentComparePlans(places: readonly ComparedPlace[], testID: string): void {
  const compared = places.filter((place) => place.plans.length > 0);
  if (compared.length === 0) return;
  Modal.show({ component: DeploymentComparePlansSheet, props: { places: compared },
    closeOnBackdrop: true, chrome: { kind: 'card', title: t('newApp.deploy.comparePlans'),
      subtitle: t('newApp.deploy.comparePlansHint'), testID: `${testID}:sheet`, phonePresentation: 'sheet',
      dimensions: FLOW_CARD_DIMENSIONS } });
}

function DeploymentComparePlansSheet(props: Readonly<{ places: readonly ComparedPlace[] }> & CustomModalInjectedProps) {
  return (
    <View style={styles.compareSheet}>
      {props.places.map((place) => (
        <View key={place.key} style={styles.comparePlace}>
          <View style={styles.comparePlaceTitle}>
            <PluginMark title={place.title} pluginId={place.pluginId} size="glyph" />
            <Text variant="label" emphasis="medium">{place.title}</Text>
          </View>
          <DeploymentTargetPlanComparison plans={place.plans} title={null} testID={`compare-plans:${place.key}`} />
        </View>
      ))}
    </View>
  );
}

/** Review's Cost for a deploy onto the person's own Machine: the cost owner's headline and why (journey-deploy revM). */
export function DeploymentOwnMachineCost(props: Readonly<{ machine: string; testID: string }>) {
  const { theme } = useUnistyles();
  const cost = presentOwnMachineDeployCost(props.machine);
  return (
    <View testID={props.testID} style={styles.plan}>
      <Text variant="body" emphasis="medium" style={{ color: theme.colors.text.primary }}>{cost.value}</Text>
      <Text variant="meta" style={{ color: theme.colors.text.secondary }}>{cost.detail}</Text>
    </View>
  );
}

/**
 * One row of a plan's grid. The label column is a fixed share of the plan's width, never its longest label, so values
 * start at one x in every plan and in every card of a picker (cards share a width). A value too wide for the value
 * column moves beneath its label instead of squeezing it (phones recompose); a long label wraps inside its column.
 */
function PlanRow(props: Readonly<{ label: string; value: string | null; lead?: boolean; valueAccessibilityLabel?: string }>) {
  const { theme } = useUnistyles();
  const emphasis = props.lead ? 'medium' : undefined;
  return (
    <View style={[styles.planRow, props.lead ? styles.planLead : null]}>
      <Text variant="meta" emphasis={emphasis} style={[styles.planLabel,
        { color: props.lead ? theme.colors.text.primary : theme.colors.text.secondary }]}>{props.label}</Text>
      {props.value === null ? null : (
        <Text variant="meta" emphasis={emphasis} accessibilityLabel={props.valueAccessibilityLabel}
          style={[styles.planValue, { color: theme.colors.text.primary }]}>{props.value}</Text>
      )}
    </View>
  );
}

/**
 * The plans side by side: one row per declared fact label (in the order the plans declare them), one column per plan,
 * an empty cell where a plan declares no such fact, then what each plan includes and where the facts were read.
 */
function DeploymentTargetPlanComparison(props: Readonly<{ plans: Plans; title: string | null; testID: string }>) {
  const { theme } = useUnistyles();
  const labels = React.useMemo(() => [...new Set(props.plans.flatMap((plan) => plan.facts.map((fact) => fact.label)))],
    [props.plans]);
  const included = props.plans.some((plan) => plan.included?.length);
  const sources = [...new Set(props.plans.map((plan) => sourceLine(plan.source)))];
  const secondary = { color: theme.colors.text.secondary };
  const hairline = resolveThemeHairlineBorderStyle(theme.colors.border.subtle).borderWidth;
  const row = (key: string, label: string | null, cells: readonly string[]) => (
    <View key={key} style={[styles.row, { borderTopColor: theme.colors.border.subtle, borderTopWidth: hairline }]}>
      <Text variant="meta" style={[styles.cell, secondary]}>{label ?? ''}</Text>
      {cells.map((value, index) => <Text key={index} variant="meta" style={styles.cell}>{value}</Text>)}
    </View>
  );
  return (
    <View testID={props.testID} style={styles.comparison}>
      {props.title ? <Text variant="body" emphasis="medium">{props.title}</Text> : null}
      <View>
        <View style={styles.headerRow}>
          <View style={styles.cell} />
          {props.plans.map((plan) => <Text key={plan.id} variant="meta" emphasis="medium" style={styles.cell}>{plan.title}</Text>)}
        </View>
        {props.plans.some((plan) => plan.price) ? row(':price', t('newApp.deploy.plan.price'),
          props.plans.map((plan) => plan.price ? formatDeclaredPlanPrice(plan.price) : '—')) : null}
        {labels.map((label) => row(label, label,
          props.plans.map((plan) => {
            const fact = plan.facts.find((candidate) => candidate.label === label);
            return fact ? factValue(fact) : '—';
          })))}
        {included ? row(':included', t('newApp.deploy.plan.includedLabel'),
          props.plans.map((plan) => plan.included?.join('\n') || '—')) : null}
      </View>
      {sources.map((line) => <Text key={line} variant="meta" style={secondary}>{line}</Text>)}
    </View>
  );
}

/** The label column's share of a plan's width: room for the declared labels' two words before the values. */
const PLAN_LABEL_COLUMN = '40%';

const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.space.s8 },
  plans: { gap: theme.space.s12 },
  plansColumns: { flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space.s16 },
  plan: { gap: theme.space.s4 },
  planColumn: { flexGrow: 1, flexBasis: 0 },
  // A plan's grid: the label column's share of the plan, then the value column on one edge.
  planRow: { flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space.s12 },
  planLead: { paddingBottom: theme.space.s4 },
  planLabel: { width: PLAN_LABEL_COLUMN, flexShrink: 0 },
  planValue: { flexGrow: 1, flexShrink: 1, minWidth: 0 },
  peek: { alignSelf: 'flex-start' },
  comparison: { gap: theme.space.s12, padding: theme.space.s16 },
  headerRow: { flexDirection: 'row', gap: theme.space.s12, paddingBottom: theme.space.s8 },
  row: { flexDirection: 'row', gap: theme.space.s12, paddingVertical: theme.space.s8 },
  cell: { flex: 1 },
  compareLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: theme.space.s8, paddingTop: theme.space.s8 },
  compareSheet: { gap: theme.space.s16 },
  comparePlace: { gap: theme.space.s4 },
  comparePlaceTitle: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
}));
