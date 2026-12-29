import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { buildComposerBannerHideAction } from '@/components/sessions/composerBanners/composerBannerCollapse';
import { AgentInputChipPickerSurface } from '@/components/sessions/agentInput/components/AgentInputChipPickerSurface';
import { AgentPickerHelpersNote } from '@/components/sessions/agentPicker/AgentPickerHelpersNote';
import { Text } from '@/components/ui/text/Text';
import { SessionWorkSourcesProvider } from '@/components/sessions/work/sessionWorkSources';
import { SessionUsageLimitRecoveryCard } from '@/components/sessions/usageLimitRecovery/SessionUsageLimitRecoveryBanner';
import { t } from '@/text';

import { FIXTURE_RESET_AT, stayInChargeWorkSources } from './stayInChargeFixture';

const noop = () => {};
const agentOptions = ['Claude', 'Codex', 'OpenCode', 'Cursor', 'GitHub Copilot', 'Kimi'].map(label => ({
    id: label, label, renderDetailContent: () => <Text>{label}</Text>,
}));
const limitedWork = stayInChargeWorkSources({ limited: true });

/** Dev-only: the moments of staying in charge (Agents at Work lab, story 12), drawn by their real owners over fixture facts. */
export function StayInChargeSpecimen({ only }: Readonly<{ only: string | null }>) {
    const shows = (scene: string) => only === null || only === scene;
    return (
        <ScrollView style={styles.page} contentContainerStyle={styles.content}>
            {shows('limit') ? <SessionWorkSourcesProvider value={limitedWork}><View style={styles.scene}>
                <SessionUsageLimitRecoveryCard serverId={null} leadAgentId="claude" testID="specimen-limit" actionTestID="specimen-limit-wait"
                    title={t('session.usageLimitRecovery.banner.title')} body={t('session.usageLimitRecovery.banner.body')}
                    resetAtMs={FIXTURE_RESET_AT}
                    actionLabel={t('session.usageLimitRecovery.actions.enable')} onActionPress={noop}
                    secondaryActions={[
                        buildComposerBannerHideAction({ bannerTestID: 'specimen-limit', accessibilityLabel: t('session.usageLimitRecovery.actions.hideBanner'), onPress: noop }),
                        { key: 'use-another-account', label: t('session.pendingActivation.actions.chooseAccount'), accessibilityLabel: t('session.pendingActivation.actions.chooseAccount'), testID: 'specimen-limit-account', onPress: noop },
                    ]} />
            </View></SessionWorkSourcesProvider> : null}
            {shows('agents') ? <View style={styles.scene}>
                <AgentInputChipPickerSurface testID="specimen-agents" title="" showCloseButton={false} options={agentOptions} selectedOptionId="Claude"
                    onSelect={noop} onRequestClose={noop} detailContentOwnsScroll maxHeight={440} footer={<AgentPickerHelpersNote count={5} />} />
            </View> : null}
        </ScrollView>
    );
}

const styles = StyleSheet.create(theme => ({
    page: { flex: 1, backgroundColor: theme.colors.surface.base },
    content: { paddingVertical: theme.space.s20, alignItems: 'center', gap: theme.space.s32 },
    scene: { width: '100%', maxWidth: 740, paddingHorizontal: theme.space.s8 },
}));
