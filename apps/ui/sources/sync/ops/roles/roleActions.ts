import type {
    ActionExecuteResult} from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ArtifactOwnerV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import type { SessionCrewRowInputV1 } from '@happier-dev/protocol/prompts/roles/roleActionsV1';
import type {
    RoleArtifactV1} from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import type {
    RoleInstructionsOverrideV1,
    RoleOverrideV1,
} from '@happier-dev/protocol/prompts/roles/rolesV1';

import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { getStorage } from '@/sync/domains/state/storageStore';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { resolveSessionAddressFromLocalState } from '@/sync/domains/session/resolveSessionAddressFromLocalState';

/**
 * Role writes from the product UI. Every write is the canonical Action on the one front door
 * (§3.5): policy, approval and the Artifact CAS belong to the Action host, never to this module.
 */
let execute: ReturnType<typeof createFrontDoorActionExecute> | null = null;

function run(actionId: Parameters<ReturnType<typeof createFrontDoorActionExecute>>[0], input: unknown, serverId?: string): Promise<ActionExecuteResult> {
    execute ??= createFrontDoorActionExecute();
    return execute(actionId, input, { surface: 'ui', ...(serverId ? { serverId } : {}) });
}

export type RoleArtifactRevision = Readonly<{ headerVersion: number; bodyVersion: number }>;
export type SessionRoleActionScope = Readonly<{ serverId?: string | null }>;
type RoleActionExecute = (actionId: Parameters<ReturnType<typeof createFrontDoorActionExecute>>[0], input: unknown) => Promise<ActionExecuteResult>;

function runSession(
    actionId: Parameters<ReturnType<typeof createFrontDoorActionExecute>>[0],
    sessionId: string,
    input: Readonly<Record<string, unknown>>,
    scope?: SessionRoleActionScope,
    executeAction?: RoleActionExecute,
): Promise<ActionExecuteResult> {
    const address = scope?.serverId === undefined
        ? resolveSessionAddressFromLocalState(getStorage().getState(), sessionId)
        : normalizeSessionAddress(scope.serverId, sessionId);
    if (!address) return Promise.resolve({ ok: false, errorCode: 'invalid_parameters', error: 'Session Home is unavailable or ambiguous' });
    const addressedInput = { ...input, sessionId: address.sessionId };
    return executeAction ? executeAction(actionId, addressedInput) : run(actionId, addressedInput, address.serverId);
}

export const roleActions = {
    setApprovalReviewer: (sessionId: string, enabled: boolean | null, scope?: SessionRoleActionScope) => runSession('session.approval_reviewer.set', sessionId, { enabled }, scope),
    create: (role: RoleArtifactV1, executeAction: RoleActionExecute = run, owner?: ArtifactOwnerV1) =>
        executeAction('roles.create', { role, ...(owner ? { owner } : {}) }),
    update: (roleId: string, role: RoleArtifactV1, expectedRevision: RoleArtifactRevision) =>
        run('roles.update', { roleId, role, expectedRevision }),
    // A mounted author can supply the existing captured Action/approval owner; the role intent stays here.
    remove: (roleId: string, expectedRevision: RoleArtifactRevision, executeAction: RoleActionExecute = run) =>
        executeAction('roles.delete', { roleId, expectedRevision }),
    setOverride: (override: RoleInstructionsOverrideV1) => run('roles.override.set', override),
    resetOverride: (roleId: string) => run('roles.override.reset', { roleId }),
    setSessionRole: (sessionId: string, roleId: string, scope?: SessionRoleActionScope) => runSession('session.role.set', sessionId, { roleId }, scope),
    setSessionAnswersWorkerQuestions: (sessionId: string, enabled: boolean, scope?: SessionRoleActionScope) =>
        runSession('session.role.set', sessionId, { answersWorkerQuestions: enabled }, scope),
    setSessionOverride: (sessionId: string, override: RoleOverrideV1, scope?: SessionRoleActionScope) =>
        runSession('session.roles.override.set', sessionId, override, scope),
    clearSessionOverride: (sessionId: string, roleId: string, scope?: SessionRoleActionScope) => runSession('session.roles.override.clear', sessionId, { roleId }, scope),
    setSessionCrewRow: (sessionId: string, row: SessionCrewRowInputV1, scope?: SessionRoleActionScope) =>
        runSession('session.roles.add', sessionId, { row }, scope),
    removeSessionCrewRow: (sessionId: string, rowId: string, scope?: SessionRoleActionScope) =>
        runSession('session.roles.remove', sessionId, { rowId }, scope),
    setSessionNotes: (sessionId: string, notes: string, scope?: SessionRoleActionScope, executeAction?: RoleActionExecute) =>
        runSession('session.notes.set', sessionId, { notes }, scope, executeAction),
    applyToReports: (sessionId: string, scope?: SessionRoleActionScope) => runSession('session.roles.apply_to_reports', sessionId, {}, scope),
};
