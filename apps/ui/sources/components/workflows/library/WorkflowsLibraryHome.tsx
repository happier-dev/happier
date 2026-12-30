import { usePublishPageCreateAction } from '@/components/navigation/mobile/chrome/pageCreateAction';
import * as React from 'react';
import { WORKFLOW_LIBRARY_MIN_WIDTH_PX as LIBRARY_MIN_WIDTH_PX } from './workflowLibraryMetrics';
import type { ShareSheetAnchor } from '@/components/sharing/presentShareSheet';
import { resolvePressTriggerAnchor } from '@/components/ui/popover/resolvePointerMenuAnchor';
import { View } from 'react-native';
import { WorkspaceDestinationRow } from '@/components/appShell/workspace/WorkspaceDestinationRow';
import { useEntityComposerMention } from '@/components/ui/treeDragDrop/useEntityComposerMention';
import { useEntityDragDropRuntime } from '@/components/ui/treeDragDrop/entityDragDropHooks';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
    HostCollection as Collection,
    useHappierCollection,
    type CollectionAnatomy,
    type CollectionField,
    type CollectionRowActions,
} from '@happier-dev/plugin-ui';
import { HAPPIER_PAGE_METRICS, type HappierCollectionWindow } from '@happier-dev/plugin-ui/presentation';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';

import { useGlobalSearchParams, useIsFocused, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { Icon } from '@/components/ui/icons/Icon';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { useViewportClass } from '@/utils/platform/useViewportClass';
import { PageContentColumn } from '@/components/ui/lists/PageContentColumn';
import { ItemList } from '@/components/ui/lists/ItemList';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { CollectionViewSwitch } from '@/components/ui/lists/collection/CollectionViewSwitch';
import { CollectionColumnsMenuButton, CollectionColumnsMenuTrigger, collectionColumnsMenuColumns, useCollectionColumnsFit, type CollectionColumnsFit } from '@/components/ui/lists/collection/CollectionColumnsMenu';
import { useCollectionDisplayOptions } from '@/components/ui/lists/collection/useCollectionDisplayOptions';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { restoreFocusToBestTarget } from '@/keyboard/focusReturn';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import {
    deleteWorkflowDefinition,
    exportSavedWorkflowDocument,
    getWorkflowDefinition,
} from '@/sync/domains/workflows/workflowDefinitionActions';
import { createWorkflowDefinitionRoute, createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { t } from '@/text';

import { showWorkflowCopyTo } from '../actions/showWorkflowCopyTo';
import { confirmWorkflowDocumentExport } from '../actions/confirmWorkflowDocumentExport';
import { readAccountCloudDataViewSchedule } from '../triggers/accountTriggerRows';
import { WORKFLOWS_IMPORT_ROUTE, WORKFLOWS_NEW_ROUTE } from '../workflowsRoutes';
import { REPOSITORY_REVIEW_WORKFLOW_V1 } from '@happier-dev/protocol/workflows/builtins/repositoryReview';
import { storeWorkflowDefinitionDraftSeed } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';
import { WorkflowsColumnCreationRefContext, useWorkflowsColumnHeadsPage, useWorkflowsColumnLentLibrary, useWorkflowsColumnOwnsCreation } from '../column/workflowsColumnCreation';
import {
    dismissWorkflowLibraryDeletionReceipt,
    useWorkflowRunWindow,
    type WorkflowLibraryDefinition,
} from './workflowLibraryReads';
import { renderWorkflowRowNote, WorkflowRunStripView } from './WorkflowRunStripView';
import { readCollectionPluginDetails, useCollectionListExtensions } from '@/components/ui/lists/collection/useCollectionListExtensions';
import { buildWorkflowLibraryCard, buildWorkflowLibraryFields, readWorkflowLibraryRowFacts, readWorkflowLibraryRowMarks, readWorkflowLineThree, resolveWorkflowRowDetails, workflowLibraryExtensionFacts, workflowCardDetailChoices,
    WorkflowLibraryStateWord, readWorkflowLibraryLineTrigger, type WorkflowLibraryRowFacts } from './workflowLibraryCells';
import { WorkflowMarks } from '../presentation/WorkflowMarks';
import { WorkflowListExtensionDemand, WORKFLOWS_COLLECTION_ID } from './WorkflowListExtensionDemand';
import { WorkflowsViewGroupBy, WorkflowsViewNewSection, WorkflowsViewRowDetails } from './WorkflowsViewMenu';
import { WorkflowsLibraryHeaderActions } from './WorkflowsLibraryHeaderActions';
import { workflowLibraryProjectAxis } from './workflowLibraryProjectGroups';
import { WorkflowExamplesSection } from './WorkflowExamplesSection';
import { WorkflowsWaitingDates } from './WorkflowsWaitingDates';
import { WorkflowBuiltinsSection } from './WorkflowBuiltinsSection';
import { WorkflowRepositorySection } from './WorkflowRepositorySection';
import { showWorkflowRepositoryCopySheet } from './WorkflowRepositoryCopySheet';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { useAppShellColumn } from '@/components/navigation/shell/appRail/appShellColumnContext';
import { useWorkflowAgentAuthoring } from '../authoring/useWorkflowAgentAuthoring';
import { buildWorkflowAgentAuthoringSeed } from '@/sync/domains/workflows/workflowAgentAuthoringSeed';
import { describeWorkflowTriggerUnavailableSource, isWorkflowTriggerSourceGone } from '../triggers/sessionTriggerGroups';
import { formatWorkflowDefinitionContentUnavailableReason, formatWorkflowDefinitionLibraryTitle, formatWorkflowProblemMessage } from '../presentation/workflowProblemPresentation';
import { useAccountWorkflowEditor } from '../triggers/useAccountWorkflowEditor';

import { AddressedAccountTriggers } from '../triggers/AddressedAccountTriggers';
import { readSessionRouteServerId } from '@/hooks/session/sessionRouteServerScope';
import { AccountWorkflowRowAnchor, type AccountWorkflowLibraryRow } from './AccountWorkflowRowAnchor';
import { isWorkflowLibraryTriggerSetOff } from './workflowLibraryCollection';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { useWorkflowLibraryView, workflowLibraryRowTitle as rowTitle, type WorkflowLibraryRow } from './useWorkflowLibraryView';
import { groupSessionFolderSelectionTargets, projectSessionFolderSelectionTargets, useSessionFolderProjectDisplay } from '@/components/sessions/organization/sessionFolderSelectionOptions';
import { useWorkflowLibrarySpaceHeader } from './useWorkflowLibrarySpaceHeader';
import { WorkflowLibraryFreshness } from './WorkflowLibraryFreshness';
import { useActiveHomeUnavailable } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { WorkflowCollectionSelection } from './WorkflowCollectionSelection';
import { SelectionActionBarReserve } from '@/components/ui/selection/SelectionActionBar';
import { readPressedStartAnchor, useWorkflowPressedStart } from '../run/useWorkflowPressedStart';
import type { WorkflowPressedStartRequest } from '../run/WorkflowPressedStart';

/**
 * The Collection's rows: saved and Account Workflows (one Library, Q7), shared and plugin workflows.
 * Built-ins narrow with them but keep their own section.
 */
type LibraryRow = Exclude<WorkflowLibraryRow, Readonly<{ group: 'builtin' }>>;
const isAccountRow = (row: LibraryRow): row is AccountWorkflowLibraryRow => 'accountTrigger' in row;

/** An Account Workflow's settings editor and the openers its rows register, for the Collection's own press. */
type AccountWorkflowRows = Readonly<{
    editor: ReturnType<typeof useAccountWorkflowEditor>;
    /** Your own trigger sets that start a saved Workflow, by its definition. */
    setsByDefinition: ReadonlyMap<string, readonly WorkflowTriggerSetV1[]>;
    register: (key: string, open: () => void) => () => void;
    deepLinkAutomationId: string | null;
}>;
const AccountWorkflowRowsContext = React.createContext<AccountWorkflowRows | null>(null);

/** The narrowest readable row at normal text size. */
/** A workflow card holds its whole sentence (scene 8 D4): two cards to a row on a wide page, never three cramped ones. */
const WORKFLOW_CARD_MIN_WIDTH_PX = 360;
/** Cards lay out the built-ins too: the toolbar's one Table | Cards switch reaches every list on the page. */
const BUILTIN_CARDS = { minCardWidth: WORKFLOW_CARD_MIN_WIDTH_PX } as const;

type LibraryRowCommands = Readonly<{
    deleting: ReadonlySet<string>;
    /** The row whose start sheet is being prepared. */
    startingKey: string | null;
    focusRequest: Readonly<{ key: string }> | undefined;
    /** Opens the exact run the summary names as needing you, at its first actionable item. */
    openRun: (runId: string) => void;
    /** Opens the start sheet at the pressed row's own control; the page stays. */
    run: (rowKey: string, request: WorkflowPressedStartRequest) => void;
    exportJson: (definitionId: string) => void;
    copyTo: (definitionId: string, anchor?: ShareSheetAnchor) => void;
    copyToRepository: (definitionId: string, remove: () => void) => void;
    /** Opens the one document share sheet (INT I2) for a workflow the caller owns (07 S7 Share). */
    share: (definition: WorkflowLibraryDefinition, anchor?: ShareSheetAnchor) => void;
    remove: (definition: WorkflowLibraryDefinition) => void;
    workflowSections: ReturnType<typeof useWorkflowLibraryView>['workflowSections'];
}>;

const LibraryRowCommandsContext = React.createContext<LibraryRowCommands | null>(null);

const LIBRARY_GROUPS = {
    get axis() {
        return [
            { key: 'library', title: t('workflows.destination.sections.library') },
            { key: 'account', title: t('settings.account') },
            { key: 'sharedWithYou', title: t('workflows.destination.sections.sharedWithYou') },
            // Read-only is a fact about the whole group, said once above it rather than on every row (F9).
            { key: 'fromPlugins', title: t('workflows.plugins.fromPlugins'), description: t('workflows.plugins.fromPluginsDescription') },
        ];
    },
    groupOf: (row: LibraryRow) => row.group,
};

const readRowKey = (row: LibraryRow) => row.key;
const isOwnedSavedWorkflow = (row: LibraryRow) => 'definition' in row && row.definition.access === 'owner';

/**
 * The Workflows library home (FIN 04 §3.3, 07 S2, lab `nav-N1` as corrected): what the column lacks,
 * never a copy of it. A header with one primary **New workflow**, then your saved workflows and the
 * ones shared with you through the canonical Collection. Needs you, Running and History stay in the
 * column. A saved row's authored count and attached triggers come from the definition list;
 * "last run {age}", the run strip and **Needs you** come from `workflow.run.summaries`.
 */
export function WorkflowsLibraryHome(): React.ReactElement {
    const { theme } = useUnistyles();
    const libraryFrame = React.useRef<View>(null);
    const router = useRouter();
    const openAgent = useWorkflowAgentAuthoring();
    const columnOwnsCreation = useWorkflowsColumnOwnsCreation();
    const columnHeadsPage = useWorkflowsColumnHeadsPage();
    const phone = useViewportClass() === 'compact';
    const focused = useIsFocused();
    const presented = useLayoutPresentationActive();
    // The one Workflow library controller (R8-7): the column beside this page narrows through the same draft. A phone's
    // main-screen head lends its own instance, and then owns the scope line and search (owner 11-11).
    const lent = useWorkflowsColumnLentLibrary();
    const display = useCollectionDisplayOptions('workflow', phone);
    // The visible column owns scope, filter and search. The page keeps its own list controller,
    // and presents those controls when the column is collapsed; the phone head lends its controller.
    const ownLibraryView = useWorkflowLibraryView(presented && lent === null, lent === null, {
        focused,
        enabled: lent === null,
        projectGrouping: display.groupBy === 'project',
    });
    const libraryView = lent?.libraryView ?? ownLibraryView;
    const { library, filter, needle, searchQuery: query } = libraryView;
    const columnListsBuiltins = useAppShellColumn().columnVisible;
    React.useEffect(() => {
        const definitionId = library.deletedDefinitionId;
        if (!focused || definitionId === null) return;
        return () => dismissWorkflowLibraryDeletionReceipt(definitionId);
    }, [focused, library.deletedDefinitionId]);
    const { libraryIsEmpty } = libraryView;
    const homeUnavailable = useActiveHomeUnavailable();
    const params = useGlobalSearchParams<{ trigger?: string; serverId?: string | string[] }>();
    const addressedHome = readSessionRouteServerId(params);
    const deleted = library.deletedDefinitionId !== null;
    const firstVisitEligible = !(addressedHome && typeof params.trigger === 'string')
        && libraryIsEmpty
        && !deleted
        && !libraryView.hasActiveFilter;
    // Only a presented, eligible empty library needs history to distinguish first visit from returning to it.
    const history = useWorkflowRunWindow('all', { enabled: firstVisitEligible, demanded: presented });
    // Without a schedule no date can wait, so the page asks for none.
    const hasSchedule = libraryView.accountWorkflows.sets.some(set => set.triggers.some(trigger => trigger.kind === 'schedule'));
    const allRows = libraryView.rows;
    const rows = React.useMemo(() => allRows.filter((row): row is LibraryRow => row.group !== 'builtin'), [allRows]);
    const accountEditor = useAccountWorkflowEditor({ read: libraryView.accountWorkflows, titlesEnabled: false });
    const [openers] = React.useState(() => ({ current: new Map<string, () => void>() }));
    const register = React.useCallback((key: string, open: () => void) => {
        openers.current.set(key, open);
        return () => { if (openers.current.get(key) === open) openers.current.delete(key); };
    }, []);
    const { setsByDefinition } = libraryView;
    const accountRows = React.useMemo((): AccountWorkflowRows => ({ editor: accountEditor, setsByDefinition, register,
        deepLinkAutomationId: !addressedHome && typeof params.trigger === 'string' ? params.trigger : null }),
        [accountEditor, setsByDefinition, register, params.trigger, addressedHome]);
    const window = React.useMemo((): HappierCollectionWindow => (library.hasMore ? {
        kind: 'partial',
        continuations: [{
            key: 'more',
            label: library.loadMoreFailed ? t('workflows.retry') : t('workflows.destination.loadMoreWorkflows'),
            load: library.loadMore,
            busy: library.loadingMore,
        }],
    } : { kind: 'complete' }), [library.hasMore, library.loadMore, library.loadMoreFailed, library.loadingMore]);
    const openDefinition = React.useCallback((key: string | null) => {
        if (key === null) return;
        // An Account Workflow opens its settings where its row stands; a saved one opens its editor.
        const openAccount = openers.current.get(key);
        if (openAccount) { openAccount(); return; }
        const row = rows.find(candidate => candidate.key === key);
        if (row && 'definition' in row) router.push(row.openTarget.href as never);
        else if (row?.group === 'fromPlugins') router.push(`/workflows/${encodeURIComponent(key)}` as never);
    }, [router, rows]);
    // The saved library has not answered yet: not failed, no search answered empty, not loaded.
    const libraryFailed = library.status === 'failed' && library.definitions.length === 0;
    const libraryLoading = !libraryFailed
        && (libraryView.inventoryPending || (needle.length === 0 && library.status !== 'loaded'));
    const projects = libraryView.projectsByWorkflow;
    const { workflowSections, ownerGroups } = libraryView;
    const folderServerId = workflowSections.sections[0]?.address.serverId ?? null;
    const folderProjects = useSessionFolderProjectDisplay(folderServerId, workflowSections.sections.some(folder => Boolean(folder.project)));
    const groups = React.useMemo(() => {
        const projectSource = display.groupBy === 'project' ? workflowLibraryProjectAxis(projects) : null;
        const teamGroups = ownerGroups.filter(group => group.key.startsWith('team:'));
        const teamGroupByRow = new Map(teamGroups.flatMap(group => group.items.map(row => [row.key, group.key] as const)));
        const source = projectSource ?? {
            axis: LIBRARY_GROUPS.axis.flatMap(group => group.key === 'library'
                ? [{ ...group, title: ownerGroups.length > 1 ? ownerGroups.find(owner => owner.key === 'yours')?.title ?? group.title : group.title }, ...teamGroups]
                : [group]),
            groupOf: (row: LibraryRow) => teamGroupByRow.get(row.key) ?? LIBRARY_GROUPS.groupOf(row),
        };
        const folderRows = folderServerId ? projectSessionFolderSelectionTargets(workflowSections.sections, folderServerId, {},
            { includeLocked: true, includeAllProjects: true }, folderProjects) : [];
        const sectionGroups = new Map(groupSessionFolderSelectionTargets(folderRows).flatMap(({ targets }) =>
            targets.map(folder => [folder.folderId, {
                key: `section:${folder.folderId}`, title: folder.path.join(' / '),
                section: { key: folder.group.key, title: folder.group.title },
            }] as const)));
        const groupOf = (row: LibraryRow) => {
            const folderId = 'definition' in row ? workflowSections.assignmentFor(row.definition.definitionId) : null;
            return (folderId ? sectionGroups.get(folderId)?.key : undefined) ?? source.groupOf(row);
        };
        // The page declares the groups its library holds, filtered or not: a library of its own workflows alone is one
        // section, titled beside its "Built-in" sibling (N38).
        const held = new Set(rows.map(groupOf));
        // While the saved library's first page is coming, its Library section already stands (title, sheet and the
        // Collection's own loading rows), so the rows land under it without a jump.
        const reserveLibrary = libraryLoading && rows.length === 0 && display.groupBy === 'source';
        if (reserveLibrary) held.add('library');
        return {
            get axis() { return [...sectionGroups.values(), ...source.axis].filter((group) => held.has(group.key)); },
            groupOf,
            ...(reserveLibrary ? { retainEmpty: true } : {}),
        };
    }, [display.groupBy, folderProjects, folderServerId, libraryLoading, ownerGroups, projects, rows, workflowSections]);
    const model = useHappierCollection<LibraryRow>({
        selection: 'multiple',
        items: rows,
        keyOf: readRowKey,
        groups,
        filter,
        window,
        openKey: null,
        onOpenChange: openDefinition,
    });
    const { start, startSheet } = useWorkflowPressedStart();
    const commands = useLibraryRowCommands(library.deletedDefinitionId, workflowSections, libraryView.lifetime, start);
    const { anatomy, pluginDetails } = useLibraryAnatomy(display.presentation, commands.openRun, display.lines, display.details);
    const groupOptions = <WorkflowsViewGroupBy groupBy={display.groupBy} onChange={display.setGroupBy} testIDPrefix="workflows-home:view:group" />;
    const newSectionOption = <WorkflowsViewNewSection onPress={workflowSections.create} testID="workflows-home:view:new-section" />;
    const columnsFit = useCollectionColumnsFit();
    const columns = React.useMemo(() => ({ collectionId: WORKFLOWS_COLLECTION_ID }), []);
    const menuColumns = React.useMemo(() => collectionColumnsMenuColumns(
        { id: 'title', title: t('workflows.destination.columns.workflow') }, anatomy.fields ?? [],
    ), [anatomy.fields]);
    // Built-ins share the filter but live outside this Collection's reachable focus rows.
    const visibleKeys = model.keys;
    const visibleKeysRef = React.useRef(visibleKeys);
    visibleKeysRef.current = visibleKeys;
    const previousVisibleKeys = React.useRef(visibleKeys);
    const deletionFocusRequest = React.useMemo(() => {
        if (library.deletedDefinitionId === null) return undefined;
        const before = previousVisibleKeys.current;
        const index = before.indexOf(library.deletedDefinitionId);
        const neighbor = index < 0 ? undefined : before[index + 1] ?? before[index - 1];
        const key = neighbor !== undefined && visibleKeysRef.current.includes(neighbor) ? neighbor : visibleKeysRef.current[0];
        return key === undefined ? undefined : { key };
    }, [library.deletedDefinitionId, library.status]);
    React.useEffect(() => { previousVisibleKeys.current = visibleKeys; }, [visibleKeys]);
    const focusRequest = commands.focusRequest ?? deletionFocusRequest;
    const ownedDefinitions = React.useMemo(() => library.definitions.filter(definition => definition.access === 'owner'), [library.definitions]);
    const ownedDefinitionIds = React.useMemo(() => ownedDefinitions.map(definition => definition.definitionId), [ownedDefinitions]);
    const selectionProp = React.useMemo(() => ({
        ...(focusRequest === undefined ? {} : { focusRequest }),
        multiple: {
            store: model.selectionStore!,
            isItemSelectable: isOwnedSavedWorkflow,
            retainedSelectionKeys: ownedDefinitionIds,
        },
    }), [focusRequest, model.selectionStore, ownedDefinitionIds]);
    const localCreationRef = React.useRef<import('@/keyboard/focusReturn').FocusReturnTarget>(null);
    const creationRef = React.useContext(WorkflowsColumnCreationRefContext) ?? localCreationRef;
    const setCreationRef = React.useCallback<NonNullable<React.ComponentProps<typeof RoundButton>['controlRef']>>(
        target => { creationRef.current = target; }, [creationRef]);
    React.useEffect(() => {
        if (deleted && deletionFocusRequest === undefined) restoreFocusToBestTarget(creationRef);
    }, [creationRef, deleted, deletionFocusRequest]);

    const newWorkflow = () => router.push(WORKFLOWS_NEW_ROUTE as never);
    // A Hunt is a saved whole-repository Review: New hunt opens the editor on the built-in repository review's draft.
    const newHunt = () => router.push({ pathname: WORKFLOWS_NEW_ROUTE, params: { definitionDraftSeedId:
        storeWorkflowDefinitionDraftSeed({ name: '', definition: REPOSITORY_REVIEW_WORKFLOW_V1 }) } } as never);
    const inHunts = libraryView.filters.view === 'hunts';
    const newHuntAction = { label: t('workflows.destination.newHunt'), onPress: newHunt };
    // A phone's main-screen head lends this page and publishes the bar's "+" itself (its Add menu), so the home adds no second one.
    usePublishPageCreateAction(lent === null ? { label: t('workflows.newWorkflow'), testID: 'workflows-home:new', onPress: newWorkflow } : null);
    const importWorkflow = () => router.pushRetainingCurrent(WORKFLOWS_IMPORT_ROUTE as never);
    const createWithAgent = () => openAgent(buildWorkflowAgentAuthoringSeed({ kind: 'create' }));

    // A `?trigger=` link opens its row's popover, so that row stays mounted wherever the page is scrolled.
    const deepLinkedRowKey = accountRows.deepLinkAutomationId === null ? null
        : rows.find((row) => isAccountRow(row) && row.accountTrigger.automationId === accountRows.deepLinkAutomationId)?.key ?? null;
    // A carried row's node is its drag source: unmounting it mid-drag would cancel the carry.
    const carriedRowKey = useCarriedWorkflowRowKey(rows);
    const retainedRowKeys = React.useMemo(() => {
        const keys = [deepLinkedRowKey, carriedRowKey].filter((key): key is string => key !== null);
        return keys.length === 0 ? undefined : keys;
    }, [carriedRowKey, deepLinkedRowKey]);

    const firstVisit = firstVisitEligible && history.status === 'loaded' && history.runIds.length === 0;

    const search = <CompactSearchField testID="workflows-home:search" accessibilityLabel={t('workflows.destination.searchPlaceholder')}
        placeholder={t('workflows.destination.searchPlaceholder')} value={query} onChangeText={libraryView.setSearchQuery} style={phone ? styles.searchPhone : styles.search} />;
    // An empty deletion landing lends its real New workflow action to the header so focus never lands on BODY.
    const landingNeedsNew = deleted && deletionFocusRequest === undefined;
    const newWorkflowButton = <RoundButton
        testID="workflows-home:new" shortcutCommandId="session.new"
        controlRef={setCreationRef}
        title={t('workflows.newWorkflow')}
        leading={<Icon name="plus" size={14} color={theme.colors.button.primary.tint} />}
        onPress={newWorkflow}
    />;
    const newHuntButton = inHunts && visibleKeys.length > 0 ? <RoundButton
        testID="workflows-home:new-hunt"
        title={newHuntAction.label}
        leading={<Icon name="plus" size={14} color={theme.colors.button.primary.tint} />}
        onPress={newHuntAction.onPress}
    /> : null;
    const header = (<>
        {/* A wide page form's column heads the page with these same actions; only a phone lends its landing button. */}
        {columnHeadsPage ? (landingNeedsNew && phone ? <View style={styles.headerActions}>{newWorkflowButton}</View> : null) : <PageHeader
            testID="workflows-home:header"
            title={t('workflows.title')}
            description={t('workflows.destination.description')}
            actionsPlacement={landingNeedsNew ? 'page' : undefined}
            // The column normally owns phone creation; a wide page's New workflow ends its one toolbar (scene 8).
            actions={phone && !newHuntButton && (!columnOwnsCreation || landingNeedsNew) ? (
                <WorkflowsLibraryHeaderActions secondary={!columnOwnsCreation} controlRef={setCreationRef} />
            ) : undefined}
        />}
        {deleted ? <View testID="workflows-home:deleted-focus">
            <SurfaceStateCard testID="workflows-home:deleted" size="line" kind="success" title={t('common.deleted')}
                reason={library.deletedDefinitionTitle ?? t('navigation.automation')} accessibilitySemantics="status" />
        </View> : null}
        {/* The space header (R9, R8-7): the same title chevron, filter, strip and condition tokens as the column, over one draft. */}
        {/* A phone keeps the strip on the line of the title it belongs to; the search takes its own line below. */}
        {lent ? null : (
            <WorkflowsHomeSpaceHeaderBand
                libraryView={ownLibraryView}
                phone={phone}
                search={search}
                display={display}
                menuColumns={menuColumns}
                columnsFit={columnsFit.fit}
                groupOptions={groupOptions}
                newSectionOption={newSectionOption}
                pluginDetails={pluginDetails}
                columnHeadsPage={columnHeadsPage}
                columnListsBuiltins={columnListsBuiltins}
                setCreationRef={setCreationRef}
                newHuntButton={!phone ? newHuntButton : null}
            />
        )}
        {(lent || phone) && newHuntButton ? <View style={[styles.controlLine, styles.huntActions]}>{newHuntButton}</View> : null}
    </>);

    // The Account half failed: said once under the rows, never as an empty library.
    const accountFailed = libraryView.accountWorkflows.status === 'failed' && !libraryFailed && !homeUnavailable;
    const empty = libraryFailed ? (
        // Only the saved library failed; Built-in and the examples below still work, so the failure is one
        // line where the Library rows would be (lab `nav-N5` "Couldn't load"), not a page-sized state. It sits
        // in the Collection's empty slot on the rows' edge, as the search's no-match line does.
        <SurfaceStateCard
            testID="workflows-home:failed"
            size="line"
            kind="error"
            title={library.failure?.title ?? t('workflows.loadFailedTitle')}
            reason={library.failure?.message ?? t('workflows.loadFailedBody')}
            action={library.failure?.repairLabel ? { label: library.failure.repairLabel, onPress: library.retry } : undefined}
            accessibilitySemantics="alert"
        />
    ) : library.status === 'failed' || libraryView.accountWorkflows.status === 'failed' ? null : libraryView.filteredToNoMatches ? (
        <EmptyState
            testID="workflows-home:noMatch"
            layout="inline"
            iconName="magnifying-glass"
            title={t('common.noMatches')}
        />
    ) : libraryLoading ? null : inHunts ? (
        // The Hunts view with no saved Hunt yet: what a Hunt is, and New hunt (lab hunts-empty).
        <EmptyState
            testID="workflows-home:huntsEmpty"
            layout="page"
            iconName="target"
            title={t('workflows.destination.huntsEmptyTitle')}
            subtitle={t('workflows.destination.huntsEmptyBody')}
            primaryAction={{ ...newHuntAction, testID: 'workflows-home:huntsEmpty:new' }}
        />
    ) : (
        // Nothing saved yet, but runs exist (else this is the first visit): say what goes here.
        <EmptyState
            testID="workflows-home:empty"
            layout="line"
            title={t('workflows.destination.libraryEmpty')}
        />
    );

    // Account rows can land before the saved library: only its failure is said beside them. Its first load adds
    // nothing, since those rows already stand in the Library section the loading rows held.
    const libraryStateBesideRows = library.status === 'failed' && library.definitions.length === 0 && model.keys.length > 0;

    // The page's scroller stands above the Collection, so the library's rows window in it (`page-virtualized`).
    return (
        <LibraryRowCommandsContext.Provider value={commands}>
            <AccountWorkflowRowsContext.Provider value={accountRows}>
                <View ref={libraryFrame} collapsable={false} style={styles.frame}>
                <ItemList pageColumn="wide">
                    {/* The content column sits inside the Collection scope, so its sections and the rows take one inset. */}
                    <CoreCollectionScope renderPageScroller={passThroughPageScroller}>
                    <PageContentColumn>
                        {firstVisit ? (
                            <WorkflowsFirstVisit onNewWorkflow={newWorkflow} onCreateWithAgent={createWithAgent} />
                        ) : <>
                            {header}
                            <WorkflowsWaitingDates demanded={presented && hasSchedule} editor={accountEditor} />
                            {libraryStateBesideRows ? empty : null}
                            <Collection<LibraryRow>
                                testID="workflows-home:collection"
                                model={model}
                                anatomy={anatomy}
                                accessibilityLabel={t('workflows.title')}
                                presentation={display.presentation}
                                detail="none"
                                scroll={display.presentation === 'grid' ? 'page' : 'page-virtualized'}
                                // The toolbar is the page's own line above the table.
                                sheetAfter="line"
                                // The column binding stays fixed for the mounted Collection (its column hook is chosen once):
                                // toggling it with the presentation crashed the Table ⇄ Cards switch. Cards declare no fields.
                                columns={columns}
                                onColumnsFit={columnsFit.onColumnsFit}
                                minCardWidth={WORKFLOW_CARD_MIN_WIDTH_PX}
                                minListWidth={LIBRARY_MIN_WIDTH_PX}
                                minDetailWidth={LIBRARY_MIN_WIDTH_PX}
                                preferredListRatio={1}
                                useRowActions={useLibraryRowActions}
                                selection={selectionProp}
                                {...(retainedRowKeys === undefined ? {} : { retainedRowKeys })}
                                loading={libraryLoading}
                                empty={empty}
                            />
                            <WorkflowLibraryFreshness library={library} hasRows={library.definitions.length > 0} sourceSummaries={libraryView.sourceSummaries} hasHomeStatus={columnListsBuiltins} />
                            {accountFailed ? <SurfaceFreshnessLine testID="workflows-home:account-failed" tone="warning"
                                reason={t('workflows.triggers.section.accountLoadFailed')}
                                action={{ label: t('workflows.triggers.popover.tryAgain'), onPress: libraryView.accountWorkflows.retry }} /> : null}
                            <AddressedAccountTriggers triggerLinkAnchor={libraryFrame} />
                        </>}
                        <WorkflowRepositorySection lifetime={libraryView.lifetime} needle={needle}
                            showRecentRuns={resolveWorkflowRowDetails(display.details).recentRuns}
                            presentation={display.presentation === 'list' ? 'list' : 'table'}
                            onNewWorkflow={newWorkflow} />
                        {firstVisit ? (
                            <View style={styles.importLine}>
                                <Text style={styles.importPrompt}>{t('workflows.destination.importPrompt')}</Text>
                                <RoundButton
                                    testID="workflows-home:firstVisit:import"
                                    size="small"
                                    display="inverted"
                                    title={t('workflows.destination.import')}
                                    onPress={importWorkflow}
                                />
                            </View>
                        ) : <>
                            <WorkflowBuiltinsSection isVisible={libraryView.isVisible}
                                cards={display.presentation === 'grid' ? BUILTIN_CARDS : null} />
                            {/* Secondary on a returning library: one compact row, the whole catalog one press away. */}
                            <WorkflowExamplesSection presentation="strip" isVisible={libraryView.isDefinitionVisible} />
                            <SelectionActionBarReserve store={model.selectionStore!} />
                        </>}
                    </PageContentColumn>
                    </CoreCollectionScope>
                </ItemList>
                {/* The page's frame, not its scroll content: the bar floats over the page bottom while the rows scroll. */}
                {!firstVisit ? <WorkflowCollectionSelection kind="workflowDefinition" store={model.selectionStore!}
                    spaceId={libraryView.selectedSpaceId}
                    rows={ownedDefinitions} lifetime={libraryView.lifetime} /> : null}
                </View>
                {firstVisit ? null : accountEditor.popover}
                {startSheet}
            </AccountWorkflowRowsContext.Provider>
        </LibraryRowCommandsContext.Provider>
    );
}

const passThroughPageScroller = (children: React.ReactNode) => children;

/** Space filter bar, search and view controls mounted only when not lent by a mobile column header. */
type WorkflowsHomeSpaceHeaderBandProps = Readonly<{
    libraryView: ReturnType<typeof useWorkflowLibraryView>;
    phone: boolean;
    search: React.ReactNode;
    display: ReturnType<typeof useCollectionDisplayOptions>;
    menuColumns: ReturnType<typeof collectionColumnsMenuColumns>;
    columnsFit: CollectionColumnsFit | null;
    groupOptions: React.ReactNode;
    newSectionOption: React.ReactNode;
    pluginDetails: ReturnType<typeof useLibraryAnatomy>['pluginDetails'];
    columnHeadsPage: boolean;
    columnListsBuiltins: boolean;
    setCreationRef: NonNullable<React.ComponentProps<typeof RoundButton>['controlRef']>;
    newHuntButton: React.ReactNode;
}>;

function WorkflowsHomeSpaceHeaderBand(props: WorkflowsHomeSpaceHeaderBandProps) {
    return props.columnListsBuiltins
        ? <WorkflowsHomeToolbar {...props} spaceHeader={null} />
        : <WorkflowsHomeScopedToolbar {...props} />;
}

function WorkflowsHomeScopedToolbar(props: WorkflowsHomeSpaceHeaderBandProps) {
    const spaceHeader = useWorkflowLibrarySpaceHeader(props.libraryView, 'workflows-home-space', 'section');
    return <WorkflowsHomeToolbar {...props} spaceHeader={spaceHeader} />;
}

function WorkflowsHomeToolbar(props: WorkflowsHomeSpaceHeaderBandProps & Readonly<{
    spaceHeader: ReturnType<typeof useWorkflowLibrarySpaceHeader> | null;
}>) {
    const { spaceHeader } = props;
    const { display, phone } = props;
    return (
        <>
            <View testID="workflows-home:scope-line" style={[styles.controlLine, phone ? styles.controlLinePhone : null]}>
                {spaceHeader?.titleControl}
                {/* Scene 8's one toolbar: the space and its search lead; filters, view and the one primary action end the line. */}
                {phone || !spaceHeader ? null : props.search}
                {phone && spaceHeader ? <View style={styles.spaceStripInline}>{spaceHeader.strip}</View> : <View style={styles.controlLineGrow} />}
                {props.libraryView.ownerFilter}
                {spaceHeader?.filterButton}
                {/* Scene 8's one View menu: Group by, then "Columns" in the table or "Row details" for cards (Lines are for lists: the phone's sheet;
                    owner 2026-11-19), then New section. */}
                {display.presentation === 'table' ? <CollectionColumnsMenuButton
                    testID="workflows-home:view"
                    trigger="labelled"
                    collectionId={WORKFLOWS_COLLECTION_ID}
                    columns={props.menuColumns}
                    fittedIds={props.columnsFit?.fittedIds ?? null}
                    emptyIds={props.columnsFit?.emptyIds}
                    label={t('workflows.destination.columns.view')}
                    beforeColumns={<><WorkflowListExtensionDemand />{props.groupOptions}</>}
                    afterColumns={props.newSectionOption}
                /> : <CollectionColumnsMenuTrigger testID="workflows-home:view" trigger="labelled" label={t('workflows.destination.columns.view')}>
                    {props.groupOptions}
                    <WorkflowsViewRowDetails choices={workflowCardDetailChoices(display.details)} onChange={display.setDetail}
                        testIDPrefix="workflows-home:view:detail" />
                    {props.newSectionOption}
                </CollectionColumnsMenuTrigger>}
                {phone ? null : <CollectionViewSwitch presentation={display.preferredPresentation}
                    onChange={display.setPresentation} testIDPrefix="workflows-home:presentation" />}
                {/* Beside the Workflows column its "+" carries Import and Create with an agent; the page keeps the one primary. */}
                {props.newHuntButton ?? (phone || props.columnHeadsPage ? null
                    : <WorkflowsLibraryHeaderActions secondary={!props.columnListsBuiltins} controlRef={props.setCreationRef} />)}
            </View>
            {spaceHeader ? phone ? <View style={styles.controlLine}>{props.search}</View> : <View style={styles.spaceStrip}>{spaceHeader.strip}</View> : null}
            {spaceHeader?.conditionRow ? <View style={styles.spaceStrip}>{spaceHeader.conditionRow}</View> : null}
            {spaceHeader?.overlays}
        </>
    );
}

function useLibraryAnatomy(
    presentation: 'table' | 'grid' | 'list',
    openRun: (runId: string) => void,
    lines: 1 | 2 | 3,
    details: Readonly<Record<string, boolean>> | undefined,
) {
    const table = presentation === 'table';
    // One facts reading per row identity, shared by every cell and card slot that draws it (the projection keeps rows' identity).
    const readFacts = React.useMemo(() => {
        const facts = new WeakMap<LibraryRow, WorkflowLibraryRowFacts>();
        return (row: LibraryRow) => {
            let read = facts.get(row);
            if (read === undefined) { read = readWorkflowLibraryRowFacts(row); facts.set(row, read); }
            return read;
        };
    }, []);
    const openRunRef = React.useRef(openRun);
    openRunRef.current = openRun;
    const rowDetails = React.useMemo(() => resolveWorkflowRowDetails(details), [details]);
    const readableFacts = React.useMemo(() => workflowLibraryExtensionFacts(readFacts), [readFacts]);
    const extensions = useCollectionListExtensions('workflow', readableFacts);
    const card = React.useMemo(() => {
        const base = buildWorkflowLibraryCard(readFacts, (runId) => openRunRef.current(runId), rowDetails);
        return {
            ...base,
            facts: (row: LibraryRow) => {
                const context = readCollectionPluginDetails(extensions.details, details, row, 'context');
                const mark = readCollectionPluginDetails(extensions.details, details, row, 'mark');
                return <>{base.facts?.(row)}{context || mark ? <Text variant="meta">{[context, mark].filter(Boolean).join(' · ')}</Text> : null}</>;
            },
        };
    }, [details, extensions.details, readFacts, rowDetails]);
    const fields = React.useMemo(() => {
        const [uses, trigger, steps, lastRun, nextRun, recentRuns, state] = buildWorkflowLibraryFields(readFacts, (runId) => openRunRef.current(runId));
        return [uses!, trigger!, steps!, lastRun!, nextRun!, recentRuns!, ...extensions.columns, state!];
    }, [extensions.columns, readFacts]);

    const anatomy = React.useMemo((): CollectionAnatomy<LibraryRow> => ({
        wrapItem: (row, children) => isAccountRow(row) ? <AccountWorkflowHomeRow row={row}>{children}</AccountWorkflowHomeRow>
            : <WorkflowDefinitionDragRow row={row}>{children}</WorkflowDefinitionDragRow>,
        // Every saved row would repeat the same workflow glyph, so none draws one and the names start on the
        // sheet's text edge; the Built-in rows below, the same Collection row shape, keep their purpose marks (LIST-ICONS-1108).
        glyph: () => null,
        loadingGlyph: false,
        title: rowTitle,
        card,
        // A list row (a phone, a narrow page) at Lines 2 (scene 8 phone): the state word leads line 2 when it speaks, then
        // the trigger sentence; what it uses ends the title line and its recent runs end the row.
        byline: lines === 1 ? undefined : (row) => {
            const trigger = !rowDetails.trigger ? null
                : readWorkflowLibraryLineTrigger(readFacts(row)) ?? (row.group === 'fromPlugins' ? row.plugin.description ?? null : null);
            const extension = readCollectionPluginDetails(extensions.details, details, row, 'context');
            return [rowDetails.recentRuns ? readFacts(row).testStop : null, trigger, extension].filter(Boolean).join(' · ') || null;
        },
        // Lines 3 (scene 8 "Lines × details"): the row's opt-in details on their own line.
        listDetail: lines === 3 && !table ? (row) => {
            const { start, end } = readWorkflowLineThree(row, readFacts(row), rowDetails, Date.now());
            return [start, end].filter(Boolean).join(' · ') || null;
        } : undefined,
        bylineLead: lines === 1 ? undefined : (row) => {
            const facts = readFacts(row);
            return facts.state === null ? null : <WorkflowLibraryStateWord state={facts.state} needsYouRunId={null}
                queuedRunId={facts.queuedRunId} testID={`workflows-home:row:${row.key}:state`} />;
        },
        // A list row ends with its recent runs; a narrow table falls back to list rows, so it keeps the same end (the table
        // itself never draws a list fact, and a card draws the strip in its own foot). Why a row can't run comes first.
        ...(presentation === 'grid' ? {} : {
            listFact: (row: LibraryRow) => readLibraryRowReason(row) ?? (rowDetails.recentRuns
                ? <WorkflowRunStripView testID={`workflows-home:row:${row.key}:strip`} strip={readFacts(row).strip} /> : null),
        }),
        // The marks end a list row's title line; a card draws them in its own foot.
        ...(table ? { fields } : presentation === 'grid' ? {} : {
            titleMeta: (row: LibraryRow) => {
                const facts = readFacts(row);
                return <>
                    {lines === 1 && facts.state ? <WorkflowLibraryStateWord state={facts.state} needsYouRunId={null} /> : null}
                    {rowDetails.icons ? <WorkflowMarks layout="cluster" marks={readWorkflowLibraryRowMarks(facts, row)} /> : null}
                    {details ? readCollectionPluginDetails(extensions.details, details, row, 'mark') : null}
                </>;
            },
        }),
        // A plugin row's read-only fact is its group's description, not a per-row note (F9). The table draws no Reason
        // column: its rows keep one height, so the reason follows the name on its line, quiet (UI refinements 21:44Z, 6b).
        ...(table ? { titleSuffix: (row: LibraryRow) => renderWorkflowRowNote(readLibraryRowReason(row) ?? (rowDetails.recentRuns ? readFacts(row).testStop : null)) } : { reason: readLibraryRowReason }),
        // The compact trigger cell keeps one line. The row announces the full summary and opens the trigger details.
        accessibilityLabel: (row) => {
            const title = rowTitle(row);
            const trigger = table && rowDetails.trigger ? readWorkflowLibraryLineTrigger(readFacts(row)) : null;
            return trigger === null ? title : [title, trigger].join('. ');
        },
        testID: (row) => `workflows-home:row:${row.key}`,
        columnTitles: { title: t('workflows.destination.columns.workflow') },
    }), [card, details, extensions.details, fields, lines, presentation, readFacts, rowDetails, table]);
    return { anatomy, pluginDetails: extensions.details };
}

/** Why a row can't run as it is: an Account trigger to review or whose computer or file is unavailable, or a saved definition that can't be read. */
function readLibraryRowReason(row: LibraryRow): string | null {
    if (isAccountRow(row)) return row.reviewRequired ? t('workflows.triggers.legacy.reviewReason')
        : describeWorkflowTriggerUnavailableSource(row.accountTrigger);
    if (row.group === 'fromPlugins') return null;
    return row.definition.contentStatus === 'unavailable'
        ? formatWorkflowDefinitionContentUnavailableReason(row.definition.contentUnavailableReason) : null;
}

function useLibraryRowActions(row: LibraryRow): CollectionRowActions {
    const accountRows = React.useContext(AccountWorkflowRowsContext);
    const definitionActions = useDefinitionRowActions(isAccountRow(row) ? null : row);
    if (definitionActions !== null || !isAccountRow(row)) return definitionActions!;
    // The row press opens its settings. Retained unavailable sources and standalone Cloud schedules offer removal.
    const target = row.openTarget;
    if (isWorkflowTriggerSourceGone(row.accountTrigger) || readAccountCloudDataViewSchedule(row.accountTrigger)) return {
        busy: accountRows?.editor.pending.has(row.accountTrigger.automationId) === true,
        secondaryActionAccessibilityLabel: t('workflows.destination.rowMenu.accessibility'),
        secondaryActions: [{ id: 'remove', label: t('workflows.triggers.row.removeTrigger'), destructive: true }],
        onSecondaryAction: (id) => {
            if (id === 'remove') void accountRows?.editor.remove(target);
        },
    };
    const off = row.triggerSetOff;
    return {
        busy: accountRows?.editor.pending.has(row.accountTrigger.automationId) === true,
        secondaryActionAccessibilityLabel: t('workflows.destination.rowMenu.accessibility'),
        secondaryActions: [{ id: 'toggle', label: t(off ? 'workflows.triggers.popover.turnOn' : 'workflows.triggers.popover.turnOff'),
            disabled: row.reviewRequired }],
        onSecondaryAction: (id) => {
            if (id === 'toggle') void accountRows?.editor.toggle(target, off);
        },
    };
}

/**
 * Switches a saved Workflow on or off as a whole, so its triggers keep their own switches. A single trigger that is off
 * by its own switch goes on itself; which of several to switch on is chosen in the editor, so nothing is offered then.
 */
function readDefinitionToggle(sets: readonly WorkflowTriggerSetV1[]) {
    const switchable = sets.filter(set => set.triggers.length > 0 && !set.turnOffPending && !set.contentLost
        && set.legacy?.lockedReason !== 'review_required');
    const off = switchable.every(isWorkflowLibraryTriggerSetOff);
    const targets = switchable.filter(set => isWorkflowLibraryTriggerSetOff(set) === off).flatMap((set): { automationId: string; triggerId: typeof set.triggers[number]['id'] | null }[] => {
        if (set.triggers.some(trigger => trigger.enabled)) return [{ automationId: set.automationId, triggerId: null }];
        return set.triggers.length === 1 ? [{ automationId: set.automationId, triggerId: set.triggers[0]!.id }] : [];
    });
    return targets.length === 0 ? null : { off, targets };
}

/** A saved, shared or plugin row's own menu: Run now, Turn on or off, Export JSON, and Delete for workflows you own. */
function useDefinitionRowActions(row: Exclude<LibraryRow, AccountWorkflowLibraryRow> | null): CollectionRowActions | null {
    const mention = useEntityComposerMention();
    const scope = useActiveServerAccountScope();
    const commands = React.useContext(LibraryRowCommandsContext);
    const accountRows = React.useContext(AccountWorkflowRowsContext);
    if (row === null) return null;
    const owned = row.group === 'library';
    const toggle = row.group === 'fromPlugins' ? null
        : readDefinitionToggle(accountRows?.setsByDefinition.get(row.definition.definitionId) ?? []);
    const unavailable = row.group !== 'fromPlugins' && row.definition.contentStatus === 'unavailable';
    return {
        busy: commands?.deleting.has(row.key) === true || commands?.startingKey === row.key
            || toggle?.targets.some(target => accountRows?.editor.pending.has(target.automationId)) === true,
        secondaryActionAccessibilityLabel: t('workflows.destination.rowMenu.accessibility'),
        secondaryActions: [
            ...(row.group !== 'fromPlugins' && scope ? [{ id: 'mentionInComposer', label: t('entityDragDrop.composer.mentionInComposer') }] : []),
            ...(row.group !== 'fromPlugins' && commands?.workflowSections.assignmentFor(row.definition.definitionId) !== undefined
                ? [{ id: 'moveToSection', label: t('sessionsList.moveToFolder') }] : []),
            { id: 'run', label: t('workflows.destination.rowMenu.runNow'), disabled: unavailable },
            ...(row.group !== 'fromPlugins' && row.definition.purpose === 'suite' && !unavailable
                ? [{ id: 'chooseTests', label: t('workflows.start.tests.choose') }] : []),
            ...(toggle ? [{ id: 'toggle', label: t(toggle.off ? 'workflows.triggers.popover.turnOn' : 'workflows.triggers.popover.turnOff') }] : []),
            ...(owned ? [{ id: 'share', label: t('workflows.destination.rowMenu.share') }] : []),
            ...(row.group === 'fromPlugins' ? [] : [{ id: 'export', label: t('workflows.exportJson') }]),
            ...(row.group !== 'fromPlugins' && !unavailable && commands
                ? [{ id: 'copyTo', label: t('artifacts.browser.actions.copyTo') }] : []),
            ...(owned && !unavailable ? [{ id: 'copyToRepository', label: t('workflows.destination.repository.copy') }] : []),
            ...(owned ? [{ id: 'delete', label: t('common.delete'), destructive: true }] : []),
        ],
        onSecondaryAction: (id, selection) => {
            if (id === 'mentionInComposer' && row.group !== 'fromPlugins' && scope) {
                void mention({ kind: 'workflow', scope, workflowId: row.definition.definitionId }, rowTitle(row));
                return;
            }
            if (id === 'toggle' && toggle !== null) {
                for (const target of toggle.targets) void accountRows?.editor.toggle(target, toggle.off);
                return;
            }
            if (commands === null) return;
            const anchorRef = readPressedStartAnchor({ currentTarget: selection?.anchorRef?.current });
            if (row.group === 'fromPlugins') {
                if (id === 'run') commands.run(row.key, { workflow: { kind: 'catalog', entry: row.plugin }, anchorRef });
                return;
            }
            const definitionId = row.definition.definitionId;
            if (id === 'run' && !unavailable) commands.run(row.key, { workflow: { kind: 'saved', definitionId }, anchorRef });
            else if (id === 'chooseTests') commands.run(row.key, { workflow: { kind: 'saved', definitionId }, anchorRef, choosingTests: true });
            else if (id === 'moveToSection') void commands.workflowSections.move(definitionId, rowTitle(row));
            else if (id === 'share') commands.share(row.definition, resolvePressTriggerAnchor({ currentTarget: selection?.anchorRef?.current }));
            else if (id === 'export') commands.exportJson(definitionId);
            else if (id === 'copyTo' && !unavailable) commands.copyTo(definitionId,
                resolvePressTriggerAnchor({ currentTarget: selection?.anchorRef?.current }));
            else if (id === 'copyToRepository') commands.copyToRepository(row.definition.definitionId, () => commands.remove(row.definition));
            else if (id === 'delete') commands.remove(row.definition);
        },
    };
}

/** An Account Workflow's row hangs its settings from itself; the Collection's press reaches it through its opener. */
function AccountWorkflowHomeRow(props: Readonly<{ row: AccountWorkflowLibraryRow; children: React.ReactNode }>) {
    const accountRows = React.useContext(AccountWorkflowRowsContext);
    if (accountRows === null) return <>{props.children}</>;
    return <AccountWorkflowRowAnchor row={props.row} editor={accountRows.editor} register={accountRows.register}
        deepLink={accountRows.deepLinkAutomationId === props.row.accountTrigger.automationId}>
        {() => props.children}
    </AccountWorkflowRowAnchor>;
}

/** The saved row now being carried. Reads only that row's key, so pointer frames and other drags publish nothing here. */
function useCarriedWorkflowRowKey(rows: readonly LibraryRow[]): string | null {
    const runtime = useEntityDragDropRuntime();
    const workflowId = React.useSyncExternalStore(runtime.subscribePhase ?? runtime.subscribe, () => {
        const { phase, item } = runtime.getSnapshot();
        return (phase === 'carrying' || phase === 'pending') && item?.kind === 'workflow' ? item.workflowId : null;
    }, () => null);
    if (workflowId === null) return null;
    return rows.find(row => !isAccountRow(row) && row.group !== 'fromPlugins' && row.definition.definitionId === workflowId)?.key ?? null;
}

function WorkflowDefinitionDragRow(props: Readonly<{ row: Exclude<LibraryRow, AccountWorkflowLibraryRow>; children: React.ReactNode }>) {
    const scope = useActiveServerAccountScope();
    const row = props.row;
    return <WorkspaceDestinationRow href={null} existingMenu entityTitle={rowTitle(row)}
        entityItem={scope && row.group !== 'fromPlugins' ? { kind: 'workflow', scope, workflowId: row.definition.definitionId } : null}>
        {props.children}
    </WorkspaceDestinationRow>;
}

function useLibraryRowCommands(deletedDefinitionId: string | null, workflowSections: LibraryRowCommands['workflowSections'],
    accountLifetime: ServerAccountScopeLifetime | null, start: ReturnType<typeof useWorkflowPressedStart>['start']): LibraryRowCommands {
    const router = useRouter();
    const scope = useActiveServerAccountScope();
    const [admitted] = React.useState(() => ({ current: new Set<string>() }));
    const retirement = React.useRef<Readonly<{ dispose(): void }> | null>(null);
    const [deleting, setDeleting] = React.useState<ReadonlySet<string>>(() => new Set());
    const [startingKey, setStartingKey] = React.useState<string | null>(null);
    const [focusRequest, setFocusRequest] = React.useState<Readonly<{ key: string }>>();
    React.useEffect(() => { setFocusRequest(undefined); }, [deletedDefinitionId]);
    React.useEffect(() => () => retirement.current?.dispose(), []);
    return React.useMemo(() => ({
        deleting,
        startingKey,
        focusRequest,
        workflowSections,
        openRun: (runId) => router.push(createWorkflowRunRoute(runId, scope?.serverId) as never),
        run: (rowKey, request) => {
            setStartingKey(rowKey);
            void start(request).then(() => setStartingKey(current => current === rowKey ? null : current));
        },
        exportJson: (definitionId) => { void exportDefinition(definitionId); },
        copyTo: (definitionId, anchor) => {
            const lifetime = accountLifetime;
            if (!lifetime?.isCurrent()) return;
            showWorkflowCopyTo({ lifetime, anchor,
                readSaved: signal => getWorkflowDefinition({ definitionId, accountLifetime: lifetime, signal }),
                onCopied: id => router.push(createWorkflowDefinitionRoute(id, lifetime.scope.serverId) as never),
            });
        },
        copyToRepository: (definitionId, remove) => {
            const lifetime = accountLifetime;
            if (!lifetime?.isCurrent()) return;
            showWorkflowRepositoryCopySheet({ definitionId, lifetime,
                ...(areServerAccountScopesEqual(lifetime.scope, scope) ? { onRemove: () => {
                    const active = captureActiveServerAccountScopeLifetime();
                    if (lifetime.isCurrent() && areServerAccountScopesEqual(lifetime.scope, active?.scope)) remove();
                } } : {}) });
        },
        share: (definition, anchor) => {
            void import('@/components/sharing/documents/showDocumentShareSheet').then(({ showDocumentShareSheet }) =>
                showDocumentShareSheet({
                    ...(anchor ? { anchor } : {}),
                    kind: 'workflow-definition.v1', artifactId: definition.definitionId, name: formatWorkflowDefinitionLibraryTitle(definition),
                    subtitle: definition.contentStatus === 'available'
                        ? t('workflows.examples.stepCount', { count: definition.stepCount }) : t('common.unavailable'),
                    linkPath: createWorkflowDefinitionRoute(definition.definitionId),
                    // "Send a copy instead" is the existing JSON export (INT I2).
                    onSendCopy: () => { void exportDefinition(definition.definitionId); },
                }),
            );
        },
        remove: (definition) => {
            const definitionId = definition.definitionId;
            const admissions = admitted.current;
            if (admissions.has(definitionId)) return;
            admissions.add(definitionId);
            void (async () => {
                const lifetime = captureActiveServerAccountScopeLifetime();
                try {
                    if (lifetime === null) return;
                    // Runtime reactivation may replace the Account lifetime without a render.
                    // Bind local operation/focus cleanup to the lifetime actually admitted.
                    retirement.current?.dispose();
                    retirement.current = lifetime.onRetire(() => {
                        if (admitted.current === admissions) admitted.current = new Set();
                        setDeleting(previous => previous.size === 0 ? previous : new Set());
                        setFocusRequest(undefined);
                    });
                    await deleteWorkflowDefinition({ definitionId,
                        ...(definition.metadata?.title === undefined ? {} : { title: definition.metadata.title }),
                        onTransportIssued: () => {
                            if (!lifetime.isCurrent()) return;
                            if (deletedDefinitionId !== null) dismissWorkflowLibraryDeletionReceipt(deletedDefinitionId);
                            setDeleting(previous => new Set([...previous, definitionId]));
                    } });
                } catch (error) {
                    // Deletion never retries by itself; the row stays and the person decides.
                    if (lifetime?.isCurrent()) {
                        if (error instanceof WorkflowActionError && isActionApprovalDeclinedErrorCode(error.rawCode)) {
                            setFocusRequest({ key: definitionId });
                            return;
                        }
                        await Modal.alertAsync(t('workflows.destination.deleteFailedTitle'), formatWorkflowProblemMessage(error));
                        if (lifetime.isCurrent()) setFocusRequest({ key: definitionId });
                    }
                } finally {
                    admissions.delete(definitionId);
                    if (lifetime?.isCurrent()) setDeleting(previous => {
                        if (!previous.has(definitionId)) return previous;
                        const next = new Set(previous);
                        next.delete(definitionId);
                        return next;
                    });
                }
            })();
        },
    }), [router, scope, deleting, focusRequest, deletedDefinitionId, workflowSections, accountLifetime]);
}

async function exportDefinition(definitionId: string): Promise<void> {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (lifetime === null) return;
    try {
        const exported = await exportSavedWorkflowDocument({ definitionId });
        if (!lifetime.isCurrent()) return;
        await confirmWorkflowDocumentExport({ name: exported.metadata.title, json: exported.json, isCurrent: lifetime.isCurrent });
    } catch (error) {
        if (lifetime.isCurrent()) await Modal.alert(t('workflows.destination.exportFailedTitle'), formatWorkflowProblemMessage(error));
    }
}

/**
 * First visit (lab `nav-N3`): show, guide, confirm. One primary, and a quiet way in for a file. The
 * examples use the same catalog as the returning home and column picker (08 §6).
 */
function WorkflowsFirstVisit(props: Readonly<{ onNewWorkflow: () => void; onCreateWithAgent: () => void }>) {
    return (
        <>
            <EmptyState
                testID="workflows-home:firstVisit"
                layout="page"
                namesPage
                scene="noWorkflows"
                title={t('workflows.destination.firstVisitTitle')}
                subtitle={t('workflows.destination.firstVisitBody')}
                primaryAction={{ label: t('workflows.newWorkflow'), onPress: props.onNewWorkflow, testID: 'workflows-home:firstVisit:new', shortcutCommandId: 'session.new' }}
                secondaryAction={{ label: t('workflows.authoring.create'), onPress: props.onCreateWithAgent, testID: 'workflows-home:firstVisit:agent' }}
            />
            {/* The examples lead, followed by the standalone Built-in section. */}
            <WorkflowExamplesSection presentation="featured" />
            <WorkflowBuiltinsSection />
        </>
    );
}

const styles = StyleSheet.create((theme) => ({
    frame: { flex: 1, minHeight: 0 },
    controlLine: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: theme.space.s8,
        paddingTop: HAPPIER_PAGE_METRICS.sectionHeaderGapPx,
        paddingHorizontal: HAPPIER_PAGE_METRICS.sheetInsetPx,
    },
    // The spaces strip starts under the space title's first letter, on the sheets' edge.
    spaceStrip: {
        paddingHorizontal: HAPPIER_PAGE_METRICS.sheetInsetPx,
        paddingTop: theme.space.s8,
    },
    controlLineGrow: {
        flexGrow: 1,
    },
    controlLinePhone: {
        flexWrap: 'nowrap',
    },
    spaceStripInline: {
        flex: 1,
        minWidth: 0,
    },
    // As on the Artifacts toolbar: the search gives up width first and takes its own line on a phone.
    search: {
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 160,
        maxWidth: 280,
    },
    // A phone gives the search its own full line under the views, on the sheets' edge (lab `phone-P*` search rows).
    searchPhone: {
        flexBasis: '100%',
    },
    huntActions: {
        justifyContent: 'flex-end',
    },
    headerActions: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        flexShrink: 1,
        minWidth: 0,
        maxWidth: '100%',
        alignItems: 'center',
        gap: theme.space.s8,
    },
    importLine: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: theme.space.s4,
        paddingBottom: theme.space.s20,
    },
    importPrompt: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
}));
