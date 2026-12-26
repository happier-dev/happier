import * as React from 'react';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';

import { Modal } from '@/modal';
import type { Session } from '@/sync/domains/state/storageTypes';
import { hasSessionAgentInputAccess } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { resolveServerIdForSessionIdFromLocalCache } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerIdForSessionIdFromLocalCache';
import { t } from '@/text';

const TERMINAL_COMPOSER_CLEAR_ACTION_ID = 'session.terminalComposer.clear' as ActionId;

export function readTerminalComposerDraftAvailability(
    session: Pick<Session, 'active' | 'agentState' | 'access' | 'historicalContentReadOnly'> | null | undefined,
): 'no_draft' | 'clear_unavailable' | 'clear_available' {
    const capabilities = session?.agentState?.capabilities;
    if (session?.active !== true || (
        capabilities?.terminalComposerDraftPresent !== true
        && capabilities?.inFlightSteerUnavailableReason !== 'user_terminal_draft'
    )) return 'no_draft';
    return capabilities.terminalComposerClearSupported === true && hasSessionAgentInputAccess(session)
        ? 'clear_available' : 'clear_unavailable';
}

function getTerminalComposerClearFailureMessage(status: unknown): string {
    switch (status) {
        case 'unsupported':
            return t('session.pendingMessages.clearComposer.errors.unsupported');
        case 'no_live_terminal':
        case 'host_dead':
            return t('session.pendingMessages.clearComposer.errors.noLiveTerminal');
        case 'generating':
            return t('session.pendingMessages.clearComposer.errors.generating');
        case 'dialog_open':
        case 'not_safe':
            return t('session.pendingMessages.clearComposer.errors.notSafe');
        case 'capture_unavailable':
            return t('session.pendingMessages.clearComposer.errors.captureUnavailable');
        default:
            return t('session.pendingMessages.clearComposer.errors.failed');
    }
}

function getTerminalComposerClearFailureStatus(result: unknown): string | null {
    const value = result as {
        ok?: unknown;
        errorCode?: unknown;
        error?: unknown;
        status?: unknown;
        result?: {
            ok?: unknown;
            errorCode?: unknown;
            error?: unknown;
            status?: unknown;
        };
    } | null;
    if (!value || typeof value !== 'object') {
        return 'clear_failed';
    }
    if (value.ok === false) {
        return String(value.errorCode ?? value.status ?? value.error ?? 'clear_failed');
    }
    const payload = value.result;
    if (payload && typeof payload === 'object' && payload.ok === false) {
        return String(payload.status ?? payload.errorCode ?? payload.error ?? 'clear_failed');
    }
    return null;
}

export function useTerminalComposerClearAction(sessionId: string, serverId?: string | null): Readonly<{
    busy: boolean;
    clearTerminalComposer: (options?: Readonly<{ expectedStateAtMs?: number | null }>) => Promise<void>;
}> {
    const [busy, setBusy] = React.useState(false);
    const actionExecutor = React.useMemo(
        () => createDefaultActionExecutor({ resolveServerIdForSessionId: resolveServerIdForSessionIdFromLocalCache }),
        [],
    );

    const clearTerminalComposer = React.useCallback(async (options?: Readonly<{ expectedStateAtMs?: number | null }>) => {
        if (busy) return;
        setBusy(true);
        try {
            const expectedStateAtMs = options?.expectedStateAtMs;
            const result = await actionExecutor.execute(
                TERMINAL_COMPOSER_CLEAR_ACTION_ID,
                {
                    sessionId,
                    ...(typeof expectedStateAtMs === 'number' && Number.isFinite(expectedStateAtMs)
                        ? { expectedStateAtMs }
                        : {}),
                },
                {
                    defaultSessionId: sessionId,
                    ...(serverId?.trim() ? { serverId: serverId.trim() } : {}),
                    surface: 'ui',
                    placement: 'pending_messages',
                },
            );
            if (!result.ok && isActionApprovalDeclinedErrorCode(result.errorCode)) return;
            const failureStatus = getTerminalComposerClearFailureStatus(result);
            if (failureStatus) {
                const fallback = getTerminalComposerClearFailureMessage(failureStatus);
                Modal.alert(t('common.error'), result.ok
                    ? fallback : resolveActionExecutionFailureMessage(result, fallback) ?? fallback);
            }
        } catch (e) {
            Modal.alert(t('common.error'), e instanceof Error ? e.message : t('session.pendingMessages.clearComposer.errors.failed'));
        } finally {
            setBusy(false);
        }
    }, [actionExecutor, busy, serverId, sessionId]);

    return { busy, clearTerminalComposer };
}
