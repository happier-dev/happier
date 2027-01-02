import * as React from 'react';
import { MCP_EVENT_PAYLOAD_TOO_LARGE_HISTORY_GAP, type AutomationEventSourceStatusV1 } from '@happier-dev/protocol/automations/automationEventSourceStatusV1';
import type { PluginUiActionFailurePresentationV1 } from '@happier-dev/protocol/plugins/ui/client';
import { HappierBanner } from '@happier-dev/plugin-ui/presentation';
import { useUnistyles } from 'react-native-unistyles';

import { EMPTY_PLUGIN_UI_EXECUTION_ORIGIN_CANDIDATES, readCurrentAppShellPluginUiExecutionOriginCandidates, subscribeCommittedAppShellPluginUiExecutionOriginCandidates } from '@/components/appShell/plugins/committedPluginUiProjection';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { useAccountInventoryDemand } from '@/sync/domains/state/storage';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { readPluginUiExecutionOriginCandidates } from '@/sync/domains/plugins/ui/projectionUnion';
import {
    classifyUnavailablePluginRelease,
    usePluginAccountAvailabilityReader,
    usePluginAccountUiProjectionInputs,
} from '@/sync/domains/plugins/availability/projection';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { loadDaemonMergedProjectionInputs } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { MOUNTED_PLUGIN_UI_SECTIONS, PLUGIN_EVENT_AUTOMATION_SECTIONS, slicePluginSections } from '@/sync/domains/plugins/ui/projectionSections';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { formatAutomationSourceStatusCode } from '../list/automationListFormatting';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TechnicalDetailsDisclosure } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import type { AutomationDefinition } from '@/sync/domains/automations/automationTypes';

import {
    readAutomationHistoryGapRecoveryEligibleEvent,
    readAutomationHistoryGapRecoveryStatus,
    recoverAutomationHistoryGap,
    resolveAutomationHistoryGapRecoveryExecutionOrigin,
} from './automationHistoryGapRecovery';
import { readHistoryGapRecoveryPresentation } from './historyGapRecoveryPresentation';

/**
 * A detail-only recovery entry point. It borrows the existing cold Event
 * catalog and generic Action controller; it never reads source config or
 * checkpoint data, and it does not create another Automation status store.
 */
const AUTOMATION_HISTORY_GAP_RECOVERY_SECTIONS = [...MOUNTED_PLUGIN_UI_SECTIONS, 'automationEligibleEvents'] as const;

type AutomationHistoryGapRecoveryActionProps = Readonly<{
    automation: AutomationDefinition;
    triggerId: string;
    accountLifetime: ServerAccountScopeLifetime;
    addressed: boolean;
    isCurrentRoute: () => boolean;
    rereadAutomationStatus: (signal: AbortSignal) => Promise<void>;
}>;

export function AutomationHistoryGapRecoveryAction(props: AutomationHistoryGapRecoveryActionProps) {
    const status = readAutomationHistoryGapRecoveryStatus(props.automation, props.triggerId);
    // Retire this gap's recovery state when the authoritative status clears it.
    return status ? <AutomationHistoryGapRecoveryNotice {...props} status={status} /> : null;
}

function AutomationHistoryGapRecoveryNotice(props: AutomationHistoryGapRecoveryActionProps & Readonly<{
    status: AutomationEventSourceStatusV1;
}>) {
    const { theme } = useUnistyles();
    const { accountLifetime, addressed, status } = props;
    const watcherPluginId = status.eventRef.pluginId;
    const { machineId } = status.reporterMaterializationRef;
    const { serverId } = accountLifetime.scope;
    const pluginIds = React.useMemo(() => [watcherPluginId], [watcherPluginId]);
    usePluginAccountUiProjectionInputs(accountLifetime.scope, { enabled: addressed, pluginIds });
    const availabilityReader = usePluginAccountAvailabilityReader(accountLifetime.scope, watcherPluginId, { exact: true });
    const classifyRelease = availabilityReader?.classifyRelease ?? classifyUnavailablePluginRelease;
    useAccountInventoryDemand(['machines'], addressed, accountLifetime);
    // Addressed Machine presence can arrive after the projection and Availability.
    useMachinePresenceSummary(serverId, addressed ? machineId : null, accountLifetime);

    const projectionSections = React.useMemo(
        () => slicePluginSections(AUTOMATION_HISTORY_GAP_RECOVERY_SECTIONS, watcherPluginId),
        [watcherPluginId],
    );
    const projection = useDaemonMergedProjectionInputs({
        machineId, serverId, accountLifetime,
        staleMs: 0,
        sections: projectionSections,
    });
    const addressedFacts = React.useMemo(() => {
        if (!addressed || projection.phase !== 'ready' || !projection.inputs) {
            return EMPTY_PLUGIN_UI_EXECUTION_ORIGIN_CANDIDATES;
        }
        const model = projection.inputs.pluginUiProjection;
        return readPluginUiExecutionOriginCandidates({
            pluginId: watcherPluginId, projection: model,
            members: [{
                machineId, serverId, serverIdentityId: getServerProfileById(serverId)?.serverIdentityId ?? undefined,
                projection: model, phase: 'current', interactionEnabled: true,
            }],
        });
    }, [addressed, machineId, projection.inputs, projection.phase, serverId, watcherPluginId]);
    const candidateFactsRef = React.useRef(addressedFacts);
    candidateFactsRef.current = addressedFacts;
    const readWatcherFacts = React.useCallback(() => addressed ? candidateFactsRef.current
        : readCurrentAppShellPluginUiExecutionOriginCandidates(watcherPluginId,
            { scope: accountLifetime.scope, declarationsOnly: true }), [accountLifetime, addressed, watcherPluginId]);
    const subscribeWatcherFacts = React.useCallback((listener: () => void) => addressed ? () => {}
        : subscribeCommittedAppShellPluginUiExecutionOriginCandidates(watcherPluginId, listener), [addressed, watcherPluginId]);
    React.useSyncExternalStore(subscribeWatcherFacts, readWatcherFacts, readWatcherFacts);
    const automationRef = React.useRef(props.automation);
    automationRef.current = props.automation;
    const resolveExecutionOrigin = React.useCallback(() => {
        const facts = readWatcherFacts();
        return resolveAutomationHistoryGapRecoveryExecutionOrigin({
            automation: automationRef.current,
            triggerId: props.triggerId,
            accountLifetime,
            reader: availabilityReader,
            classifyRelease,
            sourceCandidates: facts.sourceCandidates,
            machineRejections: facts.machineRejections,
        });
    }, [accountLifetime, availabilityReader, classifyRelease, props.triggerId, readWatcherFacts]);
    const origin = resolveExecutionOrigin();
    const eligibleEvent = React.useMemo(() => (
        projection.phase === 'ready'
            ? readAutomationHistoryGapRecoveryEligibleEvent({
                inputs: projection.inputs,
                automation: props.automation,
                triggerId: props.triggerId,
            })
            : null
    ), [projection.inputs, projection.phase, props.automation, props.triggerId]);
    const operationRef = React.useRef<AbortController | null>(null);
    const [recovering, setRecovering] = React.useState(false);
    const [recoveryFailureKind, setRecoveryFailureKind] = React.useState<'stale' | 'unavailable' | null>(null);
    const [failurePresentation, setFailurePresentation] = React.useState<PluginUiActionFailurePresentationV1 | null>(null);
    React.useEffect(() => () => operationRef.current?.abort(), []);
    const presentationTheme = usePluginUiTheme(theme);

    const canRecover = origin !== null
        && projection.phase === 'ready'
        && eligibleEvent !== null
        && accountLifetime.isCurrent();
    const recover = React.useCallback(() => {
        if (!eligibleEvent || !canRecover || operationRef.current) return;
        const operation = new AbortController();
        operationRef.current = operation;
        setRecovering(true);
        void (async () => {
            try {
                const outcome = await recoverAutomationHistoryGap({
                    eligibleEvent,
                    triggerId: props.triggerId,
                    accountLifetime,
                    signal: operation.signal,
                    resolveCurrentAutomation: () => automationRef.current,
                    resolveExecutionOrigin,
                    loadCurrentProjection: async (target) => await loadDaemonMergedProjectionInputs({
                        machineId: target.machineId,
                        serverId: target.serverId,
                        accountLifetime,
                        signal: operation.signal,
                        staleMs: 0,
                        sections: PLUGIN_EVENT_AUTOMATION_SECTIONS,
                    }),
                });
                if (
                    (outcome.kind === 'stale' || outcome.kind === 'unavailable')
                    && !operation.signal.aborted
                    && accountLifetime.isCurrent()
                    && props.isCurrentRoute()
                ) {
                    // Only a canonical status transition out of history-gap recovery
                    // clears this presentation. A successful-looking Action result
                    // cannot clear source attention.
                    setRecoveryFailureKind(outcome.kind);
                    setFailurePresentation(outcome.kind === 'unavailable' && outcome.failure ? presentActionExecutionFailure({
                        ok: false,
                        errorCode: outcome.failure.code,
                        failureCause: outcome.failure.failureCause,
                        requestId: outcome.failure.requestId,
                        effectAttempted: outcome.failure.effectAttempted,
                    }) : null);
                }
            } finally {
                if (operationRef.current === operation) operationRef.current = null;
                if (!operation.signal.aborted && accountLifetime.isCurrent() && props.isCurrentRoute()) {
                    try {
                        await props.rereadAutomationStatus(operation.signal);
                    } catch {
                        // The status/store owner remains authoritative; retain the existing attention state on a failed reread.
                    }
                }
                if (accountLifetime.isCurrent() && props.isCurrentRoute()) {
                    setRecovering(false);
                }
                operation.abort();
            }
        })();
    }, [accountLifetime, canRecover, eligibleEvent, props, resolveExecutionOrigin]);

    // One attention banner with its one recovery: resolving reads as resolving, never as unavailable then a flip.
    const presentation = readHistoryGapRecoveryPresentation({
        projectionPhase: projection.phase, canRecover, recovering, recoveryFailed: recoveryFailureKind !== null,
    });
    const failed = presentation === 'failed';
    const reason = status.code === MCP_EVENT_PAYLOAD_TOO_LARGE_HISTORY_GAP
        ? formatAutomationSourceStatusCode(status.code) : null;
    const detail = t(failed ? recoveryFailureKind === 'stale'
        ? 'approvals.conflictFailure'
        : 'settingsPlugins.eventAutomationComposer.historyGapRecoveryFailureBody'
        : presentation === 'unavailable' ? 'settingsPlugins.eventAutomationComposer.historyGapRecoveryUnavailable'
            : 'settingsPlugins.eventAutomationComposer.historyGapRecoverySubtitle');
    return (
        <><HappierBanner
            testID={failed ? 'automation-history-gap-recovery-failure' : 'automation-history-gap-recovery'}
            tone="warning"
            theme={presentationTheme}
            title={t(failed ? 'settingsPlugins.eventAutomationComposer.historyGapRecoveryFailureTitle'
                : 'settingsPlugins.eventAutomationComposer.historyGapRecoveryTitle')}
            description={reason ? [reason, detail].join(' ') : detail}
            action={presentation === 'unavailable' ? undefined : (
                <RoundButton
                    size="small"
                    testID={failed ? 'automation-history-gap-recovery-retry' : 'automation-history-gap-recovery-run'}
                    title={t(failed ? 'common.retry' : 'settingsPlugins.eventAutomationComposer.historyGapRecoveryAction')}
                    disabled={!canRecover || recovering}
                    loading={presentation === 'resolving' || recovering}
                    onPress={canRecover && !recovering ? recover : undefined}
                />
            )}
        />
        {failed && failurePresentation ? <TechnicalDetailsDisclosure
            title={t('workflows.run.technicalDetails')}
            lines={failurePresentation.technicalDetails}
        /> : null}</>
    );
}
