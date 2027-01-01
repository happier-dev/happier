import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { AgentIcon } from '@/agents/registry/AgentIcon';
import { PlanCard } from '@/components/sessions/plans/PlanCard';
import type { PlanCardStep } from '@/components/sessions/plans/planCardModel';
import { PlanTaskChoices } from '@/components/sessions/plans/PlanTaskChoices';
import { PlanTaskSave } from '@/components/sessions/plans/PlanTaskSave';
import { canSavePlanTasks, planTasksHoldStart, type PlanTaskSaveState, type PlanVersionChange } from '@/components/sessions/plans/planTaskSaveState';

const names = (key: string, titles: readonly string[]) => titles.map((title, index) => ({ id: `${key}-${index}`, title }));
const CHANGE: PlanVersionChange = {
    added: names('new', ['Show their payment page', 'Come back to us after paying', 'Put our colours on it', 'Hear from them that it’s paid', 'Give money back through them',
        'Their page on a phone', 'Their page in German', 'Say it in our privacy text', 'Compare with their list each night']).map(task => ({ ...task, phase: 'Build' })),
    addedPhases: [],
    gone: names('gone', ['When the bank says no', 'Never take money twice', 'Keep no card numbers', 'Payment on a phone', 'Somebody tries stolen cards']),
    goesOn: names('stays', ['Pay by card', 'Pay from the bank', 'Pay later', 'Thank-you page', 'Emails in two languages']),
    rearranged: 3,
    picture: [],
};
const STATES: Readonly<Record<string, PlanTaskSaveState>> = {
    unsaved: { kind: 'unsaved' },
    saving: { kind: 'saving' },
    choosing: { kind: 'choosing', title: 'Fix the total on the last page' },
    unsure: { kind: 'unsure' },
    checking: { kind: 'checking' },
    absent: { kind: 'absent' },
    refused: { kind: 'refused', reason: 'task_conflict' },
    saved: { kind: 'saved', count: 3 },
    changed: { kind: 'changed' },
    comparing: { kind: 'changed', look: 'reading' },
    notCompared: { kind: 'changed', look: 'failed' },
    change: { kind: 'changed', change: CHANGE },
    changeAgain: { kind: 'changed', change: { ...CHANGE, added: CHANGE.added.slice(0, 1), addedPhases: ['Look back'], goesOn: [], rearranged: 0, readAgain: { began: [], goneBefore: CHANGE.gone.length }, keeps: names('keeps', ['Never take money twice']) } },
    deleted: { kind: 'deleted' },
};
const HOUR = 3_600_000;
const CHOICES = [
    { task: { ownerAccountId: 'me', taskId: 'total' }, title: 'Total on the last page', facts: { state: 'started' as const, updatedAt: Date.now() - 2 * HOUR, createdAt: Date.now() - 90 * HOUR } },
    { task: { ownerAccountId: 'me', taskId: 'cents' }, title: 'Cents are missing in the total', facts: { state: 'unstarted' as const, updatedAt: Date.now() - 30 * HOUR, createdAt: Date.now() - 95 * HOUR } },
];
const STEPS: readonly PlanCardStep[] = [
    { id: 'offer', title: 'Write down the offer once', who: { kind: 'lead' } },
    { id: 'page', title: 'Update the sale page', detail: 'A draft with the twelve products', who: { kind: 'agent', name: 'Codex', mark: <AgentIcon agentId="codex" size={16} /> } },
    { id: 'email', title: 'Draft the email', detail: 'To existing customers, not sent', who: { kind: 'atStart' } },
];
const noop = () => {};
export const PLAN_TASK_SAVE_SCENES = Object.keys(STATES);

/** The plan card's Tasks part at fixed values, one save state at a time or all of them. */
export function PlanTaskSaveSpecimen(props: Readonly<{ scene: string | null }>) {
    return (
        <ScrollView contentContainerStyle={styles.page}>
            {(props.scene ? [props.scene] : PLAN_TASK_SAVE_SCENES).map(scene => {
                const state = STATES[scene]!;
                const saves = canSavePlanTasks(state);
                return (
                    <View key={scene} style={styles.column}>
                        <PlanCard
                            testID={`plan-${scene}`}
                            model={{
                                lead: { mark: <AgentIcon agentId="claude" size={16} />, name: 'Claude' },
                                content: { text: '', steps: STEPS, groups: [], watchOut: [], checks: [] },
                                options: [],
                                state: { kind: 'waiting' },
                                primary: 'start',
                                startHeld: planTasksHoldStart(state),
                                onStart: noop,
                                ...(saves ? { onSave: noop } : {}),
                                onEdit: async () => true,
                                onDecline: noop,
                            }}
                            tasks={<PlanTaskSave state={state} count={3} titles={['Sale page', 'Email', 'Help article']} onCheck={noop} onOpen={noop} onSaveAsNew={noop} onCompare={noop}
                                choices={<PlanTaskChoices choices={CHOICES} serverId={null} onChoose={noop} testID={`choice-${scene}`} />} onCancelChoice={noop} testID={`save-${scene}`} />}
                        />
                    </View>
                );
            })}
        </ScrollView>
    );
}

const styles = StyleSheet.create((theme) => ({
    page: { alignItems: 'center', gap: theme.space.s24, padding: theme.space.s16, backgroundColor: theme.colors.surface.base },
    column: { width: '100%', maxWidth: 706 },
}));
