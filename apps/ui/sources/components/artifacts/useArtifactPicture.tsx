import * as React from 'react';
import { Image, Platform, StyleSheet, View } from 'react-native';
import type { ArtifactHtmlBundleV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { useUnistyles } from 'react-native-unistyles';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useFilePreviewSource, type FilePreviewSource } from '@/components/ui/media/useFilePreviewSource';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useOnScreen } from '@/components/ui/presentation/useOnScreen';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';

import { readArtifactPreview } from './artifactBrowserModel';
import { buildStillPage, PICTURE_WITHHELD, readArtifactPicture, STILL_PAGE_MIME, STILL_PAGE_WIDTH } from './readArtifactPicture';

/** Which entry, and which of its versions. A version never changes, so together they name one picture. */
export type ArtifactPictureEntry = Readonly<{ serverId: string; artifactId: string; bodyVersion?: number }>;

/** What stands in the picture: the picture itself, a page without its scripts, or words nobody held yet. */
export type ArtifactPicture =
    | Readonly<{ kind: 'image'; uri: string }>
    | Readonly<{ kind: 'page'; html: string }>
    | Readonly<{ kind: 'words'; text: string; mimeType?: string }>;

/** A page is laid out as in a window of this width and shown small, so it looks as it does on a computer. */
const WINDOW_WIDTH = STILL_PAGE_WIDTH;
/** A phone would need a web view of its own for every row, so a page keeps its icon there. */
const DRAWS_PAGES = Platform.OS === 'web';

/**
 * The small picture of one version, opened on this device through the entry's own read. It is read once `target` is on
 * screen, one after another over the whole App, and then held in the App's picture cache: off screen, or on a hidden
 * page, nothing starts. Null: not there yet, or there is nothing to draw. `onWithheld`: the Home gives this reader none of it.
 */
export function useArtifactPicture(entry: ArtifactPictureEntry, held: DecryptedArtifact | null, target: React.RefObject<View | null>, lifetime: ServerAccountScopeLifetime | null, onWithheld?: () => void, readOnOpen = false, onChecks?: Parameters<typeof readArtifactPicture>[4]) {
    const { artifactId, bodyVersion = held?.bodyVersion } = entry;
    const onScreen = useOnScreen(target);
    const presented = useLayoutPresentationActive();
    const wanted = presented && onScreen;
    const seen = React.useRef(false);
    seen.current ||= wanted;
    const source = React.useMemo((): FilePreviewSource => lifetime && bodyVersion !== undefined
        ? { kind: 'resource', id: JSON.stringify(['artifact-picture', lifetime.scope, artifactId]), name: 'picture', lifetime,
            readBytes: signal => readArtifactPicture({ artifactId, bodyVersion }, lifetime, DRAWS_PAGES, signal, onChecks) }
        : { kind: 'uri', uri: '' }, [artifactId, bodyVersion, lifetime, onChecks]);
    const read = useFilePreviewSource({ enabled: source.kind === 'resource' && seen.current && canHavePicture(held), cacheOnly: !wanted && !readOnOpen,
        source, cacheKey: readOnOpen ? null : `version:${bodyVersion}` });
    const withheld = read.status === 'error' && read.errorCode === PICTURE_WITHHELD;
    const say = React.useRef(onWithheld);
    React.useEffect(() => { say.current = onWithheld; });
    React.useEffect(() => { if (withheld) say.current?.(); }, [withheld]);
    const picture = React.useMemo<ArtifactPicture | null>(() => {
        if (read.status !== 'loaded') return null;
        if (read.text === undefined) return read.uri ? { kind: 'image', uri: read.uri } : null;
        if (!read.text) return null;
        return read.mimeType === STILL_PAGE_MIME ? { kind: 'page', html: read.text } : { kind: 'words', text: read.text, mimeType: read.mimeType };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- the read's own values, not its object.
    }, [read.status, read.uri, read.status === 'loaded' ? read.text : undefined]);
    return { picture, settled: read.status === 'loaded' || read.status === 'error' || !canHavePicture(held) };
}

/** A live page has no versions: the page as it is now, which its place already holds. */
export function useLivePagePicture(page: ArtifactHtmlBundleV1, target: React.RefObject<View | null>): ArtifactPicture | null {
    const onScreen = useOnScreen(target);
    const wanted = useLayoutPresentationActive() && onScreen && DRAWS_PAGES;
    const [html, setHtml] = React.useState('');
    React.useEffect(() => {
        if (!wanted) return;
        let current = true;
        void buildStillPage(page).catch(() => '').then(next => { if (current) setHtml(next); });
        return () => { current = false; };
    }, [page, wanted]);
    return React.useMemo(() => html ? { kind: 'page', html } : null, [html]);
}

/** The first lines this device already holds are the newest version's; those of another version are read. */
export function holdsWordsOf(held: DecryptedArtifact | null, bodyVersion: number | undefined): held is DecryptedArtifact {
    if (!held?.isDecrypted || (bodyVersion !== undefined && held.bodyVersion !== bodyVersion)) return false;
    const { kind } = readArtifactPreview(held);
    return kind === 'markdown' || kind === 'code' || kind === 'table' || kind === 'board' || kind === 'workflow';
}

/** What the entry's own header says it is: a file no small picture can be made of is never read for one. */
function canHavePicture(held: DecryptedArtifact | null): boolean {
    if (!held) return true;
    if (!held.isDecrypted) return false;
    const { kind } = readArtifactPreview(held);
    if (kind === 'html') return DRAWS_PAGES;
    if (kind === 'image') return true;
    const mime = held.header?.mime;
    return kind !== 'file' && (typeof mime !== 'string' || mime.startsWith('text/') || mime === 'application/json');
}

/** A picture or a page, filling the box it stands in. `width` is that box's, when its place already knows it. */
export function ArtifactPictureFill({ picture, width }: Readonly<{ picture: Exclude<ArtifactPicture, { kind: 'words' }>; width?: number }>) {
    const { theme } = useUnistyles();
    const [measured, setMeasured] = React.useState(0);
    const shown = width ?? measured;
    if (picture.kind === 'image') return <Image source={{ uri: picture.uri }} style={StyleSheet.absoluteFill} resizeMode="cover" />;
    const scale = shown / WINDOW_WIDTH;
    return <View style={[StyleSheet.absoluteFill, styles.clip]} onLayout={width === undefined ? event => setMeasured(event.nativeEvent.layout.width) : undefined}>
        {shown > 0 ? <View style={[styles.window, { transform: [{ scale }] }]}>
            {/* An empty sandbox runs no script, follows no link and reaches nothing but the document itself. */}
            {React.createElement('iframe', { sandbox: '', srcDoc: picture.html, title: '', tabIndex: -1, inert: true, 'aria-hidden': true, scrolling: 'no',
                referrerPolicy: 'no-referrer', style: { display: 'block', width: '100%', height: '100%', border: 0, pointerEvents: 'none', colorScheme: theme.dark ? 'dark' : 'light' } })}
        </View> : null}
    </View>;
}

const styles = StyleSheet.create({
    clip: { overflow: 'hidden' },
    // As high as it is wide: every place that shows it is wider than high.
    window: { position: 'absolute', top: 0, left: 0, width: WINDOW_WIDTH, height: WINDOW_WIDTH, transformOrigin: 'top left' },
});
