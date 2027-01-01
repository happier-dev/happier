import * as React from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { ReturnedArtifactPreviewProps } from '@happier-dev/plugin-ui/components';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { ResultCheckLine, type VersionChecks } from '@/components/results/ResultChecks';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { DrawnWords, ReturnedPicture, usePictureShape } from './ArtifactCardPreview';
import { artifactViewRoute } from './artifactViewRoute';
import { ArtifactPictureFill, useArtifactPicture, type ArtifactPicture } from './useArtifactPicture';

type Edition = ReturnedArtifactPreviewProps['results'][number];
type Checks = VersionChecks['items'];
type Read = Readonly<{ picture: ArtifactPicture | null; checks: Checks }>;
type Reader = Readonly<{ serverId: string; lifetime: ServerAccountScopeLifetime }>;

/** Lab 13-8: the strip's pictures, and how much of a phone one figure takes, so the next one looks in. */
const THUMB = { least: 84, most: 110, gap: 12 } as const;
const PHONE_SHARE = 0.72;
/** A screen as it stands on a page: a little taller than wide. */
const FRAME_SHAPE = 0.8;
const LARGE_WIDTH = 316;
const LARGE_HEIGHT = 416;

/** Reads the edition that is open; one at a time, each with its own read. */
function EditionRead({ edition, target, onRead, serverId, lifetime }: Reader & Readonly<{ edition: Edition; target: React.RefObject<View | null>; onRead: (read: Read) => void }>) {
    const checks = React.useRef<Checks>([]);
    const keep = React.useCallback((next?: VersionChecks) => { checks.current = next?.items ?? []; }, []);
    const { picture, settled } = useArtifactPicture({ serverId, ...edition }, null, target, lifetime, undefined, true, keep);
    const say = React.useRef(onRead);
    React.useEffect(() => { say.current = onRead; });
    React.useEffect(() => { if (settled) say.current({ picture, checks: checks.current }); }, [picture, settled]);
    return null;
}

/** One edition small, from the App's picture cache. `crop` fills one frame for all; otherwise a flat picture stays flat. */
function EditionPicture({ edition, width, crop, serverId, lifetime }: Reader & Readonly<{ edition: Edition; width: number; crop: boolean }>) {
    const { theme } = useUnistyles();
    const target = React.useRef<View>(null);
    const { picture } = useArtifactPicture({ serverId, ...edition }, null, target, lifetime);
    const shape = usePictureShape(picture);
    const drawn = picture !== null && picture.kind !== 'words';
    const height = width / (drawn && !crop ? Math.max(shape, FRAME_SHAPE) : FRAME_SHAPE);
    return <View ref={target} collapsable={false} style={[styles.frame, { width, height, borderRadius: crop ? 8 : 12, borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base }]}>
        {picture === null ? <View style={styles.empty}><Icon name="file-text" size={20} color={theme.colors.text.tertiary} /></View>
            : picture.kind === 'words' ? <DrawnWords picture={picture} small={{ width, height }} />
            // It begins at its top left and runs on; a page is drawn as wide as the frame is high.
            : <View style={picture.kind === 'image' ? { width: Math.max(width, height * shape), height: Math.max(height, width / shape) } : { width, height }}>
                <ArtifactPictureFill picture={picture} width={Math.max(width, height)} />
            </View>}
    </View>;
}

/**
 * What a finished phase brought back (lab 13-8): one edition large, its words and the others beside it, then what was
 * tried and where it stands. Without a single picture the caller's own list stands there instead.
 */
export function ReturnedArtifactGallery({ results, gallery, fallback, lifetime }: Readonly<{
    results: ReturnedArtifactPreviewProps['results'];
    gallery: NonNullable<ReturnedArtifactPreviewProps['gallery']>;
    fallback: React.ReactNode;
    lifetime: ServerAccountScopeLifetime;
}>) {
    const { serverId } = lifetime.scope;
    const target = React.useRef<View>(null);
    const [width, setWidth] = React.useState(0);
    const [stripWidth, setStripWidth] = React.useState(0);
    const [at, setAt] = React.useState(0);
    // The one that is large changes together with its words, once it is read.
    const [open, setOpen] = React.useState<Read & Readonly<{ at: number }> | null>(null);
    const [tried, setTried] = React.useState<Checks>([]);
    const [ended, setEnded] = React.useState(results.length === 0);
    const reader = { serverId, lifetime };

    function onRead(read: Read) {
        if (open !== null || (read.picture !== null && read.picture.kind !== 'words')) return setOpen({ at, ...read });
        // Until one is a picture, the phase speaks in words; every edition read on the way still says what was tried.
        if (read.checks.length > 0) setTried(current => [...current, ...read.checks]);
        if (at + 1 < results.length) setAt(at + 1);
        else setEnded(true);
    }

    const edition = ended && open === null ? undefined : results[at];
    return <View ref={target} collapsable={false} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
        {edition === undefined ? null : <EditionRead key={at} {...reader} edition={edition} target={target} onRead={onRead} />}
        {open === null ? at === 0 && !ended ? null : fallback
            : gallery.narrow ? <Walk {...reader} results={results} gallery={gallery} width={width} at={at} onAt={setAt} />
            : <View style={styles.wide}>
                <Large open={open} edition={results[open.at]!} serverId={serverId} />
                <View style={styles.side}>
                    <Text variant="lead" emphasis="semiBold" accessibilityRole="header">{gallery.items[open.at]?.title}</Text>
                    {gallery.items[open.at]?.say === undefined ? null : <Text variant="reading" style={styles.say}>{gallery.items[open.at]!.say}</Text>}
                    <OpenTask onPress={() => gallery.items[open.at]?.onOpen()} label={gallery.openLabel} />
                    {results.length < 2 ? null : <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.strip} contentContainerStyle={styles.thumbs}
                        accessibilityRole="tablist" accessibilityLabel={gallery.label} onLayout={event => setStripWidth(event.nativeEvent.layout.width)}>
                        {results.map((result, index) => <Thumb key={index} {...reader} edition={result} title={gallery.items[index]?.title ?? ''} selected={index === at}
                            width={thumbWidth(stripWidth, results.length)} onPress={() => setAt(index)} />)}
                    </ScrollView>}
                </View>
            </View>}
        {open === null && at === 0 && !ended ? null : <Facts tried={open?.checks ?? tried} gallery={gallery} />}
    </View>;
}

function thumbWidth(room: number, count: number): number {
    if (room === 0) return THUMB.most;
    return Math.min(THUMB.most, Math.max(THUMB.least, Math.floor((room - RING * 2 - THUMB.gap * (count - 1)) / count)));
}

function Large({ open, edition, serverId }: Readonly<{ open: Read; edition: Edition; serverId: string }>) {
    const router = useRouter();
    const { theme } = useUnistyles();
    const { picture } = open;
    const shape = usePictureShape(picture);
    const drawn = picture !== null && picture.kind !== 'words';
    return <Pressable testID="returned-artifact-preview" accessibilityRole="link" accessibilityLabel={t('sessionWork.cameBack.open.document')}
        onPress={() => router.push(artifactViewRoute(edition.artifactId, { serverId, bodyVersion: edition.bodyVersion }))}
        style={[styles.large, drawn && shape >= 1 ? styles.flat : { width: drawn ? Math.min(LARGE_WIDTH, Math.max(shape, 9 / 20) * LARGE_HEIGHT) : LARGE_WIDTH }]}>
        {drawn ? <ReturnedPicture picture={picture} /> : <View style={[styles.frame, styles.paper, { borderColor: theme.colors.border.default }]}>
            {picture?.kind === 'words' ? <DrawnWords picture={picture} /> : <View style={styles.empty}><Icon name="file-text" size={24} color={theme.colors.text.tertiary} /></View>}
        </View>}
    </Pressable>;
}

function Thumb({ title, selected, onPress, width, ...rest }: Reader & Readonly<{ edition: Edition; title: string; selected: boolean; width: number; onPress: () => void }>) {
    const { theme } = useUnistyles();
    return <Pressable accessibilityRole="tab" accessibilityLabel={title} accessibilityState={{ selected }} onPress={onPress} style={{ width: width + RING * 2 }}>
        <View style={[styles.ring, { borderColor: selected ? theme.colors.text.primary : 'transparent' }]}>
            <EditionPicture {...rest} width={width} crop />
        </View>
        <Text variant="body" emphasis={selected ? 'medium' : 'regular'} numberOfLines={1} style={[styles.name, selected ? null : { color: theme.colors.text.secondary }]}>{title}</Text>
    </Pressable>;
}

/** A phone: one after another, each with its words under it. What was tried follows the one in front. */
function Walk({ results, gallery, width, at, onAt, ...reader }: Reader & Readonly<{
    results: ReturnedArtifactPreviewProps['results']; gallery: NonNullable<ReturnedArtifactPreviewProps['gallery']>; width: number; at: number; onAt: (at: number) => void;
}>) {
    const router = useRouter();
    const { theme } = useUnistyles();
    const figure = Math.round(width * (results.length === 1 ? 1 : PHONE_SHARE));
    const step = figure + THUMB.gap;
    if (width === 0) return null;
    return <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.walk} contentContainerStyle={styles.figures}
        snapToInterval={step} decelerationRate="fast" scrollEventThrottle={64}
        onScroll={event => {
            const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
            // The last figure never reaches the left edge.
            const last = contentOffset.x + layoutMeasurement.width >= contentSize.width - 2;
            const next = last ? results.length - 1 : Math.round(contentOffset.x / step);
            if (next !== at && next >= 0 && next < results.length) onAt(next);
        }}>
        {results.map((edition, index) => <View key={index} style={{ width: figure }}>
            <Pressable accessibilityRole="link" accessibilityLabel={`${gallery.items[index]?.title}. ${t('sessionWork.cameBack.open.document')}`}
                onPress={() => router.push(artifactViewRoute(edition.artifactId, { serverId: reader.serverId, bodyVersion: edition.bodyVersion }))}>
                <EditionPicture {...reader} edition={edition} width={figure} crop={false} />
            </Pressable>
            <Pressable accessibilityRole="link" accessibilityLabel={`${gallery.items[index]?.title}. ${gallery.openLabel}`} onPress={() => gallery.items[index]?.onOpen()} style={styles.caption}>
                <Text variant="body" emphasis="semiBold">{gallery.items[index]?.title}</Text>
                {gallery.items[index]?.say === undefined ? null : <Text variant="body" style={{ color: theme.colors.text.secondary }}>{gallery.items[index]!.say}</Text>}
            </Pressable>
        </View>)}
    </ScrollView>;
}

function OpenTask({ label, onPress }: Readonly<{ label: string; onPress: () => void }>) {
    const { theme } = useUnistyles();
    return <Pressable accessibilityRole="link" accessibilityLabel={label} onPress={onPress} hitSlop={8} style={[styles.link, { borderBottomColor: theme.colors.border.default }]}>
        <Text variant="body" style={{ color: theme.colors.text.secondary }}>{label}</Text>
    </Pressable>;
}

function Facts({ tried, gallery }: Readonly<{ tried: Checks; gallery: NonNullable<ReturnedArtifactPreviewProps['gallery']> }>) {
    if (tried.length === 0 && (gallery.stands === undefined || gallery.stands === null)) return null;
    const column = gallery.narrow ? undefined : styles.column;
    return <View style={gallery.narrow ? styles.factsNarrow : styles.facts}>
        {tried.length === 0 ? null : <View style={column}>
            <Text variant="label" emphasis="semiBold" accessibilityRole="header" style={styles.factsTitle}>{gallery.triedHeading}</Text>
            {tried.map((check, index) => <ResultCheckLine key={index} testID={`returned-artifact-check:${index}`} check={check} />)}
        </View>}
        {gallery.stands === undefined || gallery.stands === null ? null : <View style={column}>{gallery.stands}</View>}
    </View>;
}

/** The chosen one's ring stands off its picture. */
const RING = 4;
const styles = StyleSheet.create({
    wide: { flexDirection: 'row', alignItems: 'stretch', gap: 38, marginTop: 22, marginBottom: 6 },
    large: { flexShrink: 0, alignSelf: 'flex-start', maxWidth: '50%' },
    flat: { width: '50%' },
    paper: { width: '100%', aspectRatio: FRAME_SHAPE, borderRadius: 12 },
    frame: { overflow: 'hidden', borderWidth: 1 },
    empty: { flex: 1, alignItems: 'center', justifyContent: 'center' },
    side: { flex: 1, minWidth: 0, alignItems: 'flex-start', paddingTop: 4 },
    say: { maxWidth: 460, marginTop: 5 },
    link: { marginTop: 10, borderBottomWidth: 1 },
    strip: { flexGrow: 0, alignSelf: 'stretch', marginLeft: -RING, marginTop: 'auto', paddingTop: 22 },
    thumbs: { gap: THUMB.gap - RING * 2, paddingBottom: 2 },
    ring: { padding: RING - 2, borderWidth: 2, borderRadius: 12, alignSelf: 'flex-start' },
    name: { paddingTop: 4, paddingLeft: RING + 1 },
    walk: { marginTop: 16 },
    figures: { gap: THUMB.gap, paddingBottom: 14 },
    caption: { paddingTop: 10, paddingHorizontal: 2 },
    facts: { flexDirection: 'row', gap: 32, marginTop: 26 },
    factsNarrow: { gap: 18, marginTop: 18 },
    factsTitle: { marginBottom: 4 },
    column: { flex: 1, minWidth: 0 },
});
