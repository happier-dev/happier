import * as React from 'react';
import { isManagedWorkspaceRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { presentSessionWorkspaceDisplay, resolveSessionWorkspaceDisplayPath } from '@/sync/domains/session/listing/sessionWorkspaceDisplayPresentation';
import { useSessionWorkspaceDisplayPresentation } from '@/sync/domains/session/listing/useSessionWorkspaceDisplayPresentation';
import { useWorkspaceRefsSelector } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { formatSessionPath } from '@/utils/sessions/formatPathRelativeToHome';

import type { StartAsFact, StartAsFolder } from './startAsPickerTypes';

/** A start's folder by the name its Session shows in the header: the Project's, else the folder's own. Its path stays one hover or hold away. */
export function useStartFolderName(serverId: string | null | undefined, folder: StartAsFolder | null): Pick<StartAsFact, 'value' | 'full'> {
    const { displayTitle } = useSessionWorkspaceDisplayPresentation({ serverId, metadata: folder });
    return React.useMemo(() => folder
        ? { value: displayTitle, full: formatSessionPath(folder.path, folder.homeDir) }
        : { value: t('newSession.folder.noFolder') }, [displayTitle, folder]);
}

const NO_PATHS: readonly string[] = [];

/** The same name where the folder is still being chosen: another folder of that computer called the same adds the part of the path that tells them apart. */
export function useStartFolderChoiceName(serverId: string | null | undefined, folder: StartAsFolder | null): string | undefined {
    const { value } = useStartFolderName(serverId, folder);
    const namesakes = useWorkspaceRefsSelector<readonly string[]>(refs => {
        if (!folder) return NO_PATHS;
        const own = resolveSessionWorkspaceDisplayPath({ serverId, metadata: folder }).workspaceScope?.rootPath;
        return refs.flatMap(ref => {
            if (isManagedWorkspaceRefV2(ref) || ref.machineId !== folder.machineId
                || !areServerProfileIdentifiersEquivalent(ref.serverId, serverId)) return [];
            const path = resolveSessionWorkspaceDisplayPath({ serverId,
                metadata: { path: ref.rootPath, homeDir: folder.homeDir, machineId: ref.machineId } });
            return path.workspaceScope?.rootPath !== own && presentSessionWorkspaceDisplay(path, ref).displayTitle === value
                ? [path.fallbackPathLabel] : [];
        });
    });
    return React.useMemo(() => folder
        ? tellFolderApart(value, formatSessionPath(folder.path, folder.homeDir), namesakes) : undefined, [folder, namesakes, value]);
}

/** `shop/work` beside another `work`; a Project's own name keeps its place before the part: `Shop · web`. */
function tellFolderApart(name: string, path: string, namesakes: readonly string[]): string {
    if (namesakes.length === 0) return name;
    const separator = path.includes('\\') ? '\\' : '/';
    const partsOf = (value: string) => value.split(/[\\/]+/).filter(Boolean);
    const own = partsOf(path);
    const others = namesakes.map(partsOf);
    let length = 1;
    while (length < own.length && others.some(other => own.slice(-length).join('/') === other.slice(-length).join('/'))) length += 1;
    const part = own.slice(-length).join(separator);
    return own.at(-1) === name ? part : `${name} · ${part}`;
}
