import * as React from 'react';
import { Image, Platform, Pressable, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import type { ArtifactHtmlBundleV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { HappierArtifactPreviewCard, type HappierArtifactPreviewCardHost } from '@happier-dev/plugin-ui/presentation';

import type { ReturnedArtifactPreviewProps } from '@happier-dev/plugin-ui/components';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useProjectAccountLifetime } from '@/components/projects/useProjectContext';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { artifactViewRoute } from './artifactViewRoute';
import { ReturnedReviews } from '@/components/results/ReturnedReviews';

import { Icon } from '@/components/ui/icons/Icon';
import { resolveVerticalScrollEdgeMaskStyle } from '@/components/ui/scroll/resolveScrollEdgeMaskStyle';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { formatAppDataBytes } from '@/utils/datetime/formatAppDataBytes';
import { describeBoardSources } from '@/components/boards/model/boardSourcePresentation';
import { ARTIFACT_KIND_ICONS, artifactKindLabel } from './artifactKindPresentation';
import { classifyArtifactViewKind, readArtifactPreview, type ArtifactViewKind } from './artifactBrowserModel';
import { readDocumentPreviewLines } from './readDocumentPreviewLines';
import { ArtifactPictureFill, holdsWordsOf, useArtifactPicture, useLivePagePicture, type ArtifactPicture, type ArtifactPictureEntry } from './useArtifactPicture';

/** The band crops long content; its last lines fade into the band instead of ending mid-glyph (lab A1). */
const PREVIEW_FADE = Platform.OS === 'web' ? resolveVerticalScrollEdgeMaskStyle({ top: false, bottom: true, left: false, right: false }, { fadeSize: 32 }) : null;
const previewFrameStyle = { flex: 1, ...PREVIEW_FADE };

const renderText: HappierArtifactPreviewCardHost['renderText'] = ({ text, style, numberOfLines, typography }) => <Text numberOfLines={numberOfLines}
    useDefaultTypography={typography !== 'mono'}
    style={[typography === 'semiBold' ? Typography.default('semiBold') : typography === 'mono' ? Typography.mono() : null, style]}>{text}</Text>;

/** Host typography, kind policy and labels bind the shared, subscription-free preview. */
export const ArtifactCardPreview = React.memo(function ArtifactCardPreview(props: Readonly<{
    artifact: Parameters<typeof readArtifactPreview>[0];
    kind: ArtifactViewKind;
    testID?: string;
}>) {
    const preview = readArtifactPreview(props.artifact);
    const document = preview.kind === 'markdown' ? preview.text : null;
    const lines = React.useMemo(() => document === null ? [] : readDocumentPreviewLines(document), [document]);
    const { theme } = useUnistyles();
    const { primary, secondary, tertiary } = theme.colors.text;
    const paper = theme.colors.surface.base;
    const paperBorder = theme.colors.border.default;
    const colors = React.useMemo(() => ({ primary, secondary, tertiary, paper, paperBorder }), [primary, secondary, tertiary, paper, paperBorder]);
    const layout = preview.kind === 'board' ? t(`boards.header.${preview.layout.mode === 'canvas' ? 'canvas' : 'byStatus'}`) : undefined;
    const sources = preview.kind === 'board' ? describeBoardSources(preview.layout.source) : '';
    const widgetCount = preview.kind === 'board' ? t('sessionBoard.sidebar.widgetCount', { count: preview.layout.widgets.length }) : '';
    const widget = t('boards.widgets.kind');
    const widthOne = t('boards.widgets.widthOne');
    const widthTwo = t('boards.widgets.widthTwo');
    const boardLabels = React.useMemo(() => layout === undefined ? undefined : ({ layout, sources, widgetCount, widget, widthOne, widthTwo }),
        [layout, sources, widgetCount, widget, widthOne, widthTwo]);
    const fallbackIcon = ARTIFACT_KIND_ICONS[props.kind];
    const host = React.useMemo<HappierArtifactPreviewCardHost>(() => ({ renderText,
        renderIcon: ({ name, size, color }) => <Icon name={name === 'fallback' ? fallbackIcon : name} size={size} color={color} />,
    }), [fallbackIcon]);
    return <View style={previewFrameStyle}>
        <HappierArtifactPreviewCard preview={preview.kind === 'markdown' ? { kind: 'markdown', lines } : preview} testID={props.testID}
            colors={colors}
            htmlLabel={t('artifacts.browser.kindOne.document')}
            fileDetail={preview.kind === 'file' ? `${artifactKindLabel(props.kind)} · ${formatAppDataBytes(preview.sizeBytes, { kind: 'storage' })}` : undefined}
            boardLabels={boardLabels} host={host} />
    </View>;
});

/** A card's words are drawn at this width and shown small, so a document keeps its real lines. */
const PAPER_WIDTH = 200;

type PictureProps = Readonly<{
    /** What this device already holds of the entry. */
    held: DecryptedArtifact | null;
    /** The width and height of a picture beside a row. Absent: it fills a card. */
    small?: Readonly<{ width: number; height: number }>;
    /** As wide as its place and in its own shape, never higher than a page. That place stands empty until it is read. */
    shaped?: boolean;
    /** Until there is a picture, or where none can be made. */
    fallback: React.ReactNode;
    testID?: string;
}>;

/**
 * The preview of one version, wherever it is shown, on a card or small beside a row: its first lines, the picture
 * itself, or the page as it stands without its scripts.
 */
export function ArtifactPicturePreview({ entry, onWithheld, ...props }: PictureProps & Readonly<{
    entry: ArtifactPictureEntry;
    /** The Home gives this reader none of that entry, or it is gone. */
    onWithheld?: () => void;
}>) {
    const target = React.useRef<View>(null);
    const words = holdsWordsOf(props.held, entry.bodyVersion);
    return <View ref={target} collapsable={false} style={props.shaped ? undefined : pictureFrameStyle}>
        {words ? <Drawn {...props} picture={null} words={props.held} /> : <ReadPicture {...props} entry={entry} onWithheld={onWithheld} target={target} />}
    </View>;
}

function ReadPicture({ entry, onWithheld, target, ...props }: PictureProps & Readonly<{ entry: ArtifactPictureEntry; onWithheld?: () => void; target: React.RefObject<View | null> }>) {
    const { lifetime } = useProjectAccountLifetime(entry.serverId);
    const { picture, settled } = useArtifactPicture(entry, props.held, target, lifetime, onWithheld);
    return props.shaped && picture === null && !settled ? <View style={pageShapeStyle} /> : <Drawn {...props} picture={picture} />;
}

/** The returned edition uses the same preview read and drawing as the Artifact browser. Returned Reviews stand below it by name. */
export function ReturnedArtifactPreview({ results, fallback, task, lifetime }: Omit<ReturnedArtifactPreviewProps, 'gallery'> & Readonly<{
    lifetime: ServerAccountScopeLifetime;
}>) {
    const target = React.useRef<View>(null);
    if (results.length === 0) return <>{fallback}</>;
    return <View ref={target} collapsable={false} style={returnedStyle}>
        <ReturnedArtifactCandidate key={JSON.stringify([lifetime.scope, results])} results={results} index={0} fallback={fallback}
            task={task} lifetime={lifetime} target={target} />
        <ReturnedReviews results={results} task={task} scope={lifetime.scope} />
    </View>;
}

function ReturnedArtifactCandidate({ results, index, fallback, beginning, task, lifetime, target }: Omit<ReturnedArtifactPreviewProps, 'gallery'> & Readonly<{
    index: number;
    beginning?: React.ReactElement;
    lifetime: ServerAccountScopeLifetime;
    target: React.RefObject<View | null>;
}>) {
    const { serverId } = lifetime.scope;
    const { artifactId, bodyVersion } = results[index]!;
    const router = useRouter();
    const { theme } = useUnistyles();
    const { picture, settled } = useArtifactPicture({ serverId, artifactId, bodyVersion }, null, target, lifetime, undefined, true);
    const frame = (drawn?: React.ReactElement) => <View testID="returned-artifact-frame" style={[returnedPictureStyle, returnedFrameStyle, { borderColor: theme.colors.border.default }]}>{drawn}</View>;
    const shown = picture === null ? null : <Pressable testID="returned-artifact-preview" accessibilityRole="link"
        accessibilityLabel={t('sessionWork.cameBack.open.document')} style={picture.kind === 'words' ? [returnedPictureStyle, returnedWordsStyle, { borderColor: theme.colors.border.default }] : undefined}
        onPress={() => router.push(artifactViewRoute(artifactId, { serverId, bodyVersion, owningTask: task }))}>
        {picture.kind === 'words' ? <Drawn picture={picture} fallback={null} /> : frame(<FittedPicture picture={picture} />)}
    </Pressable>;
    // Keep the first readable beginning in view while looking for an actual picture.
    if (settled && (picture === null || picture.kind === 'words') && results[index + 1] !== undefined) {
        return <ReturnedArtifactCandidate results={results} index={index + 1} fallback={fallback}
            beginning={beginning ?? shown ?? undefined} task={task} lifetime={lifetime} target={target} />;
    }
    // A picture's frame stands before it is read, so the buttons below don't move away under a press.
    return <>{(picture?.kind === 'words' ? beginning : null) ?? shown ?? beginning ?? (settled ? fallback : frame())}</>;
}

/** The whole picture within the frame that was there before it; of a very long one, its top. */
function FittedPicture({ picture }: Readonly<{ picture: Exclude<ArtifactPicture, { kind: 'words' }> }>) {
    const shape = usePictureShape(picture);
    const box = Math.max(shape, TALLEST_SHAPE);
    return <View style={{ width: `${Math.min(1, box / RETURNED_FRAME_SHAPE) * 100}%`, maxWidth: box * (RETURNED_PICTURE_HEIGHT - 2), aspectRatio: box, overflow: 'hidden' }}>
        <View style={{ aspectRatio: shape }}><ArtifactPictureFill picture={picture} /></View>
    </View>;
}

/** A returned picture in its own shape (lab 13-8): a tall screenshot stays tall, and a very long one shows its top. */
export function ReturnedPicture({ picture }: Readonly<{ picture: Exclude<ArtifactPicture, { kind: 'words' }> }>) {
    const { theme } = useUnistyles();
    const shape = usePictureShape(picture);
    const box = Math.max(shape, TALLEST_SHAPE);
    return <View style={[returnedPictureStyle, { aspectRatio: box, maxWidth: box * RETURNED_PICTURE_HEIGHT, borderColor: theme.colors.border.default }]}>
        <View style={{ aspectRatio: shape }}><ArtifactPictureFill picture={picture} /></View>
    </View>;
}

/** The first lines of a document, small on its own paper. */
export function DrawnWords(props: Readonly<{ picture: Extract<ArtifactPicture, { kind: 'words' }>; small?: PictureProps['small'] }>) {
    return <Drawn {...props} fallback={null} />;
}

/** Width over height: the picture's own once it is known, and a page's until then. */
export function usePictureShape(picture: ArtifactPicture | null): number {
    const uri = picture?.kind === 'image' ? picture.uri : null;
    const [shape, setShape] = React.useState(PAGE_SHAPE);
    React.useEffect(() => {
        if (uri === null) return;
        let current = true;
        Image.getSize(uri, (width, height) => { if (current && width > 0 && height > 0) setShape(width / height); }, () => undefined);
        return () => { current = false; };
    }, [uri]);
    return uri === null ? PAGE_SHAPE : shape;
}

/** The same for a live page, which has no versions. */
export function LivePagePreview({ page, ...props }: Omit<PictureProps, 'held'> & Readonly<{ page: ArtifactHtmlBundleV1 }>) {
    const target = React.useRef<View>(null);
    const picture = useLivePagePicture(page, target);
    return <View ref={target} collapsable={false} style={pictureFrameStyle}><Drawn {...props} picture={picture} /></View>;
}

function Drawn({ shaped, ...props }: Omit<PictureProps, 'held'> & Readonly<{ picture: ArtifactPicture | null; words?: DecryptedArtifact | null }>) {
    const shape = usePictureShape(shaped ? props.picture : null);
    if (!shaped || (!props.picture && !props.words)) return <DrawnContent {...props} />;
    return <View style={[pageShapeStyle, { aspectRatio: props.words || props.picture?.kind === 'words' ? WORDS_SHAPE : Math.max(shape, PAGE_SHAPE) }]}><DrawnContent {...props} /></View>;
}

function DrawnContent({ picture, words, small, fallback, testID }: Omit<PictureProps, 'held' | 'shaped'> & Readonly<{ picture: ArtifactPicture | null; words?: DecryptedArtifact | null }>) {
    const read = React.useMemo(() => picture?.kind === 'words'
        ? { id: '', title: null, header: { title: null, excerpt: picture.text, ...(picture.mimeType === 'text/markdown' || picture.mimeType === 'text/csv' ? { mime: picture.mimeType } : {}) } } : null, [picture]);
    if (picture && picture.kind !== 'words') return <ArtifactPictureFill picture={picture} width={small?.width} />;
    const artifact = words ?? read;
    if (!artifact) return fallback;
    const card = <ArtifactCardPreview artifact={artifact} kind={words ? classifyArtifactViewKind(words) : 'document'} testID={testID} />;
    if (!small) return card;
    const scale = small.width / PAPER_WIDTH;
    return <View style={[paperStyle, { height: small.height / scale, transform: [{ scale }] }]}>{card}</View>;
}

/** A page, and a picture until its own shape is known. */
const PAGE_SHAPE = 1.6;
/** The first lines of a document. */
const WORDS_SHAPE = 2;
/** A phone's screen. */
const TALLEST_SHAPE = 9 / 20;
const RETURNED_PICTURE_HEIGHT = 416;
/** 337 high in a phone's card, and never higher than on a computer. */
const RETURNED_FRAME_SHAPE = 308 / 337;
const returnedFrameStyle = { aspectRatio: RETURNED_FRAME_SHAPE, maxHeight: RETURNED_PICTURE_HEIGHT, alignItems: 'center', justifyContent: 'center' } as const;
const returnedStyle = { gap: 12 } as const;
const returnedPictureStyle = { width: '100%', overflow: 'hidden', borderRadius: 12, borderWidth: 1 } as const;
const returnedWordsStyle = { aspectRatio: WORDS_SHAPE, maxWidth: 480 } as const;
const pageShapeStyle = { width: '100%', aspectRatio: PAGE_SHAPE, overflow: 'hidden' } as const;
const pictureFrameStyle = { flex: 1, alignSelf: 'stretch', justifyContent: 'center' } as const;
const paperStyle = { position: 'absolute', top: 0, left: 0, width: PAPER_WIDTH, transformOrigin: 'top left' } as const;
