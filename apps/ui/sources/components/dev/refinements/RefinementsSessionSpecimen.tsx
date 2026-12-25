import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { AgentEvent } from '@happier-dev/session-core/raw';

import { SessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { createReadOnlySessionTranscriptSource } from '@/components/sessions/transcript/source/readOnlySessionTranscriptSource';
import { ConnectedAccountReconnectContent } from '@/components/sessions/transcript/events/ConnectedAccountReconnect';
import { TranscriptEventRow } from '@/components/sessions/transcript/events/TranscriptEventRow';
import { presentMultiProviderPoolRecovery } from '@/components/sessions/usageLimitRecovery/sessionUsageLimitRecoveryPresentation';
import { SessionUsageLimitRecoveryBanner } from '@/components/sessions/usageLimitRecovery/SessionUsageLimitRecoveryBanner';
import { LimitsAndPowerSection } from '@/components/machines/guard/LeftBehindAndLimitsSections';
import { CodeView } from '@/components/ui/media/CodeView';
import { ItemList } from '@/components/ui/lists/ItemList';
import { createMachineGuardViewFixture } from '@/sync/domains/machines/guard/guardViewFixtures';
import { HostedHtmlMcpAppSurface, McpAppFrameLoading } from '@/components/ui/surfaces/hostedHtml/HostedHtmlMcpAppSurface';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

const noop = () => {};
const MIN = 60_000;
const DIVIDER_LOCAL_ID = 'agent-transition:specimen-1';
const noFailure = () => null;
/** A Linux Machine keeping itself awake while Happier works: two Sessions working now. */
const GUARD = createMachineGuardViewFixture({ keepAwake: { holding: true, workingSessions: 2 } });
const GUARD_POLICY = { ...GUARD.policy, keepAwake: 'while_working' as const };

/** A committed pool change: Codex is out on both accounts, the Session continues on Claude Opus through the pool. */
const FAILOVER_EVENT = {
    type: 'message',
    message: 'Continued with another Agent.',
    sessionAgentTransitionV1: { v: 1, fromAgentId: 'codex', toAgentId: 'claude', sourceCutoffSeqInclusive: 12 },
    multiProviderPoolSwitchV1: {
        v: 1, poolId: 'primary-coding-pool', poolLabel: 'Primary Coding Pool', sourceLegIndex: 0,
        sourceServiceId: 'happier.agent.codex/openai-codex', targetServiceId: 'happier.agent.claude/claude-subscription',
        modelId: 'claude-opus-5-5', effort: { optionId: 'reasoning_effort', valueId: 'high' },
        quotaExhaustedCount: 2, exclusionReasons: ['quota_exhausted'],
    },
} as unknown as AgentEvent;
const LONG_FAILOVER_EVENT = { ...FAILOVER_EVENT,
    multiProviderPoolSwitchV1: { ...(FAILOVER_EVENT as { multiProviderPoolSwitchV1?: object }).multiProviderPoolSwitchV1, poolLabel: 'Primary coding pool for the platform and release engineering teams' },
} as unknown as AgentEvent;

const CODEX_SERVICE = 'happier.agent.codex/openai-codex';
/** The pool went on by itself: what happened, nothing to do. */
const ACCOUNT_SWITCH_EVENT = {
    type: 'connected-service-account-switch', serviceId: CODEX_SERVICE, groupId: 'team', fromProfileId: 'work', toProfileId: 'backup',
    reason: 'auth_failure', mode: 'hot_apply',
} as unknown as AgentEvent;
/** No account is left to go on with: this one needs its sign-in again. */
const RECONNECT_EVENT = {
    type: 'connected-service-runtime-auth-recovery', status: 'cancelled', terminal: true, serviceId: CODEX_SERVICE, profileId: 'backup', groupId: 'team',
    diagnostic: { code: 'connected_service_credential_reconnect_required', failurePhase: 'runtime_auth_recovery', source: 'runtime_auth_recovery',
        serviceId: CODEX_SERVICE, retryable: false, suggestedActions: ['reconnect_profile'] },
} as unknown as AgentEvent;

/**
 * Dev-only `/dev/refinements-session`: the Session's pool failover row, an account that needs its sign-in again, the pool recovery card (with a provider
 * that was never reached), and an MCP App's loading card and in-frame failure, through their real owners.
 */
export function RefinementsSessionSpecimen(props: Readonly<{ frame: string | null }>) {
    const transcriptSource = React.useMemo(() => createReadOnlySessionTranscriptSource({
        sessionId: 'specimen-session', messages: [], metadata: null, agentState: null, reducerState: null,
    }), []);
    const show = (frame: string) => props.frame === null || props.frame === frame;
    const now = React.useMemo(() => Date.now(), []);
    const recovery = React.useMemo(() => presentMultiProviderPoolRecovery({
        v: 1, poolId: 'primary-coding-pool',
        legs: [{ legIndex: 0, serviceId: 'happier.agent.codex/openai-codex', quotaExhaustedCount: 2, exclusionReasons: ['quota_exhausted'], retryAtMs: now + 95 * MIN }],
        targetLegIndex: 1, targetServiceId: 'happier.agent.claude/claude-subscription',
    }, 'multi_provider_pool_mapping_missing', now), [now]);
    return <ScrollView style={styles.page} contentContainerStyle={styles.content} testID="refinements-session-specimen">
        {show('failover') ? <View style={styles.column}>
            <Text variant="meta" style={styles.caption}>Pool failover</Text>
            <SessionTranscriptSourceProvider source={transcriptSource}>
                <TranscriptEventRow localId={DIVIDER_LOCAL_ID} event={FAILOVER_EVENT} />
                <TranscriptEventRow localId={DIVIDER_LOCAL_ID} event={LONG_FAILOVER_EVENT} />
            </SessionTranscriptSourceProvider>
        </View> : null}
        {show('reconnect') ? <View style={styles.column}>
            <Text variant="meta" style={styles.caption}>Account needs reconnect</Text>
            <SessionTranscriptSourceProvider source={transcriptSource}>
                <TranscriptEventRow event={ACCOUNT_SWITCH_EVENT} />
                <TranscriptEventRow event={RECONNECT_EVENT} footer={<ConnectedAccountReconnectContent name="ChatGPT · Backup · backup@example.com" onReconnect={noop} />} />
                <TranscriptEventRow event={RECONNECT_EVENT} footer={<ConnectedAccountReconnectContent name="ChatGPT · Backup · backup@example.com" />} />
            </SessionTranscriptSourceProvider>
        </View> : null}
        {show('recovery') && recovery ? <View style={styles.column}>
            <Text variant="meta" style={styles.caption}>Pool recovery</Text>
            <SessionUsageLimitRecoveryBanner testID="specimen-pool-recovery" title={t(recovery.titleKey)} body={recovery.body}
                onManagePool={noop} />
        </View> : null}
        {show('guard') ? <View style={styles.guard}>
            <Text variant="meta" style={styles.caption}>Guard · Limits and power</Text>
            <ItemList>
                <LimitsAndPowerSection machineName="dev-box-2" platform="linux" policy={GUARD_POLICY} state={GUARD.state}
                    keepAwake={GUARD.keepAwake} editable failure={noFailure} awaiting={noFailure} save={noop} />
            </ItemList>
        </View> : null}
        {show('mcp') ? <View style={styles.column}>
            <Text variant="meta" style={styles.caption}>MCP App · loading</Text>
            <McpAppFrameLoading testID="specimen-mcp-loading" />
            <Text variant="meta" style={styles.caption}>MCP App · cannot show here</Text>
            <HostedHtmlMcpAppSurface title="show_funnel" testID="specimen-mcp" fallback={<CodeView code={'Checkout funnel, Nov 24 – Nov 30: biggest drop Shipping → Payment (−42%).'} />}
                mcpApp={{ mountKey: 'specimen', html: '<p>Checkout funnel</p>', csp: {}, input: {}, result: {},
                    callTool: async () => ({ ok: false, errorCode: 'specimen', error: 'specimen' }) }} />
        </View> : null}
    </ScrollView>;
}

const styles = StyleSheet.create((theme) => ({
    page: { flex: 1, backgroundColor: theme.colors.surface.base },
    content: { padding: theme.space.s24, gap: theme.space.s32, alignItems: 'center' },
    column: { width: '100%', maxWidth: 720, gap: theme.space.s8 },
    caption: { color: theme.colors.text.secondary },
    guard: { width: '100%', maxWidth: 760, height: 380, gap: theme.space.s8 },
}));
