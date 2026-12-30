import { terminalArrowSequence } from '../embedded/keys/terminalKeyInput';
import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import type { FitAddon } from '@xterm/addon-fit';
import type { EmbeddedTerminalRendererHandle, EmbeddedTerminalRendererResource, FindEngine, EmbeddedTerminalCursorRow, EmbeddedTerminalWriteOptions } from '../embedded/embeddedTerminalRendererHandle';
import { Terminal } from '@xterm/xterm';
import { XtermRetainedResource } from './retainedResource';

import { ensureXtermStylesheet } from './ensureXtermStylesheet.web';
import { XTERM_READABILITY_OPTIONS } from './readability';
import { applyXtermCursorInputPolicy, registerXtermReadOnlyCursorPolicy, resolveXtermCursorAppearance } from './cursorAppearance';
import { useGlassSurfaceColor } from '@/components/ui/glass/useGlassSurfaceColor';
import {
    buildTerminalRendererInteractionContract,
    readRendererSelection,
    resolveRendererCommittedInput,
    shouldConsumeTerminalControlSequence,
    shouldRendererCaptureKeyboard,
} from '@/components/terminal/interaction/rendererContract';
import {
    createXtermFitAddon,
    loadXtermSearchAddon,
    loadXtermWebLinksAddon,
    tryLoadXtermWebglAddon,
    type XtermWebglAttachment,
} from './addons';
import { resolveXtermFindColors } from './findColors';
import {
    buildXtermWriteCompleteEvent,
    copyTerminalBytes,
    decodeTerminalBytesForPreview,
    estimateUtf8ByteLength,
    type XtermWriteBytesInput,
    type XtermWriteCompleteEvent,
} from './bytes';
import {
    createXtermWriteQueue,
    DEFAULT_XTERM_MAX_PENDING_WRITE_BYTES,
    type XtermRejectedWrite,
    type XtermWriteQueue,
} from './writeQueue';

export type XtermTerminalHandle = Pick<EmbeddedTerminalRendererHandle,
    'captureResource' | 'restoreResource' | 'hasRetainedOutput'>
    & Required<Pick<EmbeddedTerminalRendererHandle, 'sendArrow'>> & Readonly<{
    find?: FindEngine;
    write: (data: string, options?: EmbeddedTerminalWriteOptions) => boolean;
    writeBytes: (input: XtermWriteBytesInput) => boolean | Readonly<{ status: 'queued' }>;
    clear: () => void;
    focus: () => void;
    hasSelection: () => boolean;
    getSelectionText: () => string;
    /** The user's selected buffer rows and the selection's on-screen box (window coordinates), or null (none, or a Find match). */
    getSelectionRange?: () => XtermSelectionRange | null;
}>;

export type XtermSelectionRange = Readonly<{
    startRow: number;
    endRow: number;
    rect: Readonly<{ x: number; y: number; width: number; height: number }>;
}>;

export type XtermTerminalViewProps = Readonly<{
    /** The controller's already-authorized parsed renderer, adopted before activation reports ready. */
    retainedResource?: EmbeddedTerminalRendererResource;
    onFindEngine?: (engine: FindEngine | null) => void;
    onInput: (data: string) => void;
    onPaste?: (data: string) => void | Promise<unknown>;
    onCopySelection?: (text: string) => void;
    onSelectionChange?: () => void;
    onLink?: (url: string) => void;
    onBell?: (label: string) => void;
    onResize: (cols: number, rows: number) => void;
    onReady: (cols: number, rows: number) => void;
    onWriteComplete?: (event: XtermWriteCompleteEvent) => void;
    onWriteRejected?: (event: XtermRejectedWrite) => void;
    onCursorRowChange?: (row: EmbeddedTerminalCursorRow | null) => void;
    /** Height in px the retained output needs: down to its last non-empty line or the cursor row, whichever is lower. */
    onContentHeightChange?: (height: number) => void;
    maxPendingWriteBytes?: number;
    fontSize: number;
    autoFocus?: boolean;
    readOnly?: boolean;
    lineHeight?: number;
    testID?: string;
}>;

const DEFAULT_FONT_FAMILY =
    'Menlo, ui-monospace, SFMono-Regular, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';

const OUTPUT_PREVIEW_MAX_CHARS = 4096;
const READY_FIT_RETRY_DELAY_MS = 25;
const READY_FIT_MAX_RETRIES = 40;
const DISPOSE_AFTER_UNMOUNT_DELAY_MS = 50;
const XTERM_INTERACTION_CONTRACT = buildTerminalRendererInteractionContract('xterm-web');

type TerminalWithInternalRenderer = Terminal & Readonly<{
    _core?: Readonly<{
        _renderService?: Readonly<{
            _renderer?: Readonly<{
                value?: unknown;
            }>;
        }>;
    }>;
}>;

type TerminalWithInternalViewport = Terminal & {
    _core?: {
        viewport?: {
            syncScrollArea?: (...args: unknown[]) => void;
        };
    };
};

function isXtermRendererReady(term: Terminal | null): boolean {
    const renderer = (term as TerminalWithInternalRenderer | null)?._core?._renderService?._renderer?.value;
    return renderer != null;
}

function suppressQueuedXtermViewportSync(term: Terminal): void {
    const viewport = (term as TerminalWithInternalViewport)._core?.viewport;
    if (typeof viewport?.syncScrollArea !== 'function') {
        return;
    }
    viewport.syncScrollArea = () => {};
}

const XTERM_TRANSPARENT_BACKGROUND = '#00000000';

export const XtermTerminalView = React.forwardRef<XtermTerminalHandle, XtermTerminalViewProps>(function XtermTerminalView(
    props,
    ref,
) {
    const { theme } = useUnistyles();
    // The pane frame already paints the content material (glass or solid) behind the terminal, so the
    // terminal paints none of its own. xterm resolves the CSS keyword `transparent` to opaque black (its
    // WebGL clear), which hides the foreground ink on a light page; an explicit zero-alpha colour stays
    // transparent. `ensureXtermStylesheet` clears the black that xterm's own sheet gives its viewport.
    const backgroundColor = XTERM_TRANSPARENT_BACKGROUND;
    const selectionBackgroundColor = useGlassSurfaceColor(theme.colors.surface.selected, 'content', false);
    const backgroundColorRef = React.useRef(backgroundColor);
    backgroundColorRef.current = backgroundColor;
    const selectionBackgroundColorRef = React.useRef(selectionBackgroundColor);
    selectionBackgroundColorRef.current = selectionBackgroundColor;
    const containerRef = React.useRef<HTMLDivElement | null>(null);
    const terminalRef = React.useRef<Terminal | null>(null);
    const resourceRef = React.useRef<XtermRetainedResource | null>(null);
    const activeHostRef = React.useRef<HTMLDivElement | null>(null);
    const currentPropsRef = React.useRef<XtermTerminalViewProps | null>(props);
    currentPropsRef.current = props;
    const detachedRef = React.useRef(false);
    const pendingWritesRef = React.useRef(0);
    const settledWaitersRef = React.useRef<Array<() => void>>([]);
    const completePendingWrite = React.useCallback(() => {
        pendingWritesRef.current = Math.max(0, pendingWritesRef.current - 1);
        if (pendingWritesRef.current === 0) {
            if (detachedRef.current) {
                onWriteCompleteRef.current = undefined;
            }
            for (const resolve of settledWaitersRef.current.splice(0)) resolve();
        }
    }, []);
    const readOnlyRef = React.useRef(props.readOnly === true);
    readOnlyRef.current = props.readOnly === true;
    const findRef = React.useRef<ReturnType<typeof loadXtermSearchAddon> | null>(null);
    const onFindEngineRef = React.useRef(props.onFindEngine);
    onFindEngineRef.current = props.onFindEngine;
    const fitAddonRef = React.useRef<FitAddon | null>(null);
    const writeQueueRef = React.useRef<XtermWriteQueue | null>(null);
    const replayWritesInFlightRef = React.useRef(0);
    const resizeTimeoutRef = React.useRef<number | null>(null);
    const readyFitRetryTimeoutRef = React.useRef<number | null>(null);
    const readyFitRetryCountRef = React.useRef(0);
    const didReportReadyRef = React.useRef(false);
    const lastReportedSizeRef = React.useRef<{ cols: number; rows: number } | null>(null);

    const autoFocusRef = React.useRef(props.autoFocus !== false);
    autoFocusRef.current = props.autoFocus !== false;
    const onInputRef = React.useRef(props.onInput);
    const onPasteRef = React.useRef(props.onPaste);
    const onCopySelectionRef = React.useRef(props.onCopySelection);
    const onSelectionChangeRef = React.useRef(props.onSelectionChange);
    onSelectionChangeRef.current = props.onSelectionChange;
    const onLinkRef = React.useRef(props.onLink);
    const onBellRef = React.useRef(props.onBell);
    const onResizeRef = React.useRef(props.onResize);
    const onReadyRef = React.useRef(props.onReady);
    const onWriteCompleteRef = React.useRef(props.onWriteComplete);
    const onWriteRejectedRef = React.useRef(props.onWriteRejected);
    const onCursorRowChangeRef = React.useRef(props.onCursorRowChange);
    onCursorRowChangeRef.current = props.onCursorRowChange;
    const onContentHeightChangeRef = React.useRef(props.onContentHeightChange);
    onContentHeightChangeRef.current = props.onContentHeightChange;
    const maxPendingWriteBytesRef = React.useRef(props.maxPendingWriteBytes ?? DEFAULT_XTERM_MAX_PENDING_WRITE_BYTES);
    onInputRef.current = props.onInput;
    onPasteRef.current = props.onPaste;
    onCopySelectionRef.current = props.onCopySelection;
    onLinkRef.current = props.onLink;
    onBellRef.current = props.onBell;
    onResizeRef.current = props.onResize;
    onReadyRef.current = props.onReady;
    onWriteCompleteRef.current = props.onWriteComplete;
    onWriteRejectedRef.current = props.onWriteRejected;
    maxPendingWriteBytesRef.current = props.maxPendingWriteBytes ?? DEFAULT_XTERM_MAX_PENDING_WRITE_BYTES;

    const writeRafRef = React.useRef<number | null>(null);

    const outputPreviewRef = React.useRef('');
    const outputPreviewDirtyRef = React.useRef(false);
    const pendingPreviewChunksRef = React.useRef<Array<string | Uint8Array>>([]);
    const pendingPreviewApproxBytesRef = React.useRef(0);
    const screenElementRef = React.useRef<Element | null>(null);
    const layoutGeometryRef = React.useRef<Readonly<{ rows: number; rowHeight: number; screenTopOffset: number }> | null>(null);
    const lastReportedContentHeightRef = React.useRef<number | null>(null);

    const resetWriteState = React.useCallback(() => {
        writeQueueRef.current?.clear();
        pendingWritesRef.current = 0;
        for (const resolve of settledWaitersRef.current.splice(0)) resolve();
        outputPreviewRef.current = '';
        outputPreviewDirtyRef.current = false;
        pendingPreviewChunksRef.current = [];
        pendingPreviewApproxBytesRef.current = 0;
        if (containerRef.current) {
            containerRef.current.removeAttribute('data-happier-terminal-text');
        }
        activeHostRef.current?.removeAttribute('data-happier-terminal-text');
        if (writeRafRef.current !== null && typeof window !== 'undefined') {
            window.cancelAnimationFrame(writeRafRef.current);
        }
        writeRafRef.current = null;
    }, []);

    const materializeOutputPreview = React.useCallback(() => {
        const chunks = pendingPreviewChunksRef.current;
        if (chunks.length === 0) return;
        pendingPreviewChunksRef.current = [];
        pendingPreviewApproxBytesRef.current = 0;

        // Walk backwards so we only decode/keep the trailing window needed for OUTPUT_PREVIEW_MAX_CHARS.
        const maxTailBytes = OUTPUT_PREVIEW_MAX_CHARS * 4;
        const decodedParts: string[] = [];
        let collectedChars = 0;
        for (let i = chunks.length - 1; i >= 0 && collectedChars < OUTPUT_PREVIEW_MAX_CHARS; i -= 1) {
            const chunk = chunks[i]!;
            const text = typeof chunk === 'string'
                ? (chunk.length > OUTPUT_PREVIEW_MAX_CHARS ? chunk.slice(chunk.length - OUTPUT_PREVIEW_MAX_CHARS) : chunk)
                : decodeTerminalBytesForPreview(chunk, maxTailBytes);
            if (!text) continue;
            decodedParts.push(text);
            collectedChars += text.length;
        }
        decodedParts.reverse();
        const appended = decodedParts.join('');
        const nextPreview = collectedChars >= OUTPUT_PREVIEW_MAX_CHARS
            ? appended
            : outputPreviewRef.current + appended;
        outputPreviewRef.current = nextPreview.length > OUTPUT_PREVIEW_MAX_CHARS
            ? nextPreview.slice(nextPreview.length - OUTPUT_PREVIEW_MAX_CHARS)
            : nextPreview;
    }, []);

    const applyOutputPreviewAttribute = React.useCallback(() => {
        if (!outputPreviewDirtyRef.current) {
            return;
        }
        const container = activeHostRef.current ?? containerRef.current;
        if (!container) {
            return;
        }
        materializeOutputPreview();
        outputPreviewDirtyRef.current = false;
        container.setAttribute('data-happier-terminal-text', outputPreviewRef.current);
    }, [materializeOutputPreview]);

    const flushWrites = React.useCallback(() => {
        writeQueueRef.current?.flush();
    }, [applyOutputPreviewAttribute]);

    const scheduleFlushWrites = React.useCallback(() => {
        if (writeRafRef.current !== null) {
            return;
        }
        if (typeof window !== 'undefined') {
            writeRafRef.current = window.requestAnimationFrame(() => {
                writeRafRef.current = null;
                applyOutputPreviewAttribute();
                flushWrites();
            });
        } else {
            applyOutputPreviewAttribute();
            flushWrites();
        }
    }, [applyOutputPreviewAttribute, flushWrites]);

    const ensureWriteQueue = React.useCallback(() => {
        if (writeQueueRef.current) {
            return writeQueueRef.current;
        }
        writeQueueRef.current = createXtermWriteQueue({
            canWrite: () => terminalRef.current !== null,
            write: (data, callback, options) => {
                const term = terminalRef.current;
                if (!term) return;
                const replay = options?.intent === 'replay';
                if (replay) replayWritesInFlightRef.current += 1;
                term.write(data, () => {
                    if (replay && terminalRef.current === term) replayWritesInFlightRef.current -= 1;
                    callback();
                });
            },
            schedule: () => scheduleFlushWrites(),
            maxPendingBytes: maxPendingWriteBytesRef.current,
            onReject: (event) => onWriteRejectedRef.current?.(event),
            coalesce: true,
        });
        return writeQueueRef.current;
    }, [scheduleFlushWrites]);

    const appendOutputPreview = React.useCallback((data: string | Uint8Array) => {
        const size = typeof data === 'string' ? data.length : data.byteLength;
        if (size === 0) {
            return;
        }
        const chunks = pendingPreviewChunksRef.current;
        const maxRetainedBytes = OUTPUT_PREVIEW_MAX_CHARS * 4;
        if (size >= maxRetainedBytes) {
            pendingPreviewChunksRef.current = [data];
            pendingPreviewApproxBytesRef.current = size;
            outputPreviewRef.current = '';
        } else {
            chunks.push(data);
            pendingPreviewApproxBytesRef.current += size;
            // Drop older queued chunks once the pending tail already exceeds the preview budget.
            if (chunks.length > 16 && pendingPreviewApproxBytesRef.current > maxRetainedBytes * 2) {
                let keptBytes = 0;
                let keepFrom = chunks.length;
                while (keepFrom > 0 && keptBytes < maxRetainedBytes) {
                    keepFrom -= 1;
                    const entry = chunks[keepFrom]!;
                    keptBytes += typeof entry === 'string' ? entry.length : entry.byteLength;
                }
                pendingPreviewChunksRef.current = chunks.slice(keepFrom);
                pendingPreviewApproxBytesRef.current = keptBytes;
                outputPreviewRef.current = '';
            }
        }
        outputPreviewDirtyRef.current = true;
    }, []);

    const enqueueWrite = React.useCallback((data: string, options?: EmbeddedTerminalWriteOptions) => {
        if (!data) {
            return true;
        }
        pendingWritesRef.current += 1;
        const accepted = ensureWriteQueue().enqueue({
            data,
            byteLength: estimateUtf8ByteLength(data),
            options,
            onComplete: completePendingWrite,
        });
        if (!accepted) {
            completePendingWrite();
            return false;
        }
        appendOutputPreview(data);
        // Retained hydration is already available. Submit it now rather than waiting
        // for the live-output batching frame before xterm's own asynchronous parser.
        if (options?.intent === 'replay') {
            applyOutputPreviewAttribute();
            ensureWriteQueue().flush();
        }
        return true;
    }, [appendOutputPreview, applyOutputPreviewAttribute, completePendingWrite, ensureWriteQueue]);

    const enqueueWriteBytes = React.useCallback((input: XtermWriteBytesInput) => {
        if (input.bytes.byteLength === 0) {
            return true;
        }
        const bytes = copyTerminalBytes(input.bytes);
        const completion = buildXtermWriteCompleteEvent({ ...input, bytes });
        pendingWritesRef.current += 1;
        const accepted = ensureWriteQueue().enqueue({
            data: bytes,
            byteLength: bytes.byteLength,
            onComplete: () => {
                onWriteCompleteRef.current?.(completion);
                completePendingWrite();
            },
        });
        if (!accepted) {
            completePendingWrite();
            return false;
        }
        appendOutputPreview(bytes);
        // The stream already waits for this parser completion before sending
        // the next frame. A separate animation-frame wait paces retained replay.
        ensureWriteQueue().flush();
        return { status: 'queued' } as const;
    }, [appendOutputPreview, completePendingWrite, ensureWriteQueue]);

    const reportSize = React.useCallback((cols: number, rows: number, _kind: 'ready' | 'resize') => {
        const host = activeHostRef.current ?? containerRef.current;
        host?.setAttribute('data-happier-terminal-cols', String(cols));
        host?.setAttribute('data-happier-terminal-rows', String(rows));
        const previous = lastReportedSizeRef.current;
        if (!previous || previous.cols !== cols || previous.rows !== rows) {
            lastReportedSizeRef.current = { cols, rows };
            onResizeRef.current(cols, rows);
        }
        if (!didReportReadyRef.current) {
            didReportReadyRef.current = true;
            onReadyRef.current(cols, rows);
        }
    }, []);

    const fitTerminal = React.useCallback((kind: 'ready' | 'resize') => {
        const fitAddon = fitAddonRef.current;
        const term = terminalRef.current;
        const container = containerRef.current;
        if (!fitAddon || !term || !container) {
            return false;
        }
        if (!term.element || !term.element.isConnected) {
            return false;
        }

        const rect = container.getBoundingClientRect();
        if (rect.width < 24 || rect.height < 24) {
            return false;
        }
        if (!isXtermRendererReady(term)) {
            return false;
        }

        try {
            fitAddon.fit();
            layoutGeometryRef.current = null;
            reportSize(term.cols, term.rows, kind);
            return true;
        } catch {
            return false;
        }
    }, [reportSize]);

    type XtermAppearanceKey = Readonly<{
        backgroundColor: string;
        selectionBackgroundColor: string;
        fontSize: number;
        lineHeight: number;
        readOnly: boolean;
        foreground: string;
        find: typeof theme.colors.find;
        surfaceBase: string;
    }>;
    const currentAppearance: XtermAppearanceKey = {
        backgroundColor,
        selectionBackgroundColor,
        fontSize: Math.max(8, Math.round(props.fontSize)),
        lineHeight: props.lineHeight ?? 1.35,
        readOnly: props.readOnly === true,
        foreground: theme.colors.text.primary,
        find: theme.colors.find,
        surfaceBase: theme.colors.surface.base,
    };
    const lastAppliedAppearanceRef = React.useRef<XtermAppearanceKey | null>(null);
    const applyAppearanceRef = React.useRef<() => void>(() => {});
    applyAppearanceRef.current = () => {
        const term = terminalRef.current;
        if (!term) return;
        lastAppliedAppearanceRef.current = currentAppearance;
        try {
            const cursor = resolveXtermCursorAppearance(currentAppearance.readOnly, currentAppearance.foreground);
            applyXtermCursorInputPolicy(term, cursor.options);
            term.options.fontSize = currentAppearance.fontSize;
            term.options.lineHeight = currentAppearance.lineHeight;
            term.options.theme = {
                background: currentAppearance.backgroundColor,
                foreground: currentAppearance.foreground,
                cursor: cursor.color,
                selectionBackground: currentAppearance.selectionBackgroundColor,
            };
            findRef.current?.setColors(resolveXtermFindColors(currentAppearance.find, currentAppearance.surfaceBase));
        } catch {
            // ignored
        }
        fitTerminal('resize');
    };

    const localHandle = React.useMemo<XtermTerminalHandle>(() => ({
        write: enqueueWrite,
        writeBytes: enqueueWriteBytes,
        clear: () => {
            const term = terminalRef.current;
            if (!term) {
                resetWriteState();
                return;
            }
            resetWriteState();
            term.clear();
            term.write('\x1b[2J\x1b[H');
        },
        focus: () => terminalRef.current?.focus(),
        sendArrow: (direction, modifiers) => {
            const term = terminalRef.current;
            if (term && !readOnlyRef.current) term.input(terminalArrowSequence(direction, modifiers, term.modes.applicationCursorKeysMode), true);
        },
        get find() { return findRef.current ?? undefined; },
        hasSelection: () => terminalRef.current?.hasSelection() ?? false,
        getSelectionText: () => terminalRef.current?.getSelection() ?? '',
        getSelectionRange: () => {
            const term = terminalRef.current;
            // A Find step marks its match by selecting it; that is not text the user chose to act on.
            if (findRef.current?.ownsSelection()) return null;
            const position = term?.hasSelection() ? term.getSelectionPosition() : undefined;
            const screen = term?.element?.querySelector('.xterm-screen');
            if (!term || !position || !screen) return null;
            const box = screen.getBoundingClientRect();
            const rowHeight = box.height / term.rows;
            const cellWidth = box.width / term.cols;
            const top = position.start.y - term.buffer.active.viewportY;
            const left = Math.min(position.start.x, position.end.x);
            return {
                startRow: position.start.y + 1,
                endRow: position.end.y + 1,
                rect: {
                    x: box.left + left * cellWidth,
                    y: box.top + Math.max(0, top) * rowHeight,
                    width: Math.max(cellWidth, Math.abs(position.end.x - position.start.x) * cellWidth),
                    height: rowHeight * (position.end.y - position.start.y + 1),
                },
            };
        },
    }), [enqueueWrite, enqueueWriteBytes, resetWriteState]);

    React.useImperativeHandle(ref, () => ({
        write: (...args) => (resourceRef.current?.runtime.handle ?? localHandle).write(...args),
        writeBytes: (...args) => (resourceRef.current?.runtime.handle ?? localHandle).writeBytes(...args),
        clear: () => (resourceRef.current?.runtime.handle ?? localHandle).clear(),
        focus: () => (resourceRef.current?.runtime.handle ?? localHandle).focus(),
        sendArrow: (...args) => (resourceRef.current?.runtime.handle ?? localHandle).sendArrow(...args),
        hasSelection: () => (resourceRef.current?.runtime.handle ?? localHandle).hasSelection(),
        getSelectionText: () => (resourceRef.current?.runtime.handle ?? localHandle).getSelectionText(),
        getSelectionRange: () => (resourceRef.current?.runtime.handle ?? localHandle).getSelectionRange?.() ?? null,
        get find() { return resourceRef.current?.runtime.find ?? localHandle.find; },
        captureResource: () => {
            const resource = resourceRef.current;
            if (!resource) throw new Error('Terminal renderer is not mounted');
            return resource.capture();
        },
        restoreResource: (resource) => {
            if (resourceRef.current === resource) return true;
            if (!(resource instanceof XtermRetainedResource) || !resource.canAttach()) return false;
            const host = containerRef.current;
            if (!host) return false;
            ensureXtermStylesheet();
            const latestProps = currentPropsRef.current;
            if (!latestProps) return false;
            const applyAppearance = applyAppearanceRef.current;
            const current = resourceRef.current;
            current?.detach();
            currentPropsRef.current = latestProps;
            applyAppearanceRef.current = applyAppearance;
            if (!resource.attach(host, latestProps)) return false;
            resourceRef.current = resource;
            terminalRef.current = resource.runtime.terminal;
            fitAddonRef.current = resource.runtime.fitAddon;
            findRef.current = resource.runtime.find;
            applyAppearanceRef.current();
            return true;
        },
        hasRetainedOutput: () => resourceRef.current?.retained === true,
    }), [localHandle]);

    const maxPendingWriteBytes = props.maxPendingWriteBytes;
    const initialAppearanceRef = React.useRef(currentAppearance);
    initialAppearanceRef.current = currentAppearance;

    React.useLayoutEffect(() => {
        const container = containerRef.current;
        let initialProps = currentPropsRef.current;
        if (!container || !initialProps) {
            return;
        }
        ensureXtermStylesheet();
        activeHostRef.current = container;

        const retained = initialProps.retainedResource;
        if (retained instanceof XtermRetainedResource && retained.canAttach()) {
            const attachProps = initialProps;
            initialProps = null;
            resourceRef.current = retained;
            terminalRef.current = retained.runtime.terminal;
            fitAddonRef.current = retained.runtime.fitAddon;
            findRef.current = retained.runtime.find;
            retained.attach(container, attachProps);
            applyAppearanceRef.current();
            return () => {
                retained.detach();
                resourceRef.current = null;
                currentPropsRef.current = null;
                applyAppearanceRef.current = () => {};
            };
        }

        const initialAppearance = initialAppearanceRef.current;
        initialProps = null;
        const cursor = resolveXtermCursorAppearance(initialAppearance.readOnly, initialAppearance.foreground);
        const term = new Terminal({
            allowProposedApi: true,
            allowTransparency: true,
            ...cursor.options,
            fontFamily: DEFAULT_FONT_FAMILY,
            fontSize: initialAppearance.fontSize,
            lineHeight: initialAppearance.lineHeight,
            ...XTERM_READABILITY_OPTIONS,
            scrollback: 5000,
            screenReaderMode: XTERM_INTERACTION_CONTRACT.screenReaderMode,
            theme: {
                background: backgroundColorRef.current,
                foreground: initialAppearance.foreground,
                cursor: cursor.color,
                selectionBackground: selectionBackgroundColorRef.current,
            },
        });
        terminalRef.current = term;
        ensureWriteQueue();

        const fitAddon = createXtermFitAddon();
        fitAddonRef.current = fitAddon;
        term.loadAddon(fitAddon);
        loadXtermWebLinksAddon(term, (uri) => onLinkRef.current?.(uri));

        replayWritesInFlightRef.current = 0;
        term.open(container);
        // Only an open terminal activates the renderer at once, so a browser without WebGL2 is caught here.
        let webglAttachment: XtermWebglAttachment | null = tryLoadXtermWebglAddon(term);
        const cursorPolicy = registerXtermReadOnlyCursorPolicy(term, () => readOnlyRef.current);
        const find = loadXtermSearchAddon(term, resolveXtermFindColors(initialAppearance.find, initialAppearance.surfaceBase));
        findRef.current = find;
        onFindEngineRef.current?.(find);
        // The freshly constructed terminal and find addon already hold the initial appearance;
        // skip the redundant mount-time appearance effect (and duplicate fitAddon.fit()).
        lastAppliedAppearanceRef.current = {
            backgroundColor: backgroundColorRef.current,
            selectionBackgroundColor: selectionBackgroundColorRef.current,
            fontSize: initialAppearance.fontSize,
            lineHeight: initialAppearance.lineHeight,
            readOnly: initialAppearance.readOnly,
            foreground: initialAppearance.foreground,
            find: initialAppearance.find,
            surfaceBase: initialAppearance.surfaceBase,
        };

        const readLayoutGeometry = () => {
            const cached = layoutGeometryRef.current;
            if (cached && cached.rows === term.rows) return cached;
            let screen = screenElementRef.current;
            if (!screen || !screen.isConnected) {
                screen = term.element?.querySelector('.xterm-screen') ?? container;
                screenElementRef.current = screen;
            }
            const screenRect = screen.getBoundingClientRect();
            const rowHeight = term.rows > 0 ? screenRect.height / term.rows : 0;
            if (rowHeight <= 0) return null;
            const screenTopOffset = screen === container ? 0 : screenRect.top - container.getBoundingClientRect().top;
            const next = { rows: term.rows, rowHeight, screenTopOffset };
            layoutGeometryRef.current = next;
            return next;
        };

        const reportCursorRow = () => {
            if (!onCursorRowChangeRef.current) return;
            const buffer = term.buffer.active;
            const row = buffer.baseY + buffer.cursorY - buffer.viewportY;
            const geometry = readLayoutGeometry();
            onCursorRowChangeRef.current(row >= 0 && row < term.rows && geometry !== null
                ? { top: geometry.screenTopOffset + row * geometry.rowHeight, height: geometry.rowHeight }
                : null);
        };
        const reportContentHeight = () => {
            if (!onContentHeightChangeRef.current) return;
            const buffer = term.buffer.active;
            let lastRow = buffer.baseY + buffer.cursorY;
            for (let row = buffer.length - 1; row > lastRow; row -= 1) {
                if (buffer.getLine(row)?.translateToString(true)) {
                    lastRow = row;
                    break;
                }
            }
            const geometry = readLayoutGeometry();
            if (!geometry) return;
            const height = (lastRow + 1) * geometry.rowHeight;
            if (lastReportedContentHeightRef.current === height) return;
            lastReportedContentHeightRef.current = height;
            onContentHeightChangeRef.current(height);
        };
        const writeParsedDisposable = term.onWriteParsed(reportContentHeight);
        const cursorDisposable = term.onCursorMove(reportCursorRow);
        const bellDisposable = term.onBell(() => {
            if (replayWritesInFlightRef.current === 0) onBellRef.current?.('');
        });
        const selectionDisposable = term.onSelectionChange(() => onSelectionChangeRef.current?.());
        const scrollDisposable = term.onScroll(reportCursorRow);
        const sizeDisposable = term.onResize(() => {
            layoutGeometryRef.current = null;
            reportCursorRow();
        });

        const osc52Disposable = term.parser.registerOscHandler(52, () => (
            shouldConsumeTerminalControlSequence(XTERM_INTERACTION_CONTRACT, 'osc52')
        ));
        const itermImageDisposable = term.parser.registerOscHandler(1337, () => (
            shouldConsumeTerminalControlSequence(XTERM_INTERACTION_CONTRACT, 'iterm2-images')
        ));
        const sixelDisposable = term.parser.registerDcsHandler({ final: 'q' }, () => (
            shouldConsumeTerminalControlSequence(XTERM_INTERACTION_CONTRACT, 'sixel')
        ));

        const focusFromPointer = () => {
            if (XTERM_INTERACTION_CONTRACT.mouseCaptureEnabled) {
                term.focus();
            }
        };
        container.addEventListener('pointerdown', focusFromPointer, true);

        const handlePaste = (event: ClipboardEvent) => {
            const text = event.clipboardData?.getData('text/plain') ?? '';
            if (!text) return;
            event.preventDefault();
            event.stopPropagation();
            void onPasteRef.current?.(text);
        };
        container.addEventListener('paste', handlePaste, true);

        term.attachCustomKeyEventHandler((event) => {
            if (event.defaultPrevented) return false;
            if (event.type !== 'keydown') {
                return true;
            }

            const key = String((event as KeyboardEvent).key ?? '').toLowerCase();
            const isCopy = (event.ctrlKey || event.metaKey) && key === 'c';
            const isPaste = (event.ctrlKey || event.metaKey) && key === 'v';
            const modifiers = [
                ...(event.shiftKey ? ['shift' as const] : []),
                ...(event.ctrlKey ? ['ctrl' as const] : []),
                ...(event.altKey ? ['alt' as const] : []),
                ...(event.metaKey ? ['meta' as const] : []),
            ];

            const selection = readRendererSelection({
                hasSelection: () => term.hasSelection(),
                getSelectionText: () => term.getSelection(),
            });
            if (!shouldRendererCaptureKeyboard({ key, modifiers }) && isCopy && selection.hasSelection) {
                event.preventDefault();
                event.stopPropagation();

                if (selection.text && onCopySelectionRef.current) {
                    onCopySelectionRef.current(selection.text);
                } else if (selection.text && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
                    void navigator.clipboard.writeText(selection.text).catch(() => {});
                } else if (typeof document !== 'undefined') {
                    try {
                        document.execCommand('copy');
                    } catch {
                        // ignored
                    }
                }

                return false;
            }

            if (isPaste) {
                event.preventDefault();
                event.stopPropagation();

                if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
                    navigator.clipboard
                        .readText()
                        .then((text) => {
                            if (!text) {
                                return;
                            }
                            void onPasteRef.current?.(text);
                        })
                        .catch(() => {});
                }

                return false;
            }

            return true;
        });

        const dataDisposable = term.onData((data) => {
            if (replayWritesInFlightRef.current > 0) return;
            const committed = resolveRendererCommittedInput(data);
            if (committed) {
                onInputRef.current(committed);
            }
        });

        const scheduleReadyFitRetry = () => {
            if (didReportReadyRef.current || readyFitRetryTimeoutRef.current !== null) {
                return;
            }
            if (readyFitRetryCountRef.current >= READY_FIT_MAX_RETRIES) {
                return;
            }
            readyFitRetryCountRef.current += 1;
            readyFitRetryTimeoutRef.current = window.setTimeout(() => {
                readyFitRetryTimeoutRef.current = null;
                if (!fitTerminal('ready')) {
                    scheduleReadyFitRetry();
                }
            }, READY_FIT_RETRY_DELAY_MS);
        };

        if (!fitTerminal('ready')) scheduleReadyFitRetry();
        if (autoFocusRef.current) term.focus();
        scheduleFlushWrites();

        const resizeObserver = typeof ResizeObserver !== 'undefined'
            ? new ResizeObserver(() => {
                if (resizeTimeoutRef.current !== null && typeof window !== 'undefined') {
                    window.clearTimeout(resizeTimeoutRef.current);
                }
                resizeTimeoutRef.current = typeof window !== 'undefined'
                    ? window.setTimeout(() => {
                        resizeTimeoutRef.current = null;
                        layoutGeometryRef.current = null;
                        fitTerminal('resize');
                        reportCursorRow();
                    }, 80)
                    : null;
            })
            : null;

        resizeObserver?.observe(container);

        const destroy = () => {
            detachedRef.current = true;
            onFindEngineRef.current?.(null);
            onFindEngineRef.current = undefined;
            onWriteCompleteRef.current = undefined;
            onWriteRejectedRef.current = undefined;
            currentPropsRef.current = null;
            applyAppearanceRef.current = () => {};
            find.dispose();
            findRef.current = null;
            dataDisposable.dispose();
            cursorDisposable.dispose();
            bellDisposable.dispose();
            writeParsedDisposable.dispose();
            selectionDisposable.dispose();
            scrollDisposable.dispose();
            sizeDisposable.dispose();
            osc52Disposable.dispose();
            itermImageDisposable.dispose();
            sixelDisposable.dispose();
            cursorPolicy.dispose();
            container.removeEventListener('paste', handlePaste, true);
            container.removeEventListener('pointerdown', focusFromPointer, true);

            if (resizeTimeoutRef.current !== null && typeof window !== 'undefined') {
                window.clearTimeout(resizeTimeoutRef.current);
                resizeTimeoutRef.current = null;
            }
            if (readyFitRetryTimeoutRef.current !== null && typeof window !== 'undefined') {
                window.clearTimeout(readyFitRetryTimeoutRef.current);
                readyFitRetryTimeoutRef.current = null;
            }

            resizeObserver?.disconnect();

            webglAttachment?.dispose();
            webglAttachment = null;

            resetWriteState();
            suppressQueuedXtermViewportSync(term);
            // xterm queues internal viewport sync work during open(); suppress stale callbacks before renderer teardown.
            if (typeof window !== 'undefined') {
                window.setTimeout(() => {
                    term.dispose();
                }, DISPOSE_AFTER_UNMOUNT_DELAY_MS);
            } else {
                term.dispose();
            }
            terminalRef.current = null;
            writeQueueRef.current = null;
            fitAddonRef.current = null;
            screenElementRef.current = null;
            layoutGeometryRef.current = null;
            lastReportedContentHeightRef.current = null;
            didReportReadyRef.current = false;
            readyFitRetryCountRef.current = 0;
            lastReportedSizeRef.current = null;
        };
        const resource = new XtermRetainedResource({
            container,
            terminal: term,
            fitAddon,
            find,
            handle: localHandle,
            whenSettled: () => {
                writeQueueRef.current?.flush();
                return pendingWritesRef.current === 0 ? Promise.resolve()
                    : new Promise<void>((resolve) => settledWaitersRef.current.push(resolve));
            },
            bind: (next) => {
                autoFocusRef.current = next.autoFocus !== false;
                onInputRef.current = next.onInput;
                onPasteRef.current = next.onPaste;
                onCopySelectionRef.current = next.onCopySelection;
                onSelectionChangeRef.current = next.onSelectionChange;
                onLinkRef.current = next.onLink;
                onBellRef.current = next.onBell;
                onResizeRef.current = next.onResize;
                onReadyRef.current = next.onReady;
                onWriteCompleteRef.current = next.onWriteComplete;
                onWriteRejectedRef.current = next.onWriteRejected;
                onCursorRowChangeRef.current = next.onCursorRowChange;
                onContentHeightChangeRef.current = next.onContentHeightChange;
                onFindEngineRef.current = next.onFindEngine;
                readOnlyRef.current = next.readOnly === true;
            },
            attach: (host) => {
                detachedRef.current = false;
                containerRef.current = container;
                activeHostRef.current = host;
                screenElementRef.current = null;
                layoutGeometryRef.current = null;
                lastReportedContentHeightRef.current = null;
                didReportReadyRef.current = false;
                lastReportedSizeRef.current = null;
                outputPreviewDirtyRef.current = true;
                applyOutputPreviewAttribute();
                container.addEventListener('paste', handlePaste, true);
                container.addEventListener('pointerdown', focusFromPointer, true);
                resizeObserver?.observe(container);
                if (!webglAttachment) {
                    webglAttachment = tryLoadXtermWebglAddon(term);
                }
                onFindEngineRef.current?.(find);
                if (autoFocusRef.current) term.focus();
                fitTerminal('ready');
                reportContentHeight();
                reportCursorRow();
            },
            detach: () => {
                detachedRef.current = true;
                term.blur();
                container.removeEventListener('paste', handlePaste, true);
                container.removeEventListener('pointerdown', focusFromPointer, true);
                resizeObserver?.disconnect();
                if (resizeTimeoutRef.current !== null) window.clearTimeout(resizeTimeoutRef.current);
                if (readyFitRetryTimeoutRef.current !== null) window.clearTimeout(readyFitRetryTimeoutRef.current);
                resizeTimeoutRef.current = null;
                readyFitRetryTimeoutRef.current = null;
                if (writeRafRef.current !== null && typeof window !== 'undefined') {
                    window.cancelAnimationFrame(writeRafRef.current);
                    writeRafRef.current = null;
                }
                // Release the GPU WebGL context while this terminal is retained dormant in cache.
                webglAttachment?.dispose();
                webglAttachment = null;
                onFindEngineRef.current?.(null);
                onFindEngineRef.current = undefined;
                onInputRef.current = () => {};
                onPasteRef.current = undefined;
                onCopySelectionRef.current = undefined;
                onLinkRef.current = undefined;
                onBellRef.current = undefined;
                onSelectionChangeRef.current = undefined;
                onResizeRef.current = () => {};
                onReadyRef.current = () => {};
                onCursorRowChangeRef.current = undefined;
                onContentHeightChangeRef.current = undefined;
                currentPropsRef.current = null;
                applyAppearanceRef.current = () => {};
                screenElementRef.current = null;
                layoutGeometryRef.current = null;
                lastReportedContentHeightRef.current = null;
                activeHostRef.current = null;
                // Pending parser callbacks still publish their exact applied cursor before handoff.
                writeQueueRef.current?.flush();
                onWriteRejectedRef.current = undefined;
                if (pendingWritesRef.current === 0) {
                    onWriteCompleteRef.current = undefined;
                }
            },
            destroy,
        });
        resourceRef.current = resource;
        return () => {
            resourceRef.current?.detach();
            resourceRef.current = null;
            currentPropsRef.current = null;
            applyAppearanceRef.current = () => {};
        };
    // Appearance updates below change the existing terminal's options. Recreating it here
    // discards retained output behind the same renderer handle, so the controller cannot
    // distinguish the empty replacement from the renderer it has already hydrated.
    }, [applyOutputPreviewAttribute, ensureWriteQueue, fitTerminal, localHandle, maxPendingWriteBytes, resetWriteState, scheduleFlushWrites]);

    React.useLayoutEffect(() => {
        if (currentPropsRef.current) {
            resourceRef.current?.bind(currentPropsRef.current);
        }
    });

    React.useEffect(() => {
        const previous = lastAppliedAppearanceRef.current;
        if (
            previous
            && previous.backgroundColor === currentAppearance.backgroundColor
            && previous.selectionBackgroundColor === currentAppearance.selectionBackgroundColor
            && previous.fontSize === currentAppearance.fontSize
            && previous.lineHeight === currentAppearance.lineHeight
            && previous.readOnly === currentAppearance.readOnly
            && previous.foreground === currentAppearance.foreground
            && previous.find === currentAppearance.find
            && previous.surfaceBase === currentAppearance.surfaceBase
        ) {
            return;
        }
        applyAppearanceRef.current();
    }, [backgroundColor, selectionBackgroundColor, fitTerminal, props.fontSize, props.lineHeight, props.readOnly, theme.colors.text.primary, theme.colors.find, theme.colors.surface.base]);

    return (
        <div
            ref={containerRef}
            data-testid={props.testID}
            onMouseDownCapture={(event) => {
                if (event.button !== 0) {
                    return;
                }
                terminalRef.current?.focus();
            }}
            style={{
                width: '100%',
                height: '100%',
                minHeight: 0,
                minWidth: 0,
                overflow: 'hidden',
                // xterm's canvases carry their own z-index; keeping them in this stacking context stops
                // the link layer from sitting over controls that overlap the terminal (the phone tab bar).
                isolation: 'isolate',
            }}
        />
    );
});
