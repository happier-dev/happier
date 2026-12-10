import { formatAgentLikeIdForDisplay } from '@/agents/catalog/formatAgentLikeIdForDisplay';
import * as React from 'react';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import type { SessionTerminalWorkspaceV1 } from '@happier-dev/protocol/terminal/workspace';

import { getAgentCore } from '@/agents/catalog/catalog';
import { useSessionMachineTarget } from '@/components/sessions/model/useSessionMachineTarget';
import { parseSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { getStorage, useStorage } from '@/sync/domains/state/storage';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { useMachineDisplayNamesById, useServerScopedMachine } from '@/sync/store/hooks';
import type { Machine, Session } from '@/sync/domains/state/storageTypes';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';

import { resolveSessionTerminalIdentity } from '../sessionTerminalMode';
import { useTerminalSurfaceSummaries } from '../terminalSurfaceSummary';
import {
    describeSessionTerminalTabs,
    type SessionTerminalDescribeContext,
    type SessionTerminalTabDescriptor,
} from './describeSessionTerminal';

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The agent is showing a dialog inside its own terminal: a pending AskUserQuestion request that
 * declares the attached-terminal notice (the same `happierDialog.mode === 'notice'` the chat card
 * reads). Agent-neutral: the dialog declaration, not an agent id, decides it.
 */
export function selectSessionAgentAsksInTerminal(session: Pick<Session, 'agentState'> | null | undefined): boolean {
    const requests = session?.agentState?.requests;
    if (!requests) return false;
    return Object.values(requests).some((request) => (
        request?.tool === 'AskUserQuestion'
        && isRecord(request.arguments)
        && isRecord(request.arguments.happierDialog)
        && request.arguments.happierDialog.mode === 'notice'
    ));
}

function selectSession(state: { sessions: Record<string, Session | undefined> }, sessionId: string, serverId: string | null): Session | null {
    const session = state.sessions[sessionId];
    if (!session) return null;
    if (serverId && !areServerProfileIdentifiersEquivalent(session.serverId, serverId)) return null;
    return session;
}

function selectMachineDisplayName(machine: Machine | null): string | null {
    return machine ? getMachineDisplayName(machine) || null : null;
}

/** The session facts a terminal's description needs, each selected as a primitive. */
export function useSessionTerminalDescribeContext(sessionId: string, serverId: string | null): SessionTerminalDescribeContext {
    const useStore = getStorage();
    const sessionScope = React.useMemo(() => ({ sessions: [sessionId] }), [sessionId]);
    const agentId = useStorage((state) => {
        const session = selectSession(state as never, sessionId, serverId);
        return session ? readSessionPresentationAgentId(session) : null;
    }, sessionScope);
    const agentAsking = useStorage((state) => selectSessionAgentAsksInTerminal(selectSession(state as never, sessionId, serverId)), sessionScope);
    const agentTerminalHost = useStorage((state) => {
        const session = selectSession(state as never, sessionId, serverId);
        const mode = session ? readSessionOwnerMetadataView(session)?.terminal?.mode : undefined;
        return typeof mode === 'string' && mode !== 'plain' ? mode : null;
    }, sessionScope);
    const machineTarget = useSessionMachineTarget(sessionId, serverId);
    const sessionMachineId = machineTarget?.machineId ?? null;
    const sessionMachineName = useServerScopedMachine(serverId, sessionMachineId, selectMachineDisplayName);
    const machineName = React.useCallback((machineId: string) => {
        if (machineId === sessionMachineId && sessionMachineName !== null) return sessionMachineName;
        const machine = resolveServerScopedMachine(useStore.getState(), serverId, machineId);
        return selectMachineDisplayName(machine);
    }, [serverId, sessionMachineId, sessionMachineName, useStore]);
    return React.useMemo(() => {
        const agentCore = agentId ? getAgentCore(agentId) : null;
        return {
            agentId,
            agentName: agentCore ? formatAgentLikeIdForDisplay(agentCore.id) : null,
            agentAsking,
            agentTerminalHost,
            sessionMachineId,
            sessionMachineName,
            machineName,
        };
    }, [agentAsking, agentId, agentTerminalHost, machineName, sessionMachineId, sessionMachineName]);
}

/**
 * Every tab of a session's terminal workspace, described from the layout (what is open) and each
 * terminal's last-known summary (what it is doing). The strip, the list view and Jump all read this,
 * so a tab says the same thing everywhere.
 */
export function useSessionTerminalTabDescriptors(input: Readonly<{
    sessionId: string;
    scopeId: string;
    workspace: SessionTerminalWorkspaceV1;
    context: SessionTerminalDescribeContext;
}>): readonly SessionTerminalTabDescriptor[] {
    const { sessionId, scopeId, workspace, context } = input;
    const scopeServerId = useSessionTerminalScopeServerId(scopeId);
    const terminalKeys = React.useMemo(() => workspace.tabs.flatMap((tab) => tab.terminals.map((terminal) => (
        resolveSessionTerminalIdentity({ sessionId, scopeId, terminal }).terminalKey
    ))), [scopeId, sessionId, workspace.tabs]);
    const tabMachineIds = React.useMemo(() => workspace.tabs.flatMap((tab) => tab.terminals.flatMap((terminal) => (
        'machineId' in terminal.target && typeof terminal.target.machineId === 'string'
            ? [terminal.target.machineId]
            : []
    ))), [workspace.tabs]);
    const tabMachineNames = useMachineDisplayNamesById(tabMachineIds, { serverId: scopeServerId ?? undefined });
    const resolvedContext = React.useMemo<SessionTerminalDescribeContext>(() => (
        tabMachineIds.length === 0
            ? context
            : {
                ...context,
                machineName: (machineId: string) => tabMachineNames[machineId] ?? context.machineName(machineId),
            }
    ), [context, tabMachineIds.length, tabMachineNames]);
    const summaries = useTerminalSurfaceSummaries(terminalKeys);
    return React.useMemo(
        () => describeSessionTerminalTabs(workspace.tabs, summaries, resolvedContext),
        [resolvedContext, summaries, workspace.tabs],
    );
}

export function useSessionTerminalScopeServerId(scopeId: string): string | null {
    return parseSessionPaneScopeId(scopeId)?.address?.serverId ?? null;
}
