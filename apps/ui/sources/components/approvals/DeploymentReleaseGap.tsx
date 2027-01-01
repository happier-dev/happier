import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { Text } from '@/components/ui/text/Text';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

import { isReleaseGapAction, useDeploymentReleaseGap } from './useDeploymentReleaseGap';

type Review = Parameters<typeof useDeploymentReleaseGap>[0]['review'];

/** The names a person can still take in at a glance; a count opens the rest. */
const FIRST_NAMED = 3;

/**
 * Which flags and tests lose a version people see now, when an older release goes back online. It never holds the
 * decision: while the code is compared, a quiet line keeps the answer's place, so the buttons stay where they are. What
 * couldn't be checked stays such a line, because it is not known to be gone. A release no flag depends on says nothing.
 */
export const DeploymentReleaseGap = React.memo(function DeploymentReleaseGap(props: Readonly<{
    actionId: string;
    review: Review;
    serverId: string | null;
    testID: string;
}>) {
    const { binding } = useServerCredentialAccountScopeBinding(isReleaseGapAction(props.actionId) ? props.serverId : null);
    const gap = useDeploymentReleaseGap({ lifetime: binding, open: true, actionId: props.actionId, review: props.review });
    const [whole, setWhole] = React.useState(false);
    const flags = React.useMemo(() => {
        const byFlag = new Map<string, { versions: string[]; test: boolean }>();
        for (const { flagName, versionName, runningTest } of gap?.missing ?? []) {
            const flag = byFlag.get(flagName) ?? { versions: [], test: false };
            byFlag.set(flagName, { versions: [...flag.versions, versionName], test: flag.test || runningTest });
        }
        // A running test loses numbers it can't get back, so it is named before the rest.
        return [...byFlag].map(([flag, { versions, test }]) => ({ words: { versions: joinList(versions), flag }, test }))
            .sort((left, right) => Number(right.test) - Number(left.test));
    }, [gap]);
    const only = flags.length === 1 ? flags[0]! : null;
    const cut = !whole && flags.length > FIRST_NAMED + 1;
    const quiet = gap?.checking ? t('visitorVersions.releaseGapChecking') : gap?.inventoryUnavailable ? t('visitorVersions.releaseGapUnavailable')
        : gap?.unknown ? t('visitorVersions.releaseGapUnknown', { count: gap.unknown })
        : gap?.checked && flags.length === 0 ? t('visitorVersions.releaseGapNone') : null;
    return (
        <>
            {flags.length > 0 ? <AttentionBanner
                testID={props.testID}
                announce="status"
                title={only ? t('visitorVersions.releaseGapOne', only.words) : t('visitorVersions.releaseGapMany', { count: flags.length })}
                description={only?.test ? t('visitorVersions.releaseGapTest', { flag: only.words.flag }) : undefined}
                points={only ? undefined : (cut ? flags.slice(0, FIRST_NAMED) : flags).map(({ words, test }) =>
                    [t(test ? 'visitorVersions.releaseGapLineTest' : 'visitorVersions.releaseGapLine', words)])}
                actionPlacement="below"
                control={cut ? <TextLinkButton testID={`${props.testID}.all`} label={t('visitorVersions.showAllCount', { count: flags.length })}
                    onPress={() => setWhole(true)} /> : undefined}
            /> : null}
            {quiet ? <ItemGroup header="none"><SectionContentRow showDivider={false}>
                <View style={flags.length === 0 ? styles.place : null}>
                    <Text testID={`${props.testID}.quiet`} variant="meta" style={styles.quiet} accessibilityLiveRegion="polite">{quiet}</Text>
                </View>
            </SectionContentRow></ItemGroup> : null}
        </>
    );
});

const styles = StyleSheet.create((theme) => ({
    /** With its row, as high as the notice of one flag and its test, the longest usual answer. */
    place: { minHeight: 50, justifyContent: 'center' },
    quiet: { color: theme.colors.text.secondary },
}));
