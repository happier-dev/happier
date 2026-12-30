import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { NavigationBackChromeProvider } from '@/components/ui/layout/NavigationBackChrome';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { usePageBackControl } from '@/components/ui/layout/usePageBackControl';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { closedWords } from './ClosedEnvironment';
import type { DeploymentChangeView, DeploymentClosedEnvironmentView, DeploymentVersionEffectResult } from './deploymentVersionViews';
import { FlagPanel } from './FlagPanel';
import { useVersionEffect } from './useVersionEffect';
import { VersionEffectLine } from './VersionNotes';
import { changeTitle, versionLetter, versionName } from './versionWords';

/** A flag or test this person knows from another Environment. Who gets it here isn't theirs to see, so the page says who can change it, and asks them. */
export const ClosedChange = React.memo(function ClosedChange({ change, lens, environment, openName, asked, onAsk, onBack, onSelectEnvironment, onOpenApproval }: Readonly<{
    /** As the other Environment shows it. */
    change: DeploymentChangeView;
    lens: 'tests' | 'flags';
    environment: DeploymentClosedEnvironmentView;
    openName?: string;
    asked: boolean;
    onAsk: () => Promise<DeploymentVersionEffectResult>;
    onBack: () => void;
    onSelectEnvironment: (environmentId: string) => void;
    onOpenApproval: (approvalId: string) => void;
}>) {
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    const backControl = usePageBackControl('visitor-closed.back', onBack, t(lens === 'tests' ? 'visitorVersions.tests' : 'visitorVersions.flags'));
    const { busy, note, run } = useVersionEffect(environment.environmentName);
    const known = change.environments[0]!;
    const one = environment.askNames.length === 1 ? environment.askNames[0]! : null;
    const environments = lens === 'flags' ? (
        <SegmentedTabBar<string> testIDPrefix="visitor-closed.environment" activeTabId={environment.environmentId} onSelectTab={onSelectEnvironment} segmentSizing="content"
            accessibilityLabel={t('projects.deployments.environments')}
            tabs={[environment, ...change.environments].sort((a, b) => Number(b.production) - Number(a.production)).map((candidate) => ({ id: candidate.environmentId, label: candidate.environmentName }))} />
    ) : null;
    return (
        <NavigationBackChromeProvider control={backControl}>
            <ItemList testID="visitor-closed" pageColumn="wide">
                <PageHeader testID="visitor-closed.header" title={changeTitle(change)} alwaysShowTitle alwaysShowBack {...(change.sentence ? { description: change.sentence } : {})}
                    {...(!phone && environments ? { actionsPlacement: 'page' as const, actions: environments } : {})} />
                <ItemGroup surface="none" header="none"><BareSectionContent>
                    <View style={styles.page}>
                        {phone && environments ? <View style={styles.environments}>{environments}</View> : null}
                        <VersionEffectLine note={note} onOpenApproval={onOpenApproval} />
                        <FlagPanel sides={known.choices.map((choice, index) => ({ choice, name: versionName(choice) || (choice.original ? t('visitorVersions.today') : lens === 'flags' ? t('visitorVersions.newOne') : versionLetter(index)) }))}>
                            <View style={[styles.foot, phone ? styles.footPhone : null]}>
                                <View style={styles.line}>
                                    <View style={styles.lock}><Icon name="lock" size={16} color={theme.colors.text.secondary} /></View>
                                    <Text testID="visitor-closed.sentence" variant="body" style={styles.sentence}>{closedWords(environment, openName)}</Text>
                                </View>
                                {asked ? (
                                    <View style={styles.asked} accessibilityLiveRegion="polite">
                                        <Icon name="check" size={15} color={theme.colors.text.secondary} />
                                        <Text testID="visitor-closed.asked" variant="body" style={styles.sentence}>{one ? t('visitorVersions.asked', { name: one }) : t('visitorVersions.askedThem')}</Text>
                                    </View>
                                ) : <RoundButton testID="visitor-closed.ask" display="secondary" title={one ? t('visitorVersions.ask', { name: one }) : t('visitorVersions.askThem')} loading={busy === 'ask'} onPress={() => void run('ask', onAsk)} />}
                            </View>
                        </FlagPanel>
                    </View>
                </BareSectionContent></ItemGroup>
            </ItemList>
        </NavigationBackChromeProvider>
    );
});

const styles = StyleSheet.create((theme) => ({
    page: { gap: theme.space.s24, paddingTop: theme.space.s16, paddingBottom: theme.space.s40 },
    environments: { flexDirection: 'row' },
    foot: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s16, borderTopWidth: 1, borderTopColor: theme.colors.border.divider, paddingTop: theme.space.s14 },
    footPhone: { flexDirection: 'column', alignItems: 'stretch' },
    line: { flexDirection: 'row', gap: theme.space.s8, flexGrow: 1, flexShrink: 1 },
    lock: { paddingTop: 1 },
    sentence: { color: theme.colors.text.secondary, flexShrink: 1 },
    asked: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, minHeight: 32 },
}));
