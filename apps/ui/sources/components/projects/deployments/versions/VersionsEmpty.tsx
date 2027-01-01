import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { ItemList } from '@/components/ui/lists/ItemList';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { Crowd } from './Crowd';
import type { DeploymentVersionChoiceView } from './deploymentVersionViews';
import { FlagPanel, SIDE_GAP_PHONE_PX, SIDE_GAP_PX } from './FlagPanel';
import { MiniPage, type MiniPhonePageArt } from './newChange/MiniPage';
import { BALANCED } from './newChange/StartScenes';
import { VisitorStream } from './VisitorStream';
import { versionLaneBoxes, versionLaneGapPx, visitorStreamHeightPx } from './visitorStreamGeometry';

const FEW = 10;
const PAGES: readonly MiniPhonePageArt[] = ['form', 'address', 'shelf'];
const THIRDS = [34, 33, 33];

/** Three pages of an invented shop, and the visitors shared out between them. */
function TriedPages({ active, phone }: Readonly<{ active: boolean; phone: boolean }>) {
    const [width, setWidth] = React.useState(0);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width)), []);
    const lanes = versionLaneBoxes(PAGES.length, width);
    return (
        <View onLayout={onLayout}>
            <Text variant="body" style={styles.source}>{t('visitorVersions.yourVisitors')}</Text>
            <View style={[styles.stream, { height: visitorStreamHeightPx(width) }]}>
                {width > 0 ? <VisitorStream shares={THIRDS} widthPx={width} active={active} /> : null}
            </View>
            {width > 0 ? (
                <View style={[styles.pages, { gap: versionLaneGapPx(width) }]}>
                    {PAGES.map((art, index) => (
                        <View key={art} style={[styles.page, { width: lanes[index]!.width }]}>
                            <MiniPage art={art} width={lanes[index]!.width} phone={phone} />
                            <View style={styles.pageEdge} />
                        </View>
                    ))}
                </View>
            ) : null}
        </View>
    );
}

/** What people have today beside what's new, and ten of the hundred who have it already. */
function FirstFew({ phone }: Readonly<{ phone: boolean }>) {
    const sides = [[t('visitorVersions.today'), t('visitorVersions.sampleToday')], [t('pageChanges.sceneNew'), t('visitorVersions.sampleNew')]].map(([name, text], index) => ({
        name: name!, choice: { id: String(index), original: index === 0, name: null, sentence: null, value: { kind: 'text', text: text! }, picture: null } satisfies DeploymentVersionChoiceView,
    }));
    return <FlagPanel sides={sides}><Crowd count={FEW} gapPx={phone ? SIDE_GAP_PHONE_PX : SIDE_GAP_PX} phone={phone} /></FlagPanel>;
}

/** Before the first test or flag: what one looks like, what it is for, and the way to the first test. Whoever may make a flag finds the question of New flag here instead. */
export const VersionsEmpty = React.memo(function VersionsEmpty({ kind, visible, onNew }: Readonly<{ kind: 'tests' | 'flags'; visible: boolean; onNew?: () => void }>) {
    const phone = useDeviceType() === 'phone';
    const tests = kind === 'tests';
    const picture = (
        <View style={tests ? styles.picture : null} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden aria-hidden pointerEvents="none">
            {tests ? <TriedPages active={visible} phone={phone} /> : <FirstFew phone={phone} />}
        </View>
    );
    return (
        <ItemList testID={`visitor-${kind}.empty`} pageColumn="wide">
            <PageHeader title={t(tests ? 'visitorVersions.tests' : 'visitorVersions.flags')} alwaysShowTitle={!phone} {...(tests || phone ? {} : { description: t('visitorVersions.flagsPurpose') })} />
            <View style={[styles.around, phone ? styles.aroundPhone : null]}>
                <View style={styles.column}>
                    {tests ? picture : null}
                    <Text variant={tests ? 'title' : 'display'} accessibilityRole="header" style={[styles.title, !tests && phone ? styles.titlePhone : null, BALANCED]}>{t(tests ? 'visitorVersions.testsEmptyTitle' : 'visitorVersions.flagsEmptyTitle')}</Text>
                    <Text variant="body" style={[styles.lead, tests ? null : styles.leadFlags, BALANCED]}>{t(tests ? 'visitorVersions.testsEmptyBody' : 'visitorVersions.flagsEmptyBody')}</Text>
                    {tests ? null : picture}
                    {onNew ? <View style={styles.action}><RoundButton testID="visitor-tests.empty.new" title={t('visitorVersions.firstTest')} onPress={onNew} /></View> : null}
                </View>
            </View>
        </ItemList>
    );
});

const styles = StyleSheet.create((theme) => ({
    around: { paddingHorizontal: theme.space.s16, paddingTop: 30, paddingBottom: theme.space.s40 },
    aroundPhone: { paddingTop: theme.space.s10 },
    column: { width: '100%', maxWidth: 760, alignSelf: 'center' },
    picture: { marginBottom: 26 },
    source: { color: theme.colors.text.secondary, textAlign: 'center' },
    stream: { marginTop: theme.space.s4, marginBottom: theme.space.s6 },
    pages: { flexDirection: 'row' },
    page: { borderRadius: theme.borderRadius.lg, overflow: 'hidden' },
    pageEdge: { ...StyleSheet.absoluteFill, borderRadius: theme.borderRadius.lg, borderWidth: 1, borderColor: theme.colors.border.default },
    title: { color: theme.colors.text.primary, textAlign: 'center' },
    lead: { width: '100%', maxWidth: 460, alignSelf: 'center', marginTop: theme.space.s8, marginBottom: 18, color: theme.colors.text.secondary, fontSize: 14, lineHeight: 21, textAlign: 'center' },
    titlePhone: { fontSize: 26, lineHeight: 31 },
    leadFlags: { maxWidth: 760, fontSize: 15, lineHeight: 22, marginBottom: 26 },
    action: { alignItems: 'center' },
}));
