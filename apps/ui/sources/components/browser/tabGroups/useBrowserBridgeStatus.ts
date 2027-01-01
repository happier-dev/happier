import * as React from 'react';
import type { ActionExecuteFailure, ActionExecuteResult, ActionExecutorContext, ActionId } from '@happier-dev/protocol';
import { isActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { BrowserBridgeStatusResultV1AnswerSchema, BrowserBridgeInstallHostResultV1AnswerSchema } from '@happier-dev/protocol/actions/browserBridgeActions';
import { watchBrowserBridgeStatusViaMachineRpc } from '@/sync/domains/browser/control/machineRpc';
import { subscribeMachineRpcRecovery } from '@/sync/runtime/orchestration/serverScopedRpc/subscribeMachineRpcRecovery';
import { alertActionExecutionFailure } from '@/sync/ops/actions/alertActionExecutionFailure';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

export type BrowserBridgeActionExecutor = (
    actionId: ActionId,
    input: unknown,
    context?: ActionExecutorContext,
) => Promise<ActionExecuteResult | unknown>;

export type BrowserBridgeStatus = NonNullable<ReturnType<typeof unwrapBridgeStatus>>;

export type BrowserBridgePresentation = Readonly<{
    kind: BrowserBridgeStatus['status'] | 'loading' | 'failed';
    label: string;
    reason?: string;
    /** The way forward the App can take. While Chrome is only away it is the second one: opening Chrome comes first. */
    recovery?: Readonly<{ kind: 'install' | 'retry'; label: string; detail?: string; onPress: () => void | Promise<void> }>;
}>;

export function presentBrowserBridgeStatus(
    kind: BrowserBridgePresentation['kind'],
    failure: ActionExecuteFailure | null = null,
    installHost?: () => void | Promise<void>,
    retry?: () => void,
): BrowserBridgePresentation {
    switch (kind) {
        case 'connected':
            return { kind, label: t('browserSurface.targetSwitcher.signedIn') };
        case 'loading':
            return { kind, label: t('common.loading') };
        case 'not_installed':
            return {
                kind, label: t('browserPresence.tabGroups.offlineTitle'),
                reason: t('browserSurface.targetSwitcher.installHostConsequence'),
                recovery: installHost ? {
                    kind: 'install', label: t('browserSurface.targetSwitcher.installHostTitle'),
                    detail: t('browserSurface.targetSwitcher.installHostConsequence'), onPress: installHost,
                } : undefined,
            };
        case 'disconnected':
            return {
                kind, label: t('browserPresence.tabGroups.offlineTitle'),
                reason: t('browserPresence.tabGroups.reconnect'),
                // The helper is there for some browser, not surely for this one; adding it again changes nothing it has.
                recovery: installHost ? {
                    kind: 'install', label: t('browserSurface.targetSwitcher.installHostAgain'),
                    detail: t('browserSurface.targetSwitcher.installHostAgainConsequence'), onPress: installHost,
                } : undefined,
            };
        case 'policy_disabled':
            return { kind, label: t('session.collaboration.readiness.facts.policyDenied') };
        case 'failed':
            return {
                kind, label: t('browserPresence.tabGroups.loadFailed'),
                reason: failure ? presentActionExecutionFailure(failure, undefined, { closedCodesOnly: true }).reason : undefined,
                recovery: retry ? { kind: 'retry', label: t('common.retry'), onPress: retry } : undefined,
            };
    }
}

export function presentBrowserBridgeCaptureOnly(browserName: string | undefined): string {
    return t(browserName === 'Firefox'
        ? 'browserSurface.targetSwitcher.captureOnly'
        : 'browserSurface.targetSwitcher.captureOnlyUnavailable');
}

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
    const parsed = BrowserBridgeStatusResultV1AnswerSchema.safeParse(unwrapBridgeActionResult(raw));
    return parsed.success ? parsed.data : null;
}

/**
 * The one reader of `browser.bridge.status`: how the person's Chrome on this Machine is connected, and its tab groups.
 *
 * Read when opened, explicitly refreshed or after Connect. While visible, wait at the Machine owner for changes,
 * and read again when the Machine or its Home comes back: the wait ended with it.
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
    presentation: BrowserBridgePresentation;
    lastConnected: LastConnectedGroups | null;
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
        let watch: AbortController | null = null;
        function publish(bridge: BrowserBridgeStatus | null, failure: ActionExecuteFailure | null) {
            const connected = bridge?.status === 'connected' ? { groups: bridge.groups ?? EMPTY_GROUPS, atMs: Date.now() } : null;
            const refused = bridge?.status === 'policy_disabled' || failure?.errorCode === 'permission_denied' || failure?.errorCode === 'forbidden';
            setAnswer(previous => ({
                address: actionContext, bridge, failure,
                lastConnected: connected ?? (previous?.address === actionContext && !refused ? previous.lastConnected : null),
            }));
        }
        async function observe(known: BrowserBridgeStatus, signal: AbortSignal) {
            while (!signal.aborted) {
                const next = await watchBrowserBridgeStatusViaMachineRpc({
                    machineId, serverId, browserSessionId: sessionId || undefined, known, signal,
                });
                if (signal.aborted) return;
                if (next.kind === 'failure') {
                    publish(null, next.failure);
                    return;
                }
                known = next.status;
                publish(known, null);
                if (known.status === 'policy_disabled') return;
            }
        }
        async function read() {
            // Facts that move during a read ask for one more answer.
            if (owner.reading) { owner.again = true; return; }
            watch?.abort();
            owner.reading = true;
            let bridge: BrowserBridgeStatus | null;
            do {
                owner.again = false;
                const result = await runAction('browser.bridge.status', {
                    machineId,
                    ...(sessionId ? { browserSessionId: sessionId } : {}),
                }, actionContext).catch(() => null);
                if (owner.closed) return;
                bridge = unwrapBridgeStatus(result);
                publish(bridge, isActionExecuteFailure(result) ? result : null);
            } while (owner.again);
            owner.reading = false;
            if (serverId && bridge && bridge.status !== 'policy_disabled') {
                watch = new AbortController();
                void observe(bridge, watch.signal);
            }
        }
        reader.current = read;
        void read();
        const detachRecovery = subscribeMachineRpcRecovery({ machineId, serverId: serverId || null }, () => { void read(); });
        return () => { owner.closed = true; detachRecovery(); watch?.abort(); reader.current = null; };
    }, [actionContext, active, machineId, runAction, serverId, sessionId]);

    const refresh = React.useCallback(() => { void reader.current?.(); }, []);
    const installHost = React.useCallback(async () => {
        if (!active) return;
        const read = reader.current;
        await runAction('browser.bridge.installHost', { machineId }, actionContext).catch(error => error).then(result => {
            if (isActionExecuteFailure(result)) {
                alertActionExecutionFailure(result);
                return;
            }
            const installed = BrowserBridgeInstallHostResultV1AnswerSchema.safeParse(unwrapBridgeActionResult(result));
            if (installed.success && installed.data.status === 'unavailable') {
                alertActionExecutionFailure({ ok: false, errorCode: installed.data.code, error: installed.data.message ?? installed.data.code });
            }
        }).finally(() => {
            if (read && reader.current === read) void read();
        });
    }, [actionContext, active, machineId, runAction]);

    const current = answer?.address === actionContext ? answer : null;
    const kind = current?.bridge?.status ?? (current ? 'failed' : 'loading');
    const failure = current?.failure ?? null;
    const presentation = React.useMemo(
        () => presentBrowserBridgeStatus(kind, failure, installHost, refresh),
        [kind, failure, installHost, refresh],
    );
    return {
        active,
        automationAvailable: kind === 'connected' && current?.bridge?.supportsCdpAutomation === true,
        bridge: current?.bridge ?? null,
        presentation,
        lastConnected: current?.lastConnected ?? null,
    };
}
