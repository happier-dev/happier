import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import type { BackendTargetRefV2Input } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { DaemonExecutionRunEntry } from '@happier-dev/protocol/daemon/executionRuns';
import type { ExecutionRunPublicState } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { resolveExecutionRunStatusPresentation } from '@/components/sessions/agents/presentation/sessionAgentActivityPresentation';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { presentExecutionRunCompletionNotice, presentExecutionRunFailureSummary, readExecutionRunCompletionError, readExecutionRunIdleInputTurn } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { Text } from '@/components/ui/text/Text';
import { resolveExecutionRunAgentMarkId, resolveExecutionRunBackendLabel } from '@/components/sessions/runs/resolveExecutionRunBackendLabel';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { Icon } from '@/components/ui/icons/Icon';
import { t } from '@/text';
import { Item } from '@/components/ui/lists/Item';
import { ITEM_COMPACT_MIN_HEIGHT_PX } from '@/components/ui/lists/itemDensityMetrics';
import { NearViewportWindow } from '@/components/widgets/NearViewportWindow';
import { useItemSubtitleTextStyle } from '@/components/ui/lists/ItemSubtitleText';
import { resolveExecutionRunTitle } from './resolveExecutionRunTitle';
import { resolveExecutionRunSelectionLabel, resolveRunNativeModelLabel, type RunNativeModelCatalog } from './resolveExecutionRunSelectionLabel';
import { useExecutionRunEmptyPoolName } from './useExecutionRunEmptyPoolName';
import { useExecutionRunSourceLabel } from './useExecutionRunSourceLabel';
import { useProviderSettingsForServer } from '@/providers/hooks/useProviderSettings';
import { useRunSetupWait } from './useRunSetupWait';
import { useSessionViewWriteKnownDenied } from '@/components/sessions/shell/sessionViewStableSession';
import { useExecutionRunHeaders } from '@/hooks/session/useExecutionRunHeaders';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { ExecutionRunHeaderReference } from '@/sync/runtime/executionRuns/executionRunHeaderReads';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';

const NO_HEADERS: readonly ExecutionRunHeaderReference[] = [];

export type ExecutionRunRowRun =
    Pick<ExecutionRunPublicState, 'runId' | 'intent' | 'status' | 'display'>
    /** A Session's Run and a daemon marker name their Agent in different forms; the label owners read both. */
    & Readonly<{ backendTarget: BackendTargetRefV2Input }>
    & Partial<Pick<ExecutionRunPublicState, 'error' | 'inputTurns' | 'waitingFor' | 'attention' | 'usageLimitRecovery'>>
    & Pick<DaemonExecutionRunEntry, 'attentionKinds'>
    & Partial<Pick<ExecutionRunPublicState, 'startedAtMs' | 'finishedAtMs' | 'runClass' | 'turnInFlight' | 'resolvedSelection' | 'requestedConfiguration' | 'startedByAccountId'>>;

function ExecutionRunScopedSubtitle(props: Readonly<{
    backendTarget: ExecutionRunRowRun['backendTarget'];
    selection: NonNullable<ExecutionRunPublicState['resolvedSelection']>;
    reasoningEffort?: string;
    serverId: string;
    lead: string | null;
    subtitle: string | null;
    /** The Run's reason comes first so a narrow row can ellipsize the metadata. */
    reason: string | null;
    nativeModelCatalog?: RunNativeModelCatalog;
}>) {
    const subtitleStyle = useItemSubtitleTextStyle();
    const connections = useProviderSettingsForServer(props.serverId).connections;
    const sourceLabel = useExecutionRunSourceLabel(props.selection, props.serverId);
    const selectionLabel = resolveExecutionRunSelectionLabel(props.selection, (connectionId) => (
        connections.find(connection => connection.id === connectionId)?.displayName ?? null
    ), sourceLabel, resolveRunNativeModelLabel(props.backendTarget, props.nativeModelCatalog, props.selection), props.reasoningEffort);
    return <Text style={subtitleStyle} numberOfLines={1}>
        {[props.reason, props.lead, selectionLabel, props.subtitle].filter(Boolean).join(' · ')}
    </Text>;
}

/**
 * One Run as a row of the list it sits in (a Machine's runs, the Runs page): what the work is, then
 * its Agent, model and the host's process facts, with its state at the end. A host control (Stop) is
 * a sibling of the row's press target, never inside it.
 */
export const ExecutionRunRow = React.memo((props: Readonly<{
    run: ExecutionRunRowRun;
    onPress?: () => void;
    /** The host's facts about this Run (its process), after the Agent and model. */
    subtitle?: string;
    serverId?: string | null;
    machineId?: string | null;
    nativeModelCatalog?: RunNativeModelCatalog;
    rightAccessory?: React.ReactNode;
    selected?: boolean;
}>) => {
    const { theme } = useUnistyles();
    const { run, onPress } = props;
    const backendLabel = resolveExecutionRunBackendLabel(run.backendTarget);
    const lastIdleTurn = readExecutionRunIdleInputTurn(run);
    const refusal = lastIdleTurn?.state === 'failed' && lastIdleTurn.error?.refusedTool ? lastIdleTurn.error : undefined;
    const ownPoolName = useExecutionRunEmptyPoolName(run, props.serverId, false);
    const presentedFailure = presentExecutionRunFailureSummary(run.status === 'failed' ? run.error : refusal, backendLabel, ownPoolName);
    const reason = presentedFailure
        ? [presentedFailure.summary, presentedFailure.reset].filter(Boolean).join(' · ')
        : presentExecutionRunCompletionNotice(readExecutionRunCompletionError(run, lastIdleTurn));
    const subtitle = reason ? null : typeof props.subtitle === 'string' && props.subtitle.trim() ? props.subtitle : null;
    const agentMarkId = resolveExecutionRunAgentMarkId(run.backendTarget, theme);
    // The run's state in the roster's words (sessionAgentActivityPresentation) and the shared tone (I3).
    const presence = useMachinePresenceSummary(props.serverId, props.machineId);
    const setupWait = useRunSetupWait(run, props.serverId);
    const status = resolveExecutionRunStatusPresentation(run,
        presence.reachability === 'unknown' ? undefined : presence.reachability === 'reachable', setupWait, undefined, run.usageLimitRecovery);
    const display = run.display && typeof run.display === 'object' ? run.display as { title?: unknown; participantLabel?: unknown } : null;
    const participantLabel = typeof display?.participantLabel === 'string' ? display.participantLabel.trim() : '';
    const givenTitle = typeof display?.title === 'string' ? display.title.trim() : '';
    // What the work is, in words (the Run title owner); a Run with no words for its work is named by its Agent.
    const title = resolveExecutionRunTitle({ intent: run.intent, display: { title: givenTitle || participantLabel || undefined } },
        'summary', backendLabel);
    const lead = backendLabel && backendLabel !== title ? backendLabel : null;
    const selectionLabel = resolveExecutionRunSelectionLabel(run.resolvedSelection, () => null, null,
        resolveRunNativeModelLabel(run.backendTarget, props.nativeModelCatalog, run.resolvedSelection), run.requestedConfiguration?.reasoningEffort);

    const rowSubtitle = run.resolvedSelection && props.serverId ? (
        <ExecutionRunScopedSubtitle backendTarget={run.backendTarget} selection={run.resolvedSelection} serverId={props.serverId}
            reasoningEffort={run.requestedConfiguration?.reasoningEffort}
            lead={lead} subtitle={subtitle} reason={reason} nativeModelCatalog={props.nativeModelCatalog} />
    ) : ([reason, lead, selectionLabel, subtitle].filter(Boolean).join(' · ') || undefined);

    return (
        <Item
            title={title}
            subtitle={rowSubtitle}
            icon={agentMarkId
                ? <AgentIcon agentId={agentMarkId} size={20} />
                : <Icon name="sparkle" size={20} color={theme.colors.text.secondary} />}
            subtitleLines={1}
            selected={props.selected === true}
            onPress={onPress}
            mode={onPress ? undefined : 'info'}
            accessibilityRole={onPress ? 'button' : undefined}
            accessibilityLabel={reason ? [title, reason].join(' · ') : title}
            accessibilityHint={onPress ? t('runs.openRun') : undefined}
            rightElementOutsidePressable={Boolean(props.rightAccessory)}
            rightElement={(
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 }}>
                    <StatusPill
                        testID="execution-run-row-status"
                        variant={status.variant}
                        label={status.label}
                        labelVariant={setupWait || status.attention || status.showingRecoveryWait ? 'phrase' : 'micro'}
                        hideDot
                    />
                    {props.rightAccessory ?? null}
                </View>
            )}
        />
    );
});

function SessionExecutionRunRow({ sessionId, serverId, ...row }: React.ComponentProps<typeof ExecutionRunRow> & Readonly<{
    sessionId: string;
    serverId: string;
}>) {
    const writeDenied = useSessionViewWriteKnownDenied(sessionId, serverId);
    return <ExecutionRunRow {...row} serverId={serverId} rightAccessory={writeDenied ? null : row.rightAccessory} />;
}

type WindowedRow = React.ComponentProps<typeof ExecutionRunRow> & Readonly<{
    sessionId: string | null;
    /** The Home and Account this list was read with; the row reads its Run's own title through it. */
    lifetime?: ServerAccountScopeLifetime | null;
}>;

/**
 * A computer's list of processes names no work: the Run's own title is read from its one header owner, once, while the
 * row is near the viewport. Until then, and when the person cannot read the Run, its kind of work or Agent names it.
 */
function TitledExecutionRunRow({ sessionId, lifetime, ...row }: WindowedRow) {
    const { run, machineId, serverId } = row;
    const source = React.useMemo(() => run.display?.title?.trim() || run.display?.participantLabel?.trim() ? null
        : sessionId !== null ? { kind: 'execution_run' as const, runId: run.runId, sessionId }
        : machineId ? { kind: 'execution_run' as const, runId: run.runId, machineId } : null,
    [machineId, run.display, run.runId, sessionId]);
    const [read, setRead] = React.useState(false);
    const { owner, revision } = useExecutionRunHeaders(source ? lifetime ?? null : null,
        source ? [{ source, demanded: !read, refreshKey: '' }] : NO_HEADERS);
    const header = React.useMemo(() => source ? owner?.read(source).run : undefined, [owner, revision, source]);
    React.useEffect(() => { if (header) setRead(true); }, [header]);
    const named = React.useMemo(() => header?.display ? { ...run, display: header.display } : run, [header, run]);
    return row.rightAccessory && sessionId !== null && serverId
        ? <SessionExecutionRunRow {...row} run={named} sessionId={sessionId} serverId={serverId} />
        : <ExecutionRunRow {...row} run={named} />;
}

export function WindowedExecutionRunRow({ index, addressKey, ...row }: WindowedRow & Readonly<{
    index: number;
    addressKey: string;
}>) {
    return <NearViewportWindow id={addressKey} testID="execution-run-window" pinned={row.selected === true}
        estimatedTop={index * ITEM_COMPACT_MIN_HEIGHT_PX} estimatedHeight={ITEM_COMPACT_MIN_HEIGHT_PX}>
        <TitledExecutionRunRow {...row} />
    </NearViewportWindow>;
}
