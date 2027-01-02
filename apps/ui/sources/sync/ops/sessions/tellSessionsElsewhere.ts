import { APPROVAL_PROFILE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { projectSessionApprovalProfilePolicyV1 } from '@happier-dev/protocol/actions/approvalProfileActionRowV1';
import { parseApprovalProfileIdV1 } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import {
    MACHINE_RPC_UNREACHABLE_ERROR_CODE, RpcError, RPC_ERROR_CODES, readRpcErrorCode, readRpcMachineOfflineRefusal,
} from '@happier-dev/protocol/rpcErrors';
import { isRpcRequestOutcomeUnknown } from '@happier-dev/sync-client';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { projectStoredAccountAutomaticUsageLimitWaitV1 } from '@happier-dev/protocol/teams/managedDefaults';
import { projectRequesterActionChoicesV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import type { SessionPersonChoicesV1 } from '@happier-dev/protocol/sessions/control/sessionPersonChoicesV1';
import { resolvePermissionIntentFromSessionMetadata } from '@happier-dev/agents';

import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { subscribeMachineRequestRecovery } from '@/sync/domains/machines/reachability/machineReachability';
import { resolveServerScopedMachine, subscribeServerScopedMachineTargets } from '@/sync/domains/machines/resolveServerScopedMachine';
import { serverAccountScopeKeySuffix, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent, getActiveServerId } from '@/sync/domains/server/serverProfiles';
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
import { readServerUnreachableFetchCode, SERVER_UNREACHABLE_ERROR_CODE } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { subscribeHomeAccountChange, subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { captureLazyActionAccountContext, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { sessionRpcWithServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc';

/** The Off and Ask choices this device last brought to each computer. */
const broughtChoices = new Map<string, string>();
/** The Sessions this device is telling now, or as soon as they run. */
const telling = new Map<string, (publication: SavedChoicePublication, fromMessage: boolean) => void>();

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
async function readSavedChoices({ scope }: ServerAccountScopeLifetime, signal?: AbortSignal) {
    const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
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
    const approvalProfile = id === null ? null : await readApprovalProfilePolicy(account, id, signal);
    if (approvalProfile === undefined) return false;
    return isSelected() && await sendChoices(account.accountLifetime, { v: 1, sessionId, approvalProfile }, signal);
}

async function readApprovalProfilePolicy(account: LazyActionAccountContext, id: string, signal?: AbortSignal) {
    const bound = await readBoundApprovalProfile(account, id, signal);
    // The Session there learns Ask me from the id, the rules from the profile under it.
    return bound.profile ? projectSessionApprovalProfilePolicyV1({ ...bound.profile, id }) : undefined;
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
    approvalProfileId?: string;
}>;

const allChoices: SavedChoicePublication = { bringMode: true, bringActions: true, bringQuotaWait: true };
const modeOnly: SavedChoicePublication = { bringMode: true, bringActions: false, bringQuotaWait: false };

function mergePublications(older: SavedChoicePublication, newer: SavedChoicePublication): SavedChoicePublication {
    return {
        settings: newer.bringActions || newer.bringQuotaWait ? newer.settings : older.settings,
        bringMode: older.bringMode || newer.bringMode,
        bringActions: older.bringActions || newer.bringActions,
        bringQuotaWait: older.bringQuotaWait || newer.bringQuotaWait,
        approvalProfileId: newer.approvalProfileId ?? older.approvalProfileId,
    };
}

function isUnreachable(error: unknown): boolean {
    if (isRpcRequestOutcomeUnknown(error)) return false;
    const code = readRpcErrorCode(error);
    return code === MACHINE_RPC_UNREACHABLE_ERROR_CODE || code === RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE
        || code === 'transport_unavailable' || code === SERVER_UNREACHABLE_ERROR_CODE
        || readServerUnreachableFetchCode(error) !== null || readRpcMachineOfflineRefusal(error) !== null
        || (error instanceof RpcError && error.failureCause?.errorCode === 'session_runner_unavailable');
}

async function tell(lifetime: ServerAccountScopeLifetime, sessionId: string,
    target: NonNullable<ReturnType<typeof readRunningChoiceTarget>>, publication: SavedChoicePublication,
    hasNewerChoice: () => boolean, signal: AbortSignal): Promise<'settled' | 'superseded'> {
    const { machineId, mode, guest, encrypted, approvalProfileId } = target;
    const bringActions = encrypted && publication.bringActions;
    const bringQuotaWait = guest && publication.bringQuotaWait;
    const settings = bringActions || bringQuotaWait ? publication.settings ?? await readSavedChoices(lifetime, signal).catch(error => {
        if (isUnreachable(error)) throw error;
        return null;
    }) : null;
    const choices = bringActions ? settings?.actionChoices : undefined;
    const automaticUsageLimitWait = bringQuotaWait ? settings?.automaticUsageLimitWait : undefined;
    let approvalProfile: SessionPersonChoicesV1['approvalProfile'];
    if (encrypted && approvalProfileId && approvalProfileId === publication.approvalProfileId) {
        const { scope } = lifetime;
        const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
        try {
            if (account.accountId === scope.accountId) approvalProfile = await readApprovalProfilePolicy(account, approvalProfileId, signal);
        } finally { account.dispose(); }
        if (readRunningElsewhere(scope, sessionId)?.approvalProfileId !== approvalProfileId) approvalProfile = undefined;
    }
    if (hasNewerChoice()) return 'superseded';
    const computer = `${serverAccountScopeKeySuffix(lifetime.scope)}:${machineId}`;
    const saved = choices && JSON.stringify(choices.settings);
    const payload: SessionPersonChoicesV1 = { v: 1, sessionId,
        ...(mode && encrypted && publication.bringMode ? { permissionMode: { mode: mode.intent, updatedAt: mode.updatedAt } } : {}),
        ...(choices && broughtChoices.get(computer) !== saved ? { actionChoices: choices } : {}),
        ...(automaticUsageLimitWait === undefined ? {} : { automaticUsageLimitWait }),
        ...(approvalProfile === undefined ? {} : { approvalProfile }) };
    if (!payload.permissionMode && !payload.actionChoices && automaticUsageLimitWait === undefined && approvalProfile === undefined) return 'settled';
    const brought = await sendChoices(lifetime, payload, signal);
    if (saved && payload.actionChoices && brought) broughtChoices.set(computer, saved);
    return 'settled';
}

/** Keep the latest saved choices waiting for the Session or its connection while this Account stays signed in. */
export function tellSessionElsewhere(lifetime: ServerAccountScopeLifetime, sessionId: string,
    publication: SavedChoicePublication | 'permissionMode' = allChoices): void {
    if (!lifetime.isCurrent()) return;
    const { scope } = lifetime;
    const choices = publication === 'permissionMode' ? modeOnly : publication;
    const key = `${serverAccountScopeKeySuffix(scope)}:${sessionId}`;
    const already = telling.get(key);
    if (already) { already(choices, publication === allChoices); return; }

    const controller = new AbortController();
    let pending: SavedChoicePublication | undefined;
    let busy = false;
    let waitingForRecovery = false;
    let wokeDuringAttempt = false;
    let watchedMachineId: string | undefined;
    let stopMachine: (() => void) | undefined;
    let stopHomeRecovery: (() => void) | undefined;
    let recoveryMachineId: string | undefined;
    let stopMachineRecovery: (() => void) | undefined;
    let stopCredentials: (() => void) | undefined;
    let retire: ReturnType<ServerAccountScopeLifetime['onRetire']> | undefined;
    const matchesHome = (serverId: string) => areServerProfileIdentifiersEquivalent(scope.serverId, serverId);
    const recover = () => {
        if (busy) wokeDuringAttempt = true;
        if (waitingForRecovery && pending?.settings) pending = { ...pending, settings: undefined };
        waitingForRecovery = false;
        check();
    };
    const check = () => {
        if (busy || !pending) return;
        if (!lifetime.isCurrent()) { end(); return; }
        const target = readSessionChoiceTarget(scope, sessionId);
        if (target === null) { end(); return; }
        if (!target || waitingForRecovery) return;
        if (target.missingMachineId !== undefined) {
            if (watchedMachineId !== target.missingMachineId) {
                stopMachine?.();
                watchedMachineId = target.missingMachineId;
                stopMachine = subscribeServerScopedMachineTargets(getStorage().getState,
                    [{ serverId: scope.serverId, machineId: watchedMachineId }], check);
            }
            return;
        }
        if (!target.encrypted && !(target.guest && pending.bringQuotaWait)) { end(); return; }
        if (!target.active) return;
        const attempt = pending;
        busy = true;
        wokeDuringAttempt = false;
        pending = undefined;
        stopHomeRecovery ??= subscribeHomeAccountChange(event => {
            if (event.source !== 'connected' || !matchesHome(event.serverId)) return;
            const active = event.socketAccountId === undefined ? getActiveServerAccountScope() : null;
            const accountId = event.socketAccountId ?? (active && matchesHome(active.serverId) ? active.accountId : null);
            if (accountId === scope.accountId) recover();
        }, { reconnect: { readNotCurrent: () => busy || waitingForRecovery } });
        if (recoveryMachineId !== target.machineId) {
            stopMachineRecovery?.();
            recoveryMachineId = target.machineId;
            stopMachineRecovery = subscribeMachineRequestRecovery((connected, machineId) => {
                if (machineId === target.machineId && connected.accountId === scope.accountId && matchesHome(connected.serverId)) recover();
            });
        }
        const finish = (result: 'settled' | 'superseded' | 'unreachable') => {
            busy = false;
            if (controller.signal.aborted) return;
            if (result !== 'settled') pending = pending ? mergePublications(attempt, pending) : attempt;
            if (result === 'unreachable') {
                // A reconnect may have arrived while this attempt was settling.
                waitingForRecovery = !wokeDuringAttempt;
                pending = pending && { ...pending, settings: undefined };
            }
            if (pending) check();
            else end();
        };
        void tell(lifetime, sessionId, target, attempt, () => pending !== undefined, controller.signal).then(finish,
            error => finish(isUnreachable(error) ? 'unreachable' : 'settled'));
    };
    const unsubscribe = getStorage().subscribe((next, previous) => {
        if (waitingForRecovery || busy) {
            const activeHome = getActiveServerId();
            if (selectHomeQualifiedSession(next, sessionId, scope.serverId, activeHome)?.active
                && !selectHomeQualifiedSession(previous, sessionId, scope.serverId, activeHome)?.active) recover();
        } else check();
    }, { sessions: [sessionId] });
    const end = () => {
        if (telling.get(key) !== enqueue) return;
        telling.delete(key);
        pending = undefined;
        controller.abort();
        unsubscribe();
        stopMachine?.();
        stopHomeRecovery?.();
        stopMachineRecovery?.();
        stopCredentials?.();
        retire?.dispose();
    };
    const enqueue = (next: SavedChoicePublication, fromMessage: boolean) => {
        pending = pending ? mergePublications(pending, next) : next;
        if (fromMessage) recover();
        else check();
    };
    telling.set(key, enqueue);
    // The originating view can close before the Account leaves this Home.
    stopCredentials = subscribeHomeCredentialChange((event, { accountLeft }) => {
        if (accountLeft && matchesHome(event.serverId)) end();
    });
    retire = lifetime.onRetire(end);
    if (telling.get(key) === enqueue) enqueue(choices, publication === allChoices);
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
        if (event.source === 'connected') return;
        for (const sessionId of Object.keys(getStorage().getState().sessions)) {
            const id = readRunningElsewhere(scope, sessionId)?.approvalProfileId;
            const savedId = parseApprovalProfileIdV1(id).profileId;
            if (id && savedId && (!event.entityIds || event.entityIds.includes(savedId))) {
                tellSessionElsewhere(lifetime, sessionId, {
                    bringMode: false, bringActions: false, bringQuotaWait: false, approvalProfileId: id,
                });
            }
        }
    }, { serverIds: [scope.serverId], artifactKinds: [APPROVAL_PROFILE_ARTIFACT_KIND_V1] });
    return () => { stopSettings(); stopEdits(); };
}
