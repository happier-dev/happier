import * as React from 'react';
import {
    Platform,
    View,
    type StyleProp,
    type TextStyle,
} from 'react-native';
import Animated, {
    FadeIn,
    LinearTransition,
    ReduceMotion,
    useAnimatedStyle,
    useSharedValue,
    withTiming,
    type SharedValue,
} from 'react-native-reanimated';
import { useUnistyles } from 'react-native-unistyles';
import { HappierPressable, HappierSkeletonBlock, isHappierFocusVisible, type HappierPressableProps } from '@happier-dev/plugin-ui/presentation';

import { Icon } from '@/components/ui/icons/Icon';
import { Tooltip } from '@/components/ui/overlays/Tooltip';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { reanimatedMotionTokens } from '@/components/ui/motion/reanimatedMotionTokens';
import { Text } from '@/components/ui/text/Text';
import {
    WEB_START_ELLIPSIS_CONTAINER_TEXT_STYLE,
    WEB_START_ELLIPSIS_CONTENT_TEXT_STYLE,
} from '@/components/ui/text/webStartEllipsisTextStyles';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { t } from '@/text';
import { formatPathRelativeToHome, readSessionPathName } from '@/utils/sessions/formatPathRelativeToHome';
import { useAgentInputChipRowReach } from './agentInputChipRowReach';
import { useRowActionHoverHost } from '@/components/sessions/transcript/messageActions/rowActionRevealHost';
import { useHoverCapablePrimaryPointer } from '@/utils/platform/webMobileHeuristics';

import {
    AGENT_INPUT_CHIP_ICON_SIZE_PX,
    AGENT_INPUT_CHIP_ICON_STYLE,
    AGENT_INPUT_CHIP_OPTION_ICON_SIZE_PX,
    AGENT_INPUT_CHIP_REMOVE_TARGET_WIDTH_PX,
    AGENT_INPUT_FOLDER_CHIP_RESOLVING_SIZE,
} from './agentInputChipIconMetrics';
import { AGENT_INPUT_ACTION_CHIP_STYLE } from '../components/agentInputChromeStyles';
import { AgentInputChipViewportWidth } from '../layout/AgentInputScrollableChipRow';

/**
 * Where the new session lives, as the one folder chip shows it:
 * a folder; no folder (the machine keeps a private one); a resolving or failed folder read; and the
 * machine unavailable, which keeps showing the current value but cannot be changed.
 */
type ProjectFolderChipLabel = Readonly<{ kind: 'project_folder'; path?: string }>;

export type AgentInputFolderChipState =
    | ProjectFolderChipLabel
    | Readonly<{ kind: 'code'; repository: string }>
    | Readonly<{ kind: 'environment'; id: string | null }>
    /** With a `name` the chip shows that, and its path on hover or hold. `copied`: the start brings a copy of it along. */
    | Readonly<{ kind: 'folder'; path: string; name?: string; copied?: true }>
    | Readonly<{ kind: 'none' }>
    | Readonly<{ kind: 'resolving'; lastKnownPath: string | null }>
    | Readonly<{ kind: 'failed'; reason: string }>
    | Readonly<{ kind: 'launch_preparable' }>
    /** No Machine chosen yet: the folder waits for one, in place, so nothing jumps when it arrives. */
    | Readonly<{ kind: 'machine_required' }>
    | Readonly<{
        kind: 'machine_unavailable';
        label: ProjectFolderChipLabel | Readonly<{ kind: 'folder'; path: string; name?: string; copied?: true }> | Readonly<{ kind: 'none' }>;
        /** The machine's own unavailable reason, read to assistive tech as the hint. */
        reason: string;
    }>;

/**
 * The one resolution of the chip's state from the composer's inputs: an explicit state wins;
 * otherwise `currentPath` is shorthand for a folder, and no path yet means the folder is resolving.
 */
export function resolveAgentInputFolderChipState(
    currentPath: string | null | undefined,
    explicit: AgentInputFolderChipState | undefined,
): AgentInputFolderChipState {
    if (explicit) return explicit;
    const path = typeof currentPath === 'string' ? currentPath.trim() : '';
    return path ? { kind: 'folder', path } : { kind: 'resolving', lastKnownPath: null };
}

/** A static style the shared pressable accepts (its portable style, not a style callback). */
type ChipPressableStyle = Exclude<HappierPressableProps['style'], (state: never) => unknown>;

export type AgentInputFolderChipProps = Readonly<{
    anchorRef?: React.RefObject<View | null>;
    state: AgentInputFolderChipState;
    tint: string;
    chipStyle: (pressed: boolean) => ChipPressableStyle;
    textStyle: StyleProp<TextStyle>;
    /** Opens the folder choices (popover or pushed picker). */
    onPress: () => void;
    /** Present when the folder can be removed from here; one handler for ×, Delete and the a11y action. */
    onRemove?: () => void;
    /**
     * `shrink` lets a long folder truncate from the start inside a single row; `wrap` keeps the chip whole
     * and lets its row wrap it (the secondary control row).
     */
    layout?: 'shrink' | 'wrap';
}>;

const SHRINK_STYLE = { flexShrink: 1, minWidth: 0 } as const;
const WRAP_STYLE = { flexShrink: 0, minWidth: 0 } as const;
const ROW_STYLE = { flexDirection: 'row', alignItems: 'center' } as const;
const REMOVE_KEYS = new Set(['Delete', 'Backspace']);

/** The chip's pressable host, handed out by the shared pressable for focus and popover anchoring. */
type ChipControl = Parameters<NonNullable<HappierPressableProps['controlRef']>>[0];

export function formatProjectFolderChipLabel(state: ProjectFolderChipLabel): string {
    const label = t('newSession.folder.containerProjectFolder');
    return state.path ? `${label} · ${state.path}` : label;
}

/** A copied folder by its name: the computer beside it is another one, where its path says nothing. */
export function formatCopiedFolderChipLabel(path: string): string {
    return t('machineDetailPage.projectFiles.copies', { folder: readSessionPathName(path) ?? path });
}

function resolveChipAccessibilityLabel(state: AgentInputFolderChipState): string {
    switch (state.kind) {
        case 'code':
            return `${t('projects.pages.code')}: ${state.repository}`;
        case 'environment':
            return state.id ? `${t('newSession.cloudWhere.environment')} · ${state.id}` : t('newSession.cloudWhere.environment');
        case 'folder':
            if (state.copied) return t('newSession.folder.a11y.folder', { path: t('machineDetailPage.projectFiles.copies', { folder: state.path }) });
            return t('newSession.folder.a11y.folder', { path: formatPathRelativeToHome(state.path, undefined, {
                homeLabel: t('workspacePresentation.homeFolder'),
            }) });
        case 'none':
            return t('newSession.folder.a11y.none');
        case 'resolving':
            return t('newSession.folder.a11y.loading');
        case 'failed':
            return state.reason;
        case 'launch_preparable':
            return t('newSession.folder.workspaceOnStart');
        case 'machine_required':
            return t('newSession.folder.chooseMachineFirst');
        case 'project_folder':
            return t('newSession.folder.a11y.folder', { path: formatProjectFolderChipLabel(state) });
        case 'machine_unavailable':
            if (state.label.kind === 'project_folder' || state.label.kind === 'folder' && state.label.copied) return resolveChipAccessibilityLabel(state.label);
            return state.label.kind === 'folder'
                ? t('newSession.folder.a11y.folder', { path: formatPathRelativeToHome(state.label.path, undefined, {
                    homeLabel: t('workspacePresentation.homeFolder'),
                }) })
                : t('newSession.folder.a11y.none');
    }
}

/**
 * The one folder chip of the new-session composer (both the action row and the secondary
 * path row render it). The chip opens the folder choices; × is a sibling pressable, never
 * nested, so pressing it can never open the picker. × lies over the folder glyph, taking no room in the
 * row, so the next chip sits right after the name and showing × moves nothing (owner 2026-11-05). It never
 * covers the name: a path's tail is what tells two folders apart.
 */
export const AgentInputFolderChip = React.memo(function AgentInputFolderChip(props: AgentInputFolderChipProps): React.ReactElement {
    const { theme } = useUnistyles();
    const railReach = useAgentInputChipRowReach();
    const maxWidth = React.useContext(AgentInputChipViewportWidth) ?? '100%';
    const reducedMotion = useReducedMotionPreference();
    const { state, onRemove } = props;
    const removable = (state.kind === 'folder' || state.kind === 'project_folder') && typeof onRemove === 'function';
    const disabled = state.kind === 'machine_unavailable' || state.kind === 'machine_required';
    // One hover region spans the chip and ×, so moving onto × never hides it.
    const hoverRegion = useRowActionHoverHost();
    const [chipFocusVisible, setChipFocusVisible] = React.useState(false);
    const [removeFocusVisible, setRemoveFocusVisible] = React.useState(false);
    // Plan 03 §4.1: keyboard focus exposes × independently of the primary pointer. Without
    // hover or keyboard focus, touch keeps the natural chip width and uses the picker to remove.
    const hoverCapablePrimaryPointer = useHoverCapablePrimaryPointer();
    const offersRemove = removable && (hoverCapablePrimaryPointer || chipFocusVisible || removeFocusVisible);
    const openRef = React.useRef<ChipControl>(null);
    const focusAfterRemoveRef = React.useRef(false);
    const showRemove = offersRemove && (hoverRegion.isHovered || chipFocusVisible || removeFocusVisible);
    const removeShown = useSharedValue(showRemove ? 1 : 0);
    React.useEffect(() => {
        // Enter at the fast step, exit quicker: attention is moving on.
        removeShown.value = withTiming(showRemove ? 1 : 0, {
            duration: showRemove ? reanimatedMotionTokens.durationMs.fast : reanimatedMotionTokens.durationMs.press,
            easing: reanimatedMotionTokens.easing.standard,
        });
    }, [showRemove, removeShown]);
    // The folder gives its place to ×, so the two glyphs never sit on top of each other.
    const folderGlyphStyle = useAnimatedStyle(() => ({ opacity: 1 - removeShown.value }), [removeShown]);

    const setOpenRef = React.useCallback((node: ChipControl) => {
        openRef.current = node;
        if (props.anchorRef) (props.anchorRef as React.MutableRefObject<View | null>).current = node as unknown as View | null;
    }, [props.anchorRef]);

    const remove = React.useCallback(() => {
        if (!removable) return;
        // × disappears with the folder; keep focus on the same chip, now "Add folder".
        focusAfterRemoveRef.current = true;
        onRemove?.();
    }, [onRemove, removable]);

    React.useEffect(() => {
        if (!focusAfterRemoveRef.current || state.kind !== 'none') return;
        focusAfterRemoveRef.current = false;
        openRef.current?.focus?.();
    }, [state.kind]);

    // The shared pressable consumes a handled key (preventDefault) when this returns true.
    const handleKeyDown = React.useCallback((key: string) => {
        if (!removable || !REMOVE_KEYS.has(key)) return false;
        remove();
        return true;
    }, [remove, removable]);
    // × is shown (and enabled) while the chip or × holds keyboard focus. Losing focus settles after
    // the focus move, so Tab from the chip lands on × (and Shift+Tab from × on the chip) instead of
    // on a × disabled in between, which dropped focus to <body>.
    const handleChipFocusChange = useSettledFocusVisible(setChipFocusVisible);
    const handleRemoveFocusChange = useSettledFocusVisible(setRemoveFocusVisible);

    const handleAccessibilityAction = React.useCallback((event: { nativeEvent: { actionName: string } }) => {
        if (event.nativeEvent.actionName === 'remove') remove();
    }, [remove]);
    const accessibilityActions = React.useMemo(
        () => removable ? [{ name: 'remove', label: t('newSession.folder.removeFolder') }] : undefined,
        [removable],
    );

    const layoutTransition = React.useMemo(() => (
        reducedMotion
            ? undefined
            : LinearTransition
                .duration(reanimatedMotionTokens.durationMs.base)
                .easing(reanimatedMotionTokens.layoutEasing.standard)
                .reduceMotion(ReduceMotion.Never)
    ), [reducedMotion]);
    const labelEntering = React.useMemo(() => (
        FadeIn.duration(reducedMotion ? reanimatedMotionTokens.durationMs.fast : reanimatedMotionTokens.durationMs.base)
            .reduceMotion(ReduceMotion.Never)
    ), [reducedMotion]);

    const labelState = state.kind === 'machine_unavailable' ? state.label : state;
    const folderName = labelState.kind !== 'folder' ? undefined
        : labelState.copied ? formatCopiedFolderChipLabel(labelState.path) : labelState.name;
    const isPathLabel = folderName === undefined && (labelState.kind === 'folder' || labelState.kind === 'resolving');
    const webStartEllipsis = Platform.OS === 'web' && isPathLabel;
    const foreground = disabled ? theme.colors.text.tertiary : props.tint;
    const glyph = labelState.kind === 'environment' ? 'cloud' : labelState.kind === 'code' ? 'git-branch' : labelState.kind === 'none' || labelState.kind === 'failed' ? 'folder-plus' : 'folder';
    const labelText = labelState.kind === 'environment' ? resolveChipAccessibilityLabel(labelState) : labelState.kind === 'project_folder' ? formatProjectFolderChipLabel(labelState) : labelState.kind === 'code' ? labelState.repository : labelState.kind === 'folder'
        ? formatPathRelativeToHome(labelState.path, undefined, { homeLabel: t('workspacePresentation.homeFolder') })
        : labelState.kind === 'none' || labelState.kind === 'failed'
            ? t('newSession.folder.addFolder')
            : labelState.kind === 'launch_preparable'
                ? t('newSession.folder.workspaceOnStart')
                : labelState.kind === 'machine_required'
                    ? t('newSession.folder.chooseMachineFirst')
                    : labelState.lastKnownPath === null ? null : formatPathRelativeToHome(labelState.lastKnownPath, undefined, {
                    homeLabel: t('workspacePresentation.homeFolder'),
                });

    const chip = (
        <HappierPressable
            controlRef={setOpenRef}
            testID="agent-input-path-chip"
            accessibilityLabel={resolveChipAccessibilityLabel(state)}
            accessibilityHint={state.kind === 'machine_unavailable' ? state.reason
                : state.kind === 'failed' ? t('newSession.folder.addFolder') : undefined}
            accessibilityActions={accessibilityActions}
            onAccessibilityAction={removable ? handleAccessibilityAction : undefined}
            disabled={disabled}
            onPress={props.onPress}
            onKeyDown={handleKeyDown}
            onFocusChange={handleChipFocusChange}
            hitReach={railReach}
            style={({ pressed, focused }) => [
                props.chipStyle(pressed),
                SHRINK_STYLE,
                focusRingStyle({ focused, color: theme.colors.border.focus }),
            ]}
        >
            <Animated.View key={labelState.kind} entering={labelEntering} style={[ROW_STYLE, SHRINK_STYLE, { gap: 6 }]}>
                <Animated.View style={folderGlyphStyle}>
                    <Icon name={glyph} size={AGENT_INPUT_CHIP_ICON_SIZE_PX} color={foreground} style={AGENT_INPUT_CHIP_ICON_STYLE} />
                </Animated.View>
                {/* The folder stays label-visible even in icon-only chip density. */}
                {labelText !== null ? (
                    <Text
                        numberOfLines={1}
                        ellipsizeMode={isPathLabel ? 'head' : labelState.kind === 'project_folder' || folderName !== undefined ? 'tail' : 'middle'}
                        style={[
                            props.textStyle,
                            SHRINK_STYLE,
                            disabled ? { color: foreground } : null,
                            webStartEllipsis ? WEB_START_ELLIPSIS_CONTAINER_TEXT_STYLE : null,
                        ]}
                    >
                        {webStartEllipsis ? <Text style={WEB_START_ELLIPSIS_CONTENT_TEXT_STYLE}>{labelText}</Text> : folderName ?? labelText}
                    </Text>
                ) : (
                    <View aria-hidden={true} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                        <HappierSkeletonBlock
                            color={theme.colors.surface.skeleton}
                            width={AGENT_INPUT_FOLDER_CHIP_RESOLVING_SIZE.width}
                            height={AGENT_INPUT_FOLDER_CHIP_RESOLVING_SIZE.height}
                            radius={AGENT_INPUT_FOLDER_CHIP_RESOLVING_SIZE.height / 2}
                            reducedMotion={reducedMotion}
                        />
                    </View>
                )}
            </Animated.View>
        </HappierPressable>
    );

    return (
        <Animated.View
            testID="agent-input-path-chip-region"
            layout={layoutTransition}
            style={[ROW_STYLE, props.layout === 'wrap' ? WRAP_STYLE : SHRINK_STYLE, { maxWidth }]}
            {...(offersRemove ? hoverRegion.hoverProps : {})}
        >
            {folderName === undefined ? chip : <Tooltip label={labelText ?? ''} focusable={false} style={SHRINK_STYLE}>{chip}</Tooltip>}
            {offersRemove ? (
                <FolderChipRemoveButton
                    visible={showRemove}
                    shown={removeShown}
                    tint={props.tint}
                    reducedMotion={reducedMotion}
                    onPress={remove}
                    onFocusChange={handleRemoveFocusChange}
                />
            ) : null}
        </Animated.View>
    );
});

function useSettledFocusVisible(setVisible: (visible: boolean) => void): (focused: boolean) => void {
    const blurTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    React.useEffect(() => () => {
        if (blurTimerRef.current !== null) clearTimeout(blurTimerRef.current);
    }, []);
    return React.useCallback((focused: boolean) => {
        if (blurTimerRef.current !== null) clearTimeout(blurTimerRef.current);
        blurTimerRef.current = null;
        if (focused) {
            setVisible(isHappierFocusVisible());
            return;
        }
        blurTimerRef.current = setTimeout(() => {
            blurTimerRef.current = null;
            setVisible(false);
        }, 0);
    }, [setVisible]);
}

const FolderChipRemoveButton = React.memo(function FolderChipRemoveButton(props: Readonly<{
    visible: boolean;
    shown: SharedValue<number>;
    tint: string;
    reducedMotion: boolean;
    onPress: () => void;
    onFocusChange: (focused: boolean) => void;
}>) {
    const { theme } = useUnistyles();
    const { shown } = props;
    const reducedMotion = props.reducedMotion;
    const glyphStyle = useAnimatedStyle(() => ({
        opacity: shown.value,
        transform: [{ scale: reducedMotion ? 1 : 0.7 + 0.3 * shown.value }],
    }), [reducedMotion]);

    const { onPress } = props;
    const handlePress = React.useCallback((event?: { stopPropagation?: () => void }) => {
        // A press on × is never a press on the chip.
        event?.stopPropagation?.();
        onPress();
    }, [onPress]);

    return (
        // Hidden × leaves the accessibility tree; the chip's "Remove folder" action stays the AT path.
        <View
            testID="agent-input-path-chip-remove-slot"
            // While hidden the glyph beneath is the chip's own: a press there opens the picker.
            pointerEvents={props.visible ? 'auto' : 'none'}
            style={REMOVE_SLOT_STYLE}
            accessibilityElementsHidden={!props.visible}
            importantForAccessibility={props.visible ? 'auto' : 'no-hide-descendants'}
            aria-hidden={props.visible ? undefined : true}
        >
            <HappierPressable
                testID="agent-input-path-chip-remove"
                accessibilityLabel={t('newSession.folder.removeFolder')}
                disabled={!props.visible}
                onPress={handlePress}
                onFocusChange={props.onFocusChange}
                style={({ focused }) => [REMOVE_TARGET_STYLE, focusRingStyle({ focused, color: theme.colors.border.focus })]}
            >
                {({ pressed, hovered }) => (
                    // Hover fill and the canonical press scale (down on press, back on release).
                    <View
                        style={[REMOVE_FILL_STYLE, {
                            backgroundColor: hovered && props.visible ? theme.colors.surface.pressedOverlay : 'transparent',
                            transform: [{ scale: pressed && !reducedMotion ? motionTokens.press.scale : 1 }],
                        }]}
                    >
                        <Animated.View style={glyphStyle}>
                            <Icon name="x" size={AGENT_INPUT_CHIP_OPTION_ICON_SIZE_PX} color={hovered ? theme.colors.text.primary : props.tint} />
                        </Animated.View>
                    </View>
                )}
            </HappierPressable>
        </View>
    );
});

// Centred on the folder glyph, over the chip: out of the row's flow, so it never takes room from a neighbour.
const REMOVE_SLOT_STYLE = {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: AGENT_INPUT_ACTION_CHIP_STYLE.paddingHorizontal + (AGENT_INPUT_CHIP_ICON_SIZE_PX - AGENT_INPUT_CHIP_REMOVE_TARGET_WIDTH_PX) / 2,
} as const;
const REMOVE_TARGET_STYLE = {
    width: AGENT_INPUT_CHIP_REMOVE_TARGET_WIDTH_PX,
    flex: 1,
    borderRadius: AGENT_INPUT_CHIP_REMOVE_TARGET_WIDTH_PX / 2,
} as const;
const REMOVE_FILL_STYLE = {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: AGENT_INPUT_CHIP_REMOVE_TARGET_WIDTH_PX / 2,
} as const;
