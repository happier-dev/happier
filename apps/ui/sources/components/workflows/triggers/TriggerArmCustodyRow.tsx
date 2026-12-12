import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';
import {
  readAutomationArmingKindV1,
  type AutomationArmingPlacementV1,
} from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';

import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows';

import { useHostedWorkflowCustody, type HostedWorkflowCustody } from '@/components/automations/settings/useHostedWorkflowCustody';
import { useMachinePreset } from '@/components/settings/machines/managed/useMachinePresets';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { projectPresetArmingPlacement, type PendingDeviceArmingPlacement } from '@/sync/domains/workflows/triggerArmingCustody';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import type { TranslationKeyNoParams } from '@/text/i18n';
import { t } from '@/text';

import { useWorkflowAccountLifetime } from '../workflowAccountScope';

type ArmKind = NonNullable<ReturnType<typeof readAutomationArmingKindV1>>;
type CustodyCopy = Readonly<{ value: TranslationKeyNoParams; description: TranslationKeyNoParams }>;

const DEVICE_COPY = {
  'personal-device': {
    value: 'workflows.triggers.custody.ownComputers',
    description: 'workflows.triggers.custody.ownComputersDescription',
  },
  'team-device': {
    value: 'workflows.triggers.custody.teamComputer',
    description: 'workflows.triggers.custody.teamComputerDescription',
  },
} as const satisfies Record<Extract<ArmKind, `${string}-device`>, CustodyCopy>;

const HELD_BY_HAPPIER = {
  value: 'workflows.triggers.custody.heldByHappier',
  description: 'workflows.triggers.custody.heldByHappierDescription',
} as const satisfies CustodyCopy;

/** On a self-hosted Home, Happier holds nothing: the Home and whoever runs it do. */
const HELD_BY_THIS_HOME = {
  value: 'workflows.triggers.custody.heldByThisHome',
  description: 'workflows.triggers.custody.heldByThisHomeDescription',
} as const satisfies CustodyCopy;

/** Before the save, a controller's custody is unknown: the captured Account decides own or Team when it verifies it. */
const DEVICE_PENDING = {
  value: 'workflows.triggers.custody.presetComputer',
  description: 'workflows.triggers.custody.presetComputerDescription',
} as const satisfies CustodyCopy;

function readCustodyCopy(kind: ArmKind | 'device', homeServerUrl: string): CustodyCopy {
  switch (kind) {
    case 'device':
      return DEVICE_PENDING;
    case 'personal-device':
    case 'team-device':
      return DEVICE_COPY[kind];
    case 'hosted-workflow':
    case 'hosted-channels':
      return isHappierCloudServerUrl(homeServerUrl) ? HELD_BY_HAPPIER : HELD_BY_THIS_HOME;
  }
}

/**
 * The custody step of saving an enabled unattended trigger: who keeps what the workflow needs while the
 * person is away. Home's shared placement check (`readAutomationArmingKindV1`) decides the arm kind, and
 * the saving Home's service decides who holds a hosted arm. A placement with no arm kind shows nothing.
 */
export function TriggerArmCustodyRow(
  props: Readonly<{
    testID: string;
    placement: AutomationArmingPlacementV1 | PendingDeviceArmingPlacement;
    /** The saving Home's server URL. */
    homeServerUrl: string;
    /** The Account's choice, which a Workflow held by the Home needs. Scheduled deliveries carry their own consent. */
    hostedWorkflowCustody: HostedWorkflowCustody;
  }>,
): React.ReactElement | null {
  // A choice made here came before any save, so nothing is armed yet.
  const [allowedHere, setAllowedHere] = React.useState(false);
  const kind = readPlacementKind(props.placement);
  if (kind === null) return null;
  if (kind === 'hosted-workflow' && props.hostedWorkflowCustody.choice !== 'on') {
    return <HostedWorkflowChoiceRow testID={props.testID} homeServerUrl={props.homeServerUrl}
      custody={props.hostedWorkflowCustody} onAllowed={() => setAllowedHere(true)} />;
  }
  const copy = readCustodyCopy(kind, props.homeServerUrl);
  return (
    <Item
      testID={props.testID}
      mode="info"
      showChevron={false}
      title={t('workflows.triggers.custody.rowTitle')}
      detail={t(copy.value)}
      // The arm lasts until it is turned off or the set changes; there is no countdown to show.
      subtitle={`${t(copy.description)}\n${t(allowedHere && kind === 'hosted-workflow' ? 'workflows.triggers.custody.optIn.allowed' : 'workflows.triggers.custody.armedState')}`}
      subtitleLines={0}
    />
  );
}

function readPlacementKind(placement: AutomationArmingPlacementV1 | PendingDeviceArmingPlacement): ArmKind | 'device' | null {
  return placement.kind === 'device' ? 'device' : readAutomationArmingKindV1(placement);
}

/** The same row while the Account has not let its Home hold encrypted Workflows: what it would mean, and the choice. */
function HostedWorkflowChoiceRow(props: Readonly<{
  testID: string;
  homeServerUrl: string;
  custody: HostedWorkflowCustody;
  onAllowed: () => void;
}>): React.ReactElement {
  const { choice, saving, saveFailed, change, retry } = props.custody;
  const happier = isHappierCloudServerUrl(props.homeServerUrl);
  const unreadable = choice === 'unreadable';
  const description = choice === 'loading' ? (happier ? 'offer' : 'offerHome')
    : unreadable || choice === 'unfinished' ? choice : happier ? 'offDescription' : 'offDescriptionHome';
  return (
    <Item
      testID={props.testID}
      mode="info"
      showChevron={false}
      title={t('workflows.triggers.custody.rowTitle')}
      detail={t(`workflows.triggers.custody.optIn.${choice === 'loading' ? 'checking' : choice === 'unreadable' ? 'unreadableValue' : choice === 'unfinished' ? 'unfinishedValue' : 'off'}`)}
      subtitle={[t(`workflows.triggers.custody.optIn.${description}`), ...(saveFailed ? [t('workflows.triggers.custody.optIn.saveFailed')] : [])].join('\n')}
      subtitleLines={0}
      accessoryLayout="adaptive"
      rightElement={choice === 'loading' ? undefined : (
        <View style={styles.action}>
          <RoundButton
            testID={`${props.testID}-${unreadable ? 'retry' : 'allow'}`}
            size="small"
            display="secondary"
            title={t(unreadable ? 'common.retry' : 'workflows.triggers.custody.optIn.allow')}
            loading={saving}
            onPress={unreadable ? retry : async () => { if (await change(true)) props.onAllowed(); }}
          />
        </View>
      )}
    />
  );
}

const styles = StyleSheet.create({
  // Beneath the text, the button keeps its own width.
  action: { flexDirection: 'row' },
});

/**
 * The custody row for a trigger set that runs on a preset. The save asks the same placement owner
 * (`projectPresetArmingPlacement`) whether to arm, so what the row states and what the save does agree.
 */
export function TriggerPresetCustodyRow(props: Readonly<{
  testID: string;
  target: WorkflowProjectTargetV1 | null;
  accountLifetime?: ServerAccountScopeLifetime | null;
}>): React.ReactElement | null {
  const accountLifetime = useWorkflowAccountLifetime(props.accountLifetime);
  const activeScope = useActiveServerAccountScope();
  const scope = accountLifetime === undefined ? activeScope : accountLifetime?.scope ?? null;
  const placement = props.target?.sessionPlacement;
  const profile = scope ? getServerProfileById(scope.serverId) : null;
  const presetId = placement?.kind === 'preset' && placement.homeId === profile?.serverIdentityId ? placement.presetId : '';
  const { state: { value: preset } } = useMachinePreset(scope?.serverId ?? '', presetId);
  const armPlacement = preset && presetId && scope ? projectPresetArmingPlacement(preset, scope.accountId) : null;
  // Only a Workflow this Home would hold needs the choice, so nothing else reads it.
  const homeServerUrl = profile?.serverUrl ?? '';
  const hostedWorkflowCustody = useHostedWorkflowCustody(
    armPlacement && readPlacementKind(armPlacement) === 'hosted-workflow' ? scope : null, homeServerUrl);
  if (!armPlacement || !profile) return null;
  return <TriggerArmCustodyRow testID={props.testID} placement={armPlacement} homeServerUrl={homeServerUrl}
    hostedWorkflowCustody={hostedWorkflowCustody} />;
}
