import * as React from 'react';
import { View } from 'react-native';
import { WebView } from 'react-native-webview';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { MermaidActions } from './MermaidActions';
import { readMermaidDiagramSize, type MermaidDiagramSize } from './mermaidDiagramSize';
import {
    loadMermaidWebViewRuntime,
    MERMAID_WEBVIEW_MISSING_RUNTIME_SCRIPT,
    MERMAID_WEBVIEW_RENDER_EVENT,
    readLoadedMermaidWebViewRuntime,
} from './mermaidWebViewRuntime';

const MAX_MERMAID_WEBVIEW_MESSAGE_BYTES = 1_024;
const MAX_MERMAID_WEBVIEW_HEIGHT_PX = 100_000;
const MERMAID_WEBVIEW_STYLE = { flex: 1 } as const;
const MERMAID_ORIGIN_WHITELIST = ['*'];
const MemoizedWebView = React.memo(WebView);

function handleMermaidShouldStartLoadWithRequest(request: { url: string }): boolean {
    return shouldAllowMermaidWebViewNavigation(request.url);
}

type MermaidWebViewMessage =
    | Readonly<{ type: 'dimensions'; height: number; size: MermaidDiagramSize | null }>
    | Readonly<{ type: 'error' }>;

export function parseMermaidWebViewMessage(raw: unknown): MermaidWebViewMessage | null {
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_MERMAID_WEBVIEW_MESSAGE_BYTES) {
        return null;
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return null;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if (record.type === 'error') return { type: 'error' };
    if (
        record.type !== 'dimensions'
        || typeof record.height !== 'number'
        || !Number.isFinite(record.height)
        || record.height <= 0
        || record.height > MAX_MERMAID_WEBVIEW_HEIGHT_PX
    ) {
        return null;
    }
    return {
        type: 'dimensions',
        height: Math.ceil(record.height),
        size: readMermaidDiagramSize(typeof record.viewBox === 'string' ? record.viewBox : null),
    };
}

export function shouldAllowMermaidWebViewNavigation(url: string): boolean {
    return url === 'about:blank';
}

const MermaidWebView = React.memo((props: {
    content: string;
    expanded?: boolean;
    onDiagramMessage?: (message: MermaidWebViewMessage) => void;
}) => {
    const { theme } = useUnistyles();
    // The runtime is a packaged asset read on the first diagram; the box keeps its size meanwhile.
    // A failed read still triggers the page's own error path.
    const [runtime, setRuntime] = React.useState<string | null | undefined>(readLoadedMermaidWebViewRuntime);
    React.useEffect(() => {
        if (runtime !== undefined) return;
        let current = true;
        loadMermaidWebViewRuntime().then(
            (script) => { if (current) setRuntime(script); },
            () => { if (current) setRuntime(null); },
        );
        return () => { current = false; };
    }, [runtime]);
    // Never interpolate Mermaid source into HTML; treat it as data to prevent XSS.
    // Escape '<' so sequences like '</script>' cannot terminate the script tag.
    const mermaidContentLiteral = React.useMemo(
        () => JSON.stringify(props.content).replace(/</g, '\\u003c'),
        [props.content],
    );
    const backgroundColor = theme.colors.surface.elevated;
    const webViewSource = React.useMemo(() => ({
        html: `
        <!DOCTYPE html>
        <html>
        <head>
            <meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; media-src 'none'; font-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'">
            <style>
                body {
                    margin: 0;
                    padding: ${props.expanded ? 0 : 16}px;
                    background-color: ${backgroundColor};
                }
                #mermaid-container {
                    display: flex;
                    justify-content: center;
                    align-items: center;
                    width: 100%;
                }
                #mermaid-container svg {
                    max-width: 100%;
                    height: auto;
                }
                ${props.expanded ? `
                    html, body, #mermaid-container { height: 100%; overflow: hidden; }
                    #mermaid-container > svg { width: 100% !important; height: 100% !important; max-width: none !important; }
                ` : ''}
                .error {
                    color: #ff6b6b;
                    font-family: monospace;
                    white-space: pre-wrap;
                }
            </style>
        </head>
        <body>
            <div id="mermaid-container"></div>
            <script>
                document.addEventListener('${MERMAID_WEBVIEW_RENDER_EVENT}', async function() {
                    const content = ${mermaidContentLiteral};
                    const container = document.getElementById('mermaid-container');

                    try {
                        const mermaid = globalThis.HAPPIER_MERMAID;
                        const removeNavigation = globalThis.HAPPIER_MERMAID_REMOVE_NAVIGATION;
                        if (!mermaid || typeof mermaid.initialize !== 'function' || typeof mermaid.render !== 'function') {
                            throw new Error('Bundled Mermaid runtime is unavailable');
                        }
                        if (typeof removeNavigation !== 'function') {
                            throw new Error('Bundled Mermaid output policy is unavailable');
                        }
                        mermaid.initialize({
                            startOnLoad: false,
                            theme: 'dark',
                            securityLevel: 'strict'
                        });

                        const { svg } = await mermaid.render('mermaid-diagram', content);
                        const template = document.createElement('template');
                        template.innerHTML = svg;
                        removeNavigation(template.content);
                        container.replaceChildren(template.content);

                        const height = Math.max(document.body.scrollHeight || 0, container.scrollHeight || 0);
                        const viewBox = container.querySelector('svg')?.getAttribute('viewBox');
                        if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
                            window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'dimensions', height, viewBox }));
                        }
                    } catch (error) {
                        const raw = (error && error.message) ? String(error.message) : String(error);
                        const escaped = raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
                        container.innerHTML = '<div class="error">Diagram error: ' + escaped + '</div>';
                        if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
                            window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'error' }));
                        }
                    }
                }, { once: true });
            </script>
        </body>
        </html>
    `,
    }), [backgroundColor, mermaidContentLiteral, props.expanded]);

    const handleWebViewMessage = React.useCallback((event: { nativeEvent: { data: string } }) => {
        const message = parseMermaidWebViewMessage(event.nativeEvent.data);
        if (message) props.onDiagramMessage?.(message);
    }, [props.onDiagramMessage]);

    return runtime === undefined ? null : (
        <MemoizedWebView
            source={webViewSource}
            style={MERMAID_WEBVIEW_STYLE}
            scrollEnabled={false}
            originWhitelist={MERMAID_ORIGIN_WHITELIST}
            onShouldStartLoadWithRequest={handleMermaidShouldStartLoadWithRequest}
            injectedJavaScript={runtime ?? MERMAID_WEBVIEW_MISSING_RUNTIME_SCRIPT}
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
            onMessage={handleWebViewMessage}
        />
    );
});

function InlineMermaid({ content }: Readonly<{ content: string }>) {
    const [diagram, setDiagram] = React.useState<Extract<MermaidWebViewMessage, { type: 'dimensions' }> | null>(null);
    const onDiagramMessage = React.useCallback((message: MermaidWebViewMessage) => {
        setDiagram(message.type === 'dimensions' ? message : null);
    }, []);

    return (
        <View style={style.container}>
            <View style={[style.innerContainer, { height: Math.max(200, diagram?.height ?? 0) }]}>
                <MermaidActions content={content} getDiagram={diagram ? () => ({
                    size: diagram.size,
                    content: <MermaidWebView content={content} expanded />,
                }) : undefined} />
                <MermaidWebView content={content} onDiagramMessage={onDiagramMessage} />
            </View>
        </View>
    );
}

export const MermaidRenderer = React.memo(({ content }: Readonly<{ content: string }>) => {
    return <InlineMermaid key={content} content={content} />;
});

const style = StyleSheet.create((theme) => ({
    container: {
        marginVertical: 8,
        width: '100%',
    },
    innerContainer: {
        width: '100%',
        backgroundColor: theme.colors.surface.elevated,
        borderRadius: 8,
    },
}));
