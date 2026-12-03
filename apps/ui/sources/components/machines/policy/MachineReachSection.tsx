import * as React from 'react';

import type { MachineReachV1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';

import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { t } from '@/text';

import {
  MachineChoiceAddRow,
  MachineChoiceRemovableRow,
  useMachineChoices,
} from './MachineChoiceRows';

export type MachineReachKind = MachineReachV1['kind'];

/** A newly chosen reach: "Chosen machines" starts from the given Machines. */
export function machineReachForKind(kind: MachineReachKind, machineIds: readonly string[] = []): MachineReachV1 {
  return kind === 'machines' ? { kind, machineIds: [...machineIds] } : { kind };
}

const NO_MACHINES: readonly string[] = Object.freeze([]);

/**
 * "Where agents can start work": the Account rule (Settings → Actions → Create session) and one Machine's own rule
 * (Machine → Security) share this section. Its first row is the caller's choice; while that choice is "Chosen
 * machines" the chosen Machines follow, each removable, then the Add machine row. Asking first stays with Approvals.
 */
export const MachineReachSection = React.memo(function MachineReachSection(
  props: Readonly<{
    testID: string;
    title: string;
    description: string;
    /** The section's one choice row. */
    choice: React.ReactElement;
    /** The chosen Machines while the choice is "Chosen machines", otherwise null. */
    machineIds: readonly string[] | null;
    disabled?: boolean;
    onChangeMachineIds: (machineIds: readonly string[]) => void;
    /** A recommendation that belongs under the choice (one Machine's isolation). */
    notice?: React.ReactElement | null;
  }>,
) {
  const { machineIds, onChangeMachineIds } = props;
  const listed = machineIds ?? NO_MACHINES;
  const prefix = `${props.testID}:machines`;
  const choices = useMachineChoices(listed, prefix, machineIds !== null);
  const handleAdd = React.useCallback(
    (machineId: string) => {
      if (!listed.includes(machineId))
        onChangeMachineIds([...listed, machineId]);
    },
    [listed, onChangeMachineIds],
  );
  const handleRemove = React.useCallback(
    (machineId: string) => {
      onChangeMachineIds(listed.filter((id) => id !== machineId));
    },
    [listed, onChangeMachineIds],
  );
  return (
    <ItemGroup
      testID={props.testID}
      title={props.title}
      description={props.description}
    >
      {props.choice}
      {machineIds !== null
        ? choices.rows.map((row) => (
            <MachineChoiceRemovableRow
              key={row.machineId}
              testID={`${prefix}:machine:${row.machineId}`}
              row={row}
              disabled={props.disabled}
              onRemove={handleRemove}
            />
          ))
        : null}
      {machineIds !== null ? (
        <MachineChoiceAddRow
          testIDPrefix={prefix}
          note={t(
            listed.length === 0
              ? 'settingsActions.spawnPolicy.machineReach.listEmpty'
              : 'settingsActions.spawnPolicy.machineReach.listOthers',
          )}
          addItems={choices.addItems}
          emptyLabel={t(
            'settingsActions.spawnPolicy.machineReach.noMachinesToAdd',
          )}
          disabled={props.disabled}
          onAdd={handleAdd}
        />
      ) : null}
      {props.notice ?? null}
    </ItemGroup>
  );
});
