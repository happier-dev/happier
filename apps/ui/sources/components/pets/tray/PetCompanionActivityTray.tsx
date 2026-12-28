import * as React from 'react';
import {
    I18nManager, Platform, Pressable, ScrollView, View, type StyleProp, type TextStyle, type ViewStyle,
    type LayoutChangeEvent, type TextInput as NativeTextInput, type TextInputContentSizeChangeEvent, } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { useHappierTouchPrimaryPointer } from '@happier-dev/plugin-ui/environment';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';

import { alertComposerActionResultFailure } from '@/components/sessions/composer/alertComposerFailure';
import { readSessionComposerMessageAdmission } from '@/components/sessions/composer/readSessionComposerMessageAdmission';
import type { PetCompanionTrayItem } from '@/components/pets/activity';
import { resolveVerticalScrollEdgeMaskStyle } from '@/components/ui/scroll/resolveScrollEdgeMaskStyle';
import { SurfaceRim } from '@/components/ui/surfaces/SurfaceRim';
import { useScrollEdgeFades } from '@/components/ui/scroll/useScrollEdgeFades';
import { Text, TextInput } from '@/components/ui/text/Text';
import { t } from '@/text';
import { toTestIdSafeValue } from '@/utils/ui/toTestIdSafeValue';

import { styles } from './petCompanionActivityTrayStyles';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { motionTokens } from '@/components/ui/motion/motionTokens';

const noDragProps = {
    'data-pet-no-drag': 'true',
    dataSet: { petNoDrag: 'true' },
    className: 'no-drag',
} as const;

type WebBackgroundFillStyle = ViewStyle & Readonly<{
    background?: string;
}>;

type StopPropagationEvent = Readonly<{
    stopPropagation?: () => void;
}>;

type WebStopPropagationProps = Readonly<{
    onClick: (event?: StopPropagationEvent) => void;
    onMouseDown: (event?: StopPropagationEvent) => void;
    onPointerDown: (event?: StopPropagationEvent) => void;
}>;

type QuickReplyKeyPressEvent = StopPropagationEvent & Readonly<{
    preventDefault?: () => void;
    nativeEvent?: Readonly<{
        key?: string;
        shiftKey?: boolean;
    }>;
}>;

const REPLY_INPUT_LINE_HEIGHT_PX = 17;
const REPLY_INPUT_MAX_LINES = 4;
const REPLY_INPUT_VERTICAL_CHROME_PX = 13;
const REPLY_INPUT_MIN_VISUAL_HEIGHT_PX = 30;
const webReplyInputControlStyle = {
    resize: 'none',
} as unknown as TextStyle;

const REPLY_INPUT_MAX_VISUAL_HEIGHT_PX = REPLY_INPUT_VERTICAL_CHROME_PX + REPLY_INPUT_MAX_LINES * REPLY_INPUT_LINE_HEIGHT_PX;
const emptyReply = { text: '', measuredHeight: REPLY_INPUT_MIN_VISUAL_HEIGHT_PX };

export type PetCompanionActivityTrayProps = Readonly<{
    items: readonly PetCompanionTrayItem[];
    open: boolean;
    onOpenItem: (item: PetCompanionTrayItem) => void | Promise<void>;
    onDismissItem: (item: PetCompanionTrayItem) => void;
    onQuickReply: (item: PetCompanionTrayItem, message: string) => Promise<ActionExecuteResult | null>;
    onInteractionLayoutChange?: () => void;
    externalActiveItemId?: string | null;
    /** The tray floats over an app page (not in the desktop overlay's own window), so its bubbles take the floating surface. */
    insideApp?: boolean;
    style?: StyleProp<ViewStyle>;
}>;

function resolveStatusLabel(activity: PetCompanionTrayItem['activity']): string {
    return activity === 'needsYou' ? t('workStatus.buckets.needs_you')
        : activity === 'working' ? t('workStatus.buckets.working') : '';
}

function resolveStatusIcon(activity: PetCompanionTrayItem['activity']): IconName {
    return activity === 'needsYou' ? 'clock' : 'circle';
}

function resolveStatusColor(activity: PetCompanionTrayItem['activity'], theme: ReturnType<typeof useUnistyles>['theme']): string {
    return activity === 'needsYou' ? theme.colors.state.attention.foreground : theme.colors.text.secondary;
}

function PetCompanionActivityTrayItemCard(props: Readonly<{
    item: PetCompanionTrayItem;
    active: boolean;
    insideApp: boolean;
    replyOpen: boolean;
    onActiveChange: (item: PetCompanionTrayItem, active: boolean) => void;
    onReplyOpenChange: (item: PetCompanionTrayItem, open: boolean) => void;
    onOpen: (item: PetCompanionTrayItem) => void | Promise<void>;
    onDismiss: (item: PetCompanionTrayItem) => void;
    onQuickReply: (item: PetCompanionTrayItem, message: string) => Promise<ActionExecuteResult | null>;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const [{ text: draft, measuredHeight }, setDraft] = React.useState(emptyReply);
    const inputRef = React.useRef<NativeTextInput>(null);
    const measuredWidthRef = React.useRef<number | null>(null);
    const safeSessionId = toTestIdSafeValue(props.item.sessionId);
    const statusLabel = resolveStatusLabel(props.item.activity);
    const statusColor = resolveStatusColor(props.item.activity, theme);
    const statusIcon = resolveStatusIcon(props.item.activity);
    const overlayBubble = theme.colors.desktopPetOverlay?.bubble ?? {
        background: theme.colors.surface.base,
        backgroundPressed: theme.colors.surface.pressed,
        text: theme.colors.text.primary,
        textSecondary: theme.colors.text.secondary,
        controlBackground: theme.colors.surface.base,
        controlBackgroundPressed: theme.colors.surface.pressed,
    };
    const floatingFill = theme.colors.edge.floatingFill;
    const bubbleTheme = props.insideApp ? { ...overlayBubble, background: floatingFill, controlBackground: floatingFill } : overlayBubble;
    const primaryButtonTheme = theme.colors.button.primary;
    const writingDirection = I18nManager.isRTL ? 'rtl' : 'ltr';
    const replyOpen = props.replyOpen;
    const active = props.active || replyOpen;
    const web = Platform.OS === 'web';
    const replyInputHeight = Math.min(REPLY_INPUT_MAX_VISUAL_HEIGHT_PX, measuredHeight);
    const replyScrollable = measuredHeight > REPLY_INPUT_MAX_VISUAL_HEIGHT_PX;
    const updateReplyHeight = React.useCallback((height: number) => {
        if (!Number.isFinite(height) || height <= 0) return;
        const measuredHeight = Math.max(REPLY_INPUT_MIN_VISUAL_HEIGHT_PX, Math.ceil(height));
        setDraft(current => current.measuredHeight === measuredHeight ? current : { ...current, measuredHeight });
    }, []);
    const measureWebReply = React.useCallback(() => {
        const input = inputRef.current as unknown as HTMLTextAreaElement | null;
        if (!input?.style || !Number.isFinite(input.offsetHeight)) return;
        const borderHeight = input.offsetHeight - input.clientHeight;
        const { height, minHeight } = input.style;
        // The fixed minimum would otherwise make scrollHeight report the old size after deletion.
        input.style.minHeight = '0px';
        input.style.height = 'auto';
        const contentHeight = input.scrollHeight;
        input.style.height = height;
        input.style.minHeight = minHeight;
        updateReplyHeight(contentHeight + borderHeight);
    }, [updateReplyHeight]);
    React.useLayoutEffect(() => {
        if (web && replyOpen && draft) measureWebReply();
    }, [draft, measureWebReply, replyOpen, web]);
    const handleReplyLayout = React.useCallback((event: LayoutChangeEvent) => {
        const width = event.nativeEvent.layout.width;
        if (width <= 0 || measuredWidthRef.current === width) return;
        measuredWidthRef.current = width;
        measureWebReply();
    }, [measureWebReply]);
    const handleReplyContentSizeChange = React.useCallback((event: TextInputContentSizeChangeEvent) => {
        updateReplyHeight(event.nativeEvent.contentSize.height);
    }, [updateReplyHeight]);
    const trayItemDragProps = React.useMemo(() => ({
        'data-pet-tray-session-id': props.item.sessionId,
        'data-pet-tray-server-id': props.item.address.serverId,
        dataSet: {
            petNoDrag: 'true',
            petTraySessionId: props.item.sessionId,
            petTrayServerId: props.item.address.serverId,
        },
    } as const), [props.item.address.serverId, props.item.sessionId]);
    const backgroundFillStyle = React.useMemo<WebBackgroundFillStyle>(() => ({
        background: bubbleTheme.background,
        backgroundColor: bubbleTheme.background,
    }), [bubbleTheme.background]);
    const handleSend = React.useCallback(async () => {
        const message = draft.trim();
        if (!message) return;
        const result = await props.onQuickReply(props.item, message);
        if (!result) return;
        if (!result.ok) {
            alertComposerActionResultFailure(result);
            return;
        }
        const admission = readSessionComposerMessageAdmission(result.result);
        if (admission.kind === 'unaccepted') {
            alertComposerActionResultFailure({ ...admission.receipt, type: 'rejected', code: admission.code });
            return;
        }
        setDraft(current => current.text === draft ? emptyReply : current);
    }, [draft, props]);
    const stopEventPropagation = React.useCallback((event?: StopPropagationEvent) => {
        event?.stopPropagation?.();
    }, []);
    const claimResponder = React.useCallback(() => true, []);
    const webStopPropagationProps = React.useMemo<WebStopPropagationProps>(() => ({
        onClick: stopEventPropagation,
        onMouseDown: stopEventPropagation,
        onPointerDown: stopEventPropagation,
    }), [stopEventPropagation]);
    const handleReplyKeyPress = React.useCallback((event: QuickReplyKeyPressEvent) => {
        event.stopPropagation?.();
        if (event.nativeEvent?.key !== 'Enter' || event.nativeEvent.shiftKey === true) return;
        event.preventDefault?.();
        void handleSend();
    }, [handleSend]);

    return (
        // Opening the Session, dismissing and replying are controls beside each other: a button never holds another.
        <View
            {...noDragProps}
            {...trayItemDragProps}
            testID={`desktop-pet-overlay-tray-card-${safeSessionId}`}
            style={styles.card}
        >
            <View
                pointerEvents="none"
                testID={`desktop-pet-overlay-tray-surface-${safeSessionId}`}
                style={[
                    styles.itemSurface,
                    backgroundFillStyle,
                ]}
            />
            <Pressable
                {...noDragProps}
                testID={`desktop-pet-overlay-tray-item-${safeSessionId}`}
                data-pet-collapsed={active ? 'false' : 'true'}
                data-pet-reply-expanded={replyOpen ? 'true' : 'false'}
                accessibilityRole="button"
                accessibilityLabel={props.item.accessibilityContext
                    ? `${statusLabel}: ${props.item.title}, ${props.item.accessibilityContext}`
                    : `${statusLabel}: ${props.item.title}`}
                onHoverIn={() => props.onActiveChange(props.item, true)}
                onHoverOut={() => props.onActiveChange(props.item, false)}
                onFocus={() => props.onActiveChange(props.item, true)}
                onBlur={() => props.onActiveChange(props.item, false)}
                onPress={() => {
                    void props.onOpen(props.item);
                }}
                style={({ pressed }) => [
                    styles.item,
                    pressed ? { backgroundColor: bubbleTheme.backgroundPressed } : null,
                ]}
            >
                <View style={styles.copy}>
                    <Text
                        numberOfLines={1}
                        style={[styles.title, { color: bubbleTheme.text, writingDirection }]}
                    >
                        {props.item.title}
                    </Text>
                    {props.item.subtitle ? (
                        <Text
                            testID={`desktop-pet-overlay-tray-subtitle-${safeSessionId}`}
                            numberOfLines={replyOpen ? 2 : 1}
                            style={[
                                styles.subtitle,
                                { color: bubbleTheme.textSecondary, writingDirection },
                            ]}
                        >
                            {props.item.subtitle}
                        </Text>
                    ) : null}
                </View>
                <View
                    {...noDragProps}
                    testID={`desktop-pet-overlay-tray-status-${safeSessionId}`}
                    data-pet-status-icon={statusIcon}
                    accessibilityLabel={statusLabel}
                    style={styles.statusBadge}
                >
                    <Icon name={statusIcon} size={14} color={statusColor} />
                </View>
            </Pressable>
            <Pressable
                {...noDragProps}
                {...webStopPropagationProps}
                testID={`desktop-pet-overlay-tray-dismiss-${safeSessionId}`}
                pointerEvents={active ? 'auto' : 'none'}
                accessibilityRole="button"
                accessibilityLabel={t('settingsPets.overlayDismissAction')}
                onHoverIn={() => props.onActiveChange(props.item, true)}
                onHoverOut={() => props.onActiveChange(props.item, false)}
                onFocus={() => props.onActiveChange(props.item, true)}
                onBlur={() => props.onActiveChange(props.item, false)}
                onPressIn={stopEventPropagation}
                onStartShouldSetResponder={claimResponder}
                onPress={(event) => {
                    event?.stopPropagation?.();
                    if (replyOpen) {
                        setDraft(emptyReply);
                        props.onReplyOpenChange(props.item, false);
                        return;
                    }
                    props.onDismiss(props.item);
                }}
                style={({ pressed }) => [
                    styles.iconButton,
                    I18nManager.isRTL ? styles.iconButtonRtl : null,
                    active ? styles.visibleAction : styles.hiddenAction,
                    { backgroundColor: pressed ? bubbleTheme.controlBackgroundPressed : bubbleTheme.controlBackground },
                ]}
            >
                <Icon name="x" size={14} color={bubbleTheme.textSecondary} />
            </Pressable>
            <Pressable
                {...noDragProps}
                {...webStopPropagationProps}
                testID={`desktop-pet-overlay-tray-reply-action-${safeSessionId}`}
                pointerEvents={active && !replyOpen ? 'auto' : 'none'}
                accessibilityRole="button"
                accessibilityLabel={t('settingsPets.overlayReplyAction')}
                onHoverIn={() => props.onActiveChange(props.item, true)}
                onHoverOut={() => props.onActiveChange(props.item, false)}
                onFocus={() => props.onActiveChange(props.item, true)}
                onBlur={() => props.onActiveChange(props.item, false)}
                onPressIn={stopEventPropagation}
                onStartShouldSetResponder={claimResponder}
                onPress={(event) => {
                    event?.stopPropagation?.();
                    props.onReplyOpenChange(props.item, true);
                }}
                style={({ pressed }) => [
                    styles.replyAction,
                    active && !replyOpen ? styles.visibleAction : styles.hiddenAction,
                    { backgroundColor: pressed ? bubbleTheme.controlBackgroundPressed : bubbleTheme.controlBackground },
                ]}
            >
                <Text
                    disableUiFontScaling={true}
                    style={[styles.replyActionText, { color: bubbleTheme.text }]}
                >
                    {t('settingsPets.overlayReplyAction')}
                </Text>
            </Pressable>
            <View
                {...noDragProps}
                testID={`desktop-pet-overlay-tray-reply-row-${safeSessionId}`}
                accessibilityElementsHidden={!replyOpen}
                importantForAccessibility={replyOpen ? 'auto' : 'no-hide-descendants'}
                style={[
                    styles.replyRow,
                    replyOpen ? styles.replyRowExpanded : styles.replyRowCollapsed,
                    I18nManager.isRTL ? styles.rowReverse : null,
                    replyOpen ? { maxHeight: replyInputHeight } : null,
                ]}
            >
                {replyOpen ? (
                    <Pressable
                        {...noDragProps}
                        {...webStopPropagationProps}
                        testID={`desktop-pet-overlay-tray-reply-input-shell-${safeSessionId}`}
                        onPress={stopEventPropagation}
                        onPressIn={stopEventPropagation}
                        onStartShouldSetResponder={() => true}
                        style={[
                            styles.replyInputShell,
                            {
                                height: replyInputHeight,
                                minHeight: replyInputHeight,
                                maxHeight: replyInputHeight,
                            },
                        ]}
                    >
                        <TextInput
                            {...noDragProps}
                            {...webStopPropagationProps}
                            ref={inputRef}
                            testID={`desktop-pet-overlay-tray-reply-input-${safeSessionId}`}
                            accessibilityLabel={t('settingsPets.overlayQuickReplyPlaceholder')}
                            placeholder={t('settingsPets.overlayQuickReplyPlaceholder')}
                            multiline={true}
                            numberOfLines={1}
                            scrollEnabled={replyScrollable}
                            blurOnSubmit={false}
                            value={draft}
                            onChangeText={(text) => setDraft(current => text ? { ...current, text } : emptyReply)}
                            onLayout={web ? handleReplyLayout : undefined}
                            onContentSizeChange={web ? undefined : handleReplyContentSizeChange}
                            onKeyPress={handleReplyKeyPress}
                            onPress={stopEventPropagation}
                            onPressIn={stopEventPropagation}
                            onSubmitEditing={(event) => {
                                stopEventPropagation(event);
                                void handleSend();
                            }}
                            returnKeyType="send"
                            style={[
                                styles.replyInput,
                                I18nManager.isRTL ? styles.replyInputRtl : null,
                                webReplyInputControlStyle,
                                {
                                    backgroundColor: bubbleTheme.controlBackground,
                                    color: bubbleTheme.text,
                                    borderColor: bubbleTheme.controlBackgroundPressed,
                                    height: replyInputHeight,
                                    minHeight: replyInputHeight,
                                    maxHeight: replyInputHeight,
                                    overflowY: replyScrollable ? 'auto' : 'hidden',
                                    writingDirection,
                                } as unknown as TextStyle,
                            ]}
                            placeholderTextColor={bubbleTheme.textSecondary}
                        />
                        <Pressable
                            {...noDragProps}
                            {...webStopPropagationProps}
                            testID={`desktop-pet-overlay-tray-reply-send-${safeSessionId}`}
                            accessibilityRole="button"
                            accessibilityLabel={t('settingsPets.overlayQuickReplyAction')}
                            disabled={!draft.trim()}
                            onPressIn={stopEventPropagation}
                            onStartShouldSetResponder={claimResponder}
                            onPress={(event) => {
                                event?.stopPropagation?.();
                                void handleSend();
                            }}
                            style={({ pressed }) => [
                                styles.sendButton,
                                I18nManager.isRTL ? styles.sendButtonRtl : null,
                                {
                                    backgroundColor: draft.trim()
                                        ? primaryButtonTheme.background
                                        : primaryButtonTheme.disabled,
                                    opacity: pressed ? motionTokens.press.opacity : 1,
                                },
                            ]}
                        >
                            <Icon
                                name="arrow-up"
                                size={14}
                                color={primaryButtonTheme.tint}
                            />
                        </Pressable>
                    </Pressable>
                ) : null}
            </View>
            {props.insideApp ? <SurfaceRim role="floating" radius={14} border="modal" /> : null}
        </View>
    );
}

export function PetCompanionActivityTray(props: PetCompanionActivityTrayProps): React.ReactElement | null {
    const touchPrimaryPointer = useHappierTouchPrimaryPointer(Platform.OS);
    const [activeItemId, setActiveItemId] = React.useState<string | null>(null);
    const [replyItemId, setReplyItemId] = React.useState<string | null>(null);
    const deactivateTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const { onInteractionLayoutChange } = props;
    const clearDeactivateTimer = React.useCallback(() => {
        if (deactivateTimerRef.current === null) return;
        clearTimeout(deactivateTimerRef.current);
        deactivateTimerRef.current = null;
    }, []);
    const handleActiveChange = React.useCallback((item: PetCompanionTrayItem, active: boolean) => {
        if (active) {
            clearDeactivateTimer();
            setActiveItemId(item.id);
            return;
        }
        clearDeactivateTimer();
        deactivateTimerRef.current = setTimeout(() => {
            setActiveItemId((current) => (current === item.id ? null : current));
            deactivateTimerRef.current = null;
        }, 120);
    }, [clearDeactivateTimer]);
    const handleReplyOpenChange = React.useCallback((item: PetCompanionTrayItem, open: boolean) => {
        clearDeactivateTimer();
        onInteractionLayoutChange?.();
        setReplyItemId(open ? item.id : null);
        if (open) {
            setActiveItemId(item.id);
        }
    }, [clearDeactivateTimer, onInteractionLayoutChange]);
    const scrollFades = useScrollEdgeFades({
        enabledEdges: { top: true, bottom: true },
        overflowThreshold: 2,
        edgeThreshold: 2,
    });
    const scrollMaskStyle = React.useMemo(
        () => resolveVerticalScrollEdgeMaskStyle(scrollFades.visibility, { fadeSize: 14 }),
        [scrollFades.visibility],
    );
    React.useEffect(() => clearDeactivateTimer, [clearDeactivateTimer]);
    if (props.items.length === 0) return null;

    return (
        <View
            {...noDragProps}
            testID="desktop-pet-overlay-tray"
            data-pet-tray-open={props.open ? 'true' : 'false'}
            data-pet-scroll-fade-top={scrollFades.visibility.top ? 'true' : 'false'}
            data-pet-scroll-fade-bottom={scrollFades.visibility.bottom ? 'true' : 'false'}
            pointerEvents={props.open ? 'auto' : 'none'}
            accessibilityElementsHidden={!props.open}
            importantForAccessibility={props.open ? 'auto' : 'no-hide-descendants'}
            accessibilityLiveRegion="polite"
            accessibilityLabel={t('settingsPets.overlayTrayTitle')}
            style={[
                styles.root,
                props.style,
                props.open ? styles.rootOpen : styles.rootCollapsed,
            ]}
        >
            <ScrollView
                {...noDragProps}
                testID="desktop-pet-overlay-tray-scroll"
                style={[styles.scroll, scrollMaskStyle]}
                contentContainerStyle={styles.scrollContent}
                showsVerticalScrollIndicator={false}
                scrollEventThrottle={16}
                onLayout={scrollFades.onViewportLayout}
                onContentSizeChange={scrollFades.onContentSizeChange}
                onScroll={scrollFades.onScroll}
                onMomentumScrollEnd={scrollFades.onMomentumScrollEnd}
            >
                {props.items.map((item) => (
                    <PetCompanionActivityTrayItemCard
                        key={item.id}
                        item={item}
                        active={touchPrimaryPointer || activeItemId === item.id || props.externalActiveItemId === item.id}
                        insideApp={props.insideApp === true}
                        replyOpen={replyItemId === item.id}
                        onActiveChange={handleActiveChange}
                        onReplyOpenChange={handleReplyOpenChange}
                        onOpen={props.onOpenItem}
                        onDismiss={props.onDismissItem}
                        onQuickReply={props.onQuickReply}
                    />
                ))}
            </ScrollView>
        </View>
    );
}
