import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { projectRequesterActionChoicesV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import type { SessionPersonChoicesV1 } from '@happier-dev/protocol/sessions/control/sessionPersonChoicesV1';
import { resolvePermissionIntentFromSessionMetadata } from '@happier-dev/agents';

import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { serverAccountScopeKeySuffix, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getActiveServerId } from '@/sync/domains/server/serverProfiles';
import { isMachineStartedByWaitingInput } from '@/sync/domains/session/input/pendingActivationWakeDecision';
import { readSessionOwnerMetadataView, SESSION_OWNER_METADATA_PROJECTION } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { resolveExecutorActionsSettingsV1 } from '@/sync/domains/settings/actionsSettings';
import { settingsParse } from '@/sync/domains/settings/settings';
import { getStorage } from '@/sync/domains/state/storage';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { sessionRpcWithServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc';

/** The Off and Ask choices this device last brought to each computer. */
const broughtChoices = new Map<string, string>();
/** The Sessions this device is telling now, or as soon as they run. */
const telling = new Map<string, (lifetime: ServerAccountScopeLifetime) => void>();

/** An own running Session on a computer that can't read this person's record and Settings. A Plain one can. */
export function readRunningElsewhere(scope: ServerAccountScope, sessionId: string) {
    const state = getStorage().getState();
    const session = selectHomeQualifiedSession(state, sessionId, scope.serverId, getActiveServerId());
    if (!session?.active || session.encryptionMode !== 'e2ee' || !isSessionAccessOwner(session.access, session.accessLevel)) return null;
    const metadata = readSessionOwnerMetadataView(session);
    const machineId = metadata?.machineId;
    if (!machineId || !isMachineStartedByWaitingInput(resolveServerScopedMachine(state, scope.serverId, machineId))) return null;
    const ownerMetadata = session[SESSION_OWNER_METADATA_PROJECTION]?.ownerMetadata;
    return { machineId, mode: resolvePermissionIntentFromSessionMetadata(metadata),
        scopedInstallation: ownerMetadata?.sessionId === sessionId ? ownerMetadata.scopedInstallation : undefined };
}

/** As the Home saved them: a change that isn't saved yet doesn't count. */
async function readSavedChoices({ scope }: ServerAccountScopeLifetime) {
    const account = await captureLazyActionAccountContext(scope.serverId);
    try {
        if (account.accountId !== scope.accountId) return null;
        const { raw, version } = await account.readRawSettingsSnapshot();
        return projectRequesterActionChoicesV1(resolveExecutorActionsSettingsV1(settingsParse(raw)), version);
    } finally { account.dispose(); }
}

async function tell(lifetime: ServerAccountScopeLifetime, sessionId: string, { machineId, mode }: NonNullable<ReturnType<typeof readRunningElsewhere>>) {
    const choices = await readSavedChoices(lifetime).catch(() => null);
    const computer = `${serverAccountScopeKeySuffix(lifetime.scope)}:${machineId}`;
    const saved = choices && JSON.stringify(choices.settings);
    const payload: SessionPersonChoicesV1 = { v: 1, sessionId,
        ...(mode ? { permissionMode: { mode: mode.intent, updatedAt: mode.updatedAt } } : {}),
        ...(choices && broughtChoices.get(computer) !== saved ? { actionChoices: choices } : {}) };
    if (!lifetime.isCurrent() || !payload.permissionMode && !payload.actionChoices) return;
    const answer = await sessionRpcWithServerAccountScope<{ ok?: unknown } | null, SessionPersonChoicesV1>({
        sessionId, scope: lifetime.scope, method: SESSION_RPC_METHODS.SESSION_PERSON_CHOICES_FOLLOW_V1, payload });
    if (saved && payload.actionChoices && answer?.ok === true) broughtChoices.set(computer, saved);
}

/**
 * Another person's computer can't read this person's saved permission mode, nor which Actions they switched off or want
 * to be asked about. This device tells their Session there, or does it once the Session runs. When that computer
 * can't be reached, the person's next message there tries again.
 */
export function tellSessionElsewhere(lifetime: ServerAccountScopeLifetime, sessionId: string): void {
    const key = `${serverAccountScopeKeySuffix(lifetime.scope)}:${sessionId}`;
    const already = telling.get(key);
    if (already) { already(lifetime); return; }
    let current = lifetime;
    let busy = false;
    let changed = false;
    const check = () => {
        const running = busy ? null : readRunningElsewhere(current.scope, sessionId);
        if (!running) return;
        busy = true;
        changed = false;
        void tell(current, sessionId, running).catch(() => undefined).then(() => { busy = false; if (changed) check(); else end(); });
    };
    const unsubscribe = getStorage().subscribe(check, { sessions: [sessionId] });
    const end = () => { unsubscribe(); telling.delete(key); };
    telling.set(key, next => { current = next; changed = true; check(); });
    check();
}

/** After the Home saved this person's Settings, one running Session on each such computer brings the Off and Ask choices there. */
export function observeActionChoicesElsewhere(lifetime: ServerAccountScopeLifetime): () => void {
    const { scope } = lifetime;
    return getStorage().subscribe(() => {
        const byComputer = new Map<string, string>();
        for (const sessionId of Object.keys(getStorage().getState().sessions)) {
            const running = readRunningElsewhere(scope, sessionId);
            if (running && !byComputer.has(running.machineId)) byComputer.set(running.machineId, sessionId);
        }
        for (const sessionId of byComputer.values()) tellSessionElsewhere(lifetime, sessionId);
    }, { settingsVersion: true });
}
