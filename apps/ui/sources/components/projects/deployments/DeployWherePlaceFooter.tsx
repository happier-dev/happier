import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { FieldValue } from '@/components/ui/lists/FieldRow';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { useQualifiedConnectedAccountQuota, useQualifiedConnectedAccountQuotaSnapshots } from '@/hooks/server/connectedServices/useQualifiedConnectedAccountQuota';
import { useConnectedAccountTargetLabel, useConnectedAccountTargetLabels } from '@/components/settings/connectedServices/account/useConnectedAccountTargetLabel';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useStorage } from '@/sync/domains/state/storageStore';
import type { StorageState } from '@/sync/store/types';
import { t } from '@/text';

import { matchAccountPlan } from './DeploymentTargetPlans';
import type { DeploymentPlatformTarget } from './platformTargetLink';
import { useFirstConnection } from './useFirstConnection';

const inventoryKeys = {
  profile: ['id', 'connectedAccountsV4'],
  profileScope: true,
} as const;

const NO_PROFILE_ACCOUNTS: readonly QualifiedConnectedAccountProfileV4[] = Object.freeze([]);

/** The requester's own connected accounts; unknown until that Account's profile is the one loaded. */
function readRequesterAccounts(state: StorageState, lifetime: ServerAccountScopeLifetime | null) {
  const accountId = lifetime?.scope.accountId ?? null;
  if (accountId === null || state.profile.id !== accountId) return undefined;
  return state.profile.connectedAccountsV4 ?? NO_PROFILE_ACCOUNTS;
}

/** Those accounts for a platform's service. */
function serviceAccounts(accounts: readonly QualifiedConnectedAccountProfileV4[], service: DeploymentPlatformTarget['service']) {
  const serviceKey = buildQualifiedPluginContributionKey(service);
  return accounts.filter((account) => buildQualifiedPluginContributionKey(account.ref.service) === serviceKey);
}

function useServiceAccount(
  lifetime: ServerAccountScopeLifetime | null,
  service: DeploymentPlatformTarget['service'],
) {
  return useStorage(
    (state): QualifiedConnectedAccountProfileV4 | null | undefined => {
      const accounts = readRequesterAccounts(state, lifetime);
      return accounts === undefined ? undefined : serviceAccounts(accounts, service)[0] ?? null;
    },
    inventoryKeys,
  );
}

/**
 * A platform's follow-up on Deploy an app's Where when its editor is not mounted: with no account for that platform yet,
 * the one way to connect it. An account the platform already has is the row's own line (`useDeployWhereAccountLines`).
 */
export function DeployWherePlatformFooter(
  props: Readonly<{
    lifetime: ServerAccountScopeLifetime | null;
    target: DeploymentPlatformTarget;
    testID: string;
  }>,
) {
  const account = useServiceAccount(props.lifetime, props.target.service);
  if (account !== null) return null;
  return (
    <DeployWhereConnect
      lifetime={props.lifetime}
      target={props.target}
      testID={props.testID}
    />
  );
}

/** What a Where row needs to name its account: the place, its service and its declared plans. */
export type DeployWhereAccountTarget = Pick<DeploymentPlatformTarget, 'key' | 'service' | 'plans'>;

/** The chosen platform editor's account selection for the Where row. */
export type DeployWhereChosenAccount = Readonly<{ targetKey: string } & (
  | { account: QualifiedConnectedAccountRef | null; team?: never }
  | { account?: never; team: true }
)>;

/**
 * Each platform's line on Deploy an app's Where (lab deploy-flow-final-1203 f-c7–c9, "fathom · Hobby"): the account it
 * deploys as, named as its picker names it, with the plan it reports. For the chosen platform that is the editor's own
 * account (the one owner of that choice); before it has one, and for the other rows, it is the account the editor would
 * preselect: the requester's only account for that service. A Team selection or several unchosen accounts leaves the
 * platform's own line. Only the signed-in Account's own connected accounts are read. Plans are one read each while shown.
 */
export function useDeployWhereAccountLines(
  lifetime: ServerAccountScopeLifetime | null,
  targets: readonly DeployWhereAccountTarget[],
  chosen: DeployWhereChosenAccount | null = null,
): ReadonlyMap<string, string> {
  const held = useStorage((state) => readRequesterAccounts(state, lifetime) ?? NO_PROFILE_ACCOUNTS, inventoryKeys);
  const targetsId = targets.map((target) => target.key).join('\n');
  const chosenKey = chosen?.targetKey ?? null;
  const chosenTeam = chosen?.team === true;
  const chosenId = chosen?.account ? `${buildQualifiedPluginContributionKey(chosen.account.service)}#${chosen.account.accountId}` : null;
  const matched = React.useMemo(() => targets.map((target) => {
    if (target.key === chosenKey && chosenTeam) return null;
    const forService = serviceAccounts(held, target.service);
    if (target.key === chosenKey && chosenId !== null) {
      return forService.find((account) => `${buildQualifiedPluginContributionKey(account.ref.service)}#${account.ref.accountId}` === chosenId) ?? null;
    }
    return forService.length === 1 ? forService[0]! : null;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `targetsId` names `targets`.
  }), [targetsId, held, chosenKey, chosenTeam, chosenId]);
  const names = useConnectedAccountTargetLabels(matched);
  const refs = React.useMemo(() => matched.flatMap((account) => (account ? [account.ref] : [])), [matched]);
  const snapshots = useQualifiedConnectedAccountQuotaSnapshots(refs);
  return React.useMemo(() => {
    const lines = new Map<string, string>();
    let read = 0;
    targets.forEach((target, index) => {
      const account = matched[index];
      if (!account) return;
      const planLabel = snapshots[read++]?.planLabel ?? null;
      lines.set(target.key, accountPlanLabel(names[index] ?? '', planLabel, target));
    });
    return lines;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `matched` is derived from `targetsId`.
  }, [matched, names, snapshots]);
}

/** "Lumen Studio · Free plan": an account's name with the plan it reports, matched to the platform's declared plans. */
function accountPlanLabel(name: string, planLabel: string | null, target: Pick<DeploymentPlatformTarget, 'plans'>): string {
  const plan = matchAccountPlan(target.plans ?? [], planLabel)?.title ?? planLabel;
  return plan ? `${name} · ${plan}` : name;
}

/** Billing details for the Connected Account selected in Setup. */
export function DeployPlatformAccountValue(
  props: Readonly<{ account: QualifiedConnectedAccountProfileV4; target: DeploymentPlatformTarget; testID: string }>,
) {
  const { theme } = useUnistyles();
  const label = useAccountPlanLabel(props.account, props.target);
  return (
    <View testID={`${props.testID}:account`}>
      <FieldValue value={label} mark={<Icon name="user-circle" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />} />
    </View>
  );
}

/** "Lumen Studio · Free plan": the account named as its picker names it, with the plan it reports, when it reports one. */
function useAccountPlanLabel(account: QualifiedConnectedAccountProfileV4, target: DeploymentPlatformTarget): string {
  const quota = useQualifiedConnectedAccountQuota(account.ref);
  // Named as its Account picker names it, so the Where row and Setup say one name (D4).
  const name = useConnectedAccountTargetLabel(account) ?? '';
  return accountPlanLabel(name, quota.snapshot?.planLabel ?? null, target);
}

const NO_CONNECTED = () => {};

function DeployWhereConnect(
  props: Readonly<{
    lifetime: ServerAccountScopeLifetime | null;
    target: DeploymentPlatformTarget;
    testID: string;
  }>,
) {
  const connection = useFirstConnection(
    props.lifetime,
    props.target.service,
    NO_CONNECTED,
  );
  const canRefresh = connection.awaitingPublication || connection.unavailable;
  return (
    <View style={styles.line}>
      <TextLinkButton
        testID={`${props.testID}:connect`}
        size="row"
        label={connection.pending ? t('common.loading') : canRefresh ? t('common.refresh') : t('projects.deployments.platformLink.connectAction', {
          platform: props.target.title,
        })}
        onPress={canRefresh ? connection.retry : connection.connect}
        disabled={connection.pending}
      />
    </View>
  );
}

/**
 * The Machine's footer on Where: which Machine it would run on, whether it answers, and that it costs nothing more
 * ("hetzner-fsn1 · online · no extra cost"), with the Machine glyph and its presence dot.
 */
export function DeployWhereMachineFooter(
  props: Readonly<{
    machine: string;
    presence: string;
    online: boolean;
    testID: string;
  }>,
) {
  const { theme } = useUnistyles();
  return (
    <View testID={`${props.testID}:machine`} style={styles.line}>
      <DeployMachineGlyph online={props.online} />
      <Text
        variant="body"
        style={[styles.text, { color: theme.colors.text.secondary }]}
      >
        {t('newApp.deploy.whereMachineFacts', {
          machine: props.machine,
          presence: props.presence,
        })}
      </Text>
    </View>
  );
}

/** The Machine glyph with its presence dot when it answers; the Where footer and Setup's Details draw the same mark. */
export function DeployMachineGlyph(props: Readonly<{ online: boolean }>) {
  const { theme } = useUnistyles();
  return (
    <View>
      <Icon
        name="hard-drives"
        size={ICON_SIZE.sm}
        color={theme.colors.text.secondary}
      />
      {props.online ? (
        <View
          style={[
            styles.presence,
            {
              backgroundColor: theme.colors.state.success.foreground,
              borderColor: theme.colors.surface.base,
            },
          ]}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
    minWidth: 0,
  },
  text: { flexShrink: 1, minWidth: 0 },
  // The presence dot on the Machine glyph's corner, cut out of the card by a ring of its paper (lab dt9 `.m9-pd`).
  presence: {
    position: 'absolute',
    right: -3,
    bottom: -2,
    width: 8,
    height: 8,
    borderRadius: 4,
    borderWidth: 2,
  },
}));
