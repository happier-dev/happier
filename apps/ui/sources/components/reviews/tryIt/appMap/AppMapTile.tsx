import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable, type HappierPressableStyleState } from '@happier-dev/plugin-ui/presentation';

import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { Text, TextInput } from '@/components/ui/text/Text';
import { t } from '@/text';

import { AppMapPicture, type AppMapItem } from './AppMapPicture';

/** A mouse that only trembled is a press. */
const DRAG_FROM_PX = 5;

export type AppMapTileActions = Readonly<{
    startRename: (name: string) => void;
    rename: (name: string, title: string | null) => void;
    startJoin: (name: string) => void;
    join: (from: string, into: string) => void;
    separate: (name: string) => void;
    openPicture: (name: string) => void;
    /** Absent where every page is already in the project: there is nothing to leave out. */
    takeOut?: (name: string) => void;
}>;
/** Moving a picture onto another one, with a mouse. */
export type AppMapDrag = Readonly<{ at: (x: number, y: number, except: string) => string | null; over: (name: string | null) => void }>;

/** The feature's name; pressed, it is a field on the same spot. Enter keeps what was typed, Escape what was there. */
export const AppMapName = React.memo(function AppMapName(props: Readonly<{ name: string; title: string; editing: boolean; actions: Pick<AppMapTileActions, 'startRename' | 'rename'> }>) {
    const { actions, editing, name, title } = props;
    const { theme } = useUnistyles();
    const [value, setValue] = React.useState(title);
    const settled = React.useRef(false);
    const button = React.useRef<{ focus?: () => void } | null>(null);
    const returns = React.useRef(false);
    React.useEffect(() => {
        if (editing) { settled.current = false; setValue(title); return; }
        if (returns.current) { returns.current = false; button.current?.focus?.(); }
        // Only opening the field takes the name into it.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [editing]);
    const settle = (next: string | null, byKey: boolean) => {
        if (settled.current) return;
        settled.current = true;
        returns.current = byKey;
        actions.rename(name, next);
    };
    if (editing) return <TextInput testID={`app-map:name-field:${name}`} accessibilityLabel={t('appMap.name')} variant="label" autoFocus selectTextOnFocus value={value} onChangeText={setValue}
        onSubmitEditing={() => settle(value, true)} onBlur={() => settle(value, false)}
        onKeyPress={event => { if (event.nativeEvent.key === 'Escape') { event.stopPropagation(); settle(null, true); } }} style={styles.field} />;
    return <HappierPressable testID={`app-map:name:${name}`} accessibilityLabel={t('appMap.renameThis', { title })} controlRef={node => { button.current = node; }}
        onPress={() => actions.startRename(name)} hitReach={{ top: 4 }}
        style={({ focused, hovered }: HappierPressableStyleState) => [styles.nameButton, hovered ? styles.nameHovered : null, focusRingStyle({ focused, color: theme.colors.border.focus })]}>
        <Text variant="label" emphasis="medium" style={styles.ink}>{title}</Text>
    </HappierPressable>;
});

/** One found feature, to correct: its picture, its name, and what else can be done with it. */
export const AppMapTile = React.memo(function AppMapTile(props: Readonly<{
    item: AppMapItem;
    phone: boolean;
    /** Half a phone's width: the words without a picture stay small, below the button. */
    half: boolean;
    /** There is a picture here to choose, or to leave out. */
    hasPictures: boolean;
    editing: boolean;
    /** The feature that looks for the one it belongs to. */
    joining: string | null;
    target: boolean;
    actions: AppMapTileActions;
    drag: AppMapDrag;
    pictureRef: (node: View | null) => void;
}>) {
    const { actions, drag, hasPictures, item, joining, phone } = props;
    const { name, title } = item.page;
    const { theme } = useUnistyles();
    const [menuOpen, setMenuOpen] = React.useState(false);
    const [hovered, setHovered] = React.useState(false);
    const [dragged, setDragged] = React.useState(false);
    const node = React.useRef<View | null>(null);
    const moved = React.useRef(false);
    const release = React.useRef<(() => void) | null>(null);
    React.useEffect(() => () => release.current?.(), []);
    const chosen = joining === name;
    const offered = joining !== null && !chosen;
    const items = React.useMemo((): DropdownMenuItem[] => [
        { id: 'rename', title: t('appMap.rename'), icon: <Icon name="pencil-simple" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />, testID: 'app-map:menu:rename' },
        item.joined ? { id: 'separate', title: t('appMap.separate'), icon: <Icon name="arrow-counter-clockwise" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />, testID: 'app-map:menu:separate' }
            : { id: 'join', title: t('appMap.joinWithAnother'), icon: <Icon name="stack" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />, testID: 'app-map:menu:join' },
        ...(hasPictures ? [{ id: 'picture', title: t(item.picture ? 'appMap.changePicture' : 'appMap.choosePicture'), icon: <Icon name="image" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />, testID: 'app-map:menu:picture' }] : []),
        ...(actions.takeOut ? [{ id: 'out', title: t('appMap.takeOut'), icon: <Icon name="trash" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />, testID: 'app-map:menu:out' }] : []),
    ], [actions.takeOut, hasPictures, item.joined, item.picture, theme]);
    const select = (id: string) => {
        if (id === 'rename') actions.startRename(name);
        else if (id === 'join') actions.startJoin(name);
        else if (id === 'separate') actions.separate(name);
        else if (id === 'picture') actions.openPicture(name);
        else actions.takeOut?.(name);
    };
    const press = () => {
        if (moved.current) { moved.current = false; return; }
        if (offered) actions.join(joining, name);
        else if (joining === null) (hasPictures ? actions.openPicture : actions.startRename)(name);
    };
    // With a mouse one picture is laid on another. A finger scrolls here, and it and the keyboard have the menu.
    const onPointerDown = (event: { nativeEvent: PointerEvent }) => {
        const { button, clientX, clientY, pointerType } = event.nativeEvent;
        const element = node.current as unknown as HTMLElement | null;
        if (pointerType !== 'mouse' || button !== 0 || joining !== null || !element) return;
        moved.current = false;
        let over: string | null = null;
        const move = (next: PointerEvent) => {
            const dx = next.clientX - clientX;
            const dy = next.clientY - clientY;
            if (!moved.current && Math.hypot(dx, dy) < DRAG_FROM_PX) return;
            if (!moved.current) { moved.current = true; setDragged(true); }
            element.style.transform = `translate(${dx}px, ${dy}px)`;
            over = drag.at(next.clientX, next.clientY, name);
            drag.over(over);
        };
        const end = () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', cancel);
            element.style.transform = '';
            release.current = null;
            setDragged(false);
            drag.over(null);
        };
        const up = () => {
            const into = over;
            end();
            if (moved.current) setTimeout(() => { moved.current = false; }, 0);
            if (moved.current && into) actions.join(name, into);
        };
        const cancel = () => { end(); moved.current = false; };
        release.current = end;
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', cancel);
    };
    const showsMore = joining === null && !dragged;
    return <View testID={`app-map:tile:${name}`} style={dragged ? styles.dragged : undefined}
        {...(Platform.OS === 'web' ? { onPointerEnter: () => setHovered(true), onPointerLeave: () => setHovered(false) } : {})}>
        <View ref={value => { node.current = value; }} {...(Platform.OS === 'web' ? { onPointerDown } as object : {})}>
            {item.joined ? <View style={styles.behind} testID={`app-map:joined:${name}`} /> : null}
            <View ref={props.pictureRef}>
                <HappierPressable testID={`app-map:picture-button:${name}`} onPress={press} disabled={chosen}
                    accessibilityLabel={t(offered ? 'appMap.joinWith' : hasPictures ? 'appMap.pictureOf' : 'appMap.renameThis', { title })}
                    style={({ focused, pressed }: HappierPressableStyleState) => [styles.picture, pressed ? styles.pressed : null, offered ? styles.offered : null,
                        props.target ? styles.target : null, dragged ? styles.lifted : null, focusRingStyle({ focused, color: theme.colors.border.focus })]}>
                    <AppMapPicture source={item.picture} still={item.still} words={item.page.worksWhen} size={props.half ? 'phoneTile' : 'tile'} testID={`app-map:picture:${name}`} />
                    {props.target ? <View style={styles.join}><Text variant="lead" emphasis="semiBold" style={styles.joinWord}>{t('appMap.join')}</Text></View> : null}
                </HappierPressable>
            </View>
            {showsMore ? <View style={styles.more}>
                <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen} items={items} onSelect={select} matchTriggerWidth={false} placement="bottom" popoverAccessibilityLabel={title}
                    popoverPhonePresentation="sheet"
                    trigger={({ toggle }) => <HappierPressable testID={`app-map:more:${name}`} accessibilityLabel={t('appMap.change', { title })} hasPopup="menu" expanded={menuOpen} onPress={toggle}
                        style={({ focused }: HappierPressableStyleState) => [styles.moreButton, phone || hovered || focused || menuOpen ? null : styles.quiet, focusRingStyle({ focused, color: theme.colors.border.focus })]}>
                        <Icon name="dots-three" size={ICON_SIZE.sm} color={theme.colors.overlay.stageImmersive} />
                    </HappierPressable>} />
            </View> : null}
        </View>
        <AppMapName name={name} title={title} editing={props.editing} actions={actions} />
    </View>;
});

const styles = StyleSheet.create(theme => ({
    picture: { borderRadius: 12, ...(Platform.OS === 'web' ? { cursor: 'pointer', touchAction: 'pan-y', userSelect: 'none' } as object : {}) },
    pressed: { ...({ transform: [{ scale: 0.985 }] } as object) },
    lifted: { boxShadow: theme.colors.shadowLevels[4].boxShadow },
    dragged: { zIndex: 9, pointerEvents: 'none' },
    offered: { boxShadow: `0 0 0 2px ${theme.colors.surface.base}, 0 0 0 4px ${theme.colors.text.secondary}` },
    target: { boxShadow: `0 0 0 3px ${theme.colors.surface.base}, 0 0 0 6px ${theme.colors.text.primary}` },
    join: { ...StyleSheet.absoluteFillObject, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.overlay.scrim },
    joinWord: { color: theme.colors.overlay.mediaPaper },
    behind: { position: 'absolute', left: 14, right: 14, top: -6, height: 20, borderRadius: 10, backgroundColor: theme.colors.surface.base, borderWidth: StyleSheet.hairlineWidth, borderColor: theme.colors.border.strong },
    more: { position: 'absolute', right: 8, top: 8, zIndex: 3 },
    moreButton: { width: 30, height: 30, borderRadius: 9, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.overlay.mediaPaper, boxShadow: theme.colors.shadowLevels[2].boxShadow },
    quiet: { opacity: 0 },
    nameButton: { alignSelf: 'flex-start', marginTop: 9, borderRadius: 5, ...(Platform.OS === 'web' ? { cursor: 'text' } as object : {}) },
    nameHovered: { boxShadow: `0 1px 0 ${theme.colors.border.strong}` },
    ink: { color: theme.colors.text.primary },
    field: { marginTop: 9, padding: 0, borderRadius: 5, color: theme.colors.text.primary, backgroundColor: theme.colors.surface.selected, boxShadow: `0 0 0 5px ${theme.colors.surface.selected}`, ...(Platform.OS === 'web' ? { outlineStyle: 'none' } as object : {}) },
}));
