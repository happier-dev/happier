import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { useInitialPresentationProducer } from '@/components/ui/presentation/InitialPresentationReadinessContext';
import { MermaidActions } from './MermaidActions';
import { readMermaidDiagramSize } from './mermaidDiagramSize';
import type { MermaidViewerDiagram } from './MermaidViewerModal';
import { sanitizeRenderedMermaidSvg } from './mermaidSanitize';

const webStyle: React.CSSProperties = {
    backgroundColor: '#1a1a1a',
    borderRadius: 8,
    padding: 16,
    overflow: 'auto',
};

const WebDiv: React.ElementType<{
    style?: React.CSSProperties;
    dangerouslySetInnerHTML?: { __html: string };
}> = 'div';

let nextMermaidRenderId = 0;

function getViewerDiagram(svg: string) {
    const template = document.createElement('template');
    template.innerHTML = svg;
    const size = readMermaidDiagramSize(template.content.querySelector('svg')?.getAttribute('viewBox') ?? null);
    // The preview remains mounted. An isolated document keeps its SVG ids and CSS local to each copy.
    const srcDoc = `<!doctype html><meta charset="utf-8">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
        <style>
            html, body { margin: 0; width: 100%; height: 100%; overflow: hidden; }
            body > svg { width: 100% !important; height: 100% !important; max-width: none !important; display: block; }
        </style>${svg}`;
    return {
        size,
        content: <iframe title={t('markdown.mermaidViewer.title')} tabIndex={-1} sandbox="" srcDoc={srcDoc}
            style={{ display: 'block', width: '100%', height: '100%', border: 0, backgroundColor: webStyle.backgroundColor }} />,
    };
}

export const MermaidRenderer = React.memo((props: {
    content: string;
}) => {
    const [renderState, setRenderState] = React.useState<Readonly<{
        content: string;
        status: 'error' | 'pending' | 'ready';
        svg: string | null;
    }>>(() => ({
        content: props.content,
        status: 'pending',
        svg: null,
    }));
    const currentRenderState = renderState.content === props.content
        ? renderState
        : { content: props.content, status: 'pending' as const, svg: null };
    useInitialPresentationProducer({
        producerKey: `mermaid:${props.content}`,
        terminal: currentRenderState.status !== 'pending',
    });

    React.useEffect(() => {
        let isMounted = true;

        const renderMermaid = async () => {
            try {
                const mermaidModule = await import('mermaid');
                const mermaid = mermaidModule.default;
                mermaid.initialize({
                    startOnLoad: false,
                    theme: 'dark',
                });
                const { svg } = await mermaid.render(`mermaid-${++nextMermaidRenderId}`, props.content);
                if (isMounted) {
                    setRenderState({
                        content: props.content,
                        status: 'ready',
                        svg: sanitizeRenderedMermaidSvg(svg),
                    });
                }
            } catch {
                if (isMounted) {
                    setRenderState({
                        content: props.content,
                        status: 'error',
                        svg: null,
                    });
                }
            }
        };

        void renderMermaid();
        return () => {
            isMounted = false;
        };
    }, [props.content]);

    if (currentRenderState.status === 'error') {
        return (
            <View testID="mermaid-render-error" style={[style.container, style.errorContainer]}>
                <View style={style.errorContent}>
                    <Text style={style.errorText}>{t('markdown.mermaidRenderFailed')}</Text>
                    <View style={style.codeBlock}>
                        <Text testID="mermaid-error-source" style={style.codeText}>{props.content}</Text>
                    </View>
                </View>
            </View>
        );
    }

    if (currentRenderState.status !== 'ready' || !currentRenderState.svg) {
        return (
            <View style={[style.container, style.loadingContainer]}>
                <View style={style.loadingPlaceholder} />
            </View>
        );
    }

    const svg = currentRenderState.svg;
    return (
        <View style={style.container}>
            <View style={style.diagramWrapper}>
                <MermaidActions content={props.content} getDiagram={() => getViewerDiagram(svg)} />
                <WebDiv
                    style={webStyle}
                    dangerouslySetInnerHTML={{ __html: svg }}
                />
            </View>
        </View>
    );
});

const style = StyleSheet.create((theme) => ({
    container: {
        marginVertical: 8,
        width: '100%',
    },
    diagramWrapper: {
        position: 'relative',
        width: '100%',
    },
    loadingContainer: {
        justifyContent: 'center',
        alignItems: 'center',
        height: 100,
    },
    loadingPlaceholder: {
        width: 200,
        height: 20,
        backgroundColor: theme.colors.border.default,
        borderRadius: 4,
    },
    errorContainer: {
        backgroundColor: theme.colors.surface.elevated,
        borderRadius: 8,
        padding: 16,
    },
    errorContent: {
        flexDirection: 'column',
        gap: 12,
    },
    errorText: {
        ...Typography.default('semiBold'),
        color: theme.colors.text.primary,
        fontSize: 16,
    },
    codeBlock: {
        backgroundColor: theme.colors.surface.inset,
        borderRadius: 4,
        padding: 12,
    },
    codeText: {
        ...Typography.mono(),
        color: theme.colors.text.primary,
        fontSize: 14,
        lineHeight: 20,
    },
}));
