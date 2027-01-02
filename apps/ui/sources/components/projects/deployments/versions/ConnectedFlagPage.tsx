import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Slider } from '@/components/ui/forms/Slider';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { NavigationBackChromeProvider } from '@/components/ui/layout/NavigationBackChrome';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { usePageBackControl } from '@/components/ui/layout/usePageBackControl';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';

import { connectedFlagShare } from './connectedFlagWords';
import type { ConnectedReleaseRow } from './connectedReleaseRead';
import { Crowd } from './Crowd';
import { FlagPanel, SIDE_GAP_PHONE_PX, SIDE_GAP_PX } from './FlagPanel';
import { FLAG_PLACES, flagPlaceName, flagPosition } from './flagPlaces';
import { useNarrowPage } from './useNarrowPage';

const NO_SIDES: React.ComponentProps<typeof FlagPanel>['sides'] = [];

/** One flag that stands in PostHog: who gets it, as PostHog decided, and the way there. */
export const ConnectedFlagPage = React.memo(function ConnectedFlagPage({ flag, environmentName, onBack }: Readonly<{
    flag: ConnectedReleaseRow;
    environmentName: string;
    onBack: () => void;
}>) {
    const phone = useNarrowPage();
    const backControl = usePageBackControl('visitor-flag.back', onBack, t('visitorVersions.flags'));
    const { share, words } = connectedFlagShare(flag);
    return (
        <NavigationBackChromeProvider control={backControl}>
            <ItemList testID="visitor-flag.posthog" pageColumn="wide">
                <PageHeader testID="visitor-flag.posthog.header" title={flag.title} alwaysShowTitle alwaysShowBack />
                <ItemGroup surface="none" header="none"><BareSectionContent>
                    <View style={styles.page}>
                        <FlagPanel sides={NO_SIDES}>
                            <View style={styles.who}>
                                <Text variant="heading" emphasis="semiBold" style={styles.name} numberOfLines={1}>{environmentName}</Text>
                                <Text testID="visitor-flag.posthog.share" variant="body" style={styles.quiet}>{words}</Text>
                            </View>
                            {share === null ? null : <>
                                <Crowd count={share} gapPx={phone ? SIDE_GAP_PHONE_PX : SIDE_GAP_PX} phone={phone} />
                                <View>
                                    <View style={phone ? styles.trackPhone : styles.track}>
                                        <Slider stops testID="visitor-flag.posthog.line" min={0} max={FLAG_PLACES.length - 1} step={1} disabled
                                            value={flagPosition({ off: false, audience: { us: false, people: [], groups: [], share } })} onValueChange={() => {}}
                                            accessibilityLabel={t('visitorVersions.whoSees', { name: flag.title })} formatValueText={() => words} />
                                    </View>
                                    <View style={phone ? styles.placesPhone : styles.places} importantForAccessibility="no-hide-descendants" aria-hidden>
                                        {FLAG_PLACES.map((place, index) => <View key={place} style={[styles.place, { left: `${index * 25}%` }]}>
                                            <Text variant="body" emphasis="medium" style={styles.quiet} numberOfLines={1}>{flagPlaceName(place, false, phone)}</Text>
                                        </View>)}
                                    </View>
                                </View>
                            </>}
                            <View style={[styles.foot, phone ? styles.footPhone : null]}>
                                <Text variant="body" style={[styles.quiet, phone ? null : styles.grow]}>{t('visitorVersions.connectedFoot')}</Text>
                                <RoundButton testID="visitor-flag.posthog.open" size={phone ? 'sheet' : 'normal'} display="secondary" title={t('visitorVersions.connectedOpen')}
                                    leading={<Icon name="arrow-square-out" size={ICON_SIZE.sm} />} onPress={() => { void requestOpenExternalUrl(flag.url); }} />
                            </View>
                        </FlagPanel>
                    </View>
                </BareSectionContent></ItemGroup>
            </ItemList>
        </NavigationBackChromeProvider>
    );
});

const styles = StyleSheet.create((theme) => ({
    page: { paddingTop: theme.space.s16, paddingBottom: theme.space.s40 },
    who: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', columnGap: theme.space.s8 },
    name: { color: theme.colors.text.primary },
    quiet: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    grow: { flex: 1 },
    // The same track and places as a flag of one's own.
    track: { marginHorizontal: 25 },
    trackPhone: { marginHorizontal: 11 },
    places: { height: 32, marginHorizontal: 34 },
    placesPhone: { height: 32, marginHorizontal: 20 },
    place: { position: 'absolute', top: 0, width: 120, marginLeft: -60, minHeight: 32, alignItems: 'center', paddingVertical: theme.space.s2 },
    foot: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s16, borderTopWidth: 1, borderTopColor: theme.colors.border.divider, paddingTop: theme.space.s14 },
    footPhone: { flexDirection: 'column', alignItems: 'stretch' },
}));
