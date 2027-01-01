import { useEffect, useState, type ComponentProps, type ReactNode } from 'react';
import {
    HappierSelectionActionBar, HappierText, Menu, usePluginTheme, useSurfaceContext, type HappierSelectionActionBarAction, type HappierSelectionActionBarHost,
} from '@happier-dev/plugin-ui';
import { useDocumentPreviewCopy } from '../copy.js';
import { OfficeGlyph, useNarrowOfficePage } from './officeUi.js';

const placeTestID = 'office-selection-place';
const statusTestID = 'office-selection-status';

/** The bar's words lead; what stands beside them as a sign is quieter. */
const glyphColor = 'var(--o-quiet)';

const host: HappierSelectionActionBarHost = {
    // The place is said quietly beside what can be done with it.
    Text: ({ children, style: { fontWeight, ...style }, ...props }) => props.testID === placeTestID
        ? <HappierText {...props} style={{ fontSize: style.fontSize, lineHeight: style.lineHeight }} variant="meta" tone="secondary">{children}</HappierText>
        // Why something can't be done is a sentence, and a phone shows all of it.
        : <HappierText {...props} {...props.testID === statusTestID ? { numberOfLines: undefined, style: { ...style, flexShrink: 1 } } : { style }} variant="meta"
        emphasis={fontWeight === '600' ? 'semiBold' : fontWeight === '500' ? 'medium' : 'regular'}>{children}</HappierText>,
    renderGlyph: (glyph, _color, size) => glyph === 'dismiss' ? <OfficeGlyph name="close" color={glyphColor} size={size} />
        : glyph === 'more' ? <OfficeGlyph name="more" color={glyphColor} size={size} /> : null,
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
export function OfficeSelectionBar({ place, actions = [], status, adding, onAdd, onCopy, onDismiss, children }: Readonly<{
    /** The place in words; null while nothing is selected. */
    place: string | null;
    actions?: readonly HappierSelectionActionBarAction[];
    status?: string | null;
    adding: boolean;
    /** Left out for a part that can only be viewed; `status` says why. */
    onAdd?: () => void;
    onCopy?: () => void;
    onDismiss(): void;
    /** What one of its actions opened, beside the bar. */
    children?: ReactNode;
}>) {
    const copy = useDocumentPreviewCopy();
    const { colors } = usePluginTheme();
    const { colorScheme } = useSurfaceContext();
    const narrow = useNarrowOfficePage();
    // The bar at the place has no ✕: pressing elsewhere or Escape ends the selection. On a phone the ✕ stands under the thumb.
    const leaving = place !== null && !narrow;
    useEffect(() => {
        if (!leaving) return;
        const leave = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) onDismiss(); };
        window.addEventListener('keydown', leave);
        return () => window.removeEventListener('keydown', leave);
    }, [leaving, onDismiss]);
    const copies: readonly HappierSelectionActionBarAction[] = onCopy ? [{
        id: 'copy', label: copy('officePage.copy'), presentation: 'glyph', testID: 'office-copy',
        renderIcon: (color, size) => <OfficeGlyph name="copy" color={color} size={size} />, onPress: onCopy,
    }] : [];
    const adds: readonly HappierSelectionActionBarAction[] = onAdd ? [{
        id: 'add', label: copy('officePage.addToMessage'), emphasis: narrow ? 'primary' : 'secondary', busy: adding, testID: 'office-add-to-message',
        renderIcon: (color, size) => narrow ? null : <OfficeGlyph name="message" color={color} size={size} />, onPress: onAdd,
    }] : [];
    // A phone's bar is as wide as the page. It has no room for the place and a word about it; the frame in the file still shows the place.
    const said = narrow && status ? status : null;
    const shownActions = narrow ? [...actions.length > 0 ? actions : copies, ...adds] : [...adds, ...actions, ...copies];
    // Two presses with words don't fit beside the place on a phone: they share the line under it.
    const stacked = narrow && shownActions.filter(action => action.presentation !== 'glyph').length > 1;
    return <div className="office-selection-seat" data-shown={place !== null || undefined} data-wide={narrow || undefined}>
        <HappierSelectionActionBar testID="office-selection-bar" visible={place !== null} label={said ?? place ?? ''} labelTestID={said ? statusTestID : narrow ? undefined : placeTestID}
            status={said ? null : status} statusTestID={statusTestID} host={host} accessibilityLabel={copy('officePage.selection')}
            colors={{ foreground: colors.text, background: colorScheme === 'dark' ? colors.elevatedSurface : colors.surface, primary: { background: colors.text, foreground: colors.canvas } }}
            // A phone's bar has room for one small verb beside the main one, and none for a line between them and the place.
            divided={!narrow} stacked={stacked || (narrow && !said && 'if-needed')}
            actions={shownActions.map(action => ({ ...action, renderIcon: (_color, size) => action.renderIcon(glyphColor, size) }))}
            dismiss={narrow ? { label: copy('officePage.clearSelection'), onPress: onDismiss } : undefined} />
        {children}
    </div>;
}
