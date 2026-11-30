import * as React from 'react';
import type { HappierSelectionActionBarHost, HappierSelectionActionBarOverflowItem } from '@happier-dev/plugin-ui/presentation';
import { useUnistyles } from 'react-native-unistyles';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
import { Tooltip } from '@/components/ui/overlays/Tooltip';
import type { KeyboardCommandId } from '@/keyboard/types';
import { KeyboardShortcutLabelsContext } from '@/keyboard/shortcutLabels';

export function CoreSelectionBarOverflowMenu(props: Readonly<{
    items: readonly HappierSelectionActionBarOverflowItem[];
    onSelect: (id: string) => void;
    accessibilityLabel: string;
    renderTrigger: (open: () => void) => React.ReactNode;
}>): React.ReactElement {
    const [open, setOpen] = React.useState(false);
    const { theme } = useUnistyles();
    const shortcuts = React.use(KeyboardShortcutLabelsContext);
    return (
        <DropdownMenu
            open={open}
            onOpenChange={setOpen}
            // The bar's own setting (Customize bar…) sits under a rule, apart from the verbs.
            separateCategories
            items={props.items.map((item) => {
                const shortcut = item.shortcutCommandId === undefined ? undefined : shortcuts[item.shortcutCommandId as KeyboardCommandId];
                return {
                    id: item.id,
                    title: item.label,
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
            popoverAnchorAlign="end"
            // The trigger itself (no Fragment around it), so the menu can mark it expanded.
            trigger={({ toggle }) => props.renderTrigger(toggle)}
        />
    );
}

/** The bar's help text is the app tooltip: the control's name and its keys, and the held-modifier badge with them. */
export function CoreSelectionBarActionHint(props: React.ComponentProps<NonNullable<HappierSelectionActionBarHost['ActionHint']>>): React.ReactElement {
    // The wrapper's own action type admits only keyboard command ids (`SelectionActionBarAction`).
    const commandId = props.shortcutCommandId as KeyboardCommandId | undefined;
    return <Tooltip label={props.label} shortcutCommandId={commandId} focusable={false}>{props.children}</Tooltip>;
}
