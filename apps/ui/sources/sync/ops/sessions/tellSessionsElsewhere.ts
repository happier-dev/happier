import { APPROVAL_PROFILE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { projectSessionApprovalProfilePolicyV1 } from '@happier-dev/protocol/actions/approvalProfileActionRowV1';
import { parseApprovalProfileIdV1 } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { projectStoredAccountAutomaticUsageLimitWaitV1 } from '@happier-dev/protocol/teams/managedDefaults';
import { projectRequesterActionChoicesV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import type { SessionPersonChoicesV1 } from '@happier-dev/protocol/sessions/control/sessionPersonChoicesV1';
import { resolvePermissionIntentFromSessionMetadata } from '@happier-dev/agents';

import { resolveServerScopedMachine, subscribeServerScopedMachineTargets } from '@/sync/domains/machines/resolveServerScopedMachine';
import { serverAccountScopeKeySuffix, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getActiveServerId } from '@/sync/domains/server/serverProfiles';
import { isMachineStartedByWaitingInput } from '@/sync/domains/session/input/pendingActivationWakeDecision';
import { readSessionOwnerMetadataView, SESSION_OWNER_METADATA_PROJECTION } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { resolveExecutorActionsSettingsV1 } from '@/sync/domains/settings/actionsSettings';
import { areAccountSettingsJsonValuesEqual } from '@/sync/domains/settings/accountSettingsStructuralEquality';
import { settingsParse } from '@/sync/domains/settings/settings';
import { loadAccountSettings } from '@/sync/domains/state/accountSettingsPersistence';
import { getStorage } from '@/sync/domains/state/storage';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { readRetainedAccountSettingsRawSnapshot } from '@/sync/engine/settings/accountSettingsRawSnapshot';
import { readBoundApprovalProfile } from '@/sync/engine/settings/approvalProfileCatalog';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { captureLazyActionAccountContext, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { sessionRpcWithServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc';

/** The Off and Ask choices this device last brought to each computer. */
const broughtChoices = new Map<string, string>();
/** The Sessions this device is telling now, or as soon as they run. */
const telling = new Map<string, (lifetime: ServerAccountScopeLifetime, publication: SavedChoicePublication) => void>();

function readSessionChoiceTarget(scope: ServerAccountScope, sessionId: string) {
    const state = getStorage().getState();
    const session = selectHomeQualifiedSession(state, sessionId, scope.serverId, getActiveServerId());
    if (!session) return undefined;
    if (!isSessionAccessOwner(session.access, session.accessLevel)) return null;
    const metadata = readSessionOwnerMetadataView(session);
    const machineId = metadata?.machineId;
    if (!machineId) return undefined;
    const machine = resolveServerScopedMachine(state, scope.serverId, machineId);
    if (!machine?.access) return { missingMachineId: machineId } as const;
    if (!isMachineStartedByWaitingInput(machine)) return session.active ? null : undefined;
    const guest = machine.access.custodian.accountId !== scope.accountId;
    const ownerMetadata = session[SESSION_OWNER_METADATA_PROJECTION]?.ownerMetadata;
    return { machineId, guest, active: session.active, encrypted: session.encryptionMode === 'e2ee',
        mode: resolvePermissionIntentFromSessionMetadata(metadata), approvalProfileId: metadata?.approvalProfileId,
        scopedInstallation: ownerMetadata?.sessionId === sessionId ? ownerMetadata.scopedInstallation : undefined };
}

/** An own encrypted Session on a computer that can't read this person's record and Settings. */
export function readSessionElsewhere(scope: ServerAccountScope, sessionId: string) {
    const target = readSessionChoiceTarget(scope, sessionId);
    return target && 'encrypted' in target && target.encrypted ? target : null;
}

export function readRunningElsewhere(scope: ServerAccountScope, sessionId: string) {
    const session = readSessionElsewhere(scope, sessionId);
    return session?.active ? session : null;
}

function readRunningChoiceTarget(scope: ServerAccountScope, sessionId: string) {
    const target = readSessionChoiceTarget(scope, sessionId);
    return target && 'active' in target && target.active && (target.encrypted || target.guest) ? target : null;
}

export function readScopedRunningSessionInstallation(scope: ServerAccountScope, sessionId: string, machineId: string) {
    const running = readRunningElsewhere(scope, sessionId);
    const installation = running?.machineId === machineId && running.scopedInstallation?.machineId === machineId
        ? running.scopedInstallation : null;
    // A Session started before its record named both keys has nothing to check the computer's X-Wing key against.
    const installationXWingKeyFingerprint = installation?.installationXWingKeyFingerprint;
    return installation && installationXWingKeyFingerprint ? { ...installation, installationXWingKeyFingerprint } : null;
}

function projectSavedChoices(raw: unknown, version: number | null) {
    const settings = settingsParse(raw);
    return { version, actionChoices: projectRequesterActionChoicesV1(resolveExecutorActionsSettingsV1(settings), version ?? 0),
        automaticUsageLimitWait: projectStoredAccountAutomaticUsageLimitWaitV1(raw) };
}

/** As the Home saved them: a change that isn't saved yet doesn't count. */
async function readSavedChoices({ scope }: ServerAccountScopeLifetime) {
    const account = await captureLazyActionAccountContext(scope.serverId);
    try {
        if (account.accountId !== scope.accountId) return null;
        const { raw, version } = await account.readRawSettingsSnapshot();
        return { ...projectSavedChoices(raw, version), version };
    } finally { account.dispose(); }
}

async function sendChoices(lifetime: ServerAccountScopeLifetime, payload: SessionPersonChoicesV1, signal?: AbortSignal): Promise<boolean> {
    if (!lifetime.isCurrent()) return false;
    const answer = await sessionRpcWithServerAccountScope<{ ok?: unknown } | null, SessionPersonChoicesV1>({
        sessionId: payload.sessionId, scope: lifetime.scope, method: SESSION_RPC_METHODS.SESSION_PERSON_CHOICES_FOLLOW_V1,
        payload, signal });
    return lifetime.isCurrent() && answer?.ok === true;
}

async function tellApprovalProfile(account: LazyActionAccountContext, sessionId: string, id: string | null,
    isSelected: () => boolean, signal?: AbortSignal): Promise<boolean> {
    const bound = id === null ? null : await readBoundApprovalProfile(account, id, signal);
    if (bound && !bound.profile) return false;
    // The Session there learns Ask me from the id, the rules from the profile under it.
    const approvalProfile = bound?.profile && id !== null ? projectSessionApprovalProfilePolicyV1({ ...bound.profile, id }) : null;
    return isSelected() && await sendChoices(account.accountLifetime, { v: 1, sessionId, approvalProfile }, signal);
}

/** Wait for the scoped runner to take the row before saving the running Session's choice. */
export async function tellSessionApprovalProfileElsewhere(account: LazyActionAccountContext, sessionId: string, id: string | null,
    signal?: AbortSignal): Promise<boolean> {
    const running = () => readRunningElsewhere(account.accountLifetime.scope, sessionId) !== null;
    if (!running()) return false;
    return await tellApprovalProfile(account, sessionId, id, running, signal).catch(() => false);
}

type SavedChoicePublication = Readonly<{
    settings?: NonNullable<Awaited<ReturnType<typeof readSavedChoices>>>;
    bringMode: boolean;
    bringActions: boolean;
    bringQuotaWait: boolean;
}>;

const allChoices: SavedChoicePublication = { bringMode: true, bringActions: true, bringQuotaWait: true };
const modeOnly: SavedChoicePublication = { bringMode: true, bringActions: false, bringQuotaWait: false };

async function tell(lifetime: ServerAccountScopeLifetime, sessionId: string,
    { machineId, mode, guest, encrypted }: NonNullable<ReturnType<typeof readRunningChoiceTarget>>, publication: SavedChoicePublication) {
    const bringActions = encrypted && publication.bringActions;
    const bringQuotaWait = guest && publication.bringQuotaWait;
    const settings = bringActions || bringQuotaWait ? publication.settings ?? await readSavedChoices(lifetime).catch(() => null) : null;
    const choices = bringActions ? settings?.actionChoices : undefined;
    const automaticUsageLimitWait = bringQuotaWait ? settings?.automaticUsageLimitWait : undefined;
    const computer = `${serverAccountScopeKeySuffix(lifetime.scope)}:${machineId}`;
    const saved = choices && JSON.stringify(choices.settings);
    const payload: SessionPersonChoicesV1 = { v: 1, sessionId,
        ...(mode && encrypted && publication.bringMode ? { permissionMode: { mode: mode.intent, updatedAt: mode.updatedAt } } : {}),
        ...(choices && broughtChoices.get(computer) !== saved ? { actionChoices: choices } : {}),
        ...(automaticUsageLimitWait === undefined ? {} : { automaticUsageLimitWait }) };
    if (!payload.permissionMode && !payload.actionChoices && automaticUsageLimitWait === undefined) return;
    const brought = await sendChoices(lifetime, payload);
    if (saved && payload.actionChoices && brought) broughtChoices.set(computer, saved);
}

async function tellSavedApprovalProfile(lifetime: ServerAccountScopeLifetime, sessionId: string, id: string) {
    if (!lifetime.isCurrent()) return;
    const account = await captureLazyActionAccountContext(lifetime.scope.serverId);
    try {
        if (account.accountId !== lifetime.scope.accountId) return;
        await tellApprovalProfile(account, sessionId, id, () => lifetime.isCurrent()
            && readRunningElsewhere(lifetime.scope, sessionId)?.approvalProfileId === id);
    } finally { account.dispose(); }
}

/**
 * Another person's computer can't read this person's saved permission mode, nor which Actions they switched off or want
 * to be asked about. This device tells their Session there, or does it once the Session runs. When that computer
 * can't be reached, the person's next message there tries again.
 */
export function tellSessionElsewhere(lifetime: ServerAccountScopeLifetime, sessionId: string,
    publication: SavedChoicePublication | 'permissionMode' = allChoices): void {
    if (!lifetime.isCurrent()) return;
    const choices = publication === 'permissionMode' ? modeOnly : publication;
    const key = `${serverAccountScopeKeySuffix(lifetime.scope)}:${sessionId}`;
    const already = telling.get(key);
    if (already) { already(lifetime, choices); return; }
    let pending: { lifetime: ServerAccountScopeLifetime; publication: SavedChoicePublication } | undefined;
    let busy = false;
    let retire: ReturnType<ServerAccountScopeLifetime['onRetire']> | undefined;
    let watchedMachineId: string | undefined;
    let stopMachine: (() => void) | undefined;
    const check = () => {
        if (busy || !pending) return;
        const { lifetime: current, publication } = pending;
        const target = readSessionChoiceTarget(current.scope, sessionId);
        if (target === null) { end(); return; }
        if (!target) return;
        if (target.missingMachineId !== undefined) {
            if (watchedMachineId !== target.missingMachineId) {
                stopMachine?.();
                watchedMachineId = target.missingMachineId;
                stopMachine = subscribeServerScopedMachineTargets(getStorage().getState,
                    [{ serverId: current.scope.serverId, machineId: watchedMachineId }], check);
            }
            return;
        }
        if (!target.encrypted && !(target.guest && publication.bringQuotaWait)) { end(); return; }
        if (!target.active) return;
        busy = true;
        pending = undefined;
        void tell(current, sessionId, target, publication).catch(() => undefined).then(() => {
            busy = false;
            if (pending) check();
            else end();
        });
    };
    const unsubscribe = getStorage().subscribe(check, { sessions: [sessionId] });
    const end = () => {
        if (telling.get(key) !== enqueue) return;
        pending = undefined;
        unsubscribe();
        stopMachine?.();
        retire?.dispose();
        telling.delete(key);
    };
    const enqueue = (next: ServerAccountScopeLifetime, choices: SavedChoicePublication) => {
        const waiting = pending?.publication;
        pending = { lifetime: next, publication: waiting ? {
            settings: choices.bringActions || choices.bringQuotaWait ? choices.settings : waiting.settings,
            bringMode: choices.bringMode || waiting.bringMode,
            bringActions: choices.bringActions || waiting.bringActions,
            bringQuotaWait: choices.bringQuotaWait || waiting.bringQuotaWait,
        } : choices };
        check();
    };
    telling.set(key, enqueue);
    retire = lifetime.onRetire(end);
    if (telling.get(key) === enqueue) enqueue(lifetime, choices);
}

/** After Home saves a choice, Actions follow once per computer and quota wait follows each scoped guest Session. */
export function observeActionChoicesElsewhere(lifetime: ServerAccountScopeLifetime): () => void {
    const { scope } = lifetime;
    const accepted = loadAccountSettings(scope, { accepted: true });
    const raw = readRetainedAccountSettingsRawSnapshot(scope);
    let lastSaved = projectSavedChoices(raw && raw.version === accepted.version ? raw.raw : accepted.settings, accepted.version);
    const stopSettings = getStorage().subscribe(() => {
        const runningSessions = Object.keys(getStorage().getState().sessions).flatMap(sessionId => {
            const running = readRunningChoiceTarget(scope, sessionId);
            return running ? [{ sessionId, ...running }] : [];
        });
        if (!runningSessions.length) return;
        void readSavedChoices(lifetime).then(settings => {
            if (!settings || !lifetime.isCurrent() || (lastSaved.version !== null && settings.version <= lastSaved.version)) return;
            const actionsChanged = !areAccountSettingsJsonValuesEqual(settings.actionChoices.settings, lastSaved.actionChoices.settings);
            const quotaWaitChanged = settings.automaticUsageLimitWait !== lastSaved.automaticUsageLimitWait;
            lastSaved = settings;
            const computers = new Set<string>();
            for (const { sessionId, machineId, guest, encrypted } of runningSessions) {
                const bringActions = encrypted && actionsChanged && !computers.has(machineId);
                const bringQuotaWait = guest && quotaWaitChanged;
                if (bringActions) computers.add(machineId);
                if (bringActions || bringQuotaWait) tellSessionElsewhere(lifetime, sessionId, { settings, bringMode: bringActions, bringActions, bringQuotaWait });
            }
        }).catch(() => undefined);
    }, { settingsVersion: true });
    const stopEdits = subscribeHomeAccountChange(event => {
        for (const sessionId of Object.keys(getStorage().getState().sessions)) {
            const id = readRunningElsewhere(scope, sessionId)?.approvalProfileId;
            const savedId = parseApprovalProfileIdV1(id).profileId;
            if (id && savedId && (!event.entityIds || event.entityIds.includes(savedId))) {
                void tellSavedApprovalProfile(lifetime, sessionId, id).catch(() => undefined);
            }
        }
    }, { serverIds: [scope.serverId], artifactKinds: [APPROVAL_PROFILE_ARTIFACT_KIND_V1] });
    return () => { stopSettings(); stopEdits(); };
}
