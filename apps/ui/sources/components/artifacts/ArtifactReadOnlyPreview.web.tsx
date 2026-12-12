import * as React from 'react';
import type { ArtifactReadOnlyViewerV1 } from '@happier-dev/plugin-sdk/ui';
import { useUnistyles } from 'react-native-unistyles';

import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import { resolveArtifactReadOnlyViewer } from './artifactReadOnlyViewer.web';
import type { ArtifactReadOnlyPreviewProps } from './ArtifactReadOnlyPreview';

export function ArtifactReadOnlyPreview({ artifact, binaryBytes, children }: ArtifactReadOnlyPreviewProps) {
    const header = artifact.rawHeader ?? artifact.header;
    const load = resolveArtifactReadOnlyViewer(header?.kind);
    if (!load || !header) return children;
    return <OpenedPreview key={JSON.stringify([artifact.id, artifact.headerVersion, artifact.bodyVersion])}
        header={header} title={artifact.title || t('artifacts.untitled')} storedBody={artifact.body}
        binaryBytes={binaryBytes} load={load}>{children}</OpenedPreview>;
}

function OpenedPreview({ header, title, storedBody, binaryBytes, load, children }: React.PropsWithChildren<Readonly<{
    header: Readonly<Record<string, unknown>>;
    title: string;
    storedBody: ArtifactReadOnlyPreviewProps['artifact']['body'];
    binaryBytes?: Uint8Array;
    load: () => Promise<ArtifactReadOnlyViewerV1>;
}>>) {
    const { theme } = useUnistyles();
    const rootRef = React.useRef<HTMLDivElement>(null);
    const [state, setState] = React.useState<'loading' | 'ready' | 'fallback'>('loading');
    React.useEffect(() => {
        const root = rootRef.current;
        if (!root) return;
        const controller = new AbortController();
        const body = typeof storedBody === 'string'
            ? { kind: 'text' as const, text: storedBody }
            : binaryBytes && storedBody ? { kind: 'binary' as const, bytes: binaryBytes, mime: storedBody.mime } : null;
        let dispose: (() => void) | null = null;
        setState('loading');
        void load().then(viewer => {
            if (controller.signal.aborted) return;
            dispose = viewer.mount(root, { header, title, body, networkOff: true, signal: controller.signal });
            setState(dispose ? 'ready' : 'fallback');
        }).catch(() => {
            if (!controller.signal.aborted) setState('fallback');
        });
        return () => {
            controller.abort();
            // A viewer may own a React root. Release it after the host's current commit.
            if (dispose) queueMicrotask(dispose);
        };
    }, [binaryBytes, header, load, storedBody, title]);

    // Portable viewers read the same palette variables as the public browser shell.
    const viewerStyle: React.CSSProperties & Record<`--${string}`, string> = {
        '--bg': theme.colors.surface.elevated,
        '--fill': theme.colors.surface.base,
        '--fg': theme.colors.text.primary,
        '--fg2': theme.colors.text.secondary,
        '--fg3': theme.colors.text.tertiary,
        '--line': theme.colors.border.default,
        '--focus': theme.colors.border.focus,
        '--btn': theme.colors.button.primary.background,
        '--btn-fg': theme.colors.button.primary.foreground,
        colorScheme: theme.dark ? 'dark' : 'light',
        // A viewer fills a bounded frame and takes its own height in a scrolling page.
        display: state === 'fallback' ? 'none' : 'flex',
        flexDirection: 'column',
        flex: '1 1 auto',
        minHeight: 0,
        fontFamily: Typography.default().fontFamily,
    };
    return <>
        <div ref={rootRef} style={viewerStyle} hidden={state === 'fallback'} aria-busy={state === 'loading'} />
        {state === 'fallback' ? children : null}
    </>;
}
