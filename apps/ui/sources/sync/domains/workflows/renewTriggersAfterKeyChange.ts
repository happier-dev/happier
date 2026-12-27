import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { createKeptSavedSecretVersionSourceV1, createWorkflowTriggerRenewalRequestV1, readHeldStartRenewalV1, readKeptAccountsStateV1, readKeptSavedSecretRevisionV1 } from '@happier-dev/protocol/workflows/armedWorkflowCopyV1';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { Modal } from '@/modal';
import { readForeignRunLaunchProfile } from '@/sync/api/account/prepareForeignWorkflowLaunch';
import { readSavedSecretCatalogMetadataInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getStorage } from '@/sync/domains/state/storage';
import { observeProfileCatalog } from '@/sync/engine/settings/profileCatalogEngine';
import { captureLazyActionAccountContext, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { readOwnAgentVersionSourceInContext } from '@/sync/ops/connectedAccounts/lendConnectedAccounts';
import { createMachinePresetCollectionClient } from '@/sync/ops/machines/machinePresetCollectionClient';
import { doesPresetArmHoldCloudKeyV1, type ChangedCloudKeyV1 } from '@/sync/ops/machines/managedMachinePresetCustody';
import { getAcpCatalogSnapshot, subscribeAcpCatalogSnapshotForKey } from '@/sync/store/settings/acpCatalogSnapshot';
import { getProfileCatalogSnapshot, subscribeProfileCatalogSnapshots } from '@/sync/store/settings/profileCatalogSnapshot';
import { getSavedSecretCatalogSnapshot, subscribeSavedSecretCatalogSnapshots } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

import { listWorkflowTriggerSets, updateWorkflowTrigger } from './workflowTriggerActions';

export type FailedTriggerRenewal = Readonly<{ set: WorkflowTriggerSetV1; error: unknown }>;

/** Each running renewal settles with what stopped it, or `null`. */
const renewing = new Map<string, Promise<FailedTriggerRenewal | null>>();
/** The AI accounts and own Agents a kept copy was last renewed for, so one that still reads as older isn't saved over and over. */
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
    await updateWorkflowTrigger(createWorkflowTriggerRenewalRequestV1(set), { accountLifetime, confirmed: true, renewal: true });
}

/**
 * Renews the triggers whose sealed start holds an older version of their Workflow, or of an AI account or own Agent beside
 * it, than this person has now, and those whose computer lost the sign-in while access was Restricted. One that can't be
 * renewed keeps the older one, which its trigger says, and the next read tries again. Returns those.
 */
export async function renewOutdatedTriggers(sets: readonly WorkflowTriggerSetV1[], accountLifetime: ServerAccountScopeLifetime): Promise<readonly FailedTriggerRenewal[]> {
    const accounts = readOwnAccounts(accountLifetime.scope);
    const [own, presets] = await Promise.all([
        readOwnAgentsKept(sets, accountLifetime.scope).catch(() => null),
        readPresetsKept(sets, accountLifetime.scope).catch(() => null),
    ]);
    const outcomes = await Promise.all(sets.map(async set => {
        const key = `${accountLifetime.scope.serverId}:${set.automationId}`;
        const kept = accounts ? readKeptAccountsStateV1(set, accounts, own) : null;
        const presetChanges = set.context?.armedWorkflow?.launchPresets?.flatMap(({ profileId, version, secrets }) => {
            const current = presets?.versions.get(profileId);
            const changedSecrets = secrets.flatMap(({ ref, revision }) => {
                if (!presets?.secretRevisions) return [];
                const next = readKeptSavedSecretRevisionV1(presets.secretRevisions, ref);
                return next === revision ? [] : [[ref, next]];
            });
            return (current !== undefined && current !== version) || changedSecrets.length ? [[profileId, current, changedSecrets]] : [];
        }) ?? [];
        const now = kept === 'outdated' || presetChanges.length ? JSON.stringify([readAccountVersions(accounts ?? []),
            own && [own.definitions.map(readAgentVersion), [...own.secretRevisions]], presetChanges]) : null;
        const held = readHeldStartRenewalV1(set);
        const outdated = held !== null ? held === 'again' : set.armedWorkflowOutdated ? set.arming !== undefined || kept === 'current' || kept === 'outdated'
            : now !== null && renewedFor.get(key) !== now;
        if (!set.enabled || !outdated) return null;
        const renewal = renewing.get(key) ?? renewTrigger(set, accountLifetime).then(() => { if (now !== null) renewedFor.set(key, now); return null; })
            .catch((error: unknown) => ({ set, error })).finally(() => { renewing.delete(key); });
        renewing.set(key, renewal);
        return await renewal;
    }));
    return outcomes.filter(outcome => outcome !== null);
}

/** Ask the same scoped Preset reader as Save. An unreadable row is distinct from a deletion. */
async function readPresetsKept(sets: readonly WorkflowTriggerSetV1[], scope: ServerAccountScope) {
    const held = sets.flatMap(set => set.enabled ? set.context?.armedWorkflow?.launchPresets ?? [] : []);
    if (!held.length) return null;
    const account = await captureLazyActionAccountContext(scope.serverId);
    try {
        if (account.accountId !== scope.accountId) return null;
        const [rows, secrets] = await Promise.all([
            Promise.all([...new Set(held.map(({ profileId }) => profileId))].map(async id => [id, await readForeignRunLaunchProfile(account, id)] as const)),
            held.some(({ secrets }) => secrets.length) ? readSavedSecretCatalogMetadataInContext(account) : null,
        ]);
        const versions = new Map<string, string | null>();
        for (const [id, row] of rows) {
            if (row.version !== null || row.missing) versions.set(id, row.version);
        }
        const secretRevisions = secrets?.ok ? createKeptSavedSecretVersionSourceV1(secrets.resources) : null;
        return { versions, secretRevisions };
    } finally { account.dispose(); }
}

/** This person's own Agents and saved keys, read only when a schedule on another person's computer holds one. */
async function readOwnAgentsKept(sets: readonly WorkflowTriggerSetV1[], scope: ServerAccountScope) {
    if (!sets.some(set => set.context?.armedWorkflow?.ownAgents?.length && readKeptAccountsStateV1(set, []) !== null)) return null;
    const account = await captureLazyActionAccountContext(scope.serverId);
    try { return account.accountId === scope.accountId ? await readOwnAgentVersionSourceInContext(account) : null; }
    finally { account.dispose(); }
}

const isOthersComputer = (machine: ReturnType<ReturnType<typeof getStorage>['getState']>['machines'][string], scope: ServerAccountScope) =>
    (machine.access?.custodian.accountId ?? scope.accountId) !== scope.accountId;
const usesOthersComputer = (scope: ServerAccountScope) =>
    Object.values(getStorage().getState().machines).some(machine => isOthersComputer(machine, scope));

const readAgentVersion = ({ id, updatedAt }: Readonly<{ id: string; updatedAt: number }>) => [id, updatedAt];

/** Whether what this device shows of a list changed since the last look. Seeing it for the first time is no change. */
function createChangeCheck<T>(read: () => readonly T[] | null | undefined, version: (entry: T) => unknown) {
    let seen: readonly T[] | null = null;
    let versions: string | null = null;
    return () => {
        const now = read();
        if (!now || now === seen) return false;
        const before = versions;
        seen = now;
        versions = JSON.stringify(now.map(version));
        return before !== null && before !== versions;
    };
}

const readAccountVersions = (accounts: NonNullable<ReturnType<typeof readOwnAccounts>>) =>
    JSON.stringify(accounts.map(({ ref, credentialRevision }) => [ref.service.pluginId, ref.service.localId, ref.accountId, credentialRevision]));

/**
 * A sealed start runs with what it was saved with. When an AI account that another person's computer keeps gets a new
 * token, is disconnected or signed in to again, one of the person's own Agents or its saved key changes, or the person
 * changes which Actions run or ask, on any device, the triggers that hold something older are saved again as they are.
 */
export function observeAccountsKeptElsewhere({ scope, isCurrent }: ServerAccountScopeLifetime): () => void {
    let seen: ReturnType<typeof readOwnAccounts> = null;
    let versions = '';
    let choices: ReturnType<typeof readOwnActionChoices> = null;
    let running = false;
    let stopped = false;
    const changedAgents = createChangeCheck(() => getAcpCatalogSnapshot(scope)?.data?.definitions, readAgentVersion);
    const changedKeys = createChangeCheck(() => getSavedSecretCatalogSnapshot(scope)?.data, ({ ref, revision }) => [ref, revision]);
    let seenPresets: ReturnType<typeof getProfileCatalogSnapshot> = null;
    // Full access to somebody's computer again: a schedule there may wait for its sign-in. The first look counts too.
    let fullAccess: ReadonlySet<string> = new Set();
    const changedAccess = () => {
        const before = fullAccess;
        fullAccess = new Set(Object.values(getStorage().getState().machines)
            .flatMap(machine => machine.accessClass === 'full' && isOthersComputer(machine, scope) ? [machine.id] : []));
        return [...fullAccess].some(id => !before.has(id));
    };
    const changedAccounts = () => {
        const accounts = readOwnAccounts(scope);
        if (!accounts || accounts === seen || !usesOthersComputer(scope)) return false;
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
        const changedOwn = [changedAgents(), changedKeys()].includes(true) && usesOthersComputer(scope);
        const presetSnapshot = getProfileCatalogSnapshot(scope);
        const changedPresets = presetSnapshot?.catalog.status === 'ready' && !presetSnapshot.stale && presetSnapshot !== seenPresets;
        if (changedPresets) seenPresets = presetSnapshot;
        if (![changedAccounts(), changedAccess()].includes(true) && !chose && !changedOwn && !changedPresets) return;
        running = true;
        void renewTriggersAfterWorkflowSave(scope).catch(() => undefined).finally(() => { running = false; if (isCurrent()) check(); });
    };
    const unsubscribe = getStorage().subscribe(check, { profileScope: true, profile: ['connectedAccountsV4'], machines: true,
        settingsScope: true, settings: ['actionsSettingsV1'] });
    const unsubscribeOwn = [subscribeAcpCatalogSnapshotForKey(scope, check), subscribeSavedSecretCatalogSnapshots(check),
        subscribeProfileCatalogSnapshots(check)];
    let releasePresets: (() => void) | undefined;
    const observePresets = () => {
        if (usesOthersComputer(scope)) releasePresets ??= observeProfileCatalog(scope);
        else { releasePresets?.(); releasePresets = undefined; }
    };
    const unsubscribeMachines = getStorage().subscribe(observePresets, { machines: true });
    observePresets();
    check();
    return () => { stopped = true; for (const release of [unsubscribe, unsubscribeMachines, ...unsubscribeOwn]) release(); releasePresets?.(); };
}

/** Reading the triggers finds the ones that hold something older, also a Workflow inside another one. */
export async function renewTriggersAfterWorkflowSave(scope: ServerAccountScope): Promise<readonly FailedTriggerRenewal[]> {
    const account = await captureLazyActionAccountContext(scope.serverId);
    try {
        // A Plain Account seals no start: its Home reads the saved Workflow itself. Somebody else's computer still needs its sign-in.
        if (account.accountId !== scope.accountId
            || !usesOthersComputer(scope) && (await account.resolveAccountEncryption()).accountMode === 'plain') return [];
        const options = { accountLifetime: account.accountLifetime };
        return await renewOutdatedTriggers(await listWorkflowTriggerSets({ scope: 'account_all' }, { ...options, renewal: true }), account.accountLifetime);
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

/** The Provider connections that use this saved key. */
async function readConnectionsWithKey(account: LazyActionAccountContext, ref: string): Promise<ReadonlySet<string>> {
    const { readProviderCatalogInContext } = await import('@/sync/api/account/apiProviderCatalog');
    const snapshot = await readProviderCatalogInContext(account);
    if (snapshot.status !== 'ready') throw new Error('provider_catalog_unavailable');
    return new Set(Object.entries(snapshot.catalog.secretBindingsByConnectionId).flatMap(([connectionId, { account: slots, byMachineId }]) =>
        [slots ?? {}, ...Object.values(byMachineId ?? {})].some(keys => Object.values(keys).includes(ref)) ? [connectionId] : []));
}

/** `stale` names the workflows whose trigger kept the old key; `unread` says that not every trigger could be looked at. */
async function renewTriggers(scope: ServerAccountScope, changed: ChangedCloudKeyV1): Promise<Readonly<{ stale: string[]; unread: boolean }>> {
    const account = await captureLazyActionAccountContext(scope.serverId);
    try {
        if (account.accountId !== scope.accountId) throw new Error('action_account_scope_changed');
        if ((await account.resolveAccountEncryption()).accountMode === 'plain') return { stale: [], unread: false };
        const options = { accountLifetime: account.accountLifetime };
        // Without the person's Allow no trigger of theirs is held by Happier, and none may be saved that way.
        const heldByHappier = (await account.readRawSettings()).hostedWorkflowCustodyAllowed === true;
        const secretRef = 'savedSecretId' in changed ? formatSharedSavedSecretRefV1(changed.savedSecretId) : null;
        if (!heldByHappier && !secretRef) return { stale: [], unread: false };
        const sets = await listWorkflowTriggerSets({ scope: 'account_all' }, { ...options, renewal: true });
        // Another person's computer keeps the Provider key itself beside the start.
        const keptElsewhere = secretRef === null ? [] : sets.filter(set => set.context?.armedWorkflow?.providerConnections?.length && readKeptAccountsStateV1(set, []) !== null);
        const changedConnections = secretRef !== null && keptElsewhere.length > 0 ? await readConnectionsWithKey(account, secretRef) : new Set<string>();
        const holders = new Map<string, Promise<boolean>>();
        const holdsKey = async (homeId: string, presetId: string) => {
            const result = await createMachinePresetCollectionClient(scope, homeId)
                .read('machines.presets.get', { homeId, id: presetId });
            if (result.kind !== 'succeeded') throw new Error('machine_preset_unavailable');
            return result.value.kind === 'found' && doesPresetArmHoldCloudKeyV1({ account, content: result.value.preset, changed });
        };
        const renew = (set: WorkflowTriggerSetV1) => renewTrigger(set, account.accountLifetime)
            .then(() => null, () => set.name ?? t('workflows.page.untitled'));
        const outcomes = await Promise.allSettled(sets.map(async set => {
            const placement = set.project?.sessionPlacement;
            if (keptElsewhere.includes(set) && set.context?.armedWorkflow?.providerConnections?.some(({ connectionId }) => changedConnections.has(connectionId))) {
                return await renew(set);
            }
            if (!heldByHappier || !set.enabled || set.arming?.kind !== 'hosted' || placement?.kind !== 'preset') return null;
            const { homeId, presetId } = placement;
            const holder = holders.get(presetId) ?? holdsKey(homeId, presetId);
            holders.set(presetId, holder);
            if (!await holder) return null;
            return await renew(set);
        }));
        return {
            stale: outcomes.flatMap(outcome => outcome.status === 'fulfilled' && outcome.value !== null ? [outcome.value] : []),
            unread: outcomes.some(outcome => outcome.status === 'rejected'),
        };
    } finally {
        account.dispose();
    }
}
