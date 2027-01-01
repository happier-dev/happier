import * as React from 'react';
import { ScrollView } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { PlanTaskSaveState } from '@/components/sessions/plans/planTaskSaveState';
import { WorkTasksSaved, type WorkTasksCounts } from '@/components/sessions/work/WorkTasksSaved';

const COUNTS: WorkTasksCounts = { needsYou: 1, review: 1, working: 2, open: 1, waiting: 1 };
const STATES: Readonly<Record<string, PlanTaskSaveState | null>> = {
    saved: { kind: 'saved', count: 6 },
    saving: { kind: 'saving' },
    unsure: { kind: 'unsure' },
    checking: { kind: 'checking' },
    absent: { kind: 'absent' },
    refused: { kind: 'refused', reason: 'task_conflict' },
    changed: { kind: 'changed' },
    deleted: { kind: 'deleted' },
    already: null,
};
const noop = () => {};
export const WORK_TASKS_SCENES = Object.keys(STATES);

/** What the line under Work says after "Save as tasks", at fixed values. */
export function WorkTasksSavedSpecimen(props: Readonly<{ scene: string | null }>) {
    return (
        <ScrollView contentContainerStyle={styles.page}>
            {(props.scene ? [props.scene] : WORK_TASKS_SCENES).map(scene => (
                <WorkTasksSaved job key={scene} counts={STATES[scene] ? COUNTS : null} leadName="Claude" state={STATES[scene] ?? { kind: 'unsaved' }}
                    onSave={noop} onCheck={noop} onOpen={noop} onSaveAsNew={noop} onClose={noop} />
            ))}
        </ScrollView>
    );
}

const styles = StyleSheet.create(theme => ({
    page: { padding: theme.space.s16, backgroundColor: theme.colors.surface.base },
}));
