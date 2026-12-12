import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { HostedDataViewScheduleFields, initialHostedScheduleDelivery, type HostedScheduleDeliveryDraft } from '@/components/workflows/triggers/HostedDataViewScheduleFields';
import { TriggerPopover } from '@/components/workflows/triggers/TriggerPopover';
import { TriggerRunsOnRow } from '@/components/workflows/triggers/TriggerRunsOnRow';
import { TriggerArmCustodyRow } from '@/components/workflows/triggers/TriggerArmCustodyRow';
import type { AutomationArmingPlacementV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import type { TriggerFormValue } from '@/components/workflows/triggers/sessionTriggerForm';
import { t } from '@/text';
import { HAPPIER_CLOUD_ORIGIN } from '@happier-dev/cli-common/happierCloud';

const noopAsync = async () => {};
const noop = () => {};

type CustodyScene = 'custody-hosted' | 'custody-home' | 'custody-own' | 'custody-team' | 'custody-channels';
type DeliveryScene = 'alert' | 'digest';
export type TriggerPopoverSpecimenScene = 'daily' | 'hourly' | 'new' | DeliveryScene | CustodyScene;
type Scene = TriggerPopoverSpecimenScene;

/** The placement each custody scene stands for; Home's shared placement check picks the custody. */
const CUSTODY_PLACEMENTS: Readonly<Record<CustodyScene, AutomationArmingPlacementV1>> = {
  'custody-hosted': { kind: 'preset', accountId: 'me', presetOwnerAccountId: 'me' },
  'custody-home': { kind: 'preset', accountId: 'me', presetOwnerAccountId: 'me' },
  'custody-own': { kind: 'preset', accountId: 'me', presetOwnerAccountId: 'me', controllerAccountId: 'me' },
  'custody-team': { kind: 'preset', accountId: 'me', presetOwnerAccountId: 'team-owner', controllerAccountId: 'team-owner' },
  'custody-channels': { kind: 'scheduled-data-view' },
};

export function isTriggerPopoverSpecimenScene(value: string | undefined): value is Scene {
  return value === 'daily' || value === 'hourly' || value === 'new' || value === 'alert' || value === 'digest' || (value !== undefined && value in CUSTODY_PLACEMENTS);
}

const FORMS: Readonly<Record<'daily' | 'hourly', TriggerFormValue>> = {
  daily: {
    enabled: true,
    when: {
      kind: 'schedule',
      schedule: { repeat: 'daily', hour: 2, minute: 0, day: 1 },
      expression: '0 2 * * *',
      timezone: 'Europe/Zurich',
    },
    then: {
      kind: 'notifyMe',
      title: 'Nightly release check',
      message: 'The release build finished.',
      channels: [],
    },
  },
  hourly: {
    enabled: true,
    when: {
      kind: 'schedule',
      schedule: { repeat: 'hourly', hour: 9, minute: 54, day: 1 },
      expression: '54 * * * *',
      timezone: 'Europe/Zurich',
    },
    then: {
      kind: 'notifyMe',
      title: 'Inbox sweep',
      message: 'Anything new that needs me?',
      channels: [],
    },
  },
};

/**
 * Dev-only: the real trigger popover on a saved Account schedule (`?scene=daily|hourly|new`), a scheduled
 * saved View that sends an alert or a digest (`?scene=alert|digest`, lab data-views v6 and v8), or a new trigger
 * with its unattended custody row (`?scene=custody-hosted|custody-home|custody-own|custody-team|custody-channels`; `custody-home` is a self-hosted Home), anchored
 * under a button the way a Library row anchors it. Never linked from product surfaces.
 */
export function TriggerPopoverSpecimen(props: Readonly<{ scene: Scene }>) {
  const anchorRef = React.useRef<View>(null);
  const [open, setOpen] = React.useState(true);
  // The Account host's Runs on row, on this Account's real Machines (AccountTriggersSection).
  const [project, setProject] = React.useState<WorkflowProjectTargetV1 | null>(null);
  const [delivery, setDelivery] = React.useState<HostedScheduleDeliveryDraft>(
    { ...initialHostedScheduleDelivery, ...(props.scene === 'alert' || props.scene === 'digest' ? { outcome: props.scene } : {}) });
  const sends = props.scene === 'alert' || props.scene === 'digest';
  const saved = props.scene === 'daily' || props.scene === 'hourly' ? FORMS[props.scene] : null;
  const placement = props.scene in CUSTODY_PLACEMENTS ? CUSTODY_PLACEMENTS[props.scene as CustodyScene] : null;
  return (
    <View style={styles.page} testID="trigger-popover-specimen">
      <View ref={anchorRef} collapsable={false} style={styles.anchor}>
        <RoundButton
          size="small"
          display="secondary"
          title={t('common.open')}
          onPress={() => setOpen(true)}
        />
      </View>
      {open ? (
        <TriggerPopover
          testID="trigger-popover-specimen-popover"
          anchorRef={anchorRef}
          onRequestClose={() => setOpen(false)}
          whenKinds={['schedule', 'pluginEvent']}
          sessionId={null}
          initial={saved}
          {...(saved === null
            ? {}
            : {
                subtitle: props.scene === 'hourly' ? 'Next: in 22 min' : 'Next: tonight at 02:00',
                onHistory: noop,
                onToggleEnabled: { enabled: true, onPress: noop },
                onDelete: noopAsync,
              })}
          workflowOptions={[]}
          hostComplete={project !== null}
          showThen={!sends}
          setRows={sends ? (
            <HostedDataViewScheduleFields lifetime={null} artifactId="dev-checkout-conversion" draft={delivery} onChange={setDelivery} />
          ) : (
            <>
              <TriggerRunsOnRow
                testID="trigger-popover-specimen-runs-on"
                target={project}
                onChange={setProject}
                description={t('workflows.triggers.editor.runsOnAccountDescription')}
              />
              {placement ? <TriggerArmCustodyRow testID="trigger-popover-specimen-custody" placement={placement}
                homeServerUrl={props.scene === 'custody-home' ? 'https://home.example.test' : HAPPIER_CLOUD_ORIGIN} /> : null}
            </>
          )}
          machineId={null}
          onSubmit={noopAsync}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: {
    flex: 1,
    backgroundColor: theme.colors.surface.base,
    padding: theme.space.s16,
  },
  anchor: { alignSelf: 'flex-end', marginRight: theme.space.s16 * 6 },
}));
