import * as React from 'react';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionApprovalScopeV1, ActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';

import { MachineChoiceAddRow, MachineChoiceIcon, MachineChoiceRemovableRow, useMachineChoices } from '@/components/machines/policy/MachineChoiceRows';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { t } from '@/text';

import { ActionApprovalLooseningNotice } from './ActionApprovalLooseningNotice';
import { ActionScopedApprovalRow, type ActionScopedApprovalMode } from './ActionScopedApprovalRow';
import { resolveActionSettingsTargetControlState } from './resolveActionSettingsControlState';
import { useActionPolicyWriter } from './useActionPolicyWriter';

/** Agents are the audience a per-Machine preference is offered for (Plan 40 §6.1). */
const AUDIENCE = 'agent' as const;

/**
 * "On specific machines": the agent preference of one Action on chosen Machines. It is mounted only
 * for Actions whose spec declares Machine approval scope, so only those pages read the Machine
 * inventory. Rows exist for Machines with a stored preference plus those added in this visit; every
 * write is one exact `(Action, Machine, audience)` key through `actions.policy.set`.
 */
export const ActionMachineApprovalSection = React.memo(function ActionMachineApprovalSection(props: Readonly<{
    actionId: ActionId;
    settings: ActionsSettingsV1;
    disabled: boolean;
}>) {
    const { actionId, settings } = props;
    const prefix = `settings-actions:action:${actionId}:machines`;
    const writePolicy = useActionPolicyWriter();
    const [added, setAdded] = React.useState<readonly string[]>([]);
    const [removing, setRemoving] = React.useState<string | null>(null);

    const machineIds = React.useMemo(() => {
        const stored = (settings.scopedApprovalPreferences ?? [])
            .filter(row => row.actionId === actionId && row.scope.kind === 'machine')
            .map(row => (row.scope as Extract<ActionApprovalScopeV1, { kind: 'machine' }>).machineId);
        return [...new Set([...stored, ...added])];
    }, [actionId, added, settings.scopedApprovalPreferences]);
    const choices = useMachineChoices(machineIds, prefix);
    const rows = React.useMemo(() => choices.rows.map((choice) => {
        const scope = { kind: 'machine', machineId: choice.machineId } as const;
        const state = resolveActionSettingsTargetControlState({ settings, scope, actionId, targetId: AUDIENCE });
        const approvalWaivable = state.kind === 'approval' && state.approvalWaivable;
        const value: ActionScopedApprovalMode = state.kind === 'approval' && (state.value === 'ask_first' || (state.value === 'allowed' && approvalWaivable))
            ? state.value : 'default';
        // A Machine the inventory no longer lists keeps only an explicit removal.
        return { choice, scope, value, approvalWaivable,
            // An inherited Allowed is warned about once, by the setting above; a row warns for its own Allowed.
            notice: state.kind === 'approval' && value === 'allowed' ? state.approvalLooseningNotice : undefined };
    }), [actionId, choices.rows, settings]);

    const handleChange = React.useCallback((scope: ActionApprovalScopeV1, mode: ActionScopedApprovalMode) => {
        void writePolicy({ actionId, audience: AUDIENCE, scope, mode });
    }, [actionId, writePolicy]);
    const handleRemove = React.useCallback((machineId: string) => {
        setRemoving(machineId);
        void writePolicy({ actionId, change: { kind: 'scoped_approval_remove', scope: { kind: 'machine', machineId } } })
            .finally(() => setRemoving(null));
        setAdded(current => current.filter(id => id !== machineId));
    }, [actionId, writePolicy]);
    const handleAdd = React.useCallback((machineId: string) => {
        setAdded(current => (current.includes(machineId) ? current : [...current, machineId]));
    }, []);

    return (
        <ItemGroup title={t('settingsActions.scopedMachines.title')} description={t('settingsActions.scopedMachines.description')}>
            {rows.map(row => (row.notice ? (
                <ActionApprovalLooseningNotice
                    key={`${row.choice.machineId}:loosening`}
                    testID={`${prefix}:loosening:${row.choice.machineId}`}
                    notice={row.notice}
                    description={t('settingsActions.scopedMachines.looseningBody', { machine: row.choice.name ?? row.choice.machineId })}
                    disabled={props.disabled}
                />
            ) : null))}
            {rows.map(row => (row.choice.removed ? (
                <MachineChoiceRemovableRow
                    key={row.choice.machineId}
                    testID={`${prefix}:machine:${row.choice.machineId}`}
                    row={row.choice}
                    removing={removing === row.choice.machineId}
                    disabled={props.disabled}
                    onRemove={handleRemove}
                />
            ) : (
                <ActionScopedApprovalRow
                    key={row.choice.machineId}
                    testIDPrefix={`${prefix}:machine:${row.choice.machineId}`}
                    title={row.choice.name ?? row.choice.machineId}
                    icon={<MachineChoiceIcon />}
                    value={row.value}
                    approvalWaivable={row.approvalWaivable}
                    disabled={props.disabled}
                    onChange={(mode) => handleChange(row.scope, mode)}
                />
            )))}
            <MachineChoiceAddRow
                testIDPrefix={prefix}
                note={t('settingsActions.scopedMachines.othersFollow')}
                addItems={choices.addItems}
                emptyLabel={t('settingsActions.scopedMachines.noMachinesToAdd')}
                disabled={props.disabled}
                onAdd={handleAdd}
            />
        </ItemGroup>
    );
});
