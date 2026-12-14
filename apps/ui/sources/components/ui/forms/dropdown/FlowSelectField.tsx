import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import {
  HappierField,
  HappierFieldBoxChevron,
  HappierFieldBoxTrigger,
  HappierPressable,
} from '@happier-dev/plugin-ui/presentation';

import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import {
  DropdownMenu,
  type DropdownMenuItem,
} from '@/components/ui/forms/dropdown/DropdownMenu';
import { resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { Text } from '@/components/ui/text/Text';

/**
 * A choice in a flow sheet (DESIGN.md → Flow surfaces: "pickers are fields"): the label over a bordered box naming the
 * current choice, whose press opens the menu at the box's width. Its menu rows may carry a sentence each.
 */
export const FlowSelectField = React.memo(function FlowSelectField(
  props: Readonly<{
    testID: string;
    label: string;
    items: readonly DropdownMenuItem[];
    selectedId: string | null;
    /** What the box says: the chosen row's title, or what an empty choice asks for. */
    value: string;
    /** The box shows `value` as a prompt (placeholder ink), not a chosen value. */
    prompt?: boolean;
    search?: boolean;
    /** The choice cannot be made right now: the field recedes. */
    disabled?: boolean;
    /** Read-only: the box shows the choice at full ink and does not open (a saved draft's Setup while its ask is open). */
    readOnly?: boolean;
    onSelect: (id: string) => void;
    /** The menu is about to open: the place to demand choices that are read only on demand. */
    onOpen?: () => void;
  }>,
) {
  const { theme } = useUnistyles();
  const pluginTheme = React.useMemo(() => projectPluginUiTheme(theme), [theme]);
  const [open, setOpen] = React.useState(false);
  const fieldColors = resolveFieldBoxColors(theme, open ? 'focused' : 'idle');
  return (
    <HappierField testID={props.testID} label={props.label} disabled={props.disabled} readOnly={props.readOnly} theme={pluginTheme}>
      <DropdownMenu
        testID={`${props.testID}.menu`}
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) props.onOpen?.();
        }}
        items={props.items}
        selectedId={props.selectedId}
        search={props.search === true}
        onSelect={(id) => {
          setOpen(false);
          if (id) props.onSelect(id);
        }}
        matchTriggerWidth
        trigger={({ toggle }) => (
          <HappierPressable
            testID={`${props.testID}.trigger`}
            accessibilityRole="button"
            accessibilityLabel={props.label}
            expanded={open}
            disabled={props.disabled}
            readOnly={props.readOnly}
            onPress={toggle}
          >
            <HappierFieldBoxTrigger
              colors={fieldColors}
              trailing={
                <HappierFieldBoxChevron
                  open={open}
                  color={theme.colors.text.secondary}
                />
              }
              span="row"
            >
              <Text
                variant="body"
                numberOfLines={1}
                style={{
                  flex: 1,
                  minWidth: 0,
                  color: props.prompt
                    ? theme.colors.input.placeholder
                    : theme.colors.text.primary,
                }}
              >
                {props.value}
              </Text>
            </HappierFieldBoxTrigger>
          </HappierPressable>
        )}
      />
    </HappierField>
  );
});
