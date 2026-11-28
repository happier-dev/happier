import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { KeyboardShortcutHint } from '@/components/ui/keyboard/KeyHint';
import { formatKeybindingLabel } from '@/keyboard/bindings';
import { resolveKeyboardPlatform } from '@/keyboard/runtime';
import { t } from '@/text';

export function CommandPaletteRowAccessory(props: Readonly<{
    commandId: string;
    shortcut?: string;
    onChooseTarget?: () => void;
    onAssignShortcut?: () => void;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const chooseTargetShortcut = React.useMemo(() => formatKeybindingLabel({ binding: 'Alt+Enter' }, resolveKeyboardPlatform()), []);
    const items: DropdownMenuItem[] = [
        ...(props.onChooseTarget ? [{ id: 'choose-target', title: t('commandPalette.chooseTarget'), shortcut: chooseTargetShortcut }] : []),
        ...(props.onAssignShortcut ? [{ id: 'assign-shortcut', title: t('commandPalette.assignShortcut') }] : []),
    ];
    return <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 }}>
        {props.shortcut ? <KeyboardShortcutHint label={props.shortcut} /> : null}
        <DropdownMenu open={open} onOpenChange={setOpen} items={items} selectedId={null}
            onSelect={id => {
                setOpen(false);
                if (id === 'choose-target') props.onChooseTarget?.();
                else if (id === 'assign-shortcut') props.onAssignShortcut?.();
            }}
            placement="bottom" matchTriggerWidth={false}
            trigger={({ toggle }) => <IconButton variant="plain" iconName="dots-three"
                testID={`command-palette:actions:${props.commandId}`}
                accessibilityLabel={t('commandPalette.commandActions')} onPress={toggle} />} />
    </View>;
}
