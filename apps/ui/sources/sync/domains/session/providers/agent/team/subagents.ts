import {
    hasAgentTeamFlavor,
    isAgentTeamActiveTeamFallbackSubagentSpawnToolName,
    messagesContainAgentTeamToolSignal,
} from './descriptor';
import type {
    AgentTeamMessage,
    AgentTeamSessionProviderDescriptor,
    AgentTeamSessionSubagent,
    AgentTeamToolCallMessage,
} from './types';
import {
    deriveAgentTeamSpawnedTeammateFromTaskToolInput,
    deriveAgentTeamSpawnedTeammateFromTaskToolResult,
    deriveAgentTeamParticipants,
} from './participants';

import {
    deriveAgentTeamHintFromParticipantMessages,
    deriveAgentTeamHintFromSubagentMessages,
} from './hints';

type HistoricalAgentTeamMember = {
    teamId: string | null;
    memberId: string;
    memberLabel?: string;
    memberColor?: string;
    toolMessageRouteId?: string;
    toolId?: string;
    sidechainId?: string;
    updatedAtMs?: number;
    routePriority?: number;
};

type ActiveAgentTeamMember = Readonly<{
    memberId: string;
    memberLabel?: string;
    memberColor?: string;
}>;

function readNonEmptyString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function coerceSpawnedTeammate(record: unknown): {
    teamId: string;
    memberId: string;
    memberLabel?: string;
    memberColor?: string;
} | null {
    if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
    const value = record as Record<string, unknown>;
    const teamId = readNonEmptyString(value.team_name) ?? readNonEmptyString(value.teamId);
    if (!teamId) return null;

    const memberId =
        readNonEmptyString(value.agent_id)
        ?? readNonEmptyString(value.teammate_id)
        ?? readNonEmptyString(value.agentId);
    if (memberId) {
        return {
            teamId,
            memberId,
            ...(readNonEmptyString(value.name) ? { memberLabel: readNonEmptyString(value.name)! } : {}),
            ...(readNonEmptyString(value.color) ? { memberColor: readNonEmptyString(value.color)! } : {}),
        };
    }

    const memberLabel =
        readNonEmptyString(value.name)
        ?? readNonEmptyString(value.recipient)
        ?? readNonEmptyString(value.target);
    if (!memberLabel) return null;
    return {
        teamId,
        memberId: memberLabel.includes('@') ? memberLabel : `${memberLabel}@${teamId}`,
        memberLabel,
        ...(readNonEmptyString(value.color) ? { memberColor: readNonEmptyString(value.color)! } : {}),
    };
}

function mergeHistoricalMember(
    earlier: HistoricalAgentTeamMember | undefined,
    later: HistoricalAgentTeamMember,
): HistoricalAgentTeamMember {
    if (!earlier) return later;
    const route = (later.routePriority ?? 0) > (earlier.routePriority ?? 0) ? later : earlier;
    return {
        ...later,
        memberLabel: later.memberLabel ?? earlier.memberLabel,
        memberColor: later.memberColor ?? earlier.memberColor,
        toolMessageRouteId: route.toolMessageRouteId,
        toolId: route.toolId ?? earlier.toolId,
        sidechainId: route.sidechainId ?? earlier.sidechainId,
        updatedAtMs: later.updatedAtMs ?? earlier.updatedAtMs,
        routePriority: route.routePriority,
    };
}

export function deriveAgentTeamSubagents(params: Readonly<{
    descriptor: AgentTeamSessionProviderDescriptor;
    flavor: string | null;
    messages: readonly AgentTeamMessage[];
}>): readonly AgentTeamSessionSubagent[] {
    const hasToolSignal = messagesContainAgentTeamToolSignal(params.descriptor, params.messages);
    if (!hasAgentTeamFlavor(params.descriptor, params.flavor) && !hasToolSignal) return [];

    const historicalMembers = new Map<string, HistoricalAgentTeamMember>();
    const snapshot = deriveAgentTeamParticipants({
        descriptor: params.descriptor,
        messages: params.messages,
        onSpawn: (message, teamId, result, input) => {
            const usesActiveTeamFallback = isAgentTeamActiveTeamFallbackSubagentSpawnToolName(params.descriptor, message.tool.name);
            const inputRecord = asRecord(message.tool.input);
            const unnamedMember = usesActiveTeamFallback && !readNonEmptyString(inputRecord?.team_name)
                && !readNonEmptyString(inputRecord?.teamId) ? readNonEmptyString(inputRecord?.name) : null;
            const spawned = result
                ?? coerceSpawnedTeammate(asRecord(message.tool.result)?.tool_use_result)
                ?? coerceSpawnedTeammate(message.tool.result)
                ?? coerceSpawnedTeammate(inputRecord)
                ?? (unnamedMember && teamId ? coerceSpawnedTeammate({ ...inputRecord, team_name: teamId }) : null)
                ?? (unnamedMember ? { teamId: null, memberId: unnamedMember, memberLabel: unnamedMember,
                    memberColor: readNonEmptyString(inputRecord?.color) ?? undefined } : null);
            if (!spawned) return;
            const key = `${spawned.teamId ?? ''}:${spawned.memberId}`;
            const toolId = readNonEmptyString(message.tool.id) ?? undefined;
            historicalMembers.set(key, mergeHistoricalMember(historicalMembers.get(key), {
                ...spawned,
                toolMessageRouteId: message.id,
                toolId,
                sidechainId: toolId,
                updatedAtMs: message.createdAt,
                routePriority: result ? 4 : usesActiveTeamFallback ? 2 : input ? 3 : 1,
            }));
        },
    });
    const participantHint = !hasToolSignal ? deriveAgentTeamHintFromParticipantMessages(params.messages) : null;
    const subagentHint = deriveAgentTeamHintFromSubagentMessages(params.messages);
    const activeTeamId = snapshot.teamId ?? subagentHint?.teamId ?? participantHint?.teamId ?? null;
    const activeMembersByKey = new Map<string, ActiveAgentTeamMember>();
    for (const member of snapshot.members) {
        activeMembersByKey.set(member.memberId, member);
    }
    if (subagentHint && (!activeTeamId || subagentHint.teamId === activeTeamId)) {
        for (const member of subagentHint.members) {
            if (activeMembersByKey.has(member.memberId) || snapshot.isMemberTerminated(activeTeamId, member.memberId)) continue;
            activeMembersByKey.set(member.memberId, {
                memberId: member.memberId,
                ...(member.memberLabel ? { memberLabel: member.memberLabel } : {}),
            });
        }
    }
    if (participantHint && (!activeTeamId || participantHint.teamId === activeTeamId)) {
        for (const member of participantHint.members) {
            if (activeMembersByKey.has(member.memberId) || snapshot.isMemberTerminated(activeTeamId, member.memberId)) continue;
            activeMembersByKey.set(member.memberId, {
                memberId: member.memberId,
                ...(member.memberLabel ? { memberLabel: member.memberLabel } : {}),
            });
        }
    }
    for (const [key, member] of historicalMembers) {
        if (member.teamId !== null) continue;
        historicalMembers.delete(key);
        if (!activeTeamId) continue;
        const memberId = member.memberId.includes('@') ? member.memberId : `${member.memberId}@${activeTeamId}`;
        const resolved: HistoricalAgentTeamMember = { ...member, teamId: activeTeamId, memberId };
        const resolvedKey = `${activeTeamId}:${memberId}`;
        const later = historicalMembers.get(resolvedKey);
        historicalMembers.set(resolvedKey, later ? mergeHistoricalMember(resolved, later) : resolved);
    }

    for (const activeMember of activeMembersByKey.values()) {
        if (!activeTeamId) continue;
        const key = `${activeTeamId}:${activeMember.memberId}`;
        if (historicalMembers.has(key)) continue;
        historicalMembers.set(key, {
            teamId: activeTeamId,
            memberId: activeMember.memberId,
            memberLabel: activeMember.memberLabel,
            memberColor: activeMember.memberColor,
        });
    }

    return Array.from(historicalMembers.values(), (member) => {
        const teamId = member.teamId;
        if (teamId === null) return null;
        const active = teamId === activeTeamId ? activeMembersByKey.get(member.memberId) : undefined;
        const displayLabel = active?.memberLabel ?? member.memberLabel ?? member.memberId;
        const accentName = active?.memberColor ?? member.memberColor;
        const status = active ? 'running' : 'terminated';

        return {
            id: `agent_team_member:${teamId}:${member.memberId}`,
            kind: 'agent_team_member',
            status,
            display: {
                title: displayLabel,
                providerLabel: params.descriptor.providerLabel,
                ...(accentName ? { accentName } : {}),
                groupKey: teamId,
                groupLabel: teamId,
            },
            transcript: {
                ...(member.sidechainId ? { sidechainId: member.sidechainId } : {}),
                ...(member.toolMessageRouteId ? { toolMessageRouteId: member.toolMessageRouteId } : {}),
                ...(member.toolId ? { toolId: member.toolId } : {}),
            },
            recipient: status === 'running'
                ? {
                    kind: 'agent_team_member',
                    teamId,
                    memberId: member.memberId,
                    ...(active?.memberLabel ?? member.memberLabel ? { memberLabel: active?.memberLabel ?? member.memberLabel } : {}),
                }
                : null,
            capabilities: {
                canOpen: Boolean(member.sidechainId),
                canSend: status === 'running',
                canStop: false,
                canLaunchChild: false,
                canDelete: status === 'running',
                canOpenAdvancedRun: false,
            },
            timestamps: {
                ...(member.updatedAtMs ? { startedAtMs: member.updatedAtMs, updatedAtMs: member.updatedAtMs } : {}),
            },
        } satisfies AgentTeamSessionSubagent;
    }).filter((member) => member !== null);
}
