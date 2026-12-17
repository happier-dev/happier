import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { UsageMeterRow } from '@/components/settings/connectedServices/usage/UsageMeterRow';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { useUsagePageAllowance } from '../usageBodyKit';
import { usePlanText } from './UsagePlanParts';
import { accountKeyOf, type UsagePlanAccountName } from './useUsagePlans';
import type { UsagePlanAccount } from './usagePlansModel';

/**
 * The allowance an opened usage notice names, leading Plans above every other account (GO 344 RI D12). It reads the
 * same projected account the rows below do; a plan or window that is gone draws nothing, so the page is plain Plans.
 */
export function UsagePlanFocusedAllowance(props: Readonly<{
  accounts: readonly UsagePlanAccount[];
  nameOf: (account: UsagePlanAccount) => UsagePlanAccountName;
  nowMs: number;
  testID: string;
}>): React.ReactElement | null {
  const allowance = useUsagePageAllowance();
  const text = usePlanText();
  const account = allowance === null ? undefined : props.accounts.find(candidate =>
    accountKeyOf(candidate.service, candidate.accountId) === `${allowance.serviceId}:${allowance.profileId}`);
  if (!allowance || !account) return null;
  // A credit or subscription notice names no window: the account's own headline stands for it.
  const window = allowance.meterId === undefined
    ? account.headline
    : account.windows.find(candidate => candidate.meterId === allowance.meterId);
  if (allowance.meterId !== undefined && !window) return null;
  const name = props.nameOf(account).title;
  return (
    <View style={styles.row} testID={`${props.testID}.${account.accountId}`}>
      {window ? (
        <UsageMeterRow label={`${name} · ${window.label}`} size="wide" now={props.nowMs}
          remainingPct={window.remainingFraction === null ? null : window.remainingFraction * 100}
          resetsAt={window.resetAtMs} tone={account.stale ? 'neutral' : window.tone} />
      ) : <Text style={[styles.unread, text.detail]}>{`${name} · ${t('usage.board.plans.cellUnknown')}`}</Text>}
    </View>
  );
}

const styles = StyleSheet.create(theme => ({
  row: { padding: theme.space.s12, borderRadius: theme.borderRadius.md, backgroundColor: theme.colors.surface.selected },
  unread: { color: theme.colors.text.secondary },
}));
