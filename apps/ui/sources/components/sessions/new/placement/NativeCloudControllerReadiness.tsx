import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { AgentsBackendsListOutputSchema, type AgentBackendInventoryItem } from '@happier-dev/protocol/actions/agentBackendInventory';
import type { AgentCloudControllerProps } from '@/agents/registry/agentCloudDeclarationPresentation';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/ui/text/Text';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';

const execute = createFrontDoorActionExecute();

type ProbeOutcome = Readonly<{
    item: AgentBackendInventoryItem | undefined;
    failure?: string;
}>;

function inventoryStatus(outcome: ProbeOutcome | null, usesConnectedAccount: boolean) {
    if (!outcome) return 'checking';
    if (outcome.failure === 'forbidden' || outcome.failure === 'permission_denied') return 'denied';
    if (outcome.failure === 'machine_rpc_unavailable') return 'unreachable';
    if (outcome.item?.cloudSupport === 'agent_cli_update_required') return 'updateRequired';
    switch (outcome.item?.readiness) {
        case 'ready': return outcome.item.cloudSupport === 'supported' ? 'ready' : 'readinessUnknown';
        case 'needsSignIn': return usesConnectedAccount
            ? outcome.item.cloudSupport === 'supported' ? 'ready' : 'readinessUnknown'
            : 'signInRequired';
        case 'notInstalled': return 'installRequired';
        case 'unsupported': return 'unavailable';
        default: return 'readinessUnknown';
    }
}

/** Mounted only while the Cloud Where choice is visible. The Action owns the selected executable's readiness. */
export function NativeCloudControllerReadiness(props: AgentCloudControllerProps & Readonly<{
    testID?: string;
    readyLabel: string;
    installLabel: string;
    updateLabel: string;
    signInLabel: string;
    usesConnectedAccount?: boolean;
    payerLabel?: string;
    payerScopeLabel?: (scope: AgentBackendInventoryItem['cloudPayerScope']) => string;
}>) {
    const { machineId, machineName, scope, targetKey, controller, awaitingWake, awaitingPreparation } = props;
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

    const outcome = key !== null && settled?.key === key ? settled.outcome : null;
    const status = awaitingPreparation ? 'managed'
        : awaitingWake ? 'sleeping'
            : controller === 'missing' ? 'missing'
                : controller === 'offline' ? 'offline'
                    : controller === 'roleInactive' ? 'denied'
                        : controller === 'rpcUnavailable' ? 'unreachable'
                            : !reachable ? 'unavailable'
                                : key === null ? 'unavailable'
                                    : inventoryStatus(outcome, props.usesConnectedAccount === true);
    const fixable = status === 'installRequired' || status === 'signInRequired' || status === 'updateRequired';
    const outdated = status === 'updateRequired' ? outcome?.item : undefined;
    const manualUpdate = outdated?.cloudUpdate?.supported === false ? outdated : null;
    const guideUrl = manualUpdate?.cloudUpdate?.guideUrl;
    const updateLabel = manualUpdate
        ? t('newSession.cloudWhere.manualUpdate', { agent: manualUpdate.label, machine: machineName ?? null })
        : props.updateLabel;
    const canCheckAgain = status === 'readinessUnknown' || (status === 'updateRequired' && outdated?.cloudUpdate?.supported !== true);
    const statusLabel = status === 'missing' ? t('newSession.cloudWhere.controllerRequired')
        : status === 'ready' ? props.readyLabel
            : status === 'installRequired' ? props.installLabel
                : status === 'updateRequired' ? updateLabel
                    : status === 'signInRequired' ? props.signInLabel
                        : status === 'unavailable' ? t('newSession.cloudWhere.readinessUnavailable')
                            : t(`newSession.cloudWhere.${status}`);
    const { theme } = useUnistyles();
    const needsYou = fixable || status === 'denied' || status === 'missing';
    const glyph = status === 'ready' ? 'check' : status === 'offline' || status === 'unreachable' ? 'cloud-slash'
        : needsYou ? 'warning' : status === 'checking' ? null : 'info';
    const tone = needsYou ? theme.colors.state.warning.foreground : theme.colors.text.secondary;
    return (
        <View testID={props.testID} style={styles.section}>
            <View style={styles.line}>
                {glyph ? <View style={styles.glyph}><Icon name={glyph} size={ICON_SIZE.xs} color={tone} /></View> : null}
                <Text variant="meta" style={[styles.copy, needsYou ? { color: tone } : null]} accessibilityLiveRegion="polite">{statusLabel}</Text>
            </View>
            {props.payerLabel ? <Text variant="meta" style={styles.copy}>{props.payerLabel}</Text> : null}
            {outcome && props.payerScopeLabel
                ? <Text variant="meta" style={styles.copy} accessibilityLiveRegion="polite">{props.payerScopeLabel(outcome.item?.cloudPayerScope)}</Text>
                : null}
            {fixable && !manualUpdate ? <RoundButton size="small" display="inverted" title={t('newSession.cloudWhere.openAgentSetup')}
                onPress={props.openAgentSetup} /> : null}
            {guideUrl ? <RoundButton testID={props.testID && `${props.testID}.guide`} size="small" display="inverted" title={t('agentInstallJob.openGuide')}
                onPress={() => fireAndForget(requestOpenExternalUrl(guideUrl), { tag: 'NativeCloudControllerReadiness.guide' })} /> : null}
            {canCheckAgain ? <RoundButton testID={props.testID && `${props.testID}.check`} size="small" display="inverted" title={t('newSession.cloudWhere.check')}
                onPress={() => setAttempt(current => current + 1)} /> : null}
        </View>
    );
}

const styles = StyleSheet.create(theme => ({
    copy: { color: theme.colors.text.secondary },
    // The host places it (under the Started from field in the Cloud step); it draws no inset of its own.
    section: { gap: theme.space.s8, alignItems: 'flex-start' },
    line: { flexDirection: 'row', alignItems: 'flex-start', columnGap: theme.space.s6, alignSelf: 'stretch' },
    glyph: { height: 18, justifyContent: 'center' },
}));
