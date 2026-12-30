import * as React from 'react';

import type { ActionExecuteResult} from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';

import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { presentActionExecutionResult } from '@/sync/ops/actions/alertActionExecutionFailure';
import { t } from '@/text';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { useSessionOwnedByViewer } from '@/components/sessions/shell/sessionViewStableSession';

import type { SessionBoardItemProjection } from '@/sync/domains/session/board';

import { resolveSessionBoardActionAudience, type SessionBoardHostActionBinding } from './sessionBoardHostActions';

type Execute = (
    actionId: ActionId,
    input: unknown,
    context: Readonly<{ serverId: string; defaultSessionId: string; surface: 'ui'; agentAuthoredContent: true;
        contentFromAnotherPerson?: true; callerSurface?: 'foreign_session_html' }>,
) => Promise<ActionExecuteResult>;

/**
 * Binds caller-authored declarative Actions to the incumbent Action front door.
 * The Board supplies only exact Session/current-capability facts; validation,
 * settings, approval, dispatch and settlement remain owned by ActionExecutor.
 */
export function useSessionBoardHostActionBindings(input: Readonly<{
    serverId: string | null;
    sessionId: string;
    enabled: boolean;
    readItem?: (itemId: string) => SessionBoardItemProjection | undefined;
    execute?: Execute;
}>): (itemId: string) => SessionBoardHostActionBinding {
    const execute = React.useMemo<Execute>(() => input.execute ?? (async (actionId, actionInput, context) => {
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        return createFrontDoorActionExecute()(actionId, actionInput, context);
    }), [input.execute]);
    const [pendingItemIds, setPendingItemIds] = React.useState<ReadonlySet<string>>(() => new Set());
    const owned = useSessionOwnedByViewer(input.sessionId, input.serverId);
    const latest = React.useRef(input);
    const ownedRef = React.useRef(owned);
    ownedRef.current = owned;
    latest.current = input;

    return React.useCallback((itemId: string): SessionBoardHostActionBinding => {
        const enabled = Boolean(input.serverId) && input.enabled;
        const pending = pendingItemIds.has(itemId);
        return Object.freeze({
            enabled,
            pending,
            invoke: (invocation) => {
                if (!enabled || pending) return;
                const serverId = latest.current.serverId;
                if (!serverId || !latest.current.enabled) return;
                const audience = resolveSessionBoardActionAudience(latest.current.readItem?.(itemId), ownedRef.current);
                setPendingItemIds((current) => new Set(current).add(itemId));
                void execute(invocation.actionId as ActionId, invocation.input, {
                    serverId,
                    defaultSessionId: latest.current.sessionId,
                    surface: 'ui',
                    // The document chose this Action and its input; the click alone cannot answer an approval.
                    agentAuthoredContent: true,
                    ...(audience === 'foreignSession' ? { callerSurface: 'foreign_session_html' as const }
                        : audience === 'otherPerson' ? { contentFromAnotherPerson: true as const } : {}),
                }).then((result) => {
                    // The person's own No at the question is an answer, not a failure.
                    if (result.ok || result.errorCode !== 'approval_canceled') presentActionExecutionResult(result, invocation.actionId);
                }).catch(() => {
                    publishPresentationNotice({
                        key: JSON.stringify([
                            'session-board-action',
                            sessionAddressKey({ serverId, sessionId: latest.current.sessionId }),
                            itemId,
                            invocation.actionId,
                        ]),
                        message: t('sessionBoard.mutation.offline'),
                        severity: 'error',
                    });
                }).finally(() => {
                    setPendingItemIds((current) => {
                        const next = new Set(current);
                        next.delete(itemId);
                        return next;
                    });
                });
            },
        });
    }, [execute, input.enabled, input.serverId, pendingItemIds]);
}
