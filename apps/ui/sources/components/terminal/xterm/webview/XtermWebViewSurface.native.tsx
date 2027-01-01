import { terminalArrowSequence, type TerminalArrowDirection, type TerminalKeyModifiers } from '../../embedded/keys/terminalKeyInput';
import * as React from 'react';
import { View } from 'react-native';
import { WebView } from 'react-native-webview';
import { useUnistyles } from 'react-native-unistyles';

import { serializeChunkedEnvelope, decodeChunkedEnvelope } from '@/components/ui/webview/bridge/chunkedBridge';
import { buildTerminalRendererInteractionContract } from '@/components/terminal/interaction/rendererContract';
import {
    buildXtermWriteCompleteEvent,
    copyTerminalBytes,
    type XtermWriteBytesInput,
    type XtermWriteCompleteEvent,
} from '@/components/terminal/xterm/bytes';

import { encodeTerminalBytesBase64 } from './bytes';
import {
    DEFAULT_XTERM_WEBVIEW_MAX_PENDING_WRITE_BYTES,
    estimateXtermWebViewTextWriteBytes,
} from './writeQueue';
import { buildXtermWebViewHtml } from './xtermWebViewHtml';
import {
    loadXtermWebViewRuntime,
    readLoadedXtermWebViewRuntime,
} from './xtermWebViewRuntime';
import type { FindEngine, EmbeddedTerminalWriteOptions } from '../../embedded/embeddedTerminalRendererHandle';
import { resolveXtermFindColors } from '../findColors';
import { createWebViewFindEngine } from './findBridge';
import { useEmbeddedFindKeyboard } from '@/keyboard/KeyboardShortcutProvider';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { NativeHardwareKeyboardEventLike } from '@/keyboard/runtime';

const XTERM_WEBVIEW_BOOT_RETRY_LIMIT = 1;
// Inline readiness retries finish in roughly 1.5 seconds; this only bounds a WebView that never boots.
const XTERM_WEBVIEW_BOOT_READY_TIMEOUT_MS = 10_000;
const XTERM_WEBVIEW_LOAD_ERROR_CODE = 'terminal_webview_load_error';
const XTERM_WEBVIEW_PROCESS_TERMINATED_CODE = 'terminal_webview_process_terminated';
const XTERM_WEBVIEW_READY_TIMEOUT_CODE = 'terminal_webview_ready_timeout';

function createMessageId(): string {
    return Math.random().toString(36).slice(2);
}

export type XtermWebViewSurfaceHandle = Readonly<{
    find?: FindEngine;
    write: (data: string, options?: EmbeddedTerminalWriteOptions) => boolean;
    writeBytes: (input: XtermWriteBytesInput) => boolean | Readonly<{ status: 'queued' }>;
    clear: () => void;
    focus: () => void;
    sendArrow: (direction: TerminalArrowDirection, modifiers: TerminalKeyModifiers) => void;
}>;

export type XtermWebViewRejectedWrite = Readonly<Pick<XtermWriteCompleteEvent,
    'terminalId' | 'seq' | 'byteOffset' | 'byteLength' | 'writeGeneration'
>>;

export type XtermWebViewRendererFailure = Readonly<{
    type: 'boot-retry-exhausted' | 'ready-page-lost';
    code: string;
    rejectedWrites: readonly XtermWebViewRejectedWrite[];
}>;

export type XtermWebViewSurfaceProps = Readonly<{
    onFindEngine?: (engine: FindEngine | null) => void;
    onInput: (data: string) => void;
    onPaste?: (data: string) => void | Promise<unknown>;
    onCopySelection?: (text: string) => void;
    onSelectionChange?: (text: string) => void;
    onLink?: (url: string) => void;
    onResize: (cols: number, rows: number) => void;
    onReady: (cols: number, rows: number) => void;
    onWriteComplete?: (event: XtermWriteCompleteEvent) => void;
    onRendererFailure?: (failure: XtermWebViewRendererFailure) => void;
    fontSize: number;
    readOnly?: boolean;
    lineHeightPx: number;
    bridgeMaxChunkBytes?: number;
    maxPendingWriteBytes?: number;
    testID?: string;
}>;

type HostEnvelope = Readonly<{ v: 1; type: string; payload: unknown }>;
type TerminalSizePayload = Readonly<{ cols: number; rows: number }>;

function readTerminalSizePayload(value: unknown): TerminalSizePayload | null {
    if (!value || typeof value !== 'object') return null;
    const payload = value as Partial<TerminalSizePayload>;
    const cols = typeof payload.cols === 'number' ? payload.cols : NaN;
    const rows = typeof payload.rows === 'number' ? payload.rows : NaN;
    if (!Number.isFinite(cols) || !Number.isFinite(rows) || cols <= 0 || rows <= 0) return null;
    return { cols, rows };
}

function readStringPayloadField(value: unknown, key: string, allowEmpty = false): string | null {
    if (!value || typeof value !== 'object') return null;
    const field = (value as Record<string, unknown>)[key];
    return typeof field === 'string' && (allowEmpty || field.length > 0) ? field : null;
}

function readBootErrorCode(value: unknown): string {
    return readStringPayloadField(value, 'code') ?? 'terminal_boot_failed';
}

function readWriteCompleteEvent(value: unknown): XtermWriteCompleteEvent | null {
    if (!value || typeof value !== 'object') return null;
    const payload = value as Partial<XtermWriteCompleteEvent>;
    if (typeof payload.terminalId !== 'string' || payload.terminalId.length === 0) return null;
    if (typeof payload.seq !== 'number' || !Number.isFinite(payload.seq)) return null;
    if (typeof payload.byteOffset !== 'number' || !Number.isFinite(payload.byteOffset)) return null;
    if (typeof payload.byteLength !== 'number' || !Number.isFinite(payload.byteLength) || payload.byteLength < 0) return null;
    if (typeof payload.ackedByteOffset !== 'number' || !Number.isFinite(payload.ackedByteOffset)) return null;
    if (typeof payload.writeGeneration !== 'number' || !Number.isFinite(payload.writeGeneration)) return null;
    if (payload.ackedByteOffset !== payload.byteOffset + payload.byteLength) return null;
    return {
        terminalId: payload.terminalId,
        seq: payload.seq,
        byteOffset: payload.byteOffset,
        byteLength: payload.byteLength,
        ackedByteOffset: payload.ackedByteOffset,
        writeGeneration: payload.writeGeneration,
    };
}

const XTERM_WEBVIEW_STYLE = { flex: 1 } as const;
const MemoizedWebView = React.memo(WebView);

export const XtermWebViewSurface = React.forwardRef<XtermWebViewSurfaceHandle, XtermWebViewSurfaceProps>(
    function XtermWebViewSurface(props, ref) {
        const { theme } = useUnistyles();
        const findKeyboard = useEmbeddedFindKeyboard();
        const webViewRef = React.useRef<WebView>(null);
        const readyRef = React.useRef(false);
        const pendingEnvelopeRef = React.useRef<HostEnvelope[]>([]);
        const pendingWriteBytesRef = React.useRef(0);
        const liveWriteBatchRef = React.useRef<string[]>([]);
        const liveWriteRafRef = React.useRef<number | null>(null);
        const [pendingByteWritesRef] = React.useState(() => ({ current: new Map<string, XtermWriteCompleteEvent>() }));
        const bootRetryCountRef = React.useRef(0);
        const bootFailureReportedRef = React.useRef(false);
        const [reloadNonce, setReloadNonce] = React.useState(0);
        const activeWebViewGenerationRef = React.useRef(reloadNonce);
        const bootReadyTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
        const mountedRef = React.useRef(true);
        const maxChunkBytes = typeof props.bridgeMaxChunkBytes === 'number' ? props.bridgeMaxChunkBytes : 64_000;
        const maxPendingWriteBytes = props.maxPendingWriteBytes ?? DEFAULT_XTERM_WEBVIEW_MAX_PENDING_WRITE_BYTES;
        const allowCdnFallback = typeof __DEV__ === 'boolean' ? __DEV__ : true;
        const notifyRendererFailure = useEventCallback((failure: XtermWebViewRendererFailure) => props.onRendererFailure?.(failure));
        const appearance = React.useMemo(() => ({
            theme: {
                backgroundColor: theme.colors.surface.base,
                textColor: theme.colors.text.primary,
                cursorColor: theme.colors.text.primary,
                selectionBackgroundColor: theme.colors.surface.selected,
                isDark: Boolean(theme.dark),
                findColors: resolveXtermFindColors(theme.colors.find, theme.colors.surface.base),
            },
            fontSizePx: Math.max(8, Math.round(props.fontSize)),
            lineHeightPx: Math.max(10, Math.round(props.lineHeightPx)),
        }), [props.fontSize, props.lineHeightPx, theme.colors.surface.base, theme.colors.surface.selected,
            theme.colors.text.primary, theme.dark, theme.colors.find]);
        const bootOptions = React.useRef({ ...appearance, readOnly: props.readOnly === true });
        bootOptions.current = { ...appearance, readOnly: props.readOnly === true };
        const [runtime, setRuntime] = React.useState<string | null | undefined>(() => readLoadedXtermWebViewRuntime());
        // Changing the HTML source replaces the guest. Apply live appearance over the bridge.
        const html = React.useMemo(
            () => (runtime === undefined || (runtime === null && !allowCdnFallback)
                ? ''
                : buildXtermWebViewHtml({
                    ...bootOptions.current,
                    maxChunkBytes,
                    allowCdnFallback,
                    interactionContract: buildTerminalRendererInteractionContract('xterm-webview'),
                    embeddedBundle: runtime ?? '',
                })),
            [allowCdnFallback, maxChunkBytes, reloadNonce, runtime],
        );

        const webViewSource = React.useMemo(() => ({ html }), [html]);
        const containerStyle = React.useMemo(
            () => ({
                flex: 1,
                minHeight: 0,
                minWidth: 0,
                borderWidth: 1,
                borderColor: theme.colors.border.default,
                borderRadius: 10,
                overflow: 'hidden' as const,
            }),
            [theme.colors.border.default],
        );

        const clearBootReadyTimeout = React.useCallback(() => {
            if (bootReadyTimeoutRef.current === null) return;
            clearTimeout(bootReadyTimeoutRef.current);
            bootReadyTimeoutRef.current = null;
        }, []);

        const clearLiveWriteBatch = React.useCallback(() => {
            liveWriteBatchRef.current = [];
            if (liveWriteRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(liveWriteRafRef.current);
            }
            liveWriteRafRef.current = null;
        }, []);

        React.useEffect(() => {
            readyRef.current = false;
            bootRetryCountRef.current = 0;
            bootFailureReportedRef.current = false;
            setRuntime((current) => (current === null ? readLoadedXtermWebViewRuntime() : current));
            clearLiveWriteBatch();
            clearBootReadyTimeout();
        }, [allowCdnFallback, clearBootReadyTimeout, clearLiveWriteBatch, maxChunkBytes]);

        React.useLayoutEffect(() => {
            activeWebViewGenerationRef.current = reloadNonce;
        }, [reloadNonce]);

        React.useEffect(() => {
            mountedRef.current = true;
            return () => {
                mountedRef.current = false;
                clearLiveWriteBatch();
            };
        }, [clearLiveWriteBatch]);

        const postEnvelope = React.useCallback(
            (envelope: { v: 1; type: string; payload: unknown }) => {
                const messages = serializeChunkedEnvelope({ envelope, maxChunkBytes, messageId: createMessageId() });
                for (const msg of messages) {
                    webViewRef.current?.postMessage(msg);
                }
            },
            [maxChunkBytes],
        );

        const flushLiveWriteBatch = React.useCallback(() => {
            if (liveWriteRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(liveWriteRafRef.current);
            }
            liveWriteRafRef.current = null;
            const batch = liveWriteBatchRef.current;
            if (batch.length === 0) return;
            liveWriteBatchRef.current = [];
            if (!readyRef.current) return;
            const data = batch.length === 1 ? batch[0]! : batch.join('');
            postEnvelope({ v: 1, type: 'write', payload: { data } });
        }, [postEnvelope]);

        const enqueueLiveTextWrite = React.useCallback((data: string) => {
            if (typeof requestAnimationFrame !== 'function') {
                postEnvelope({ v: 1, type: 'write', payload: { data } });
                return;
            }
            // Leading-edge delivery preserves 0ms interactive echo latency while coalescing
            // all subsequent chunks arriving within the same animation frame into one bridge message.
            if (liveWriteRafRef.current === null) {
                postEnvelope({ v: 1, type: 'write', payload: { data } });
                liveWriteRafRef.current = requestAnimationFrame(() => {
                    liveWriteRafRef.current = null;
                    flushLiveWriteBatch();
                });
                return;
            }
            liveWriteBatchRef.current.push(data);
        }, [flushLiveWriteBatch, postEnvelope]);
        const postRef = React.useRef(postEnvelope); postRef.current = postEnvelope;
        const [findBridge] = React.useState(() => createWebViewFindEngine((request) => {
            if (readyRef.current) postRef.current({ v: 1, ...request });
        }));
        const onFindEngineRef = React.useRef(props.onFindEngine); onFindEngineRef.current = props.onFindEngine;
        React.useEffect(() => {
            if (!html) return;
            onFindEngineRef.current?.(null);
            findBridge.retire();
            return () => { onFindEngineRef.current?.(null); findBridge.retire(); };
        }, [findBridge, html, reloadNonce]);
        React.useEffect(() => {
            if (readyRef.current) postEnvelope({ v: 1, type: 'find.keybindings', payload: { signatures: findKeyboard.signatures } });
        }, [findKeyboard.signatures, postEnvelope]);

        const flushPendingWrite = React.useCallback(() => {
            if (!readyRef.current) return;
            const pending = pendingEnvelopeRef.current;
            if (pending.length === 0) return;
            pendingEnvelopeRef.current = [];
            pendingWriteBytesRef.current = 0;
            for (const envelope of pending) {
                postEnvelope(envelope);
            }
        }, [postEnvelope]);

        const requestNativeFocus = React.useCallback(() => {
            try {
                webViewRef.current?.requestFocus();
            } catch {
                // Ignore focus command failures; xterm focus is still attempted inside the WebView.
            }
        }, []);

        const enqueueEnvelope = React.useCallback((envelope: HostEnvelope, byteLength: number) => {
            if (bootFailureReportedRef.current) {
                return false;
            }
            if (readyRef.current) {
                flushLiveWriteBatch();
                postEnvelope(envelope);
                return true;
            }
            if (pendingWriteBytesRef.current + byteLength > maxPendingWriteBytes) {
                return false;
            }
            pendingEnvelopeRef.current.push(envelope);
            pendingWriteBytesRef.current += byteLength;
            return true;
        }, [flushLiveWriteBatch, maxPendingWriteBytes, postEnvelope]);

        const reportRendererFailure = React.useCallback((type: XtermWebViewRendererFailure['type'], code: string) => {
            if (bootFailureReportedRef.current) {
                return;
            }
            bootFailureReportedRef.current = true;
            const rejectedWrites = Array.from(pendingByteWritesRef.current.values(), (write) => ({
                terminalId: write.terminalId,
                seq: write.seq,
                byteOffset: write.byteOffset,
                byteLength: write.byteLength,
                writeGeneration: write.writeGeneration,
            }));
            pendingByteWritesRef.current.clear();
            pendingEnvelopeRef.current = [];
            pendingWriteBytesRef.current = 0;
            clearLiveWriteBatch();
            notifyRendererFailure({
                type,
                code,
                rejectedWrites,
            });
        }, [clearLiveWriteBatch, notifyRendererFailure]);

        const handleWebViewBootFailure = React.useCallback((webViewGeneration: number, code: string) => {
            if (!mountedRef.current || webViewGeneration !== activeWebViewGenerationRef.current || bootFailureReportedRef.current) {
                return;
            }
            const wasReady = readyRef.current;
            readyRef.current = false;
            onFindEngineRef.current?.(null);
            findBridge.retire();
            clearBootReadyTimeout();
            if (!wasReady && bootRetryCountRef.current < XTERM_WEBVIEW_BOOT_RETRY_LIMIT) {
                bootRetryCountRef.current += 1;
                setRuntime((current) => (current === null ? readLoadedXtermWebViewRuntime() : current));
                setReloadNonce((value) => value + 1);
                return;
            }
            reportRendererFailure(wasReady ? 'ready-page-lost' : 'boot-retry-exhausted', code);
        }, [clearBootReadyTimeout, findBridge, reportRendererFailure]);

        React.useEffect(() => {
            if (runtime !== undefined) return;
            let active = true;
            const generation = activeWebViewGenerationRef.current;
            void loadXtermWebViewRuntime().then(
                (script) => {
                    if (active) setRuntime(script);
                },
                () => {
                    if (!active) return;
                    setRuntime(null);
                    if (!allowCdnFallback) {
                        handleWebViewBootFailure(generation, XTERM_WEBVIEW_LOAD_ERROR_CODE);
                    }
                },
            );
            return () => { active = false; };
        }, [allowCdnFallback, handleWebViewBootFailure, reloadNonce, runtime]);

        React.useEffect(() => {
            if (readyRef.current || !html) return;
            const timeout = setTimeout(() => {
                handleWebViewBootFailure(reloadNonce, XTERM_WEBVIEW_READY_TIMEOUT_CODE);
            }, XTERM_WEBVIEW_BOOT_READY_TIMEOUT_MS);
            bootReadyTimeoutRef.current = timeout;
            return () => {
                if (bootReadyTimeoutRef.current !== timeout) return;
                clearTimeout(timeout);
                bootReadyTimeoutRef.current = null;
            };
        }, [handleWebViewBootFailure, html, reloadNonce]);

        React.useImperativeHandle(
            ref,
            () => ({
                get find() { return readyRef.current ? findBridge.engine : undefined; },
                write: (data: string, options?: EmbeddedTerminalWriteOptions) => {
                    if (!data) return true;
                    if (bootFailureReportedRef.current) return false;
                    if (readyRef.current && options?.intent !== 'replay') {
                        enqueueLiveTextWrite(data);
                        return true;
                    }
                    return enqueueEnvelope(
                        { v: 1, type: 'write', payload: { data, ...(options ? { intent: options.intent } : {}) } },
                        estimateXtermWebViewTextWriteBytes(data),
                    );
                },
                writeBytes: (input: XtermWriteBytesInput) => {
                    if (input.bytes.byteLength === 0) return true;
                    const bytes = copyTerminalBytes(input.bytes);
                    const completion = buildXtermWriteCompleteEvent({ ...input, bytes });
                    const writeKey = getWriteKey(completion);
                    const accepted = enqueueEnvelope({
                        v: 1,
                        type: 'writeBytes',
                        payload: {
                            terminalId: completion.terminalId,
                            seq: completion.seq,
                            byteOffset: completion.byteOffset,
                            byteLength: completion.byteLength,
                            writeGeneration: completion.writeGeneration,
                            dataBase64: encodeTerminalBytesBase64(bytes),
                        },
                    }, bytes.byteLength);
                    if (!accepted) return false;
                    pendingByteWritesRef.current.set(writeKey, completion);
                    return { status: 'queued' } as const;
                },
                clear: () => {
                    pendingEnvelopeRef.current = [];
                    pendingWriteBytesRef.current = 0;
                    pendingByteWritesRef.current.clear();
                    clearLiveWriteBatch();
                    if (!readyRef.current) return;
                    postEnvelope({ v: 1, type: 'clear', payload: {} });
                },
                focus: () => {
                    requestNativeFocus();
                    if (!readyRef.current) return;
                    postEnvelope({ v: 1, type: 'focus', payload: {} });
                },
                sendArrow: (direction, modifiers) => {
                    if (!readyRef.current) return;
                    postEnvelope({ v: 1, type: 'arrow', payload: {
                        normal: terminalArrowSequence(direction, modifiers),
                        application: terminalArrowSequence(direction, modifiers, true),
                    } });
                },
            }),
            [clearLiveWriteBatch, enqueueEnvelope, enqueueLiveTextWrite, postEnvelope, requestNativeFocus, findBridge],
        );

        React.useEffect(() => {
            if (!readyRef.current) return;
            postEnvelope({ v: 1, type: 'setReadOnly', payload: { readOnly: props.readOnly === true } });
        }, [postEnvelope, props.readOnly]);

        const applyAppearance = React.useCallback(() => {
            postEnvelope({ v: 1, type: 'setTheme', payload: appearance.theme });
            postEnvelope({
                v: 1,
                type: 'setFontSize',
                payload: {
                    fontSizePx: appearance.fontSizePx,
                    lineHeight: Math.max(1, Math.min(2.5, props.lineHeightPx / Math.max(1, props.fontSize))),
                },
            });
        }, [appearance, postEnvelope, props.fontSize, props.lineHeightPx]);
        React.useEffect(() => {
            if (readyRef.current) applyAppearance();
        }, [applyAppearance]);

        const onMessageRef = React.useRef<(event: { nativeEvent: { data: string } }) => void>(() => {});
        onMessageRef.current = (event) => {
            if (!mountedRef.current || reloadNonce !== activeWebViewGenerationRef.current) return;
            const raw = event.nativeEvent.data;
            let parsed: unknown = null;
            try {
                parsed = JSON.parse(raw);
            } catch {
                return;
            }
            const decoded = decodeChunkedEnvelope({ message: parsed });
            if (!decoded) return;
            if (decoded.type === 'find.results') { findBridge.accept(decoded.payload); return; }
            if (decoded.type === 'find.key') {
                const payload = decoded.payload;
                if (!payload || typeof payload !== 'object') return;
                const value = payload as Partial<NativeHardwareKeyboardEventLike>;
                if (typeof value.key !== 'string' || typeof value.repeat !== 'boolean' || !value.modifiers) return;
                const { shift, ctrl, meta, alt } = value.modifiers;
                if ([shift, ctrl, meta, alt].some((flag) => typeof flag !== 'boolean')) return;
                findKeyboard.dispatch({ key: value.key, ...(typeof value.code === 'string' ? { code: value.code } : {}), repeat: value.repeat, modifiers: { shift, ctrl, meta, alt } });
                return;
            }

            if (decoded.type === 'ready') {
                if (bootFailureReportedRef.current) return;
                const payload = readTerminalSizePayload(decoded.payload);
                if (!payload) return;
                clearBootReadyTimeout();
                readyRef.current = true;
                props.onSelectionChange?.('');
                onFindEngineRef.current?.(findBridge.engine);
                postEnvelope({ v: 1, type: 'find.keybindings', payload: { signatures: findKeyboard.signatures } });
                requestNativeFocus();
                props.onReady(payload.cols, payload.rows);
                postEnvelope({ v: 1, type: 'setReadOnly', payload: { readOnly: props.readOnly === true } });
                applyAppearance();
                flushPendingWrite();
                return;
            }

            if (decoded.type === 'resize') {
                const payload = readTerminalSizePayload(decoded.payload);
                if (!payload) return;
                props.onResize(payload.cols, payload.rows);
                return;
            }

            if (decoded.type === 'input') {
                const data = readStringPayloadField(decoded.payload, 'data');
                if (!data) return;
                props.onInput(data);
                return;
            }

            if (decoded.type === 'paste') {
                const data = readStringPayloadField(decoded.payload, 'text');
                if (!data) return;
                void props.onPaste?.(data);
                return;
            }

            if (decoded.type === 'selection') {
                const text = readStringPayloadField(decoded.payload, 'text', true);
                if (text !== null) props.onSelectionChange?.(text);
                return;
            }

            if (decoded.type === 'copySelection') {
                const text = readStringPayloadField(decoded.payload, 'text');
                if (!text) return;
                props.onCopySelection?.(text);
                return;
            }

            if (decoded.type === 'link') {
                const url = readStringPayloadField(decoded.payload, 'url');
                if (!url) return;
                props.onLink?.(url);
                return;
            }

            if (decoded.type === 'writeComplete') {
                const event = readWriteCompleteEvent(decoded.payload);
                if (!event) return;
                const writeKey = getWriteKey(event);
                if (!pendingByteWritesRef.current.delete(writeKey)) return;
                props.onWriteComplete?.(event);
                return;
            }

            if (decoded.type === 'bootError') {
                handleWebViewBootFailure(reloadNonce, readBootErrorCode(decoded.payload));
                return;
            }
        };
        const handleMessage = React.useCallback((event: { nativeEvent: { data: string } }) => {
            onMessageRef.current(event);
        }, []);
        const handleWebViewError = React.useCallback(() => {
            handleWebViewBootFailure(reloadNonce, XTERM_WEBVIEW_LOAD_ERROR_CODE);
        }, [handleWebViewBootFailure, reloadNonce]);
        const handleContentProcessDidTerminate = React.useCallback(() => {
            handleWebViewBootFailure(reloadNonce, XTERM_WEBVIEW_PROCESS_TERMINATED_CODE);
        }, [handleWebViewBootFailure, reloadNonce]);
        const handleRenderProcessGone = React.useCallback(() => {
            handleWebViewBootFailure(reloadNonce, XTERM_WEBVIEW_PROCESS_TERMINATED_CODE);
        }, [handleWebViewBootFailure, reloadNonce]);

        return (
            <View
                testID={props.testID}
                style={containerStyle}
            >
                {html.length > 0 && (
                    <MemoizedWebView
                        ref={webViewRef}
                        source={webViewSource}
                        style={XTERM_WEBVIEW_STYLE}
                        keyboardDisplayRequiresUserAction={false}
                        onMessage={handleMessage}
                        onError={handleWebViewError}
                        onContentProcessDidTerminate={handleContentProcessDidTerminate}
                        onRenderProcessGone={handleRenderProcessGone}
                        key={`xterm-webview-${reloadNonce}`}
                    />
                )}
            </View>
        );
    },
);

function getWriteKey(event: XtermWriteCompleteEvent): string {
    return `${event.terminalId}:${event.seq}:${event.byteOffset}:${event.byteLength}:${event.ackedByteOffset}:${event.writeGeneration}`;
}
