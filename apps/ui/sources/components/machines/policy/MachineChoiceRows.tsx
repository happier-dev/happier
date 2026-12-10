import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ITEM_SUBTITLE_TEXT_METRICS } from '@/components/ui/lists/itemDensityMetrics';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { Typography } from '@/constants/Typography';
import { useMachineAdministrationTargetPickerRows } from '@/sync/domains/machines/administration/useTargetSelection';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { t } from '@/text';

export type MachineChoiceRow = Readonly<{
  machineId: string;
  /** The inventory's name for it, or undefined while the inventory does not list it. */
  name: string | undefined;
  /** The inventory has loaded and no longer lists this Machine. */
  removed: boolean;
}>;

/**
 * Machines chosen for an Account preference keyed by Machine ("On specific machines", "Only these machines"):
 * names and removal come from the active Account's Machine inventory, and the Add menu offers the rest.
 * Account preferences hold this Account's Machines only, so the inventory is the active Account's.
 */
export function useMachineChoices(
  machineIds: readonly string[],
  testIDPrefix: string,
  /** `false` while the list is not shown: nothing reads the inventory. */
  enabled = true,
) {
  const accountScope = useActiveServerAccountScope() ?? undefined;
  const pickerRows = useMachineAdministrationTargetPickerRows(
    React.useMemo(() => ({ accountScope, enabled }), [accountScope, enabled]),
  );
  const names = React.useMemo(() => {
    const byId = new Map<string, string>();
    for (const row of pickerRows) {
      if (!byId.has(row.candidate.target.machineId))
        byId.set(row.candidate.target.machineId, row.candidate.displayName);
    }
    return byId;
  }, [pickerRows]);
  const rows = React.useMemo(
    (): readonly MachineChoiceRow[] =>
      machineIds.map((machineId) => {
        const name = names.get(machineId);
        return {
          machineId,
          name,
          removed: name === undefined && pickerRows.length > 0,
        };
      }),
    [machineIds, names, pickerRows.length],
  );
  const addItems = React.useMemo(() => {
    const selectedIds = new Set(machineIds);
    return pickerRows
      .filter((row) => !selectedIds.has(row.candidate.target.machineId))
      .map((row) => ({
          id: row.candidate.target.machineId,
          title: row.candidate.displayName,
          testID: `${testIDPrefix}:add:${row.candidate.target.machineId}`,
      }));
  }, [machineIds, pickerRows, testIDPrefix]);
  return { rows, addItems };
}

/** The Machine glyph every chosen-Machine row leads with. */
export function MachineChoiceIcon() {
  const { theme } = useUnistyles();
  return <Icon name="desktop" color={theme.colors.text.secondary} />;
}

/** A chosen Machine whose one control removes it; a Machine no longer on the Account says so. */
export const MachineChoiceRemovableRow = React.memo(
  function MachineChoiceRemovableRow(
    props: Readonly<{
      testID: string;
      row: MachineChoiceRow;
      /** What this row still does for a listed Machine (none for a plain list entry). */
      subtitle?: string;
      removing?: boolean;
      disabled?: boolean;
      onRemove: (machineId: string) => void;
      /** Injected by `ItemGroup`, which owns the section's row dividers. */
      showDivider?: boolean;
    }>,
  ) {
    const { row, onRemove } = props;
    return (
      <Item
        testID={props.testID}
        icon={<MachineChoiceIcon />}
        title={
          row.removed
            ? t('settingsActions.scopedMachines.removedMachine')
            : (row.name ?? row.machineId)
        }
        subtitle={
          row.removed
            ? t('settingsActions.scopedMachines.removedMachineBody')
            : props.subtitle
        }
        mode="info"
        showChevron={false}
        showDivider={props.showDivider}
        rightElement={
          <RoundButton
            testID={`${props.testID}:remove`}
            size="small"
            display="inverted"
            title={t('settingsActions.scopedMachines.remove')}
            loading={props.removing === true}
            disabled={props.disabled}
            onPress={() => onRemove(row.machineId)}
          />
        }
      />
    );
  },
);

/**
 * The closing row of a chosen-Machines list: a note on what every other Machine does, read in the rows' secondary
 * line style, and the Add machine menu beside it (beneath it on a phone).
 */
export const MachineChoiceAddRow = React.memo(function MachineChoiceAddRow(
  props: Readonly<{
    testIDPrefix: string;
    note: string;
    addItems: React.ComponentProps<typeof DropdownMenu>['items'];
    /** Said when every Machine is already chosen. */
    emptyLabel: string;
    disabled?: boolean;
    onAdd: (machineId: string) => void;
    showDivider?: boolean;
  }>,
) {
  const { theme } = useUnistyles();
  const [open, setOpen] = React.useState(false);
  const { onAdd } = props;
  const handleSelect = React.useCallback(
    (machineId: string) => {
      setOpen(false);
      onAdd(machineId);
    },
    [onAdd],
  );
  const noteStyle = React.useMemo(
    () => ({
      ...Typography.default('regular'),
      color: theme.colors.text.secondary,
      ...ITEM_SUBTITLE_TEXT_METRICS.comfortable,
    }),
    [theme.colors.text.secondary],
  );
  return (
    <Item
      testID={`${props.testIDPrefix}:others`}
      title={props.note}
      // A closing note, not a choice: it reads in the rows' secondary line style.
      titleStyle={noteStyle}
      mode="info"
      showChevron={false}
      showDivider={props.showDivider}
      // On a phone the button moves beneath the note instead of squeezing it.
      accessoryLayout="adaptive"
      rightElement={
        <DropdownMenu
          testID={`${props.testIDPrefix}:add`}
          open={open}
          onOpenChange={setOpen}
          items={props.addItems}
          onSelect={handleSelect}
          emptyLabel={props.emptyLabel}
          matchTriggerWidth={false}
          popoverAccessibilityLabel={t(
            'settingsActions.scopedMachines.addMachine',
          )}
          trigger={({ toggle }) => (
            <SectionActionButton
              testID={`${props.testIDPrefix}:add:trigger`}
              title={t('settingsActions.scopedMachines.addMachine')}
              icon="plus"
              expanded={open}
              disabled={props.disabled}
              onPress={toggle}
            />
          )}
        />
      }
    />
  );
});
