import { readSessionDirectoryKind } from '@happier-dev/protocol/sessions/metadata/directory';

import { t } from '@/text';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import {
    type WorkspaceDisplayEllipsizeMode,
    type WorkspacePathDisplayModeV1,
    presentWorkspaceDisplayMatch,
} from '@/sync/domains/workspaces/workspaceDisplayPresentation';
import { normalizeWorkspaceRootPath, type WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { findWorkspaceRefByScope } from '@/sync/domains/workspaces/workspaceRefs';
import { formatSessionPath } from '@/utils/sessions/formatPathRelativeToHome';
import { normalizeSessionPathForProjectGrouping } from './sessionListProjectGroupingKeys';

type SessionWorkspaceDisplayMetadata = Readonly<{
    homeDir?: unknown;
    machineId?: unknown;
    path?: unknown;
    sessionDirectoryV1?: unknown;
}> | null | undefined;

type SessionWorkspaceDisplayMachineTarget = Readonly<{
    machineId?: unknown;
    basePath?: unknown;
}> | null | undefined;

export type SessionWorkspaceDisplayPresentation = Readonly<{
    /** `managed`: no user folder; the private folder is never identity, a workspace or a project. */
    directoryKind: 'path' | 'managed';
    displayTitle: string;
    subtitleEllipsizeMode: WorkspaceDisplayEllipsizeMode;
    hasCustomLabel: boolean;
    workspaceRefId: string | null;
    /** The folder whose sync links belong to this Session; also set for a private copy that a sync keeps up to date. */
    syncWorkspaceRefId: string | null;
    workspaceScope: WorkspaceScopeBase | null;
}>;

function normalizeId(raw: unknown): string {
    return String(raw ?? '').trim();
}

export type SessionWorkspaceDisplayInput = Readonly<{
    serverId: string | null | undefined;
    metadata: SessionWorkspaceDisplayMetadata;
    machineTarget?: SessionWorkspaceDisplayMachineTarget;
    workspacePathDisplayModeV1?: WorkspacePathDisplayModeV1 | null;
}>;

type SessionWorkspaceDisplayPath = Readonly<{
    directoryKind: 'path' | 'managed';
    workspaceScope: WorkspaceScopeBase | null;
    fallbackPathLabel: string;
}>;

export function resolveSessionWorkspaceDisplayPath(input: SessionWorkspaceDisplayInput): SessionWorkspaceDisplayPath {
    const directoryKind = readSessionDirectoryKind(input.metadata) === 'managed' ? 'managed' : 'path';
    const rawRootPath = input.machineTarget?.basePath ?? input.metadata?.path ?? null;
    const homeDir = normalizeId(input.metadata?.homeDir) || undefined;
    const canonicalRootPath = normalizeSessionPathForProjectGrouping(rawRootPath, homeDir);
    const rootPath = normalizeWorkspaceRootPath(canonicalRootPath);
    const machineId = normalizeId(input.machineTarget?.machineId ?? input.metadata?.machineId);
    const serverId = normalizeId(input.serverId);
    const workspaceScope = serverId && machineId && rootPath
        ? { serverId, machineId, rootPath }
        : null;
    const fallbackPathLabel = rootPath ? formatSessionPath(rootPath, normalizeWorkspaceRootPath(homeDir) ?? homeDir) : '';
    return { directoryKind, workspaceScope, fallbackPathLabel };
}

export function presentSessionWorkspaceDisplay(
    path: SessionWorkspaceDisplayPath,
    workspaceRef: WorkspaceRefV1 | null,
    displayMode?: WorkspacePathDisplayModeV1 | null,
): SessionWorkspaceDisplayPresentation {
    const syncWorkspaceRefId = workspaceRef?.id ?? null;
    if (path.directoryKind === 'managed') {
        return {
            directoryKind: 'managed',
            displayTitle: t('session.folderless.privateToSession'),
            subtitleEllipsizeMode: 'tail',
            hasCustomLabel: false,
            workspaceRefId: null,
            syncWorkspaceRefId,
            workspaceScope: null,
        };
    }
    return {
        ...presentWorkspaceDisplayMatch({
            scope: path.workspaceScope,
            fallbackPathLabel: path.fallbackPathLabel,
            fallbackPathDisplayMode: displayMode,
        }, workspaceRef),
        directoryKind: 'path',
        syncWorkspaceRefId,
        workspaceScope: path.workspaceScope,
    };
}

export function resolveSessionWorkspaceDisplayPresentation(input: SessionWorkspaceDisplayInput & Readonly<{
    workspaceRefs: ReadonlyArray<WorkspaceRefV1>;
}>): SessionWorkspaceDisplayPresentation {
    const path = resolveSessionWorkspaceDisplayPath(input);
    const match = path.workspaceScope ? findWorkspaceRefByScope(input.workspaceRefs, path.workspaceScope) : null;
    return presentSessionWorkspaceDisplay(path, match, input.workspacePathDisplayModeV1);
}
