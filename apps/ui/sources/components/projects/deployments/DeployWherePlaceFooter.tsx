import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { FieldValue } from '@/components/ui/lists/FieldRow';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { useQualifiedConnectedAccountQuota } from '@/hooks/server/connectedServices/useQualifiedConnectedAccountQuota';
import { useConnectedAccountTargetLabel } from '@/components/settings/connectedServices/account/useConnectedAccountTargetLabel';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';

import { matchAccountPlan } from './DeploymentTargetPlans';
import type { DeploymentPlatformTarget } from './platformTargetLink';
import { useFirstConnection } from './useFirstConnection';

const inventoryKeys = {
  profile: ['id', 'connectedAccountsV4'],
  profileScope: true,
} as const;

/** The first account this Account holds for a platform's service; unknown until that Account's profile is loaded. */
function useServiceAccount(
  lifetime: ServerAccountScopeLifetime | null,
  service: DeploymentPlatformTarget['service'],
) {
  const serviceKey = buildQualifiedPluginContributionKey(service);
  return storage(
    (state): QualifiedConnectedAccountProfileV4 | null | undefined => {
      const accountId = lifetime?.scope.accountId ?? null;
      if (accountId === null || state.profile.id !== accountId)
        return undefined;
      return (
        (state.profile.connectedAccountsV4 ?? []).find(
          (account) =>
            buildQualifiedPluginContributionKey(account.ref.service) ===
            serviceKey,
        ) ?? null
      );
    },
    inventoryKeys,
  );
}

/**
 * A platform's footer on Deploy an app's Where (lab deploy-target-step-1129 dt12): the account it would deploy as, by
 * name, with the plan that account reports ("Lumen Studio · Free plan"), behind the neutral account glyph; or, with no
 * account for that platform yet, the one way to connect it. The plan is one read of the account's existing quota owner
 * while shown (the Review's own read, `DeploymentTargetPlansForAccount`); a platform with no account reads nothing.
 */
export function DeployWherePlatformFooter(
  props: Readonly<{
    lifetime: ServerAccountScopeLifetime | null;
    target: DeploymentPlatformTarget;
    testID: string;
  }>,
) {
  const account = useServiceAccount(props.lifetime, props.target.service);
  if (account === undefined) return null;
  return account ? (
    <DeployWhereAccountLine
      account={account}
      target={props.target}
      testID={props.testID}
    />
  ) : (
    <DeployWhereConnect
      lifetime={props.lifetime}
      target={props.target}
      testID={props.testID}
    />
  );
}

/**
 * The same account fact as a Details value (lab dt12 cf-details "Billing"): its mark and "name · plan" in the value's
 * one treatment, or the way to connect one.
 */
export function DeployPlatformAccountValue(
  props: Readonly<{
    lifetime: ServerAccountScopeLifetime | null;
    target: DeploymentPlatformTarget;
    testID: string;
  }>,
) {
  const account = useServiceAccount(props.lifetime, props.target.service);
  if (account === undefined) return null;
  return account ? (
    <DeployPlatformAccountFieldValue account={account} target={props.target} testID={props.testID} />
  ) : (
    <DeployWhereConnect lifetime={props.lifetime} target={props.target} testID={props.testID} />
  );
}

function DeployPlatformAccountFieldValue(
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
  const planLabel = quota.snapshot?.planLabel ?? null;
  const plan =
    matchAccountPlan(target.plans ?? [], planLabel)?.title ?? planLabel;
  // Named as its Account picker names it, so the place card and Setup say one name (D4).
  const name = useConnectedAccountTargetLabel(account) ?? '';
  return plan ? `${name} · ${plan}` : name;
}

function DeployWhereAccountLine(
  props: Readonly<{
    account: QualifiedConnectedAccountProfileV4;
    target: DeploymentPlatformTarget;
    testID: string;
  }>,
) {
  const { theme } = useUnistyles();
  const label = useAccountPlanLabel(props.account, props.target);
  return (
    <View testID={`${props.testID}:account`} style={styles.line}>
      <Icon
        name="user-circle"
        size={ICON_SIZE.sm}
        color={theme.colors.text.secondary}
      />
      <Text
        variant="body"
        numberOfLines={1}
        style={[styles.text, { color: theme.colors.text.secondary }]}
      >
        {label}
      </Text>
    </View>
  );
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
  return (
    <View style={styles.line}>
      <TextLinkButton
        testID={`${props.testID}:connect`}
        size="row"
        label={t('projects.deployments.platformLink.connectAction', {
          platform: props.target.title,
        })}
        onPress={connection.connect}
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
