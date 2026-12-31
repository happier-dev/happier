import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import type { SessionRetainedCopyFactV1 } from '@happier-dev/protocol/sessions/creation/sessionRetainedCopyV1';
import type { AgentSessionCloudLaunchV1 } from '@happier-dev/protocol/runtime/agentSessionConfigurationV1';
import type { AgentControllerWorkspaceSupport } from '@/agents/backendCatalog/currentAgentCapabilities';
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
    /** Where the Agent runs when it works in place: in the workspace, or on the controller with tools in it. */
    agent: 'workspace' | 'controller';
    /** Chooses where the Agent runs; absent where the line only reports. */
    onSelectAgent?: (agent: 'workspace' | 'controller') => void;
    /** Controller support from the selected Machine's Agent projection. */
    controllerAgent?: AgentControllerWorkspaceSupport;
    copyOptionId: ProjectFilesOptionId | null;
    gitRepository?: string | null;
    gitBranch?: string | null;
}>;

export type CloudWhereChoice = Readonly<{
    selected: boolean;
    label: string;
    mark?: import('react').ReactNode;
    /** The Agent's Cloud destination name for the destination list and Cloud step. */
    title: string;
    /** The cloud row's line in the destination list. */
    listSubtitle: string;
    controllerName: string | null;
    homeController?: Readonly<{ label: string; selected: boolean; onSelect: () => void }>;
    onSelect: () => void;
    onSelectMachine?: () => void;
    /** Readiness of the starting Machine, the environment, and who pays: the cloud's own step. */
    readiness: import('react').ReactNode;
    environment: import('react').ReactNode | null;
    payerLabel: string | null;
    /** Readiness and environment together, for a Where that lists the cloud inline (a remote workspace). */
    content: import('react').ReactNode;
}>;

export function resolveCloudWhereAuthoring(
    launch: AgentSessionCloudLaunchV1 | undefined,
    environmentRequiredLabel: string | undefined,
) {
    if (launch?.kind === 'resume') return { ready: true, reason: null };
    if (environmentRequiredLabel === undefined) {
        return { ready: false, reason: t('newSession.cloudWhere.unavailable') };
    }
    return { ready: launch !== undefined, reason: environmentRequiredLabel };
}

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

/** What an existing copy holds. Its freshness can't be proven, and its folder name is a digest nobody could read. */
export function describeRetainedCopy(copy: Pick<SessionRetainedCopyFactV1, 'localChangeCount'>): string {
    return joinHappierFacts(t('newSession.remoteWorkspaceWhere.existingCopyMayDiffer'),
        copy.localChangeCount === null ? null : t('projects.localChanges.filesNotCommitted', { count: copy.localChangeCount }));
}

/** Consequence sentence and glyph for the closed outcome line under a remote workspace composer. */
export function describeRemoteWorkspaceOutcome(input: RemoteWorkspaceOutcomeProps,
    /** Copy once goes on in the copy the controller already holds. */
    inExistingCopy = false): Readonly<{
    text: string;
    glyph: IconName;
}> | null {
    const workspace = input.workspaceName?.trim() || null;
    if (input.placement === 'in_place') {
        // The consequence of where the Agent runs: where its sign-in goes and where its tools act.
        const named = workspace ?? t('newSession.remoteWorkspaceWhere.theWorkspace');
        const text = input.controllerAgent === 'unavailable'
            ? t('newSession.remoteWorkspaceWhere.agentControllerUnavailableOutcome', { workspace: named, machine: input.controllerName })
            : input.agent === 'controller'
                ? t('newSession.remoteWorkspaceWhere.agentOnControllerOutcome', { workspace: named, machine: input.controllerName })
                : t('newSession.remoteWorkspaceWhere.agentInWorkspaceOutcome', { workspace: named });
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
        text: inExistingCopy
            ? t('newSession.remoteWorkspaceWhere.outcomeExistingCopy', { path: input.rootPath, machine: input.controllerName })
            : workspace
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
