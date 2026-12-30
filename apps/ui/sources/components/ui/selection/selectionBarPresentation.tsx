import * as React from 'react';
import type { HappierSelectionActionBarHost } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
import { Tooltip } from '@/components/ui/overlays/Tooltip';
import { Text } from '@/components/ui/text/Text';
import type { KeyboardCommandId } from '@/keyboard/types';
import { useKeyboardShortcutLabels } from '@/keyboard/shortcutLabels';
import { useDeviceType } from '@/utils/platform/responsive';

export function CoreSelectionBarOverflowMenu(props: React.ComponentProps<HappierSelectionActionBarHost['OverflowMenu']>): React.ReactElement {
    const [open, setOpen] = React.useState(false);
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    const shortcuts = useKeyboardShortcutLabels();
    return (
        <DropdownMenu
            open={open}
            onOpenChange={setOpen}
            header={phone && props.title ? <Text variant="meta" emphasis="semiBold" style={styles.title}>{props.title}</Text> : undefined}
            // The bar's own setting (Customize bar…) sits under a rule, apart from the verbs.
            separateCategories
            items={props.items.map((item) => {
                const shortcut = item.shortcutCommandId === undefined ? undefined : shortcuts[item.shortcutCommandId as KeyboardCommandId];
                return {
                    id: item.id,
                    title: item.label,
                    ...(item.description === undefined ? {} : { subtitle: item.description }),
                    ...(item.accessibilityLabel === undefined ? {} : { accessibilityLabel: item.accessibilityLabel }),
                    category: item.separated ? 'setting' : 'verb',
                    ...(item.renderIcon ? { icon: item.renderIcon(item.destructive ? theme.colors.state.danger.foreground : theme.colors.text.secondary, ICON_SIZE.sm) } : {}),
                    ...(shortcut ? { shortcut } : {}),
                    ...(item.disabled ? { disabled: true } : {}),
                    ...(item.destructive ? { destructive: true } : {}),
                    ...(item.testID ? { testID: item.testID } : {}),
                };
            })}
            onSelect={(id) => {
                setOpen(false);
                props.onSelect(id);
            }}
            matchTriggerWidth={false}
            placement="top"
            popoverAnchorAlign={props.align ?? 'end'}
            // The trigger itself (no Fragment around it), so the menu can mark it expanded.
            trigger={({ toggle }) => props.renderTrigger(toggle, open)}
        />
    );
}

/** The bar's help text is the app tooltip: the control's name and its keys, and the held-modifier badge with them. */
export function CoreSelectionBarActionHint(props: React.ComponentProps<NonNullable<HappierSelectionActionBarHost['ActionHint']>>): React.ReactElement {
    // The wrapper's own action type admits only keyboard command ids (`SelectionActionBarAction`).
    const commandId = props.shortcutCommandId as KeyboardCommandId | undefined;
    return <Tooltip label={props.label} shortcutCommandId={commandId} hidden={props.hidden} focusable={false}>{props.children}</Tooltip>;
}

const styles = StyleSheet.create((theme) => ({
    title: { color: theme.colors.text.secondary, paddingHorizontal: theme.space.s12, paddingTop: theme.space.s10, paddingBottom: theme.space.s4 },
}));
