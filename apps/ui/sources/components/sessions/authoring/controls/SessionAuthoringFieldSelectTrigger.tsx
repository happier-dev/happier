import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import {
  HAPPIER_FOCUS_RING_DELEGATED_STYLE,
  HappierPressable,
} from '@happier-dev/plugin-ui/presentation';

import { renderDropdownItemTriggerRightElement } from '@/components/ui/forms/dropdown/renderDropdownItemTriggerRightElement';
import { resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { FieldValueText } from '@/components/ui/forms/FieldValueText';
import type { AgentInputExtraActionChip, AgentInputExtraActionChipRenderContext } from '@/components/sessions/agentInput/agentInputContracts';

/**
 * The `selects` presentation's one trigger: a Session choice drawn as the bordered field select a
 * form's Machine and folder rows use, sized to its value and wrapping with its neighbours. It opens the
 * same picker the composer chip opens; only the trigger differs. Option fields, Connected Services,
 * MCP servers and approval profiles all draw this one, so the row reads as one set.
 */
export function SessionAuthoringFieldSelectTrigger(
  props: Readonly<{
    anchorRef: React.RefObject<React.ComponentRef<typeof View> | null>;
    /** The field's name, for the accessible name ("Permissions: Default"); never drawn. */
    title: string;
    label: string;
    leading?: React.ReactNode;
    open: boolean;
    disabled?: boolean;
    accessibilityHint?: string;
    /**
     * `column`: beside a row label, the width its row gives fields (a Workspace row); `field`: a settings row's own
     * field width, as its option selects have; default sized to its value.
     */
    span?: 'content' | 'column' | 'field';
    /** The chosen value as its own element (a workflow reference token) in place of `label`, which still names it. */
    value?: React.ReactNode;
    /** The value is what applies while nothing is chosen, so it reads quieter. */
    quiet?: boolean;
    /** Hover, press-in and focus: a picker that reads its choices on demand starts then, as its composer chip does. */
    onIntent?: () => void;
    onPress: () => void;
    testID: string;
  }>,
): React.ReactElement {
  const { theme } = useUnistyles();
  return (
    <View
      ref={props.anchorRef}
      collapsable={false}
      style={props.span === 'column' || props.span === 'field' ? { alignSelf: 'stretch', minWidth: 0 } : { alignSelf: 'flex-start', maxWidth: '100%' }}
    >
      <HappierPressable
        testID={props.testID}
        accessibilityRole="button"
        accessibilityLabel={`${props.title}: ${props.label}`}
        {...(props.accessibilityHint === undefined
          ? {}
          : { accessibilityHint: props.accessibilityHint })}
        disabled={props.disabled === true}
        expanded={props.open}
        hasPopup="menu"
        onPress={props.onPress}
        {...(props.onIntent === undefined ? {} : { onHoverIn: props.onIntent, onPressIn: props.onIntent, onFocus: props.onIntent })}
        // The field box inside draws the ring.
        style={HAPPIER_FOCUS_RING_DELEGATED_STYLE}
      >
        {(state) =>
          renderDropdownItemTriggerRightElement({
            leading: props.leading,
            detail: props.label,
            ...(props.value === undefined ? {} : { value: props.value }),
            open: props.open,
            detailColor: theme.colors.text.primary,
            chevronColor: theme.colors.text.secondary,
            ...(props.quiet === true ? { quietValue: true, quietValueColor: theme.colors.text.secondary } : {}),
            // Beside its label the field takes the row's field width; elsewhere it is sized to its value.
            fieldSpan: props.span === 'column' ? 'row' : props.span === 'field' ? 'column' : 'content',
            field: resolveFieldBoxColors(
              theme,
              state.focused ? 'focused' : 'idle',
            ),
          })
        }
      </HappierPressable>
    </View>
  );
}

/**
 * `select`: a bordered select sized to its value; `field`: the same select at the width its settings row gives fields;
 * `value`: the value alone, for somebody who can only read it.
 */
export type SessionAuthoringChipHostTrigger = 'chip' | 'select' | 'field' | 'value';

/**
 * A composer chip descriptor (Connected Services, MCP servers) in either trigger: its own chip, or the
 * field select drawn from the same descriptor's name, value and mark. The popover stays the host's.
 */
export function SessionAuthoringChipDescriptorTrigger(props: Readonly<{
    chip: AgentInputExtraActionChip;
    renderContext: AgentInputExtraActionChipRenderContext;
    trigger: SessionAuthoringChipHostTrigger | undefined;
    /** What the select says while the value is unset, where the descriptor would only repeat its name. */
    unsetLabel?: string;
    anchorRef: React.RefObject<React.ComponentRef<typeof View> | null>;
    open: boolean;
    onToggle: () => void;
    testID: string;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    if (props.trigger === undefined || props.trigger === 'chip') return <>{props.chip.render(props.renderContext)}</>;
    const popover = props.chip.collapsedContentPopover;
    const title = popover?.title ?? '';
    // A descriptor with a value of its own reads as field and value ("Runs through: ChatGPT · Work"), so a row of
    // selects keeps each one short (WF-ACCEPT-1118B item 5: the How card's Who runs it holds one line at 1440).
    const fieldValue = popover?.fieldValue;
    const label = props.unsetLabel ?? fieldValue ?? popover?.label ?? title;
    if (props.trigger === 'value') return <FieldValueText testID={`${props.testID}-select`}>{label}</FieldValueText>;
    return (
        <SessionAuthoringFieldSelectTrigger
            anchorRef={props.anchorRef}
            title={fieldValue === undefined ? title : props.chip.placement?.title ?? title}
            label={label}
            span={props.trigger === 'field' ? 'field' : 'content'}
            quiet={props.unsetLabel !== undefined}
            leading={popover?.icon?.(theme.colors.text.secondary)}
            open={props.open}
            onIntent={props.chip.onIntent}
            onPress={props.onToggle}
            testID={`${props.testID}-select`}
        />
    );
}
