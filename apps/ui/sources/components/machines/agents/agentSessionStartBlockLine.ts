import type { MachineAgent } from '@/agents/machineAgents/machineAgentTypes';
import type { SessionInstrumentStripConnectionStatus, SessionInstrumentStripLineAction } from '@/components/sessions/agentInput/instrumentStrip';
import { t } from '@/text';

import { resolveAgentSessionStartBlock } from './machineAgentPresentation';

/** The composer's one-line state when the chosen agent cannot start on the chosen machine, with its ways forward. */
export type AgentSessionStartBlockLine = Readonly<{
    text: string;
    code?: NonNullable<ReturnType<typeof resolveAgentSessionStartBlock>>
        | NonNullable<MachineAgent['signIn']['connectedAccountFailure']>['code'];
    /** The longer reason behind the short sentence (shown as the line's tooltip). */
    detail?: string;
    /** The sentence names the place, so a phone wraps it rather than cutting that off. */
    wrapText?: boolean;
    action?: SessionInstrumentStripLineAction;
    secondaryAction?: SessionInstrumentStripLineAction;
    detailsAction?: SessionInstrumentStripLineAction;
}>;

/** The line as the status strip draws it, the same above New Session's composer and above an editor's own controls. */
export function presentAgentSessionStartBlockLine(line: AgentSessionStartBlockLine,
    colors: Readonly<{ foreground: string; textForeground: string }>): SessionInstrumentStripConnectionStatus {
    const { text, detail, wrapText, action, secondaryAction, detailsAction } = line;
    // A sentence that wraps keeps a readable width on a phone; its actions go below it.
    return { text, detail, wrapText, wrapAction: wrapText, action, secondaryAction, detailsAction, isPulsing: false, color: colors.textForeground, dotColor: colors.foreground };
}

/**
 * Why the chosen agent can't start on the chosen machine, said once on the composer's status line (lab
 * `agent-setup` ST "session start"). Not on the machine → Set up; signed out → a healthy connected
 * account's one-tap switch leads and Sign in is the second way forward. An agent that can't run in the chosen
 * place leads to another agent, since setting it up wouldn't help. Null when the agent can start.
 */
export function resolveAgentSessionStartBlockLine(params: Readonly<{
    agent: MachineAgent | null;
    /** The start installs a missing agent itself (see `useStartInstallsAgent`). */
    startInstallsAgent?: boolean;
    hasPresetCredential?: boolean;
    machineName: string;
    /** Omitted while the consumer's setup destination is unresolved; the action stays visible but disabled. */
    onSetUp?: (agent: MachineAgent) => void;
    connectedServicesRecoveryAction?: SessionInstrumentStripLineAction | null;
    placeRefusal?: Readonly<{ text: string; onChooseAgent: () => void }> | null;
}>): AgentSessionStartBlockLine | null {
    if (params.placeRefusal) return { text: params.placeRefusal.text, wrapText: true, action: {
        label: t('session.composerBanners.promptLink.chooseAgent'),
        onPress: params.placeRefusal.onChooseAgent, testID: 'new-session-agent-blocker.action',
    } };
    const block = resolveAgentSessionStartBlock(params.agent, params);
    const agent = params.agent;
    if (!block || !agent) return null;
    const setUp: SessionInstrumentStripLineAction = {
        label: block === 'notInstalled' ? t('machineAgents.setUp') : t('machineAgents.actionSignIn'),
        onPress: () => params.onSetUp?.(agent),
        disabled: !params.onSetUp,
        testID: 'new-session-agent-blocker.action',
    };
    const recovery = block === 'signedOut' ? params.connectedServicesRecoveryAction ?? null : null;
    if (block === 'signedOut' && agent.signIn.connectedAccountFailure) {
        return {
            code: agent.signIn.connectedAccountFailure.code,
            text: t('connectedServices.diagnostics.status.connected_service_credential_reconnect_required'),
            detail: t('connectedServices.diagnostics.body.connected_service_credential_reconnect_required'),
            action: recovery ?? { ...setUp, label: t('connectedServices.detail.actions.reconnect'), disabled: true },
        };
    }
    return {
        code: block,
        // The line says the cause once and short (it stays one line on a phone, where the machine chip sits
        // right below it); which machine, and what to do about it, is its detail.
        text: block === 'notInstalled'
            ? t('machineAgents.blockNotInstalledShort', { agent: agent.title })
            : t('machineAgents.blockSignedOutShort', { agent: agent.title }),
        detail: block === 'notInstalled'
            ? `${t('machineAgents.blockNotInstalled', { agent: agent.title, machine: params.machineName })} ${t('machineAgents.blockSetUpToStart')}`
            : t('machineAgents.blockSignedOut', { agent: agent.title, machine: params.machineName }),
        // A healthy connected account is one tap and immediate, so it leads; setting up or signing in
        // natively stays as the second way forward.
        action: recovery ?? setUp,
        secondaryAction: recovery ? setUp : undefined,
    };
}
