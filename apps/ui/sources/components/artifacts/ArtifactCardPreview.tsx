import * as React from 'react';
import { Platform, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { HappierArtifactPreviewCard, type HappierArtifactPreviewCardHost } from '@happier-dev/plugin-ui/presentation';

import { Icon } from '@/components/ui/icons/Icon';
import { resolveVerticalScrollEdgeMaskStyle } from '@/components/ui/scroll/resolveScrollEdgeMaskStyle';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { formatHappierDataBytes } from '@happier-dev/plugin-ui/presentation';
import { describeBoardSources } from '@/components/boards/model/boardSourcePresentation';
import { ARTIFACT_KIND_ICONS, artifactKindLabel } from './artifactKindPresentation';
import { readArtifactPreview, type ArtifactBrowserKind } from './artifactBrowserModel';

/** The band crops long content; its last lines fade into the band instead of ending mid-glyph (lab A1). */
const PREVIEW_FADE = Platform.OS === 'web' ? resolveVerticalScrollEdgeMaskStyle({ top: false, bottom: true, left: false, right: false }, { fadeSize: 32 }) : null;
const previewFrameStyle = { flex: 1, ...PREVIEW_FADE };

const renderText: HappierArtifactPreviewCardHost['renderText'] = ({ text, style, numberOfLines, typography }) => <Text numberOfLines={numberOfLines}
    useDefaultTypography={typography !== 'mono'}
    style={[typography === 'semiBold' ? Typography.default('semiBold') : typography === 'mono' ? Typography.mono() : null, style]}>{text}</Text>;

/** Host typography, kind policy and labels bind the shared, subscription-free preview. */
export const ArtifactCardPreview = React.memo(function ArtifactCardPreview(props: Readonly<{
    artifact: Parameters<typeof readArtifactPreview>[0];
    kind: ArtifactBrowserKind;
    testID?: string;
}>) {
    const preview = readArtifactPreview(props.artifact);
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
        <HappierArtifactPreviewCard preview={preview} testID={props.testID}
            colors={colors}
            htmlLabel={t('artifacts.browser.kindOne.document')}
            fileDetail={preview.kind === 'file' ? `${artifactKindLabel(props.kind)} · ${formatHappierDataBytes(preview.sizeBytes, { kind: 'storage' })}` : undefined}
            boardLabels={boardLabels} host={host} />
    </View>;
});
