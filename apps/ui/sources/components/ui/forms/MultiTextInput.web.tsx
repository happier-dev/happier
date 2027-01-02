import * as React from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { LayoutChangeEvent, TextStyle } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { useGlassBackedInk } from '@/components/ui/glass/glassBackedInk';
import { useLocalSetting } from '@/sync/store/settingsReadHooks';
import { handleWebAttachmentPaste } from '@/utils/files/handleWebAttachmentPaste';
import { extractWebAttachmentFilesFromDataTransfer } from '@/utils/files/webAttachmentDataTransfer';
import { useWebFileDropZone } from '@/hooks/ui/useWebFileDropZone.web';
import { normalizeKeyboardKeyPressEvent, type KeyPressEvent as KeyboardKeyPressEvent } from '@/keyboard/events';
import { requestOpenExternalUrl as openExternalUrl } from '@/utils/url/requestOpenExternalUrl';
import { recordLargeTextInputDiagnostic } from '@/utils/system/userInteractionDiagnostics';
import { TEXT_INPUT_LARGE_TEXT_CHANGE_DEBOUNCE_MS, containsLikelyNonWhitespace, isLargeTextInputValueLength } from './largeTextInputPolicy';
import { createComposerEditorController, type ComposerEditorDocument } from './composerEditor/composerEditorController.web';
import { ComposerChipView } from './composerEditor/ComposerChipView.web';
import { ComposerChipHoverCard, type ComposerChipHoverTarget } from './composerEditor/ComposerChipHoverCard.web';
import { useHoverPreviewPopover } from '@/components/ui/popover/useHoverPreviewPopover';
import { ensureReferenceChipStyles } from '@/components/ui/referenceChip/referenceChipStyles';
import { isUnrenderedLayoutBox } from '@/components/ui/presentation/retainedPresentationGeometry';
import { COMPOSER_EDITOR_CONTENT_STYLE, resolveComposerEditorHostStyle } from './composerEditor/composerEditorHostStyle.web';
import type { ComposerEditorCaretRect, ComposerEditorDecoration, ComposerEditorHistoryEffect, ComposerEditorReference } from './composerEditor/composerEditorTypes';
import { attachWebScrollReadingAnchor } from '@/components/ui/scroll/webScrollReadingAnchor';

export type { SupportedKey } from '@/keyboard/events';
export interface TextInputState { text: string; selection: { start: number; end: number } }
export type KeyPressEvent = KeyboardKeyPressEvent & Readonly<{ inputState?: TextInputState }>;
export type OnKeyPressCallback = (event: KeyPressEvent) => boolean;
export interface MultiTextInputHandle {
    setTextAndSelection: (text: string, selection: TextInputState['selection'], references?: readonly ComposerEditorReference[], history?: ComposerEditorHistoryEffect) => void;
    editAtSelection?: (edit: (state: TextInputState) => TextInputState) => boolean
        | ((signal: AbortSignal, canWrite: () => boolean) => Promise<boolean>);
    setSelection: (selection: { start: number; end: number }) => void;
    getText: () => string;
    flushPendingTextChange: (reason?: 'submit') => string;
    focus: () => void;
    blur: () => void;
    getCaretRect: () => ComposerEditorCaretRect | null;
    subscribeCaretRect: (listener: () => void) => () => void;
    offsetAtPoint: (point: Readonly<{ x: number; y: number }>) => Promise<number | null>;
    setDropCaret: (offset: number | null) => void;
}
export type MultiTextInputSubmitBehavior = 'newline' | 'submit' | 'blurAndSubmit';
export interface MultiTextInputProps {
    onAttachmentsDropped?: (drop: import('./nativeComposerInput').NativeComposerAttachmentDrop) => void;
    attachmentDropScope?: string;
    textStyle?: TextStyle;
    testID?: string;
    value: string;
    references?: readonly ComposerEditorReference[];
    decorations?: readonly ComposerEditorDecoration[];
    attachmentIds?: readonly string[];
    onReferencesChange?: (references: readonly ComposerEditorReference[]) => void;
    onReferencePress?: (ref: string) => void;
    onChangeText: (text: string) => void;
    placeholder?: string;
    placeholderTextColor?: string;
    maxHeight?: number;
    autoFocus?: boolean;
    editable?: boolean;
    paddingTop?: number;
    paddingBottom?: number;
    paddingLeft?: number;
    paddingRight?: number;
    onLayout?: (event: LayoutChangeEvent) => void;
    onKeyPress?: OnKeyPressCallback;
    onSelectionChange?: (selection: { start: number; end: number }) => void;
    onStateChange?: (state: TextInputState) => void;
    onContentHeightChange?: (height: number) => void;
    initialScrollY?: number;
    scrollRestoreToken?: string;
    onScrollYChange?: (scrollY: number) => void;
    onFocus?: () => void;
    onBlur?: () => void;
    submitBehavior?: MultiTextInputSubmitBehavior;
    onSubmitEditing?: () => void;
    accessibilityLabel?: string;
    accessibilityHint?: string;
    onFilesPasted?: (files: readonly File[]) => void;
    /** Receives normalized plain text at the real editor selection. Return true after consuming the paste. */
    onPasteText?: (text: string, range: TextInputState['selection']) => boolean;
    onFilesDropped?: (files: readonly File[]) => void;
    onFileDragActiveChange?: (active: boolean) => void;
    accessibilityRole?: 'combobox';
    accessibilityState?: Readonly<{ expanded?: boolean }>;
    'aria-haspopup'?: 'listbox';
    'aria-autocomplete'?: 'list';
    'aria-controls'?: string;
    'aria-activedescendant'?: string;
}

type Controller = ReturnType<typeof createComposerEditorController>;

/** A picture element rebuilt for the same source draws the same picture. */
function sameThumbnail(left: React.ReactNode, right: React.ReactNode): boolean {
    if (left === right) return true;
    if (!React.isValidElement<{ source?: { uri?: string } }>(left) || !React.isValidElement<{ source?: { uri?: string } }>(right)) return false;
    return left.type === right.type && left.props.source?.uri !== undefined && left.props.source?.uri === right.props.source?.uri;
}

function sameChipPresentation(left: ComposerEditorReference, right: ComposerEditorReference): boolean {
    return left.ref === right.ref && left.label === right.label && left.state === right.state
        && Boolean(left.onOpen) === Boolean(right.onOpen) && sameThumbnail(left.thumbnail, right.thumbnail);
}

function sameReferenceLayout(
    left: readonly ComposerEditorReference[] | undefined,
    right: readonly ComposerEditorReference[] | undefined,
): boolean {
    if (left === right) return true;
    const leftLength = left?.length ?? 0;
    const rightLength = right?.length ?? 0;
    if (leftLength !== rightLength) return false;
    if (leftLength === 0) return true;
    for (let index = 0; index < leftLength; index += 1) {
        const a = left![index]!;
        const b = right![index]!;
        if (a.ref !== b.ref || a.token !== b.token || a.label !== b.label || a.start !== b.start || a.end !== b.end || a.state !== b.state) {
            return false;
        }
    }
    return true;
}

function sameDecorationTreatment(
    left: ComposerEditorDecoration['treatment'],
    right: ComposerEditorDecoration['treatment'],
): boolean {
    if (left === right) return true;
    return typeof left === 'object' && typeof right === 'object'
        && left.kind === right.kind && left.url === right.url;
}

function sameDecorationLayout(
    left: readonly ComposerEditorDecoration[] | undefined,
    right: readonly ComposerEditorDecoration[] | undefined,
): boolean {
    if (left === right) return true;
    const leftLength = left?.length ?? 0;
    const rightLength = right?.length ?? 0;
    if (leftLength !== rightLength) return false;
    if (leftLength === 0) return true;
    for (let index = 0; index < leftLength; index += 1) {
        const a = left![index]!;
        const b = right![index]!;
        if (a.start !== b.start || a.end !== b.end || a.label !== b.label || !sameDecorationTreatment(a.treatment, b.treatment)) {
            return false;
        }
    }
    return true;
}

type MeasuredLayoutSnapshot = Readonly<{
    text: string;
    references: readonly ComposerEditorReference[] | undefined;
    decorations: readonly ComposerEditorDecoration[] | undefined;
    maxHeight: number | undefined;
    paddingTop: number | undefined;
    paddingBottom: number | undefined;
    paddingLeft: number | undefined;
    paddingRight: number | undefined;
    uiFontScale: unknown;
    fontSize: TextStyle['fontSize'];
    lineHeight: TextStyle['lineHeight'];
    fontFamily: TextStyle['fontFamily'];
    fontWeight: TextStyle['fontWeight'];
    letterSpacing: TextStyle['letterSpacing'];
    hasHeightListener: boolean;
}>;

function isSameLayoutSnapshot(a: MeasuredLayoutSnapshot | null, b: MeasuredLayoutSnapshot): boolean {
    return a !== null
        && a.text === b.text
        && sameReferenceLayout(a.references, b.references)
        && sameDecorationLayout(a.decorations, b.decorations)
        && a.maxHeight === b.maxHeight
        && a.paddingTop === b.paddingTop
        && a.paddingBottom === b.paddingBottom
        && a.paddingLeft === b.paddingLeft
        && a.paddingRight === b.paddingRight
        && a.uiFontScale === b.uiFontScale
        && a.fontSize === b.fontSize
        && a.lineHeight === b.lineHeight
        && a.fontFamily === b.fontFamily
        && a.fontWeight === b.fontWeight
        && a.letterSpacing === b.letterSpacing
        && a.hasHeightListener === b.hasHeightListener;
}

const EMPTY_REFERENCES: readonly ComposerEditorReference[] = [];
const EMPTY_DECORATIONS: readonly ComposerEditorDecoration[] = [];

export const MultiTextInput = React.forwardRef<MultiTextInputHandle, MultiTextInputProps>((props, ref) => {
    const { theme } = useUnistyles();
    const uiFontScale = useLocalSetting('uiFontScale');
    const uiFontScaleRef = React.useRef(uiFontScale);
    uiFontScaleRef.current = uiFontScale;
    const hostRef = React.useRef<HTMLDivElement>(null);
    const controllerRef = React.useRef<Controller | null>(null);
    const currentProps = React.useRef(props);
    currentProps.current = props;
    const pending = React.useRef<string | null>(null);
    const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const lastEmitted = React.useRef(props.value);
    const confirmed = React.useRef(true);
    const scrollRestoreKey = React.useRef<string | null>(null);
    const caretListeners = React.useRef(new Set<() => void>());
    const lastContentHeight = React.useRef<number | null>(null);
    const lastMeasuredLayout = React.useRef<MeasuredLayoutSnapshot | null>(null);
    const contentHeightRafId = React.useRef<number | null>(null);
    const buildLayoutSnapshot = (text: string): MeasuredLayoutSnapshot => {
        const latest = currentProps.current;
        return {
            text,
            references: latest.references,
            decorations: latest.decorations,
            maxHeight: latest.maxHeight,
            paddingTop: latest.paddingTop,
            paddingBottom: latest.paddingBottom,
            paddingLeft: latest.paddingLeft,
            paddingRight: latest.paddingRight,
            uiFontScale: uiFontScaleRef.current,
            fontSize: latest.textStyle?.fontSize,
            lineHeight: latest.textStyle?.lineHeight,
            fontFamily: latest.textStyle?.fontFamily,
            fontWeight: latest.textStyle?.fontWeight,
            letterSpacing: latest.textStyle?.letterSpacing,
            hasHeightListener: Boolean(latest.onContentHeightChange),
        };
    };
    // A chip's hover card is drawn here, in the input's own tree; chips report the pointer to it.
    const chipHover = useHoverPreviewPopover<ComposerChipHoverTarget>({ enabled: props.editable !== false });
    const chipHoverRef = React.useRef(chipHover);
    chipHoverRef.current = chipHover;
    const clearTimer = () => { if (timer.current !== null) clearTimeout(timer.current); timer.current = null; };
    const cancelScheduledContentHeightMeasure = () => {
        if (contentHeightRafId.current !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(contentHeightRafId.current);
        }
        contentHeightRafId.current = null;
    };
    const emit = (text: string) => {
        clearTimer(); pending.current = null; lastEmitted.current = text; confirmed.current = false;
        currentProps.current.onChangeText(text);
    };
    const flush = (reason?: 'submit'): string => {
        const text = controllerRef.current?.read().text ?? currentProps.current.value;
        const needsEmission = pending.current !== null || text !== lastEmitted.current;
        if (reason === 'submit' && (needsEmission || !confirmed.current)) {
            // Commit the last edit before Send can replace the controlled value in the same gesture.
            flushSync(() => { if (needsEmission) emit(text); });
        } else if (needsEmission) {
            emit(text);
        }
        return text;
    };
    const notifyCaret = () => { for (const listener of caretListeners.current) listener(); };
    const measureContentHeight = () => {
        cancelScheduledContentHeightMeasure();
        const onContentHeightChange = currentProps.current.onContentHeightChange;
        if (!onContentHeightChange) return;
        const host = hostRef.current;
        if (!host) return;
        if (typeof host.checkVisibility === 'function' && !host.checkVisibility()) return;
        const height = Math.ceil(host.scrollHeight);
        if (lastContentHeight.current !== height) {
            lastContentHeight.current = height;
            onContentHeightChange(height);
        }
    };
    const scheduleContentHeightMeasure = () => {
        if (!currentProps.current.onContentHeightChange) return;
        if (contentHeightRafId.current !== null) return;
        if (typeof requestAnimationFrame === 'function') {
            contentHeightRafId.current = requestAnimationFrame(() => {
                contentHeightRafId.current = null;
                measureContentHeight();
            });
        } else {
            measureContentHeight();
        }
    };
    const reportState = (document: ComposerEditorDocument, changed: boolean, composing: boolean) => {
        const latest = currentProps.current;
        const dom = controllerRef.current?.editor.view.dom;
        if (dom) {
            if (document.text.length === 0) dom.setAttribute('data-empty', 'true');
            else dom.removeAttribute('data-empty');
        }
        // Only document edits can change content height; coalesce host.scrollHeight reads to
        // at most one animation frame so typing never forces synchronous layout reflow.
        if (changed) {
            lastMeasuredLayout.current = buildLayoutSnapshot(document.text);
            scheduleContentHeightMeasure();
        }
        // Uncommitted IME text stays inside the editor: reporting every pinyin/kana update
        // re-rendered the composer and wrote the draft per composition keystroke. The controller
        // settles the composition with one committed report. The exception is crossing the send
        // button's emptiness edge (`resolveLiveInputTextStatus().hasText`): Gboard composes every
        // word, so holding the first word into an empty field would keep send disabled.
        if (composing) {
            const parentText = pending.current ?? lastEmitted.current;
            if (!changed || containsLikelyNonWhitespace(document.text) === containsLikelyNonWhitespace(parentText)) return;
        }
        // Text the parent already holds is not re-emitted: it would never be confirmed by a
        // differing `value`, leaving the next genuine external value misread as stale.
        if (changed && (pending.current !== null || document.text !== lastEmitted.current)) {
            // Publish text before its offsets, as on native. If bindings move, the parent
            // needs the corresponding text now, even when large text would usually be deferred.
            if (isLargeTextInputValueLength(document.text.length) && sameReferenceLayout(latest.references, document.references)) {
                pending.current = document.text; clearTimer();
                timer.current = setTimeout(() => { if (pending.current !== null) emit(pending.current); }, TEXT_INPUT_LARGE_TEXT_CHANGE_DEBOUNCE_MS);
            } else emit(document.text);
            recordLargeTextInputDiagnostic({ phase: 'web-change', platform: 'web', surface: 'agentInput',
                textLength: document.text.length, selection: document.selection, valueLength: latest.value.length,
                liveTextLength: document.text.length, pendingTextLength: pending.current?.length });
        }
        const inputState = { text: document.text, selection: document.selection };
        latest.onStateChange?.(inputState);
        if (changed) latest.onReferencesChange?.(document.references);
        latest.onSelectionChange?.(document.selection);
    };
    const makeOptions = () => ({
        text: currentProps.current.value,
        references: currentProps.current.references ?? EMPTY_REFERENCES,
        decorations: currentProps.current.decorations ?? EMPTY_DECORATIONS,
        attachmentIds: currentProps.current.attachmentIds,
        editable: currentProps.current.editable,
        onChange: (document: ComposerEditorDocument, composing: boolean) => reportState(document, true, composing),
        onSelection: (document: ComposerEditorDocument, composing: boolean) => reportState(document, false, composing),
        onCaretChange: notifyCaret,
        onFocus: () => currentProps.current.onFocus?.(),
        onBlur: () => currentProps.current.onBlur?.(),
        onOpenLink: (url: string) => { void openExternalUrl(url); },
        onKeyDown: (event: KeyboardEvent, document: ComposerEditorDocument) => {
            const latest = currentProps.current;
            const shortcutCandidate = (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)
                && !event.getModifierState('AltGraph');
            const normalized = normalizeKeyboardKeyPressEvent(event, shortcutCandidate);
            if (normalized && latest.onKeyPress?.({ ...normalized, inputState: { text: document.text, selection: document.selection } })) return true;
            if (event.key === 'Enter' && !event.shiftKey && (latest.submitBehavior === 'submit' || latest.submitBehavior === 'blurAndSubmit')) {
                flush('submit'); latest.onSubmitEditing?.();
                if (latest.submitBehavior === 'blurAndSubmit') controllerRef.current?.editor.view.dom.blur();
                return true;
            }
            return false;
        },
        onPasteFiles: (event: ClipboardEvent) => {
            const { onFilesPasted } = currentProps.current;
            if (!onFilesPasted) return false;
            return handleWebAttachmentPaste(event, (files) => {
                if (currentProps.current.onFilesPasted === onFilesPasted
                    && currentProps.current.editable !== false
                    && controllerRef.current?.editor.view.dom.isConnected) onFilesPasted(files);
            });
        },
        onPasteText: (text: string, range: TextInputState['selection']) => currentProps.current.onPasteText?.(text, range) ?? false,
        renderChip: (host: HTMLElement, reference: ComposerEditorReference, selected: boolean, remove: () => void) => {
            const root = createRoot(host);
            let current: ComposerChipHoverTarget | null = null;
            let shown: Readonly<{ reference: ComposerEditorReference; selected: boolean }> | null = null;
            const removeFromMessage = () => { chipHoverRef.current.close(); remove(); };
            const openCurrent = () => current?.open?.();
            const render = (reference: ComposerEditorReference, selected: boolean) => {
                const open = reference.onOpen
                    ? () => reference.onOpen?.(host)
                    : currentProps.current.onReferencePress ? () => currentProps.current.onReferencePress?.(reference.ref) : undefined;
                current = { element: host, reference, ...(open ? { open } : {}), remove: removeFromMessage };
                // Every document update refreshes every chip; draw again only when what it shows changed.
                if (shown && shown.selected === selected && sameChipPresentation(shown.reference, reference)) return;
                shown = { reference, selected };
                root.render(<ComposerChipView reference={reference} selected={selected} onOpen={open ? openCurrent : undefined} onRemove={removeFromMessage} />);
            };
            const enter = () => { if (current) chipHoverRef.current.triggerHoverProps(current)?.onPointerEnter(); };
            const leave = () => { chipHoverRef.current.triggerHoverProps(current!)?.onPointerLeave(); };
            host.addEventListener('pointerenter', enter);
            host.addEventListener('pointerleave', leave);
            render(reference, selected);
            return {
                update: render,
                destroy: () => {
                    host.removeEventListener('pointerenter', enter);
                    host.removeEventListener('pointerleave', leave);
                    if (chipHoverRef.current.target?.element === host) chipHoverRef.current.close();
                    queueMicrotask(() => root.unmount());
                },
            };
        },
    });
    React.useLayoutEffect(() => {
        if (!hostRef.current) return;
        ensureReferenceChipStyles();
        const controller = createComposerEditorController(hostRef.current, makeOptions());
        controllerRef.current = controller;
        const host = hostRef.current;
        const dom = controller.editor.view.dom;
        const onScroll = () => { currentProps.current.onScrollYChange?.(host.scrollTop); notifyCaret(); };
        host.addEventListener('scroll', onScroll);
        // A hidden retained pane reports every observed box 0×0; its content height did not change.
        // Skip layout reads when no listener is subscribed, and skip scrollHeight on ancestor-only resizes.
        const observer = typeof ResizeObserver === 'function' ? new ResizeObserver((entries) => {
            const hasHeightListener = Boolean(currentProps.current.onContentHeightChange);
            const hasCaretListeners = caretListeners.current.size > 0;
            if (!hasHeightListener && !hasCaretListeners) return;
            if (isUnrenderedLayoutBox(host, host.offsetWidth, host.offsetHeight)) return;
            const hasEntries = Array.isArray(entries) && entries.length > 0;
            if (!hasEntries || entries.some((entry) => entry.target === host)) {
                if (hasHeightListener) measureContentHeight();
            }
            if (hasCaretListeners) notifyCaret();
        }) : null;
        for (let node: Element | null = host; node && observer; node = node.parentElement) observer.observe(node);
        Object.assign(dom.style, COMPOSER_EDITOR_CONTENT_STYLE);
        // A long prompt scrolls in this host. A width change (phone ↔ wide) reflows its lines; the one
        // reading-anchor owner keeps the words the person is at in place instead of the raw offset.
        type AnchorInput = Parameters<typeof attachWebScrollReadingAnchor>[0];
        const detachReadingAnchor = attachWebScrollReadingAnchor({
            scroller: host as unknown as AnchorInput['scroller'],
            content: dom,
            win: window as unknown as AnchorInput['win'],
        });
        if (currentProps.current.autoFocus) dom.focus();
        lastMeasuredLayout.current = buildLayoutSnapshot(controller.read().text);
        scheduleContentHeightMeasure();
        notifyCaret();
        return () => {
            clearTimer(); cancelScheduledContentHeightMeasure(); pending.current = null; host.removeEventListener('scroll', onScroll);
            detachReadingAnchor();
            observer?.disconnect(); controller.destroy(); controllerRef.current = null;
        };
    }, []);
    React.useLayoutEffect(() => {
        const controller = controllerRef.current;
        if (!controller) return;
        const live = controller.read().text;
        if (props.value === lastEmitted.current) confirmed.current = true;
        // Live text ahead of our own confirmed emission is a held IME composition, not an
        // external value: adopting it would replay the older text when the composition settles.
        const stale = props.value !== live
            && (!confirmed.current || pending.current !== null || props.value === lastEmitted.current);
        if (!stale) {
            const external = live !== props.value;
            controller.update(makeOptions());
            if (external) { clearTimer(); pending.current = null; lastEmitted.current = props.value; scrollRestoreKey.current = null; }
        }
        const dom = controller.editor.view.dom;
        const attributes: Record<string, string | undefined> = {
            'data-testid': props.testID, 'data-placeholder': props.placeholder,
            'aria-label': props.accessibilityLabel, 'aria-description': props.accessibilityHint,
            // aria-multiline belongs to a textbox; a combobox does not allow it (axe aria-allowed-attr).
            role: props.accessibilityRole ?? 'textbox', 'aria-multiline': props.accessibilityRole === undefined ? 'true' : undefined,
            'aria-expanded': props.accessibilityState?.expanded === undefined ? undefined : String(props.accessibilityState.expanded),
            'aria-haspopup': props['aria-haspopup'], 'aria-autocomplete': props['aria-autocomplete'],
            'aria-controls': props['aria-controls'], 'aria-activedescendant': props['aria-activedescendant'],
            autocapitalize: 'sentences', autocorrect: 'on', autocomplete: 'off',
            'data-empty': controller.read().text.length === 0 ? 'true' : undefined,
        };
        // Every render reaches here; unchanged attributes are not rewritten.
        for (const [name, value] of Object.entries(attributes)) {
            if (value === undefined) { if (dom.hasAttribute(name)) dom.removeAttribute(name); }
            else if (dom.getAttribute(name) !== value) dom.setAttribute(name, value);
        }
        let scrollRestored = false;
        if (!controller.editor.view.composing && props.initialScrollY !== undefined && Number.isFinite(props.initialScrollY) && props.initialScrollY >= 0) {
            const key = props.scrollRestoreToken ?? `scroll:${props.initialScrollY}`;
            if (scrollRestoreKey.current !== key) {
                hostRef.current!.scrollTop = props.initialScrollY;
                scrollRestoreKey.current = key;
                scrollRestored = true;
            }
        }
        const nextLayout = buildLayoutSnapshot(controller.read().text);
        if (!isSameLayoutSnapshot(lastMeasuredLayout.current, nextLayout)) {
            lastMeasuredLayout.current = nextLayout;
            scheduleContentHeightMeasure();
            notifyCaret();
        } else if (scrollRestored) {
            notifyCaret();
        }
    });
    React.useImperativeHandle(ref, () => ({
        setTextAndSelection: (text, selection, references, history) => { controllerRef.current?.setTextAndSelection(text, selection, references, history); flush(); },
        editAtSelection: edit => {
            const controller = controllerRef.current;
            if (!controller) return false;
            return controller.afterComposition(() => {
                if (controllerRef.current !== controller || currentProps.current.editable === false) return false;
                const next = edit(controller.read());
                if (!controller.setTextAndSelection(next.text, next.selection)) return false;
                flush();
                return true;
            });
        },
        setSelection: selection => { if (controllerRef.current?.read().text === currentProps.current.value) controllerRef.current.setSelection(selection); },
        getText: () => controllerRef.current?.read().text ?? currentProps.current.value,
        flushPendingTextChange: flush,
        // The editor's own focus keeps its selection (a restored caret) instead of the browser's
        // default caret, then brings that caret into view.
        focus: () => {
            const view = controllerRef.current?.editor.view;
            if (!view) return;
            view.focus();
            view.dispatch(view.state.tr.scrollIntoView());
        },
        blur: () => controllerRef.current?.editor.view.dom.blur(),
        getCaretRect: () => controllerRef.current?.getCaretRect() ?? null,
        subscribeCaretRect: listener => { caretListeners.current.add(listener); return () => { caretListeners.current.delete(listener); }; },
        offsetAtPoint: async point => controllerRef.current?.offsetAtPoint(point) ?? null,
        setDropCaret: offset => controllerRef.current?.setDropCaret(offset),
    }), []);
    useWebFileDropZone({
        hostRef, present: Boolean(props.onFilesDropped), enabled: props.editable !== false && Boolean(props.onFilesDropped),
        onFileDragActiveChange: props.onFileDragActiveChange,
        onFilesDropped: event => {
            const files = extractWebAttachmentFilesFromDataTransfer(event.dataTransfer);
            if (files.length > 0) currentProps.current.onFilesDropped?.(files);
        },
    });
    const placeholderInk = useGlassBackedInk()(props.placeholderTextColor ?? theme.colors.input.placeholder);
    const style = resolveComposerEditorHostStyle({
        theme, uiFontScale, textStyle: props.textStyle, placeholderInk,
        paddingTop: props.paddingTop, paddingBottom: props.paddingBottom, paddingLeft: props.paddingLeft, paddingRight: props.paddingRight,
        maxHeight: props.maxHeight,
    });
    const hoveredChip = chipHover.mode !== 'closed' ? chipHover.target : null;
    return <>
        <div ref={hostRef} data-composer-editor="" data-testid={props.testID ? `${props.testID}-viewport` : undefined} style={style} />
        {hoveredChip ? <ComposerChipHoverCard target={hoveredChip} panelHoverProps={chipHover.panelHoverProps} onRequestClose={chipHover.close} /> : null}
    </>;
});
MultiTextInput.displayName = 'MultiTextInput';
