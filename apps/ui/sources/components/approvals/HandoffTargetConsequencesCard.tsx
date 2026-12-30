import { Typography } from '@/constants/Typography';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import {
    HandoffWorkspaceActionV1Schema,
    WorkspaceSyncPersistentModeV1Schema,
    type WorkspaceSyncPersistentModeV1,
} from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import type { HandoffTargetReplacementApprovalV1 } from '@happier-dev/protocol/sessions/control/handoff/handoffTargetReplacementApprovalV1';

import { Text } from '@/components/ui/text/Text';
import { SessionContextChips } from '@/components/sessions/context/SessionContextChips';
import { t } from '@/text';
import { resolveWorkspaceSyncModeTranslationKey } from '@/sync/domains/sessionHandoff/workspaceSyncPresentation';
import type { ApprovalEndpointLabels } from './approvalEndpointLabels';

export type HandoffTargetApprovalPresentation = {
    source: ApprovalEndpointLabels;
    destination: ApprovalEndpointLabels;
    modeText: string | null;
    consequenceLines: readonly { key: string; text: string }[];
    decisionLabel: string;
};

/**
 * The selected workspace behavior lives inside the already-persisted Action
 * arguments, so the confirmation reads it from there rather than asking the
 * caller to re-derive it. An unparseable or unrelated shape yields no mode row
 * instead of a guessed label.
 */
function readHandoffWorkspaceActionMode(actionArgs: unknown): WorkspaceSyncPersistentModeV1 | 'copy_once' | null {
    if (typeof actionArgs !== 'object' || actionArgs === null) return null;
    // Boundary read into persisted Action arguments; validated by the schema below.
    const { workspaceAction, mode } = actionArgs as { workspaceAction?: unknown; mode?: unknown };
    // Linking two folders names its mode directly; a move wraps it in its workspace action.
    const linkMode = WorkspaceSyncPersistentModeV1Schema.safeParse(mode);
    if (linkMode.success) return linkMode.data;
    const parsed = HandoffWorkspaceActionV1Schema.safeParse(workspaceAction);
    if (!parsed.success) return null;
    if (parsed.data.kind === 'create_relationship') {
        return parsed.data.mode;
    }
    if (parsed.data.kind === 'copy_once') {
        return 'copy_once';
    }
    return null;
}

/**
 * One reading of the destination proof, shared by the confirmation card and the
 * decision control so the consequence never gets interpreted twice. Exact
 * mirroring deletes destination-only files, so it replaces the generic approve
 * label with what the person is actually authorizing.
 */
export function describeHandoffTargetApproval(input: Readonly<{
    approval: HandoffTargetReplacementApprovalV1;
    actionArgs: unknown;
    source: ApprovalEndpointLabels;
    destination: ApprovalEndpointLabels;
}>): HandoffTargetApprovalPresentation {
    const machine = input.destination.machineLabel ?? input.approval.machineId;
    const path = input.destination.pathLabel ?? input.approval.canonicalRoot;
    const mirrorsExactly = input.approval.consequences.includes('delete_target_only_files_during_exact_mirror');
    const mode = readHandoffWorkspaceActionMode(input.actionArgs);
    const modeKey = mode ? resolveWorkspaceSyncModeTranslationKey(mode) : null;

    return {
        source: input.source,
        destination: input.destination,
        modeText: modeKey ? t(modeKey) : null,
        consequenceLines: [...input.approval.consequences.map((consequence) => ({
            key: consequence,
            text: consequence === 'replace_nonempty_workspace_target'
                ? t(mirrorsExactly ? 'sessionHandoff.targetApproval.replaceTarget' : 'sessionHandoff.targetApproval.replaceSameNames', { machine, path })
                : t('sessionHandoff.targetApproval.exactMirror', { machine, path }),
        })), ...(mode === 'keep_both_in_sync' ? [{
            key: 'copy_back',
            text: t('sessionHandoff.targetApproval.copyBack', { machine: input.source.machineLabel ?? '' }),
        }] : [])],
        decisionLabel: mirrorsExactly
            ? t('sessionHandoff.targetApproval.decision.mirrorAndAllowRemovals')
            : t('sessionHandoff.targetApproval.decision.replaceDestination'),
    };
}

/**
 * The destructive consequences the target daemon observed for this exact
 * destination, named together with both endpoints of the move. They travel as
 * approval subject data, so the person deciding sees what the daemon will
 * actually do rather than a generic action title.
 */
export const HandoffTargetConsequencesCard = React.memo(function HandoffTargetConsequencesCard(props: Readonly<{
    presentation: HandoffTargetApprovalPresentation;
}>) {
    return (
        <View style={styles.card} testID="approvals.handoff-target-consequences">
            <View style={styles.rows}>
                {props.presentation.source.machineLabel || props.presentation.source.pathLabel ? (
                    <View style={styles.endpoint}>
                        <Text style={styles.endpointLabel}>{t('sessionHandoff.targetApproval.sourceLabel')}</Text>
                        <SessionContextChips
                            machineLabel={props.presentation.source.machineLabel}
                            pathLabel={props.presentation.source.pathLabel}
                        />
                    </View>
                ) : null}
                <View style={styles.endpoint}>
                    <Text style={styles.endpointLabel}>{t('sessionHandoff.targetApproval.destinationLabel')}</Text>
                    <SessionContextChips
                        machineLabel={props.presentation.destination.machineLabel}
                        pathLabel={props.presentation.destination.pathLabel}
                    />
                </View>
            </View>
            {props.presentation.modeText ? (
                <View style={styles.endpoint}>
                    <Text style={styles.endpointLabel}>{t('sessionHandoff.targetApproval.modeLabel')}</Text>
                    <Text style={styles.value}>{props.presentation.modeText}</Text>
                </View>
            ) : null}
            <View style={styles.rows}>
                {props.presentation.consequenceLines.map((line) => (
                    <Text key={line.key} style={styles.value}>{line.text}</Text>
                ))}
            </View>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    // Sheet content of the approval page section titled "What happens at the destination".
    card: {
        gap: theme.space.s12,
    },
    rows: {
        gap: theme.space.s8,
    },
    endpoint: {
        gap: theme.space.s6,
    },
    endpointLabel: {
        ...Typography.variant('meta', 'semiBold'),
        color: theme.colors.text.secondary,
    },
    value: {
        fontSize: 14,
        color: theme.colors.text.primary,
    },
}));
