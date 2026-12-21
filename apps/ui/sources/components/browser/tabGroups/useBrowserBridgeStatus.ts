import * as React from 'react';
import type { ActionExecuteFailure, ActionExecuteResult, ActionExecutorContext, ActionId } from '@happier-dev/protocol';
import { isActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { BrowserBridgeInstallHostResultV1Schema, BrowserBridgeStatusResultV1Schema } from '@happier-dev/protocol/actions/browserBridgeActions';
import { alertActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';

export type BrowserBridgeActionExecutor = (
    actionId: ActionId,
    input: unknown,
    context?: ActionExecutorContext,
) => Promise<ActionExecuteResult | unknown>;

export type BrowserBridgeStatus = NonNullable<ReturnType<typeof unwrapBridgeStatus>>;

type LastConnectedGroups = Readonly<{
    groups: NonNullable<BrowserBridgeStatus['groups']>;
    atMs: number;
}>;

const EMPTY_GROUPS: NonNullable<BrowserBridgeStatus['groups']> = [];

function unwrapBridgeActionResult(raw: unknown) {
    return raw && typeof raw === 'object' && 'ok' in raw && (raw as { ok: unknown }).ok === true && 'result' in raw
        ? (raw as { result: unknown }).result
        : raw;
}

function unwrapBridgeStatus(raw: unknown) {
    const parsed = BrowserBridgeStatusResultV1Schema.safeParse(unwrapBridgeActionResult(raw));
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
    automationAvailable: boolean;
    /** The last answer; null before the first one and when the Machine could not answer. */
    bridge: BrowserBridgeStatus | null;
    phase: 'loading' | 'ready' | 'failed';
    /** The refusal behind `failed`, when the Action gave one. */
    failure: ActionExecuteFailure | null;
    lastConnected: LastConnectedGroups | null;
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
    const [answer, setAnswer] = React.useState<Readonly<{
        address: ActionExecutorContext;
        bridge: BrowserBridgeStatus | null;
        failure: ActionExecuteFailure | null;
        lastConnected: LastConnectedGroups | null;
    }> | null>(null);

    const executeAction = input.executeAction;
    const runAction = React.useCallback<BrowserBridgeActionExecutor>(async (actionId, actionInput, context) => {
        if (executeAction) return await executeAction(actionId, actionInput, context);
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        return await createDefaultActionExecutor().execute(actionId, actionInput, context);
    }, [executeAction]);

    const reader = React.useRef<(() => Promise<void>) | null>(null);
    React.useEffect(() => {
        if (!active) return undefined;
        const owner = { reading: false, again: false, closed: false };
        async function read() {
            // Facts that move during a read ask for one more answer.
            if (owner.reading) { owner.again = true; return; }
            owner.reading = true;
            do {
                owner.again = false;
                const result = await runAction('browser.bridge.status', {
                    machineId,
                    ...(sessionId ? { browserSessionId: sessionId } : {}),
                }, actionContext).catch(() => null);
                if (owner.closed) return;
                const bridge = unwrapBridgeStatus(result);
                const connected = bridge?.status === 'connected'
                    ? { groups: bridge.groups ?? EMPTY_GROUPS, atMs: Date.now() }
                    : null;
                setAnswer(previous => ({
                    address: actionContext,
                    bridge,
                    failure: isActionExecuteFailure(result) ? result : null,
                    lastConnected: connected ?? (previous?.address === actionContext ? previous.lastConnected : null),
                }));
            } while (owner.again);
            owner.reading = false;
        }
        reader.current = read;
        void read();
        return () => { owner.closed = true; reader.current = null; };
    }, [actionContext, active, machineId, runAction, sessionId]);

    const refresh = React.useCallback(() => { void reader.current?.(); }, []);
    const installHost = React.useCallback(() => {
        if (!active) return;
        const read = reader.current;
        void runAction('browser.bridge.installHost', { machineId }, actionContext).catch(error => error).then(result => {
            if (isActionExecuteFailure(result)) {
                alertActionExecutionFailure(result);
                return;
            }
            const installed = BrowserBridgeInstallHostResultV1Schema.safeParse(unwrapBridgeActionResult(result));
            if (installed.success && installed.data.status === 'unavailable') {
                alertActionExecutionFailure({ ok: false, errorCode: installed.data.code, error: installed.data.message ?? installed.data.code });
            }
        }).finally(() => {
            if (read && reader.current === read) void read();
        });
    }, [actionContext, active, machineId, runAction]);

    const current = answer?.address === actionContext ? answer : null;
    return {
        active,
        automationAvailable: current?.bridge?.status === 'connected' && current.bridge.supportsCdpAutomation === true,
        phase: current ? (current.bridge ? 'ready' : 'failed') : 'loading',
        bridge: current?.bridge ?? null,
        failure: current?.failure ?? null,
        lastConnected: current?.lastConnected ?? null,
        refresh,
        installHost,
    };
}
