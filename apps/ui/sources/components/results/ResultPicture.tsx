import * as React from 'react';
import { View } from 'react-native';
import type { ArtifactHtmlBundleV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ArtifactPicturePreview, LivePagePreview } from '@/components/artifacts/ArtifactCardPreview';
import type { ArtifactPictureEntry } from '@/components/artifacts/useArtifactPicture';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { useArtifact } from '@/sync/domains/state/storage';

/** The lab's picture beside a result (`.th`), and the smaller one where the row is narrow (`.ph .ov .th`). */
export const RESULT_PICTURE_SIZE = { regular: { width: 76, height: 56 }, small: { width: 60, height: 45 } } as const;
export type ResultPictureSize = keyof typeof RESULT_PICTURE_SIZE;
export type ResultPictureEntry = ArtifactPictureEntry;

/**
 * The small picture that leads a result, wherever one is listed: the preview of its own version, drawn small. Until it
 * is there, or where there is nothing to draw, the icon of its kind stands in the same place.
 */
export const ResultPicture = React.memo(function ResultPicture({ icon, entry, livePage, size, sheet = true, problem = false }: Readonly<{
    icon: IconName;
    entry?: ResultPictureEntry | null;
    /** A live page has no versions: the page as it is now, which its place already holds. */
    livePage?: ArtifactHtmlBundleV1 | null;
    size: ResultPictureSize;
    /** False: it has no sheet of its own (a link, a pull request): its mark stands alone. */
    sheet?: boolean;
    problem?: boolean;
}>) {
    const { theme } = useUnistyles();
    const box = RESULT_PICTURE_SIZE[size];
    const mark = <View style={styles.mark}>
        <Icon name={icon} size={20} color={problem ? theme.colors.state.attention.textForeground : theme.colors.text.secondary} />
    </View>;
    return <View style={[styles.box, sheet ? styles.sheet : null, box]} aria-hidden accessible={false}
        importantForAccessibility="no-hide-descendants" pointerEvents="none">
        {problem ? mark
            : entry ? <EntryPicture key={`${entry.serverId}:${entry.artifactId}:${entry.bodyVersion}`} entry={entry} size={size} mark={mark} />
            : livePage ? <LivePagePreview page={livePage} small={box} fallback={mark} /> : mark}
    </View>;
});

function EntryPicture({ entry, size, mark }: Readonly<{ entry: ResultPictureEntry; size: ResultPictureSize; mark: React.ReactElement }>) {
    return <ArtifactPicturePreview entry={entry} held={useArtifact(entry.artifactId)} small={RESULT_PICTURE_SIZE[size]} fallback={mark} />;
}

const styles = StyleSheet.create(theme => ({
    box: { flexShrink: 0, justifyContent: 'center' },
    mark: { alignItems: 'center' },
    sheet: {
        overflow: 'hidden',
        borderRadius: theme.borderRadius.md,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.base,
    },
}));
