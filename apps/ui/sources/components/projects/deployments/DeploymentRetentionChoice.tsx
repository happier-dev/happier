import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import {
  HappierField,
  HappierFieldBoxChevron,
  HappierFieldBoxTrigger,
  HappierPressable,
} from '@happier-dev/plugin-ui/presentation';

import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { describeRetention } from '@/components/settings/machines/managed/managedRetentionPresentation';
import { useManagedMachineInventory } from '@/components/settings/machines/managed/useManagedMachineInventory';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import {
  SegmentedChoiceItem,
  type SegmentedChoiceOption,
} from '@/components/ui/lists/SegmentedChoiceItem';
import { Text } from '@/components/ui/text/Text';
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
    }>,
  ) {
    const { serverId, machineId } = props;
    const { theme } = useUnistyles();
    const pluginTheme = React.useMemo(() => projectPluginUiTheme(theme), [theme]);
    const [open, setOpen] = React.useState(false);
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
    if (policy === null) return null;
    if (props.presentation === 'flow') {
      const selectedOption = options.find((option) => option.id === props.value) ?? options[0]!;
      const fieldColors = resolveFieldBoxColors(theme, open ? 'focused' : 'idle');
      const items: DropdownMenuItem[] = options.map((option) => ({
        id: option.id,
        title: option.label,
        subtitle: option.description,
        checked: option.id === props.value,
      }));
      return (
        <HappierField
          testID={props.testID}
          label={t('projects.deployments.retentionTitle')}
          theme={pluginTheme}
        >
          <DropdownMenu
            testID={`${props.testID}.menu`}
            open={open}
            onOpenChange={setOpen}
            items={items}
            selectedId={props.value}
            onSelect={(id) => {
              setOpen(false);
              if (id === 'alwaysOn' || id === 'keep') props.onChange(id);
            }}
            matchTriggerWidth
            trigger={({ toggle }) => (
              <HappierPressable
                testID={`${props.testID}.trigger`}
                accessibilityRole="button"
                accessibilityLabel={t('projects.deployments.retentionTitle')}
                expanded={open}
                onPress={toggle}
              >
                <HappierFieldBoxTrigger
                  colors={fieldColors}
                  trailing={<HappierFieldBoxChevron open={open} color={theme.colors.text.secondary} />}
                  span="row"
                >
                  <Text
                    variant="body"
                    numberOfLines={1}
                    style={{ flex: 1, minWidth: 0, color: theme.colors.text.primary }}
                  >
                    {selectedOption.label}
                  </Text>
                </HappierFieldBoxTrigger>
              </HappierPressable>
            )}
          />
        </HappierField>
      );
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
