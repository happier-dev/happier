import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { CODEX_CLOUD_URL } from '@happier-dev/plugins-codex/protocol/runtimeDescriptorV1';
import { AgentsBackendsListOutputSchema, type AgentBackendInventoryItem } from '@happier-dev/protocol/actions/agentBackendInventory';
import type { AgentCloudControllerProps, AgentCloudEnvironmentProps } from '@/agents/registry/agentCloudUi';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Text } from '@/components/ui/text/Text';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { t } from '@/text';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';

const execute = createFrontDoorActionExecute();

export function CodexCloudEnvironmentField(props: AgentCloudEnvironmentProps) {
    const [value, setValue] = React.useState(props.value);
    return (
        <View style={styles.section}>
            <Text variant="label">{t('newSession.codexCloud.environmentId')}</Text>
            <FieldTextInput
                testID="new-session-codex-cloud-environment-id"
                value={value}
                onChangeText={next => { setValue(next); props.onChange(next); }}
                accessibilityLabel={t('newSession.codexCloud.environmentId')}
                autoCapitalize="none"
                monospace
            />
            <Text variant="meta">{t('newSession.codexCloud.localFolderUnsupported')}</Text>
            <RoundButton size="small" display="inverted" title={t('newSession.codexCloud.getEnvironmentId')}
                onPress={() => { void requestOpenExternalUrl(CODEX_CLOUD_URL); }} />
        </View>
    );
}

type ProbeOutcome = Readonly<{
    item: AgentBackendInventoryItem | undefined;
    failure?: string;
}>;

function inventoryStatus(outcome: ProbeOutcome | null) {
    if (!outcome) return 'checking';
    if (outcome.failure === 'forbidden' || outcome.failure === 'permission_denied') return 'denied';
    if (outcome.failure === 'machine_rpc_unavailable') return 'unreachable';
    if (outcome.item?.cloudSupport === 'agent_cli_update_required') return 'updateRequired';
    switch (outcome.item?.readiness) {
        case 'ready': return outcome.item.cloudSupport === 'supported' ? 'ready' : 'readinessUnknown';
        case 'needsSignIn': return 'signInRequired';
        case 'notInstalled': return 'installRequired';
        case 'unsupported': return 'unavailable';
        default: return 'readinessUnknown';
    }
}

/** Mounted only while the Cloud Where choice is visible. The Action owns the selected executable's readiness. */
export function CodexCloudControllerReadiness(props: AgentCloudControllerProps) {
    const { machineId, scope, targetKey, controller, awaitingWake, awaitingPreparation } = props;
    const { serverId, accountId } = scope ?? {};
    const reachable = controller === 'ready' || controller === 'unknown';
    const probe = machineId && serverId && accountId && reachable && !awaitingWake && !awaitingPreparation;
    const [attempt, setAttempt] = React.useState(0);
    const [settled, setSettled] = React.useState<Readonly<{ key: string; outcome: ProbeOutcome }> | null>(null);
    const key = probe ? JSON.stringify([serverId, machineId, accountId, targetKey, attempt]) : null;
    React.useEffect(() => {
        if (key === null || !machineId || !serverId || !accountId) return;
        const lifetime = new AbortController();
        const settle = (outcome: ProbeOutcome) => {
            if (!lifetime.signal.aborted) setSettled({ key, outcome });
        };
        void execute('agents.backends.list', { machineId, cloudTargetKey: targetKey }, {
            surface: 'ui', actionCaller: { kind: 'host' }, serverId,
            expectedAccountId: accountId, signal: lifetime.signal,
        }).then(result => {
            if (!result.ok) {
                settle({ item: undefined, failure: result.errorCode });
                return;
            }
            const list = AgentsBackendsListOutputSchema.safeParse(result.result);
            settle({ item: list.success ? list.data.items.find(item => item.targetKey === targetKey) : undefined });
        }, () => settle({ item: undefined }));
        return () => lifetime.abort();
    }, [accountId, key, machineId, serverId, targetKey]);

    const status = awaitingPreparation ? 'managed'
        : awaitingWake ? 'sleeping'
            : controller === 'missing' ? 'missing'
                : controller === 'offline' ? 'offline'
                    : controller === 'roleInactive' ? 'denied'
                        : controller === 'rpcUnavailable' ? 'unreachable'
                            : !reachable ? 'unavailable'
                                : key === null ? 'unavailable'
                                    : inventoryStatus(settled?.key === key ? settled?.outcome ?? null : null);
    const fixable = status === 'installRequired' || status === 'signInRequired' || status === 'updateRequired';
    return (
        <View testID="new-session-codex-cloud-readiness" style={styles.section}>
            <Text variant="meta" accessibilityLiveRegion="polite">{status === 'missing' ? t('newSession.cloudWhere.controllerRequired') : t(`newSession.codexCloud.${status}`)}</Text>
            {fixable ? <RoundButton size="small" display="inverted" title={t('newSession.codexCloud.openAgentSetup')}
                onPress={props.openAgentSetup} /> : null}
            {status === 'readinessUnknown' ? <RoundButton size="small" display="inverted" title={t('newSession.codexCloud.check')}
                onPress={() => setAttempt(current => current + 1)} /> : null}
        </View>
    );
}

const styles = StyleSheet.create(theme => ({
    section: { paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s8, gap: theme.space.s8 },
}));
