import * as React from 'react';
import type { ProjectSourceV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { usePublishPageCreateAction } from '@/components/navigation/mobile/chrome/pageCreateAction';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { t } from '@/text';
import { resolveMachineDisplayNames } from '@/utils/sessions/machineDisplayNames';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildMachineAddHref } from '@/components/settings/machines/collection/machineCollectionModel';
import { isDesktopHost } from '@/utils/platform/desktopHost';

import type { ProjectsListModel } from './useProjectsListModel';
import { describeProjectSourceRow } from './sources/projectSourceAddress';
import type { ProjectsTreeProject } from './projectsTreeRows';
import { useRemoteWorkspaceAddItem, type ProjectsAddMenuRemote } from './useRemoteWorkspaceAddItem';

/** Saved Sources the "+" offers, already split: yours, then each Team's (lab p-projects RULES 9). */
export type ProjectsAddMenuSources = Readonly<{
    yours: readonly ProjectSourceV1[];
    teams: ReadonlyArray<Readonly<{ title: string; sources: readonly ProjectSourceV1[] }>>;
    onOpen: (source: ProjectSourceV1) => void;
    onManage: () => void;
}>;

/**
 * Where a project comes from (plan 10 §2, lab p-projects TREE "+"): a folder on a machine, a clone,
 * your saved Sources, then each Team's Sources, and Manage sources. Team Sources live only here and
 * in Sources; they never fill the sidebar. Without saved Sources it is the folder flow alone: with one
 * machine the "+" goes straight to its folder browser.
 */
export const ProjectsAddMenu = React.memo(function ProjectsAddMenu(props: Readonly<{
    machines: ProjectsListModel['addFirstMachines'];
    onAdd: ProjectsListModel['addProjectToMachine'];
    /** Clone a repository: the Open flow without a subject chosen yet. */
    onClone?: (() => void) | null;
    /** New app from a starter (plan 60 §5.1): leads the menu, above the ways to bring code you have. */
    onNewApp?: (() => void) | null;
    sources?: ProjectsAddMenuSources | null;
    /** Folders in attached workspaces ("A folder on a server…", remote workspaces F1), under the machine folder entry. */
    remote?: ProjectsAddMenuRemote | null;
    /**
     * Folders only a Session brought, not yet in the list (owner 11-08): read when the menu opens, newest first;
     * Add puts one in the list.
     */
    fromSessions?: Readonly<{ read: () => readonly ProjectsTreeProject[]; onAdd: (key: string) => void }> | null;
    /** Replaces the "+" trigger (the primary button of the "no project open" page). */
    renderTrigger?: (open: () => void) => React.ReactNode;
    testID: string;
}>) {
    const [open, setOpen] = React.useState(false);
    const { machines, onAdd, onClone, onNewApp, sources, fromSessions } = props;
    const remote = useRemoteWorkspaceAddItem({ remote: props.remote, menuOpen: open, testID: props.testID });
    const remoteItem = remote.item;
    const sourceById = React.useMemo(() => new Map([
        ...(sources?.yours ?? []),
        ...(sources?.teams ?? []).flatMap((team) => team.sources),
    ].map((source) => [source.id, source] as const)), [sources]);
    const machineItems = React.useMemo((): DropdownMenuItem[] => {
        const names = resolveMachineDisplayNames(machines);
        return machines.map((machine) => ({
            id: `machine:${machine.id}`,
            testID: `${props.testID}:machine:${machine.id}`,
            title: names.get(machine.id)!,
        }));
    }, [machines, props.testID]);
    const full = Boolean(onClone || onNewApp || sources || fromSessions || remoteItem);
    const items = React.useMemo((): ReadonlyArray<DropdownMenuItem> => {
        if (!full) return machineItems;
        // With no Machine that can act, the folder flow stays and says what it needs first; it leads to adding one.
        const folder: DropdownMenuItem = machines.length === 0
            ? { id: 'addMachine', testID: `${props.testID}:folder`, title: t('projects.identity.addFolder'),
                subtitle: t('settingsMachines.connectFirst'), icon: <Icon name="folder-open" size={16} /> }
            : machines.length === 1
            ? { id: `machine:${machines[0]!.id}`, testID: `${props.testID}:folder`, title: t('projects.identity.addFolder'), icon: <Icon name="folder-open" size={16} /> }
            : { id: 'folder', testID: `${props.testID}:folder`, title: t('projects.identity.addFolder'), icon: <Icon name="folder-open" size={16} />, submenu: { items: machineItems } };
        const sourceItem = (category: string) => (source: ProjectSourceV1): DropdownMenuItem => ({
            id: `source:${source.id}`,
            testID: `${props.testID}:source:${source.id}`,
            title: source.name,
            subtitle: describeProjectSourceRow(source),
            category,
            icon: <Icon name="git-branch" size={16} />,
        });
        // The ways to add lead untitled (lab p-projects RULES 9); each Source group is titled by whose it is, and
        // "Manage sources…" closes the last Source group rather than inventing a heading of its own.
        const yourSources = (sources?.yours ?? []).filter(source => source.repository).map(sourceItem(t('projects.identity.yourSources')));
        const teamSources = (sources?.teams ?? []).flatMap((team) => team.sources.filter(source => source.repository).map(sourceItem(team.title)));
        const lastSourceGroup = [...yourSources, ...teamSources].at(-1)?.category ?? '';
        // Built only while the menu is open: a Home can hold hundreds of Session folders.
        const sessionItems = open && fromSessions ? fromSessions.read().map((project): DropdownMenuItem => {
            const where = project.checkouts[0];
            return {
                id: `session:${project.key}`,
                testID: `${props.testID}:session:${project.key}`,
                title: project.name,
                ...(where ? { subtitle: [where.machineName, where.path].filter(Boolean).join(' · ') } : {}),
                icon: <Icon name="folder" size={16} />,
            };
        }) : [];
        return [
            ...(onNewApp ? [{ id: 'newApp', testID: `${props.testID}:new-app`, title: t('newApp.menuTitle'),
                subtitle: t('newApp.menuSubtitle'), icon: <Icon name="sparkle" size={16} />, category: '' }] : []),
            { ...folder, category: '' },
            ...(remoteItem ? [{ ...remoteItem, category: '' }] : []),
            ...(onClone ? [{ id: 'clone', testID: `${props.testID}:clone`, title: t('projects.identity.addClone'), icon: <Icon name="download" size={16} />, category: '' }] : []),
            ...(sessionItems.length > 0 ? [{ id: 'sessions', testID: `${props.testID}:sessions`, title: t('projects.identity.fromYourSessions'),
                icon: <Icon name="chat-circle" size={16} />, category: '',
                submenu: { items: sessionItems, search: true, searchPlaceholder: t('projects.identity.fromYourSessionsSearch') } }] : []),
            ...yourSources,
            ...teamSources,
            ...(sources ? [{ id: 'manage', testID: `${props.testID}:manage`, title: t('projects.identity.manageSources'), icon: <Icon name="books" size={16} />, category: lastSourceGroup }] : []),
        ];
    }, [fromSessions, full, machineItems, machines, onClone, onNewApp, open, props.testID, remoteItem, sources]);
    const router = useRouter();
    const selectRemote = remote.select;
    const select = React.useCallback((itemId: string) => {
        // A remote row that retries, loads, or chooses an account keeps the menu open (its `keepMenuOpen`).
        if (
            itemId.startsWith('remote:')
            && !itemId.startsWith('remote:workspace:')
            && !itemId.startsWith('remote:host:')
            && itemId !== 'remote:connect'
            && itemId !== 'remote:addHost'
        ) {
            selectRemote(itemId);
            return;
        }
        setOpen(false);
        if (selectRemote(itemId)) return;
        // A desktop opens on this computer's own setup; elsewhere, every way to add a machine.
        if (itemId === 'addMachine') { router.push(buildMachineAddHref(isDesktopHost() ? { path: 'thisComputer' } : {})); return; }
        if (itemId.startsWith('machine:')) { void onAdd(itemId.slice('machine:'.length)); return; }
        if (itemId === 'newApp') { onNewApp?.(); return; }
        if (itemId === 'clone') { onClone?.(); return; }
        if (itemId === 'manage') { sources?.onManage(); return; }
        if (itemId.startsWith('session:')) { fromSessions?.onAdd(itemId.slice('session:'.length)); return; }
        if (itemId.startsWith('source:')) {
            const source = sourceById.get(itemId.slice('source:'.length));
            if (source?.repository) sources?.onOpen(source);
        }
    }, [fromSessions, onAdd, onClone, onNewApp, router, selectRemote, sourceById, sources]);
    const soleMachine = !full && machines.length === 1 ? machines[0]! : null;
    const triggerPress = React.useRef<(() => void) | null>(null);
    // Custom page triggers already lend their action through MainScreenHeader. The column's
    // own "+" lends its exact menu/folder callback here, where that control is rendered.
    usePublishPageCreateAction(!props.renderTrigger && (full || machines.length > 0) ? {
        label: t('projects.actions.addProject'), testID: props.testID,
        onPress: () => triggerPress.current?.(),
    } : null);
    if (!full && machines.length === 0) return null;
    const renderTrigger = (toggle: () => void) => {
        const press = soleMachine ? () => { void onAdd(soleMachine.id); } : toggle;
        triggerPress.current = press;
        return props.renderTrigger ? props.renderTrigger(press) : (
            <IconButton
                testID={props.testID}
                iconName="plus"
                accessibilityLabel={t('projects.actions.addProject')}
                tooltip={t('projects.actions.addProject')}
                // The open menu covers the tooltip's place; it would only peek out from under it.
                tooltipHidden={open}
                variant="plain"
                hasPopup={soleMachine ? undefined : 'menu'}
                expanded={soleMachine ? undefined : open}
                onPress={press}
            />
        );
    };
    return (
        <DropdownMenu
            testID={`${props.testID}:menu`}
            open={open && soleMachine === null}
            onOpenChange={setOpen}
            items={items}
            onSelect={select}
            placement="bottom"
            popoverAnchorAlign="end"
            matchTriggerWidth={false}
            maxWidthCap={360}
            showCategoryTitles={full}
            popoverPortalWebTarget="body"
            trigger={({ toggle }) => renderTrigger(toggle)}
        />
    );
});
