import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { Modal } from '@/modal';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createMachinePresetCollectionClient } from '@/sync/ops/machines/machinePresetCollectionClient';
import { doesPresetArmHoldCloudKeyV1, type ChangedCloudKeyV1 } from '@/sync/ops/machines/managedMachinePresetCustody';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

import { listWorkflowTriggerSets, updateWorkflowTrigger } from './workflowTriggerActions';

const renewing = new Set<string>();

/** Saves a trigger as it is, so its sealed start holds what this device opens now. Nobody is asked and nobody gets more. */
async function renewTrigger(set: WorkflowTriggerSetV1, accountLifetime: ServerAccountScopeLifetime): Promise<void> {
    if (!set.arming) return;
    await updateWorkflowTrigger({ automationId: set.automationId, expectedRevision: set.revision,
        armingCustody: set.arming.kind, patch: {} }, { accountLifetime, confirmed: true, renewal: true });
}

/**
 * Renews the triggers whose sealed start holds an older version of their Workflow than this device just opened. One that
 * can't be renewed keeps running the older version, which its trigger says, and the next read tries again.
 */
export async function renewOutdatedTriggers(sets: readonly WorkflowTriggerSetV1[], accountLifetime: ServerAccountScopeLifetime): Promise<void> {
    await Promise.all(sets.map(async set => {
        const key = `${accountLifetime.scope.serverId}:${set.automationId}`;
        if (!set.enabled || !set.arming || !set.armedWorkflowOutdated || renewing.has(key)) return;
        renewing.add(key);
        await renewTrigger(set, accountLifetime).catch(() => undefined).finally(() => { renewing.delete(key); });
    }));
}

/** After a Workflow was saved: reading the triggers finds the ones that start it, also from inside another Workflow. */
export async function renewTriggersAfterWorkflowSave(scope: ServerAccountScope): Promise<void> {
    const account = await captureLazyActionAccountContext(scope.serverId);
    try {
        // A Plain Account seals no start: its Home reads the saved Workflow itself.
        if (account.accountId !== scope.accountId || (await account.resolveAccountEncryption()).accountMode === 'plain') return;
        const options = { accountLifetime: account.accountLifetime };
        await renewOutdatedTriggers(await listWorkflowTriggerSets({ scope: 'account_all' }, { ...options, renewal: true }), account.accountLifetime);
    } finally {
        account.dispose();
    }
}

/**
 * On an encrypted Account a trigger held by Happier keeps its own sealed copy of the cloud key it starts a computer
 * with. After the person changed that key, every trigger that holds it is saved again as it is, through the ordinary
 * trigger save. The person already allowed both, so nothing is asked; only what could not be saved is named.
 */
export async function renewTriggersAfterKeyChange(scope: ServerAccountScope, changed: ChangedCloudKeyV1): Promise<void> {
    const { stale, unread } = await renewTriggers(scope, changed).catch(() => ({ stale: [], unread: true }));
    if (stale.length === 0 && !unread) return;
    void Modal.alert(t('workflows.triggers.custody.refusals.keyChangedTitle'), stale.length > 0
        ? t('workflows.triggers.custody.refusals.keyChanged', { workflows: joinList(stale) })
        : t('workflows.triggers.custody.refusals.keyChangedUnread'));
}

/** `stale` names the workflows whose trigger kept the old key; `unread` says that not every trigger could be looked at. */
async function renewTriggers(scope: ServerAccountScope, changed: ChangedCloudKeyV1): Promise<Readonly<{ stale: string[]; unread: boolean }>> {
    const account = await captureLazyActionAccountContext(scope.serverId);
    try {
        if (account.accountId !== scope.accountId) throw new Error('action_account_scope_changed');
        // Without the person's Allow no trigger of theirs is held by Happier, and none may be saved that way.
        if ((await account.readRawSettings()).hostedWorkflowCustodyAllowed !== true) return { stale: [], unread: false };
        const options = { accountLifetime: account.accountLifetime };
        const sets = await listWorkflowTriggerSets({ scope: 'account_all' }, { ...options, renewal: true });
        const holders = new Map<string, Promise<boolean>>();
        const holdsKey = async (homeId: string, presetId: string) => {
            const result = await createMachinePresetCollectionClient(scope, homeId)
                .read('machines.presets.get', { homeId, id: presetId });
            if (result.kind !== 'succeeded') throw new Error('machine_preset_unavailable');
            return result.value.kind === 'found' && doesPresetArmHoldCloudKeyV1({ account, content: result.value.preset, changed });
        };
        const outcomes = await Promise.allSettled(sets.map(async set => {
            const placement = set.project?.sessionPlacement;
            if (!set.enabled || set.arming?.kind !== 'hosted' || placement?.kind !== 'preset') return null;
            const { homeId, presetId } = placement;
            const holder = holders.get(presetId) ?? holdsKey(homeId, presetId);
            holders.set(presetId, holder);
            if (!await holder) return null;
            return renewTrigger(set, account.accountLifetime)
                .then(() => null, () => set.name ?? t('workflows.page.untitled'));
        }));
        return {
            stale: outcomes.flatMap(outcome => outcome.status === 'fulfilled' && outcome.value !== null ? [outcome.value] : []),
            unread: outcomes.some(outcome => outcome.status === 'rejected'),
        };
    } finally {
        account.dispose();
    }
}
