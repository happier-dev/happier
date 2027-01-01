import * as React from 'react';
import { View, type TextInput } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { useUnistyles } from 'react-native-unistyles';

import { useMediaStageZoomKeyboard } from '../stage/useMediaStageKeyboard';
import { FindBar } from '@/components/ui/find/FindBar';
import {
  FindBarPlacement,
  useFindBarPresence,
} from '@/components/ui/find/FindBarPlacement';
import { WEBVIEW_INJECTED_MESSAGE_MAX_BYTES } from '@/components/ui/webview/bridge/useWebViewBridgeMessenger';
import { t } from '@/text';

import { MediaLoadStoppedState } from '../MediaDownloadProgress';
import { useFilePreviewSource, type FilePreviewSourceState } from '../useFilePreviewSource';
import { createPdfBridgeFindModel } from './pdfBridgeFindModel';
import {
  PDF_WEBVIEW_CSP,
  parsePdfWebViewMessage,
  shouldAllowPdfWebViewNavigation,
} from './pdfNativeBridge';
import {
  loadPdfjsWebViewRuntime,
  readLoadedPdfjsWebViewRuntime,
} from './pdfjsWebViewRuntime';
import { buildPdfPageCss } from './pdfPageCss';
import { PdfPasswordPrompt, usePdfPasswordPrompt } from './PdfPasswordPrompt';
import { usePdfFind } from './usePdfFind';
import { transferNativePdfCacheFile } from './transferNativePdfCacheFile.native';
import {
  PdfPagePill,
  PdfViewerFailureState,
  PdfViewerFrame,
  PdfViewerLoadingState,
  type PdfPageInfo,
  type PdfViewerFailure,
  type PdfViewerProps,
} from './PdfViewerStates';
import { fileOpenActionLabel } from '@/sync/runtime/files/saveFileBytes';

/**
 * Raw bytes per injected slice: base64 grows 4/3, so one slice fills one injected WebView message
 * (`WEBVIEW_INJECTED_MESSAGE_MAX_BYTES`, the existing tuning of this channel). Device throughput for
 * this value is a P2 §8.4 release check.
 */
const PDF_SLICE_BYTES = Math.floor(
  (WEBVIEW_INJECTED_MESSAGE_MAX_BYTES * 3) / 4,
);
const PDF_ORIGIN_WHITELIST = ['about:blank'];
const createPdfWebViewSource = (pageCss: string) => ({
  html: `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${PDF_WEBVIEW_CSP}">` +
    '<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">' +
    '<style>html,body{margin:0;height:100%}#pdf-pages{position:absolute;inset:0}</style>' +
    `<style id="pdf-page-theme">${pageCss}</style></head><body><div id="pdf-pages"></div></body></html>`,
});
const PDF_FLEX_ONE_STYLE = { flex: 1 } as const;
const MemoizedWebView = React.memo(WebView);
const handleShouldStartLoadWithRequest = (request: Readonly<{ url: string }>) =>
  shouldAllowPdfWebViewNavigation(request.url);

type BodyState =
  | Readonly<{ status: 'loading' }>
  | Readonly<{ status: 'ready' }>
  | Readonly<{
      status: 'error';
      failure: PdfViewerFailure;
      code: string | null;
    }>;

/**
 * The native PDF body: pdf.js legacy in a navigation-locked WebView, bytes moved in raw slices from
 * the preview cache file (RU-12), metadata back through the strict parser. Same states and chrome as web.
 */
export function PdfViewer(props: PdfViewerProps) {
  const [attempt, retry] = React.useReducer((value: number) => value + 1, 0);
  return <PdfViewerBody key={attempt} {...props} onRetry={retry} />;
}

// An explicit retry starts a fresh preview consumer and WebView readiness lifetime together.
function PdfViewerBody(props: PdfViewerProps & Readonly<{ onRetry(): void }>) {
  const [stopped, setStopped] = React.useState(false);
  const [runtime, setRuntime] = React.useState<string | null | undefined>(readLoadedPdfjsWebViewRuntime);
  React.useEffect(() => {
    if (runtime !== undefined) return;
    let current = true;
    loadPdfjsWebViewRuntime().then(
      (script) => { if (current) setRuntime(script); },
      () => { if (current) setRuntime(null); },
    );
    return () => { current = false; };
  }, [runtime]);
  const preview = useFilePreviewSource({
    ...props.source,
    enabled: props.source.enabled && props.isActive && !stopped,
  });
  const progress = preview.status === 'loading' ? preview.progress : undefined;
  const byteLength = preview.status === 'loaded' ? preview.byteLength : undefined;
  const mimeType = preview.status === 'loaded' ? preview.mimeType : undefined;
  React.useEffect(() => {
    props.onPreviewChange?.(preview);
    // Loading states are transient objects; report their facts without feeding render identity back to the stage.
  }, [props.onPreviewChange, preview.status, preview.uri, preview.error, progress?.receivedBytes, progress?.totalBytes, byteLength, mimeType]);

  return <PdfViewerDocument key={preview.uri} {...props} preview={preview} runtime={runtime} stopped={stopped} onCancel={() => setStopped(true)} />;
}

// Document state and readiness belong to this materialized file's mounted WebView.
function PdfViewerDocument(props: PdfViewerProps & Readonly<{
  preview: FilePreviewSourceState;
  runtime: string | null | undefined;
  stopped: boolean;
  onCancel(): void;
  onRetry(): void;
}>) {
  const { theme } = useUnistyles();
  const { preview, runtime, stopped } = props;
  const documentId = React.useId();
  const webView = React.useRef<WebView>(null);
  const inject = React.useCallback(
    (script: string) => webView.current?.injectJavaScript(script),
    [],
  );
  const [findModel] = React.useState(() => createPdfBridgeFindModel(inject));
  const [state, setState] = React.useState<BodyState>({ status: 'loading' });
  const { challenge, showChallenge, clearChallenge, submitPassword } = usePdfPasswordPrompt();
  const [pageInfo, setPageInfo] = React.useState<PdfPageInfo | null>(null);
  const [pillTick, setPillTick] = React.useState(0);
  const [loaded, setLoaded] = React.useState(false);
  const latest = React.useRef(props);
  latest.current = props;

  const pageCss = React.useMemo(() =>
    `html,body{background:${theme.colors.surface.inset}}` + buildPdfPageCss(
      '#pdf-pages',
      {
        well: theme.colors.surface.inset,
        paper: theme.colors.overlay.mediaPaper,
        hairline: theme.colors.border.default,
        matchAll: theme.colors.find.matchAll,
        matchCurrent: theme.colors.find.matchCurrent,
      },
      { gap: theme.space.s16 },
    ) + (props.bottomInset ? `#pdf-pages{padding-bottom:${theme.space.s16 + props.bottomInset}px}` : ''), [
    props.bottomInset,
    theme.colors.border.default,
    theme.colors.find.matchAll,
    theme.colors.find.matchCurrent,
    theme.colors.overlay.mediaPaper,
    theme.colors.surface.inset,
    theme.space.s16,
  ]);
  const webViewStyle = React.useMemo(
    () => ({ flex: 1, backgroundColor: theme.colors.surface.inset }),
    [theme.colors.surface.inset],
  );
  const handleLoadEnd = React.useCallback(() => setLoaded(true), []);

  // Updating the native WebView's HTML source would replace the loaded PDF document:
  // it keeps its first appearance, and later ones go into the page.
  const [webViewSource] = React.useState(() => createPdfWebViewSource(pageCss));
  React.useLayoutEffect(() => {
    if (loaded) inject(`document.getElementById('pdf-page-theme').textContent = ${JSON.stringify(pageCss)};true;`);
  }, [inject, loaded, pageCss]);

  // Move the bytes once the page has loaded and the preview owns its cache file.
  React.useLayoutEffect(() => {
    if (!loaded || preview.status !== 'loaded') return;
    const mountedWebView = webView.current;
    if (!mountedWebView) return;
    const controller = new AbortController();
    setState({ status: 'loading' });
    inject(
      `window.__pdfBind(${JSON.stringify(documentId)});window.__pdfRestore(${JSON.stringify(latest.current.position ?? null)});window.__pdfZoom(${JSON.stringify(latest.current.zoom)});true;`,
    );
    void transferNativePdfCacheFile({
      uri: preview.uri,
      sliceBytes: PDF_SLICE_BYTES,
      signal: controller.signal,
      injectJavaScript: inject,
    }).catch((error: unknown) => {
      if (!controller.signal.aborted)
        setState({
          status: 'error',
          failure: 'failed',
          code: error instanceof Error ? error.message : 'pdf_transfer_failed',
        });
    });
    return () => {
      controller.abort();
      mountedWebView.injectJavaScript(`window.__pdfDispose(${JSON.stringify(documentId)});true;`);
    };
  }, [documentId, inject, loaded, preview.status, preview.uri]);

  React.useEffect(() => {
    if (state.status === 'ready')
      inject(`window.__pdfZoom(${JSON.stringify(props.zoom)});true;`);
  }, [inject, props.zoom, state.status]);

  useMediaStageZoomKeyboard(props.presentation === 'stage' && props.isActive && state.status === 'ready' ? {
    zoomIn: () => inject('window.__pdfStepZoom(1);true;'),
    zoomOut: () => inject('window.__pdfStepZoom(-1);true;'),
    fit: () => props.onZoomChange('fit-page'),
    actualSize: () => props.onZoomChange(1),
  } : null);

  const submitToWebView = React.useCallback((password: string) => {
    inject(`window.__pdfUnlock(${JSON.stringify(documentId)},${JSON.stringify(password)});true;`);
  }, [documentId, inject]);

  const onMessage = React.useCallback(
    (event: WebViewMessageEvent) => {
      const message = parsePdfWebViewMessage(event.nativeEvent.data, documentId);
      if (!message) return;
      findModel.acceptMessage(message);
      if (message.type === 'ready') {
        clearChallenge();
        setState({ status: 'ready' });
        setPageInfo({ page: 1, total: message.pages });
      } else if (message.type === 'password') {
        showChallenge(message.reason, submitToWebView);
      } else if (message.type === 'page') {
        setPageInfo((current) =>
          current ? { ...current, page: message.page } : current,
        );
        setPillTick((value) => value + 1);
      } else if (message.type === 'zoom') {
        latest.current.onZoomChange(message.zoom);
      } else if (message.type === 'location') {
        latest.current.onPositionChange?.({
          page: message.page,
          top: message.top,
          left: message.left,
        });
      } else if (message.type === 'state' && message.state !== 'loading') {
        clearChallenge();
        setState({
          status: 'error',
          failure: message.state === 'error' ? 'failed' : message.state,
          code: message.state === 'error' ? 'pdf_render_failed' : null,
        });
      }
    },
    [clearChallenge, documentId, findModel, showChallenge, submitToWebView],
  );

  const { onPageInfo } = props;
  React.useEffect(() => {
    if (pageInfo) onPageInfo?.(pageInfo);
  }, [onPageInfo, pageInfo]);

  const input = React.useRef<TextInput | null>(null);
  const [inputFocused, setInputFocused] = React.useState(false);
  const find = usePdfFind({
    surfaceId: props.findSurfaceId,
    document: null,
    controller: findModel,
    active: props.isActive && state.status === 'ready',
    containsFocus: () => true,
    isInputFocused: () => inputFocused,
    reveal: () => {},
    focusInput: () => input.current?.focus(),
  });
  const shown = find.snapshot.open && props.isActive;
  const presence = useFindBarPresence(shown);
  const { onFindOpenChange } = props;
  React.useEffect(() => {
    onFindOpenChange?.(shown);
  }, [onFindOpenChange, shown]);
  const failed =
    state.status === 'error'
      ? state
      : runtime === null
        ? { failure: 'failed' as const, code: 'pdf_runtime_unavailable' }
        : preview.status === 'error'
          ? { failure: 'failed' as const, code: preview.error }
          : null;

  return (
    <PdfViewerFrame testID={props.testID} presentation={props.presentation}>
      {stopped ? (
        <MediaLoadStoppedState
          testID="pdf-viewer-stopped"
          title={props.title}
          onLoadAgain={props.onRetry}
          {...(props.onOpenInDefaultApp
            ? { handoff: { label: fileOpenActionLabel(), onPress: props.onOpenInDefaultApp } }
            : {})}
        />
      ) : failed ? (
        <PdfViewerFailureState
          failure={failed.failure}
          title={props.title}
          diagnosticCode={failed.code}
          onRetry={props.onRetry}
          onOpenInDefaultApp={props.onOpenInDefaultApp}
        />
      ) : (
        <View style={PDF_FLEX_ONE_STYLE}>
          {preview.status === 'loaded' && typeof runtime === 'string' ? (
          <MemoizedWebView
            ref={webView}
            source={webViewSource}
            style={webViewStyle}
            originWhitelist={PDF_ORIGIN_WHITELIST}
            onShouldStartLoadWithRequest={handleShouldStartLoadWithRequest}
            injectedJavaScriptBeforeContentLoaded={runtime}
            injectedJavaScriptForMainFrameOnly
            javaScriptCanOpenWindowsAutomatically={false}
            setSupportMultipleWindows={false}
            mixedContentMode="never"
            allowFileAccess={false}
            allowUniversalAccessFromFileURLs={false}
            cacheEnabled={false}
            incognito
            domStorageEnabled={false}
            sharedCookiesEnabled={false}
            thirdPartyCookiesEnabled={false}
            accessibilityLabel={props.title}
            accessibilityElementsHidden={challenge !== null}
            importantForAccessibility={challenge ? 'no-hide-descendants' : 'auto'}
            onLoadEnd={handleLoadEnd}
            onMessage={onMessage}
          />
          ) : null}
          {challenge ? (
            <PdfPasswordPrompt
              challenge={challenge}
              onSubmit={submitPassword}
              onOpenInDefaultApp={props.onOpenInDefaultApp}
            />
          ) : state.status === 'loading' ? (
            <PdfViewerLoadingState
              covers
              progress={preview.status === 'loading' ? preview.progress : null}
              onCancel={props.onCancel}
            />
          ) : null}
        </View>
      )}
      {props.showPagePill !== false && state.status === 'ready' ? (
        <PdfPagePill info={pageInfo} zoomPercent={null} tick={pillTick} />
      ) : null}
      {presence.present ? (
        <FindBarPlacement visible={shown}>
          {(presentation) => (
            <FindBar
              query={find.snapshot.query}
              options={find.snapshot.options}
              status={find.snapshot.status}
              capabilities={find.controller.capabilities}
              surfaceLabel={t('find.surface.file')}
              presentation={presentation}
              autoFocus
              inputRef={input}
              onInputFocus={() => setInputFocused(true)}
              onInputBlur={() => setInputFocused(false)}
              onQueryChange={find.controller.setQuery}
              onOptionsChange={find.controller.setOptions}
              onStep={find.controller.step}
              onStop={find.controller.stop}
              onClose={find.controller.close}
              testID="pdf-viewer-find"
            />
          )}
        </FindBarPlacement>
      ) : null}
    </PdfViewerFrame>
  );
}
