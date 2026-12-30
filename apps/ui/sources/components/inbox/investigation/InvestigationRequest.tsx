import * as React from 'react';
import { View } from 'react-native';
import type { Href } from 'expo-router';
import { StyleSheet } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { StructuredFindText } from '@/components/sessions/transcript/structured/structuredFindText';
import { QuestionKeptPicture } from '@/components/tools/renderers/workflow/QuestionAnswerMedia';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { InvestigationSource } from './investigation';

/** The picked things in their own words. A press opens one where it stands. */
export function InvestigationSources({ sources, onOpen, centered }: Readonly<{ sources: readonly InvestigationSource[]; onOpen?: (route: string) => void; centered?: boolean }>) {
    return (
        <View style={[styles.sources, centered && styles.centered]}>
            {sources.map(source => {
                const words = <>
                    <Text variant="meta" emphasis="semiBold" numberOfLines={1}>{source.name}</Text>
                    <Text variant="meta" numberOfLines={2} style={styles.quiet}>{source.evidence.split('\n', 1)[0]}</Text>
                </>;
                const testID = `investigation.request.source:${source.id}`;
                return onOpen ? <HappierPressable key={source.id} testID={testID} accessibilityRole="link" hitReach={{ top: 0, bottom: 0 }}
                    onPress={() => onOpen(source.route)} style={({ hovered }) => [styles.source, hovered && styles.sourceHovered]}>{words}</HappierPressable>
                    : <View key={source.id} testID={testID} style={styles.source}>{words}</View>;
            })}
        </View>
    );
}

/** What the person asked, with the things they picked over it. */
export function InvestigationRequest({ sources, picture }: Readonly<{
    sources: readonly InvestigationSource[];
    picture?: (source: InvestigationSource) => React.ReactNode;
}>) {
    const router = useRouter();
    const pictured = picture !== undefined && sources.every(source => source.picture !== undefined);
    return (
        <View testID="investigation.request" style={styles.request}>
            {pictured ? (
                <View style={styles.fan}>
                    {sources.map((source, index) => (
                        <View key={source.id} style={[styles.fanned, { transform: [{ rotate: `${(index - (sources.length - 1) / 2) * 4}deg` }] }, index > 0 && styles.fannedNext]}>{picture(source)}</View>
                    ))}
                </View>
            ) : <InvestigationSources sources={sources} onOpen={route => router.push(route as Href)} />}
            <View style={styles.bubble}><StructuredFindText blockId="investigation" variant="body" selectable text={t('investigation.question', { count: sources.length })} /></View>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    request: { alignItems: 'flex-end', gap: theme.space.s8 },
    sources: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: theme.space.s8, width: '100%' },
    centered: { justifyContent: 'center' },
    // Lab `.i6-fan`.
    fan: { flexDirection: 'row' },
    fanned: { borderRadius: 10, borderWidth: 2, borderColor: theme.colors.surface.base },
    fannedNext: { marginLeft: -10 },
    source: { flexGrow: 1, flexShrink: 1, flexBasis: 100, maxWidth: 172, paddingHorizontal: theme.space.s10, paddingVertical: theme.space.s8, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base },
    sourceHovered: { backgroundColor: theme.colors.surface.inset },
    bubble: { maxWidth: '85%', paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s8, borderRadius: theme.borderRadius.xl, backgroundColor: theme.colors.surface.inset },
    quiet: { color: theme.colors.text.secondary },
}));

/** The same in the Session it started, whose Home keeps the pictures. */
export function InvestigationSessionRequest({ sources, serverId }: Readonly<{ sources: readonly InvestigationSource[]; serverId: string | null }>) {
    const picture = React.useCallback((source: InvestigationSource) => source.picture && serverId
        ? <QuestionKeptPicture role="mark" serverId={serverId} picture={source.picture} testID={`investigation.request.picture:${source.id}`} /> : null, [serverId]);
    return <InvestigationRequest sources={sources} {...(serverId ? { picture } : {})} />;
}
