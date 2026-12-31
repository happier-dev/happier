import * as React from 'react';
import { Platform, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import type { ArtifactHtmlBundleV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { HappierArtifactPreviewCard, type HappierArtifactPreviewCardHost } from '@happier-dev/plugin-ui/presentation';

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
    /** Until there is a picture, or where none can be made. */
    fallback: React.ReactElement;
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
    return <View ref={target} collapsable={false} style={pictureFrameStyle}>
        {words ? <Drawn {...props} picture={null} words={props.held} /> : <ReadPicture {...props} entry={entry} onWithheld={onWithheld} target={target} />}
    </View>;
}

function ReadPicture({ entry, onWithheld, target, ...props }: PictureProps & Readonly<{ entry: ArtifactPictureEntry; onWithheld?: () => void; target: React.RefObject<View | null> }>) {
    return <Drawn {...props} picture={useArtifactPicture(entry, props.held, target, onWithheld)} />;
}

/** The same for a live page, which has no versions. */
export function LivePagePreview({ page, ...props }: Omit<PictureProps, 'held'> & Readonly<{ page: ArtifactHtmlBundleV1 }>) {
    const target = React.useRef<View>(null);
    const picture = useLivePagePicture(page, target);
    return <View ref={target} collapsable={false} style={pictureFrameStyle}><Drawn {...props} picture={picture} /></View>;
}

function Drawn({ picture, words, small, fallback, testID }: Omit<PictureProps, 'held'> & Readonly<{ picture: ArtifactPicture | null; words?: DecryptedArtifact | null }>) {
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

const pictureFrameStyle = { flex: 1, alignSelf: 'stretch', justifyContent: 'center' } as const;
const paperStyle = { position: 'absolute', top: 0, left: 0, width: PAPER_WIDTH, transformOrigin: 'top left' } as const;
