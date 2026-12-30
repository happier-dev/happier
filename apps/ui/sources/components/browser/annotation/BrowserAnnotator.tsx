import * as React from 'react';
import { Image, Platform, ScrollView, View, type LayoutChangeEvent } from 'react-native';
import Animated, { FadeIn, ReduceMotion } from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';

import { isEmptyEdit, type ImageMarksDocumentV1 } from '@happier-dev/protocol/sessions/media/imageMarksV1';

import {
    resolveAgentInputPanelStyle,
} from '@/components/sessions/agentInput/components/agentInputChromeStyles';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { MultiTextInput, type MultiTextInputHandle, type OnKeyPressCallback } from '@/components/ui/forms/MultiTextInput';
import { Icon } from '@/components/ui/icons/Icon';
import { KeyboardCommandHint, useKeyboardCommandHintLabel } from '@/components/ui/keyboard/KeyHint';
import { AnnotatorCanvas } from '@/components/ui/media/annotation/AnnotatorCanvas';
import { AnnotatorCaptionSlot, AnnotatorHistoryButtons, AnnotatorPalette, AnnotatorPaperCapsule } from '@/components/ui/media/annotation/AnnotatorPalette';
import { AnnotatorPictureFrame } from '@/components/ui/media/annotation/AnnotatorPictureFrame';
import { useImageAnnotator, useImageAnnotatorState } from '@/components/ui/media/annotation';
import type { ElementPicker, ImageAnnotationSource, ImageAnnotator } from '@/components/ui/media/annotation';
import { resolvePaneUnderlayAccessibilityProps } from '@/components/ui/panels/ModalPaneBoundary';
import { motionTokens, resolveInPlaceMorphTiming } from '@/components/ui/motion/motionTokens';
import { playElementRectDeparture, playElementRectFlight, captureElementFlightRect, type WindowFlightRect } from '@/components/ui/motion/rectFlight';
import { WordCrossFade } from '@/components/ui/motion/WordCrossFade';
import { Text } from '@/components/ui/text/Text';
import type { HappierFocusable } from '@happier-dev/plugin-ui/presentation';
import { Typography } from '@/constants/Typography';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { resolveComposerSendShortcutAction } from '@/keyboard/composer';
import { ESCAPE_LAYER_PRIORITIES, EscapeLayerProvider, useEscapeLayer, type EscapeLayerScope } from '@/keyboard/escape';
import { shadowLevelStyle } from '@/shadowElevation';
import { useSettingsValues } from '@/sync/store/settingsReadHooks';
import { t } from '@/text';
import { createBrowserAnnotationElementPicker } from '@/sync/domains/browser/context/elementPickerAnnotationBridge';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useVoiceVisualFeature } from '@/components/voice/presence/useVoiceVisualFeature';

import { createBrowserAnnotatorElementTool } from './browserAnnotatorElementTool';
import type { BrowserAnnotationController } from './useBrowserAnnotationController';

const ACTION_HEIGHT = 32;
const COMMENT_MAX_HEIGHT = 96;
const INSET_ANIMATION_ID = 'browser-annotator-inset';
const CARD_MIN_WIDTH = 320;

export type BrowserAnnotatorSession = Readonly<{
    source: ImageAnnotationSource;
    document: ImageMarksDocumentV1;
    comment: string;
    pageLabel: string;
    element?: ElementPicker;
    onDocumentChange?: (document: ImageMarksDocumentV1) => void;
    onCommentChange?: (comment: string) => Promise<Readonly<{ ok: boolean }>>;
    /** Flattens once and lands the picture, its badge and the comment in the composer (MIS §8b.5). */
    onAttach?: () => Promise<Readonly<{ ok: boolean }>>;
    onCancel: () => void;
    draftId?: string;
    heldPictureId?: string;
    guidance?: ImageMarksDocumentV1;
    onGuidanceChange?: (document: ImageMarksDocumentV1) => void;
}>;

type Size = Readonly<{ width: number; height: number }>;
type PageRect = Size & Readonly<{ x: number; y: number }>;

/** The whole picture in its own proportions; its size is known before it loads. */
function fitPicture(source: Size, area: Size): Size {
    const scale = Math.min(area.width / source.width, area.height / source.height);
    return { width: Math.round(source.width * scale), height: Math.round(source.height * scale) };
}

const noSubscription = () => () => {};

/** The controller's frozen draft as the annotator's session; null until the capture exists. */
export function useBrowserAnnotatorSession(
    annotation: BrowserAnnotationController,
    scope: ServerAccountScope | null,
    view: Readonly<{ browserSessionId: string; viewId: string }> | null,
): BrowserAnnotatorSession | null {
    const { draft, queryElementAtPoint, changeDocument, changeComment, recordElement, attachDraft, cancel } = annotation;
    const source = draft?.source ?? null;
    const voice = useVoiceVisualFeature(view ? scope : null);
    // Sharing may begin after the Browser mounted, before any picture has been sent.
    const readPictures = () => voice && scope && view ? voice.readBrowserPictures(scope, view) : null;
    const selectedPictures = React.useSyncExternalStore(voice?.subscribeShare ?? noSubscription, readPictures, readPictures);
    const readGuidance = () => selectedPictures?.readGuidance(draft ?? null) ?? null;
    const held = React.useSyncExternalStore(selectedPictures?.subscribe ?? noSubscription, readGuidance, readGuidance);
    const picture = held?.picture;
    const heldSource = React.useMemo(() => picture && { uri: picture.uri, ...picture.image }, [picture]);
    const element = React.useMemo(() => {
        if (!source || !queryElementAtPoint) return undefined;
        return createBrowserAnnotatorElementTool({
            source,
            createPicker: (onHover) => createBrowserAnnotationElementPicker({ query: queryElementAtPoint, scale: source.scale, onHover }),
            recordElement,
        });
    }, [queryElementAtPoint, recordElement, source]);
    const guidance = held ? {
        guidance: held.voice,
        onGuidanceChange: (next: ImageMarksDocumentV1) => selectedPictures?.editGuidance(held.picture, next.marks),
    } : {};
    if (draft && source) return {
        draftId: draft.annotationId,
        source,
        document: draft.document,
        comment: draft.comment ?? '',
        pageLabel: draft.pageTitle || readPageOrigin(draft.pageUrl) || t('browserContext.composer.untitledPage'),
        ...(element ? { element } : {}),
        onDocumentChange: changeDocument,
        onCommentChange: changeComment,
        onAttach: async () => {
            const result = await attachDraft();
            if (result.ok) selectedPictures?.dismiss();
            return result;
        },
        onCancel: () => { selectedPictures?.dismiss(); cancel(); },
        ...guidance,
    };
    if (!held || !heldSource) return null;
    return {
        heldPictureId: held.picture.id,
        source: heldSource, document: held.person, comment: '', pageLabel: '',
        onCancel: () => selectedPictures?.dismiss(),
        ...guidance,
    };
}

function readPageOrigin(pageUrl: string | undefined): string | null {
    if (!pageUrl) return null;
    try {
        return new URL(pageUrl).origin;
    } catch {
        return null;
    }
}

/**
 * The annotator for one frozen page. It lives only while annotating, its keyboard commands with it, and
 * hands itself to the shell, whose chrome row and page region draw the same instance. An agent's edit
 * lands in the host's document and comes back here without becoming a gesture.
 */
export function BrowserAnnotatorMount(props: Readonly<{
    session: BrowserAnnotatorSession;
    onAnnotator: (annotator: ImageAnnotator | null) => void;
    editingPaused: boolean;
}>) {
    const { session, onAnnotator } = props;
    const isEditingPaused = useEventCallback(() => props.editingPaused);
    const annotator = useImageAnnotator({
        source: session.source,
        initial: session.document,
        tools: { ...(session.element ? { element: session.element } : {}), ...(session.heldPictureId ? { crop: false } : {}) },
        isEditingPaused,
        onDocumentChange: session.onDocumentChange,
        guidance: session.guidance,
        onGuidanceChange: session.onGuidanceChange,
    });
    React.useEffect(() => {
        annotator.receiveDocument(session.document);
    }, [annotator, session.document]);
    React.useLayoutEffect(() => {
        annotator.receiveGuidance(session.guidance ?? { v: 1, image: session.document.image, marks: [] });
    }, [annotator, session.document.image, session.guidance]);
    React.useLayoutEffect(() => {
        // The page tool leads: Annotate page is mostly "this thing here" (lab `an · BR`).
        if (session.element) annotator.setTool('element');
        onAnnotator(annotator);
        return () => onAnnotator(null);
        // The tool is chosen once, on opening; afterwards it's the person's.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [annotator, onAnnotator]);
    return null;
}

/** The chrome row while annotating: × in Back's slot, the shared palette where the address was (MIS §8b.1). */
export function BrowserAnnotatorBar(props: Readonly<{
    annotator: ImageAnnotator;
    phone: boolean;
    onClose: () => void;
    attach: BrowserAnnotatorAttachControl;
    heldPicture?: boolean;
    /** The stage control's Escape scope: the palette's popover answers Esc before Cancel. */
    escapeScope: EscapeLayerScope;
}>) {
    const editControls = resolvePaneUnderlayAccessibilityProps(props.attach.busy, Platform.OS === 'web');
    const close = (
        <AnnotatorPaperCapsule>
            <IconButton
                variant="plain"
                iconName="x"
                accessibilityLabel={t('browserContext.editor.cancel')}
                onPress={props.onClose}
                testID="browser-annotator-close"
            />
        </AnnotatorPaperCapsule>
    );
    if (props.heldPicture) return (
        <EscapeLayerProvider layer={props.escapeScope}>
            <AnnotatorPaperCapsule>
                <RoundButton size="small" display="ghost" capsuleHeight={ACTION_HEIGHT} title={t('voicePresence.heldPicture.interact')}
                    onPress={props.onClose} testID="browser-annotator-close" />
            </AnnotatorPaperCapsule>
            <AnnotatorPaperCapsule><AnnotatorHistoryButtons annotator={props.annotator} /></AnnotatorPaperCapsule>
        </EscapeLayerProvider>
    );
    if (props.phone) {
        return (
            <EscapeLayerProvider layer={props.escapeScope}>
                {close}
                <View style={styles.grow} />
                <AnnotatorPaperCapsule>
                    <View {...editControls} style={styles.history}><AnnotatorHistoryButtons annotator={props.annotator} /></View>
                    <BrowserAnnotatorAttachButton attach={props.attach} />
                </AnnotatorPaperCapsule>
            </EscapeLayerProvider>
        );
    }
    return (
        <EscapeLayerProvider layer={props.escapeScope}>
            {close}
            <ScrollView
                {...editControls}
                horizontal
                showsHorizontalScrollIndicator={false}
                style={styles.paletteTrack}
                contentContainerStyle={styles.paletteContent}
            >
                <Animated.View entering={FadeIn.duration(motionTokens.guardMoment.wordCrossFadeMs).reduceMotion(ReduceMotion.System)}>
                    <AnnotatorPalette annotator={props.annotator} layout="bar" surface="paper" />
                </Animated.View>
            </ScrollView>
        </EscapeLayerProvider>
    );
}

/** The toggle's spinner: a quick capture never shows it (MIS §8b.2). */
export function BrowserAnnotatorPendingGlyph() {
    const { theme } = useUnistyles();
    return (
        <Animated.View entering={FadeIn.delay(motionTokens.durationMs.fast).duration(motionTokens.durationMs.fast).reduceMotion(ReduceMotion.Never)}>
            <ActivitySpinner size="small" color={theme.colors.text.secondary} />
        </Animated.View>
    );
}

export type BrowserAnnotatorAttachControl = Readonly<{ busy: boolean; onPress: () => void; showKey?: boolean }>;

function BrowserAnnotatorAttachButton(props: Readonly<{ attach: BrowserAnnotatorAttachControl }>) {
    const sendKey = useKeyboardCommandHintLabel('composer.sendImmediate');
    return (
        <RoundButton
            size="small"
            capsuleHeight={ACTION_HEIGHT}
            title={t('browserContext.editor.attach')}
            trailing={props.attach.showKey && sendKey ? <KeyboardCommandHint commandId="composer.sendImmediate" tone="onFill" /> : undefined}
            loading={props.attach.busy}
            onPress={props.attach.onPress}
            testID="browser-annotator-attach"
        />
    );
}

/** One still with its marks, in the middle of the picture area. */
function BrowserAnnotatorPicture(props: Readonly<{
    annotator: ImageAnnotator;
    session: BrowserAnnotatorSession;
    area: Size;
    /** Only the current still answers the person; the one before it stands above until this one is loaded. */
    current: boolean;
    editingPaused?: boolean;
    pictureRef?: React.RefObject<View | null>;
    onLoaded?: (uri: string) => void;
}>) {
    const { annotator, session, area, current, pictureRef, onLoaded } = props;
    const { theme } = useUnistyles();
    const { source } = annotator;
    const size = React.useMemo(() => fitPicture(source, area), [area, source]);
    return (
        <View pointerEvents={current ? 'box-none' : 'none'} style={styles.pictureLayer}>
            <View
                ref={pictureRef}
                collapsable={false}
                style={[styles.picture, size, { backgroundColor: theme.colors.surface.base }]}
                testID={current ? 'browser-annotator-picture' : undefined}
            >
                <AnnotatorPictureFrame annotator={annotator} size={size} style={size}>
                    <Image source={{ uri: source.uri }} style={StyleSheet.absoluteFill} resizeMode="stretch"
                        onLoadEnd={onLoaded ? () => onLoaded(source.uri) : undefined} />
                    <View {...resolvePaneUnderlayAccessibilityProps(props.editingPaused === true, Platform.OS === 'web')}
                        pointerEvents={session.heldPictureId || props.editingPaused ? 'none' : 'auto'} style={StyleSheet.absoluteFill}>
                        <AnnotatorCanvas key={session.draftId ?? session.heldPictureId} annotator={annotator} guidance={session.guidance} />
                    </View>
                </AnnotatorPictureFrame>
            </View>
        </View>
    );
}

/** The live page settles into this still: the picture, whole, and under it what the person says about it. */
export function BrowserAnnotatorStage(props: Readonly<{
    annotator: ImageAnnotator;
    session: BrowserAnnotatorSession;
    phone: boolean;
    control: BrowserAnnotatorStageControl;
}>) {
    const { annotator, session, phone, control } = props;
    const [area, setArea] = React.useState<Size | null>(null);
    const [cardHeight, setCardHeight] = React.useState(0);
    const picture = React.useMemo(() => area && fitPicture(annotator.source, area), [annotator.source, area]);
    // The live page, or the still before this one, stays in view until this one's picture is loaded.
    const [loaded, setLoaded] = React.useState<string | null>(null);
    const lastLoaded = React.useRef<Readonly<{ annotator: ImageAnnotator; session: BrowserAnnotatorSession }> | null>(null);
    React.useLayoutEffect(() => {
        if (loaded === annotator.source.uri && annotator.source === session.source) lastLoaded.current = { annotator, session };
    }, [annotator, loaded, session]);
    const previous = loaded !== null && loaded !== annotator.source.uri ? lastLoaded.current : null;
    const shown = picture !== null && loaded !== null;
    const onAreaLayout = React.useCallback((event: LayoutChangeEvent) => {
        const { width, height } = event.nativeEvent.layout;
        setArea((current) => (current?.width === width && current.height === height ? current : { width, height }));
    }, []);
    const onCardLayout = React.useCallback((event: LayoutChangeEvent) => {
        const { height } = event.nativeEvent.layout;
        setCardHeight((current) => Math.max(current, height));
    }, []);
    const cardWidth = picture ? Math.max(picture.width, Math.min(area?.width ?? 0, CARD_MIN_WIDTH)) : undefined;
    useBrowserAnnotatorInset(control, shown);
    return (
        <EscapeLayerProvider layer={control.escapeScope}>
        <View ref={control.regionRef} collapsable={false} style={[styles.stage, phone ? styles.stagePhone : null, shown ? null : styles.waiting]} testID="browser-annotator-stage">
            <View style={styles.pictureArea} onLayout={onAreaLayout}>
                {area ? [
                    <BrowserAnnotatorPicture key={annotator.source.uri} annotator={annotator} session={session} area={area} current editingPaused={control.attach.busy}
                        pictureRef={control.pictureRef} onLoaded={setLoaded} />,
                    previous
                        ? <BrowserAnnotatorPicture key={previous.annotator.source.uri} {...previous} area={area} current={false} />
                        : null,
                ] : null}
            </View>
            {session.onAttach ? <View ref={control.cardRef} collapsable={false} style={[styles.caption, { width: cardWidth, minHeight: cardHeight || undefined }]}>
                <AnnotatorCaptionSlot annotator={annotator} surface="paper">
                    <View onLayout={onCardLayout}>
                        <BrowserAnnotatorCommentCard key={session.draftId} annotator={annotator} session={session} phone={phone} control={control} />
                    </View>
                </AnnotatorCaptionSlot>
            </View> : null}
            {phone && session.onAttach ? (
                <View {...resolvePaneUnderlayAccessibilityProps(control.attach.busy, Platform.OS === 'web')}
                    pointerEvents={control.attach.busy ? 'none' : 'box-none'} style={styles.phonePalette}>
                    <AnnotatorPalette key={session.draftId} annotator={annotator} layout="phone" surface="paper" />
                </View>
            ) : null}
        </View>
        </EscapeLayerProvider>
    );
}

function BrowserAnnotatorCommentCard(props: Readonly<{
    annotator: ImageAnnotator;
    session: BrowserAnnotatorSession;
    phone: boolean;
    control: BrowserAnnotatorStageControl;
}>) {
    const { annotator, session, phone, control } = props;
    const { theme } = useUnistyles();
    const inputRef = React.useRef<MultiTextInputHandle>(null);
    const keepRef = React.useRef<HappierFocusable | null>(null);
    const panel = React.useMemo(() => resolveAgentInputPanelStyle(theme), [theme]);
    const elements = useImageAnnotatorState(annotator, (state) => state.document.marks.reduce((count, mark) => (mark.kind === 'element' ? count + 1 : count), 0));
    const shortcuts = useSettingsValues([
        'keyboardSingleKeyShortcutsEnabled',
        'keyboardShortcutOverridesV1', 'keyboardShortcutDisabledCommandIdsV1',
    ]);
    // Focus lands in the comment on the first frame (MIS §8b.1).
    React.useLayoutEffect(() => {
        inputRef.current?.focus();
    }, []);
    // The field keeps its keys, so Attach resolves the way the composer's send does.
    const onKeyPress: OnKeyPressCallback = (event) => {
        const action = resolveComposerSendShortcutAction(event, {
            keyboardSingleKeyShortcutsEnabled: shortcuts.keyboardSingleKeyShortcutsEnabled === true,
            keyboardShortcutOverridesV1: shortcuts.keyboardShortcutOverridesV1 ?? {},
            keyboardShortcutDisabledCommandIdsV1: shortcuts.keyboardShortcutDisabledCommandIdsV1 ?? [],
            hasSendableInput: true,
            sendActionDisabled: control.attach.busy,
            platformOS: Platform.OS,
        });
        if (action === 'sendAlternate') control.attach.onPress();
        return action !== null;
    };
    // The discard question lands on the choice that loses nothing (MIS §8b.7), once the word swap shows it.
    const confirming = control.confirming;
    React.useEffect(() => {
        if (!confirming) return undefined;
        let frame = 0;
        const land = () => {
            const node = keepRef.current;
            node?.focus();
            if (Platform.OS === 'web' && document.activeElement !== (node as unknown as Element)) frame = requestAnimationFrame(land);
        };
        frame = requestAnimationFrame(land);
        return () => cancelAnimationFrame(frame);
    }, [confirming]);
    return (
        <View style={panel} testID="browser-annotator-comment">
            <MultiTextInput
                ref={inputRef}
                onKeyPress={onKeyPress}
                value={control.comment}
                editable={!control.attach.busy}
                onChangeText={control.onCommentChange}
                onBlur={control.onCommentBlur}
                placeholder={t('browserContext.editor.commentPlaceholder')}
                placeholderTextColor={theme.colors.text.secondary}
                textStyle={styles.input as never}
                maxHeight={COMMENT_MAX_HEIGHT}
                paddingTop={theme.space.s8}
                paddingBottom={theme.space.s4}
                paddingLeft={theme.space.s6}
                paddingRight={theme.space.s6}
                accessibilityLabel={t('browserContext.editor.commentPlaceholder')}
                testID="browser-annotator-comment-input"
            />
            {phone && !confirming ? null : <WordCrossFade wordKey={confirming ? 'discard' : 'attach'} style={styles.rail}>
                {confirming ? (
                    <>
                        <Text variant="body" emphasis="medium" style={styles.prompt}>{t('files.annotate.discardPrompt')}</Text>
                        <TextLinkButton
                            label={t('files.annotate.keepEditing')}
                            tone="strong"
                            controlRef={(node) => { keepRef.current = node; }}
                            onPress={control.onKeepEditing}
                            testID="browser-annotator-keep"
                        />
                        <RoundButton
                            size="small"
                            capsuleHeight={ACTION_HEIGHT}
                            display="destructive"
                            title={t('files.annotate.discard')}
                            onPress={control.onDiscard}
                            testID="browser-annotator-discard"
                        />
                    </>
                ) : (
                    <>
                        <View style={styles.page}>
                            <Icon name="globe" size={14} color={theme.colors.text.tertiary} />
                            <Text variant="meta" numberOfLines={1} style={styles.pageLabel}>
                                {elements > 0
                                    ? `${session.pageLabel}  ·  ${t('browserContext.editor.elementCount', { count: elements })}`
                                    : session.pageLabel}
                            </Text>
                        </View>
                        <BrowserAnnotatorAttachButton attach={{ ...control.attach, showKey: true }} />
                    </>
                )}
            </WordCrossFade>}
        </View>
    );
}

export type BrowserAnnotatorStageControl = Readonly<{
    regionRef: React.RefObject<View | null>;
    pictureRef: React.RefObject<View | null>;
    cardRef: React.RefObject<View | null>;
    /** Where the live page stands under the stage, in the window (web). */
    readLiveRect: () => WindowFlightRect | null;
    comment: string;
    onCommentChange: (comment: string) => void;
    onCommentBlur: () => void;
    confirming: boolean;
    onKeepEditing: () => void;
    onDiscard: () => void;
    attach: BrowserAnnotatorAttachControl;
    close: () => void;
    /** Cancel's Escape layer; the bar and the stage provide it so their own layers answer first. */
    escapeScope: EscapeLayerScope;
}>;

/**
 * The moments around the still: settling in, leaving, the discard question and Attach. One owner, so × in
 * the chrome row, Esc and the card's own actions all take the same path.
 */
function useBrowserAnnotatorStageControl(input: Readonly<{
    annotator: ImageAnnotator | null;
    session: BrowserAnnotatorSession | null;
    /** Where the page is drawn in the region, when it doesn't fill it. */
    pageRect: PageRect | null;
}>): BrowserAnnotatorStageControl {
    const { annotator, session } = input;
    const pageRectRef = React.useRef(input.pageRect);
    pageRectRef.current = input.pageRect;
    const reducedMotion = useReducedMotionPreference();
    const regionRef = React.useRef<View | null>(null);
    const pictureRef = React.useRef<View | null>(null);
    const cardRef = React.useRef<View | null>(null);
    const [comment, setComment] = React.useState(session?.comment ?? '');
    const [confirming, setConfirming] = React.useState(false);
    const [attachingDraftIds, setAttachingDraftIds] = React.useState<ReadonlySet<string>>(() => new Set());
    const busy = session?.draftId !== undefined && attachingDraftIds.has(session.draftId);
    const leaving = React.useRef(false);
    const sessionRef = React.useRef(session);
    sessionRef.current = session;
    const commentRef = React.useRef(comment);
    commentRef.current = comment;

    // An agent's comment lands in the field; the person's typing writes the draft on blur and at Attach,
    // so a keystroke costs no Action. A new annotator starts from its own draft.
    React.useEffect(() => {
        setComment(session?.comment ?? '');
    }, [annotator, session?.comment]);

    const hasChanges = React.useCallback(() => {
        const document = annotator?.store.getState().document;
        return Boolean((document && !isEmptyEdit(document)) || commentRef.current.trim().length > 0);
    }, [annotator]);

    const readLiveRect = React.useCallback(() => {
        const region = regionRef.current as unknown as HTMLElement | null;
        if (!region) return null;
        const { x, y, width, height } = captureElementFlightRect(region);
        if (pageRectRef.current) return { ...pageRectRef.current, x: x + pageRectRef.current.x, y: y + pageRectRef.current.y };
        const page = sessionRef.current ? fitPicture(sessionRef.current.source, { width, height }) : { width, height };
        return { x: x + (width - page.width) / 2, y, ...page };
    }, []);

    const leave = React.useCallback(() => {
        if (leaving.current) return;
        leaving.current = true;
        const picture = pictureRef.current as unknown as HTMLElement | null;
        const live = readLiveRect();
        const done = () => {
            leaving.current = false;
            setConfirming(false);
            sessionRef.current?.onCancel();
        };
        if (Platform.OS !== 'web' || reducedMotion || !picture || !live) return done();
        (cardRef.current as unknown as HTMLElement | null)?.animate?.({ opacity: [1, 0] }, { duration: motionTokens.overlay.panel.exitMs, fill: 'forwards' });
        const flight = playElementRectDeparture(picture, live, {
            animationId: INSET_ANIMATION_ID,
            durationMs: motionTokens.inPlaceMorph.frameMs,
            easingCss: motionTokens.easingCss.standard,
        });
        if (!flight) return done();
        flight.onfinish = done;
        flight.oncancel = done;
        return undefined;
    }, [readLiveRect, reducedMotion]);

    const close = React.useCallback(() => {
        if (sessionRef.current?.heldPictureId) return sessionRef.current.onCancel();
        if (hasChanges()) setConfirming(true);
        else leave();
    }, [hasChanges, leave]);

    const escapeScope = useEscapeLayer({
        priority: ESCAPE_LAYER_PRIORITIES.modal,
        enabled: annotator !== null,
        allowEditableTarget: true,
        onEscape: () => {
            if (confirming) setConfirming(false);
            else close();
            return true;
        },
    });

    const attach = React.useCallback(() => {
        const current = sessionRef.current;
        if (!current?.onAttach || !current.draftId || attachingDraftIds.has(current.draftId)) return;
        const { draftId, onAttach, onCommentChange } = current;
        setAttachingDraftIds(ids => new Set(ids).add(draftId));
        const picture = pictureRef.current as unknown as HTMLElement | null;
        const ghost = !reducedMotion && Platform.OS === 'web' && picture ? createAttachGhost(picture) : null;
        void (async () => {
            try {
                if (onCommentChange && commentRef.current !== current.comment && !(await onCommentChange(commentRef.current)).ok) return;
                const { ok } = await onAttach();
                if (ok) ghost?.fly();
            } finally {
                ghost?.dispose();
                setAttachingDraftIds(ids => {
                    const pending = new Set(ids);
                    pending.delete(draftId);
                    return pending;
                });
            }
        })();
    }, [attachingDraftIds, reducedMotion]);

    const onCommentChange = React.useCallback((next: string) => {
        if (!busy) setComment(next);
    }, [busy]);
    return {
        regionRef, pictureRef, cardRef, readLiveRect, comment, confirming,
        onCommentChange,
        onCommentBlur: () => {
            const current = sessionRef.current;
            if (!busy && current && commentRef.current !== current.comment) void current.onCommentChange?.(commentRef.current);
        },
        onKeepEditing: () => setConfirming(false),
        onDiscard: leave,
        attach: { busy, onPress: attach },
        close,
        escapeScope,
    };
}

/** The annotator the shell draws, from the mounted session until there is none; another still doesn't take it down. */
export function useBrowserAnnotatorHost(session: BrowserAnnotatorSession | null, pageRect: PageRect | null) {
    const [mounted, onAnnotator] = React.useState<ImageAnnotator | null>(null);
    const annotator = session ? mounted : null;
    return { annotator, onAnnotator, control: useBrowserAnnotatorStageControl({ annotator, session, pageRect }) };
}

/**
 * Attach's flight (MIS §8b.5): the picture is copied before the commit takes it away, so the live page can
 * come back under the copy as it gathers and travels into the new tray thumbnail. Web only; a phone app
 * and reduced motion land in place.
 */
function createAttachGhost(picture: HTMLElement): Readonly<{ fly: () => void; dispose: () => void }> {
    const rect = captureElementFlightRect(picture);
    const copy = picture.cloneNode(true) as HTMLElement;
    let flying = false;
    return {
        fly() {
            const numbers = document.querySelectorAll<HTMLElement>('[data-testid^="agent-input-attachment-number"]');
            const target = numbers[numbers.length - 1]?.parentElement;
            if (!target) return;
            flying = true;
            const moment = motionTokens.successMoment;
            Object.assign(copy.style, {
                position: 'fixed', left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.width}px`, height: `${rect.height}px`,
                margin: '0', zIndex: '2147483000', pointerEvents: 'none',
            });
            document.body.appendChild(copy);
            const flight = playElementRectDeparture(copy, captureElementFlightRect(target), {
                animationId: INSET_ANIMATION_ID,
                durationMs: moment.gatherMs + moment.travelMs + moment.landMs,
                easingCss: motionTokens.easingCss.standard,
                fadeMs: moment.landMs,
            });
            if (flight) flight.onfinish = flight.oncancel = () => copy.remove();
            else copy.remove();
        },
        dispose() {
            if (!flying) copy.remove();
        },
    };
}

/**
 * Settle in (MIS §8b.1): the loaded still starts exactly on the live page's rect, so the first frame shows no change,
 * and insets to its fitted picture; the comment rises under it after the content delay.
 */
function useBrowserAnnotatorInset(control: BrowserAnnotatorStageControl, shown: boolean) {
    const reducedMotion = useReducedMotionPreference();
    const settled = React.useRef(false);
    React.useLayoutEffect(() => {
        if (settled.current || !shown || Platform.OS !== 'web') return;
        const node = control.pictureRef.current as unknown as HTMLElement | null;
        const region = control.regionRef.current as unknown as HTMLElement | null;
        const card = control.cardRef.current as unknown as HTMLElement | null;
        const live = control.readLiveRect();
        if (!node || !region || !live) return;
        settled.current = true;
        const timing = resolveInPlaceMorphTiming(reducedMotion);
        if (reducedMotion) {
            region.animate?.({ opacity: [0, 1] }, { duration: timing.coveredFadeMs });
            return;
        }
        playElementRectFlight(node, live, { animationId: INSET_ANIMATION_ID, durationMs: timing.frameMs });
        card?.animate?.(
            { opacity: [0, 1], transform: ['translateY(8px)', 'translateY(0)'] },
            { delay: timing.contentDelayMs, duration: motionTokens.overlay.panel.enterMs, easing: motionTokens.easingCss.standard, fill: 'backwards' },
        );
    }, [control.cardRef, control.pictureRef, control.readLiveRect, control.regionRef, reducedMotion, shown]);
}

const styles = StyleSheet.create((theme) => ({
    history: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s2 },
    phonePalette: { alignSelf: 'stretch' },
    grow: { flexGrow: 1 },
    paletteTrack: { flexGrow: 1, flexShrink: 1, minWidth: 0 },
    paletteContent: { flexGrow: 1, justifyContent: 'center' },
    stage: {
        ...StyleSheet.absoluteFill,
        alignItems: 'center',
        gap: theme.space.s12,
        padding: theme.space.s16,
        backgroundColor: theme.colors.surface.base,
    },
    stagePhone: {
        paddingVertical: theme.space.s12,
        paddingHorizontal: theme.space.s16,
        gap: theme.space.s8,
    },
    waiting: { opacity: 0 },
    pictureArea: {
        flex: 1,
        alignSelf: 'stretch',
        minHeight: 0,
    },
    pictureLayer: {
        ...StyleSheet.absoluteFill,
        alignItems: 'center',
        justifyContent: 'center',
    },
    picture: {
        overflow: 'hidden',
        borderRadius: theme.borderRadius.lg,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.border.default,
        ...shadowLevelStyle(theme.colors.shadowLevels[2]),
    },
    caption: {
        justifyContent: 'center',
    },
    input: {
        ...Typography.variant('reading'),
        color: theme.colors.text.primary,
    },
    rail: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        minHeight: ACTION_HEIGHT,
    },
    page: {
        flex: 1,
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
        paddingHorizontal: theme.space.s6,
    },
    pageLabel: {
        flexShrink: 1,
        color: theme.colors.text.tertiary,
    },
    prompt: {
        flex: 1,
        paddingHorizontal: theme.space.s6,
    },
}));
