import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { getBuiltInApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import type { ApprovalExecutionOriginV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';

import { useAppShellPluginUiProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { readEligibleEventPluginName } from '@/components/automations/editor/pluginEventAutomationEventPresentation';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { resolveTriggerEditorHref, type TriggerEditorHref } from '@/components/workflows/triggers/triggerEditorDestination';
import { useApprovalProfiles } from '@/hooks/approvals/useApprovalProfiles';
import { createWorkflowDefinitionRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { useActiveServerAccountScope, useArtifact } from '@/sync/store/hooks';
import { t } from '@/text';

import { useApprovalWorkflowRunRow } from './useApprovalWorkflowRunRow';
import { formatWorkflowApprovalReason } from './workflowApprovalReasonWords';

const CHANGE_LABELS = {
    step: 'workflows.triggers.guided.profile.applies.changeStepLabel',
    workflow: 'workflows.triggers.guided.profile.applies.changeWorkflowLabel',
    trigger: 'workflows.triggers.guided.profile.applies.changeTriggerLabel',
    outside_start: 'workflows.triggers.guided.profile.applies.changeTriggerLabel',
} as const;

export type WorkflowApprovalReasonHref = TriggerEditorHref | ReturnType<typeof createWorkflowDefinitionRoute>;

type WorkflowApprovalReasonProps = Readonly<{
    /** The open request's recorded origin; only a Run whose own profile made it ask has a reason to show. */
    origin: ApprovalExecutionOriginV1 | null | undefined;
    serverId: string | null | undefined;
    /** Opens the trigger or workflow the choice was made in. Omitted where the reader can't leave this surface. */
    onNavigate?: (href: WorkflowApprovalReasonHref) => void;
    testID: string;
}>;

/** Why a waiting Workflow request asks, with the way to where that was chosen. */
export function WorkflowApprovalReason(props: WorkflowApprovalReasonProps): React.ReactElement | null {
    const { origin } = props;
    return origin?.caller.kind === 'workflowRun' && origin.approvalProfileSource !== undefined
        ? <RecordedReason {...props} origin={origin} runId={origin.caller.runId} /> : null;
}

function RecordedReason(props: WorkflowApprovalReasonProps & Readonly<{ origin: ApprovalExecutionOriginV1; runId: string }>): React.ReactElement | null {
    const { origin, serverId, onNavigate } = props;
    const { approvalProfileSource, approvalProfileId } = origin;
    const accountId = useActiveServerAccountScope()?.accountId;
    const fromStart = approvalProfileSource === 'outside_start' || approvalProfileSource === 'trigger';
    // A request from another Home keeps its sentence without that Run's facts.
    const run = useApprovalWorkflowRunRow(props.runId, serverId ?? null);
    const summary = run.row?.summary ?? null;
    const started = summary?.origin.kind === 'automation' ? summary.origin : null;
    const cause = started?.cause;
    const pluginId = cause?.kind === 'trigger' && cause.triggerKind === 'pluginEvent' ? cause.evidence.eventRef.pluginId : null;
    const pluginName = useAppShellPluginUiProjection((value) => pluginId === null ? null
        : readEligibleEventPluginName({ pluginProjectionById: {}, pluginProjectionV2: value.pluginUiProjection }, pluginId), pluginId !== null);
    const pluginsReading = useAppShellPluginUiProjection((value) => value.phase === 'establishing', pluginId !== null);
    const customProfileId = getBuiltInApprovalProfileV1(approvalProfileId) ? undefined : approvalProfileId;
    const profiles = useApprovalProfiles(customProfileId, serverId ?? undefined, { demand: false });
    const workflow = useArtifact(fromStart ? null : summary?.sourceArtifactId ?? null);
    // While a name it needs is still being read, nothing is said rather than a vaguer sentence that then changes.
    const reading = approvalProfileSource === 'outside_start' ? run.resolving || (pluginName === null && pluginId !== null && pluginsReading)
        : typeof customProfileId === 'string' && profiles.binding !== null && profiles.selectedDescriptor === undefined && !profiles.ready && !profiles.unavailable;
    const reason = reading ? null
        : formatWorkflowApprovalReason({ origin, cause, profiles: profiles.displayProfiles, pluginName });
    if (reason === null || approvalProfileSource === undefined) return null;
    // Only the place the choice is made, and only for someone who can change it there.
    const triggerId = cause && 'triggerId' in cause ? cause.triggerId : undefined;
    const href = !serverId || !summary ? null
        : fromStart ? (started && summary.ownerAccountId === accountId && triggerId !== undefined && summary.automationScopeSessionId !== undefined
            ? resolveTriggerEditorHref({ automationId: started.automationId, triggerId, serverId, scopeSessionId: summary.automationScopeSessionId })
            : null)
            : workflow?.access !== undefined && workflow.access !== 'view' ? createWorkflowDefinitionRoute(workflow.id, serverId) : null;
    return (
        <View testID={props.testID} style={styles.line}>
            <Text variant="meta" style={styles.text}>{reason}</Text>
            {href && onNavigate ? (
                <TextLinkButton testID={`${props.testID}-change`} presentation="inline" size="meta"
                    label={t('workflows.triggers.guided.profile.applies.changeThis')} accessibilityLabel={t(CHANGE_LABELS[approvalProfileSource])} onPress={() => onNavigate(href)} />
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    line: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'baseline',
        columnGap: theme.space.s8,
    },
    text: {
        flexShrink: 1,
        color: theme.colors.text.secondary,
    },
}));
