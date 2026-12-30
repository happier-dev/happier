import * as React from 'react';
import { View } from 'react-native';

import { Text } from '@/components/ui/text/Text';
import type { PlanChecklistItem } from '@/components/systemTasks/planChecklist';
import { PlanChecklistCard } from '@/components/systemTasks/planChecklist';

import type { RemoteSshChecklistCopy } from './copy';
import { SavedSshHostNotice } from './SavedSshHostNotice';
import { remoteSshChecklistStyles } from './styles';

export type RemoteSshChecklistCompletePhaseProps = Readonly<{
    testID?: string;
    copy: RemoteSshChecklistCopy;
    planItems: readonly PlanChecklistItem[];
    selectedIds: readonly string[];
    /** The set-up finished, but its saved SSH host was not saved or updated. */
    savedHostNotice: string | null;
    /** False when a host draws this phase's title and subtitle in its own head (the Add a Home sheet). */
    showHeading?: boolean;
}>;

export const RemoteSshChecklistCompletePhase = React.memo(function RemoteSshChecklistCompletePhase(
    props: RemoteSshChecklistCompletePhaseProps,
) {
    const styles = remoteSshChecklistStyles;
    const completedItems = React.useMemo(() => {
        const selectedIds = new Set(props.selectedIds);
        return props.planItems.map((item) => (
            selectedIds.has(item.id)
                ? { ...item, satisfied: true }
                : item
        ));
    }, [props.planItems, props.selectedIds]);

    return (
        <View testID={props.testID} style={styles.root}>
            {props.showHeading === false ? null : <View style={styles.heading}>
                <Text style={styles.title}>{props.copy.completeTitle}</Text>
                <Text style={styles.subtitle}>
                    {props.copy.completeSubtitle}
                </Text>
            </View>}

            <PlanChecklistCard
                testID={props.testID ? `${props.testID}-complete-checklist` : 'remote-ssh-checklist-complete-checklist'}
                phase="select"
                variant="onboarding"
                items={completedItems}
                selectedIds={props.selectedIds}
            />

            <SavedSshHostNotice
                testID={props.testID ? `${props.testID}-saved-host-notice` : 'remote-ssh-checklist-saved-host-notice'}
                notice={props.savedHostNotice}
            />
        </View>
    );
});
