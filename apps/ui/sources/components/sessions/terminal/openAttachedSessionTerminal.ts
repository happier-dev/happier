import * as React from 'react';

import { resolveAttachedSessionTerminalRefusal, type AttachedSessionTerminalRefusal } from '@/agents/registry/registryUiBehavior';
import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { useSessionMachineTarget } from '@/components/sessions/model/useSessionMachineTarget';
import { useReadSessionCockpitChromeRegistration } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { useStorage, useServerScopedMachine } from '@/sync/domains/state/storage';

import { openEmbeddedTerminalInDockLocation } from './embeddedTerminalDocking';
import { setSessionTerminalMode } from './sessionTerminalMode';
import { useSessionTerminalAvailability, type TerminalDisabledReason } from './useSessionTerminalAvailability';
import { machineRunsSessionsWithoutTerminalHost } from '@/sync/domains/settings/terminalSettings';
import type { Machine, Session } from '@/sync/domains/state/storageTypes';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { t } from '@/text';
import { useDestinationPaneScopeId } from '@/components/appShell/workspace/DestinationInstanceHost';

export type AttachedSessionTerminalUnavailableReason =
    | 'missing_session'
    | AttachedSessionTerminalRefusal
    | 'separate_users'
    | 'missing_machine'
    | TerminalDisabledReason
    | 'cli_update_required';

/**
 * The pane's + menu explains unavailable Agent terminals. Chat cards omit these explanations
 * when they have no Agent terminal action to offer.
 */
export function resolveAttachedTerminalUnavailableMessage(
    reason: AttachedSessionTerminalUnavailableReason | null,
    options?: Readonly<{ includeNotAttachable?: boolean }>,
): string | null {
    switch (reason) {
        case 'open_in_herdr':
            return t('tools.askUserQuestion.attachedTerminalNotice.openInHerdr');
        case 'missing_machine':
            return t('terminalEmbedded.errors.missingMachineTarget');
        case 'terminal_disabled_local':
            return t('terminalEmbedded.errors.disabledLocal');
        case 'terminal_disabled_server':
            return t('terminalEmbedded.errors.disabledServer');
        case 'terminal_disabled_unavailable':
            return t('terminalEmbedded.errors.disabledUnavailable');
        case 'cli_update_required':
            return t('deps.ui.notAvailableUpdateCli');
        case 'session_not_attachable':
            return options?.includeNotAttachable ? t('terminalWorkspace.agentNotAttachable') : null;
        case 'session_inactive':
            return options?.includeNotAttachable ? t('terminalEmbedded.errors.sessionNotRunning') : null;
        case 'terminal_host_unavailable':
            return options?.includeNotAttachable ? t('newSession.terminalHostUnavailableTitle') : null;
        case 'separate_users':
            return options?.includeNotAttachable ? t('terminalWorkspace.agentSeparateUsers') : null;
        default:
            return null;
    }
}

const EMPTY_SESSION_IDS: readonly string[] = [];
const SELECT_NO_PANE_STATE = () => null;
const selectDaemonTerminalSessionAttachSupported = (machine: Machine | null): boolean => (
    machine?.metadata?.daemonTerminalSessionAttachSupported === true
);

const selectMachineHasNoTerminalHost = (machine: Machine | null): boolean => machineRunsSessionsWithoutTerminalHost(machine?.metadata);

export function useOpenAttachedSessionTerminal(sessionId: string | null, serverId?: string | null, suppliedSession?: Session | null): Readonly<{
    available: boolean;
    unavailableReason: AttachedSessionTerminalUnavailableReason | null;
    open: () => void;
}> {
    const normalizedSessionId = sessionId?.trim() ?? '';
    const normalizedServerId = serverId?.trim() || null;
    const pane = useAppPaneScope(useDestinationPaneScopeId(createSessionPaneScopeId(normalizedSessionId, normalizedServerId)), SELECT_NO_PANE_STATE);
    const readCockpitChrome = useReadSessionCockpitChromeRegistration();
    // Subscription width: this hook feeds `SessionHeaderRightElement`, whose
    // `onSelectExtraItem` identity gates `SessionHeaderActionMenu`'s comparator. Subscribing
    // to the whole `Session` record re-rendered the header chrome on every turn-lifecycle
    // field a send touches (thinking, agentState, agentStateVersion, updatedAt, seq), none of
    // which can change attachability. Select the decision itself, not the record.
    const sessionScope = React.useMemo(
        () => ({ sessions: normalizedSessionId ? [normalizedSessionId] : EMPTY_SESSION_IDS }),
        [normalizedSessionId],
    );
    const sessionAttachability = useStorage((state): 'missing_session' | AttachedSessionTerminalRefusal | null => {
        if (!normalizedSessionId) return 'missing_session';
        const suppliedSessionMatches = suppliedSession?.id === normalizedSessionId
            && (!normalizedServerId || areServerProfileIdentifiersEquivalent(suppliedSession.serverId, normalizedServerId));
        const session = suppliedSessionMatches ? suppliedSession : state.sessions[normalizedSessionId];
        if (!session || (normalizedServerId && !areServerProfileIdentifiersEquivalent(session.serverId, normalizedServerId))) return 'missing_session';
        return resolveAttachedSessionTerminalRefusal(session);
    }, sessionScope);
    const machineTarget = useSessionMachineTarget(normalizedSessionId, normalizedServerId);
    const daemonTerminalSessionAttachSupported = useServerScopedMachine(
        normalizedServerId,
        machineTarget?.machineId ?? '',
        selectDaemonTerminalSessionAttachSupported,
    );
    const machineHasNoTerminalHost = useServerScopedMachine(normalizedServerId, machineTarget?.machineId ?? '', selectMachineHasNoTerminalHost);
    const terminalAvailability = useSessionTerminalAvailability(normalizedServerId);
    const unavailableReason: AttachedSessionTerminalUnavailableReason | null = sessionAttachability !== null
        ? (sessionAttachability === 'session_not_attachable' || sessionAttachability === 'terminal_host_unavailable') && machineHasNoTerminalHost ? 'separate_users' : sessionAttachability
        : !machineTarget
            ? 'missing_machine'
            : terminalAvailability.terminalDisabledReason
                ?? (!daemonTerminalSessionAttachSupported
                    ? 'cli_update_required'
                    : null);
    const available = unavailableReason === null;
    const open = React.useCallback(() => {
        if (!available) return;
        setSessionTerminalMode(normalizedSessionId, 'session_attach', normalizedServerId, pane.scopeId);
        const cockpitChrome = readCockpitChrome();
        if (
            cockpitChrome?.sessionId === normalizedSessionId
            && (!normalizedServerId || areServerProfileIdentifiersEquivalent(cockpitChrome.serverId, normalizedServerId))
            && cockpitChrome.terminalTabAvailable
        ) {
            cockpitChrome.switchSurface('terminal');
            return;
        }
        openEmbeddedTerminalInDockLocation({ pane, dockLocation: terminalAvailability.dockLocation });
    }, [available, readCockpitChrome, normalizedSessionId, normalizedServerId, pane, terminalAvailability.dockLocation]);
    return React.useMemo(() => ({ available, unavailableReason, open }), [available, open, unavailableReason]);
}
