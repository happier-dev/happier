import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { t } from '@/text';
import { ItemList } from '@/components/ui/lists/ItemList';
import { NavigationTitleChromeProvider } from '@/components/ui/layout/PageHeader';
import { MainScreenHeader } from '@/components/navigation/shell/MainScreenHeader';
import { CollectionCreateButton, CollectionRows } from '@/components/ui/lists/collection/CollectionList';
import type { PageCreateAction } from '@/components/navigation/mobile/chrome/pageCreateAction';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Item } from '@/components/ui/lists/Item';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

import { ProjectsListItemMenu } from './ProjectsListItemMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { HappierTreeDisclosure } from '@happier-dev/plugin-ui/presentation';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { useProjectsListModel } from './useProjectsListModel';
import { applyProjectsTreeCheckoutFacts, buildProjectsPhoneTreeRows, filterProjectsTreeByQuery, projectsTreeCheckoutKey, projectsTreeGlyphIcon, projectsTreeRowSubtitle, type ProjectsTreeEnvironmentChild, type ProjectsTreeProject, type ProjectsTreeRow } from './projectsTreeRows';
import { ProjectsTreeEnvironmentReads, useProjectsTreeEnvironmentChildren } from './ProjectsTreeEnvironmentReads';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useProjectsTreeCheckoutFactsFor, useProjectsTreeCheckoutFactsSource, type ProjectsTreeCheckoutFactsSource } from './useProjectsTreeCheckoutFacts';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces';
import { useCollectionTreeKeyboard } from '@/components/ui/lists/collection/useCollectionTreeKeyboard';
import { ProjectsTree, openProjectsTreeRow } from './ProjectsTree';
import { DeploymentEnvironmentRowEnd } from './deployments/rows/DeploymentEnvironmentRow';
import { ProjectsTreeRowAttention } from './ProjectsTreeRowAttention';
import { ProjectTeamSetupLink } from './sources/SourceTeamSetupRow';
import { ProjectHideUndoNotice } from './ProjectHideUndoNotice';
import { ProjectsAddMenu } from './ProjectsAddMenu';
import { useOpenNewApp } from './starters/newAppPresentation';
import { ProjectOpenResolutionCard, ProjectRowsStaleLine, openProjectCandidate, useProjectRowsRetry } from './ProjectOpenResolution';
import { ProjectActionApprovalNotice } from './ProjectActionApprovalNotice';
import { useProjectRowCreationActions } from './ProjectSaveAsSourceSheet';

const NO_KEYS: ReadonlySet<string> = new Set();
/** A disclosed checkout sits one leading column in, under its Project's name (lab p-projects TREEp). */
const LEAF_INDENT_PX = 32;
const PHONE_DISCLOSURE_HIT_REACH = Object.freeze({ top: 12, bottom: 12, left: 5, right: 5 });

/**
 * The Projects page as a list: where the Projects column is not beside it (collapsed, and on phones).
 * The same Projects as the column's tree, folded to two levels for a phone (plan 10 §2): a Project,
 * and under it each checkout as "Machine · branch" with where it lives.
 */
export const ProjectsListView = React.memo(() => {
    const model = useProjectsListModel();
    const openNewApp = useOpenNewApp(model.cloneRepository);
    const rowCreation = useProjectRowCreationActions(model);
    const rowsRetry = useProjectRowsRetry();
    const { groups } = model;
    const [expandedKeys, setExpandedKeys] = React.useState<ReadonlySet<string>>(NO_KEYS);
    const [collapsedKeys, setCollapsedKeys] = React.useState<ReadonlySet<string>>(NO_KEYS);
    const [hiddenOpen, setHiddenOpen] = React.useState(false);

    const refsById = React.useMemo(() => new Map(
        groups.projectGroups.flatMap((group) => group.items.map((ref) => [JSON.stringify(workspaceAddressFromRefV2(ref)), ref] as const)),
    ), [groups.projectGroups]);
    // The list keeps membership, order and disclosure; each row reads its own checkouts' live facts.
    const factsSource = useProjectsTreeCheckoutFactsSource(model.checkoutRefs);
    const [query, setQuery] = React.useState('');
    // The same Environments the column lists under each Project (pfc-redesign dProject tree).
    const { treeProjects } = model;
    const [environmentChildren, publishEnvironmentChildren] = useProjectsTreeEnvironmentChildren();
    const router = useRouter();
    const openHref = React.useCallback((href: string) => { router.push(href as never); }, [router]);
    const projects = React.useMemo(() => filterProjectsTreeByQuery(treeProjects, query), [treeProjects, query]);
    const projectGroupsByKey = React.useMemo(() => new Map([...groups.projectGroups, ...groups.hiddenProjectGroups]
        .map(group => [group.projectKey.projectKey, group] as const)), [groups.projectGroups, groups.hiddenProjectGroups]);
    const hidden = React.useMemo(() => ({
        items: model.hiddenItems,
        open: hiddenOpen, onToggle: () => setHiddenOpen(open => !open),
        onShow: model.showHiddenProject,
    }), [model.hiddenItems, hiddenOpen, model.showHiddenProject]);
    // The page's one add (a folder, a clone, your Sources, each Team's, Manage): the title row's "+" opens it, and the
    // bar's "+" opens the same menu (owner 11-11: it replaces the inline Add project row).
    const openAddRef = React.useRef<(() => void) | null>(null);
    const addLabel = t('projects.actions.addProject');
    const create = React.useMemo<PageCreateAction>(() => ({
        label: addLabel, testID: 'projects-add', onPress: () => openAddRef.current?.(),
    }), [addLabel]);
    const addMenu = (renderTrigger: (open: () => void) => React.ReactNode) => (
        <ProjectsAddMenu
            testID="projects-list:add"
            machines={model.addFirstMachines}
            onAdd={model.addProjectToMachine}
            remote={model.addRemote}
            onClone={model.cloneRepository}
            onNewApp={openNewApp}
            sources={model.addSources}
            fromSessions={model.fromSessions}
            renderTrigger={renderTrigger}
        />
    );
    // Saved, not open (lab p-projects TREEp): the same composition as the column's.
    const { saved } = model;
    const previousRowsRef = React.useRef<readonly ProjectsTreeRow[]>([]);
    const rows = React.useMemo(() => {
        const built = buildPhoneRows(projects, expandedKeys, collapsedKeys, environmentChildren);
        const prev = previousRowsRef.current;
        if (prev.length === 0) {
            previousRowsRef.current = built;
            return built;
        }
        const prevByKey = new Map<string, ProjectsTreeRow>();
        for (let i = 0; i < prev.length; i += 1) prevByKey.set(prev[i]!.key, prev[i]!);
        let anyReused = false;
        const retained = built.map((candidate) => {
            const prior = prevByKey.get(candidate.key);
            if (prior && areProjectsTreeRowsShallowEqual(prior, candidate)) {
                anyReused = true;
                return prior;
            }
            return candidate;
        });
        const next = retained.length === prev.length && retained.every((item, i) => item === prev[i])
            ? prev
            : (anyReused ? retained : built);
        previousRowsRef.current = next;
        return next;
    }, [collapsedKeys, environmentChildren, expandedKeys, projects]);
    const treeContextRef = React.useRef({ expandedKeys, collapsedKeys, environmentChildren });
    treeContextRef.current = { expandedKeys, collapsedKeys, environmentChildren };
    const projectOfRow = React.useMemo(() => {
        const byKey = new Map(projects.map(project => [project.key, project] as const));
        const owners = new Map<string, ProjectsTreeProject>();
        let current: ProjectsTreeProject | undefined;
        for (const row of rows) {
            if (row.level === 0) current = byKey.get(row.key);
            if (current) owners.set(row.key, current);
        }
        return owners;
    }, [projects, rows]);
    const toggle = React.useCallback((key: string, open: boolean) => {
        const without = (set: ReadonlySet<string>) => { const next = new Set(set); next.delete(key); return next; };
        const withKey = (set: ReadonlySet<string>) => new Set([...set, key]);
        setExpandedKeys((current) => (open ? without(current) : withKey(current)));
        setCollapsedKeys((current) => (open ? withKey(current) : without(current)));
    }, []);
    // The column's press owner: a Project opens on its lead checkout, a checkout opens itself.
    const openRow = React.useCallback((row: ProjectsTreeRow) => {
        openProjectsTreeRow(row, model.openTreeRef, (key) => toggle(key, row.expanded), openHref);
    }, [model.openTreeRef, openHref, toggle]);
    const toggleRow = React.useCallback((row: ProjectsTreeRow) => toggle(row.key, row.expanded), [toggle]);
    // The phone rows are the same tree items as the column's, through the same shared tree owner.
    const keyboard = useCollectionTreeKeyboard(rows, {
        onToggle: (key) => toggle(key, rows.find((row) => row.key === key)?.expanded === true),
        onOpenRow: openRow,
    });

    return (
        <NavigationTitleChromeProvider showsTitle={false}>
        <ItemList presentation="grouped"
            testID="projects-list"
        >
            {/* The page's head wherever it is the whole page (a phone tab, a collapsed column): the main-screen head,
                which opens on the Home line on a phone (F2/F4). */}
            <MainScreenHeader
                testID="projects-header"
                title={t('tabs.projects')}
                search={model.noProjects ? null : { value: query, onChangeText: setQuery, placeholder: t('projects.searchPlaceholder'), testID: 'projects-search' }}
                // The same count the Projects column shows, from the list's owner.
                {...(model.projectCount > 0 ? { count: [t('projects.projectCount', { count: model.projectCount })] } : {})}
                create={create}
                createTrigger={addMenu((open) => {
                    openAddRef.current = open;
                    return <CollectionCreateButton create={{ ...create, onPress: open }} />;
                })}
            />
            {model.rowsUnconfirmed ? (
                <ProjectOpenResolutionCard testID="projects-list:rows" issue={model.rowsUnconfirmed}
                    onChoose={() => {}} onRetry={rowsRetry} />
            ) : model.noProjects ? (
                <EmptyState
                    testID="projects-list-empty"
                    scene="noProjects"
                    title={t('projects.emptyTitle')}
                    subtitle={t('projects.emptyDescription')}
                    // The page's Add leads, as the page beside the column draws it; deploying an app is the second way to start.
                    action={addMenu((open) => (
                        <RoundButton testID="projects-list-empty:add-button" shortcutCommandId="session.new" size="normal" title={addLabel}
                            accessibilityLabel={addLabel} action={async () => { open(); }} />
                    ))}
                    secondaryAction={{ label: t('newApp.title'), onPress: () => openNewApp(), testID: 'projects-list-empty:deploy-app' }}
                    prompt={{ question: t('newApp.auto.prompt'), action: { label: t('newApp.auto.entryTitle'),
                        onPress: () => openNewApp(null, null, { startOn: 'describe' }), testID: 'projects-list-empty:describe-app' } }}
                />
            ) : model.staleRows ? (
                <ProjectRowsStaleLine testID="projects-list:stale" asOf={model.staleRows.asOf} />
            ) : null}

            {/* The rows are the tree's treeitems (`useCollectionTreeKeyboard`), so the tree contains them, as in the column. */}
            <ProjectsTreeEnvironmentReads projects={projects} expandedKeys={expandedKeys} collapsedKeys={collapsedKeys}
                onChildren={publishEnvironmentChildren} />
            {rows.length > 0 ? (
                <View testID="projects-list:tree" {...(Platform.OS === 'web' ? { role: 'tree' as const } : {})}>
                    {/* A browse list lies flat on the page, its rows parted by the one list-row rule (owner 2026-11-15). */}
                    <CollectionRows>
                        {rows.map((row) => (
                            <ProjectsListRow
                                key={row.key}
                                row={row}
                                project={projectOfRow.get(row.key)!}
                                source={factsSource}
                                treeContextRef={treeContextRef}
                                model={model}
                                rowCreation={rowCreation}
                                refsById={refsById}
                                hideGroup={row.kind === 'project' ? projectGroupsByKey.get(row.key) : undefined}
                                rowProps={keyboard.getRowProps(row)}
                                onOpenRow={openRow}
                                onToggleRow={toggleRow}
                            />
                        ))}
                    </CollectionRows>
                </View>
            ) : null}

            {model.projectOpenResolution ? (
                <ProjectOpenResolutionCard
                    testID="projects-list:open-resolution"
                    issue={model.projectOpenResolution}
                    onChoose={(candidate) => { openProjectCandidate(model.openProject, candidate); }}
                    action={{ label: t('common.close'), onPress: model.dismissProjectOpenResolution }}
                />
            ) : null}

            {query.trim().length > 0 && rows.length === 0 && !model.noProjects ? (
                <ItemGroup>
                    <Item testID="projects-list:no-matches" title={t('common.noMatches')} showChevron={false} />
                </ItemGroup>
            ) : null}

            <ProjectsTree testID="projects-list-organization" rows={[]} onOpenRef={model.openTreeRef} onToggle={() => {}} hidden={hidden} saved={saved} />
            <ProjectActionApprovalNotice testID="projects-list:approval" request={model.projectActionApproval} onDismiss={model.dismissProjectActionApproval} />
            <ProjectHideUndoNotice testID="projects-list:hide-undo" undo={model.projectHideUndo} onDismiss={model.dismissProjectHideUndo} />

        </ItemList>
        </NavigationTitleChromeProvider>
    );
});

function buildPhoneRows(
    projects: readonly ProjectsTreeProject[],
    expandedKeys: ReadonlySet<string>,
    collapsedKeys: ReadonlySet<string>,
    environmentChildren: ReadonlyMap<string, readonly ProjectsTreeEnvironmentChild[]>,
): ProjectsTreeRow[] {
    return buildProjectsPhoneTreeRows({
        projects,
        openRefId: null,
        expandedKeys,
        collapsedKeys,
        environmentChildren,
        describe: {
            checkoutCount: (count) => t('projects.sources.checkoutWorktrees', { count }),
            machineCount: (count) => t('projects.identity.machineCount', { count }),
            offlineCount: (count) => t('projects.identity.offlineCount', { count }),
        },
    });
}

/**
 * One phone row. It reads the live facts of its own checkouts (a Project row: all of its Project's; a
 * checkout row: its own), so a fact change re-renders the rows it touches and nothing else. The list
 * keeps membership, order and disclosure; `CollectionRows` states each row's place for the one list-row rule.
 */
const EMPTY_CHECKOUT_KEYS: readonly string[] = Object.freeze([]);

function areProjectsTreeRowsShallowEqual(a: ProjectsTreeRow, b: ProjectsTreeRow): boolean {
    if (a === b) return true;
    const aKeys = Object.keys(a) as (keyof ProjectsTreeRow)[];
    const bKeys = Object.keys(b) as (keyof ProjectsTreeRow)[];
    if (aKeys.length !== bKeys.length) return false;
    for (let i = 0; i < aKeys.length; i += 1) {
        const key = aKeys[i]!;
        if (a[key] !== b[key]) return false;
    }
    return true;
}

function areTreeRowPropsEqual(
    a: ReturnType<ReturnType<typeof useCollectionTreeKeyboard<ProjectsTreeRow>>['getRowProps']>,
    b: ReturnType<ReturnType<typeof useCollectionTreeKeyboard<ProjectsTreeRow>>['getRowProps']>,
): boolean {
    if (a === b) return true;
    const aRecord = a as Record<string, unknown>;
    const bRecord = b as Record<string, unknown>;
    const aKeys = Object.keys(aRecord);
    const bKeys = Object.keys(bRecord);
    if (aKeys.length !== bKeys.length) return false;
    for (let i = 0; i < aKeys.length; i += 1) {
        const key = aKeys[i]!;
        const av = aRecord[key];
        const bv = bRecord[key];
        if (av === bv) continue;
        // Event callbacks from useCollectionTreeKeyboard read live state via refs, so equal non-fn props + same row keep row stable.
        if (typeof av === 'function' && typeof bv === 'function') continue;
        return false;
    }
    return true;
}

type ProjectsListRowProps = Readonly<{
    row: ProjectsTreeRow;
    project: ProjectsTreeProject;
    source: ProjectsTreeCheckoutFactsSource;
    treeContextRef: React.RefObject<Readonly<{
        expandedKeys: ReadonlySet<string>;
        collapsedKeys: ReadonlySet<string>;
        environmentChildren: ReadonlyMap<string, readonly ProjectsTreeEnvironmentChild[]>;
    }>>;
    model: ReturnType<typeof useProjectsListModel>;
    rowCreation: ReturnType<typeof useProjectRowCreationActions>;
    refsById: ReadonlyMap<string, WorkspaceRefV1>;
    /** The Project's group when this is its Project row (what Hide acts on). */
    hideGroup: ReturnType<typeof useProjectsListModel>['groups']['projectGroups'][number] | undefined;
    rowProps: ReturnType<ReturnType<typeof useCollectionTreeKeyboard<ProjectsTreeRow>>['getRowProps']>;
    onOpenRow: (row: ProjectsTreeRow) => void;
    /** Only the chevron discloses: the row itself opens the Project. */
    onToggleRow: (row: ProjectsTreeRow) => void;
}>;

const ProjectsListRow = React.memo(function ProjectsListRow(props: ProjectsListRowProps) {
    const { theme } = useUnistyles();
    const reducedMotion = useReducedMotionPreference();
    const { model, hideGroup } = props;
    const ownedKeys = React.useMemo<readonly string[]>(() => {
        if (props.row.kind === 'project') {
            return props.project.checkouts.length === 0
                ? EMPTY_CHECKOUT_KEYS
                : props.project.checkouts.map(projectsTreeCheckoutKey);
        }
        if (props.row.kind !== 'checkout') return EMPTY_CHECKOUT_KEYS;
        const prefix = `${props.project.key}/`;
        for (let i = 0; i < props.project.checkouts.length; i += 1) {
            const key = projectsTreeCheckoutKey(props.project.checkouts[i]!);
            if (props.row.key === `${prefix}${key}`) return [key];
        }
        return EMPTY_CHECKOUT_KEYS;
    }, [props.project.checkouts, props.project.key, props.row.key, props.row.kind]);
    const facts = useProjectsTreeCheckoutFactsFor(props.source, ownedKeys);
    const hasAnyFact = facts.some((fact) => fact !== null);
    const row = React.useMemo(() => {
        if (!hasAnyFact) return props.row;
        const factsByKey = new Map<string, typeof facts[number]>();
        for (let i = 0; i < ownedKeys.length; i += 1) {
            factsByKey.set(ownedKeys[i]!, facts[i] ?? null);
        }
        const ctx = props.treeContextRef.current;
        return buildPhoneRows(
            [applyProjectsTreeCheckoutFacts(props.project, checkout => factsByKey.get(projectsTreeCheckoutKey(checkout)) ?? null)],
            ctx.expandedKeys, ctx.collapsedKeys, ctx.environmentChildren,
        ).find(candidate => candidate.key === props.row.key) ?? props.row;
    }, [facts, hasAnyFact, ownedKeys, props.project, props.row, props.treeContextRef]);
    const ref = row.workspaceAddress ? props.refsById.get(JSON.stringify(row.workspaceAddress)) ?? null : null;
    const attentionLabel = ref ? model.workspaceAttentionLabel(ref) : null;
    // The person's grouping (owner 11-08): a Project row moves whole; a checkout moves alone and may separate.
    const leaf = row.kind === 'checkout';
    const { readGroupTargets, groupCheckouts } = model;
    const projectKey = props.project.key;
    const checkouts = props.project.checkouts;
    const grouping = React.useMemo(() => {
        const members = leaf ? (ref ? [ref] : []) : checkouts.flatMap(checkout => {
            const member = checkout.workspaceAddress ? props.refsById.get(JSON.stringify(checkout.workspaceAddress)) : undefined;
            return member ? [member] : [];
        });
        if (members.length === 0) return null;
        return {
            targets: () => readGroupTargets(projectKey),
            onGroup: (target: string) => { void groupCheckouts(members, target); },
            onSeparate: leaf && ref && checkouts.length > 1 ? () => { void groupCheckouts([ref], 'self'); } : null,
        };
    }, [checkouts, groupCheckouts, leaf, projectKey, props.refsById, readGroupTargets, ref]);
    // A phone row keeps only a short value beside its label (DESIGN "Phones recompose"): an Environment's end moves
    // beneath its name through the one row end (its state mark, else its one quiet fact).
    const environmentEnd = row.kind === 'environment' && (row.state || row.fact)
        ? <DeploymentEnvironmentRowEnd state={row.state ?? null} fact={row.fact ?? null} testID={`projects-list-project-${row.key}-state`} />
        : null;
    const subtitle = environmentEnd ?? [projectsTreeRowSubtitle(row, t('projects.identity.newFromSession')), attentionLabel].filter((part): part is string => Boolean(part)).join(' · ');
    const trailing = (
        <View style={styles.trailing}>
            {row.count != null ? <Text style={styles.count}>{String(row.count)}</Text> : null}
            {row.kind === 'environment' ? null : <ProjectsTreeRowAttention row={row} />}
            {row.teamSetupHref ? <ProjectTeamSetupLink href={row.teamSetupHref} testID={`projects-list-setup-${row.key}`} /> : null}
            {row.expandable ? (
                <HappierTreeDisclosure
                    testID={`projects-list-project-${row.key}:disclosure`}
                    kind="branch"
                    expanded={row.expanded}
                    color={theme.colors.text.tertiary}
                    activeColor={theme.colors.text.secondary}
                    reducedMotion={reducedMotion}
                    accessibilityLabel={row.expanded ? t('common.collapse') : t('common.expand')}
                    // A finger reaches it across the row's height and the trailing gap on each side.
                    hitReach={PHONE_DISCLOSURE_HIT_REACH}
                    onPress={() => props.onToggleRow(row)}
                />
            ) : null}
            {ref || hideGroup ? (
                <ProjectsListItemMenu
                    workspaceRef={ref}
                    project={hideGroup?.projectKey}
                    pinAction={ref ? model.pinnedIdSet.has(ref.id) ? 'unpin' : 'pin' : null}
                    onTogglePinned={model.togglePinned}
                    onRename={model.renameProject}
                    onReset={model.resetProjectName}
                    onRemove={model.removeProject}
                    onNewSession={props.rowCreation.newSession}
                    onSaveAsSource={props.rowCreation.saveSource}
                    onHideProject={hideGroup ? () => { void model.setProjectHidden(hideGroup.projectKey, true); } : null}
                    grouping={grouping}
                />
            ) : null}
        </View>
    );
    return (
        <Item
            testID={ref ? `projects-list-item-${ref.id}` : `projects-list-project-${row.key}`}
            title={row.title}
            titleQualifier={row.titleQualifier}
            subtitle={subtitle || undefined}
            subtitleLines={ref ? model.workspaceSubtitleLines(ref) : 1}
            icon={<Icon name={projectsTreeGlyphIcon(row.glyph)} size={20} color={theme.colors.text.secondary} />}
            accessibilityExpanded={row.expandable ? row.expanded : undefined}
            rightElement={trailing}
            rightElementOutsidePressable={!!row.teamSetupHref}
            style={row.level > 0 ? { paddingLeft: LEAF_INDENT_PX * row.level } : undefined}
            dimmed={row.offline}
            {...props.rowProps}
            onPress={() => props.onOpenRow(row)}
        />
    );
}, (prev, next) => (
    prev.row === next.row
    && prev.project === next.project
    && prev.source === next.source
    && prev.model === next.model
    && prev.rowCreation === next.rowCreation
    && prev.refsById === next.refsById
    && prev.hideGroup === next.hideGroup
    && prev.onOpenRow === next.onOpenRow
    && prev.onToggleRow === next.onToggleRow
    && areTreeRowPropsEqual(prev.rowProps, next.rowProps)
));

const styles = StyleSheet.create((theme) => ({
    trailing: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s10,
    },
    count: {
        ...Typography.variant('meta'),
        ...Typography.tabular(),
        color: theme.colors.text.tertiary,
    },
}));
