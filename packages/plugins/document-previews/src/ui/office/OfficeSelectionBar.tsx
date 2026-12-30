import { useState, type ComponentProps } from 'react';
import { Menu, usePluginTheme } from '@happier-dev/plugin-ui';
import {
    HappierSelectionActionBar, HappierText, type HappierSelectionActionBarAction, type HappierSelectionActionBarHost,
} from '@happier-dev/plugin-ui/presentation';
import { useDocumentPreviewCopy } from '../copy.js';
import { OfficeGlyph, useNarrowOfficePage } from './officeUi.js';

const host: HappierSelectionActionBarHost = {
    Text: ({ children, style: { fontWeight, ...style }, ...props }) => <HappierText {...props} style={style} variant="meta"
        emphasis={fontWeight === '600' ? 'semiBold' : fontWeight === '500' ? 'medium' : 'regular'}>{children}</HappierText>,
    renderGlyph: (glyph, color, size) => glyph === 'dismiss' ? <OfficeGlyph name="close" color={color} size={size} />
        : glyph === 'more' ? <OfficeGlyph name="more" color={color} size={size} /> : null,
    OverflowMenu: OfficeOverflowMenu,
};

function OfficeOverflowMenu({ items, onSelect, accessibilityLabel }:
    ComponentProps<HappierSelectionActionBarHost['OverflowMenu']>) {
    const [open, setOpen] = useState(false);
    return <Menu open={open} onOpenChange={setOpen} trigger="⋯" triggerAccessibilityLabel={accessibilityLabel}
        items={items.map(({ id, label, disabled }) => ({ id, label, disabled }))}
        onSelect={id => {
            setOpen(false);
            onSelect(id);
        }} />;
}

/** The shared selection bar, naming the place. `actions` holds what a format adds beside Add to message (Type, Another picture). */
export function OfficeSelectionBar({ place, actions = [], status, adding, onAdd, onDismiss }: Readonly<{
    /** The place in words; null while nothing is selected. */
    place: string | null;
    actions?: readonly HappierSelectionActionBarAction[];
    status?: string | null;
    adding: boolean;
    /** Left out for a part that can only be viewed; `status` says why. */
    onAdd?: () => void;
    onDismiss(): void;
}>) {
    const copy = useDocumentPreviewCopy();
    const { colors } = usePluginTheme();
    const narrow = useNarrowOfficePage();
    return <div className="office-selection-seat">
        <HappierSelectionActionBar testID="office-selection-bar" visible={place !== null} label={place ?? ''} status={status}
            statusTestID="office-selection-status"
            shape={narrow ? 'capsule' : 'pill'} host={host} accessibilityLabel={copy('officePage.selection')}
            colors={{ foreground: colors.text, background: colors.elevatedSurface, primary: { background: colors.text, foreground: colors.canvas } }}
            actions={[...actions, ...(onAdd ? [{
                id: 'add', label: copy('officePage.addToMessage'), emphasis: 'primary', busy: adding, testID: 'office-add-to-message',
                renderIcon: (color, size) => <OfficeGlyph name="message" color={color} size={size} />, onPress: onAdd,
            }] satisfies HappierSelectionActionBarAction[] : [])]}
            dismiss={{ label: copy('officePage.clearSelection'), onPress: onDismiss }} />
    </div>;
}
