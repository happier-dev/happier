import * as React from 'react';
import { View } from 'react-native';

import { PoliteAccessibilityStatus } from '@/components/ui/accessibility/PoliteAccessibilityStatus';
import { Text } from '@/components/ui/text/Text';
import type { PlanChecklistItem } from '@/components/systemTasks/planChecklist';
import { PlanChecklistCard } from '@/components/systemTasks/planChecklist';
import type { PlanChecklistExecutionState } from '@/components/systemTasks/planChecklist';
import { resolveSystemTaskFailureMessage } from '@/components/systemTasks/resolveSystemTaskFailureMessage';
import type { SystemTaskRunState } from '@/components/systemTasks/types';
import { t } from '@/text';

import type { RemoteSshChecklistCopy } from './copy';
import { remoteSshChecklistStyles } from './styles';

export type RemoteSshChecklistExecutionPhaseProps = Readonly<{
    testID?: string;
    copy: RemoteSshChecklistCopy;
    planItems: readonly PlanChecklistItem[];
    executionById: Readonly<Record<string, PlanChecklistExecutionState>>;
    selectedIds: readonly string[];
    expandedIds: readonly string[];
    onToggleExpanded: (id: string) => void;
    onCopyDiagnostics: (item: PlanChecklistItem) => void;
    promptBlock: React.ReactNode;
    startErrorMessage: string | null;
    activeTaskSnapshot: SystemTaskRunState | null;
    /** False when a host draws this phase's title and subtitle in its own head (the Add a Home sheet). */
    showHeading?: boolean;
}>;

export const RemoteSshChecklistExecutionPhase = React.memo(function RemoteSshChecklistExecutionPhase(
    props: RemoteSshChecklistExecutionPhaseProps,
) {
    const styles = remoteSshChecklistStyles;
    const result = props.activeTaskSnapshot?.result;
    const resultMessage = props.activeTaskSnapshot?.status === 'canceled'
        ? t('status.canceled')
        // The first line says what failed. What the other computer printed after it is in the row's details.
        : result && !result.ok ? (resolveSystemTaskFailureMessage(result.error) ?? result.error.code).split('\n', 1)[0] : null;

    const runningItem = props.planItems.find((item) => props.executionById[item.id]?.status === 'running') ?? null;

    return (
        <View testID={props.testID} style={styles.root}>
            {props.showHeading === false ? null : <View style={styles.heading}>
                <Text style={styles.title}>{props.copy.executionTitle}</Text>
                <Text style={styles.subtitle}>{props.copy.executionSubtitle}</Text>
            </View>}

            {props.startErrorMessage ? (
                <Text style={styles.subtitle}>{props.startErrorMessage}</Text>
            ) : null}

            {/* Above the list: below it, a phone shows only the failed row and not why. */}
            {resultMessage ? <Text
                {...(result && !result.ok && props.activeTaskSnapshot?.status !== 'canceled'
                    ? { accessibilityRole: 'alert' as const, accessibilityLiveRegion: 'assertive' as const }
                    : { accessibilityLiveRegion: 'polite' as const })}
                style={styles.subtitle}>{resultMessage}</Text> : null}

            <PlanChecklistCard
                testID={props.testID ? `${props.testID}-execution` : 'remote-ssh-checklist-execution'}
                phase="execute"
                variant="onboarding"
                items={props.planItems}
                executionById={props.executionById}
                selectedIds={props.selectedIds}
                expandedIds={props.expandedIds}
                onToggleExpanded={props.onToggleExpanded}
                onCopyDiagnostics={(item) => props.onCopyDiagnostics(item)}
            />

            {/* The list is read on demand; only the step that starts is announced. */}
            <PoliteAccessibilityStatus
                statusTestID={`${props.testID ?? 'remote-ssh-checklist'}-step-announcement`}
                transitionKey={runningItem?.id ?? props.activeTaskSnapshot?.status ?? 'waiting'}
                announcement={typeof runningItem?.title === 'string' ? runningItem.title : ''}
            />

            {props.promptBlock}
        </View>
    );
});
