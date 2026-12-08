import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { StatusDot } from '@/components/ui/status/StatusDot';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { HomePlans } from '@/sync/api/home/apiHomePlans';
import type { SupportedLanguage } from '@/text';

import {
  homeBillingPersonState,
  homeBillingPlanName,
  homeBillingSourceLabel,
  type HomeBillingPerson,
} from './homeBillingPresentation';

/**
 * The People list's Plan and Billing columns (lab `abPeople-L`, 148 and 136 px wide, never wrapping): the plan leads
 * as an ink chip with its billing source quiet under it (Cloud Free is plain words), then the one billing fact that
 * matters, amber only where it needs the owner. Until the page's plan read answers, both columns hold their place empty.
 */
export const HOME_BILLING_PLAN_COLUMN_PX = 148;
export const HOME_BILLING_STATE_COLUMN_PX = 136;

export const HomeBillingPlanCells = React.memo(function HomeBillingPlanCells(
  props: Readonly<{
    person: HomeBillingPerson | undefined;
    /** The plans this Home sells, for the plan's name; null until the Home has said them. */
    plans: HomePlans | null;
    nearLimit: boolean;
    locale: SupportedLanguage;
    testID: string;
  }>,
) {
  const { person } = props;
  const { theme } = useUnistyles();
  const state = person
    ? homeBillingPersonState(person, {
        nearLimit: props.nearLimit,
        nowMs: Date.now(),
        locale: props.locale,
      })
    : null;
  const source = person ? homeBillingSourceLabel(person.source) : null;
  return (
    <View style={styles.cells} testID={props.testID}>
      <View style={styles.plan}>
        {person ? (
          person.planId === null ? (
            <Text
              variant="meta"
              numberOfLines={1}
              style={styles.quiet}
              testID={`${props.testID}:plan`}
            >
              {homeBillingPlanName(null, props.plans)}
            </Text>
          ) : (
            <>
              <StatusPill
                variant="neutral"
                hideDot
                label={homeBillingPlanName(person.planId, props.plans)}
                labelVariant="phrase"
                labelStyle={styles.planLabel}
                foregroundColor={theme.colors.text.primary}
                size="compact"
                testID={`${props.testID}:plan`}
              />
              {source ? (
                <Text variant="meta" numberOfLines={1} style={styles.quiet}>
                  {source}
                </Text>
              ) : null}
            </>
          )
        ) : null}
      </View>
      <View style={styles.state}>
        {state ? (
          <View style={styles.stateLine}>
            {state.tone === 'warning' ? (
              <StatusDot color={theme.colors.state.warning.foreground} />
            ) : null}
            <Text
              variant="meta"
              numberOfLines={1}
              testID={`${props.testID}:state`}
              style={state.tone === 'warning' ? styles.warning : styles.quiet}
            >
              {state.text}
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  );
});

/** The phone row's subtitle: "Member · Pro · Polar", the columns folded into the row's own line. */
export function homeBillingPhoneSubtitle(
  role: string,
  person: HomeBillingPerson | undefined,
  plans: HomePlans | null,
): string {
  if (!person) return role;
  return [
    role,
    homeBillingPlanName(person.planId, plans),
    homeBillingSourceLabel(person.source),
  ]
    .filter((part): part is string => part !== null)
    .join(' · ');
}

const styles = StyleSheet.create((theme) => ({
  cells: { flexDirection: 'row', alignItems: 'center' },
  plan: {
    width: HOME_BILLING_PLAN_COLUMN_PX,
    gap: theme.space.s2,
    alignItems: 'flex-start',
  },
  state: { width: HOME_BILLING_STATE_COLUMN_PX },
  stateLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
  },
  // The plan leads the cell: the meta role at its heavier weight, in ink.
  planLabel: Typography.variant('meta', 'semiBold'),
  quiet: { color: theme.colors.text.secondary },
  warning: { color: theme.colors.state.warning.foreground },
}));
