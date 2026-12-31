import * as React from 'react';
import { View } from 'react-native';
import type { ArtifactHtmlBundleV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { ScopedTheme, StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ArtifactPicturePreview, LivePagePreview } from '@/components/artifacts/ArtifactCardPreview';
import type { ArtifactPictureEntry } from '@/components/artifacts/useArtifactPicture';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { shadowLevelStyle } from '@/shadowElevation';
import { useActiveServerAccountScope, useArtifact } from '@/sync/domains/state/storage';

/** The lab's picture beside a result (`.th`), and the smaller one where the row is narrow (`.ph .ov .th`). */
export const RESULT_PICTURE_SIZE = { regular: { width: 76, height: 56 }, small: { width: 60, height: 45 } } as const;
/** The paper around a print: a narrow edge, and more of it below, as a photograph has. */
const PRINT_EDGE = 3;
const PRINT_FOOT = 9;
export type ResultPictureSize = keyof typeof RESULT_PICTURE_SIZE;
export type ResultPictureEntry = ArtifactPictureEntry;

/**
 * The small picture that leads a result, wherever one is listed: the preview of its own version, drawn small. Until it
 * is there, or where there is nothing to draw, the icon of its kind stands in the same place.
 */
export const ResultPicture = React.memo(function ResultPicture({ icon, entry, onWithheld, livePage, size, sheet = true, print = false, problem = false }: Readonly<{
    icon: IconName;
    entry?: ResultPictureEntry | null;
    /** The Home gives this reader none of that entry. */
    onWithheld?: () => void;
    /** A live page has no versions: the page as it is now, which its place already holds. */
    livePage?: ArtifactHtmlBundleV1 | null;
    size: ResultPictureSize;
    /** False: it has no sheet of its own (a link, a pull request): its mark stands alone. */
    sheet?: boolean;
    /** A snapshot under the page it was taken of: a small print lying askew, white paper in every theme. */
    print?: boolean;
    problem?: boolean;
}>) {
    const { theme } = useUnistyles();
    const box = RESULT_PICTURE_SIZE[size];
    const drawn = print ? { width: box.width - 2 * PRINT_EDGE, height: box.height - PRINT_EDGE - PRINT_FOOT } : box;
    const mark = <View style={styles.mark}>
        <Icon name={icon} size={20} color={problem ? theme.colors.state.attention.textForeground : theme.colors.text.secondary} />
    </View>;
    const picture = <View style={[styles.box, print ? styles.print : sheet ? styles.sheet : null, box]} aria-hidden accessible={false}
        importantForAccessibility="no-hide-descendants" pointerEvents="none">
        {problem ? mark
            : entry ? <EntryPicture key={`${entry.serverId}:${entry.artifactId}:${entry.bodyVersion}`} entry={entry} onWithheld={onWithheld} box={drawn} mark={mark} />
            : livePage ? <LivePagePreview page={livePage} small={drawn} fallback={mark} /> : mark}
    </View>;
    return print ? <ScopedTheme name="light">{picture}</ScopedTheme> : picture;
});

function EntryPicture({ entry, onWithheld, box, mark }: Readonly<{ entry: ResultPictureEntry; onWithheld?: () => void; box: Readonly<{ width: number; height: number }>; mark: React.ReactElement }>) {
    const activeScope = useActiveServerAccountScope(entry.serverId);
    const held = useArtifact(activeScope ? entry.artifactId : null);
    return <ArtifactPicturePreview entry={entry} onWithheld={onWithheld} held={held} small={box} fallback={mark} />;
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
    print: {
        padding: PRINT_EDGE,
        paddingBottom: PRINT_FOOT,
        borderRadius: 3,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.base,
        ...shadowLevelStyle(theme.colors.shadowLevels[2]),
        transform: [{ rotate: '-3deg' }],
    },
}));
