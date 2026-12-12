import type { Machine } from '@/sync/domains/state/storageTypes';
import { resolveSessionWorkspaceRootForMachine } from '@happier-dev/protocol';
import { readNonBlankPath } from '@/utils/path/pathUtils';

import { findMachineInCollection, type MachineCollection } from './machineCollection';
import { normalizeMachineIdentityString, type MachineTargetResolution } from './machineIdentityTypes';
import { resolveCanonicalMachineId } from './resolveCanonicalMachineId';

export function resolveWorkspaceLocationForMachineTarget(
    metadata: unknown,
    target: Readonly<{ machineId: string; basePath: string }>,
): Readonly<{ machineId: string; basePath: string; agentBasePath?: string }> {
    const resolved = resolveSessionWorkspaceRootForMachine({
        metadata,
        machineId: target.machineId,
        candidatePath: normalizeMachineIdentityString(target.basePath) ?? '',
    });
    if (!resolved.agentPath || resolved.machinePath === resolved.agentPath) {
        return resolved.machinePath === target.basePath ? target : { ...target, basePath: resolved.machinePath };
    }
    return { machineId: target.machineId, basePath: resolved.machinePath, agentBasePath: resolved.agentPath };
}

export function resolveSessionBasePathForMachine(input: Readonly<{
    sessionActive?: boolean | null;
    sessionPath?: string | null;
    sessionWorkspaceMetadata?: unknown;
    projectPath?: string | null;
    projectMachineId?: string | null;
    originMachineId?: string | null;
    targetMachineId?: string | null;
}>): string | null {
    const targetMachineId = normalizeMachineIdentityString(input.targetMachineId);
    let sessionPath = readNonBlankPath(input.sessionPath);
    if (!sessionPath && targetMachineId) {
        const workspace = resolveWorkspaceLocationForMachineTarget(input.sessionWorkspaceMetadata, {
            machineId: targetMachineId,
            basePath: '',
        });
        sessionPath = workspace.agentBasePath ?? (workspace.basePath || null);
    }
    const projectPath = readNonBlankPath(input.projectPath);
    const projectMachineId = normalizeMachineIdentityString(input.projectMachineId);
    const originMachineId = normalizeMachineIdentityString(input.originMachineId);

    if (input.sessionActive === true && sessionPath) return sessionPath;
    if (
        projectPath
        && (
            !projectMachineId
            || !targetMachineId
            || projectMachineId === targetMachineId
            || projectMachineId === originMachineId
        )
    ) {
        return projectPath;
    }
    return sessionPath;
}

function resolveStableOriginMachineId(input: Readonly<{
    sessionMachineId?: string | null;
    projectMachineId?: string | null;
}>): string | null {
    const sessionMachineId = normalizeMachineIdentityString(input.sessionMachineId);
    if (sessionMachineId) return sessionMachineId;
    return normalizeMachineIdentityString(input.projectMachineId);
}

export function resolveSessionDisplayTarget(input: Readonly<{
    sessionActive?: boolean | null;
    sessionMachineId?: string | null;
    sessionPath?: string | null;
    sessionWorkspaceMetadata?: unknown;
    projectMachineId?: string | null;
    projectPath?: string | null;
    machines: MachineCollection<Machine>;
}>): MachineTargetResolution | null {
    const originMachineId = resolveStableOriginMachineId(input);
    if (!originMachineId || originMachineId.startsWith('host:')) return null;

    const canonical = resolveCanonicalMachineId(originMachineId, input.machines);
    const machineId = canonical?.reason === 'missingReplacementTarget'
        ? originMachineId
        : canonical?.machineId ?? originMachineId;
    const basePath = resolveSessionBasePathForMachine({
        sessionActive: input.sessionActive,
        sessionPath: input.sessionPath,
        sessionWorkspaceMetadata: input.sessionWorkspaceMetadata,
        projectPath: input.projectPath,
        projectMachineId: input.projectMachineId,
        originMachineId,
        targetMachineId: machineId,
    });
    if (!basePath) return null;

    return {
        machineId,
        basePath,
        originMachineId,
        replaced: Boolean(canonical && canonical.machineId !== originMachineId),
    };
}

export function resolveSessionRpcTarget(input: Readonly<{
    sessionActive?: boolean | null;
    sessionMachineId?: string | null;
    sessionPath?: string | null;
    sessionWorkspaceMetadata?: unknown;
    projectMachineId?: string | null;
    projectPath?: string | null;
    machines: MachineCollection<Machine>;
}>): MachineTargetResolution | null {
    const displayTarget = resolveSessionDisplayTarget(input);
    if (!displayTarget) return null;

    const machine = findMachineInCollection(input.machines, displayTarget.machineId);
    if (!machine) return null;
    if (machine.revokedAt && machine.revokedAt > 0) return null;
    if (machine.replacedByMachineId) return null;
    if (machine.active !== true) return null;

    return displayTarget;
}
