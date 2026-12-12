import * as React from 'react';
import type { ActionExecuteFailure, ActionExecuteResult, ActionExecutorContext, ActionId } from '@happier-dev/protocol';
import { isActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { BrowserBridgeStatusResultV1Schema } from '@happier-dev/protocol/actions/browserBridgeActions';

export type BrowserBridgeActionExecutor = (
    actionId: ActionId,
    input: unknown,
    context?: ActionExecutorContext,
) => Promise<ActionExecuteResult | unknown>;

export type BrowserBridgeStatus = NonNullable<ReturnType<typeof unwrapBridgeStatus>>;

function unwrapBridgeStatus(raw: unknown) {
    const candidate = raw && typeof raw === 'object' && 'ok' in raw && (raw as { ok: unknown }).ok === true && 'result' in raw
        ? (raw as { result: unknown }).result
        : raw;
    const parsed = BrowserBridgeStatusResultV1Schema.safeParse(candidate);
    return parsed.success ? parsed.data : null;
}

/**
 * The one reader of `browser.bridge.status`: how the person's Chrome on this Machine is connected, and its tab groups.
 *
 * One read when a surface that shows it opens, one after Connect Chrome, and one whenever the caller says the facts
 * moved (`refresh`). Nothing is read while the surface is closed or hidden, and no timer re-reads it.
 */
export function useBrowserBridgeStatus(input: Readonly<{
    enabled: boolean;
    machineId?: string | null;
    serverId?: string | null;
    sessionId?: string | null;
    executeAction?: BrowserBridgeActionExecutor;
}>): Readonly<{
    active: boolean;
    /** The last answer; null before the first one and when the Machine could not answer. */
    bridge: BrowserBridgeStatus | null;
    phase: 'loading' | 'ready' | 'failed';
    /** The refusal behind `failed`, when the Action gave one. */
    failure: ActionExecuteFailure | null;
    refresh: () => void;
    installHost: () => void;
}> {
    const machineId = input.machineId?.trim() ?? '';
    const serverId = input.serverId?.trim() ?? '';
    const sessionId = input.sessionId?.trim() ?? '';
    const active = input.enabled && machineId.length > 0;
    const actionContext = React.useMemo<ActionExecutorContext>(() => ({
        surface: 'ui',
        authority: 'present_user',
        ...(sessionId ? { defaultSessionId: sessionId } : {}),
        ...(serverId ? { serverId } : {}),
        externalActionTarget: { kind: 'machine', machineId },
    }), [machineId, serverId, sessionId]);
    const [answer, setAnswer] = React.useState<Readonly<{ phase: 'loading' | 'ready' | 'failed'; bridge: BrowserBridgeStatus | null;
        failure: ActionExecuteFailure | null }>>({ phase: 'loading', bridge: null, failure: null });

    const executeAction = input.executeAction;
    const runAction = React.useCallback<BrowserBridgeActionExecutor>(async (actionId, actionInput, context) => {
        if (executeAction) return await executeAction(actionId, actionInput, context);
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        return await createDefaultActionExecutor().execute(actionId, actionInput, context);
    }, [executeAction]);

    // Facts that move while a read is in flight ask for exactly one more: the answer on its way may predate them.
    const reader = React.useRef<{ reading: boolean; again: boolean; closed: boolean } | null>(null);
    const read = React.useCallback(async (owner: { reading: boolean; again: boolean; closed: boolean }) => {
        if (owner.reading) { owner.again = true; return; }
        owner.reading = true;
        do {
            owner.again = false;
            const result = await runAction('browser.bridge.status', { machineId }, actionContext).catch(() => null);
            if (owner.closed) return;
            const bridge = unwrapBridgeStatus(result);
            setAnswer({ phase: bridge ? 'ready' : 'failed', bridge, failure: isActionExecuteFailure(result) ? result : null });
        } while (owner.again);
        owner.reading = false;
    }, [actionContext, machineId, runAction]);

    React.useEffect(() => {
        if (!active) return undefined;
        const owner = { reading: false, again: false, closed: false };
        reader.current = owner;
        void read(owner);
        return () => { owner.closed = true; reader.current = null; };
    }, [active, read]);

    const refresh = React.useCallback(() => { if (reader.current) void read(reader.current); }, [read]);
    const installHost = React.useCallback(() => {
        if (!active) return;
        void runAction('browser.bridge.installHost', { machineId }, actionContext).catch(() => null).finally(refresh);
    }, [actionContext, active, machineId, refresh, runAction]);

    return { active, ...answer, refresh, installHost };
}
