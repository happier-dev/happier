import { readKeptAccountsStateV1 } from '@happier-dev/protocol/workflows/armedWorkflowCopyV1';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { Modal } from '@/modal';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getStorage } from '@/sync/domains/state/storage';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createMachinePresetCollectionClient } from '@/sync/ops/machines/machinePresetCollectionClient';
import { doesPresetArmHoldCloudKeyV1, type ChangedCloudKeyV1 } from '@/sync/ops/machines/managedMachinePresetCustody';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

import { listWorkflowTriggerSets, updateWorkflowTrigger } from './workflowTriggerActions';

const renewing = new Set<string>();
/** The AI accounts a kept copy was last renewed for, so one that still reads as older isn't saved over and over. */
const renewedFor = new Map<string, string>();

/** This person's AI accounts as their Home last named them; `null` until it has. */
function readOwnAccounts(scope: ServerAccountScope) {
    const { profile, profileScope } = getStorage().getState();
    return profile.id === scope.accountId && areServerAccountScopesEqual(profileScope, scope) ? profile.connectedAccountsV4 : null;
}

/** This person's Off and Ask choices as their Home last named them; `null` until it has. */
function readOwnActionChoices(scope: ServerAccountScope) {
    const { settings, settingsScope } = getStorage().getState();
    return areServerAccountScopesEqual(settingsScope, scope) ? settings.actionsSettingsV1 : null;
}

/** Saves a trigger as it is, so its sealed start holds what this device opens now. Nobody is asked and nobody gets more. */
async function renewTrigger(set: WorkflowTriggerSetV1, accountLifetime: ServerAccountScopeLifetime): Promise<void> {
    await updateWorkflowTrigger({ automationId: set.automationId, expectedRevision: set.revision,
        ...(set.arming ? { armingCustody: set.arming.kind, patch: {} } : { patch: { enabled: set.enabled } }) },
    { accountLifetime, confirmed: true, renewal: true });
}

/**
 * Renews the triggers whose sealed start holds an older version of their Workflow, or of an AI account beside it, than
 * this person has now. One that can't be renewed keeps the older one, which its trigger says, and the next read tries again.
 */
export async function renewOutdatedTriggers(sets: readonly WorkflowTriggerSetV1[], accountLifetime: ServerAccountScopeLifetime): Promise<void> {
    const accounts = readOwnAccounts(accountLifetime.scope);
    await Promise.all(sets.map(async set => {
        const key = `${accountLifetime.scope.serverId}:${set.automationId}`;
        const kept = accounts ? readKeptAccountsStateV1(set, accounts) : null;
        const now = kept === 'outdated' ? readAccountVersions(accounts ?? []) : null;
        const outdated = set.armedWorkflowOutdated ? set.arming !== undefined || kept === 'current' || kept === 'outdated'
            : now !== null && renewedFor.get(key) !== now;
        if (!set.enabled || !outdated || renewing.has(key)) return;
        renewing.add(key);
        await renewTrigger(set, accountLifetime).then(() => { if (now !== null) renewedFor.set(key, now); })
            .catch(() => undefined).finally(() => { renewing.delete(key); });
    }));
}

const readAccountVersions = (accounts: NonNullable<ReturnType<typeof readOwnAccounts>>) =>
    JSON.stringify(accounts.map(({ ref, credentialRevision }) => [ref.service.pluginId, ref.service.localId, ref.accountId, credentialRevision]));

/**
 * A sealed start runs with what it was saved with. When an AI account that another person's computer keeps gets a new
 * token, is disconnected or signed in to again, or the person changes which Actions run or ask, on any device, the
 * triggers that hold something older are saved again as they are.
 */
export function observeAccountsKeptElsewhere({ scope, isCurrent }: ServerAccountScopeLifetime): () => void {
    let seen: ReturnType<typeof readOwnAccounts> = null;
    let versions = '';
    let choices: ReturnType<typeof readOwnActionChoices> = null;
    let running = false;
    let stopped = false;
    const changedAccounts = () => {
        const accounts = readOwnAccounts(scope);
        if (!accounts || accounts === seen
            || !Object.values(getStorage().getState().machines).some(machine => (machine.access?.custodian.accountId ?? scope.accountId) !== scope.accountId)) return false;
        seen = accounts;
        const now = readAccountVersions(accounts);
        if (now === versions) return false;
        versions = now;
        return true;
    };
    const check = () => {
        if (stopped || running) return;
        const chosen = readOwnActionChoices(scope);
        // The first ones count too: they may have changed from the command line while no App was open.
        const chose = chosen !== null && chosen !== choices;
        choices = chosen ?? choices;
        if (!changedAccounts() && !chose) return;
        running = true;
        void renewTriggersAfterWorkflowSave(scope).catch(() => undefined).finally(() => { running = false; if (isCurrent()) check(); });
    };
    const unsubscribe = getStorage().subscribe(check, { profileScope: true, profile: ['connectedAccountsV4'], machines: true,
        settingsScope: true, settings: ['actionsSettingsV1'] });
    check();
    return () => { stopped = true; unsubscribe(); };
}

/** Reading the triggers finds the ones that hold something older, also a Workflow inside another one. */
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
