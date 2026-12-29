import * as React from 'react';

import { resolvePluginUiCallerHostedHtmlMountMethodsV1 } from '@happier-dev/protocol/plugins/ui';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';

import { readScopedHomeEndpointStatus } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import type { PluginUiProjectionCurrentness } from '@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness';
import { useSessionOwnedByViewer, useSessionViewShellSession } from '@/components/sessions/shell/sessionViewStableSession';
import { storage } from '@/sync/domains/state/storage';
import { resolveActionsSettingsV1FromState } from '@/sync/domains/settings/actionsSettings';
import { areAccountSettingsScopesEqual } from '@/sync/domains/settings/scope/accountSettingsScope';
import { resolveScopedPluginSettingsServerIdentity } from '@/sync/domains/plugins/settings/scopedPluginSettingsRuntime';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { usePluginSurfaceAccountEncryptionMode } from '@/components/plugins/surfaces/pluginSurfaceContext';

import { resolveHostedFrameHostOrigin } from '../framed/hostOrigin';
import type { CallerHostedHtmlRuntime } from './HostedHtmlSurfaceAdapter';
import { createSessionCallerHostedHtmlRequestController } from './sessionCallerHostedHtmlRequestController';
import { isHostedInlineDocumentFrameAvailable } from './hostedInlineDocumentFrameCapability';

/**
 * Who owns the document this HTML comes from, as its mounting host admitted it. `othersCanWrite` says someone besides
 * that owner can change it, so its HTML may be another person's even when the viewer is the owner.
 */
export type CallerHostedHtmlContentOwner = Readonly<{ othersCanWrite?: boolean }> & (
    | Readonly<{ kind: 'account'; accountId: string }>
    | Readonly<{ kind: 'session'; sessionId: string }>);

/** Current viewer adapter for caller-authored HTML; a bound Session retains its read guard. */
export function useSessionCallerHostedHtmlRuntime(
    serverId: string | null | undefined,
    sessionId: string | undefined,
    pluginRuntime?: PluginUiProjectionCurrentness,
    isSurfaceCurrent?: () => boolean,
    contentOwner?: CallerHostedHtmlContentOwner,
): CallerHostedHtmlRuntime | null {
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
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
    const sessionCurrent = sessionId === undefined || session?.access?.capabilities.readTranscript === true;
    const sessionCurrentRef = React.useRef(sessionCurrent);
    sessionCurrentRef.current = sessionCurrent;
    const sessionOwnedRef = React.useRef(session?.access?.role === 'owner');
    sessionOwnedRef.current = session?.access?.role === 'owner';
    const contentSessionId = contentOwner?.kind === 'session' ? contentOwner.sessionId : null;
    const contentSessionOwned = useSessionOwnedByViewer(contentSessionId, serverId);
    // Someone else owns or can write the containing surface: a surface or definition others can edit, another
    // Account's surface, or a Session the viewer does not own. Missing ownership fails closed, as it does for the target Session.
    const contentForeign = contentOwner?.othersCanWrite === true
        || (contentOwner?.kind === 'account' ? contentOwner.accountId !== binding?.accountId
            : contentOwner?.kind === 'session' && !contentSessionOwned);
    const contentForeignRef = React.useRef(contentForeign);
    contentForeignRef.current = contentForeign;
    const surfaceCurrentRef = React.useRef(isSurfaceCurrent);
    surfaceCurrentRef.current = isSurfaceCurrent;
    const hostOrigin = resolveHostedFrameHostOrigin();
    const resolveMode = React.useCallback(async (signal: AbortSignal) => {
        if (!binding?.isCurrent()) throw new Error('caller_account_unavailable');
        const account = await captureLazyActionAccountContext(binding.serverId, signal);
        try {
            if (account.accountId !== binding.accountId) throw new Error('caller_account_unavailable');
            return await account.resolveAccountMode();
        } finally {
            account.dispose();
        }
    }, [binding]);
    const accountMode = usePluginSurfaceAccountEncryptionMode({
        accountLifetime: binding,
        resolveMode,
    });
    const accountModeRef = React.useRef(accountMode);
    accountModeRef.current = accountMode;
    return React.useMemo<CallerHostedHtmlRuntime | null>(() => {
        if (!binding || accountMode.status !== 'ready' || !hostOrigin || !binding.isCurrent() || !sessionCurrent
            || !isHostedInlineDocumentFrameAvailable()) return null;
        const serverIdentityId = resolveScopedPluginSettingsServerIdentity(binding.serverId);
        if (serverIdentityId === null) return null;
        const isCurrent = () => binding.isCurrent() && accountModeRef.current === accountMode
            && sessionCurrentRef.current && surfaceCurrentRef.current?.() !== false;
        const fallbackProjection = pluginRuntimeRef.current?.pluginUiProjection ?? null;
        const pluginTarget = pluginTargetAvailable && fallbackProjection !== null ? {
            machineId: pluginMachineId ?? null,
            serverId: pluginServerId ?? null,
            get projection() {
                return pluginRuntimeRef.current?.pluginUiProjection ?? fallbackProjection;
            },
            isCurrent: () => isCurrent()
                && pluginRuntimeRef.current?.phase === 'current'
                && pluginRuntimeRef.current.interactionEnabled
                && (pluginRuntimeRef.current.serverId === null || areServerProfileIdentifiersEquivalent(pluginRuntimeRef.current.serverId, binding.serverId))
                && pluginRuntimeRef.current.machineId === pluginMachineId,
        } : null;
        return Object.freeze({
            serverIdentityId,
            accountId: binding.accountId,
            accountEncryptionMode: accountMode.mode,
            hostOrigin,
            admittedHostMethods: resolvePluginUiCallerHostedHtmlMountMethodsV1({ pluginTargetAvailable: pluginTarget !== null }),
            createRequestController: (publishResourceEvent, mount) => createSessionCallerHostedHtmlRequestController({
                sessionId,
                serverId: binding.serverId,
                serverIdentityId,
                accountId: binding.accountId,
                executeHostAction: execute,
                isAccountCurrent: isCurrent,
                isSessionCurrent: () => sessionCurrentRef.current,
                isSessionOwned: () => sessionOwnedRef.current,
                isContentForeign: () => contentForeignRef.current || mount?.contentFromAnotherPerson === true,
                boardActionContentWrittenByViewer: mount?.boardActionContentWrittenByViewer,
                readActionsSettings: async signal => {
                    signal?.throwIfAborted();
                    const state = storage.getState();
                    if (areAccountSettingsScopesEqual(state.settingsScope, binding.scope)) {
                        return resolveActionsSettingsV1FromState(state);
                    }
                    const account = await captureLazyActionAccountContext(binding.serverId, signal);
                    try {
                        if (account.accountId !== binding.accountId) throw new Error('caller_account_unavailable');
                        const settings = await account.readSettings();
                        return normalizeActionsSettingsV1(settings.actionsSettingsV1);
                    } finally { account.dispose(); }
                },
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
                onRetire: binding.onRetire,
            }),
        });
    }, [accountMode, binding, execute, hostOrigin, pluginTargetAvailable, pluginServerId,
        pluginMachineId, sessionCurrent, sessionId]);
}
