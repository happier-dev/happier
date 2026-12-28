import * as React from 'react';
import type { ConnectedServiceSessionSelection } from '@happier-dev/agents';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { useAgentInstallJob } from '@/agents/machineAgents/installJobs/useAgentInstallJob';
import { useAgentSignIn } from '@/agents/machineAgents/signIn/useAgentSignIn';
import type { MachineAgent } from '@/agents/machineAgents/machineAgentTypes';
import { useMachineAgent, useRefreshMachineAgents } from '@/agents/machineAgents/useMachineAgents';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';

import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { presentConnectSheet } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { resolveQualifiedConnectedAccountServiceKey } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { captureServerProfileScopeResolver } from '@/sync/domains/server/serverProfiles';
import { requestOpenExternalUrl as openExternalUrl } from '@/utils/url/requestOpenExternalUrl';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { useConnectedAccountPurposeDefaults } from '@/hooks/server/connectedServices/useConnectedAccountPurposeDefaults';
import { alertConnectedServiceSettingsFailure } from '@/components/settings/connectedServices/connectedServiceSettingsErrors';
import { t } from '@/text';
import { canManageMachine } from '@/sync/domains/machines/canManageMachine';
import { useMachineField, useServerScopedMachine } from '@/sync/store/hooks';
import { readOtherMachineOwner, reviewMachineSignInLaunch } from '@/components/machines/setup/machineSignInScope';

import { AgentSetupFormView, type AgentSetupFormHandlers } from './AgentSetupFormView';
import { useAgentSignInTerminalHost } from './signInTerminalHost';
import { showAgentSignInTerminalSheet } from './AgentSignInTerminalSheet';
import { canPerformMachineAgentAction, resolveAgentSetupPhase } from './machineAgentPresentation';
import { buildAgentSetupCredentialIntents } from './agentSetupCredentialIntents';

export type AgentSetupFormProps = Readonly<{
    serverId: string;
    machineId: string;
    machineName: string;
    agentId: string;
    definitionId?: string;
    layout: 'full' | 'compact';
    agent?: MachineAgent | null;
    onSelectSessionAccount?: (...args: Parameters<AgentSetupFormHandlers['onUseService']>) => Promise<void>;
    /** Ready: start a session with this agent here. */
    onStartSession?: (agent: MachineAgent) => void;
    onSetUpAnother?: () => void;
    /** A connected service to connect first (the surface's own connect flow: Settings → Connected services, the Home panel). */
    onConnectService?: (serviceId: string) => void;
    /** A surface floating over the page closes before the form routes away from it. */
    onLeave?: () => void;
    /** A companion surface can reload its own inventory after an explicit installation check. */
    onInstallationChecked?: () => void;
    testID: string;
}>;

/**
 * The one agent-setup form, wired to its owners (lab `agent-setup`): the machine's inventory
 * (`useMachineAgent`), the daemon install job (`useAgentInstallJob`) and the native sign-in
 * (`useAgentSignIn`). Every surface — the machine's Agents section, Settings → Agents, the engine
 * popover, Home — renders this with its layout; none re-derives the state.
 */
export const AgentSetupForm = React.memo(function AgentSetupForm(props: AgentSetupFormProps) {
    const target = { serverId: props.serverId, machineId: props.machineId, agentId: props.agentId, definitionId: props.definitionId };
    const inventoryAgent = useMachineAgent({ ...target, enabled: props.agent === undefined });
    const agent = props.agent === undefined ? inventoryAgent : props.agent;
    const canManage = useServerScopedMachine(props.serverId, props.machineId, canManageMachine);
    const installJob = useAgentInstallJob(target);
    const refreshMachine = useRefreshMachineAgents(props.serverId);
    const terminalHost = useAgentSignInTerminalHost();
    const hostUser = useMachineField(props.machineId, 'metadata', 'username', { serverId: props.serverId }) ?? null;
    const owner = useServerScopedMachine(props.serverId, props.machineId, readOtherMachineOwner);
    const router = useRouter();
    const { mutateDefaults, execution } = useConnectedAccountPurposeDefaults(props.serverId);
    const agentRef = React.useRef(agent);
    agentRef.current = agent;

    const openTerminal = React.useCallback(() => {
        const current = agentRef.current;
        if (!current) return;
        const terminalTarget = {
            serverId: props.serverId,
            machineId: props.machineId,
            machineName: props.machineName,
            agentId: props.agentId,
            definitionId: props.definitionId,
            agentTitle: current.title,
        };
        if (terminalHost) terminalHost.open(terminalTarget);
        else showAgentSignInTerminalSheet(terminalTarget);
    }, [props.agentId, props.definitionId, props.machineId, props.machineName, props.serverId, terminalHost]);
    const selectCredential = React.useCallback(async (serviceId: string | null, selection?: ConnectedServiceSessionSelection) => {
        const current = agentRef.current;
        if (!current || !execution.isCurrent()) return false;
        for (const intent of buildAgentSetupCredentialIntents({ agent: current, machineId: props.machineId, serviceId, selection })) {
            if (!await mutateDefaults(intent)) return false;
        }
        return execution.isCurrent();
    }, [execution.isCurrent, mutateDefaults, props.machineId]);
    const credentialFailure = React.useCallback((error: unknown) => {
        if (!execution.isCurrent()) return;
        alertConnectedServiceSettingsFailure(error);
    }, [execution.isCurrent]);

    const launchNativeSignIn = React.useCallback(async () => {
        try {
            // Session setup has already chosen native sign-in. Machine setup saves that default here.
            const mayStart = props.onSelectSessionAccount ? execution.isCurrent() : await selectCredential(null);
            if (!mayStart) return false;
            openTerminal();
            return true;
        } catch (error) {
            credentialFailure(error);
            return false;
        }
    }, [credentialFailure, execution.isCurrent, openTerminal, props.onSelectSessionAccount, selectCredential]);
    const agentTitle = agent?.title ?? props.agentId;
    const reviewNativeSignInLaunch = React.useMemo(() => reviewMachineSignInLaunch({ tool: agentTitle, account: agentTitle,
        machine: props.machineName, hostUser, owner, onLaunch: launchNativeSignIn }), [agentTitle, hostUser, launchNativeSignIn, owner, props.machineName]);
    const signIn = useAgentSignIn(target, { reviewNativeSignInLaunch });

    const install = React.useCallback((intent: 'install' | 'update' | 'uninstall') => {
        const current = agentRef.current;
        if (!current || !canPerformMachineAgentAction(current, intent, canManage)) return;
        // The form itself reviews the install and any vendor-recipe consent; its press confirms.
        fireAndForget(installJob.start(intent), { tag: 'AgentSetupForm.install' });
    }, [canManage, installJob]);

    const handlers = React.useMemo((): AgentSetupFormHandlers => ({
        onInstall: () => install('install'),
        onRetry: () => {
            if (agentRef.current?.job?.readFailure) fireAndForget(installJob.refresh(), { tag: 'AgentSetupForm.refreshJob' });
            else install(agentRef.current?.job?.intent ?? 'install');
        },
        onCancelInstall: () => { if (!agentRef.current || !canPerformMachineAgentAction(agentRef.current, 'cancel', canManage)) return; fireAndForget(installJob.cancel(), { tag: 'AgentSetupForm.cancel' }); },
        onCheckAgain: () => {
            const phase = agentRef.current && resolveAgentSetupPhase(agentRef.current);
            const check = phase === 'manualInstall' || phase === 'installFailed'
                ? refreshMachine(props.machineId, props.onInstallationChecked) : signIn.checkAgain();
            fireAndForget(check, { tag: 'AgentSetupForm.checkAgain' });
        },
        onOpenGuide: (url) => { fireAndForget(openExternalUrl(url), { tag: 'AgentSetupForm.guide' }); },
        onUseService: (serviceId, selection) => {
            fireAndForget((async () => {
                if (!props.onSelectSessionAccount) {
                    await selectCredential(serviceId, selection);
                    return;
                }
                if (!execution.isCurrent()) return;
                await props.onSelectSessionAccount(serviceId, selection);
                props.onLeave?.();
            })(), { tag: 'AgentSetupForm.selectCredential', onError: credentialFailure });
        },
        onConnectService: (serviceId) => {
            // Connecting is the connected-services owner's flow; surfaces with it in place pass it in.
            if (props.onConnectService) props.onConnectService(serviceId);
            else {
                props.onLeave?.();
                const serviceKey = resolveQualifiedConnectedAccountServiceKey(serviceId);
                const service = serviceKey ? parseQualifiedPluginContributionKey(serviceKey) : null;
                if (service) {
                    fireAndForget(presentConnectSheet({
                        scope: execution.binding?.scope ?? null,
                        service,
                        intent: 'link',
                        initialMachineTarget: {
                            serverIdentityId: captureServerProfileScopeResolver()(props.serverId),
                            machineId: props.machineId,
                        },
                    }), { tag: 'AgentSetupForm.connectService' });
                } else {
                    router.push(`${SETTINGS_ROUTES.connectedServices}/${encodeURIComponent(serviceId)}` as never);
                }
            }
        },
        onOpenNativeSignIn: (launchId) => {
            fireAndForget(signIn.start(launchId), { tag: 'AgentSetupForm.signIn' });
        },
        onShowTerminal: openTerminal,
        onCancelSignIn: () => {
            fireAndForget((async () => {
                const result = await signIn.cancel();
                if (!result || result.ok) terminalHost?.close({ serverId: props.serverId, machineId: props.machineId, agentId: props.agentId, definitionId: props.definitionId });
            })(), { tag: 'AgentSetupForm.cancelSignIn' });
        },
        ...(props.onStartSession ? { onStartSession: () => { if (agentRef.current) props.onStartSession?.(agentRef.current); } } : {}),
        ...(props.onSetUpAnother ? { onSetUpAnother: props.onSetUpAnother } : {}),
    }), [canManage, credentialFailure, execution.binding, execution.isCurrent, install, installJob, openTerminal, props.agentId, props.definitionId, props.machineId, props.onConnectService, props.onInstallationChecked, props.onLeave, props.onSelectSessionAccount, props.onSetUpAnother, props.onStartSession, props.serverId, refreshMachine, router, selectCredential, signIn, terminalHost]);

    if (!agent) return null;
    return (
        <AgentSetupFormView
            testID={props.testID}
            agent={agent}
            canManage={canManage}
            machineName={props.machineName}
            layout={props.layout}
            session={signIn}
            handlers={handlers}
        />
    );
});
