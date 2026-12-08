import * as React from 'react';
import type { ArtifactReadOnlyViewerV1 } from '@happier-dev/plugin-sdk/ui';

import { t } from '@/text';

import { artifactReadOnlyViewerLoaders } from './artifactReadOnlyViewerLoaders.generated.js';
import type { ArtifactReadOnlyPreviewProps } from './ArtifactReadOnlyPreview';

/** Resolve only for an opened artifact. Card summaries never enter the viewer graph. */
export function readArtifactPreview(kind: unknown): (() => Promise<ArtifactReadOnlyViewerV1>) | undefined {
    return typeof kind === 'string' ? artifactReadOnlyViewerLoaders.get(kind) : undefined;
}

export function ArtifactReadOnlyPreview({ artifact, binaryBytes, children }: ArtifactReadOnlyPreviewProps) {
    const header = artifact.rawHeader ?? artifact.header;
    const load = readArtifactPreview(header?.kind);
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

    return <>
        <div ref={rootRef} hidden={state === 'fallback'} aria-busy={state === 'loading'} />
        {state === 'fallback' ? children : null}
    </>;
}
