import type { IconName } from '@/components/ui/icons/Icon';
import type { ProjectFilesOptionId } from '@/sync/domains/machines/projectFiles/projectFilesOptions';
import { t } from '@/text';

export type RemoteWorkspaceOutcomeProps = Readonly<{
    workspaceName: string | null;
    controllerName: string;
    rootPath: string;
    providerTitle: string | null;
    providerPluginId: string | null;
    isSsh: boolean;
    providerGlyph: IconName;
    placement: 'in_place' | 'copy';
    copyOptionId: ProjectFilesOptionId | null;
    gitRepository?: string | null;
    gitBranch?: string | null;
}>;

export type RemoteWorkspaceWherePopoverProps = Readonly<{
    workspaceName: string | null;
    projectName: string;
    controllerName: string;
    rootPath: string;
    providerTitle: string | null;
    providerPluginId: string | null;
    isSsh: boolean;
    providerGlyph: IconName;
    gitRepository?: string | null;
    gitBranch?: string | null;
    selected: 'in_place' | 'copy';
    copyOptionId: ProjectFilesOptionId | null;
    onSelectInPlace: () => void;
    onSelectCopyOption: (optionId: ProjectFilesOptionId) => void;
}>;

const COPY_CHIP_LABEL_KEYS: Readonly<Record<ProjectFilesOptionId, string>> = {
    copy_once: 'newSession.remoteWorkspaceWhere.chipCopyOnce',
    git_clone: 'newSession.remoteWorkspaceWhere.chipGitClone',
    keep_synced: 'newSession.remoteWorkspaceWhere.chipOneWaySync',
    keep_both_in_sync: 'newSession.remoteWorkspaceWhere.chipTwoWaySync',
};

/** Closed Where chip label for a remote workspace session (approved lab `where-*` & Finding #6). */
export function formatRemoteWorkspaceChipLabel(input: Readonly<{
    workspaceName: string | null;
    controllerName: string;
    placement: 'in_place' | 'copy';
    copyOptionId: ProjectFilesOptionId | null;
}>): string | null {
    if (input.placement === 'copy') {
        const optionId = input.copyOptionId ?? 'copy_once';
        return `${input.controllerName} · ${t(COPY_CHIP_LABEL_KEYS[optionId] as never)}`;
    }
    return input.workspaceName?.trim() || null;
}

/** Consequence sentence and glyph for the closed outcome line under a remote workspace composer. */
export function describeRemoteWorkspaceOutcome(input: RemoteWorkspaceOutcomeProps): Readonly<{
    text: string;
    glyph: IconName;
}> | null {
    const workspace = input.workspaceName?.trim() || null;
    if (input.placement === 'in_place') {
        if (!workspace) return null;
        const text = input.providerTitle
            ? t('newSession.remoteWorkspaceWhere.outcomeInWorkspaceWithProvider', {
                workspace,
                provider: input.providerTitle,
                machine: input.controllerName,
            })
            : t('newSession.remoteWorkspaceWhere.outcomeInWorkspace', {
                workspace,
                machine: input.controllerName,
            });
        return { text, glyph: input.providerGlyph };
    }
    const optionId = input.copyOptionId ?? 'copy_once';
    if (optionId === 'git_clone') {
        const text = input.gitRepository && input.gitBranch
            ? t('newSession.remoteWorkspaceWhere.outcomeGitClone', {
                repository: input.gitRepository,
                branch: input.gitBranch,
                machine: input.controllerName,
            })
            : input.gitRepository
                ? t('newSession.remoteWorkspaceWhere.outcomeGitCloneRepo', {
                    repository: input.gitRepository,
                    machine: input.controllerName,
                })
                : t('newSession.remoteWorkspaceWhere.outcomeGitCloneFolder', {
                    path: input.rootPath,
                    machine: input.controllerName,
                });
        return { text, glyph: 'hard-drives' };
    }
    if (optionId === 'keep_synced') {
        return {
            text: t('newSession.remoteWorkspaceWhere.outcomeOneWaySync', {
                path: input.rootPath,
                machine: input.controllerName,
            }),
            glyph: 'hard-drives',
        };
    }
    if (optionId === 'keep_both_in_sync') {
        return {
            text: t('newSession.remoteWorkspaceWhere.outcomeTwoWaySync', {
                path: input.rootPath,
                machine: input.controllerName,
            }),
            glyph: 'hard-drives',
        };
    }
    return {
        text: workspace
            ? t('newSession.remoteWorkspaceWhere.outcomeCopyOnce', {
                path: input.rootPath,
                workspace,
                machine: input.controllerName,
            })
            : t('newSession.remoteWorkspaceWhere.outcomeCopyOnceUnnamed', {
                path: input.rootPath,
                machine: input.controllerName,
            }),
        glyph: 'hard-drives',
    };
}
