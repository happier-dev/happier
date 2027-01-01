import { XTERM_WEBVIEW_CSS } from './xtermWebViewAssets.generated';
import { XTERM_READABILITY_OPTIONS } from '../readability';
import { XTERM_WEBVIEW_HELPERS_JS } from './xtermWebViewHelpers.generated';
import type { XtermFindColors } from '../findEngine';
import {
    buildTerminalRendererInteractionContract,
    type TerminalRendererInteractionContract,
} from '@/components/terminal/interaction/rendererContract';

export type XtermWebViewTheme = Readonly<{
    backgroundColor: string;
    textColor: string;
    cursorColor: string;
    selectionBackgroundColor: string;
    isDark: boolean;
    findColors?: XtermFindColors;
}>;

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    return Math.min(max, Math.max(min, value));
}

export function buildXtermWebViewHtml(params: Readonly<{
    theme: XtermWebViewTheme;
    fontSizePx: number;
    lineHeightPx: number;
    maxChunkBytes: number;
    allowCdnFallback: boolean;
    readOnly?: boolean;
    interactionContract?: TerminalRendererInteractionContract;
    /** Offline Xterm runtime loaded from its packaged asset; empty uses CDN fallback only when allowCdnFallback=true. */
    embeddedBundle?: string;
}>): string {
    const maxChunkBytes = clampNumber(params.maxChunkBytes, 64_000, 8_000, 256_000);
    const fontSizePx = clampNumber(params.fontSizePx, 13, 8, 40);
    const lineHeightPx = clampNumber(params.lineHeightPx, Math.round(fontSizePx * 1.35), 10, 80);
    const lineHeight = clampNumber(lineHeightPx / Math.max(1, fontSizePx), 1.35, 1, 2.5);

    const themeJson = JSON.stringify(params.theme);
    const interactionContractJson = JSON.stringify(
        params.interactionContract ?? buildTerminalRendererInteractionContract('xterm-webview'),
    );

    const embeddedBundle = typeof params.embeddedBundle === 'string' ? params.embeddedBundle.trim() : '';
    const embeddedCss = typeof XTERM_WEBVIEW_CSS === 'string' ? XTERM_WEBVIEW_CSS.trim() : '';
    const hasEmbeddedBundle = embeddedBundle.length > 0;

    // NOTE: Dev-only best-effort CDN fallback for when the embedded bundle isn't available.
    // This keeps the terminal usable in environments where postinstall generation is skipped.
    const cdnModuleImports =
        hasEmbeddedBundle || !params.allowCdnFallback
            ? ''
            : `[
                import('https://cdn.jsdelivr.net/npm/@xterm/xterm@6.0.0/+esm'),
                import('https://cdn.jsdelivr.net/npm/@xterm/addon-fit@0.11.0/+esm'),
                import('https://cdn.jsdelivr.net/npm/@xterm/addon-web-links@0.12.0/+esm'),
                import('https://cdn.jsdelivr.net/npm/@xterm/addon-search@0.16.0/+esm'),
              ]`;

    return `<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0" />
    <style>
      html, body {
        margin: 0;
        height: 100%;
        background: ${params.theme.backgroundColor};
      }
      #root {
        height: 100%;
        width: 100%;
        overflow: hidden;
      }
      ${embeddedCss}
    </style>
  </head>
  <body>
    <div id="root"></div>
    ${hasEmbeddedBundle ? `<script>${embeddedBundle}</script>` : ''}
    <script type="module">
      const MAX_CHUNK_BYTES = ${maxChunkBytes};
      const DEFAULT_CONFIG = {
        theme: ${themeJson},
        fontSizePx: ${Math.round(fontSizePx)},
        lineHeight: ${lineHeight},
        readOnly: ${params.readOnly === true},
      };
      const INTERACTION_POLICY = ${interactionContractJson};
      ${XTERM_WEBVIEW_HELPERS_JS}
      const { applyXtermCursorInputPolicy, createXtermFindEngine, resolveXtermCursorAppearance, registerXtermReadOnlyCursorPolicy } = globalThis.HAPPIER_XTERM_WEBVIEW_HELPERS;
      let readOnly = DEFAULT_CONFIG.readOnly;
      let currentTheme = DEFAULT_CONFIG.theme;
      const INITIAL_READY_FIT_DELAY_MS = 20;
      const READY_FIT_RETRY_INTERVAL_MS = 50;
      const READY_FIT_RETRY_LIMIT = 30;
      const RESIZE_FIT_DEBOUNCE_MS = 120;

      function postRaw(value) {
        try {
          window.ReactNativeWebView.postMessage(value);
        } catch (e) {
          // Ignore.
        }
      }

      function bytesToBase64(bytes) {
        let binary = '';
        const chunkSize = 0x8000;
        for (let i = 0; i < bytes.length; i += chunkSize) {
          binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
        }
        return btoa(binary);
      }

      function base64ToBytes(value) {
        const binary = atob(value);
        const out = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          out[i] = binary.charCodeAt(i) & 0xff;
        }
        return out;
      }

      const UTF8_ENCODER = new TextEncoder();
      const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false });

      function encodeUtf8Base64(text) {
        const bytes = UTF8_ENCODER.encode(text);
        return bytesToBase64(bytes);
      }

      function decodeUtf8Base64(base64) {
        const bytes = base64ToBytes(base64);
        return UTF8_DECODER.decode(bytes);
      }

      function chunkString(value, maxLen) {
        const out = [];
        for (let i = 0; i < value.length; i += maxLen) {
          out.push(value.slice(i, i + maxLen));
        }
        return out;
      }

      function sendEnvelope(envelope) {
        const json = JSON.stringify(envelope);
        // Worst-case UTF-8 expansion is 3 bytes per UTF-16 code unit, so base64 length <= json.length * 4.
        if (json.length * 4 <= MAX_CHUNK_BYTES) {
          postRaw(json);
          return;
        }

        const base64 = encodeUtf8Base64(json);
        if (base64.length <= MAX_CHUNK_BYTES) {
          postRaw(json);
          return;
        }

        const parts = chunkString(base64, MAX_CHUNK_BYTES);
        const messageId = Math.random().toString(36).slice(2);
        for (let i = 0; i < parts.length; i++) {
          postRaw(JSON.stringify({
            v: 1,
            type: 'chunk',
            payload: {
              messageId,
              index: i,
              total: parts.length,
              data: parts[i]
            }
          }));
        }
      }

      function isBenignDisposedXtermRenderError(value) {
        const message = String(value && value.message ? value.message : value || '');
        const stack = String(value && value.stack ? value.stack : '');
        return message.includes("Cannot read properties of undefined (reading 'dimensions')")
          && (stack.includes('RenderService') || stack.includes('Viewport') || stack.includes('xterm'));
      }

      window.addEventListener('error', (event) => {
        if (isBenignDisposedXtermRenderError(event.error || event.message)) {
          event.preventDefault();
        }
      });

      window.addEventListener('unhandledrejection', (event) => {
        if (isBenignDisposedXtermRenderError(event.reason)) {
          event.preventDefault();
        }
      });

      const pendingByMessageId = new Map();

      function tryFinalizePending(messageId, pending) {
        if (pending.received !== pending.total) return null;
        pendingByMessageId.delete(messageId);
        const merged = pending.parts.join('');
        try {
          const json = decodeUtf8Base64(merged);
          return JSON.parse(json);
        } catch (e) {
          return null;
        }
      }

      function decodeIncomingMessage(raw) {
        let data;
        try {
          data = JSON.parse(raw);
        } catch (e) {
          return null;
        }
        if (!data || typeof data !== 'object') return null;
        if (data.v !== 1) return null;

        if (data.type !== 'chunk') return data;

        const payload = data.payload || {};
        const messageId = payload.messageId;
        const index = payload.index;
        const total = payload.total;
        const part = payload.data;
        if (typeof messageId !== 'string' || !messageId) return null;
        if (typeof index !== 'number' || typeof total !== 'number') return null;
        if (typeof part !== 'string') return null;
        if (index < 0 || total <= 0 || index >= total) return null;

        let pending = pendingByMessageId.get(messageId);
        if (!pending) {
          pending = { total, parts: Array.from({ length: total }, () => ''), received: 0 };
          pendingByMessageId.set(messageId, pending);
        }
        if (pending.total !== total) {
          pendingByMessageId.delete(messageId);
          return null;
        }
        if (pending.parts[index] === '') {
          pending.parts[index] = part;
          pending.received += 1;
        }
        return tryFinalizePending(messageId, pending);
      }

      function resolveXtermExports() {
        const embedded = globalThis.HAPPIER_XTERM_WEBVIEW;
        if (embedded && embedded.Terminal && embedded.FitAddon) {
          return embedded;
        }
        return null;
      }

      async function loadXtermExports() {
        let mod = resolveXtermExports();
        if (mod) return mod;

        const cdnImports = ${cdnModuleImports || 'null'};
        if (cdnImports) {
          const [xterm, fit, links, search] = await Promise.all(cdnImports);
          globalThis.HAPPIER_XTERM_WEBVIEW = {
            Terminal: xterm.Terminal,
            FitAddon: fit.FitAddon,
            WebLinksAddon: links.WebLinksAddon,
            SearchAddon: search.SearchAddon,
          };
        }

        mod = resolveXtermExports();
        return mod;
      }

      let term = null;
      let find = null;
      let findRevision = 0;
      let findKeySignatures = [];
      let fitAddon = null;
      let didSendReady = false;
      let lastCols = 0;
      let lastRows = 0;
      let pendingWrites = [];
      let pendingWritesHead = 0;
      let isWriting = false;
      let replayWritesInFlight = 0;
      let readyFitAttemptCount = 0;
      let pendingFitTimer = 0;
      let pendingFitFrame = 0;
      let pendingFitKind = null;

      function dequeuePendingWrite() {
        if (pendingWritesHead >= pendingWrites.length) return null;
        const item = pendingWrites[pendingWritesHead];
        pendingWritesHead += 1;
        if (pendingWritesHead >= pendingWrites.length) {
          pendingWrites = [];
          pendingWritesHead = 0;
        } else if (pendingWritesHead >= 64 && pendingWritesHead * 2 >= pendingWrites.length) {
          pendingWrites = pendingWrites.slice(pendingWritesHead);
          pendingWritesHead = 0;
        }
        return item;
      }

      function dequeueCoalescedBatch() {
        const first = dequeuePendingWrite();
        if (!first) return null;
        if (pendingWritesHead >= pendingWrites.length) {
          return first.kind === 'bytes'
            ? { kind: 'bytes', bytes: first.bytes, intent: first.intent, acks: [first] }
            : { kind: 'text', data: first.data, intent: first.intent, acks: null };
        }
        const batch = [first];
        while (pendingWritesHead < pendingWrites.length) {
          const candidate = pendingWrites[pendingWritesHead];
          if (candidate.kind !== first.kind || candidate.intent !== first.intent) break;
          dequeuePendingWrite();
          batch.push(candidate);
        }
        if (batch.length === 1) {
          return first.kind === 'bytes'
            ? { kind: 'bytes', bytes: first.bytes, intent: first.intent, acks: [first] }
            : { kind: 'text', data: first.data, intent: first.intent, acks: null };
        }
        if (first.kind === 'text') {
          const parts = new Array(batch.length);
          for (let i = 0; i < batch.length; i += 1) parts[i] = batch[i].data;
          return { kind: 'text', data: parts.join(''), intent: first.intent, acks: null };
        }
        let totalLength = 0;
        for (let i = 0; i < batch.length; i += 1) totalLength += batch[i].bytes.byteLength;
        const merged = new Uint8Array(totalLength);
        let offset = 0;
        for (let i = 0; i < batch.length; i += 1) {
          merged.set(batch[i].bytes, offset);
          offset += batch[i].bytes.byteLength;
        }
        return { kind: 'bytes', bytes: merged, intent: first.intent, acks: batch };
      }

      function scheduleWriteFlush() {
        if (!term) return;
        if (pendingWritesHead >= pendingWrites.length) return;
        if (isWriting) return;

        const batch = dequeueCoalescedBatch();
        if (!batch) return;
        isWriting = true;
        const replay = batch.intent === 'replay';
        if (replay) replayWritesInFlight += 1;

        const onWritten = () => {
          if (replay) replayWritesInFlight -= 1;
          isWriting = false;
          if (batch.acks) {
            for (let i = 0; i < batch.acks.length; i += 1) {
              const ack = batch.acks[i];
              sendEnvelope({
                v: 1,
                type: 'writeComplete',
                payload: {
                  terminalId: ack.terminalId,
                  seq: ack.seq,
                  byteOffset: ack.byteOffset,
                  byteLength: ack.byteLength,
                  ackedByteOffset: ack.byteOffset + ack.byteLength,
                  writeGeneration: ack.writeGeneration,
                }
              });
            }
          }
          if (pendingWritesHead < pendingWrites.length) {
            scheduleWriteFlush();
          }
        };

        if (batch.kind === 'bytes') {
          term.write(batch.bytes, onWritten);
        } else {
          term.write(batch.data, onWritten);
        }
      }

      function enqueueWrite(data, intent) {
        if (!data || !term) return;
        pendingWrites.push({ kind: 'text', data, intent });
        scheduleWriteFlush();
      }

      function enqueueWriteBytes(payload) {
        if (!payload || !term) return;
        if (typeof payload.dataBase64 !== 'string') return;
        if (typeof payload.terminalId !== 'string' || !payload.terminalId) return;
        if (typeof payload.seq !== 'number' || !Number.isFinite(payload.seq)) return;
        if (typeof payload.byteOffset !== 'number' || !Number.isFinite(payload.byteOffset)) return;
        if (typeof payload.byteLength !== 'number' || !Number.isFinite(payload.byteLength) || payload.byteLength < 0) return;
        if (typeof payload.writeGeneration !== 'number' || !Number.isFinite(payload.writeGeneration)) return;

        let bytes;
        try {
          bytes = base64ToBytes(payload.dataBase64);
        } catch (e) {
          return;
        }
        if (bytes.byteLength !== payload.byteLength) return;

        pendingWrites.push({
          kind: 'bytes',
          bytes,
          terminalId: payload.terminalId,
          seq: payload.seq,
          byteOffset: payload.byteOffset,
          byteLength: payload.byteLength,
          writeGeneration: payload.writeGeneration,
        });
        scheduleWriteFlush();
      }

      function applyTheme(theme) {
        if (!term || !theme) return;
        currentTheme = theme;
        try {
          const cursor = resolveXtermCursorAppearance(readOnly, theme.cursorColor);
          term.options.theme = {
            background: theme.backgroundColor,
            foreground: theme.textColor,
            cursor: cursor.color,
            selectionBackground: theme.selectionBackgroundColor,
          };
          if (find && theme.findColors) find.setColors(theme.findColors);
        } catch (e) {
          // ignore
        }
      }

      function applyFont(fontSizePx, lineHeight) {
        if (!term) return;
        try {
          term.options.fontSize = Math.max(8, Math.round(fontSizePx));
          term.options.lineHeight = Math.max(1, Math.min(2.5, Number(lineHeight) || 1.35));
        } catch (e) {
          // ignore
        }
      }

      function reportSize(kind) {
        if (!term) return false;
        const cols = term.cols || 0;
        const rows = term.rows || 0;
        if (cols <= 0 || rows <= 0) return false;

        if (cols !== lastCols || rows !== lastRows) {
          lastCols = cols;
          lastRows = rows;
          sendEnvelope({ v: 1, type: kind === 'ready' ? 'ready' : 'resize', payload: { cols, rows } });
        } else if (kind === 'ready' && !didSendReady) {
          sendEnvelope({ v: 1, type: 'ready', payload: { cols, rows } });
        }

        if (kind === 'ready') {
          didSendReady = true;
        }
        return true;
      }

      function fitAndReport(kind) {
        if (!fitAddon || !term) return false;
        const root = document.getElementById('root');
        if (!root) return false;
        const rect = root.getBoundingClientRect();
        if (rect.width < 24 || rect.height < 24) return false;
        try {
          fitAddon.fit();
          return reportSize(kind);
        } catch (e) {
          return false;
        }
      }

      function runScheduledFit() {
        pendingFitTimer = 0;
        pendingFitFrame = 0;
        const kind = pendingFitKind || (didSendReady ? 'resize' : 'ready');
        pendingFitKind = null;
        fitAndReport(kind);
      }

      function scheduleFitAndReport(kind) {
        pendingFitKind = pendingFitKind === 'ready' || kind === 'ready' ? 'ready' : 'resize';
        if (pendingFitTimer) {
          clearTimeout(pendingFitTimer);
        }
        if (pendingFitFrame && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(pendingFitFrame);
          pendingFitFrame = 0;
        }

        const delay = kind === 'resize' ? RESIZE_FIT_DEBOUNCE_MS : 0;
        pendingFitTimer = setTimeout(() => {
          if (typeof requestAnimationFrame === 'function') {
            pendingFitFrame = requestAnimationFrame(runScheduledFit);
            return;
          }
          runScheduledFit();
        }, delay);
      }

      function focusTerminal() {
        try { term && term.focus(); } catch (e) {}
      }

      function scheduleReadyFitAttempt(delayMs) {
        setTimeout(() => {
          readyFitAttemptCount += 1;
          fitAndReport('ready');
          focusTerminal();
          scheduleWriteFlush();
          if (!didSendReady && readyFitAttemptCount < READY_FIT_RETRY_LIMIT) {
            scheduleReadyFitAttempt(READY_FIT_RETRY_INTERVAL_MS);
          }
        }, delayMs);
      }

      function clearTerminal() {
        if (!term) return;
        pendingWrites = [];
        pendingWritesHead = 0;
        isWriting = false;
        try {
          term.clear();
          term.write('\\x1b[2J\\x1b[H');
        } catch (e) {
          // ignore
        }
      }

      function publishFindSnapshot() {
        const snapshot = find.getSnapshot();
        sendEnvelope({ v: 1, type: 'find.results', payload: { revision: findRevision, status: snapshot.status, retainedLines: snapshot.retainedLines } });
      }

      function onHostMessage(message) {
        if (!message || typeof message !== 'object') return;
        if (message.v !== 1) return;
        const payload = message.payload || {};

        if (message.type === 'find.keybindings') {
          findKeySignatures = Array.isArray(payload.signatures) ? payload.signatures.filter((value) => typeof value === 'string') : [];
          return;
        }
        if (find && Number.isSafeInteger(payload.revision) && payload.revision >= findRevision) {
          if (message.type === 'find.set' && typeof payload.query === 'string' && payload.options && typeof payload.options.regex === 'boolean' && typeof payload.options.matchCase === 'boolean') {
            findRevision = payload.revision;
            find.applyQuery(payload.query, payload.options);
            return;
          }
          if (message.type === 'find.step' && (payload.direction === 1 || payload.direction === -1)) {
            findRevision = payload.revision;
            const previous = find.getSnapshot();
            find.step(payload.direction);
            if (find.getSnapshot() === previous) publishFindSnapshot();
            return;
          }
          if (message.type === 'find.close') {
            findRevision = payload.revision;
            find.close();
            return;
          }
        }

        if (message.type === 'write') {
          if (typeof payload.data === 'string') enqueueWrite(payload.data, payload.intent);
          return;
        }
        if (message.type === 'writeBytes') {
          enqueueWriteBytes(payload);
          return;
        }
        if (message.type === 'clear') {
          clearTerminal();
          return;
        }
        if (message.type === 'arrow') {
          if (!term || readOnly) return;
          const data = term.modes.applicationCursorKeysMode ? payload.application : payload.normal;
          if (typeof data === 'string') term.input(data, true);
          return;
        }
        if (message.type === 'focus') {
          focusTerminal();
          return;
        }
        if (message.type === 'setTheme') {
          applyTheme(payload);
          return;
        }
        if (message.type === 'setReadOnly' && typeof payload.readOnly === 'boolean') {
          if (payload.readOnly === readOnly) return;
          readOnly = payload.readOnly;
          if (term) applyXtermCursorInputPolicy(term, resolveXtermCursorAppearance(readOnly, currentTheme.cursorColor).options);
          applyTheme(currentTheme);
          return;
        }
        if (message.type === 'setFontSize') {
          if (typeof payload.fontSizePx === 'number') {
            applyFont(payload.fontSizePx, payload.lineHeight);
            fitAndReport('resize');
          }
          return;
        }
      }

      function bindTerminalTouch(screen) {
        if (!screen) return;
        // Match xterm's touch hold gesture (700 ms). Touch end carries the elapsed
        // time even on WebViews that do not dispatch a touch contextmenu event.
        const holdMs = 700;
        let previousTouch;
        let heldTouch;
        let touchStartedAt;
        let pixelsPerRow;
        let unscrolledPixels;
        screen.addEventListener('touchstart', event => {
          previousTouch = event.touches.length === 1 ? event.touches[0] : undefined;
          heldTouch = previousTouch;
          touchStartedAt = previousTouch ? event.timeStamp : undefined;
          pixelsPerRow = screen.clientHeight / term.rows;
          unscrolledPixels = 0;
        }, { passive: true });
        screen.addEventListener('touchmove', event => {
          const touch = event.touches.length === 1 ? event.touches[0] : undefined;
          // A resting finger trembles; it still holds while it stays on its row.
          if (!touch || !heldTouch || Math.hypot(touch.clientX - heldTouch.clientX, touch.clientY - heldTouch.clientY) > pixelsPerRow / 2) {
            touchStartedAt = undefined;
          }
          const previous = previousTouch;
          previousTouch = touch;
          if (!touch || !previous || previous.identifier !== touch.identifier) return;
          const deltaY = previous.clientY - touch.clientY;
          if (Math.abs(deltaY) <= Math.abs(touch.clientX - previous.clientX)) return;
          if (!(pixelsPerRow > 0)) return;
          event.preventDefault();
          unscrolledPixels += deltaY;
          const rows = Math.trunc(unscrolledPixels / pixelsPerRow);
          if (rows !== 0) {
            term.scrollLines(rows);
            unscrolledPixels -= rows * pixelsPerRow;
          }
        }, { passive: false });
        screen.addEventListener('touchcancel', () => {
          previousTouch = undefined;
          touchStartedAt = undefined;
        }, { passive: true });
        screen.addEventListener('touchend', event => {
          const touch = previousTouch;
          const startedAt = touchStartedAt;
          previousTouch = undefined;
          touchStartedAt = undefined;
          if (!touch || startedAt === undefined || event.timeStamp - startedAt < holdMs) return;

          // Use xterm's word selection at the touched cell and suppress the compatibility click.
          event.preventDefault();
          const rightClickSelectsWord = term.options.rightClickSelectsWord;
          term.options.rightClickSelectsWord = true;
          try {
            screen.dispatchEvent(new MouseEvent('contextmenu', {
              bubbles: true, cancelable: true, clientX: touch.clientX, clientY: touch.clientY, button: 2,
            }));
          } finally {
            term.options.rightClickSelectsWord = rightClickSelectsWord;
          }
        }, { passive: false });
      }

      async function boot() {
        const root = document.getElementById('root');
        if (!root) throw new Error('missing root element');

        const mod = await loadXtermExports();
        if (!mod || !mod.Terminal || !mod.FitAddon) {
          sendEnvelope({ v: 1, type: 'bootError', payload: { code: 'terminal_renderer_unavailable' } });
          return;
        }

        const cursor = resolveXtermCursorAppearance(readOnly, DEFAULT_CONFIG.theme.cursorColor);
        term = new mod.Terminal({
          allowProposedApi: true,
          ...${JSON.stringify(XTERM_READABILITY_OPTIONS)},
          ...cursor.options,
          fontFamily: 'Menlo, ui-monospace, SFMono-Regular, Monaco, Consolas, \"Liberation Mono\", \"Courier New\", monospace',
          fontSize: DEFAULT_CONFIG.fontSizePx,
          lineHeight: DEFAULT_CONFIG.lineHeight,
          scrollback: 5000,
          screenReaderMode: INTERACTION_POLICY.screenReaderMode === true,
          theme: {
            background: DEFAULT_CONFIG.theme.backgroundColor,
            foreground: DEFAULT_CONFIG.theme.textColor,
            cursor: cursor.color,
            selectionBackground: DEFAULT_CONFIG.theme.selectionBackgroundColor,
          },
        });

        fitAddon = new mod.FitAddon();
        term.loadAddon(fitAddon);
        if (term.parser && typeof term.parser.registerOscHandler === 'function') {
          term.parser.registerOscHandler(52, () => INTERACTION_POLICY.osc52Clipboard !== 'allow-session');
          term.parser.registerOscHandler(1337, () => INTERACTION_POLICY.unsupportedRichProtocols.includes('iterm2-images'));
        }
        if (term.parser && typeof term.parser.registerDcsHandler === 'function') {
          term.parser.registerDcsHandler({ final: 'q' }, () => INTERACTION_POLICY.unsupportedRichProtocols.includes('sixel'));
        }
        try {
          if (mod.WebLinksAddon) {
            term.loadAddon(new mod.WebLinksAddon((event, uri) => {
              try {
                if (event && typeof event.preventDefault === 'function') event.preventDefault();
                if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
              } catch (e) {}
              if (typeof uri === 'string' && uri) {
                sendEnvelope({ v: 1, type: 'link', payload: { url: uri } });
              }
            }));
          }
        } catch {}

        term.open(root);
        bindTerminalTouch(term.element?.querySelector('.xterm-screen'));
        const cursorPolicy = registerXtermReadOnlyCursorPolicy(term, () => readOnly);
        if (mod.SearchAddon && DEFAULT_CONFIG.theme.findColors) {
          const search = new mod.SearchAddon();
          term.loadAddon(search);
          find = createXtermFindEngine(term, search, DEFAULT_CONFIG.theme.findColors);
          find.subscribe(publishFindSnapshot);
        }
        window.addEventListener('pagehide', () => { if (find) find.dispose(); cursorPolicy.dispose(); term.dispose(); }, { once: true });
        const focusTerminalWhenAllowed = () => {
          if (INTERACTION_POLICY.mouseCaptureEnabled === true) focusTerminal();
        };
        root.addEventListener('pointerdown', focusTerminalWhenAllowed, { capture: true, passive: true });
        root.addEventListener('touchstart', focusTerminalWhenAllowed, { capture: true, passive: true });
        root.addEventListener('mousedown', focusTerminalWhenAllowed, { capture: true, passive: true });
        root.addEventListener('paste', (event) => {
          const data = event && event.clipboardData ? event.clipboardData.getData('text/plain') : '';
          if (!data) return;
          event.preventDefault();
          event.stopPropagation();
          sendEnvelope({ v: 1, type: 'paste', payload: { text: data } });
        }, true);
        term.attachCustomKeyEventHandler((event) => {
          if (!event || event.type !== 'keydown') return true;
          if (event.defaultPrevented) return false;
          const key = String(event.key || '').toLowerCase();
          const signatureKey = key === 'escape' ? 'Escape' : key === 'enter' ? 'Enter' : key;
          const signature = signatureKey + '|shift=' + !!event.shiftKey + '|ctrl=' + !!event.ctrlKey + '|meta=' + !!event.metaKey + '|alt=' + !!event.altKey;
          if (!event.isComposing && !event.repeat && findKeySignatures.includes(signature)) {
            event.preventDefault(); event.stopPropagation();
            sendEnvelope({ v: 1, type: 'find.key', payload: { key: event.key, code: event.code, repeat: false, modifiers: { shift: !!event.shiftKey, ctrl: !!event.ctrlKey, meta: !!event.metaKey, alt: !!event.altKey } } });
            return false;
          }
          const isCopy = (event.ctrlKey || event.metaKey) && key === 'c';
          if (INTERACTION_POLICY.hostCopyShortcuts !== true || !isCopy || !term.hasSelection()) return true;
          event.preventDefault();
          event.stopPropagation();
          const text = term.getSelection();
          if (text) sendEnvelope({ v: 1, type: 'copySelection', payload: { text } });
          return false;
        });
        term.onSelectionChange(() => {
          sendEnvelope({ v: 1, type: 'selection', payload: { text: term.getSelection() } });
        });

        term.onData((data) => {
          if (replayWritesInFlight > 0) return;
          if (INTERACTION_POLICY.committedImeOnly === true && typeof data === 'string' && data) {
            sendEnvelope({ v: 1, type: 'input', payload: { data } });
          }
        });

        scheduleReadyFitAttempt(INITIAL_READY_FIT_DELAY_MS);

        const resizeObserver = typeof ResizeObserver !== 'undefined'
          ? new ResizeObserver(() => scheduleFitAndReport(didSendReady ? 'resize' : 'ready'))
          : null;
        if (resizeObserver) resizeObserver.observe(root);

        const onResize = () => scheduleFitAndReport(didSendReady ? 'resize' : 'ready');
        window.addEventListener('resize', onResize);
        if (window.visualViewport && typeof window.visualViewport.addEventListener === 'function') {
          window.visualViewport.addEventListener('resize', onResize);
        }

        window.addEventListener('message', (event) => {
          const decoded = decodeIncomingMessage(event.data);
          if (!decoded) return;
          onHostMessage(decoded);
        });

        // React Native WebView sends messages via document.
        document.addEventListener('message', (event) => {
          const decoded = decodeIncomingMessage(event.data);
          if (!decoded) return;
          onHostMessage(decoded);
        });
      }

      boot().catch((err) => {
        sendEnvelope({ v: 1, type: 'bootError', payload: { code: 'terminal_boot_failed', message: String(err && err.message ? err.message : err) } });
      });
    </script>
  </body>
</html>`;
}
