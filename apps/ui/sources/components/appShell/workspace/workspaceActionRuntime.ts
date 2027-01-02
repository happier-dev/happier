import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import type { WorkspaceActionId } from '@happier-dev/protocol/actions/workspaceActionFamily';
import type { AdmittedClientActionContext } from '@happier-dev/protocol/actions/actionExecutor';
import { SESSION_OPEN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { workspaceActionFailure, type WorkspaceActionOutcome } from './workspaceActions';
import { type ActionExecuteResult, isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { captureActiveServerAccountScopeCurrentness, getActiveServerAccountScope, type ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { resolveHomeSentenceLabel } from '@/components/settings/server/homeDisplayName';
import type { Href } from 'expo-router';
import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { presentActionTurnedOffNoticeIfOff } from '@/sync/ops/actions/actionTurnedOffNotice';
import { Modal } from '@/modal';
import { t } from '@/text';
import { resolveActionExecutionFailureMessage, resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';

type MountedWorkspaceAction = (request: Readonly<{ actionId: WorkspaceActionId; input: unknown; signal?: AbortSignal;
    context?: AdmittedClientActionContext }>) => Promise<WorkspaceActionOutcome>;
let mounted: MountedWorkspaceAction | null = null;

/** One client/window has one WorkspaceProvider. Cleanup cannot retire a newer mount. */
export function registerMountedWorkspaceAction(execute: MountedWorkspaceAction): () => void {
    mounted = execute;
    return () => { if (mounted === execute) mounted = null; };
}

export function captureMountedWorkspaceAction(): MountedWorkspaceAction | null {
    return mounted;
}

/** A mounted workspace owns navigation; only an absent mount uses the native router. */
export async function openWorkspaceHrefOrElse(href: string, fallback: () => void): Promise<void> {
    const execute = captureMountedWorkspaceAction();
    if (!execute) { fallback(); return; }
    const result = await execute({ actionId: 'workspace.tabs.open', input: { href } });
    if (!result.ok) throw new Error(result.errorCode);
}

export async function invokeWorkspaceAction(request: Parameters<MountedWorkspaceAction>[0]): Promise<WorkspaceActionOutcome> {
    return mounted ? await mounted(request) : workspaceActionFailure('unsupported_action');
}

/** True accepts the intent, false refuses it, and null is an intentional cancellation. */
export function resolveWorkspaceUiActionOutcome(result: Readonly<{ ok: true } | { ok: false; errorCode: string }>): boolean | null {
    if (result.ok) return true;
    return isActionApprovalDeclinedErrorCode(result.errorCode)
        || result.errorCode === 'workspace_navigation_cancelled' || result.errorCode === 'action_cancelled'
        ? null : false;
}

function workspaceDestinationUnavailableMessage(subject?: string): string {
    return subject ? t('pluginSurfaces.state.namedUnavailable', { name: subject }) : t('common.unavailable');
}

export async function presentWorkspaceDestinationUnavailable(subject?: string): Promise<void> {
    await Modal.alertAsync(t('common.error'), workspaceDestinationUnavailableMessage(subject));
}

/** Human menus and shortcuts enter Action policy before reaching the admitted mounted transport. */
export async function executeWorkspaceUiAction(request: Readonly<{ actionId: WorkspaceActionId | 'session.open' | 'desktop.windows.open'; input: unknown; signal?: AbortSignal }>, openApproval: (href: Href) => void, failureSubject?: string, sourceLifetime?: ActiveServerAccountScopeLifetime): Promise<ActionExecuteResult> {
    const lifetime = sourceLifetime ?? captureActiveServerAccountScopeCurrentness();
    if (sourceLifetime && !sourceLifetime.isCurrent()) {
        return { ok: false, errorCode: 'action_cancelled', error: 'action_cancelled' };
    }
    let scope = sourceLifetime?.scope ?? getActiveServerAccountScope();
    try {
        const sessionHome = request.actionId === SESSION_OPEN_ACTION_ID_V1
            ? getActionSpec(SESSION_OPEN_ACTION_ID_V1).invocationServerIdForInput?.(request.input) : undefined;
        if (sessionHome) {
            const target = await resolveServerCredentialAccountScope(sessionHome);
            if (target.kind !== 'bound') {
                if (lifetime.isCurrent()) {
                    if (target.kind === 'signed_out') {
                        const name = resolveHomeSentenceLabel(getServerProfileById(sessionHome), sessionHome);
                        await Modal.alertAsync(t('server.homes.signInAgainTitle', { name }), t('server.homes.signInAgainDescription'));
                    } else {
                        await presentWorkspaceDestinationUnavailable();
                    }
                }
                const errorCode = target.kind === 'signed_out' ? 'not_authenticated' : 'workspace_destination_unavailable';
                return { ok: false, errorCode, error: errorCode };
            }
            scope = target.scope;
        }
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const result = await createFrontDoorActionExecute()(request.actionId, request.input, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            ...(scope ? { serverId: scope.serverId, expectedAccountId: scope.accountId } : {}),
            ...(request.signal ? { signal: request.signal } : {}),
        });
        if (result.ok) {
            const pending = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result);
            if (pending.success && scope && lifetime.isCurrent()) openApproval(buildApprovalHref(pending.data.artifactId, scope.serverId));
        } else if (lifetime.isCurrent() && resolveWorkspaceUiActionOutcome(result) === false) {
            if (!presentActionTurnedOffNoticeIfOff(result, request.actionId)) {
                const fallback = workspaceDestinationUnavailableMessage(failureSubject);
                await Modal.alertAsync(t('common.error'), resolveActionExecutionFailureMessage(result, fallback) ?? fallback);
            }
        }
        return result;
    } catch (error) {
        if (lifetime.isCurrent()) await Modal.alertAsync(t('common.error'),
            resolveActionExecutionErrorMessage(error, workspaceDestinationUnavailableMessage(failureSubject)));
        return { ok: false as const, errorCode: 'workspace_action_failed', error: 'workspace_action_failed' };
    }
}
