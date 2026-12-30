import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { EmptyState } from '@/components/ui/empty/EmptyState';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { ItemList } from '@/components/ui/lists/ItemList';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import { Crowd } from './Crowd';
import type { DeploymentVersionChoiceView } from './deploymentVersionViews';
import { VersionLanes, type VersionLaneLine } from './VersionLanes';
import { VersionPicture } from './VersionPicture';

const FEW = 10;
const HALVES = [50, 50];

function samples(): readonly DeploymentVersionChoiceView[] {
    return [t('visitorVersions.sampleToday'), t('visitorVersions.sampleNew')].map((text, index) =>
        ({ id: String(index), original: index === 0, name: null, sentence: null, value: { kind: 'text', text }, picture: null }));
}

/** Before the first test or flag: what one looks like, what it is for, and the way to the first. */
export const VersionsEmpty = React.memo(function VersionsEmpty({ kind, visible, onNew }: Readonly<{ kind: 'tests' | 'flags'; visible: boolean; onNew?: () => void }>) {
    const choices = samples();
    const line = React.useCallback((): VersionLaneLine => {
        const percent = formatWithCachedNumberFormatter(0.5, undefined, { style: 'percent' });
        return { text: t('visitorVersions.share', { percent }), strong: percent };
    }, []);
    const tests = kind === 'tests';
    return (
        <ItemList testID={`visitor-${kind}.empty`} pageColumn="wide">
            <PageHeader title={t(tests ? 'visitorVersions.tests' : 'visitorVersions.flags')} alwaysShowTitle />
            <View style={styles.sample} importantForAccessibility="no-hide-descendants" aria-hidden>
                {tests ? <VersionLanes choices={choices} shares={HALVES} active={visible} line={line} /> : (
                    <View style={styles.sides}>
                        {choices.map((choice, index) => (
                            <View key={choice.id} style={styles.side}>
                                <VersionPicture version={choice} />
                                <Crowd count={index === 0 ? 100 - FEW : FEW} from={index === 0 ? 'end' : 'start'} />
                            </View>
                        ))}
                    </View>
                )}
            </View>
            <EmptyState layout="centered" title={t(tests ? 'visitorVersions.testsEmptyTitle' : 'visitorVersions.flagsEmptyTitle')}
                subtitle={t(tests ? 'visitorVersions.testsEmptyBody' : 'visitorVersions.flagsEmptyBody')}
                {...(onNew ? { primaryAction: { label: t(tests ? 'visitorVersions.firstTest' : 'visitorVersions.newFlag'), onPress: onNew, testID: `visitor-${kind}.empty.new` } } : {})} />
        </ItemList>
    );
});

const styles = StyleSheet.create((theme) => ({
    sample: { width: '100%', maxWidth: 640, alignSelf: 'center', paddingHorizontal: theme.space.s16, paddingTop: theme.space.s24, paddingBottom: theme.space.s8 },
    sides: { flexDirection: 'row', gap: theme.space.s24 },
    side: { flex: 1, minWidth: 0, gap: theme.space.s14 },
}));
