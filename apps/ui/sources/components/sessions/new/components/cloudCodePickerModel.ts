import type { SelectionListSectionDescriptor } from '@/components/ui/selectionList';
import type { CloudCodeFolderChoice, CloudCodeRepositoryChoice } from './CloudCodeSelectionContent';

/** Stable rows shared by the New Session and Workflow Code pickers. */
export function cloudCodePickerSections(input: Readonly<{
    projects: readonly CloudCodeRepositoryChoice[];
    folders?: readonly CloudCodeFolderChoice[];
    githubAccounts: readonly Readonly<{ accountLabel: string; repositories: readonly CloudCodeRepositoryChoice[] }> [];
    labels: Readonly<{ projects: string; github: string; address: string; noFolder: string }>;
    onSelectRepository: (choice: CloudCodeRepositoryChoice) => void;
    onSelectFolder?: (choice: CloudCodeFolderChoice) => void;
    projectStep?: (choice: CloudCodeRepositoryChoice) => import('@/components/ui/selectionList').SelectionListStep | undefined;
    onPasteAddress: () => void;
    projectFolder?: Readonly<{ label: string; onSelect: () => void }>;
    onSelectNoFolder?: () => void;
}>): SelectionListSectionDescriptor[] {
    const noFolder = input.onSelectNoFolder
        ? [{ id: 'no-folder', label: input.labels.noFolder, onSelect: input.onSelectNoFolder }] : [];
    return [
        // A Dev Container's own folder is its usual start, so that choice and No folder lead the list.
        ...(input.projectFolder ? [{ kind: 'static' as const, id: 'container-folder',
            options: [{ id: 'container-project-folder', ...input.projectFolder }, ...noFolder] }] : []),
        { kind: 'static', id: 'projects', title: input.labels.projects, options: [...input.projects.map(choice => {
            const step = input.projectStep?.(choice);
            return { id: `project:${choice.id}`, label: choice.label, subtitle: choice.subtitle,
                ...(step ? { openStep: step } : { onSelect: () => input.onSelectRepository(choice) }) };
        }), ...(input.folders ?? []).map(choice => ({ id: `folder:${choice.id}`, label: choice.label,
            subtitle: choice.subtitle, onSelect: () => input.onSelectFolder?.(choice) }))] },
        ...input.githubAccounts.map((account, index) => ({ kind: 'static' as const, id: `github:${index}`,
            title: `${input.labels.github} · ${account.accountLabel}`,
            options: account.repositories.map(choice => ({ id: `github:${index}:${choice.id}`, label: choice.label,
                subtitle: choice.subtitle, onSelect: () => input.onSelectRepository(choice) })) })),
        { kind: 'static', id: 'other-code', options: [
            { id: 'paste-address', label: input.labels.address, onSelect: input.onPasteAddress },
            ...(input.projectFolder ? [] : noFolder),
        ] },
    ];
}
