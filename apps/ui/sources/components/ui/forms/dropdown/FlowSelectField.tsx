import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import {
  HappierField,
  HappierPressable,
} from '@happier-dev/plugin-ui/presentation';

import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import {
  DropdownMenu,
  type DropdownMenuItem,
} from '@/components/ui/forms/dropdown/DropdownMenu';
import { renderDropdownItemTriggerRightElement } from '@/components/ui/forms/dropdown/renderDropdownItemTriggerRightElement';
import { resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';

/**
 * A choice in a flow sheet (DESIGN.md → Flow surfaces: "pickers are fields"): the label over a bordered box naming the
 * current choice, whose press opens the menu at the box's width. Its menu rows may carry a sentence each.
 */
export const FlowSelectField = React.memo(function FlowSelectField(
  props: Readonly<{
    testID: string;
    label: string;
    /** The row the field opens in already names it: the label is spoken, not drawn again. */
    unlabelled?: boolean;
    items: readonly DropdownMenuItem[];
    selectedId: string | null;
    /** What the box says: the chosen row's title, or what an empty choice asks for. */
    value: string;
    /** The box shows `value` as a prompt (placeholder ink), not a chosen value. */
    prompt?: boolean;
    /** The chosen value's own mark before its name (a change area's glyph). */
    leading?: React.ReactNode;
    /** One quiet fact after the chosen value's name: what it holds ("9 files · +118 −21"). */
    fact?: string | null;
    search?: boolean;
    /** The caller finds rows itself for the typed query (a directory beyond the loaded rows); it starts empty each time. */
    searchControl?: React.ComponentProps<typeof DropdownMenu>['searchControl'];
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
  const menu = (
      <DropdownMenu
        testID={`${props.testID}.menu`}
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) {
            props.searchControl?.onValueChange('');
            props.onOpen?.();
          }
        }}
        items={props.items}
        selectedId={props.selectedId}
        search={props.search === true}
        searchControl={props.searchControl}
        onSelect={(id) => {
          // A row that brings more rows leaves its menu open.
          if (!props.items.some((item) => item.id === id && item.keepMenuOpen)) setOpen(false);
          if (id) props.onSelect(id);
        }}
        matchTriggerWidth
        trigger={({ toggle }) => (
          <HappierPressable
            testID={`${props.testID}.trigger`}
            accessibilityRole="button"
            accessibilityLabel={props.label === props.value ? props.label : `${props.label}. ${props.value}`}
            expanded={open}
            disabled={props.disabled}
            readOnly={props.readOnly}
            onPress={toggle}
          >
            {/* The same field box, value and quiet second half a page select draws. */}
            {renderDropdownItemTriggerRightElement({
              detail: props.prompt ? null : props.value,
              placeholder: props.value,
              open,
              detailColor: theme.colors.text.secondary,
              chevronColor: theme.colors.text.secondary,
              field: fieldColors,
              fieldSpan: 'row',
              leading: props.leading,
              secondary: props.fact ?? null,
              secondaryColor: theme.colors.text.tertiary,
            })}
          </HappierPressable>
        )}
      />
  );
  return props.unlabelled ? menu : (
    <HappierField testID={props.testID} label={props.label} disabled={props.disabled} readOnly={props.readOnly} theme={pluginTheme}>
      {menu}
    </HappierField>
  );
});
