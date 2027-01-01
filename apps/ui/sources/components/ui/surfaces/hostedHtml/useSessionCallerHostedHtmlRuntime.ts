import * as React from 'react';

import { resolvePluginUiCallerHostedHtmlMountMethodsV1 } from '@happier-dev/protocol/plugins/ui';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';

import { readScopedHomeEndpointStatus, useScopedHomeEndpointStatus } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import type { PluginUiProjectionCurrentness } from '@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness';
import { useUiSurfaceLifetimeEffect } from '@/components/plugins/hostApi/useUiSurfaceOwnerLifetime';
import {
    canReadSessionTranscript, readSessionOwnedByViewer, readSessionTranscriptAccess, subscribeSessionsAccess,
    useSessionOwnedByViewer, useSessionViewShellSession,
} from '@/components/sessions/shell/sessionViewStableSession';
import { storage } from '@/sync/domains/state/storage';
import { resolveActionsSettingsV1FromState } from '@/sync/domains/settings/actionsSettings';
import { areAccountSettingsScopesEqual } from '@/sync/domains/settings/scope/accountSettingsScope';
import { resolveScopedPluginSettingsServerIdentity } from '@/sync/domains/plugins/settings/scopedPluginSettingsRuntime';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { useDestinationInstanceKey } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useOpenSessionAgents } from '@/components/sessions/agents/navigation/useOpenSessionAgents';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { useSessionWorkSources } from '@/components/sessions/work/sessionWorkSources';
import { useSessionWorkOpeners } from '@/components/sessions/work/useSessionWorkOpeners';
import { settingsParse } from '@/sync/domains/settings/settings';
import { subscribeScopedAccountSettings } from '@/sync/ops/account/scopedAccountSettings';

import { resolveHostedFrameHostOrigin } from '../framed/hostOrigin';
import type { CallerHostedHtmlRuntime } from './HostedHtmlSurfaceAdapter';
import { createSessionCallerHostedHtmlRequestController } from './sessionCallerHostedHtmlRequestController';
import { useCallerHostedHtmlRuntimeAccount } from './useCallerHostedHtmlRuntimeAccount';
import { isHostedInlineDocumentFrameAvailable } from './hostedInlineDocumentFrameCapability';

/**
 * Who owns the document this HTML comes from, as its mounting host admitted it. `othersCanWrite` says someone besides
 * that owner can change it, so its HTML may be another person's even when the viewer is the owner.
 */
export type CallerHostedHtmlContentOwner = Readonly<{ othersCanWrite?: boolean }> & (
    | Readonly<{ kind: 'account'; accountId: string }>
    | Readonly<{ kind: 'session'; sessionId: string }>);

export type CallerHostedHtmlWaitingReason = 'account_mode_pending' | 'home_unreachable';

export type CallerHostedHtmlRuntimeState =
    | Readonly<{ kind: 'ready'; runtime: CallerHostedHtmlRuntime }>
    | Readonly<{ kind: 'waiting'; reason: CallerHostedHtmlWaitingReason; runtime: CallerHostedHtmlRuntime | null }>
    | Readonly<{ kind: 'unavailable'; runtime: null; reason: 'renderer_unavailable' | 'session_access_ended' }>;

const NO_SUBAGENTS = Object.freeze([]);
const HOSTED_HTML_UNAVAILABLE = Object.freeze({
    kind: 'unavailable' as const, runtime: null, reason: 'renderer_unavailable' as const,
});
const HOSTED_HTML_ACCESS_ENDED = Object.freeze({
    kind: 'unavailable' as const, runtime: null, reason: 'session_access_ended' as const,
});

/** Current viewer adapter for caller-authored HTML. */
export function useSessionCallerHostedHtmlRuntime(
    serverId: string | null | undefined,
    sessionId: string | undefined,
    pluginRuntime?: PluginUiProjectionCurrentness,
    isSurfaceCurrent?: () => boolean,
    contentOwner?: CallerHostedHtmlContentOwner,
): CallerHostedHtmlRuntime | null {
    return useSessionCallerHostedHtmlRuntimeState(serverId, sessionId, pluginRuntime, isSurfaceCurrent, contentOwner).runtime;
}

/** A bound Session keeps a displayed page during a temporary mode read. */
export function useSessionCallerHostedHtmlRuntimeState(
    serverId: string | null | undefined,
    sessionId: string | undefined,
    pluginRuntime?: PluginUiProjectionCurrentness,
    isSurfaceCurrent?: () => boolean,
    contentOwner?: CallerHostedHtmlContentOwner,
): CallerHostedHtmlRuntimeState {
    const { binding, resolution } = useServerCredentialAccountScopeBinding(serverId);
    const instanceKey = useDestinationInstanceKey();
    const scopeId = createSessionPaneScopeId(sessionId ?? '', serverId, instanceKey);
    const workActivity = useSessionWorkSources()?.agentActivity;
    const workOpeners = useSessionWorkOpeners({
        sessionId: sessionId ?? '', serverId: serverId ?? null, scopeId,
        subagents: workActivity?.subagents ?? NO_SUBAGENTS, agentActivity: workActivity,
    });
    const openSessionWork = useOpenSessionAgents({ target: sessionId ? { sessionId, serverId } : null });
    const workNavigation = React.useRef({ ...workOpeners, openSessionWork });
    workNavigation.current = { ...workOpeners, openSessionWork };
    const execute = React.useMemo(() => createFrontDoorActionExecute(), []);
    const pluginRuntimeRef = React.useRef(pluginRuntime);
    pluginRuntimeRef.current = pluginRuntime;
    const pluginServerId = pluginRuntime?.serverId;
    const pluginMachineId = pluginRuntime?.machineId;
    const pluginTargetAvailable = pluginRuntime?.phase === 'current'
        && pluginRuntime.interactionEnabled
        && (pluginServerId === null || pluginServerId !== undefined && binding !== null && areServerProfileIdentifiersEquivalent(pluginServerId, binding.serverId))
        && pluginRuntime.pluginUiProjection != null;
    const session = useSessionViewShellSession(sessionId ?? '', serverId);
    const sessionCurrent = sessionId === undefined || canReadSessionTranscript(session);
    const sessionOwned = session?.access?.role === 'owner';
    const contentSessionId = contentOwner?.kind === 'session' ? contentOwner.sessionId : null;
    const contentSessionOwned = useSessionOwnedByViewer(contentSessionId, serverId);
    // Someone else owns or can write the containing surface: a surface or definition others can edit, another
    // Account's surface, or a Session the viewer does not own. Missing ownership fails closed, as it does for the target Session.
    const contentForeign = contentOwner?.othersCanWrite === true
        || (contentOwner?.kind === 'account' ? contentOwner.accountId !== binding?.accountId
            : contentOwner?.kind === 'session' && !contentSessionOwned);
    // A hidden page goes on without rendering, so its requests ask for the access there is now.
    const isSessionReadable = React.useCallback(() => sessionId === undefined || readSessionTranscriptAccess(sessionId, serverId), [serverId, sessionId]);
    const isSessionOwned = React.useCallback(() => readSessionOwnedByViewer(sessionId ?? null, serverId), [serverId, sessionId]);
    const contentForeignRef = React.useRef(contentForeign);
    contentForeignRef.current = contentForeign;
    const isContentForeign = React.useCallback(() => contentForeignRef.current
        || (contentSessionId !== null && !readSessionOwnedByViewer(contentSessionId, serverId)), [contentSessionId, serverId]);
    const [accessPeriod, startAccessPeriod] = React.useReducer((period: number) => period + 1, 0);
    /** One stretch of access. Its loss ends the page for good, also when access comes back before the page is shown. */
    const access = React.useMemo(() => ({ ended: false, endings: new Set<() => void>() }), [accessPeriod, isSessionReadable]);
    const surfaceCurrentRef = React.useRef(isSurfaceCurrent);
    surfaceCurrentRef.current = isSurfaceCurrent;
    const hostOrigin = resolveHostedFrameHostOrigin();
    const accountMode = useCallerHostedHtmlRuntimeAccount(binding);
    const readyMode = accountMode.status === 'ready' ? accountMode.mode : null;
    const modePending = accountMode.status === 'loading'
        || (accountMode.status === 'unavailable' && accountMode.retrying === true);
    const serverIdentityId = React.useMemo(
        () => binding ? resolveScopedPluginSettingsServerIdentity(binding.serverId) : null,
        [binding],
    );
    const renderable = Boolean(hostOrigin) && sessionCurrent && isHostedInlineDocumentFrameAvailable();
    const bound = serverIdentityId !== null && binding?.isCurrent() === true;
    const checking = renderable && readyMode === null && (bound || resolution.kind === 'resolving');
    const endpoint = useScopedHomeEndpointStatus(checking ? serverId : null);
    const homeUnreachable = endpoint === 'offline' || endpoint === 'connecting';
    const waitingReason: CallerHostedHtmlWaitingReason | null = !checking ? null
        : homeUnreachable ? 'home_unreachable'
            : modePending || resolution.kind === 'resolving' ? 'account_mode_pending' : null;

    // Keep only an already admitted document, under its original credential and exact Session.
    const committed = React.useRef<Readonly<{
        binding: NonNullable<typeof binding>;
        sessionId: string;
        admission: Readonly<{
            mode: NonNullable<typeof readyMode>;
            pluginTargetAvailable: boolean;
            pluginServerId: typeof pluginServerId;
            pluginMachineId: typeof pluginMachineId;
        }> | null;
    }> | null>(null);
    const previous = committed.current;
    const sameSession = previous !== null && previous.binding === binding && previous.sessionId === sessionId;
    const sessionAccessEnded = sameSession && !sessionCurrent;
    const retained = waitingReason && sameSession ? previous.admission : null;
    const mode = renderable && bound ? readyMode ?? retained?.mode ?? null : null;
    const admittedPluginTarget = retained ? retained.pluginTargetAvailable : pluginTargetAvailable;
    const admittedPluginServer = retained ? retained.pluginServerId : pluginServerId;
    const admittedPluginMachine = retained ? retained.pluginMachineId : pluginMachineId;
    const currentScope = { binding, sessionId, mode, readyMode, waitingReason };
    const scopeRef = React.useRef(currentScope);
    scopeRef.current = currentScope;
    const readinessListeners = React.useMemo(() => new Set<() => void>(), []);
    const runtime = React.useMemo<CallerHostedHtmlRuntime | null>(() => {
        if (!binding || mode === null || !hostOrigin || serverIdentityId === null) return null;
        const isCurrent = () => binding.isCurrent()
            && scopeRef.current.binding === binding && scopeRef.current.sessionId === sessionId
            && scopeRef.current.mode === mode && !access.ended && isSessionReadable() && surfaceCurrentRef.current?.() !== false;
        const isRequestReady = () => isCurrent() && scopeRef.current.readyMode === mode;
        const fallbackProjection = pluginRuntimeRef.current?.pluginUiProjection ?? null;
        const pluginTarget = admittedPluginTarget && fallbackProjection !== null ? {
            machineId: admittedPluginMachine ?? null,
            serverId: admittedPluginServer ?? null,
            get projection() {
                return pluginRuntimeRef.current?.pluginUiProjection ?? fallbackProjection;
            },
            isCurrent: () => isRequestReady()
                && pluginRuntimeRef.current?.phase === 'current'
                && pluginRuntimeRef.current.interactionEnabled
                && (pluginRuntimeRef.current.serverId === null || areServerProfileIdentifiersEquivalent(pluginRuntimeRef.current.serverId, binding.serverId))
                && pluginRuntimeRef.current.machineId === admittedPluginMachine,
        } : null;
        return Object.freeze({
            serverIdentityId,
            accountId: binding.accountId,
            accountEncryptionMode: mode,
            workScope: binding.scope,
            isRequestReady,
            openSessionWork: () => workNavigation.current.openSessionWork(),
            subscribeRequestReadiness: (listener) => {
                readinessListeners.add(listener);
                return () => { readinessListeners.delete(listener); };
            },
            readWaitingReason: (): CallerHostedHtmlWaitingReason | null => {
                if (!isCurrent()) return null;
                if (readScopedHomeEndpointStatus(binding.serverId) === 'offline') return 'home_unreachable';
                return scopeRef.current.waitingReason;
            },
            hostOrigin,
            admittedHostMethods: resolvePluginUiCallerHostedHtmlMountMethodsV1({ pluginTargetAvailable: pluginTarget !== null }),
            createRequestController: (publishResourceEvent, mount) => createSessionCallerHostedHtmlRequestController({
                sessionId,
                serverId: binding.serverId,
                serverIdentityId,
                accountId: binding.accountId,
                executeHostAction: execute,
                isAccountCurrent: mount?.sessionWork ? isCurrent : isRequestReady,
                isSessionCurrent: () => !access.ended && isSessionReadable(),
                isSessionOwned,
                isContentForeign: () => isContentForeign() || mount?.contentFromAnotherPerson === true,
                boardActionContentWrittenByViewer: mount?.boardActionContentWrittenByViewer,
                readActionsSettings: async signal => {
                    signal?.throwIfAborted();
                    const state = storage.getState();
                    if (areAccountSettingsScopesEqual(state.settingsScope, binding.scope)
                        && (!mount?.sessionWork || state.settingsVersion !== null)) {
                        return resolveActionsSettingsV1FromState(state);
                    }
                    const account = await captureLazyActionAccountContext(binding.serverId, signal);
                    try {
                        if (account.accountId !== binding.accountId) throw new Error('caller_account_unavailable');
                        const settings = mount?.sessionWork ? settingsParse((await account.readRawSettingsSnapshot()).raw)
                            : await account.readSettings();
                        return normalizeActionsSettingsV1(settings.actionsSettingsV1);
                    } finally { account.dispose(); }
                },
                ...(mount?.sessionWork ? {
                    sessionWork: true,
                    ...(mount.canOpenSessionWorkRow ? {
                        openWorkRow: (item) => workNavigation.current.openItem(item),
                        canOpenWorkRow: (item) => workNavigation.current.canOpenItem(item),
                    } : {}),
                    isWorkRequestReady: isRequestReady,
                    onWorkAccessEnded: mount.onWorkAccessEnded,
                    onWorkRefusal: mount.onWorkRefusal,
                    subscribeWorkPolicy: (listener) => subscribeScopedAccountSettings(binding, ['actionsSettingsV1'], (settings) => {
                        if (settings) listener(normalizeActionsSettingsV1(settings.actionsSettingsV1));
                    }),
                    subscribeWorkAccess: (withdraw) => {
                        const owned = isSessionOwned();
                        const foreign = isContentForeign();
                        const listener = () => {
                            if (access.ended || !isSessionReadable() || owned !== isSessionOwned() || foreign !== isContentForeign()) withdraw();
                        };
                        readinessListeners.add(listener);
                        return () => { readinessListeners.delete(listener); };
                    },
                } : {}),
                pluginTarget,
                surfaceTarget: mount?.target,
                mountInstanceKey: mount?.mountInstanceKey,
                launchInput: mount?.input,
                publishResourceEvent,
                notify: ({ requestId, message, severity }) => publishPresentationNotice({
                    key: `caller-hosted-html:${binding.serverId}:${requestId}`,
                    message,
                    severity,
                }),
            }),
            isHostOffline: () => readScopedHomeEndpointStatus(binding.serverId) === 'offline',
            lifetime: Object.freeze({
                isCurrent,
                onRetire: (listener: () => void) => {
                    const account = binding.onRetire(listener);
                    access.endings.add(listener);
                    return { dispose: () => { account.dispose(); access.endings.delete(listener); } };
                },
            }),
        });
    }, [mode, access, binding, execute, hostOrigin, admittedPluginTarget, admittedPluginServer, isContentForeign, isSessionOwned,
        isSessionReadable, admittedPluginMachine, readinessListeners, serverIdentityId, sessionId]);
    useUiSurfaceLifetimeEffect(() => {
        const followed = [sessionId, contentSessionId].filter((id): id is string => id != null);
        if (followed.length === 0) return;
        const read = () => ({ readable: isSessionReadable(), owned: isSessionOwned(), foreign: isContentForeign() });
        let known = read();
        return subscribeSessionsAccess(followed, serverId, () => {
            const now = read();
            const before = known;
            known = now;
            if (before.readable && !now.readable && !access.ended) {
                access.ended = true;
                for (const end of [...access.endings]) end();
                startAccessPeriod();
            }
            if (before.owned !== now.owned || before.foreign !== now.foreign) for (const listener of [...readinessListeners]) listener();
        });
    }, [access, contentSessionId, isContentForeign, isSessionOwned, isSessionReadable, readinessListeners, serverId, sessionId]);
    React.useLayoutEffect(() => {
        const previous = committed.current;
        if (binding && sessionId !== undefined
            && (runtime || previous?.binding === binding && previous.sessionId === sessionId)) {
            committed.current = { binding, sessionId, admission: runtime && mode !== null ? {
                mode, pluginTargetAvailable: admittedPluginTarget, pluginServerId: admittedPluginServer,
                pluginMachineId: admittedPluginMachine,
            } : null };
        } else {
            committed.current = null;
        }
        for (const listener of readinessListeners) listener();
    }, [admittedPluginMachine, admittedPluginServer, admittedPluginTarget, binding, mode, readyMode, readinessListeners, runtime, sessionCurrent, sessionId, sessionOwned, contentForeign]);

    return React.useMemo<CallerHostedHtmlRuntimeState>(() => {
        if (waitingReason) return { kind: 'waiting', runtime, reason: waitingReason };
        return runtime ? { kind: 'ready', runtime }
            : sessionAccessEnded ? HOSTED_HTML_ACCESS_ENDED : HOSTED_HTML_UNAVAILABLE;
    }, [runtime, sessionAccessEnded, waitingReason]);
}
