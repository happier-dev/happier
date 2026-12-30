import * as React from 'react';
import { Platform, View } from 'react-native';
import type { ArtifactHtmlBundleV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';

import { buildStillPage } from './readArtifactPicture';

/** The page is laid out in a frame this low, so what it asks of the window's height doesn't count as its own. */
const PROBE_HEIGHT = 160;

function readPageHeight(document: Document): number | null {
    // A page that scrolls inside itself, like an app, takes the room it is given.
    const view = document.defaultView;
    const scrollsInside = [...document.body.querySelectorAll('*')].some(element => element.scrollHeight > element.clientHeight + 1
        && /auto|scroll/.test(view?.getComputedStyle(element).overflowY ?? ''));
    return scrollsInside ? null : document.documentElement.scrollHeight;
}

/**
 * How high a saved page is at the width it is shown, up to `most`; `null` until that is known. The page itself runs in an
 * opaque frame nobody can measure, so its still copy is laid out unseen: without scripts, network, links or a person's input.
 */
export function usePageHeight(bundle: ArtifactHtmlBundleV1 | null, most: number): Readonly<{ height: number | null; probe: React.ReactNode }> {
    const [still, setStill] = React.useState<Readonly<{ bundle: ArtifactHtmlBundleV1; html: string }> | null>(null);
    const [natural, setNatural] = React.useState<Readonly<{ bundle: ArtifactHtmlBundleV1; height: number | null }> | null>(null);
    const frame = React.useRef<HTMLIFrameElement | null>(null);
    React.useEffect(() => {
        if (Platform.OS !== 'web' || !bundle) return;
        let current = true;
        void buildStillPage(bundle).catch(() => '').then(html => { if (current) setStill({ bundle, html }); });
        return () => { current = false; };
    }, [bundle]);
    if (Platform.OS !== 'web' || !bundle) return { height: most, probe: null };
    const html = still?.bundle === bundle ? still.html : null;
    // Empty until its scripts run: it takes the room it is given.
    if (html === '') return { height: most, probe: null };
    const measure = () => {
        const document = frame.current?.contentDocument;
        if (document?.body) setNatural({ bundle, height: readPageHeight(document) });
    };
    return {
        height: natural?.bundle === bundle ? Math.min(most, natural.height ?? most) : null,
        probe: html === null ? null : <View pointerEvents="none" aria-hidden style={probeStyle} onLayout={measure}>
            {React.createElement('iframe', { ref: frame, sandbox: 'allow-same-origin', srcDoc: html, title: '', tabIndex: -1, inert: true, 'aria-hidden': true,
                referrerPolicy: 'no-referrer', scrolling: 'no', onLoad: measure, style: { display: 'block', width: '100%', height: '100%', border: 0 } })}
        </View>,
    };
}

const probeStyle = { position: 'absolute', top: 0, left: 0, right: 0, height: PROBE_HEIGHT, opacity: 0, zIndex: -1 } as const;
