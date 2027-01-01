import * as React from 'react';
import { View } from 'react-native';
import type { PluginUiActionControlPresentationV1, PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';
import { useUnistyles } from 'react-native-unistyles';
import { RoundButton, RoundButtonSizeScope, type RoundButtonDisplay } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { SelectableRow } from '@/components/ui/lists/SelectableRow';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { PageHeaderMenuRowsContext } from '@/components/ui/layout/pageHeaderMenuRows';
import { HappierTextActionEdgeContext } from '@happier-dev/plugin-ui/presentation';
import { readActionControlKeyboardCommandId } from '@/keyboard/commands';
import { usePluginSurfaceFocusEligibilitySignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useKeyboardShortcutHandlers } from '@/keyboard/KeyboardShortcutProvider';
import { resolvePluginUiIconName } from './iconToken/resolvePluginUiIconToken';
import {
    readPluginActionControlPlacement,
    type MountedPluginActionControl,
    type PluginSurfaceActionControls,
} from './pluginSurfaceActionControls';
import { mountedPluginUiSections } from '@/sync/domains/plugins/ui/projectionSections';
import { PluginSurfaceProjectionDemand } from './PluginSurfaceProjectionDemand';

const DISPLAY = { primary: 'default', secondary: 'secondary', plain: 'plain', destructive: 'destructive' } as const satisfies Record<string, RoundButtonDisplay>;

/** The one physical host button for a registered control, in the slot or at its declaration. */
function PluginActionControlButton({ controls, id, contributedPluginId, contributedActionId, presentation, busy, reviewedInput, size = 'normal' }: Readonly<{
    controls: PluginSurfaceActionControls;
    /** Absent until the host admits the registration: the button holds its place but does nothing. */
    id: string | undefined;
    contributedPluginId?: string;
    contributedActionId?: string;
    presentation: PluginUiActionControlPresentationV1;
    busy: boolean;
    reviewedInput?: PluginUiJsonValueV1;
    size?: 'normal' | 'small' | 'sheet';
}>) {
    const { theme } = useUnistyles();
    const testID = id === undefined ? {} : { testID: `plugin-surface-action-control:${id}` };
    const disabled = busy || presentation.disabled === true;
    const onPress = (): 'pass' | undefined => {
        if (id === undefined || disabled) return 'pass';
        void controls.press(id, reviewedInput);
    };
    // The mount owns the binding. Temporary pressability changes must not publish
    // new keyboard labels or editor bindings throughout the app.
    const shortcutCommandId = contributedActionId === undefined ? undefined : readActionControlKeyboardCommandId(contributedActionId);
    const focusEligibility = usePluginSurfaceFocusEligibilitySignal();
    useKeyboardShortcutHandlers(shortcutCommandId === undefined || id === undefined ? {} : { [shortcutCommandId]: onPress }, focusEligibility);
    const menuRow = React.useContext(PageHeaderMenuRowsContext);
    // On a section's text edge a plain button's words stand on that edge, as the plugin Button's do.
    const onTextEdge = React.useContext(HappierTextActionEdgeContext) !== null;
    const variant = presentation.variant ?? 'secondary';
    // A described control is a row (glyph, title over its line, the disclosure when it leads somewhere): the list
    // row's own anatomy, so it reads like every other row that opens something.
    // The host's button for an author's Action.Control stands at the plugin Button's own default size (`normal`, the page
    // control height), so it lines up with the author's Buttons and segmented controls beside it (DBW 02:57Z, Run); the author's size
    // reaches it where it is drawn in place.
    return <>
        {/* Targeted mounts can render this control before its callee's Action slice has been read. */}
        {controls.projectionScope && contributedPluginId
            ? <PluginSurfaceProjectionDemand pluginId={contributedPluginId} accountScope={controls.projectionScope}
                sections={mountedPluginUiSections(contributedPluginId)} /> : null}
        {menuRow
            ? <SelectableRow presentation="menu" variant="slim" title={presentation.title} subtitle={presentation.description}
                accessibilityLabel={presentation.accessibilityLabel}
                destructive={variant === 'destructive'}
                disabled={disabled}
                right={busy ? <ActivitySpinner size="small" color={theme.colors.text.secondary} /> : undefined}
                {...testID}
                onPress={onPress} />
            : presentation.description !== undefined
            ? <Item title={presentation.title} subtitle={presentation.description} subtitleLines={0}
                accessibilityLabel={presentation.accessibilityLabel}
                icon={presentation.icon ? <Icon name={resolvePluginUiIconName(presentation.icon)} color={theme.colors.text.secondary} /> : undefined}
                showChevron={presentation.disclosure === true}
                disabled={disabled}
                loading={busy}
                {...testID}
                onPress={onPress} />
            // `inline`: one label across primary and secondary, the same the author's own Buttons beside it draw.
            : <RoundButtonSizeScope size={size} presentation="inline"><RoundButton title={presentation.title}
                accessibilityLabel={presentation.accessibilityLabel}
                display={variant === 'plain' && onTextEdge ? 'inverted' : DISPLAY[variant]}
                leading={presentation.icon
                    ? <Icon name={resolvePluginUiIconName(presentation.icon)} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                    : undefined}
                disabled={disabled}
                loading={busy}
                {...testID}
                onPress={onPress} /></RoundButtonSizeScope>}
    </>;
}

/** The mount's slot, outside the author tree/frame: controls no author-tree placement draws (framed carriers). */
export function MountedPluginActionControls({ controls }: Readonly<{ controls: PluginSurfaceActionControls }>) {
    const snapshot = React.useSyncExternalStore(controls.subscribe, controls.getSlotSnapshot, controls.getSlotSnapshot);
    if (snapshot.length === 0) return null;
    // A press at the surface's end, its own width: never a bar across the pane.
    return <View style={BAND_STYLE}>{snapshot.map(control => <View key={control.id}>
        <PluginActionControlButton controls={controls} id={control.id} contributedPluginId={control.contributedPluginId} contributedActionId={control.contributedActionId} presentation={control.presentation} busy={control.busy} />
    </View>)}</View>;
}

const NO_CONTROL: MountedPluginActionControl | undefined = undefined;

/**
 * A same-realm `Action.Control` drawn where its author declared it, so it stays inside the presentation
 * (dialog, sheet, pane) that hosts it, in that presentation's focus order. Press authority is unchanged:
 * only this host button reaches `press`.
 */
export function PluginInlineActionControl({ controls, control, presentation, reviewedInput, size }: Readonly<{
    controls: PluginSurfaceActionControls;
    control: object | null;
    presentation: PluginUiActionControlPresentationV1;
    reviewedInput?: PluginUiJsonValueV1;
    size?: 'normal' | 'small' | 'sheet';
}>) {
    const id = control === null ? undefined : readPluginActionControlPlacement(control);
    React.useLayoutEffect(() => id === undefined ? undefined : controls.placeInline(id), [controls, id]);
    const view = React.useSyncExternalStore(controls.subscribe,
        () => id === undefined ? NO_CONTROL : controls.getSnapshot().find(entry => entry.id === id),
        () => id === undefined ? NO_CONTROL : controls.getSnapshot().find(entry => entry.id === id));
    // A bound control the mount no longer offers (Actions unavailable, released) draws nothing, as in the slot.
    if (id !== undefined && view === undefined) return null;
    return <PluginActionControlButton controls={controls} id={view?.id} contributedPluginId={view?.contributedPluginId} contributedActionId={view?.contributedActionId}
        presentation={view?.presentation ?? presentation} busy={view?.busy ?? false} reviewedInput={reviewedInput} size={size} />;
}

// Inset like the page's content, so the press is never cut by the pane's edge or corner.
const BAND_STYLE = { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12 } as const;
