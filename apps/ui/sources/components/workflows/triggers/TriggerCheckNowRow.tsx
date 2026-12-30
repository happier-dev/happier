import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';
import {
    GITHUB_EVENT_SETUP_ACTIONS_V1,
    GithubChecksNowResultV1Schema,
    type GithubChecksNowResultV1,
} from '@happier-dev/protocol/automations/event-setup-result';

import { formatAutomationSourceStatusCode } from '@/components/automations/list/automationListFormatting';
import { Item } from '@/components/ui/lists/Item';
import { Text } from '@/components/ui/text/Text';
import { formatWorkflowProblemMessage } from '@/components/workflows/presentation/workflowProblemPresentation';
import { formatQuietSkippedRunRowSubtitle } from '@/components/workflows/run/workflowRunDetailPresentation';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { callWorkflowAction } from '@/sync/domains/workflows/callWorkflowAction';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { sync } from '@/sync/sync';
import { t } from '@/text';

const styles = StyleSheet.create((theme) => ({
    result: { color: theme.colors.text.primary },
}));

function describeResult(result: GithubChecksNowResultV1): string {
    if (result.kind === 'notMatched') {
        switch (result.state) {
            case 'passed': case 'failed': case 'pending': case 'none': case 'superseded': case 'unknown':
                return t(`workflows.triggers.activity.checkNow.${result.state}`);
            default: return t('workflows.triggers.activity.checkNow.nothing');
        }
    }
    if (result.kind === 'notStarted') {
        if (result.reason === 'capacity') return t('workflows.triggers.activity.history.runLimit', { retry: false });
        if (result.reason === 'observed') return t('workflows.triggers.activity.history.observed');
        if (result.reason === 'filtered') return t('workflows.triggers.activity.filterRejected');
        if (result.reason === 'outsideFreshness') return t('workflows.triggers.activity.tooOld');
        if (result.reason === 'overlap_coalesced') return formatQuietSkippedRunRowSubtitle({ skippedReason: result.reason });
        return t('workflows.triggers.activity.checkNow.notStarted');
    }
    return t(`workflows.triggers.activity.checkNow.${result.kind}`);
}

/** Reads a saved CI check trigger's status once, on the Machine that watches it, and says what came of it. */
export function TriggerCheckNowRow(props: Readonly<{
    testID: string;
    automationId: string;
    triggerId: string;
    accountLifetime?: ServerAccountScopeLifetime | null;
}>) {
    const { automationId, triggerId } = props;
    const [checking, setChecking] = React.useState(false);
    const [message, setMessage] = React.useState<string | null>(null);
    const mounted = React.useRef(true);
    React.useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);

    async function check() {
        const lifetime = props.accountLifetime === undefined ? captureActiveServerAccountScopeLifetime() : props.accountLifetime;
        if (checking || !lifetime?.isCurrent()) return;
        setChecking(true);
        setMessage(null);
        try {
            const seed = await sync.getAutomationPluginEventEditSeed(automationId, triggerId, { accountLifetime: lifetime });
            const sourceConfig = seed?.source.sourceConfig;
            const credentialRef = sourceConfig && typeof sourceConfig === 'object' && !Array.isArray(sourceConfig) && 'credentialRef' in sourceConfig
                ? sourceConfig.credentialRef : undefined;
            const result: GithubChecksNowResultV1 = !seed || seed.observation.kind !== 'checkpointedPull' ? { kind: 'stale' }
                : await callWorkflowAction({
                    actionId: 'action.invoke', accountLifetime: lifetime,
                    context: { externalActionTarget: { kind: 'machine', machineId: seed.observation.watcherMaterializationRef.machineId } },
                    parseResult: (value) => GithubChecksNowResultV1Schema.parse(value),
                    input: {
                        action: { pluginId: GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId, localId: GITHUB_EVENT_SETUP_ACTIONS_V1.checksNow },
                        input: { automationId, triggerId, triggerRevision: seed.expectedTriggerRevision,
                            sourceSelectorId: seed.sourceSelectorId, credentialRef },
                    },
                });
            if (mounted.current && lifetime.isCurrent()) setMessage(describeResult(result));
        } catch (error) {
            if (mounted.current && lifetime.isCurrent()) {
                const sourceProblem = error instanceof WorkflowActionError && error.rawCode !== null
                    ? formatAutomationSourceStatusCode(error.rawCode) : null;
                setMessage(sourceProblem ?? formatWorkflowProblemMessage(error));
            }
        } finally {
            if (mounted.current) setChecking(false);
        }
    }

    return <>
        <Item testID={props.testID} title={t('workflows.triggers.activity.checkNow.title')}
            subtitle={t('workflows.triggers.activity.checkNow.description')}
            disabled={checking} loading={checking} onPress={() => { void check(); }} showChevron={false} />
        {message === null ? null : <Text testID={`${props.testID}-result`} accessibilityLiveRegion="polite" style={styles.result}>{message}</Text>}
    </>;
}
