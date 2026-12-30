import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { buildComposerBannerHideAction } from '@/components/sessions/composerBanners/composerBannerCollapse';
import { AgentInputChipPickerSurface } from '@/components/sessions/agentInput/components/AgentInputChipPickerSurface';
import { AgentPickerHelpersNote } from '@/components/sessions/agentPicker/AgentPickerHelpersNote';
import { Text } from '@/components/ui/text/Text';
import { SessionWorkSourcesProvider } from '@/components/sessions/work/sessionWorkSources';
import { SessionUsageLimitRecoveryCard } from '@/components/sessions/usageLimitRecovery/SessionUsageLimitRecoveryBanner';
import { WorkUsed } from '@/components/sessions/stayInCharge/SessionWorkUsed';
import type { WorkWentOnRow } from '@/components/sessions/stayInCharge/WorkWentOn';
import { UsageLimitWays } from '@/components/sessions/usageLimitRecovery/UsageLimitWays';
import { UsageLimitWentOn } from '@/components/sessions/usageLimitRecovery/UsageLimitWentOn';
import { t } from '@/text';

import { FIXTURE_NOW, FIXTURE_RESET_AT, stayInChargeWorkSources } from './stayInChargeFixture';

const noop = () => {};
const agentOptions = ['Claude', 'Codex', 'OpenCode', 'Cursor', 'GitHub Copilot', 'Kimi'].map(label => ({
    id: label, label, renderDetailContent: () => <Text>{label}</Text>,
}));
const limitedWork = stayInChargeWorkSources({ limited: true });

const wentOn: readonly WorkWentOnRow[] = [
    { key: 'lead', title: 'Claude', agentId: 'claude', line: 'Looks at what came back', changed: 'done', wentOn: 'seen' },
    { key: 'page', title: 'Page', agentId: 'claude', line: 'Not yet', changed: 'done', wentOn: 'pending' },
    { key: 'checkout', title: 'Checkout', agentId: 'claude', line: 'Not yet', changed: 'pending', wentOn: 'pending' },
];

const usedWorkers = [['lead', 'Leading', 'claude'], ['page', 'Page', 'claude'], ['checkout', 'Checkout', 'claude'], ['email', 'Email', 'codex'], ['codes', 'Codes', 'codex'], ['tests', 'Tests', 'codex']]
    .map(([key, title, agentId]) => ({ key: key!, title: title!, agentId: agentId!, sessionId: key!, accountId: 'me' }));
const usedRow = (sessionId: string, agentId: string, total: number, viaProvider: boolean): React.ComponentProps<typeof WorkUsed>['rows'][number] => ({
    id: `${sessionId}-${total}`, observedAtMs: FIXTURE_NOW, sessionId, turnId: null, agentId, modelId: null,
    machineId: null, projectKey: null, workspaceId: null, source: null,
    providerAttribution: 'known', providerSource: viaProvider ? 'provider' : 'native',
    providerConnectionId: viaProvider ? `specimen-${agentId}` : null, connectedAccount: null,
    cost: { reportedUsd: null, estimatedUsd: null, currency: 'USD', costSource: 'none' },
    tokens: { total, input: null, output: null, reasoning: null, cacheRead: null, cacheWrite: null },
});
const usedRows = [usedRow('lead', 'claude', 480_000, true), usedRow('lead', 'claude', 220_000, false), usedRow('page', 'claude', 1_840_000, true),
    usedRow('checkout', 'claude', 740_000, true), usedRow('checkout', 'claude', 1_300_000, false), usedRow('email', 'codex', 740_000, true),
    usedRow('codes', 'codex', 1_730_000, true), usedRow('tests', 'codex', 12_000, true)];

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
            {shows('ways') ? [FIXTURE_RESET_AT, null].map(resetAtMs => <View key={String(resetAtMs)} style={styles.scene}>
                <UsageLimitWays projection={limitedWork.projection} leadAgentId="claude" nowMs={FIXTURE_NOW} resetAtMs={resetAtMs}
                    accounts={resetAtMs ? [{ key: 'shop', label: 'shop@example.com', leftRatio: 0.64 }]
                        : [{ key: 'shop', label: 'shop@example.com', leftRatio: 0.64 }, { key: 'own', label: 'nora@example.com', leftRatio: 0.2 }]} onUseAccount={noop} onWait={noop} />
            </View>) : null}
            {shows('went-on') ? [wentOn,
                wentOn.map((row): WorkWentOnRow => row.key === 'checkout' ? { ...row, changed: 'done', wentOn: 'not_seen' } : { ...row, wentOn: 'seen' }),
                wentOn.map((row): WorkWentOnRow => ({ ...row, line: 'At work', changed: 'done', wentOn: 'seen' })),
            ].map((rows, index) => <View key={index} style={styles.scene}>
                <UsageLimitWentOn rows={rows} account="shop@example.com" onTryAgain={noop} onClose={noop} />
            </View>) : null}
            {shows('used') ? [usedRows, []].map((rows, index) => <View key={index} style={styles.scene}>
                <WorkUsed rows={rows} workers={usedWorkers} tokens={{ amount: 7_062_000, bound: 'at_least' }} money={{ amount: 2.4, bound: 'exact' }} elsewhere={1} />
            </View>) : null}
        </ScrollView>
    );
}

const styles = StyleSheet.create(theme => ({
    page: { flex: 1, backgroundColor: theme.colors.surface.base },
    content: { paddingVertical: theme.space.s20, alignItems: 'center', gap: theme.space.s32 },
    scene: { width: '100%', maxWidth: 740, paddingHorizontal: theme.space.s8 },
}));
