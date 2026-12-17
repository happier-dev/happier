import { useMemo } from 'react';

import { useWorkspaceRefsSelector } from '@/sync/domains/state/storage';
import { findWorkspaceRefByScope } from '@/sync/domains/workspaces/workspaceRefs';

import { presentSessionWorkspaceDisplay, resolveSessionWorkspaceDisplayPath, type SessionWorkspaceDisplayInput } from './sessionWorkspaceDisplayPresentation';

export function useSessionWorkspaceDisplayPresentation(input: SessionWorkspaceDisplayInput) {
    const { serverId, metadata, machineTarget, workspacePathDisplayModeV1 } = input;
    const path = useMemo(() => resolveSessionWorkspaceDisplayPath({ serverId, metadata, machineTarget }),
        [serverId, metadata, machineTarget]);
    const workspaceRef = useWorkspaceRefsSelector(refs => path?.workspaceScope ? findWorkspaceRefByScope(refs, path.workspaceScope) : null);
    return useMemo(() => presentSessionWorkspaceDisplay(path, workspaceRef, workspacePathDisplayModeV1),
        [path, workspaceRef, workspacePathDisplayModeV1]);
}
