import * as React from 'react';
import { View } from 'react-native';
import { HappierFieldRow } from '@happier-dev/plugin-ui/presentation';

import { describeRetention } from '@/components/settings/machines/managed/managedRetentionPresentation';
import { useManagedMachineInventory } from '@/components/settings/machines/managed/useManagedMachineInventory';
import { FlowSelectField } from '@/components/ui/forms/dropdown/FlowSelectField';
import {
  SegmentedChoiceItem,
  type SegmentedChoiceOption,
} from '@/components/ui/lists/SegmentedChoiceItem';
import { t } from '@/text';

/** `alwaysOn` is the target-enable offer (sent as omission, reviewed as an included step); `keep` declines it. */
export type DeploymentRetentionChoiceValue = 'alwaysOn' | 'keep';

/** The `managedRetention` operand a choice sends: only declining the offer needs saying. */
export function deploymentManagedRetention(
  value: DeploymentRetentionChoiceValue,
): Readonly<{ managedRetention?: 'keep' }> {
  return value === 'keep' ? { managedRetention: 'keep' } : {};
}

/**
 * "Keeps running: Always on | Current rule" for the Machine a deploy targets (P41-R31). Shown only when that
 * Machine is a managed allocation with a finite rule, read from the allocation itself by enrolled id; an
 * unmanaged or already always-on Machine has nothing to choose, so the row is absent.
 */
export const DeploymentRetentionChoice = React.memo(
  function DeploymentRetentionChoice(
    props: Readonly<{
      serverId: string | null;
      machineId: string | null;
      value: DeploymentRetentionChoiceValue;
      onChange: (value: DeploymentRetentionChoiceValue) => void;
      testID: string;
      presentation?: 'item' | 'flow';
      /**
       * A flow pairs this field with a short partner (f-d1 "Restarts | Production"). The choice owns the pair because
       * only it knows whether it shows: without a choice the partner keeps the left half and its place in the grid,
       * never an empty half beside it (UI-FIDELITY-R3 R3-2).
       */
      pairWith?: Readonly<{ field: React.ReactElement; testID: string }>;
      /** Read-only in a flow: a saved draft's Setup while its deploy asks (UI-FIDELITY-R3 R3-6, R4-2). */
      readOnly?: boolean;
    }>,
  ) {
    const { serverId, machineId } = props;
    const managed = useManagedMachineInventory(
      serverId && machineId ? [serverId] : [],
      undefined,
      undefined,
      false,
      machineId ?? undefined,
    );
    const row =
      serverId && machineId
        ? managed.machinesByServerId[serverId]?.find(
            (machine) =>
              machine.enrolledMachineId === machineId &&
              machine.archivedAt === undefined,
          )
        : undefined;
    const policy =
      row && row.retention.kind !== 'until-delete'
        ? describeRetention(row.retention)
        : null;
    const options = React.useMemo(
      (): ReadonlyArray<
        SegmentedChoiceOption<DeploymentRetentionChoiceValue>
      > =>
        policy === null
          ? []
          : [
              {
                id: 'alwaysOn',
                label: t('projects.deployments.retentionAlwaysOn'),
                description: t('projects.deployments.retentionAlwaysOnBody'),
              },
              {
                id: 'keep',
                label: t('projects.deployments.retentionCurrentRule'),
                description: t(
                  'projects.deployments.retentionCurrentRuleBody',
                  { policy },
                ),
              },
            ],
      [policy],
    );
    const pairWith = props.pairWith;
    if (policy === null) {
      return pairWith ? <HappierFieldRow testID={pairWith.testID}>{[pairWith.field, <View key="rest" />]}</HappierFieldRow> : null;
    }
    if (props.presentation === 'flow') {
      const selectedOption = options.find((option) => option.id === props.value) ?? options[0]!;
      const field = (
        <FlowSelectField
          key="retention"
          testID={props.testID}
          label={t('projects.deployments.retentionTitle')}
          items={options.map((option) => ({
            id: option.id,
            title: option.label,
            subtitle: option.description,
            checked: option.id === props.value,
          }))}
          selectedId={props.value}
          value={selectedOption.label}
          readOnly={props.readOnly}
          onSelect={(id) => { if (id === 'alwaysOn' || id === 'keep') props.onChange(id); }}
        />
      );
      return pairWith ? <HappierFieldRow testID={pairWith.testID}>{[field, pairWith.field]}</HappierFieldRow> : field;
    }
    return (
      <SegmentedChoiceItem<DeploymentRetentionChoiceValue>
        testID={props.testID}
        testIDPrefix={props.testID}
        title={t('projects.deployments.retentionTitle')}
        options={options}
        value={props.value}
        onChange={props.onChange}
        presentation={props.presentation}
      />
    );
  },
);
