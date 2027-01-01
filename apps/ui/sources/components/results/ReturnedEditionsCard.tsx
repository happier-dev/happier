import * as React from 'react';
import { View } from 'react-native';
import type { readDiscussionReturnedEditions } from '@happier-dev/protocol/discussions/content';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ArtifactPicturePreview } from '@/components/artifacts/ArtifactCardPreview';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { useActiveServerAccountScope, useArtifact } from '@/sync/domains/state/storage';
import { t } from '@/text';

type Edition = ReturnType<typeof readDiscussionReturnedEditions>[number];

/** More of them are behind the press, where each stands by its name. */
const MOST_PICTURES = 3;

/**
 * What a Task brought back, where results are looked through (lab agents-at-work-1227, 11-9): what was returned in a
 * frame, its sentence and its Task below. Without a picture this reader may open, the sentence stands in the frame.
 */
export const ReturnedEditionsCard = React.memo(function ReturnedEditionsCard({ testID, serverId, editions, title, task, onPress }: Readonly<{
    testID: string; serverId: string; editions: readonly Edition[]; title: string; task: string; onPress: () => void;
}>) {
    const { theme } = useUnistyles();
    const [withheld, setWithheld] = React.useState<readonly string[]>([]);
    const shown = editions.filter(edition => !withheld.includes(edition.artifactId)).slice(0, MOST_PICTURES);
    const closed = withheld.length > 0 && shown.length === 0 ? t('sessionWork.cameBack.copyWithheld') : null;
    const words = <View style={styles.words}>
        <Text variant="lead" emphasis="semiBold" numberOfLines={4}>{title}</Text>
        {closed ? <View style={styles.closed}>
            <Icon name="lock" size={14} color={theme.colors.text.secondary} />
            <Text variant="meta" style={styles.quiet}>{closed}</Text>
        </View> : null}
    </View>;
    return <HappierPressable testID={testID} accessibilityRole="button" accessibilityLabel={[title, task, closed].filter(Boolean).join('. ')}
        onPress={onPress} style={({ pressed }) => [styles.press, pressed ? styles.pressed : null]}>{({ hovered }) => <>
        <SurfaceCard padding="none" style={[styles.frame, hovered ? styles.hovered : null]}>
            {shown.length === 0 ? words : <View style={styles.pictures} aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" pointerEvents="none">
                {shown.map(edition => <View key={edition.artifactId} style={[styles.picture, shown.length > 1 ? styles.tile : null]}>
                    <EditionPicture serverId={serverId} edition={edition} shaped={shown.length === 1}
                        fallback={shown.length === 1 ? words : <View style={styles.mark}><Icon name="file-text" size={20} color={theme.colors.text.secondary} /></View>}
                        onWithheld={() => setWithheld(current => current.includes(edition.artifactId) ? current : [...current, edition.artifactId])} />
                </View>)}
            </View>}
        </SurfaceCard>
        <View>
            <Text variant="body" emphasis="medium" numberOfLines={2}>{title}</Text>
            <Text variant="meta" numberOfLines={1} style={styles.quiet}>{task}</Text>
        </View>
    </>}</HappierPressable>;
});

function EditionPicture({ serverId, edition, ...props }: Readonly<{ serverId: string; edition: Edition; shaped: boolean; fallback: React.ReactElement; onWithheld: () => void }>) {
    const { artifactId, bodyVersion } = edition;
    const activeScope = useActiveServerAccountScope(serverId);
    const held = useArtifact(activeScope ? artifactId : null);
    return <ArtifactPicturePreview {...props} entry={{ serverId, artifactId, bodyVersion }} held={held} />;
}

const styles = StyleSheet.create(theme => ({
    press: { gap: theme.space.s8, borderRadius: theme.borderRadius.lg },
    hovered: { borderColor: theme.colors.text.tertiary, borderTopColor: theme.colors.text.tertiary, borderBottomColor: theme.colors.text.tertiary },
    pressed: { opacity: motionTokens.press.opacitySurface },
    frame: { padding: theme.space.s6 },
    words: { padding: theme.space.s8, gap: theme.space.s6 },
    closed: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    pictures: { flexDirection: 'row', gap: theme.space.s6 },
    picture: { flex: 1, minWidth: 0, overflow: 'hidden', borderRadius: theme.borderRadius.md },
    tile: { aspectRatio: 1 },
    mark: { alignItems: 'center' },
    quiet: { color: theme.colors.text.secondary },
}));
